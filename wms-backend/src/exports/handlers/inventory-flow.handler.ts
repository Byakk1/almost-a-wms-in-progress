import { Injectable } from '@nestjs/common';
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
  { field: 'createdAt', header: '变动时间' },
  { field: 'warehouseCode', header: '仓库编码' },
  { field: 'customerCode', header: '客户编码' },
  { field: 'customerName', header: '客户名称' },
  { field: 'sku', header: 'SKU', isTextIdentifier: true },
  { field: 'productName', header: '商品名称' },
  { field: 'locationCode', header: '库位编码' },
  { field: 'batchNo', header: '批次号', isTextIdentifier: true },
  { field: 'type', header: '流水类型' },
  { field: 'qtyBefore', header: '变动前数量' },
  { field: 'qtyChange', header: '变动数量' },
  { field: 'qtyAfter', header: '变动后数量' },
  { field: 'refType', header: '关联单据类型' },
  { field: 'refNo', header: '关联单号', isTextIdentifier: true },
  { field: 'reason', header: '原因备注' },
  { field: 'operatorName', header: '操作人' },
];

function parseDateBound(raw: unknown, isEnd: boolean): Date | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const s = raw.trim();
  const iso = s.length <= 10 ? `${s}T${isEnd ? '23:59:59.999' : '00:00:00.000'}Z` : s;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

@Injectable()
export class InventoryFlowExportHandler implements ExportHandler {
  readonly entityType = 'INVENTORY_FLOW' as const;
  readonly allowedRoles = [
    'SUPER_ADMIN',
    'WAREHOUSE_ADMIN',
    'OPERATOR',
    'CUSTOMER_SERVICE',
    'FINANCE',
    'CUSTOMER',
  ] as const;
  readonly supportedFormats = ['XLSX', 'CSV'] as const;
  readonly maxRows = 100_000;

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
      }
    }

    if (Array.isArray(payload.selectedIds) && payload.selectedIds.length > 0) {
      where.id = { in: payload.selectedIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) };
    }
    if (typeof f.productId === 'string' && f.productId.trim()) {
      where.productId = f.productId.trim();
    }
    if (typeof f.locationId === 'string' && f.locationId.trim()) {
      where.locationId = f.locationId.trim();
    }
    if (typeof f.type === 'string' && f.type.trim()) {
      where.type = f.type.trim();
    }
    if (typeof f.refNo === 'string' && f.refNo.trim()) {
      where.refNo = { contains: f.refNo.trim(), mode: 'insensitive' };
    }

    const startDate = parseDateBound(f.startDate, false);
    const endDate = parseDateBound(f.endDate, true);
    if (startDate || endDate) {
      where.createdAt = {
        ...(startDate ? { gte: startDate } : {}),
        ...(endDate ? { lte: endDate } : {}),
      };
    }

    return where;
  }

  async count(payload: ExportJobPayload, ctx: ResolvedExportContext): Promise<number> {
    const where = this.buildWhere(payload, ctx);
    return this.prisma.inventoryTransaction.count({ where: where as any });
  }

  /**
   * InventoryTransaction has NO Prisma relations (scalar FK columns only).
   * For every 1,000-row cursor batch, collect unique non-null IDs and run 4 parallel findMany lookups.
   */
  async writeToFile(
    payload: ExportJobPayload,
    fileFormat: ExportFileFormat,
    ctx: ResolvedExportContext,
    targetFilePath: string,
    onProgress: (processedRows: number) => Promise<void>,
  ): Promise<StreamWriteResult> {
    const format = fileFormat === 'XLSX' ? 'XLSX' : 'CSV';
    const where = this.buildWhere(payload, ctx);
    const columns =
      ctx.visibility === 'CUSTOMER'
        ? STAFF_COLUMNS.filter((c) => c.field !== 'locationCode' && c.field !== 'operatorName')
        : STAFF_COLUMNS;

    const { rowCount, sizeBytes } = await writeTabularExport({
      targetFilePath,
      fileFormat: format,
      sheetName: 'Inventory Flow',
      columns,
      produceRows: async (emit) => {
        let cursorId: string | undefined;
        let emitted = 0;

        while (true) {
          const batch = await this.prisma.inventoryTransaction.findMany({
            where: where as any,
            orderBy: { id: 'asc' },
            take: BATCH_SIZE,
            ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
          });
          if (batch.length === 0) break;

          const warehouseIds = [...new Set(batch.map((r) => r.warehouseId).filter(Boolean))];
          const customerIds = [...new Set(batch.map((r) => r.customerId).filter((x): x is string => Boolean(x)))];
          const productIds = [...new Set(batch.map((r) => r.productId).filter(Boolean))];
          const locationIds = [...new Set(batch.map((r) => r.locationId).filter((x): x is string => Boolean(x)))];

          const [warehouses, customers, products, locations] = await Promise.all([
            warehouseIds.length
              ? this.prisma.warehouse.findMany({
                  where: { id: { in: warehouseIds } },
                  select: { id: true, code: true },
                })
              : Promise.resolve([] as Array<{ id: string; code: string }>),
            customerIds.length
              ? this.prisma.customer.findMany({
                  where: { id: { in: customerIds } },
                  select: { id: true, code: true, name: true },
                })
              : Promise.resolve([] as Array<{ id: string; code: string; name: string }>),
            productIds.length
              ? this.prisma.product.findMany({
                  where: { id: { in: productIds } },
                  select: { id: true, sku: true, name: true },
                })
              : Promise.resolve([] as Array<{ id: string; sku: string; name: string }>),
            locationIds.length
              ? this.prisma.location.findMany({
                  where: { id: { in: locationIds } },
                  select: { id: true, code: true },
                })
              : Promise.resolve([] as Array<{ id: string; code: string }>),
          ]);

          const whMap = new Map<string, { id: string; code: string }>(warehouses.map((w) => [w.id, w]));
          const custMap = new Map<string, { id: string; code: string; name: string }>(customers.map((c) => [c.id, c]));
          const prodMap = new Map<string, { id: string; sku: string; name: string }>(products.map((p) => [p.id, p]));
          const locMap = new Map<string, { id: string; code: string }>(locations.map((l) => [l.id, l]));

          for (const r of batch) {
            const wh = whMap.get(r.warehouseId);
            const cust = r.customerId ? custMap.get(r.customerId) : undefined;
            const prod = prodMap.get(r.productId);
            const loc = r.locationId ? locMap.get(r.locationId) : undefined;
            await emit({
              createdAt: formatExportTimestamp(r.createdAt, ctx.timezone),
              warehouseCode: wh?.code ?? '',
              customerCode: cust?.code ?? '',
              customerName: cust?.name ?? '',
              sku: prod?.sku ?? '',
              productName: prod?.name ?? '',
              locationCode: loc?.code ?? '',
              batchNo: r.batchNo ?? '',
              type: r.type,
              qtyBefore: r.qtyBefore,
              qtyChange: r.qtyChange,
              qtyAfter: r.qtyAfter,
              refType: r.refType ?? '',
              refNo: r.refNo ?? '',
              reason: r.reason ?? '',
              operatorName: r.operatorName ?? '',
            });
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
      fileName: `inventory-flow.${ext}`,
      mimeType: MIME_TYPE_BY_FORMAT[format],
      rowCount,
      sizeBytes,
    };
  }
}
