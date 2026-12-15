import { BadRequestException, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  extensionForFormat,
  MIME_TYPE_BY_FORMAT,
  type ExportColumnSpec,
  type ExportFileFormat,
  type ExportHandler,
  type ExportJobPayload,
  type ResolvedExportContext,
  type StreamWriteResult,
} from '../export.types';
import { formatExportTimestamp, StreamingXlsxWriter, writeTabularExport } from '../spreadsheet.util';

const BATCH_SIZE = 1000;

type ReceiptsMode = 'all' | 'notices' | 'exchanges';

const NOTICE_COLUMNS: readonly ExportColumnSpec[] = [
  { field: 'noticeNo', header: '水单编号', isTextIdentifier: true, width: 22 },
  { field: 'customerCode', header: '客户编码', width: 16 },
  { field: 'customerName', header: '客户名称', width: 24 },
  { field: 'billNo', header: '关联账单号', isTextIdentifier: true, width: 22 },
  { field: 'bankAccountCode', header: '收款账户编码', width: 18 },
  { field: 'bankName', header: '收款银行', width: 22 },
  { field: 'remitCurrency', header: '汇款币种', width: 12 },
  { field: 'remitAmount', header: '汇款金额', width: 14 },
  { field: 'exchangeRate', header: '折算汇率', width: 14 },
  { field: 'creditedCurrency', header: '入账币种', width: 12 },
  { field: 'creditedAmount', header: '入账金额', width: 14 },
  { field: 'referenceNo', header: '银行流水/参考号', isTextIdentifier: true, width: 24 },
  { field: 'settleBill', header: '同步核销账单', width: 14 },
  { field: 'status', header: '核销状态', width: 14 },
  { field: 'verifiedAt', header: '核销时间', width: 20 },
  { field: 'rejectReason', header: '驳回原因', width: 26 },
  { field: 'remark', header: '备注', width: 28 },
  { field: 'createdAt', header: '提交时间', width: 20 },
];

const EXCHANGE_COLUMNS: readonly ExportColumnSpec[] = [
  { field: 'exchangeNo', header: '换汇单号', isTextIdentifier: true, width: 22 },
  { field: 'customerCode', header: '客户编码', width: 16 },
  { field: 'customerName', header: '客户名称', width: 24 },
  { field: 'noticeNo', header: '关联水单号', isTextIdentifier: true, width: 22 },
  { field: 'fromCurrency', header: '原币种', width: 12 },
  { field: 'fromAmount', header: '原币金额', width: 14 },
  { field: 'toCurrency', header: '目标币种', width: 12 },
  { field: 'toAmount', header: '目标金额', width: 14 },
  { field: 'exchangeRate', header: '汇率', width: 14 },
  { field: 'remark', header: '备注', width: 28 },
  { field: 'createdAt', header: '换汇时间', width: 20 },
];

@Injectable()
export class PaymentReceiptsExportHandler implements ExportHandler {
  readonly entityType = 'PAYMENT_RECEIPTS' as const;
  readonly allowedRoles = ['SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE'] as const;
  readonly supportedFormats = ['XLSX', 'CSV'] as const;
  readonly maxRows = 50_000;

  constructor(private readonly prisma: PrismaService) {}

  private resolveMode(payload: ExportJobPayload): ReceiptsMode {
    const raw = payload.options?.mode ?? payload.filters?.mode;
    if (raw === 'notices' || raw === 'exchanges' || raw === 'all') return raw;
    return 'all';
  }

  private buildDateRange(payload: ExportJobPayload): Prisma.DateTimeFilter | undefined {
    const f = payload.filters ?? {};
    const range: Prisma.DateTimeFilter = {};
    if (typeof f.startDate === 'string' && f.startDate.trim()) {
      const start = new Date(`${f.startDate.trim().slice(0, 10)}T00:00:00.000Z`);
      if (!Number.isNaN(start.getTime())) range.gte = start;
    }
    if (typeof f.endDate === 'string' && f.endDate.trim()) {
      const end = new Date(`${f.endDate.trim().slice(0, 10)}T23:59:59.999Z`);
      if (!Number.isNaN(end.getTime())) range.lte = end;
    }
    return range.gte || range.lte ? range : undefined;
  }

  private buildNoticeWhere(payload: ExportJobPayload): Prisma.PaymentNoticeWhereInput {
    const f = payload.filters ?? {};
    const where: Prisma.PaymentNoticeWhereInput = {};
    if (typeof f.customerId === 'string' && f.customerId.trim()) {
      where.customerId = f.customerId.trim();
    }
    if (typeof f.status === 'string' && f.status.trim()) {
      where.status = f.status.trim();
    }
    if (payload.selectedIds && payload.selectedIds.length > 0 && this.resolveMode(payload) !== 'exchanges') {
      where.id = { in: payload.selectedIds };
    }
    const createdAt = this.buildDateRange(payload);
    if (createdAt) where.createdAt = createdAt;

    const kw = (typeof f.keyword === 'string' ? f.keyword : typeof f.q === 'string' ? f.q : '').trim();
    if (kw) {
      where.OR = [
        { noticeNo: { contains: kw, mode: 'insensitive' } },
        { referenceNo: { contains: kw, mode: 'insensitive' } },
        { customer: { name: { contains: kw, mode: 'insensitive' } } },
        { customer: { code: { contains: kw, mode: 'insensitive' } } },
      ];
    }
    return where;
  }

  private buildExchangeWhere(payload: ExportJobPayload): Prisma.CurrencyExchangeRecordWhereInput {
    const f = payload.filters ?? {};
    const where: Prisma.CurrencyExchangeRecordWhereInput = {};
    if (typeof f.customerId === 'string' && f.customerId.trim()) {
      where.customerId = f.customerId.trim();
    }
    if (payload.selectedIds && payload.selectedIds.length > 0 && this.resolveMode(payload) === 'exchanges') {
      where.id = { in: payload.selectedIds };
    }
    const createdAt = this.buildDateRange(payload);
    if (createdAt) where.createdAt = createdAt;

    const kw = (typeof f.keyword === 'string' ? f.keyword : typeof f.q === 'string' ? f.q : '').trim();
    if (kw) {
      where.OR = [
        { exchangeNo: { contains: kw, mode: 'insensitive' } },
        { remark: { contains: kw, mode: 'insensitive' } },
        { customer: { name: { contains: kw, mode: 'insensitive' } } },
        { customer: { code: { contains: kw, mode: 'insensitive' } } },
      ];
    }
    return where;
  }

  private assertFormatModeCombination(fileFormat: ExportFileFormat | undefined, mode: ReceiptsMode): void {
    if (fileFormat === 'CSV' && mode === 'all') {
      throw new BadRequestException(
        'CSV 仅支持单表导出，导出水单+换汇双表请选择 XLSX 格式，或单独选择“仅收款水单”/“仅换汇记录”',
      );
    }
  }

  async count(
    payload: ExportJobPayload,
    _ctx: ResolvedExportContext,
    fileFormat?: ExportFileFormat,
  ): Promise<number> {
    const mode = this.resolveMode(payload);
    this.assertFormatModeCombination(fileFormat, mode);
    if (mode === 'notices') {
      return this.prisma.paymentNotice.count({ where: this.buildNoticeWhere(payload) });
    }
    if (mode === 'exchanges') {
      return this.prisma.currencyExchangeRecord.count({ where: this.buildExchangeWhere(payload) });
    }
    const [n, e] = await Promise.all([
      this.prisma.paymentNotice.count({ where: this.buildNoticeWhere(payload) }),
      this.prisma.currencyExchangeRecord.count({ where: this.buildExchangeWhere(payload) }),
    ]);
    return n + e;
  }

  private async streamNotices(
    where: Prisma.PaymentNoticeWhereInput,
    timeZone: string,
    emit: (row: Record<string, unknown>) => Promise<void> | void,
    onTick: (count: number) => Promise<void>,
  ): Promise<number> {
    let cursorId: string | undefined;
    let emitted = 0;
    while (true) {
      const batch = await this.prisma.paymentNotice.findMany({
        where,
        orderBy: { id: 'desc' },
        take: BATCH_SIZE,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
        include: {
          customer: { select: { code: true, name: true } },
          bill: { select: { billNo: true } },
          bankAccount: { select: { accountCode: true, bankName: true } },
        },
      });
      if (batch.length === 0) break;

      for (const r of batch) {
        await emit({
          noticeNo: r.noticeNo,
          customerCode: r.customer?.code ?? '',
          customerName: r.customer?.name ?? '',
          billNo: r.bill?.billNo ?? '',
          bankAccountCode: r.bankAccount?.accountCode ?? '',
          bankName: r.bankAccount?.bankName ?? '',
          remitCurrency: r.remitCurrency,
          remitAmount: Number(r.remitAmount),
          exchangeRate: Number(r.exchangeRate),
          creditedCurrency: r.creditedCurrency,
          creditedAmount: Number(r.creditedAmount),
          referenceNo: r.referenceNo ?? '',
          settleBill: r.settleBill ? '是' : '否',
          status: r.status,
          verifiedAt: formatExportTimestamp(r.verifiedAt, timeZone),
          rejectReason: r.rejectReason ?? '',
          remark: r.remark ?? '',
          createdAt: formatExportTimestamp(r.createdAt, timeZone),
        });
        emitted += 1;
        if (emitted % 1000 === 0) await onTick(emitted);
      }
      cursorId = batch[batch.length - 1].id;
      if (batch.length < BATCH_SIZE) break;
    }
    return emitted;
  }

  private async streamExchanges(
    where: Prisma.CurrencyExchangeRecordWhereInput,
    timeZone: string,
    emit: (row: Record<string, unknown>) => Promise<void> | void,
    onTick: (count: number) => Promise<void>,
  ): Promise<number> {
    let cursorId: string | undefined;
    let emitted = 0;
    while (true) {
      const batch = await this.prisma.currencyExchangeRecord.findMany({
        where,
        orderBy: { id: 'desc' },
        take: BATCH_SIZE,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
        include: {
          customer: { select: { code: true, name: true } },
          paymentNotice: { select: { noticeNo: true } },
        },
      });
      if (batch.length === 0) break;

      for (const r of batch) {
        await emit({
          exchangeNo: r.exchangeNo,
          customerCode: r.customer?.code ?? '',
          customerName: r.customer?.name ?? '',
          noticeNo: r.paymentNotice?.noticeNo ?? '',
          fromCurrency: r.fromCurrency,
          fromAmount: Number(r.fromAmount),
          toCurrency: r.toCurrency,
          toAmount: Number(r.toAmount),
          exchangeRate: Number(r.exchangeRate),
          remark: r.remark ?? '',
          createdAt: formatExportTimestamp(r.createdAt, timeZone),
        });
        emitted += 1;
        if (emitted % 1000 === 0) await onTick(emitted);
      }
      cursorId = batch[batch.length - 1].id;
      if (batch.length < BATCH_SIZE) break;
    }
    return emitted;
  }

  async writeToFile(
    payload: ExportJobPayload,
    fileFormat: ExportFileFormat,
    ctx: ResolvedExportContext,
    targetFilePath: string,
    onProgress: (processedRows: number) => Promise<void>,
  ): Promise<StreamWriteResult> {
    const format: 'XLSX' | 'CSV' = fileFormat === 'CSV' ? 'CSV' : 'XLSX';
    const mode = this.resolveMode(payload);
    this.assertFormatModeCombination(format, mode);
    const ext = extensionForFormat(format);

    if (format === 'CSV') {
      const targetMode = mode === 'exchanges' ? 'exchanges' : 'notices';
      const { rowCount, sizeBytes } = await writeTabularExport({
        targetFilePath,
        fileFormat: 'CSV',
        sheetName: targetMode === 'exchanges' ? '换汇记录' : '水单核销',
        columns: targetMode === 'exchanges' ? EXCHANGE_COLUMNS : NOTICE_COLUMNS,
        produceRows: async (emit) => {
          if (targetMode === 'exchanges') {
            await this.streamExchanges(this.buildExchangeWhere(payload), ctx.timezone, emit, onProgress);
          } else {
            await this.streamNotices(this.buildNoticeWhere(payload), ctx.timezone, emit, onProgress);
          }
        },
      });
      return {
        fileName: `payment-${targetMode}.${ext}`,
        mimeType: MIME_TYPE_BY_FORMAT.CSV,
        rowCount,
        sizeBytes,
      };
    }

    const writer = new StreamingXlsxWriter(targetFilePath);
    let totalRows = 0;
    try {
      if (mode === 'all' || mode === 'notices') {
        const sheet = writer.addSheet('水单核销', NOTICE_COLUMNS);
        const n = await this.streamNotices(
          this.buildNoticeWhere(payload),
          ctx.timezone,
          (row) => sheet.writeRow(row),
          async (c) => onProgress(totalRows + c),
        );
        sheet.commit();
        totalRows += n;
        await onProgress(totalRows);
      }

      if (mode === 'all' || mode === 'exchanges') {
        const sheet = writer.addSheet('换汇记录', EXCHANGE_COLUMNS);
        const e = await this.streamExchanges(
          this.buildExchangeWhere(payload),
          ctx.timezone,
          (row) => sheet.writeRow(row),
          async (c) => onProgress(totalRows + c),
        );
        sheet.commit();
        totalRows += e;
        await onProgress(totalRows);
      }

      const sizeBytes = await writer.finish();
      return {
        fileName: `payment-receipts.${ext}`,
        mimeType: MIME_TYPE_BY_FORMAT.XLSX,
        rowCount: totalRows,
        sizeBytes,
      };
    } catch (err) {
      await writer.abort();
      throw err;
    }
  }
}
