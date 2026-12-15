import { BadRequestException, forwardRef, Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ReportsService, type ReportFilter } from '../../reports/reports.service';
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

export type ReportTypeKey =
  | 'DAILY_SUMMARY'
  | 'DAILY_SHIPMENTS'
  | 'DAILY_SHIPPING_FEES'
  | 'INBOUND_DETAILS'
  | 'SKU_TURNOVER';

const VALID_REPORT_TYPES = new Set<ReportTypeKey>([
  'DAILY_SUMMARY',
  'DAILY_SHIPMENTS',
  'DAILY_SHIPPING_FEES',
  'INBOUND_DETAILS',
  'SKU_TURNOVER',
]);

const COLUMNS_BY_REPORT: Record<ReportTypeKey, readonly ExportColumnSpec[]> = {
  DAILY_SUMMARY: [
    { field: 'date', header: '日期' },
    { field: 'inboundOrders', header: '入库单数' },
    { field: 'receivedUnits', header: '实收件数' },
    { field: 'outboundCreated', header: '新建出库单' },
    { field: 'outboundShipped', header: '签出单数' },
    { field: 'shippedUnits', header: '签出件数' },
    { field: 'returnOrders', header: '退件单数' },
    { field: 'returnUnits', header: '退件件数' },
  ],
  DAILY_SHIPMENTS: [
    { field: 'date', header: '发货日期' },
    { field: 'carrier', header: '承运商' },
    { field: 'orderCount', header: '发货票数' },
    { field: 'totalUnits', header: '发货件数' },
    { field: 'totalActualWeightKg', header: '总实重(kg)' },
    { field: 'totalBillingWeightKg', header: '总计费重(kg)' },
  ],
  DAILY_SHIPPING_FEES: [
    { field: 'date', header: '日期' },
    { field: 'customerCode', header: '客户编码' },
    { field: 'customerName', header: '客户名称' },
    { field: 'shippedOrders', header: '签出票数' },
    { field: 'shippingFeeTotal', header: '运费/履约费合计' },
    { field: 'packagingFeeTotal', header: '包材费合计' },
    { field: 'grandTotal', header: '总费用' },
  ],
  INBOUND_DETAILS: [
    { field: 'receivingNo', header: '收货单号', isTextIdentifier: true },
    { field: 'warehouseCode', header: '仓库编码' },
    { field: 'customerCode', header: '客户编码' },
    { field: 'customerName', header: '客户名称' },
    { field: 'storageType', header: '存储类型' },
    { field: 'status', header: '状态' },
    { field: 'trackingNo', header: '运单号', isTextIdentifier: true },
    { field: 'sku', header: 'SKU', isTextIdentifier: true },
    { field: 'externalSkuId', header: 'SKU ID', isTextIdentifier: true },
    { field: 'productName', header: '品名' },
    { field: 'expectedQty', header: '预报数量' },
    { field: 'receivedQty', header: '实收数量' },
    { field: 'varianceQty', header: '差异' },
    { field: 'createdAt', header: '创建时间' },
    { field: 'completedAt', header: '收货完成时间' },
  ],
  SKU_TURNOVER: [
    { field: 'sku', header: 'SKU', isTextIdentifier: true },
    { field: 'externalSkuId', header: 'SKU ID', isTextIdentifier: true },
    { field: 'productName', header: '品名' },
    { field: 'customerCode', header: '客户编码' },
    { field: 'onHandQty', header: '当前库存' },
    { field: 'availableQty', header: '可用库存' },
    { field: 'shippedUnits', header: '周期销量' },
    { field: 'turnoverRatePct', header: '动销率(%)' },
    { field: 'daysOfSupply', header: '可售天数(DOS)' },
    { field: 'movementClass', header: '动销分层' },
  ],
};

@Injectable()
export class ReportExportHandler implements ExportHandler {
  readonly entityType = 'REPORT' as const;
  readonly allowedRoles = [
    'SUPER_ADMIN',
    'WAREHOUSE_ADMIN',
    'OPERATOR',
    'CUSTOMER_SERVICE',
    'FINANCE',
  ] as const;
  readonly supportedFormats = ['XLSX', 'CSV'] as const;
  readonly maxRows = 50_000;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => ReportsService))
    private readonly reports: ReportsService,
  ) {}

  private extractReportArgs(payload: ExportJobPayload): {
    reportType: ReportTypeKey;
    filter: ReportFilter;
  } {
    const rawType = payload.options?.reportType ?? payload.filters?.reportType;
    if (typeof rawType !== 'string' || !VALID_REPORT_TYPES.has(rawType as ReportTypeKey)) {
      throw new BadRequestException(`不支持的报表类型：${String(rawType ?? '')}`);
    }
    const f = payload.filters ?? {};
    const filter: ReportFilter = {
      startDate: typeof f.startDate === 'string' ? f.startDate : undefined,
      endDate: typeof f.endDate === 'string' ? f.endDate : undefined,
      customerId: typeof f.customerId === 'string' && f.customerId.trim() ? f.customerId.trim() : undefined,
    };
    return { reportType: rawType as ReportTypeKey, filter };
  }

  private resolveDateRange(filter: ReportFilter) {
    const end = filter.endDate ? new Date(`${filter.endDate.slice(0, 10)}T23:59:59.999Z`) : new Date();
    const start = filter.startDate
      ? new Date(`${filter.startDate.slice(0, 10)}T00:00:00.000Z`)
      : new Date(end.getTime() - 29 * 24 * 60 * 60 * 1000);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
      throw new BadRequestException('日期区间无效');
    }
    return { start, end };
  }

  private inboundWhere(filter: ReportFilter, ctx: ResolvedExportContext) {
    const { start, end } = this.resolveDateRange(filter);
    return {
      receivingOrder: {
        ...(ctx.warehouseId ? { warehouseId: ctx.warehouseId } : {}),
        ...(filter.customerId ? { customerId: filter.customerId } : {}),
        createdAt: { gte: start, lte: end },
      },
    };
  }

  async count(payload: ExportJobPayload, ctx: ResolvedExportContext): Promise<number> {
    const { reportType, filter } = this.extractReportArgs(payload);
    if (reportType === 'INBOUND_DETAILS') {
      return this.prisma.receivingItem.count({ where: this.inboundWhere(filter, ctx) });
    }
    // Pass explicit warehouse scope (null or warehouseId) — never rely on ALS.
    const rows = await this.fetchAggregatedReport(reportType, filter, ctx.warehouseId);
    return rows.length;
  }

  private async fetchAggregatedReport(
    reportType: Exclude<ReportTypeKey, 'INBOUND_DETAILS'>,
    filter: ReportFilter,
    warehouseScope: string | null,
  ): Promise<Array<Record<string, unknown>>> {
    switch (reportType) {
      case 'DAILY_SUMMARY':
        return this.reports.dailySummary(filter, warehouseScope);
      case 'DAILY_SHIPMENTS':
        return this.reports.dailyShipments(filter, warehouseScope);
      case 'DAILY_SHIPPING_FEES':
        return this.reports.dailyShippingFees(filter, warehouseScope);
      case 'SKU_TURNOVER':
        return this.reports.skuTurnover(filter, warehouseScope);
    }
  }

  async writeToFile(
    payload: ExportJobPayload,
    fileFormat: ExportFileFormat,
    ctx: ResolvedExportContext,
    targetFilePath: string,
    onProgress: (processedRows: number) => Promise<void>,
  ): Promise<StreamWriteResult> {
    const format = fileFormat === 'XLSX' ? 'XLSX' : 'CSV';
    const { reportType, filter } = this.extractReportArgs(payload);
    const columns = COLUMNS_BY_REPORT[reportType];

    const { rowCount, sizeBytes } = await writeTabularExport({
      targetFilePath,
      fileFormat: format,
      sheetName: reportType,
      columns,
      produceRows: async (emit) => {
        if (reportType === 'INBOUND_DETAILS') {
          // Cursor-based streaming removes the legacy `take: 1000` silent truncation.
          const where = this.inboundWhere(filter, ctx);
          let cursorId: string | undefined;
          let emitted = 0;

          while (true) {
            const batch = await this.prisma.receivingItem.findMany({
              where,
              orderBy: { id: 'asc' },
              take: BATCH_SIZE,
              ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
              include: {
                product: { select: { sku: true, externalSkuId: true, name: true } },
                receivingOrder: {
                  select: {
                    receivingNo: true,
                    trackingNo: true,
                    status: true,
                    storageType: true,
                    completedAt: true,
                    createdAt: true,
                    customer: { select: { code: true, name: true } },
                    warehouse: { select: { code: true } },
                  },
                },
              },
            });
            if (batch.length === 0) break;

            for (const r of batch) {
              await emit({
                receivingNo: r.receivingOrder.receivingNo,
                warehouseCode: r.receivingOrder.warehouse.code,
                customerCode: r.receivingOrder.customer.code,
                customerName: r.receivingOrder.customer.name,
                storageType: r.receivingOrder.storageType,
                status: r.receivingOrder.status,
                trackingNo: r.receivingOrder.trackingNo ?? '',
                sku: r.product.sku,
                externalSkuId: r.product.externalSkuId ?? '',
                productName: r.product.name,
                expectedQty: r.expectedQty,
                receivedQty: r.receivedQty,
                varianceQty: r.receivedQty - r.expectedQty,
                createdAt: formatExportTimestamp(r.receivingOrder.createdAt, ctx.timezone),
                completedAt: formatExportTimestamp(r.receivingOrder.completedAt, ctx.timezone),
              });
              emitted += 1;
              if (emitted % 1000 === 0) await onProgress(emitted);
            }

            cursorId = batch[batch.length - 1].id;
            if (batch.length < BATCH_SIZE) break;
          }
          return;
        }

        const rows = await this.fetchAggregatedReport(reportType, filter, ctx.warehouseId);
        let emitted = 0;
        for (const r of rows) {
          await emit(r);
          emitted += 1;
          if (emitted % 1000 === 0) await onProgress(emitted);
        }
      },
    });

    const ext = extensionForFormat(format);
    return {
      fileName: `report-${reportType.toLowerCase()}.${ext}`,
      mimeType: MIME_TYPE_BY_FORMAT[format],
      rowCount,
      sizeBytes,
    };
  }
}
