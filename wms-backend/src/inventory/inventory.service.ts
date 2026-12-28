import { Injectable, BadRequestException, ConflictException, InternalServerErrorException, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { SystemModulesService } from '../common/system-modules.service';
import { AdjustInventoryDto } from './dto/adjust-inventory.dto';
import type { BulkImportOpeningStockDto } from './dto/bulk-import-opening-stock.dto';
import { assertWarehouseAccess, NO_WAREHOUSE_SENTINEL, resolveScopedWarehouseForWrite, scopedWarehouseId } from '../common/warehouse-scope';
import { releaseLocationIfEmpty } from '../common/location-status.util';
import { isCheckViolation } from '../common/doc-no';
import { buildCsvText, parseCsvTable, pickCsvCell } from '../common/csv.util';
import { StaleStateException } from '../common/stale-state.exception';

interface ListInventoryQuery {
  page?: number;
  pageSize?: number;
  sku?: string;
  customerName?: string;
  locationCode?: string;
  lowStockOnly?: boolean;
}

// Flattened row shape consumed by the frontend (matches the legacy InventoryRecord).
function toRow(r: {
  id: string;
  warehouseId?: string;
  customerId?: string;
  productId?: string;
  batchNo: string | null;
  expiryDate?: Date | null;
  availableQty: number;
  frozenQty: number;
  totalQty: number;
  safetyStock: number;
  unit: string;
  inventoryStatus?: string;
  updatedAt: Date;
  product?: { id?: string; sku: string; name: string; safetyStock?: number } | null;
  customer?: { id?: string; name: string } | null;
  location?: { code: string } | null;
  warehouse?: { code: string } | null;
}) {
  const skuSafety = r.product?.safetyStock ?? 0;
  return {
    id: r.id,
    warehouseId: r.warehouseId ?? '',
    customerId: r.customer?.id ?? r.customerId ?? '',
    customerName: r.customer?.name ?? '',
    productId: r.product?.id ?? r.productId ?? '',
    sku: r.product?.sku ?? '',
    productName: r.product?.name ?? '',
    warehouseCode: r.warehouse?.code ?? '',
    locationCode: r.location?.code ?? '',
    batchNo: r.batchNo ?? '',
    expiryDate: r.expiryDate ? r.expiryDate.toISOString().slice(0, 10) : null,
    inventoryStatus: r.inventoryStatus ?? 'QUALIFIED',
    availableQty: r.availableQty,
    frozenQty: r.frozenQty,
    totalQty: r.totalQty,
    safetyStock: skuSafety > 0 ? skuSafety : r.safetyStock,
    unit: r.unit,
    lastUpdated: r.updatedAt.toISOString().slice(0, 19).replace('T', ' '),
  };
}

const ROW_INCLUDE = {
  product: { select: { id: true, sku: true, name: true, safetyStock: true } },
  customer: { select: { id: true, name: true } },
  location: { select: { code: true } },
  warehouse: { select: { code: true } },
} as const;

@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly invTx: InventoryTransactionService,
    @Optional() private readonly systemModules?: SystemModulesService,
  ) {}

  private async computeLowStockRows(
    wh: string | null | undefined,
    filters?: { sku?: string; customerId?: string },
  ) {
    if (wh === NO_WAREHOUSE_SENTINEL) return [];

    const productWhere: any = { safetyStock: { gt: 0 } };
    if (filters?.sku?.trim()) {
      productWhere.sku = { contains: filters.sku.trim(), mode: 'insensitive' };
    }
    if (filters?.customerId?.trim()) {
      productWhere.customerId = filters.customerId.trim();
    }

    const products = await this.prisma.product.findMany({
      where: productWhere,
      select: {
        id: true,
        sku: true,
        name: true,
        safetyStock: true,
        customerId: true,
        customer: { select: { code: true, name: true } },
      },
      orderBy: { sku: 'asc' },
    });
    if (products.length === 0) return [];

    const [warehouses, invRows] = await Promise.all([
      this.prisma.warehouse.findMany({
        where: { isActive: true, ...(wh ? { id: wh } : {}) },
        select: { id: true, code: true, name: true },
        orderBy: { code: 'asc' },
      }),
      this.prisma.inventory.findMany({
        where: {
          ...(wh ? { warehouseId: wh } : {}),
          inventoryStatus: 'QUALIFIED',
          productId: { in: products.map((p) => p.id) },
        },
        select: { warehouseId: true, productId: true, availableQty: true, frozenQty: true },
      }),
    ]);

    const whById = new Map(warehouses.map((w) => [w.id, w]));
    if (wh && !whById.has(wh)) return [];
    const aggByWhProd = new Map<string, { avail: number; frozen: number }>();
    const warehousesWithProd = new Map<string, Set<string>>();

    for (const r of invRows) {
      if (!whById.has(r.warehouseId)) continue;
      const key = `${r.warehouseId}:${r.productId}`;
      const prev = aggByWhProd.get(key) ?? { avail: 0, frozen: 0 };
      prev.avail += r.availableQty;
      prev.frozen += r.frozenQty;
      aggByWhProd.set(key, prev);

      if (!warehousesWithProd.has(r.productId)) {
        warehousesWithProd.set(r.productId, new Set());
      }
      warehousesWithProd.get(r.productId)!.add(r.warehouseId);
    }

    const alerts: Array<{
      key: string;
      warehouseId: string | null;
      warehouseCode: string;
      warehouseName: string;
      productId: string;
      sku: string;
      productName: string;
      customerId: string;
      customerName: string;
      safetyStock: number;
      availableQty: number;
      frozenQty: number;
      deficit: number;
      outOfStock: boolean;
    }> = [];

    for (const p of products) {
      if (wh) {
        const w = whById.get(wh);
        const cur = aggByWhProd.get(`${wh}:${p.id}`) ?? { avail: 0, frozen: 0 };
        if (cur.avail < p.safetyStock) {
          alerts.push({
            key: `${wh}:${p.id}`,
            warehouseId: wh,
            warehouseCode: w?.code ?? wh,
            warehouseName: w?.name ?? '',
            productId: p.id,
            sku: p.sku,
            productName: p.name,
            customerId: p.customerId,
            customerName: p.customer?.name ?? 'Unknown',
            safetyStock: p.safetyStock,
            availableQty: cur.avail,
            frozenQty: cur.frozen,
            deficit: p.safetyStock - cur.avail,
            outOfStock: cur.avail === 0,
          });
        }
      } else {
        const heldWhIds = warehousesWithProd.get(p.id);
        if (!heldWhIds || heldWhIds.size === 0) {
          alerts.push({
            key: `ALL:${p.id}`,
            warehouseId: null,
            warehouseCode: '全仓无库存',
            warehouseName: '暂无在库记录',
            productId: p.id,
            sku: p.sku,
            productName: p.name,
            customerId: p.customerId,
            customerName: p.customer?.name ?? 'Unknown',
            safetyStock: p.safetyStock,
            availableQty: 0,
            frozenQty: 0,
            deficit: p.safetyStock,
            outOfStock: true,
          });
        } else {
          for (const wId of heldWhIds) {
            const w = whById.get(wId);
            const cur = aggByWhProd.get(`${wId}:${p.id}`) ?? { avail: 0, frozen: 0 };
            if (cur.avail < p.safetyStock) {
              alerts.push({
                key: `${wId}:${p.id}`,
                warehouseId: wId,
                warehouseCode: w?.code ?? wId,
                warehouseName: w?.name ?? '',
                productId: p.id,
                sku: p.sku,
                productName: p.name,
                customerId: p.customerId,
                customerName: p.customer?.name ?? 'Unknown',
                safetyStock: p.safetyStock,
                availableQty: cur.avail,
                frozenQty: cur.frozen,
                deficit: p.safetyStock - cur.avail,
                outOfStock: cur.avail === 0,
              });
            }
          }
        }
      }
    }

    alerts.sort((a, b) => {
      if (a.outOfStock !== b.outOfStock) return a.outOfStock ? -1 : 1;
      if (a.deficit !== b.deficit) return b.deficit - a.deficit;
      return a.sku.localeCompare(b.sku);
    });

    return alerts;
  }

  async list(query: ListInventoryQuery) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);
    const wh = scopedWarehouseId();

    const where: any = {};
    if (wh) where.warehouseId = wh;
    if (query.sku) {
      where.product = { sku: { contains: query.sku, mode: 'insensitive' } };
    }
    if (query.customerName) {
      where.customer = { name: { contains: query.customerName, mode: 'insensitive' } };
    }
    if (query.locationCode) {
      where.location = { code: { contains: query.locationCode, mode: 'insensitive' } };
    }
    if (query.lowStockOnly) {
      where.inventoryStatus = 'QUALIFIED';
      const lowRows = await this.computeLowStockRows(wh);
      const pairMap = new Map<string, { warehouseId: string; productId: string }>();
      for (const r of lowRows) {
        if (!r.warehouseId) continue;
        pairMap.set(`${r.warehouseId}:${r.productId}`, {
          warehouseId: r.warehouseId,
          productId: r.productId,
        });
      }
      const pairs = [...pairMap.values()];
      if (pairs.length === 0) {
        where.id = '__NONE__';
      } else {
        where.AND = [...(where.AND ?? []), { OR: pairs }];
      }
    }

    const [rows, total] = await Promise.all([
      this.prisma.inventory.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: ROW_INCLUDE,
        orderBy: { inboundDate: 'asc' }, // FIFO-friendly default ordering
      }),
      this.prisma.inventory.count({ where }),
    ]);

    return { data: rows.map(toRow), pagination: { page, pageSize, total } };
  }

  async lowStock(query: { sku?: string; customerId?: string }) {
    const wh = scopedWarehouseId();
    return this.computeLowStockRows(wh, query);
  }

  /** P2-09: Expiring and already-expired QUALIFIED inventory lots within `days` days. */
  async expiring(days = 30) {
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) return [];
    const windowDays = Math.min(365, Math.max(1, Math.trunc(days) || 30));
    const now = new Date();
    const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const cutoff = new Date(todayStart.getTime() + windowDays * 86_400_000);

    const rows = await this.prisma.inventory.findMany({
      where: {
        ...(wh ? { warehouseId: wh } : {}),
        inventoryStatus: 'QUALIFIED',
        totalQty: { gt: 0 },
        expiryDate: { not: null, lte: cutoff },
      },
      include: ROW_INCLUDE,
      orderBy: [{ expiryDate: 'asc' }, { inboundDate: 'asc' }],
    });

    return rows.map((r) => {
      const exp = r.expiryDate!;
      const daysUntilExpiry = Math.floor((exp.getTime() - todayStart.getTime()) / 86_400_000);
      return {
        ...toRow(r),
        expiryDate: exp.toISOString(),
        daysUntilExpiry,
        isExpired: daysUntilExpiry < 0,
      };
    });
  }

  async summary() {
    const wh = scopedWarehouseId();
    const whFilter = wh ? { warehouseId: wh } : {};

    const [agg, distinctProducts, lowRows] = await Promise.all([
      this.prisma.inventory.aggregate({
        where: whFilter,
        _sum: { totalQty: true, availableQty: true, frozenQty: true },
      }),
      this.prisma.inventory.findMany({
        where: whFilter,
        distinct: ['productId'],
        select: { productId: true },
      }),
      this.computeLowStockRows(wh),
    ]);

    return {
      totalSkus: distinctProducts.length,
      totalQty: agg._sum.totalQty ?? 0,
      availableQty: agg._sum.availableQty ?? 0,
      frozenQty: agg._sum.frozenQty ?? 0,
      lowStockCount: lowRows.length,
    };
  }

  async adjust(body: AdjustInventoryDto) {
    // deltaQty is validated as a non-zero finite integer by AdjustInventoryDto;
    // re-check here so direct service calls (bypassing ValidationPipe) are safe too.
    const deltaQty = body.deltaQty;
    if (!Number.isInteger(deltaQty) || deltaQty === 0) {
      throw new BadRequestException('调整数量必须为非零整数（deltaQty）');
    }

    const reasonCode = body.reasonCode?.trim();
    if (!reasonCode) {
      throw new BadRequestException('调整原因码不能为空（reasonCode）');
    }
    const dict = await this.prisma.dictionary.findUnique({
      where: { category_code: { category: 'ADJUST_REASON', code: reasonCode } },
    });
    if (!dict || !dict.isActive) {
      throw new BadRequestException(`无效的调整原因码：${reasonCode}`);
    }
    const note = body.reason?.trim();
    const reason = note ? `${reasonCode}: ${note}` : `${reasonCode}: ${dict.label}`;
    const wh = scopedWarehouseId();

    // The target lookup, atomic guarded increment/decrement, and both audit
    // writes share one transaction so concurrent adjustments queue on the row
    // lock and stock can never move without leaving a trace or going negative.
    return this.prisma.$transaction(async (tx) => {
      let row;
      if (body.inventoryId) {
        row = await tx.inventory.findUnique({
          where: { id: body.inventoryId },
          include: ROW_INCLUDE,
        });
      } else {
        const effectiveWh = wh ?? body.warehouseId?.trim();
        const where: any = {
          ...(effectiveWh ? { warehouseId: effectiveWh } : {}),
          ...(body.customerId?.trim() ? { customerId: body.customerId.trim() } : {}),
          ...(body.productId?.trim()
            ? { productId: body.productId.trim() }
            : { product: { sku: body.sku } }),
          location: { code: body.locationCode },
        };
        if (body.batchNo !== undefined) {
          where.batchNo = body.batchNo;
        }
        const candidates = await tx.inventory.findMany({
          where,
          orderBy: { inboundDate: 'asc' },
          include: ROW_INCLUDE,
          take: 20,
        });
        const distinctScopes = new Set(
          candidates.map((c) => `${c.warehouseId}:${c.customerId}:${c.productId}:${c.locationId}`),
        );
        if (distinctScopes.size > 1) {
          throw new ConflictException({
            message:
              '命中多条同名 SKU 或跨仓同名库位库存记录，请明确指定 inventoryId（或同时传入 customerId 与 warehouseId）',
            candidates: candidates.map((c) => ({
              inventoryId: c.id,
              warehouseId: c.warehouseId,
              customerId: c.customerId,
              customerName: c.customer?.name ?? '',
              productId: c.productId,
              sku: c.product?.sku ?? '',
              locationId: c.locationId,
              locationCode: c.location?.code ?? '',
              batchNo: c.batchNo ?? null,
              availableQty: c.availableQty,
            })),
          });
        }
        row = candidates[0] ?? null;
      }
      if (!row) {
        throw new NotFoundException('未找到匹配的库存记录');
      }
      assertWarehouseAccess(row.warehouseId);

      if (deltaQty < 0) {
        const need = -deltaQty;
        const claimed = await tx.inventory.updateMany({
          where: {
            id: row.id,
            availableQty: { gte: need },
            totalQty: { gte: need },
          },
          data: {
            availableQty: { increment: deltaQty },
            totalQty: { increment: deltaQty },
          },
        });
        if (claimed.count === 0) {
          const latest = await tx.inventory.findUnique({ where: { id: row.id } });
          const curAvail = latest?.availableQty ?? row.availableQty;
          const curTotal = latest?.totalQty ?? row.totalQty;
          throw new BadRequestException(
            `调整后库存为负：可用 ${curAvail}→${curAvail + deltaQty}，总量 ${curTotal}→${curTotal + deltaQty}`,
          );
        }
      } else {
        await tx.inventory.update({
          where: { id: row.id },
          data: {
            availableQty: { increment: deltaQty },
            totalQty: { increment: deltaQty },
          },
        });
      }

      const updated = await tx.inventory.findUniqueOrThrow({
        where: { id: row.id },
        include: ROW_INCLUDE,
      });
      if (deltaQty < 0) {
        await releaseLocationIfEmpty(tx, updated.locationId);
      }
      const beforeAvailable = updated.availableQty - deltaQty;
      const beforeTotal = updated.totalQty - deltaQty;

      // qtyBefore/qtyAfter track availableQty, matching the FREEZE/OUTBOUND rows
      // already written elsewhere so the 库存流水 columns mean the same thing
      // regardless of transaction type.
      await this.invTx.record(
        {
          warehouseId: updated.warehouseId,
          customerId: updated.customerId ?? undefined,
          productId: updated.productId,
          locationId: updated.locationId ?? undefined,
          batchNo: updated.batchNo ?? undefined,
          type: 'ADJUST',
          qtyBefore: beforeAvailable,
          qtyChange: deltaQty,
          qtyAfter: updated.availableQty,
          refType: 'MANUAL_ADJUST',
          refId: updated.id,
          reason,
        },
        tx,
      );

      await this.opLog.log(
        {
          entityType: 'INVENTORY',
          entityId: updated.id,
          action: 'ADJUST',
          beforeData: { availableQty: beforeAvailable, totalQty: beforeTotal },
          afterData: { availableQty: updated.availableQty, totalQty: updated.totalQty, reasonCode },
          description: `库存调整 ${updated.product?.sku ?? body.sku ?? ''} @ ${updated.location?.code ?? body.locationCode ?? ''}：${deltaQty > 0 ? '+' : ''}${deltaQty}（${reason}）`,
        },
        tx,
      );

      return { ...toRow(updated), reasonCode, reason };
    }).catch((err) => {
      if (isCheckViolation(err)) {
        throw new StaleStateException('库存并发状态已变更，操作违反非负/守恒约束，请刷新后重试');
      }
      throw err;
    });
  }

  /**
   * S1-T3: Audit Inventory row conservation (availableQty >= 0, frozenQty >= 0,
   * totalQty === availableQty + frozenQty) and compare on-hand totalQty against
   * physical ledger net change (excluding FREEZE/UNFREEZE internal reservations).
   */
  async reconcile(warehouseId?: string) {
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) {
      return {
        checkedInventoryRows: 0,
        conservationViolationCount: 0,
        conservationViolations: [],
        ledgerDriftCount: 0,
        ledgerDrifts: [],
        readyToValidateConstraint: true,
      };
    }
    const effectiveWh = wh ?? (warehouseId?.trim() || undefined);
    const invWhere = effectiveWh ? { warehouseId: effectiveWh } : {};

    const [rows, ledgerAgg] = await Promise.all([
      this.prisma.inventory.findMany({
        where: invWhere,
        include: ROW_INCLUDE,
        orderBy: [{ warehouseId: 'asc' }, { productId: 'asc' }, { locationId: 'asc' }],
      }),
      this.prisma.inventoryTransaction.groupBy({
        by: ['warehouseId', 'productId', 'locationId'],
        where: {
          ...invWhere,
          // FREEZE/UNFREEZE shift stock between availableQty and frozenQty without changing totalQty.
          type: { notIn: ['FREEZE', 'UNFREEZE'] },
        },
        _sum: { qtyChange: true },
        _count: { id: true },
      }),
    ]);

    const conservationViolations = rows
      .filter((r) => r.availableQty < 0 || r.frozenQty < 0 || r.totalQty !== r.availableQty + r.frozenQty)
      .map((r) => ({
        inventoryId: r.id,
        warehouseCode: r.warehouse?.code ?? r.warehouseId,
        sku: r.product?.sku ?? r.productId,
        locationCode: r.location?.code ?? r.locationId,
        batchNo: r.batchNo ?? '',
        availableQty: r.availableQty,
        frozenQty: r.frozenQty,
        totalQty: r.totalQty,
        delta: r.totalQty - (r.availableQty + r.frozenQty),
      }));

    // Sum totalQty per (warehouseId, productId, locationId) to compare against ledger buckets.
    const onHandByKey = new Map<
      string,
      {
        warehouseId: string;
        warehouseCode: string;
        productId: string;
        sku: string;
        locationId: string;
        locationCode: string;
        totalQty: number;
      }
    >();
    for (const r of rows) {
      const key = `${r.warehouseId}::${r.productId}::${r.locationId}`;
      const cur = onHandByKey.get(key);
      if (cur) {
        cur.totalQty += r.totalQty;
      } else {
        onHandByKey.set(key, {
          warehouseId: r.warehouseId,
          warehouseCode: r.warehouse?.code ?? r.warehouseId,
          productId: r.productId,
          sku: r.product?.sku ?? r.productId,
          locationId: r.locationId,
          locationCode: r.location?.code ?? r.locationId,
          totalQty: r.totalQty,
        });
      }
    }

    const ledgerByKey = new Map<string, { netQty: number; txCount: number }>();
    for (const g of ledgerAgg) {
      if (!g.locationId) continue;
      const key = `${g.warehouseId}::${g.productId}::${g.locationId}`;
      ledgerByKey.set(key, {
        netQty: g._sum.qtyChange ?? 0,
        txCount: g._count.id,
      });
    }

    const allKeys = new Set([...onHandByKey.keys(), ...ledgerByKey.keys()]);
    const ledgerDrifts: Array<{
      warehouseId: string;
      warehouseCode: string;
      productId: string;
      sku: string;
      locationId: string;
      locationCode: string;
      onHandTotalQty: number;
      ledgerNetQty: number;
      driftQty: number;
      txCount: number;
    }> = [];

    for (const key of allKeys) {
      const onHand = onHandByKey.get(key);
      const led = ledgerByKey.get(key);
      const onHandTotalQty = onHand?.totalQty ?? 0;
      const ledgerNetQty = led?.netQty ?? 0;
      if (onHandTotalQty !== ledgerNetQty) {
        const [wId, pId, lId] = key.split('::');
        ledgerDrifts.push({
          warehouseId: wId,
          warehouseCode: onHand?.warehouseCode ?? wId,
          productId: pId,
          sku: onHand?.sku ?? pId,
          locationId: lId,
          locationCode: onHand?.locationCode ?? lId,
          onHandTotalQty,
          ledgerNetQty,
          driftQty: onHandTotalQty - ledgerNetQty,
          txCount: led?.txCount ?? 0,
        });
      }
    }

    return {
      checkedInventoryRows: rows.length,
      conservationViolationCount: conservationViolations.length,
      conservationViolations,
      ledgerDriftCount: ledgerDrifts.length,
      ledgerDrifts,
      readyToValidateConstraint: conservationViolations.length === 0,
    };
  }

  getOpeningStockTemplate(): { fileName: string; mimeType: string; csvText: string } {
    const csvText = buildCsvText(
      ['sku', 'locationCode', 'qty', 'batchNo', 'expiryDate', 'customerCode', 'inventoryStatus', 'storageType', 'unit'],
      [
        {
          sku: 'SKU-DEMO-001',
          locationCode: 'A-01-01',
          qty: 50,
          batchNo: 'OPEN-2026',
          expiryDate: '',
          customerCode: '',
          inventoryStatus: 'QUALIFIED',
          storageType: 'DROPSHIP',
          unit: 'pcs',
        },
        {
          sku: 'SKU-DEMO-002',
          locationCode: 'A-01-02',
          qty: 20,
          batchNo: 'LOT-2612',
          expiryDate: '2027-12-31',
          customerCode: '',
          inventoryStatus: 'QUALIFIED',
          storageType: 'DROPSHIP',
          unit: 'pcs',
        },
      ],
    );
    return {
      fileName: 'opening-stock-import-template.csv',
      mimeType: 'text/csv; charset=utf-8',
      csvText,
    };
  }

  /**
   * Day-1 Opening Stock bulk import.
   * Atomically increments/creates Inventory rows (preserving totalQty === availableQty + frozenQty),
   * writes matching INBOUND InventoryTransaction rows (refType='OPENING_STOCK') so InventoryService.reconcile()
   * reports zero ledger drift, and transitions touched EMPTY locations to OCCUPIED.
   */
  async bulkImportOpeningStock(dto: BulkImportOpeningStockDto) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId);
    if (!warehouseId) {
      throw new BadRequestException('请选择目标仓库（warehouseId 不能为空）');
    }
    const warehouse = await this.prisma.warehouse.findUnique({
      where: { id: warehouseId },
      select: { id: true, code: true, name: true },
    });
    if (!warehouse) {
      throw new NotFoundException('目标仓库不存在');
    }

    const dryRun = Boolean(dto.dryRun);
    const allowPartial = Boolean(dto.allowPartial);
    const referenceNo =
      dto.referenceNo?.trim() || `OPENING-${new Date().toISOString().slice(0, 10)}`;

    interface RawOpeningRow {
      rowNo: number;
      sku: string;
      locationCode: string;
      qty: string | number;
      batchNo?: string;
      expiryDate?: string;
      customerCode?: string;
      inventoryStatus?: string;
      storageType?: string;
      unit?: string;
    }

    const rawRows: RawOpeningRow[] = [];
    if (dto.csvText && dto.csvText.trim()) {
      const parsed = parseCsvTable(dto.csvText);
      for (const r of parsed.rows) {
        rawRows.push({
          rowNo: r.rowNo,
          sku: pickCsvCell(r.raw, ['sku', 'productSku', '商品编码', '商品SKU']),
          locationCode: pickCsvCell(r.raw, ['locationCode', 'location_code', 'binCode', '库位编码', '库位']),
          qty: pickCsvCell(r.raw, ['qty', 'quantity', 'openingQty', '期初数量', '数量']),
          batchNo: pickCsvCell(r.raw, ['batchNo', 'batch_no', 'lotNo', '批次号', '批次']),
          expiryDate: pickCsvCell(r.raw, ['expiryDate', 'expiry_date', '效期', '有效期']),
          customerCode: pickCsvCell(r.raw, ['customerCode', 'customer_code', '货主编码', '客户编码']),
          inventoryStatus: pickCsvCell(r.raw, ['inventoryStatus', 'inventory_status', '库存状态']),
          storageType: pickCsvCell(r.raw, ['storageType', 'storage_type', '仓储业务线']),
          unit: pickCsvCell(r.raw, ['unit', '单位']),
        });
      }
    } else if (Array.isArray(dto.rows) && dto.rows.length > 0) {
      dto.rows.forEach((r, idx) => {
        rawRows.push({
          rowNo: idx + 2,
          sku: String(r.sku ?? ''),
          locationCode: String(r.locationCode ?? ''),
          qty: r.qty,
          batchNo: r.batchNo,
          expiryDate: r.expiryDate,
          customerCode: r.customerCode,
          inventoryStatus: r.inventoryStatus,
          storageType: r.storageType,
          unit: r.unit,
        });
      });
    }

    if (rawRows.length === 0) {
      throw new BadRequestException('导入内容为空，请上传或粘贴包含数据行的 CSV');
    }
    if (rawRows.length > 5000) {
      throw new BadRequestException('单次最多导入 5,000 条期初库存，请分批上传');
    }

    // Resolve default customerId when any row omits customerCode
    let fallbackCustomerId: string | null = dto.customerId?.trim() || null;
    const anyRowMissingCustomerCode = rawRows.some((r) => !String(r.customerCode ?? '').trim());
    if (!fallbackCustomerId && anyRowMissingCustomerCode && this.systemModules) {
      const cfg = await this.systemModules.getConfig();
      if (!cfg.billingEnabled) {
        fallbackCustomerId = await this.systemModules.resolveEffectiveCustomerId(undefined);
      }
    }

    // Batch-preload locations, customers, and products to avoid N+1 queries
    const locationCodes = [
      ...new Set(
        rawRows.flatMap((r) => {
          const t = String(r.locationCode ?? '').trim();
          return t ? [t, t.toUpperCase()] : [];
        }),
      ),
    ];
    const customerCodes = [
      ...new Set(
        rawRows.flatMap((r) => {
          const t = String(r.customerCode ?? '').trim();
          return t ? [t, t.toUpperCase()] : [];
        }),
      ),
    ];
    const skus = [...new Set(rawRows.map((r) => String(r.sku ?? '').trim()).filter(Boolean))];

    type LocLite = { id: string; code: string; status: string };
    type CustLite = { id: string; code: string; status: string };

    const [locations, customers]: [LocLite[], CustLite[]] = await Promise.all([
      locationCodes.length > 0
        ? this.prisma.location.findMany({
            where: { warehouseId, code: { in: locationCodes } },
            select: { id: true, code: true, status: true },
          })
        : Promise.resolve<LocLite[]>([]),
      customerCodes.length > 0 || fallbackCustomerId
        ? this.prisma.customer.findMany({
            where: {
              OR: [
                ...(fallbackCustomerId ? [{ id: fallbackCustomerId }] : []),
                ...(customerCodes.length > 0 ? [{ code: { in: customerCodes } }] : []),
              ],
            },
            select: { id: true, code: true, status: true },
          })
        : Promise.resolve<CustLite[]>([]),
    ]);

    const locByCode = new Map<string, LocLite>(locations.map((l) => [l.code.toUpperCase(), l]));
    const custById = new Map<string, CustLite>(customers.map((c) => [c.id, c]));
    const custByCode = new Map<string, CustLite>(customers.map((c) => [c.code.toUpperCase(), c]));
    const customerIds = [...new Set(customers.map((c) => c.id))];

    const products =
      skus.length > 0 && customerIds.length > 0
        ? await this.prisma.product.findMany({
            where: { customerId: { in: customerIds }, sku: { in: skus } },
            select: { id: true, customerId: true, sku: true, unit: true },
          })
        : [];
    const prodByKey = new Map(products.map((p) => [`${p.customerId}::${p.sku}`, p]));

    interface ValidOpeningRow {
      rowNo: number;
      customerId: string;
      productId: string;
      sku: string;
      locationId: string;
      locationCode: string;
      qty: number;
      batchNo: string | null;
      expiryDate: Date | null;
      inventoryStatus: 'QUALIFIED' | 'DAMAGED' | 'PENDING_CHECK';
      storageType: 'DROPSHIP' | 'FBA';
      unit: string;
    }

    const valid: ValidOpeningRow[] = [];
    const errors: Array<{ rowNo: number; sku: string; locationCode: string; message: string }> = [];
    const errorCsvRows: Array<Record<string, unknown>> = [];

    for (const r of rawRows) {
      const rowErrs: string[] = [];
      const sku = String(r.sku ?? '').trim();
      const locationCode = String(r.locationCode ?? '').trim().toUpperCase();
      const custCodeRaw = String(r.customerCode ?? '').trim();

      if (!sku) rowErrs.push('SKU 不能为空');
      if (!locationCode) rowErrs.push('库位编码 locationCode 不能为空');

      const qtyNum = Number(r.qty);
      if (!Number.isInteger(qtyNum) || qtyNum < 1 || qtyNum > 10_000_000) {
        rowErrs.push('期初数量 qty 须为 1–10,000,000 的正整数');
      }

      const loc = locationCode ? locByCode.get(locationCode) : undefined;
      if (locationCode && !loc) {
        rowErrs.push(`库位 ${locationCode} 在仓库 ${warehouse.code} 中不存在，请先导入或创建库位`);
      } else if (loc && loc.status === 'DISABLED') {
        rowErrs.push(`库位 ${locationCode} 已停用（DISABLED），不可入库`);
      }

      const cust = custCodeRaw
        ? custByCode.get(custCodeRaw.toUpperCase())
        : fallbackCustomerId
          ? custById.get(fallbackCustomerId)
          : undefined;
      if (!cust) {
        rowErrs.push(
          custCodeRaw
            ? `货主编码 ${custCodeRaw} 不存在`
            : '未指定归属货主（请选择默认货主或在 CSV 中填写 customerCode）',
        );
      } else if (cust.status !== 'ACTIVE') {
        rowErrs.push(`货主 ${cust.code} 非启用状态`);
      }

      const prod = cust && sku ? prodByKey.get(`${cust.id}::${sku}`) : undefined;
      if (cust && sku && !prod) {
        rowErrs.push(`货主 ${cust.code} 名下不存在 SKU「${sku}」，请先在商品管理导入 SKU`);
      }

      let expiryDate: Date | null = null;
      const expStr = String(r.expiryDate ?? '').trim();
      if (expStr) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(expStr)) {
          rowErrs.push(`expiryDate 格式须为 YYYY-MM-DD（当前：${expStr}）`);
        } else {
          const d = new Date(`${expStr}T00:00:00.000Z`);
          if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== expStr) {
            rowErrs.push(`expiryDate 不是有效日期（${expStr}）`);
          } else {
            expiryDate = d;
          }
        }
      }

      const statusRaw = String(r.inventoryStatus ?? '').trim().toUpperCase();
      let inventoryStatus: 'QUALIFIED' | 'DAMAGED' | 'PENDING_CHECK' = 'QUALIFIED';
      if (statusRaw) {
        if (statusRaw === 'QUALIFIED' || statusRaw === 'DAMAGED' || statusRaw === 'PENDING_CHECK') {
          inventoryStatus = statusRaw;
        } else {
          rowErrs.push(`inventoryStatus 无效（${statusRaw}），可选 QUALIFIED / DAMAGED / PENDING_CHECK`);
        }
      }

      const stRaw = String(r.storageType ?? '').trim().toUpperCase();
      let storageType: 'DROPSHIP' | 'FBA' = 'DROPSHIP';
      if (stRaw) {
        if (stRaw === 'DROPSHIP' || stRaw === 'FBA') storageType = stRaw;
        else rowErrs.push(`storageType 无效（${stRaw}），可选 DROPSHIP / FBA`);
      }

      if (rowErrs.length > 0) {
        const msg = rowErrs.join('；');
        errors.push({ rowNo: r.rowNo, sku, locationCode, message: msg });
        errorCsvRows.push({
          rowNo: r.rowNo,
          sku,
          locationCode,
          qty: r.qty ?? '',
          batchNo: r.batchNo ?? '',
          expiryDate: r.expiryDate ?? '',
          customerCode: r.customerCode ?? '',
          inventoryStatus: r.inventoryStatus ?? '',
          storageType: r.storageType ?? '',
          unit: r.unit ?? '',
          error: msg,
        });
        continue;
      }

      valid.push({
        rowNo: r.rowNo,
        customerId: cust!.id,
        productId: prod!.id,
        sku: prod!.sku,
        locationId: loc!.id,
        locationCode: loc!.code,
        qty: qtyNum,
        batchNo: String(r.batchNo ?? '').trim() || null,
        expiryDate,
        inventoryStatus,
        storageType,
        unit: String(r.unit ?? '').trim() || prod!.unit || 'pcs',
      });
    }

    const errorCsv =
      errorCsvRows.length > 0
        ? buildCsvText(
            ['rowNo', 'sku', 'locationCode', 'qty', 'batchNo', 'expiryDate', 'customerCode', 'inventoryStatus', 'storageType', 'unit', 'error'],
            errorCsvRows,
          )
        : null;

    const totalQtyPlanned = valid.reduce((sum, v) => sum + v.qty, 0);

    if (dryRun) {
      const priorImport = await (this.prisma as any)?.inventoryTransaction?.findFirst?.({
        where: { warehouseId, refType: 'OPENING_STOCK', refNo: referenceNo },
        select: { id: true },
      });
      if (priorImport) {
        errors.unshift({
          rowNo: 0,
          sku: referenceNo,
          locationCode: warehouse.code,
          message: `期初批次号「${referenceNo}」在仓库 ${warehouse.code} 中已导入过，请更换新的期初批次号以避免库存翻倍`,
        });
      }
      return {
        dryRun: true,
        committed: false,
        warehouseCode: warehouse.code,
        referenceNo,
        totalRows: rawRows.length,
        validCount: valid.length,
        errorCount: errors.length,
        importedRows: 0,
        totalQtyPlanned,
        totalQtyImported: 0,
        errors,
        errorCsv,
      };
    }

    if (errors.length > 0 && !allowPartial) {
      throw new BadRequestException({
        message: `期初库存校验失败：共 ${errors.length} 行存在错误，本次未写入任何库存，请下载错误明细修正后重导`,
        dryRun: false,
        committed: false,
        totalRows: rawRows.length,
        validCount: valid.length,
        errorCount: errors.length,
        errors,
        errorCsv,
      });
    }

    if (valid.length === 0) {
      throw new BadRequestException('没有可导入的有效期初库存行');
    }

    const now = new Date();
    // PRD-402: Atomic duplicate-batch guard + chunked 250-row transactions prevent 5s TX timeout
    // on 5,000-row CSV imports, match exact (expiryDate, storageType, batchNo), and enforce sourceKey idempotency.
    const priorImport = await (this.prisma as any)?.inventoryTransaction?.findFirst?.({
      where: { warehouseId, refType: 'OPENING_STOCK', refNo: referenceNo },
      select: { id: true },
    });
    if (priorImport) {
      throw new ConflictException(
        `期初批次号「${referenceNo}」在仓库 ${warehouse.code} 中已导入过，已拦截重复入库以防库存翻倍。如需追加期初库存，请更换新的批次号。`,
      );
    }

    const CHUNK_SIZE = 250;
    for (let offset = 0; offset < valid.length; offset += CHUNK_SIZE) {
      const chunk = valid.slice(offset, offset + CHUNK_SIZE);
      const chunkLocationIds = [...new Set(chunk.map((v) => v.locationId))];
      try {
        await this.prisma.$transaction(
          async (tx) => {
            if (offset === 0 && typeof tx.$executeRaw === 'function') {
              const lockKey = `opening_stock:${warehouseId}:${referenceNo}`;
              await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
              const dupCheck = await (tx as any)?.inventoryTransaction?.findFirst?.({
                where: { warehouseId, refType: 'OPENING_STOCK', refNo: referenceNo },
                select: { id: true },
              });
              if (dupCheck) {
                throw new ConflictException(
                  `期初批次号「${referenceNo}」在仓库 ${warehouse.code} 中已导入过，已拦截重复入库以防库存翻倍。如需追加期初库存，请更换新的批次号。`,
                );
              }
            }

            for (let i = 0; i < chunk.length; i += 1) {
              const v = chunk[i];
              const globalIdx = offset + i;
              const existing = await tx.inventory.findFirst({
                where: {
                  warehouseId,
                  customerId: v.customerId,
                  productId: v.productId,
                  locationId: v.locationId,
                  batchNo: v.batchNo,
                  expiryDate: v.expiryDate ?? null,
                  storageType: v.storageType,
                  inventoryStatus: v.inventoryStatus,
                },
                orderBy: { createdAt: 'asc' },
              });

              let invId: string;
              let qtyBefore: number;
              let qtyAfter: number;

              if (existing) {
                const updated = await tx.inventory.update({
                  where: { id: existing.id },
                  data: {
                    availableQty: { increment: v.qty },
                    totalQty: { increment: v.qty },
                  },
                });
                invId = updated.id;
                qtyBefore = updated.availableQty - v.qty;
                qtyAfter = updated.availableQty;
              } else {
                const created = await tx.inventory.create({
                  data: {
                    warehouseId,
                    customerId: v.customerId,
                    productId: v.productId,
                    locationId: v.locationId,
                    batchNo: v.batchNo,
                    expiryDate: v.expiryDate,
                    availableQty: v.qty,
                    frozenQty: 0,
                    totalQty: v.qty,
                    unit: v.unit,
                    inventoryStatus: v.inventoryStatus,
                    storageType: v.storageType,
                    inboundDate: now,
                  },
                });
                invId = created.id;
                qtyBefore = 0;
                qtyAfter = created.availableQty;
              }

              await this.invTx.record(
                {
                  warehouseId,
                  customerId: v.customerId,
                  inventoryId: invId,
                  productId: v.productId,
                  locationId: v.locationId,
                  batchNo: v.batchNo ?? undefined,
                  type: 'INBOUND',
                  qtyBefore,
                  qtyChange: v.qty,
                  qtyAfter,
                  refType: 'OPENING_STOCK',
                  refId: invId,
                  refNo: referenceNo,
                  sourceKey: `OPEN_STOCK:${warehouseId}:${referenceNo}:${globalIdx}`,
                  reason: `期初库存导入 (${referenceNo})`,
                },
                tx,
              );
            }

            // Update touched locations inside EVERY chunk transaction so partial commits never leave
            // stocked bins stuck in EMPTY status if a subsequent chunk fails.
            if (chunkLocationIds.length > 0) {
              await tx.location.updateMany({
                where: { id: { in: chunkLocationIds }, status: 'EMPTY' },
                data: { status: 'OCCUPIED' },
              });
            }

            if (offset + chunk.length >= valid.length) {
              await this.opLog.log(
                {
                  entityType: 'INVENTORY',
                  entityId: warehouseId,
                  action: 'OPENING_STOCK_IMPORT',
                  afterData: {
                    warehouseCode: warehouse.code,
                    referenceNo,
                    importedRows: valid.length,
                    totalQtyImported: totalQtyPlanned,
                  },
                  description: `期初库存批量导入（仓库 ${warehouse.code} / ${referenceNo}）：${valid.length} 行，合计 +${totalQtyPlanned} 件`,
                },
                tx,
              );
            }
          },
          { timeout: 30_000 },
        );
      } catch (err) {
        if (offset > 0) {
          const reason = err instanceof Error ? err.message : String(err);
          throw new InternalServerErrorException(
            `期初库存导入在第 ${Math.floor(offset / CHUNK_SIZE) + 1} 批中途失败：前 ${offset} 行已提交，请勿重复导入前序行，仅对剩余行更换新批次号补导（原错误：${reason}）。`,
          );
        }
        throw err;
      }
    }

    return {
      dryRun: false,
      committed: true,
      warehouseCode: warehouse.code,
      referenceNo,
      totalRows: rawRows.length,
      validCount: valid.length,
      errorCount: errors.length,
      importedRows: valid.length,
      totalQtyPlanned,
      totalQtyImported: totalQtyPlanned,
      errors,
      errorCsv,
    };
  }
}
