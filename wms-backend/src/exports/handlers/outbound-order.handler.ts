import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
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

export interface ExportColumnDef {
  field: string;
  header: string;
  level?: 'ORDER' | 'LINE';
}

export const ORDER_EXPORT_FIELDS: readonly ExportColumnDef[] = [
  // ─── Order & Reference Identifiers ───────────────────
  { field: 'orderNo', header: 'W.H. Order No. (仓库出库单号)', level: 'ORDER' },
  { field: 'platformRef', header: 'Order No. (平台订单号)', level: 'ORDER' },
  { field: 'customerRef', header: 'Client Ref No. (客户参考号)', level: 'ORDER' },
  { field: 'inboundOrderNo', header: 'Inbound Order No. (关联入库单号)', level: 'ORDER' },
  { field: 'status', header: '状态', level: 'ORDER' },
  // ─── Customer & Shipper ──────────────────────────────
  { field: 'customerCode', header: '客户编码', level: 'ORDER' },
  { field: 'customerName', header: '客户名称', level: 'ORDER' },
  { field: 'shipperId', header: 'ShipperID (发货人ID)', level: 'ORDER' },
  { field: 'shipperNameZh', header: 'ShipperName(CN) (发货人中文名)', level: 'ORDER' },
  { field: 'shipperNameEn', header: 'ShipperName(EN) (发货人英文名)', level: 'ORDER' },
  // ─── Warehouse, Source & Fulfillment ─────────────────
  { field: 'warehouseCode', header: 'Warehouse Code (仓库编码)', level: 'ORDER' },
  { field: 'warehouseAddress', header: 'Warehouse Address (仓库地址)', level: 'ORDER' },
  { field: 'platformCode', header: 'Platform (销售平台)', level: 'ORDER' },
  { field: 'platformBatchNo', header: '平台发货批次', level: 'ORDER' },
  { field: 'orderSource', header: 'Order Source (订单来源)', level: 'ORDER' },
  { field: 'pickingType', header: 'Picking Type (拣货类型)', level: 'ORDER' },
  // ─── Logistics, Tracking & Multi-Package ─────────────
  { field: 'serviceName', header: 'Service Name (物流服务名)', level: 'ORDER' },
  { field: 'carrier', header: '承运商', level: 'ORDER' },
  { field: 'trackingNo', header: 'Tracking No. (主跟踪号)', level: 'ORDER' },
  { field: 'trackingNo1', header: 'Tracking No.1 (副跟踪号)', level: 'ORDER' },
  { field: 'multiPackage', header: 'Multiple Package Shipment (是否多包裹)', level: 'ORDER' },
  // ─── Consignee ───────────────────────────────────────
  { field: 'recipientName', header: '收件人', level: 'ORDER' },
  { field: 'recipientCountry', header: 'Consignee Country (收件国家)', level: 'ORDER' },
  { field: 'recipientProvince', header: 'Consignee Province/State (收件省/州)', level: 'ORDER' },
  { field: 'recipientCity', header: 'Consignee City (收件城市)', level: 'ORDER' },
  { field: 'recipientZip', header: 'Consignee Zip Code (收件邮编)', level: 'ORDER' },
  { field: 'recipientAddress1', header: '收件地址', level: 'ORDER' },
  // ─── Order-Level Summable Metrics (Fee / Weight / Volume / Qty) ─
  { field: 'fee', header: 'Fee (预估/订单费用)', level: 'ORDER' },
  { field: 'productTotalQty', header: 'Product Total Quantity (商品总件数)', level: 'ORDER' },
  { field: 'totalWeightKg', header: 'Product Total Weight(KG) (商品预估总重)', level: 'ORDER' },
  { field: 'totalVolumeCbm', header: 'Product Total Volume(CBM) (商品预估总体积)', level: 'ORDER' },
  { field: 'packageActualWeight', header: 'Package Actual Weight (包裹实重KG)', level: 'ORDER' },
  { field: 'packageBillingWeight', header: 'Package Actual Billing Weight (包裹计费重KG)', level: 'ORDER' },
  { field: 'packageActualVolume', header: 'Package Actual Volume (包裹实体积CBM)', level: 'ORDER' },
  // ─── Order Summary & Timestamps ──────────────────────
  { field: 'skuSummary', header: 'SKU明细汇总', level: 'ORDER' },
  { field: 'createdAt', header: 'Created Time (创建时间)', level: 'ORDER' },
  { field: 'submittedAt', header: 'Submission Time (提交时间)', level: 'ORDER' },
  { field: 'shippedAt', header: 'Outbound Time (出库签出时间)', level: 'ORDER' },
  // ─── Line-Item Fields (11 fields, expanded in LINE_DETAIL mode) ─
  { field: 'skuNumber', header: 'SKU Number (商品SKU编码)', level: 'LINE' },
  { field: 'externalSkuId', header: 'SKU ID (外部SKU ID)', level: 'LINE' },
  { field: 'nameZh', header: 'Name(CN) (中文品名)', level: 'LINE' },
  { field: 'nameEn', header: 'Name(En) (英文品名)', level: 'LINE' },
  { field: 'requiredQty', header: 'Quantity (订单需求数量)', level: 'LINE' },
  { field: 'shippedQty', header: 'Outbound Quantity (实际出库数量)', level: 'LINE' },
  { field: 'declaredValue', header: 'Declare Value (申报价值)', level: 'LINE' },
  { field: 'currency', header: 'Currency (申报币种)', level: 'LINE' },
  { field: 'hasShippingBag', header: 'Shipping Bag Packed (自带物流袋)', level: 'LINE' },
  { field: 'productWeight', header: 'Product Weight (单品重量)', level: 'LINE' },
  { field: 'weightUnit', header: 'Weight Unit (重量单位)', level: 'LINE' },
] as const;

export const ALLOWED_ORDER_EXPORT_FIELDS = new Set(ORDER_EXPORT_FIELDS.map((c) => c.field));
export const LINE_LEVEL_ORDER_FIELDS = new Set(
  ORDER_EXPORT_FIELDS.filter((c) => c.level === 'LINE').map((c) => c.field),
);

/**
 * Order-level summable columns blanked out on the 2nd+ item row in LINE_DETAIL
 * mode so Excel SUM() never double-counts order freight, weight, volume, or totals.
 */
export const ORDER_SUMMABLE_FIELDS = new Set([
  'fee',
  'productTotalQty',
  'totalWeightKg',
  'totalVolumeCbm',
  'packageActualWeight',
  'packageBillingWeight',
  'packageActualVolume',
]);

/** Internal warehouse / pricing fields stripped when exporting for CUSTOMER visibility. */
export const CUSTOMER_STRIPPED_ORDER_FIELDS = new Set([
  'pickingType',
  'platformBatchNo',
  'fee',
]);

const BATCH_SIZE = 500;
const ALLOWED_DATE_FIELDS = new Set(['createdAt', 'submittedAt', 'shippedAt']);

function parseDateBound(raw: unknown, isEnd: boolean): Date | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const s = raw.trim();
  const iso = s.length <= 10 ? `${s}T${isEnd ? '23:59:59.999' : '00:00:00.000'}Z` : s;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

@Injectable()
export class OutboundOrderExportHandler implements ExportHandler {
  readonly entityType = 'OUTBOUND_ORDER' as const;
  readonly allowedRoles = [
    'SUPER_ADMIN',
    'WAREHOUSE_ADMIN',
    'OPERATOR',
    'CUSTOMER_SERVICE',
    'FINANCE',
    'CUSTOMER',
  ] as const;
  readonly supportedFormats = ['XLSX', 'CSV'] as const;
  readonly maxRows = 50_000;

  constructor(private readonly prisma: PrismaService) {}

  buildWhere(payload: ExportJobPayload, ctx: ResolvedExportContext): Record<string, unknown> {
    const f = payload.filters ?? {};
    const where: Record<string, unknown> = {};

    if (ctx.visibility === 'CUSTOMER' && ctx.customerId) {
      where.customerId = ctx.customerId;
      if (typeof f.warehouseId === 'string' && f.warehouseId.trim()) {
        where.warehouseId = f.warehouseId.trim();
      }
    } else {
      if (ctx.warehouseId) {
        where.warehouseId = ctx.warehouseId;
      } else if (typeof f.warehouseId === 'string' && f.warehouseId.trim()) {
        where.warehouseId = f.warehouseId.trim();
      }
      if (typeof f.customerId === 'string' && f.customerId.trim()) {
        where.customerId = f.customerId.trim();
      } else if (typeof f.customerName === 'string' && f.customerName.trim()) {
        where.customer = { name: { contains: f.customerName.trim(), mode: 'insensitive' } };
      }
    }

    if (Array.isArray(payload.selectedIds) && payload.selectedIds.length > 0) {
      where.id = { in: payload.selectedIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) };
    }

    if (typeof f.status === 'string' && f.status.trim()) where.status = f.status.trim();
    if (typeof f.carrier === 'string' && f.carrier.trim()) where.carrier = f.carrier.trim();
    if (typeof f.platformBatchNo === 'string' && f.platformBatchNo.trim()) {
      where.platformBatchNo = f.platformBatchNo.trim();
    }

    // Schema column on OutboundOrder is `creator` (accept `createdBy` as an alias).
    const creatorFilter =
      (typeof f.creator === 'string' && f.creator.trim()) ||
      (typeof f.createdBy === 'string' && f.createdBy.trim()) ||
      '';
    if (creatorFilter) {
      where.creator = { contains: creatorFilter, mode: 'insensitive' };
    }

    const q =
      (typeof f.q === 'string' && f.q.trim()) ||
      (typeof f.orderNo === 'string' && f.orderNo.trim()) ||
      '';
    if (q) {
      where.OR = [
        { orderNo: { contains: q, mode: 'insensitive' } },
        { trackingNo: { contains: q, mode: 'insensitive' } },
        { customerRef: { contains: q, mode: 'insensitive' } },
        { platformRef: { contains: q, mode: 'insensitive' } },
      ];
    }

    const dateField =
      typeof f.dateField === 'string' && ALLOWED_DATE_FIELDS.has(f.dateField)
        ? f.dateField
        : 'createdAt';
    const startDate = parseDateBound(f.startDate, false);
    const endDate = parseDateBound(f.endDate, true);
    if (startDate || endDate) {
      where[dateField] = {
        ...(startDate ? { gte: startDate } : {}),
        ...(endDate ? { lte: endDate } : {}),
      };
    }

    return where;
  }

  private async resolveColumnsAndMode(
    payload: ExportJobPayload,
    ctx: ResolvedExportContext,
  ): Promise<{
    exportMode: 'ORDER_SUMMARY' | 'LINE_DETAIL';
    columns: ExportColumnSpec[];
  }> {
    const templateId = payload.templateId?.trim();
    if (ctx.visibility === 'CUSTOMER' && templateId) {
      throw new ForbiddenException('客户门户暂不支持使用内部导出模板');
    }
    let customColumns: ExportColumnDef[] | null = null;
    if (templateId) {
      const tpl = await this.prisma.orderExportTemplate.findUnique({ where: { id: templateId } });
      if (!tpl) throw new NotFoundException('指定的导出模板不存在');
      customColumns = JSON.parse(tpl.columnsJson) as ExportColumnDef[];
    }

    const templateHasLineFields =
      customColumns?.some((c) => LINE_LEVEL_ORDER_FIELDS.has(c.field)) ?? false;
    const requestedMode = payload.options?.exportMode;
    const exportMode: 'ORDER_SUMMARY' | 'LINE_DETAIL' =
      requestedMode === 'LINE_DETAIL' || requestedMode === 'ORDER_SUMMARY'
        ? requestedMode
        : templateHasLineFields
          ? 'LINE_DETAIL'
          : 'ORDER_SUMMARY';

    const rawColumns =
      customColumns ??
      (exportMode === 'LINE_DETAIL'
        ? ORDER_EXPORT_FIELDS.filter((c) => c.field !== 'skuSummary')
        : ORDER_EXPORT_FIELDS.filter((c) => c.level !== 'LINE'));

    const filteredColumns =
      ctx.visibility === 'CUSTOMER'
        ? rawColumns.filter((c) => !CUSTOMER_STRIPPED_ORDER_FIELDS.has(c.field))
        : rawColumns;

    const columns: ExportColumnSpec[] = filteredColumns.map((c) => ({
      field: c.field,
      header: c.header,
    }));

    return { exportMode, columns };
  }

  async count(payload: ExportJobPayload, ctx: ResolvedExportContext): Promise<number> {
    const where = this.buildWhere(payload, ctx);
    const { exportMode } = await this.resolveColumnsAndMode(payload, ctx);

    if (exportMode === 'LINE_DETAIL') {
      // Exact row count emitted in LINE_DETAIL: 1 row per OutboundItem + 1 row for any 0-item order.
      const [itemCount, emptyOrderCount] = await Promise.all([
        this.prisma.outboundItem.count({ where: { outboundOrder: where as any } }),
        this.prisma.outboundOrder.count({
          where: { ...(where as any), items: { none: {} } },
        }),
      ]);
      return itemCount + emptyOrderCount;
    }

    return this.prisma.outboundOrder.count({ where: where as any });
  }

  async writeToFile(
    payload: ExportJobPayload,
    fileFormat: ExportFileFormat,
    ctx: ResolvedExportContext,
    targetFilePath: string,
    onProgress: (processedRows: number) => Promise<void>,
  ): Promise<StreamWriteResult> {
    const format = fileFormat === 'XLSX' ? 'XLSX' : 'CSV';
    const { exportMode, columns } = await this.resolveColumnsAndMode(payload, ctx);

    const where = this.buildWhere(payload, ctx);

    const { rowCount, sizeBytes } = await writeTabularExport({
      targetFilePath,
      fileFormat: format,
      sheetName: exportMode === 'LINE_DETAIL' ? 'Outbound Lines' : 'Outbound Orders',
      columns,
      produceRows: async (emit) => {
        let cursorId: string | undefined;
        let emitted = 0;

        while (true) {
          const batch = await this.prisma.outboundOrder.findMany({
            where: where as any,
            orderBy: { id: 'asc' },
            take: BATCH_SIZE,
            ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
            include: {
              customer: { select: { code: true, name: true } },
              warehouse: { select: { code: true, address: true } },
              items: {
                include: {
                  product: {
                    select: {
                      sku: true,
                      externalSkuId: true,
                      nameZh: true,
                      nameEn: true,
                      declaredValue: true,
                      currency: true,
                      hasShippingBag: true,
                      weight: true,
                      weightUnit: true,
                    },
                  },
                },
              },
            },
          });

          if (batch.length === 0) break;

          for (const o of batch) {
            const items = o.items ?? [];
            const productTotalQty = items.reduce((sum, it) => sum + (it.requiredQty ?? 0), 0);
            const baseOrderRow: Record<string, unknown> = {
              orderNo: o.orderNo,
              platformRef: o.platformRef ?? '',
              customerRef: o.customerRef ?? '',
              inboundOrderNo: o.inboundOrderNo ?? '',
              status: o.status,
              customerCode: o.customer?.code ?? '',
              customerName: o.customer?.name ?? '',
              shipperId: o.shipperId ?? '',
              shipperNameZh: o.shipperNameZh ?? '',
              shipperNameEn: o.shipperNameEn ?? '',
              warehouseCode: o.warehouse?.code ?? '',
              warehouseAddress: o.warehouse?.address ?? '',
              platformCode: o.platformCode ?? '',
              platformBatchNo: o.platformBatchNo ?? '',
              orderSource: o.orderSource ?? '',
              pickingType: o.pickingType ?? '',
              serviceName: o.serviceName ?? '',
              carrier: o.carrier ?? '',
              trackingNo: o.trackingNo ?? '',
              trackingNo1: o.trackingNo1 ?? '',
              multiPackage: o.multiPackage ? 'Y' : 'N',
              recipientName: o.recipientName ?? '',
              recipientCountry: o.recipientCountry ?? '',
              recipientProvince: o.recipientProvince ?? '',
              recipientCity: o.recipientCity ?? '',
              recipientZip: o.recipientZip ?? '',
              recipientAddress1: o.recipientAddress1 ?? '',
              fee: o.fee !== null && o.fee !== undefined ? Number(o.fee) : '',
              productTotalQty,
              totalWeightKg: o.totalWeightKg !== null && o.totalWeightKg !== undefined ? Number(o.totalWeightKg) : '',
              totalVolumeCbm: o.totalVolumeCbm !== null && o.totalVolumeCbm !== undefined ? Number(o.totalVolumeCbm) : '',
              packageActualWeight:
                o.packageActualWeight !== null && o.packageActualWeight !== undefined
                  ? Number(o.packageActualWeight)
                  : '',
              packageBillingWeight:
                o.packageBillingWeight !== null && o.packageBillingWeight !== undefined
                  ? Number(o.packageBillingWeight)
                  : '',
              packageActualVolume:
                o.packageActualVolume !== null && o.packageActualVolume !== undefined
                  ? Number(o.packageActualVolume)
                  : '',
              skuSummary: items.map((it) => `${it.product?.sku ?? ''}x${it.requiredQty}`).join('; '),
              createdAt: formatExportTimestamp(o.createdAt, ctx.timezone),
              submittedAt: formatExportTimestamp(o.submittedAt, ctx.timezone),
              shippedAt: formatExportTimestamp(o.shippedAt, ctx.timezone),
            };

            if (exportMode === 'LINE_DETAIL' && items.length > 0) {
              for (let idx = 0; idx < items.length; idx += 1) {
                const it = items[idx];
                const declaredVal = it.declaredValue ?? it.product?.declaredValue;
                const lineRow: Record<string, unknown> = {
                  ...baseOrderRow,
                  skuNumber: it.product?.sku ?? '',
                  externalSkuId: it.product?.externalSkuId ?? '',
                  nameZh: it.product?.nameZh ?? '',
                  nameEn: it.product?.nameEn ?? '',
                  requiredQty: it.requiredQty,
                  shippedQty: it.shippedQty ?? 0,
                  declaredValue: declaredVal !== null && declaredVal !== undefined ? Number(declaredVal) : '',
                  currency: it.currency ?? it.product?.currency ?? '',
                  hasShippingBag: it.product?.hasShippingBag ? 'Y' : 'N',
                  productWeight:
                    it.product?.weight !== null && it.product?.weight !== undefined
                      ? Number(it.product.weight)
                      : '',
                  weightUnit: it.product?.weightUnit ?? '',
                };
                if (idx > 0) {
                  for (const key of ORDER_SUMMABLE_FIELDS) {
                    lineRow[key] = '';
                  }
                }
                await emit(lineRow);
                emitted += 1;
                if (emitted % 1000 === 0) await onProgress(emitted);
              }
            } else {
              const first = items[0];
              const declaredVal = first ? (first.declaredValue ?? first.product?.declaredValue) : null;
              const summaryRow: Record<string, unknown> = {
                ...baseOrderRow,
                skuNumber: first?.product?.sku ?? '',
                externalSkuId: first?.product?.externalSkuId ?? '',
                nameZh: first?.product?.nameZh ?? '',
                nameEn: first?.product?.nameEn ?? '',
                requiredQty: first ? first.requiredQty : '',
                shippedQty: first ? (first.shippedQty ?? 0) : '',
                declaredValue: declaredVal !== null && declaredVal !== undefined ? Number(declaredVal) : '',
                currency: first ? (first.currency ?? first.product?.currency ?? '') : '',
                hasShippingBag: first ? (first.product?.hasShippingBag ? 'Y' : 'N') : '',
                productWeight:
                  first?.product?.weight !== null && first?.product?.weight !== undefined
                    ? Number(first.product.weight)
                    : '',
                weightUnit: first?.product?.weightUnit ?? '',
              };
              await emit(summaryRow);
              emitted += 1;
              if (emitted % 1000 === 0) await onProgress(emitted);
            }
          }

          cursorId = batch[batch.length - 1].id;
          if (batch.length < BATCH_SIZE) break;
        }
      },
    });

    const modeSuffix = exportMode === 'LINE_DETAIL' ? 'lines' : 'orders';
    const ext = extensionForFormat(format);
    return {
      fileName: `outbound-${modeSuffix}.${ext}`,
      mimeType: MIME_TYPE_BY_FORMAT[format],
      rowCount,
      sizeBytes,
    };
  }
}
