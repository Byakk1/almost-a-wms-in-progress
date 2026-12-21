import * as fs from 'node:fs';
import { BadRequestException, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import PDFDocument from 'pdfkit';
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
import { applyCjkFont } from '../pdf-font.util';
import { formatExportTimestamp, StreamingXlsxWriter } from '../spreadsheet.util';

const DETAIL_BATCH_SIZE = 1000;
const MAX_PDF_BILLS = 20;

const SUMMARY_COLUMNS_ZH: readonly ExportColumnSpec[] = [
  { field: 'billNo', header: '账单编号', isTextIdentifier: true, width: 22 },
  { field: 'customerCode', header: '客户编码', width: 16 },
  { field: 'customerName', header: '客户名称', width: 24 },
  { field: 'period', header: '账期', width: 12 },
  { field: 'currency', header: '币种', width: 10 },
  { field: 'status', header: '状态', width: 14 },
  { field: 'isProvisional', header: '暂估状态', width: 14 },
  { field: 'amount', header: '账单总额', width: 14 },
  { field: 'paidAmount', header: '已付金额', width: 14 },
  { field: 'unpaidAmount', header: '待付余额', width: 14 },
  { field: 'dueDate', header: '到期日', width: 20 },
  { field: 'paidAt', header: '结清时间', width: 20 },
  { field: 'finalizedAt', header: '确认终结时间', width: 20 },
  { field: 'taxRegistrationNo', header: '税号', isTextIdentifier: true, width: 20 },
  { field: 'warnings', header: '账单提示/告警', width: 40 },
  { field: 'detailNote', header: '明细快照状态', width: 28 },
  { field: 'bankName', header: '收款银行', width: 22 },
  { field: 'bankAccountName', header: '收款户名', width: 24 },
  { field: 'bankAccountNo', header: '收款账号', isTextIdentifier: true, width: 24 },
  { field: 'swiftCode', header: 'SWIFT代码', isTextIdentifier: true, width: 16 },
  { field: 'paymentTerms', header: '付款条款', width: 18 },
  { field: 'createdAt', header: '生成时间', width: 20 },
];

const SUMMARY_COLUMNS_EN: readonly ExportColumnSpec[] = [
  { field: 'billNo', header: 'Invoice No', isTextIdentifier: true, width: 22 },
  { field: 'customerCode', header: 'Customer Code', width: 16 },
  { field: 'customerName', header: 'Customer Name', width: 24 },
  { field: 'period', header: 'Billing Period', width: 14 },
  { field: 'currency', header: 'Currency', width: 10 },
  { field: 'status', header: 'Status', width: 16 },
  { field: 'isProvisional', header: 'Finality', width: 16 },
  { field: 'amount', header: 'Total Amount', width: 14 },
  { field: 'paidAmount', header: 'Paid Amount', width: 14 },
  { field: 'unpaidAmount', header: 'Balance Due', width: 14 },
  { field: 'dueDate', header: 'Due Date', width: 20 },
  { field: 'paidAt', header: 'Paid At', width: 20 },
  { field: 'finalizedAt', header: 'Finalized At', width: 20 },
  { field: 'taxRegistrationNo', header: 'Tax Reg No', isTextIdentifier: true, width: 20 },
  { field: 'warnings', header: 'Notes / Warnings', width: 40 },
  { field: 'detailNote', header: 'Line Detail Snapshot', width: 28 },
  { field: 'bankName', header: 'Bank Name', width: 22 },
  { field: 'bankAccountName', header: 'Account Name', width: 24 },
  { field: 'bankAccountNo', header: 'Account No', isTextIdentifier: true, width: 24 },
  { field: 'swiftCode', header: 'SWIFT Code', isTextIdentifier: true, width: 16 },
  { field: 'paymentTerms', header: 'Payment Terms', width: 18 },
  { field: 'createdAt', header: 'Issued At', width: 20 },
];

const ITEM_COLUMNS_ZH: readonly ExportColumnSpec[] = [
  { field: 'billNo', header: '账单编号', isTextIdentifier: true, width: 22 },
  { field: 'period', header: '账期', width: 12 },
  { field: 'customerCode', header: '客户编码', width: 16 },
  { field: 'currency', header: '币种', width: 10 },
  { field: 'kind', header: '费用类别', width: 14 },
  { field: 'feeType', header: '费项代码', width: 22 },
  { field: 'description', header: '费项说明', width: 40 },
  { field: 'qty', header: '数量', width: 12 },
  { field: 'unitPrice', header: '均价/基数', width: 14 },
  { field: 'totalAmount', header: '小计金额', width: 14 },
  { field: 'isProvisional', header: '待确认', width: 10 },
];

const ITEM_COLUMNS_EN: readonly ExportColumnSpec[] = [
  { field: 'billNo', header: 'Invoice No', isTextIdentifier: true, width: 22 },
  { field: 'period', header: 'Period', width: 12 },
  { field: 'customerCode', header: 'Customer Code', width: 16 },
  { field: 'currency', header: 'Currency', width: 10 },
  { field: 'kind', header: 'Category', width: 14 },
  { field: 'feeType', header: 'Fee Code', width: 22 },
  { field: 'description', header: 'Description', width: 40 },
  { field: 'qty', header: 'Qty', width: 12 },
  { field: 'unitPrice', header: 'Unit Rate', width: 14 },
  { field: 'totalAmount', header: 'Subtotal', width: 14 },
  { field: 'isProvisional', header: 'Provisional', width: 12 },
];

const DETAIL_COLUMNS_ZH: readonly ExportColumnSpec[] = [
  { field: 'billNo', header: '账单编号', isTextIdentifier: true, width: 22 },
  { field: 'period', header: '账期', width: 12 },
  { field: 'sourceType', header: '来源类型', width: 22 },
  { field: 'sourceNo', header: '来源单号', isTextIdentifier: true, width: 24 },
  { field: 'feeType', header: '费项代码', width: 22 },
  { field: 'kind', header: '费用类别', width: 12 },
  { field: 'description', header: '明细说明', width: 36 },
  { field: 'eventDate', header: '发生时间', width: 20 },
  { field: 'quantity', header: '计费数量', width: 14 },
  { field: 'unit', header: '单位', width: 10 },
  { field: 'unitPrice', header: '单价', width: 14 },
  { field: 'amount', header: '金额', width: 14 },
  { field: 'currency', header: '币种', width: 10 },
  { field: 'trackingNo', header: '运单号', isTextIdentifier: true, width: 24 },
  { field: 'carrier', header: '承运商', width: 16 },
  { field: 'warehouseCode', header: '仓库代码', width: 14 },
];

const DETAIL_COLUMNS_EN: readonly ExportColumnSpec[] = [
  { field: 'billNo', header: 'Invoice No', isTextIdentifier: true, width: 22 },
  { field: 'period', header: 'Period', width: 12 },
  { field: 'sourceType', header: 'Source Type', width: 22 },
  { field: 'sourceNo', header: 'Reference No', isTextIdentifier: true, width: 24 },
  { field: 'feeType', header: 'Fee Code', width: 22 },
  { field: 'kind', header: 'Category', width: 12 },
  { field: 'description', header: 'Description', width: 36 },
  { field: 'eventDate', header: 'Event Date', width: 20 },
  { field: 'quantity', header: 'Qty', width: 14 },
  { field: 'unit', header: 'Unit', width: 10 },
  { field: 'unitPrice', header: 'Unit Rate', width: 14 },
  { field: 'amount', header: 'Amount', width: 14 },
  { field: 'currency', header: 'Currency', width: 10 },
  { field: 'trackingNo', header: 'Tracking No', isTextIdentifier: true, width: 24 },
  { field: 'carrier', header: 'Carrier', width: 16 },
  { field: 'warehouseCode', header: 'Warehouse', width: 14 },
];

type InvoiceLocale = 'en-US' | 'zh-CN';

const STATUS_LABEL_ZH: Record<string, string> = {
  unpaid: '未付款 / Unpaid',
  partially_paid: '部分已付 / Partially Paid',
  paid: '已结清 / Paid',
};

const STATUS_LABEL_EN: Record<string, string> = {
  unpaid: 'Unpaid',
  partially_paid: 'Partially Paid',
  paid: 'Paid',
};

const KIND_LABEL_ZH: Record<string, string> = {
  BASE: '基础费 / BASE',
  SURCHARGE: '附加费 / SURCHARGE',
  TAX: '税费 / TAX',
  UNPRICED: '待核价 / UNPRICED',
};

const KIND_LABEL_EN: Record<string, string> = {
  BASE: 'BASE',
  SURCHARGE: 'SURCHARGE',
  TAX: 'TAX',
  UNPRICED: 'UNPRICED',
};

const FEE_DESC_EN: Record<string, string> = {
  // Authoritative 1:1 mirror of BillsService LABEL (wms-backend/src/bills/bills.service.ts)
  OUTBOUND_HANDLING: 'Outbound Pick & Pack Handling',
  OUTBOUND_EXTRA_PICK: 'Outbound Extra-Piece Picking Fee',
  PLATFORM_LABEL_PRINT_FEE: 'Semi-Managed Platform Label Handling',
  SHIPPING: 'Last-Mile Carrier Shipping Freight',
  FUEL_SURCHARGE: 'Carrier Fuel Surcharge',
  ODA_REMOTE: 'Out-of-Delivery-Area (ODA) Surcharge',
  INBOUND_HANDLING: 'Inbound Receiving & Putaway Handling',
  FBA_INBOUND_HANDLING: 'Inbound Receiving Handling (FBA Transit)',
  UNLOAD_20GP: '20GP Container Floor Devanning',
  UNLOAD_40HQ: '40HQ Container Floor Devanning',
  UNLOAD_45HQ: '45HQ Container Floor Devanning',
  UNLOAD_CONTAINER_PALLET: 'Palletized Container Unloading',
  INBOUND_PALLET: 'Inbound Pallet Receiving Fee',
  INBOUND_CARTON: 'Inbound Carton Receiving Fee',
  CONTAINER_SKU_MIX: 'Mixed-SKU Container Sorting Surcharge',
  OVER_RECEIPT_COUNT: 'Inbound Over-Receipt Counting Fee',
  RETURN_RECEIVE: 'RMA Return Inspection & Restocking',
  TRANSIT_HANDLING: 'Cross-Dock Transit Handling',
  PICKUP_FEE: 'Pickup & Drayage Fee',
  PACKAGING_MATERIAL: 'Packaging Material Consumption',
  FBA_VAS_FEE: 'FBA Prep & Value-Added Service Fee',
  VAS_WORK_ORDER_FEE: 'Value-Added Service (VAS) Work Order Fee',
  MANUAL_RECEIVABLE: 'Manual Billing Adjustment',
  CARRIER_CLAWBACK: 'Carrier Audit Adjustment / Clawback',
  MIN_MONTHLY_SHORTFALL: 'Minimum Monthly Charge Shortfall',
  STORAGE_DROPSHIP: 'Daily Warehouse Storage Fee (Dropship)',
  STORAGE_FBA: 'Daily Warehouse Storage Fee (FBA Transit)',
  STORAGE_PALLET_FBA: 'Pallet / Container Storage Fee (FBA)',
};

function localizedFeeDescription(feeType: string, rawDesc: string | null, locale: InvoiceLocale): string {
  if (locale === 'zh-CN') return rawDesc || feeType;
  if (rawDesc && !/[\u4e00-\u9fff]/.test(rawDesc)) return rawDesc;
  return FEE_DESC_EN[feeType] ?? feeType.replace(/_/g, ' ');
}

function resolveLocaleForBill(
  customerLocale: string | null | undefined,
  overrideLocale?: unknown,
): InvoiceLocale {
  if (overrideLocale === 'en-US' || overrideLocale === 'zh-CN') return overrideLocale;
  return customerLocale === 'zh-CN' ? 'zh-CN' : 'en-US';
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function formatMoney(amount: number, currency: string): string {
  return `${currency} ${amount.toFixed(2)}`;
}

function parseWarnings(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x)).filter(Boolean);
  }
  return [];
}

@Injectable()
export class BillExportHandler implements ExportHandler {
  readonly entityType = 'BILL' as const;
  // Strictly aligned with BillsController: exclude WAREHOUSE_ADMIN & OPERATOR.
  readonly allowedRoles = ['SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE', 'CUSTOMER'] as const;
  readonly supportedFormats = ['XLSX', 'PDF'] as const;
  readonly maxRows = 10_000;

  constructor(private readonly prisma: PrismaService) {}

  private buildWhere(payload: ExportJobPayload, ctx: ResolvedExportContext): Prisma.CustomerBillWhereInput {
    const f = payload.filters ?? {};
    const where: Prisma.CustomerBillWhereInput = {};

    if (ctx.visibility === 'CUSTOMER') {
      if (!ctx.customerId) {
        return { id: '__never__' };
      }
      where.customerId = ctx.customerId;
    } else if (typeof f.customerId === 'string' && f.customerId.trim()) {
      where.customerId = f.customerId.trim();
    }

    const billId = typeof f.billId === 'string' && f.billId.trim() ? f.billId.trim() : null;
    if (billId) {
      where.id = billId;
    } else if (payload.selectedIds && payload.selectedIds.length > 0) {
      where.id = { in: payload.selectedIds };
    }

    if (typeof f.period === 'string' && f.period.trim()) {
      where.period = f.period.trim();
    }
    if (typeof f.status === 'string' && f.status.trim()) {
      where.status = f.status.trim();
    }
    if (f.isProvisional === true || f.isProvisional === 'true') {
      where.isProvisional = true;
    } else if (f.isProvisional === false || f.isProvisional === 'false') {
      where.isProvisional = false;
    }

    const kw = (typeof f.keyword === 'string' ? f.keyword : typeof f.q === 'string' ? f.q : '').trim();
    if (kw) {
      where.OR = [
        { billNo: { contains: kw, mode: 'insensitive' } },
        { period: { contains: kw, mode: 'insensitive' } },
        { customer: { name: { contains: kw, mode: 'insensitive' } } },
        { customer: { code: { contains: kw, mode: 'insensitive' } } },
      ];
    }

    return where;
  }

  /**
   * Spec §0.5 ($0 Bill Exception): count CustomerBill records, NOT BillItem rows,
   * so valid $0 bills with warnings or waivers are never blocked with 400.
   */
  async count(
    payload: ExportJobPayload,
    ctx: ResolvedExportContext,
    fileFormat?: ExportFileFormat,
  ): Promise<number> {
    const matched = await this.prisma.customerBill.count({ where: this.buildWhere(payload, ctx) });
    if (fileFormat === 'PDF' && matched > MAX_PDF_BILLS) {
      throw new BadRequestException(
        `单次 PDF 导出最多支持 ${MAX_PDF_BILLS} 张账单（当前匹配 ${matched} 张），批量导出请改用 XLSX 格式`,
      );
    }
    return matched;
  }

  async writeToFile(
    payload: ExportJobPayload,
    fileFormat: ExportFileFormat,
    ctx: ResolvedExportContext,
    targetFilePath: string,
    onProgress: (processedRows: number) => Promise<void>,
  ): Promise<StreamWriteResult> {
    const format: 'XLSX' | 'PDF' = fileFormat === 'PDF' ? 'PDF' : 'XLSX';
    const where = this.buildWhere(payload, ctx);

    const [bills, template, branding] = await Promise.all([
      this.prisma.customerBill.findMany({
        where,
        orderBy: [{ period: 'desc' }, { billNo: 'desc' }],
        include: {
          customer: {
            select: { code: true, name: true, email: true, billingCurrency: true, invoiceLocale: true },
          },
          items: { orderBy: [{ kind: 'asc' }, { feeType: 'asc' }] },
        },
      }),
      this.prisma.billTemplate.findFirst({
        where: { isActive: true },
        orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
        include: { bankAccount: true },
      }),
      this.prisma.systemBranding.findUnique({ where: { id: 'default' } }),
    ]);

    if (bills.length === 0) {
      throw new BadRequestException('当前筛选条件下暂无可导出的账单');
    }

    const billIds = bills.map((b) => b.id);
    const detailCounts = await this.prisma.billChargeDetail.groupBy({
      by: ['billId'],
      where: { billId: { in: billIds } },
      _count: { _all: true },
    });
    const detailCountMap = new Map(detailCounts.map((d) => [d.billId, d._count._all]));
    const totalDetailCount = detailCounts.reduce((s, d) => s + d._count._all, 0);

    const ext = extensionForFormat(format);
    const single = bills.length === 1 ? bills[0] : null;
    const fileName = single
      ? `bill-${single.billNo}-${single.period}.${ext}`
      : `bills-export.${ext}`;

    const overrideLocale = (payload.filters as Record<string, unknown> | undefined)?.locale;

    if (format === 'PDF') {
      if (bills.length > MAX_PDF_BILLS) {
        throw new BadRequestException(
          `单次 PDF 导出最多支持 ${MAX_PDF_BILLS} 张账单，批量导出请改用 XLSX 格式`,
        );
      }
      const sizeBytes = await this.writePdf(
        bills,
        detailCountMap,
        template,
        branding,
        ctx.timezone,
        targetFilePath,
        overrideLocale,
      );
      await onProgress(bills.length);
      return {
        fileName,
        mimeType: MIME_TYPE_BY_FORMAT.PDF,
        rowCount: bills.length,
        sizeBytes,
      };
    }

    const { rowCount, sizeBytes } = await this.writeXlsx(
      bills,
      detailCountMap,
      totalDetailCount,
      template,
      ctx.timezone,
      targetFilePath,
      onProgress,
      overrideLocale,
    );
    return {
      fileName,
      mimeType: MIME_TYPE_BY_FORMAT.XLSX,
      rowCount,
      sizeBytes,
    };
  }

  private async writeXlsx(
    bills: Array<{
      id: string;
      billNo: string;
      period: string;
      currency: string;
      status: string;
      isProvisional: boolean;
      amount: unknown;
      paidAmount: unknown;
      dueDate: Date | null;
      paidAt: Date | null;
      finalizedAt: Date | null;
      taxRegistrationNo: string | null;
      warnings: unknown;
      createdAt: Date;
      customer: { code: string; name: string; invoiceLocale?: string | null };
      items: Array<{
        kind: string | null;
        feeType: string;
        description: string | null;
        qty: unknown;
        unitPrice: unknown;
        totalAmount: unknown;
        isProvisional: boolean;
      }>;
    }>,
    detailCountMap: Map<string, number>,
    totalDetailCount: number,
    template: {
      paymentTerms: string;
      bankAccount: {
        bankName: string;
        accountName: string;
        accountNo: string;
        swiftCode: string | null;
      } | null;
    } | null,
    timeZone: string,
    targetFilePath: string,
    onProgress: (processedRows: number) => Promise<void>,
    overrideLocale?: unknown,
  ): Promise<{ rowCount: number; sizeBytes: number }> {
    const writer = new StreamingXlsxWriter(targetFilePath);
    let processed = 0;
    const workbookLocale: InvoiceLocale =
      overrideLocale === 'en-US' || overrideLocale === 'zh-CN'
        ? overrideLocale
        : bills.length > 0 && bills.every((b) => b.customer.invoiceLocale === 'zh-CN')
          ? 'zh-CN'
          : 'en-US';
    const isEn = workbookLocale === 'en-US';
    const statusMap = isEn ? STATUS_LABEL_EN : STATUS_LABEL_ZH;
    const kindMap = isEn ? KIND_LABEL_EN : KIND_LABEL_ZH;

    try {
      // Sheet 1: Invoice Summary
      const summarySheet = writer.addSheet(
        isEn ? 'Invoice Summary' : '账单总览',
        isEn ? SUMMARY_COLUMNS_EN : SUMMARY_COLUMNS_ZH,
      );
      for (const b of bills) {
        const amt = round2(Number(b.amount));
        const paid = round2(Number(b.paidAmount ?? 0));
        const unpaid = round2(Math.max(0, amt - paid));
        const warnings = parseWarnings(b.warnings);
        const dc = detailCountMap.get(b.id) ?? 0;

        summarySheet.writeRow({
          billNo: b.billNo,
          customerCode: b.customer.code,
          customerName: b.customer.name,
          period: b.period,
          currency: b.currency || 'CAD',
          status: statusMap[b.status] ?? b.status,
          isProvisional: b.isProvisional
            ? isEn
              ? 'PROVISIONAL'
              : 'PROVISIONAL / 暂估待确认'
            : isEn
              ? 'FINAL'
              : 'FINAL / 已终结',
          amount: amt,
          paidAmount: paid,
          unpaidAmount: unpaid,
          dueDate: formatExportTimestamp(b.dueDate, timeZone),
          paidAt: formatExportTimestamp(b.paidAt, timeZone),
          finalizedAt: formatExportTimestamp(b.finalizedAt, timeZone),
          taxRegistrationNo: b.taxRegistrationNo ?? '',
          warnings: warnings.join(isEn ? '; ' : '；'),
          detailNote:
            dc > 0
              ? isEn
                ? `${dc} event line(s) snapshotted`
                : `已留存 ${dc} 条逐笔明细`
              : isEn
                ? 'Legacy bill: per-event breakdown unavailable'
                : '历史账单：无逐笔源明细快照 (Legacy bill)',
          bankName: template?.bankAccount?.bankName ?? '',
          bankAccountName: template?.bankAccount?.accountName ?? '',
          bankAccountNo: template?.bankAccount?.accountNo ?? '',
          swiftCode: template?.bankAccount?.swiftCode ?? '',
          paymentTerms: template?.paymentTerms ?? '',
          createdAt: formatExportTimestamp(b.createdAt, timeZone),
        });
        processed += 1;
      }
      summarySheet.commit();
      await onProgress(processed);

      // Sheet 2: Line Summary (BillItem)
      const itemSheet = writer.addSheet(
        isEn ? 'Fee Summary' : '费用汇总',
        isEn ? ITEM_COLUMNS_EN : ITEM_COLUMNS_ZH,
      );
      for (const b of bills) {
        const currency = b.currency || 'CAD';
        for (const item of b.items) {
          itemSheet.writeRow({
            billNo: b.billNo,
            period: b.period,
            customerCode: b.customer.code,
            currency,
            kind: kindMap[item.kind ?? 'BASE'] ?? (item.kind ?? 'BASE'),
            feeType: item.feeType,
            description: localizedFeeDescription(item.feeType, item.description, workbookLocale),
            qty: Number(item.qty),
            unitPrice: Number(item.unitPrice),
            totalAmount: round2(Number(item.totalAmount)),
            isProvisional: item.isProvisional ? (isEn ? 'Yes' : '是') : isEn ? 'No' : '否',
          });
        }
      }
      itemSheet.commit();

      // Sheet 3: Source Events (BillChargeDetail) — ONLY when real persisted details exist.
      // Spec §2.2 Legacy Bill Rule: NEVER fabricate Sheet 3 from OutboundOrder.fee.
      if (totalDetailCount > 0) {
        const billMetaMap = new Map(bills.map((b) => [b.id, { billNo: b.billNo, period: b.period }]));
        const detailSheet = writer.addSheet(
          isEn ? 'Event Line Details' : '逐笔源明细',
          isEn ? DETAIL_COLUMNS_EN : DETAIL_COLUMNS_ZH,
        );
        let cursorId: string | undefined;
        let detailRows = 0;

        while (true) {
          const batch = await this.prisma.billChargeDetail.findMany({
            where: { billId: { in: bills.map((b) => b.id) } },
            orderBy: { id: 'asc' },
            take: DETAIL_BATCH_SIZE,
            ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
          });
          if (batch.length === 0) break;

          for (const d of batch) {
            const bm = billMetaMap.get(d.billId);
            const meta = (d.meta && typeof d.meta === 'object' && !Array.isArray(d.meta)
              ? d.meta
              : {}) as Record<string, unknown>;
            detailSheet.writeRow({
              billNo: bm?.billNo ?? '',
              period: bm?.period ?? '',
              sourceType: d.sourceType,
              sourceNo: d.sourceNo ?? d.sourceId,
              feeType: d.feeType,
              kind: kindMap[d.kind] ?? d.kind,
              description: localizedFeeDescription(d.feeType, d.description, workbookLocale),
              eventDate: formatExportTimestamp(d.eventDate, timeZone),
              quantity: d.quantity !== null && d.quantity !== undefined ? Number(d.quantity) : '',
              unit: d.unit ?? '',
              unitPrice: d.unitPrice !== null && d.unitPrice !== undefined ? Number(d.unitPrice) : '',
              amount: round2(Number(d.amount)),
              currency: d.currency || 'CAD',
              trackingNo: typeof meta.trackingNo === 'string' ? meta.trackingNo : '',
              carrier: typeof meta.carrier === 'string' ? meta.carrier : '',
              warehouseCode: typeof meta.warehouseCode === 'string' ? meta.warehouseCode : '',
            });
            detailRows += 1;
            if (detailRows % 1000 === 0) {
              await onProgress(bills.length);
            }
          }

          cursorId = batch[batch.length - 1].id;
          if (batch.length < DETAIL_BATCH_SIZE) break;
        }
        detailSheet.commit();
      }

      const sizeBytes = await writer.finish();
      return { rowCount: bills.length, sizeBytes };
    } catch (err) {
      await writer.abort();
      throw err;
    }
  }

  private async writePdf(
    bills: Array<{
      id: string;
      billNo: string;
      period: string;
      currency: string;
      status: string;
      isProvisional: boolean;
      amount: unknown;
      paidAmount: unknown;
      dueDate: Date | null;
      paidAt: Date | null;
      finalizedAt: Date | null;
      taxRegistrationNo: string | null;
      warnings: unknown;
      createdAt: Date;
      customer: { code: string; name: string; email: string | null; invoiceLocale?: string | null };
      items: Array<{
        kind: string | null;
        feeType: string;
        description: string | null;
        qty: unknown;
        unitPrice: unknown;
        totalAmount: unknown;
        isProvisional: boolean;
      }>;
    }>,
    detailCountMap: Map<string, number>,
    template: {
      headerTitle: string;
      paymentTerms: string;
      footerNote: string | null;
      bankAccount: {
        bankName: string;
        accountName: string;
        accountNo: string;
        currencyCode: string;
        swiftCode: string | null;
        routingNo: string | null;
      } | null;
    } | null,
    branding: {
      brandName: string;
      invoiceFooter: string;
      supportEmail: string | null;
    } | null,
    timeZone: string,
    targetFilePath: string,
    overrideLocale?: unknown,
  ): Promise<number> {
    const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true });
    const stream = fs.createWriteStream(targetFilePath);

    const finished = new Promise<void>((resolve, reject) => {
      stream.once('finish', resolve);
      stream.once('error', reject);
      doc.once('error', reject);
    });

    doc.pipe(stream);

    try {
      applyCjkFont(doc);

      const brandName = branding?.brandName || 'Cherry WMS';
      const paymentTerms = template?.paymentTerms || 'Net 15 Days';

      const drawWatermark = (isEn: boolean) => {
        doc.save();
        doc.fillColor('#DC2626').fillOpacity(0.14);
        doc.fontSize(44);
        doc.rotate(-35, { origin: [297, 421] });
        doc.text(isEn ? 'PROVISIONAL INVOICE' : 'PROVISIONAL / 暂估账单', 60, 390, { width: 480, align: 'center' });
        doc.restore();
        doc.fillColor('#111827').fillOpacity(1);
      };

      for (let idx = 0; idx < bills.length; idx++) {
        const bill = bills[idx];
        if (idx > 0) doc.addPage();

        const billLocale = resolveLocaleForBill(bill.customer.invoiceLocale, overrideLocale);
        const isEn = billLocale === 'en-US';
        const statusMap = isEn ? STATUS_LABEL_EN : STATUS_LABEL_ZH;
        const headerTitle = isEn
          ? 'Commercial Fulfillment Statement'
          : template?.headerTitle || 'Monthly Logistics Statement / 月度物流对账单';
        const footerNote = isEn
          ? branding?.invoiceFooter || 'Thank you for partnering with Cherry Logistics.'
          : template?.footerNote || branding?.invoiceFooter || 'Thank you for partnering with Cherry Logistics.';

        const currency = (bill.currency || 'CAD').toUpperCase();
        const total = round2(Number(bill.amount));
        const paid = round2(Number(bill.paidAmount ?? 0));
        const unpaid = round2(Math.max(0, total - paid));
        const warnings = parseWarnings(bill.warnings);
        const detailCount = detailCountMap.get(bill.id) ?? 0;

        if (bill.isProvisional) {
          drawWatermark(isEn);
        }

        // Top Header
        doc.fillColor('#1E3A8A').fontSize(18).text(brandName, 40, 40);
        doc.fillColor('#374151').fontSize(11).text(headerTitle, 40, 64);

        doc.fillColor('#111827').fontSize(10);
        doc.text(`${isEn ? 'Invoice No' : '账单编号 / Bill No'}: ${bill.billNo}`, 320, 40, { width: 235, align: 'right' });
        doc.text(`${isEn ? 'Period' : '账期 / Period'}: ${bill.period}`, 320, 56, { width: 235, align: 'right' });
        doc.text(`${isEn ? 'Currency' : '币种 / Currency'}: ${currency}`, 320, 72, { width: 235, align: 'right' });
        doc.text(`${isEn ? 'Status' : '状态 / Status'}: ${statusMap[bill.status] ?? bill.status}`, 320, 88, {
          width: 235,
          align: 'right',
        });

        doc.moveTo(40, 108).lineTo(555, 108).strokeColor('#CBD5E1').lineWidth(1).stroke();

        // Customer & Billing Meta
        let y = 120;
        doc.fillColor('#111827').fontSize(10);
        doc.text(`${isEn ? 'Bill To' : '客户名称 / Customer'}: ${bill.customer.name} (${bill.customer.code})`, 40, y);
        doc.text(`${isEn ? 'Terms' : '付款条款 / Terms'}: ${paymentTerms}`, 320, y, { width: 235, align: 'right' });
        y += 16;
        doc.text(`${isEn ? 'Issued' : '生成时间 / Issued'}: ${formatExportTimestamp(bill.createdAt, timeZone)}`, 40, y);
        doc.text(`${isEn ? 'Due Date' : '到期日 / Due Date'}: ${formatExportTimestamp(bill.dueDate, timeZone) || '-'}`, 320, y, {
          width: 235,
          align: 'right',
        });
        y += 16;
        if (bill.taxRegistrationNo) {
          doc.text(`${isEn ? 'Tax Reg No' : '税号 / Tax Reg No'}: ${bill.taxRegistrationNo}`, 40, y);
          y += 16;
        }
        if (bill.isProvisional) {
          doc.fillColor('#B91C1C').text(
            isEn
              ? '* PROVISIONAL STATEMENT: Contains unconfirmed items. Final amounts are subject to invoice finalization.'
              : '※ 暂估账单（PROVISIONAL）：含待确认项目，以正式 finalize 后金额为准。',
            40,
            y,
          );
          doc.fillColor('#111827');
          y += 18;
        }

        // Line Summary Table Header
        y += 8;
        doc.rect(40, y, 515, 22).fill('#F1F5F9');
        doc.fillColor('#0F172A').fontSize(9);
        doc.text(isEn ? 'Category' : '类别', 46, y + 6, { width: 55 });
        doc.text(isEn ? 'Fee Code' : '费项代码', 104, y + 6, { width: 100 });
        doc.text(isEn ? 'Description' : '说明 / Description', 208, y + 6, { width: 165 });
        doc.text(isEn ? 'Qty' : '数量', 378, y + 6, { width: 45, align: 'right' });
        doc.text(isEn ? 'Rate' : '均价', 428, y + 6, { width: 55, align: 'right' });
        doc.text(isEn ? `Amount (${currency})` : `金额(${currency})`, 488, y + 6, { width: 62, align: 'right' });
        y += 26;

        doc.fillColor('#111827').fontSize(8.5);
        if (bill.items.length === 0) {
          doc.text(
            isEn
              ? `No billable charges for this period (${formatMoney(0, currency)})`
              : `本期无计费项目 / No billable items (${formatMoney(0, currency)})`,
            46,
            y,
            { width: 500 },
          );
          y += 20;
        } else {
          for (const item of bill.items) {
            if (y > 700) {
              doc.addPage();
              if (bill.isProvisional) drawWatermark(isEn);
              y = 48;
            }
            const desc = localizedFeeDescription(item.feeType, item.description, billLocale);
            const descHeight = Math.max(16, doc.heightOfString(desc, { width: 165 }) + 4);
            doc.text(item.kind ?? 'BASE', 46, y, { width: 55 });
            doc.text(item.feeType, 104, y, { width: 100 });
            doc.text(desc, 208, y, { width: 165 });
            doc.text(String(Number(item.qty)), 378, y, { width: 45, align: 'right' });
            doc.text(Number(item.unitPrice).toFixed(2), 428, y, { width: 55, align: 'right' });
            doc.text(round2(Number(item.totalAmount)).toFixed(2), 488, y, { width: 62, align: 'right' });
            y += descHeight;
            doc.moveTo(40, y - 2).lineTo(555, y - 2).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
          }
        }

        // Totals Block
        y += 10;
        if (y > 680) {
          doc.addPage();
          if (bill.isProvisional) drawWatermark(isEn);
          y = 48;
        }
        doc.fillColor('#0F172A').fontSize(10);
        doc.text(`${isEn ? 'Total' : '账单总额 / Total'}: ${formatMoney(total, currency)}`, 320, y, { width: 235, align: 'right' });
        y += 16;
        doc.text(`${isEn ? 'Paid' : '已付金额 / Paid'}: ${formatMoney(paid, currency)}`, 320, y, { width: 235, align: 'right' });
        y += 16;
        doc.fillColor(unpaid > 0 ? '#B91C1C' : '#047857').text(
          `${isEn ? 'Balance Due' : '待付余额 / Balance Due'}: ${formatMoney(unpaid, currency)}`,
          320,
          y,
          { width: 235, align: 'right' },
        );
        doc.fillColor('#111827');
        y += 22;

        // Warnings
        if (warnings.length > 0) {
          if (y > 680) {
            doc.addPage();
            if (bill.isProvisional) drawWatermark(isEn);
            y = 48;
          }
          doc.fillColor('#92400E').fontSize(9).text(isEn ? 'Statement Notes & Warnings:' : '账单提示与说明 / Warnings:', 40, y);
          y += 14;
          doc.fontSize(8.5);
          for (const w of warnings) {
            const h = Math.max(13, doc.heightOfString(`• ${w}`, { width: 515 }) + 2);
            doc.text(`• ${w}`, 44, y, { width: 510 });
            y += h;
          }
          doc.fillColor('#111827');
          y += 8;
        }

        // Source Event Snapshot Note
        doc.fillColor('#475569').fontSize(8.5);
        if (detailCount > 0) {
          doc.text(
            isEn
              ? `Line Detail Snapshot: ${detailCount} billable event record(s) attached (export XLSX for full per-order breakdown).`
              : `源明细说明：本账单已留存 ${detailCount} 条逐笔计费明细（如需完整单号明细请导出 XLSX 对账单）。`,
            40,
            y,
            { width: 515 },
          );
        } else {
          doc.text(
            isEn
              ? 'Line Detail Snapshot: Legacy bill — per-event breakdown unavailable.'
              : '源明细说明：历史账单未保存逐笔源明细快照（Legacy bill: per-event breakdown unavailable）。',
            40,
            y,
            { width: 515 },
          );
        }
        y += 20;

        // Bank & Footer
        if (template?.bankAccount) {
          if (y > 700) {
            doc.addPage();
            if (bill.isProvisional) drawWatermark(isEn);
            y = 48;
          }
          const ba = template.bankAccount;
          doc.fillColor('#0F172A').fontSize(9).text(isEn ? 'Remittance Instructions:' : '收款账户信息 / Remittance Instructions:', 40, y);
          y += 14;
          doc.fillColor('#334155').fontSize(8.5);
          doc.text(`${isEn ? 'Bank' : '银行 / Bank'}: ${ba.bankName} (${ba.currencyCode})`, 44, y);
          y += 13;
          doc.text(`${isEn ? 'Account Name' : '户名 / Account Name'}: ${ba.accountName}`, 44, y);
          y += 13;
          doc.text(
            `${isEn ? 'Account No' : '账号 / Account No'}: ${ba.accountNo}${ba.swiftCode ? `   SWIFT: ${ba.swiftCode}` : ''}${ba.routingNo ? `   Routing: ${ba.routingNo}` : ''}`,
            44,
            y,
          );
          y += 18;
        }

        doc.fillColor('#64748B').fontSize(8).text(footerNote, 40, Math.min(y + 8, 780), {
          width: 515,
          align: 'center',
        });
      }

      doc.end();
      await finished;
      const stat = await fs.promises.stat(targetFilePath);
      return stat.size;
    } catch (err) {
      doc.end();
      stream.destroy();
      await fs.promises.unlink(targetFilePath).catch(() => undefined);
      throw err;
    }
  }
}
