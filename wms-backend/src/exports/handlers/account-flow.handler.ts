import { Injectable } from '@nestjs/common';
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
import { formatExportTimestamp, writeTabularExport } from '../spreadsheet.util';

const BATCH_SIZE = 1000;

const STAFF_COLUMNS: readonly ExportColumnSpec[] = [
  { field: 'createdAt', header: '记账时间', width: 20 },
  { field: 'customerCode', header: '客户编码', width: 16 },
  { field: 'customerName', header: '客户名称', width: 24 },
  { field: 'type', header: '流水类型', width: 16 },
  { field: 'currency', header: '币种', width: 10 },
  { field: 'amount', header: '变动金额', width: 14 },
  { field: 'balanceBefore', header: '变动前余额', width: 14 },
  { field: 'balanceAfter', header: '变动后余额', width: 14 },
  { field: 'refType', header: '关联单据类型', width: 20 },
  { field: 'refId', header: '关联单据ID', isTextIdentifier: true, width: 26 },
  { field: 'operatorName', header: '操作人', width: 22 },
  { field: 'description', header: '摘要说明', width: 40 },
];

// Customer Portal exports strip internal staff PII (`operatorName`).
const CUSTOMER_COLUMNS: readonly ExportColumnSpec[] = STAFF_COLUMNS.filter(
  (col) => col.field !== 'operatorName',
);

const TYPE_LABEL: Record<string, string> = {
  topup: '充值 / topup',
  deduction: '扣款 / deduction',
  payment: '收款 / payment',
  adjustment: '调账 / adjustment',
  exchange: '换汇 / exchange',
  bill_settlement: '账单核销 / bill_settlement',
};

@Injectable()
export class AccountFlowExportHandler implements ExportHandler {
  readonly entityType = 'ACCOUNT_FLOW' as const;
  readonly allowedRoles = ['SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE', 'CUSTOMER'] as const;
  readonly supportedFormats = ['XLSX', 'CSV'] as const;
  readonly maxRows = 100_000;

  constructor(private readonly prisma: PrismaService) {}

  private buildWhere(
    payload: ExportJobPayload,
    ctx: ResolvedExportContext,
  ): Prisma.CustomerTransactionWhereInput {
    const f = payload.filters ?? {};
    const where: Prisma.CustomerTransactionWhereInput = {};

    if (ctx.visibility === 'CUSTOMER') {
      if (!ctx.customerId) {
        return { id: '__never__' };
      }
      where.customerId = ctx.customerId;
    } else if (typeof f.customerId === 'string' && f.customerId.trim()) {
      where.customerId = f.customerId.trim();
    }

    if (payload.selectedIds && payload.selectedIds.length > 0) {
      where.id = { in: payload.selectedIds };
    }

    if (typeof f.type === 'string' && f.type.trim()) {
      where.type = f.type.trim();
    }
    if (typeof f.refType === 'string' && f.refType.trim()) {
      where.refType = f.refType.trim();
    }
    if (typeof f.currency === 'string' && f.currency.trim()) {
      where.currency = f.currency.trim().toUpperCase();
    }

    const createdAt: Prisma.DateTimeFilter = {};
    if (typeof f.startDate === 'string' && f.startDate.trim()) {
      const start = new Date(`${f.startDate.trim().slice(0, 10)}T00:00:00.000Z`);
      if (!Number.isNaN(start.getTime())) createdAt.gte = start;
    }
    if (typeof f.endDate === 'string' && f.endDate.trim()) {
      const end = new Date(`${f.endDate.trim().slice(0, 10)}T23:59:59.999Z`);
      if (!Number.isNaN(end.getTime())) createdAt.lte = end;
    }
    if (createdAt.gte || createdAt.lte) {
      where.createdAt = createdAt;
    }

    const kw = (typeof f.keyword === 'string' ? f.keyword : typeof f.q === 'string' ? f.q : '').trim();
    if (kw) {
      where.OR = [
        { description: { contains: kw, mode: 'insensitive' } },
        { refId: { contains: kw, mode: 'insensitive' } },
        { customer: { name: { contains: kw, mode: 'insensitive' } } },
        { customer: { code: { contains: kw, mode: 'insensitive' } } },
      ];
    }

    return where;
  }

  async count(payload: ExportJobPayload, ctx: ResolvedExportContext): Promise<number> {
    return this.prisma.customerTransaction.count({ where: this.buildWhere(payload, ctx) });
  }

  async writeToFile(
    payload: ExportJobPayload,
    fileFormat: ExportFileFormat,
    ctx: ResolvedExportContext,
    targetFilePath: string,
    onProgress: (processedRows: number) => Promise<void>,
  ): Promise<StreamWriteResult> {
    const format: 'XLSX' | 'CSV' = fileFormat === 'CSV' ? 'CSV' : 'XLSX';
    const isCustomer = ctx.visibility === 'CUSTOMER';
    const where = this.buildWhere(payload, ctx);
    const operatorCache = new Map<string, string>();

    const { rowCount, sizeBytes } = await writeTabularExport({
      targetFilePath,
      fileFormat: format,
      sheetName: '账户流水',
      columns: isCustomer ? CUSTOMER_COLUMNS : STAFF_COLUMNS,
      produceRows: async (emit) => {
        let cursorId: string | undefined;
        let emitted = 0;

        while (true) {
          const batch = await this.prisma.customerTransaction.findMany({
            where,
            orderBy: { id: 'desc' },
            take: BATCH_SIZE,
            ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
            include: {
              customer: { select: { code: true, name: true, billingCurrency: true } },
            },
          });
          if (batch.length === 0) break;

          if (!isCustomer) {
            const missingOpIds = Array.from(
              new Set(
                batch
                  .map((r) => r.operatorId)
                  .filter((id): id is string => Boolean(id) && !operatorCache.has(id as string)),
              ),
            );
            if (missingOpIds.length > 0) {
              const users = await this.prisma.user.findMany({
                where: { id: { in: missingOpIds } },
                select: { id: true, name: true, email: true },
              });
              for (const u of users) {
                operatorCache.set(u.id, u.name || u.email || u.id);
              }
              for (const id of missingOpIds) {
                if (!operatorCache.has(id)) operatorCache.set(id, id);
              }
            }
          }

          for (const r of batch) {
            const row: Record<string, unknown> = {
              createdAt: formatExportTimestamp(r.createdAt, ctx.timezone),
              customerCode: r.customer?.code ?? '',
              customerName: r.customer?.name ?? '',
              type: TYPE_LABEL[r.type] ?? r.type,
              currency: r.currency ?? r.customer?.billingCurrency ?? 'CAD',
              amount: Number(r.amount),
              balanceBefore:
                r.balanceBefore !== null && r.balanceBefore !== undefined
                  ? Number(r.balanceBefore)
                  : '',
              balanceAfter:
                r.balanceAfter !== null && r.balanceAfter !== undefined
                  ? Number(r.balanceAfter)
                  : '',
              refType: r.refType ?? '',
              refId: r.refId ?? '',
              description: r.description ?? '',
            };
            if (!isCustomer) {
              row.operatorName = r.operatorId ? (operatorCache.get(r.operatorId) ?? r.operatorId) : '';
            }
            await emit(row);
            emitted += 1;
            if (emitted % 1000 === 0) await onProgress(emitted);
          }

          cursorId = batch[batch.length - 1].id;
          if (batch.length < BATCH_SIZE) break;
        }
      },
    });

    const ext = extensionForFormat(format);
    return {
      fileName: `account-flow.${ext}`,
      mimeType: MIME_TYPE_BY_FORMAT[format],
      rowCount,
      sizeBytes,
    };
  }
}
