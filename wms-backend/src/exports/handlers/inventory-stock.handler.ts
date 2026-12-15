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

const DETAIL_COLUMNS: readonly ExportColumnSpec[] = [
  { field: 'warehouseCode', header: '仓库编码' },
  { field: 'customerCode', header: '客户编码' },
  { field: 'customerName', header: '客户名称' },
  { field: 'sku', header: 'SKU', isTextIdentifier: true },
  { field: 'externalSkuId', header: '外部 SKU ID', isTextIdentifier: true },
  { field: 'productName', header: '商品名称' },
  { field: 'locationCode', header: '库位编码' },
  { field: 'batchNo', header: '批次号', isTextIdentifier: true },
  { field: 'storageType', header: '仓储类型' },
  { field: 'inventoryStatus', header: '库存状态' },
  { field: 'availableQty', header: '可用数量' },
  { field: 'frozenQty', header: '冻结数量' },
  { field: 'totalQty', header: '总数量' },
  { field: 'safetyStock', header: '安全库存' },
  { field: 'unit', header: '单位' },
  { field: 'inboundDate', header: '入库日期' },
  { field: 'storageAgeDays', header: '库龄(天)' },
  { field: 'expiryDate', header: '效期' },
  { field: 'updatedAt', header: '最后更新时间' },
];

const SKU_SUMMARY_COLUMNS: readonly ExportColumnSpec[] = [
  { field: 'warehouseCode', header: '仓库编码' },
  { field: 'customerCode', header: '客户编码' },
  { field: 'customerName', header: '客户名称' },
  { field: 'sku', header: 'SKU', isTextIdentifier: true },
  { field: 'externalSkuId', header: '外部 SKU ID', isTextIdentifier: true },
  { field: 'productName', header: '商品名称' },
  { field: 'availableQty', header: '可用合计' },
  { field: 'frozenQty', header: '冻结合计' },
  { field: 'totalQty', header: '总库存合计' },
  { field: 'safetyStock', header: '安全库存' },
  { field: 'lotCount', header: '库位/批次数' },
  { field: 'maxStorageAgeDays', header: '最长库龄(天)' },
];

@Injectable()
export class InventoryStockExportHandler implements ExportHandler {
  readonly entityType = 'INVENTORY_STOCK' as const;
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
      where.totalQty = { gt: 0 };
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
    if (typeof f.sku === 'string' && f.sku.trim()) {
      where.product = { sku: { contains: f.sku.trim(), mode: 'insensitive' } };
    }
    if (typeof f.locationCode === 'string' && f.locationCode.trim()) {
      where.location = { code: { contains: f.locationCode.trim(), mode: 'insensitive' } };
    }
    if (typeof f.inventoryStatus === 'string' && f.inventoryStatus.trim()) {
      where.inventoryStatus = f.inventoryStatus.trim();
    }

    return where;
  }

  /**
   * Resolve effective Prisma `where`, enforcing exact parity with
   * `InventoryService.computeLowStockRows()` when `lowStockOnly` is enabled:
   * aggregate QUALIFIED `availableQty` per `(warehouseId, productId)` and keep
   * ONLY pairs whose warehouse-total availableQty < product.safetyStock.
   */
  private async resolveEffectiveWhere(
    payload: ExportJobPayload,
    ctx: ResolvedExportContext,
  ): Promise<{ where: Record<string, unknown>; empty: boolean }> {
    const where = this.buildWhere(payload, ctx);
    const lowStockOnly =
      payload.filters?.lowStockOnly === true || payload.filters?.lowStockOnly === 'true';
    if (!lowStockOnly) {
      return { where, empty: false };
    }

    where.inventoryStatus = 'QUALIFIED';

    // Aggregate across ALL QUALIFIED bins for the same (warehouseId, productId),
    // intentionally ignoring single-bin locationCode so multi-bin stock is summed
    // accurately before comparing against product.safetyStock.
    const aggWhere: Record<string, unknown> = {
      inventoryStatus: 'QUALIFIED',
      ...(where.warehouseId ? { warehouseId: where.warehouseId } : {}),
      ...(where.customerId ? { customerId: where.customerId } : {}),
      ...(where.customer ? { customer: where.customer } : {}),
      product: {
        ...((where.product as Record<string, unknown>) ?? {}),
        safetyStock: { gt: 0 },
      },
    };

    const grouped = await this.prisma.inventory.groupBy({
      by: ['warehouseId', 'productId'],
      where: aggWhere as any,
      _sum: { availableQty: true },
    });
    if (grouped.length === 0) {
      return { where, empty: true };
    }

    const productIds = [...new Set(grouped.map((g) => g.productId))];
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds }, safetyStock: { gt: 0 } },
      select: { id: true, safetyStock: true },
    });
    const safetyByProd = new Map(products.map((p) => [p.id, p.safetyStock]));

    const lowPairs: Array<{ warehouseId: string; productId: string }> = [];
    for (const g of grouped) {
      const safety = safetyByProd.get(g.productId) ?? 0;
      const totalAvail = g._sum.availableQty ?? 0;
      if (safety > 0 && totalAvail < safety) {
        lowPairs.push({ warehouseId: g.warehouseId, productId: g.productId });
      }
    }

    if (lowPairs.length === 0) {
      return { where, empty: true };
    }

    const existingAnd = Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : [];
    where.AND = [...existingAnd, { OR: lowPairs }];
    return { where, empty: false };
  }

  async count(payload: ExportJobPayload, ctx: ResolvedExportContext): Promise<number> {
    const { where, empty } = await this.resolveEffectiveWhere(payload, ctx);
    if (empty) return 0;

    const mode = payload.options?.mode === 'SKU_SUMMARY' ? 'SKU_SUMMARY' : 'DETAIL';
    if (mode === 'SKU_SUMMARY') {
      const groups = await this.prisma.inventory.groupBy({
        by: ['warehouseId', 'customerId', 'productId'],
        where: where as any,
      });
      return groups.length;
    }

    return this.prisma.inventory.count({ where: where as any });
  }

  async writeToFile(
    payload: ExportJobPayload,
    fileFormat: ExportFileFormat,
    ctx: ResolvedExportContext,
    targetFilePath: string,
    onProgress: (processedRows: number) => Promise<void>,
  ): Promise<StreamWriteResult> {
    const format = fileFormat === 'XLSX' ? 'XLSX' : 'CSV';
    const mode = payload.options?.mode === 'SKU_SUMMARY' ? 'SKU_SUMMARY' : 'DETAIL';
    const { where, empty } = await this.resolveEffectiveWhere(payload, ctx);
    const nowMs = Date.now();
    const calcAgeDays = (inboundDate?: Date | null, createdAt?: Date | null): number => {
      const ref = inboundDate ?? createdAt;
      if (!ref) return 0;
      return Math.max(0, Math.floor((nowMs - ref.getTime()) / 86_400_000));
    };

    if (mode === 'SKU_SUMMARY') {
      const aggMap = new Map<
        string,
        {
          warehouseCode: string;
          customerCode: string;
          customerName: string;
          sku: string;
          externalSkuId: string;
          productName: string;
          availableQty: number;
          frozenQty: number;
          totalQty: number;
          safetyStock: number;
          lotCount: number;
          maxStorageAgeDays: number;
        }
      >();

      if (!empty) {
        let cursorId: string | undefined;
        while (true) {
          const batch = await this.prisma.inventory.findMany({
            where: where as any,
            orderBy: { id: 'asc' },
            take: BATCH_SIZE,
            ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
            include: {
              warehouse: { select: { code: true } },
              customer: { select: { code: true, name: true } },
              product: { select: { sku: true, externalSkuId: true, name: true, safetyStock: true } },
            },
          });
          if (batch.length === 0) break;

          for (const r of batch) {
            const key = `${r.warehouseId}:${r.customerId}:${r.productId}`;
            const age = calcAgeDays(r.inboundDate, r.createdAt);
            const safety = r.product.safetyStock > 0 ? r.product.safetyStock : r.safetyStock;
            const prev = aggMap.get(key) ?? {
              warehouseCode: r.warehouse.code,
              customerCode: r.customer.code,
              customerName: r.customer.name,
              sku: r.product.sku,
              externalSkuId: r.product.externalSkuId ?? '',
              productName: r.product.name,
              availableQty: 0,
              frozenQty: 0,
              totalQty: 0,
              safetyStock: safety,
              lotCount: 0,
              maxStorageAgeDays: 0,
            };
            prev.availableQty += r.availableQty;
            prev.frozenQty += r.frozenQty;
            prev.totalQty += r.totalQty;
            prev.lotCount += 1;
            prev.maxStorageAgeDays = Math.max(prev.maxStorageAgeDays, age);
            aggMap.set(key, prev);
          }

          cursorId = batch[batch.length - 1].id;
          if (batch.length < BATCH_SIZE) break;
        }
      }

      const summaryRows = [...aggMap.values()];

      const { rowCount, sizeBytes } = await writeTabularExport({
        targetFilePath,
        fileFormat: format,
        sheetName: 'SKU Stock Summary',
        columns: SKU_SUMMARY_COLUMNS,
        produceRows: async (emit) => {
          let emitted = 0;
          for (const row of summaryRows) {
            await emit(row);
            emitted += 1;
            if (emitted % 1000 === 0) await onProgress(emitted);
          }
        },
      });

      const ext = extensionForFormat(format);
      return {
        fileName: `inventory-sku-summary.${ext}`,
        mimeType: MIME_TYPE_BY_FORMAT[format],
        rowCount,
        sizeBytes,
      };
    }

    const columns =
      ctx.visibility === 'CUSTOMER'
        ? DETAIL_COLUMNS.filter((c) => c.field !== 'locationCode')
        : DETAIL_COLUMNS;

    const { rowCount, sizeBytes } = await writeTabularExport({
      targetFilePath,
      fileFormat: format,
      sheetName: 'Inventory Stock',
      columns,
      produceRows: async (emit) => {
        if (empty) return;
        let cursorId: string | undefined;
        let emitted = 0;

        while (true) {
          const batch = await this.prisma.inventory.findMany({
            where: where as any,
            orderBy: { id: 'asc' },
            take: BATCH_SIZE,
            ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
            include: {
              warehouse: { select: { code: true } },
              customer: { select: { code: true, name: true } },
              product: { select: { sku: true, externalSkuId: true, name: true, safetyStock: true } },
              location: { select: { code: true } },
            },
          });
          if (batch.length === 0) break;

          for (const r of batch) {
            const safety = r.product.safetyStock > 0 ? r.product.safetyStock : r.safetyStock;
            await emit({
              warehouseCode: r.warehouse.code,
              customerCode: r.customer.code,
              customerName: r.customer.name,
              sku: r.product.sku,
              externalSkuId: r.product.externalSkuId ?? '',
              productName: r.product.name,
              locationCode: r.location.code,
              batchNo: r.batchNo ?? '',
              storageType: r.storageType ?? '',
              inventoryStatus: r.inventoryStatus,
              availableQty: r.availableQty,
              frozenQty: r.frozenQty,
              totalQty: r.totalQty,
              safetyStock: safety,
              unit: r.unit,
              inboundDate: formatExportTimestamp(r.inboundDate, ctx.timezone),
              storageAgeDays: calcAgeDays(r.inboundDate, r.createdAt),
              expiryDate: formatExportTimestamp(r.expiryDate, ctx.timezone),
              updatedAt: formatExportTimestamp(r.updatedAt, ctx.timezone),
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
      fileName: `inventory-stock.${ext}`,
      mimeType: MIME_TYPE_BY_FORMAT[format],
      rowCount,
      sizeBytes,
    };
  }
}
