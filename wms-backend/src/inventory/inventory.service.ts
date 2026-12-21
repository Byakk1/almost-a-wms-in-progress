import { Injectable, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { AdjustInventoryDto } from './dto/adjust-inventory.dto';
import { assertWarehouseAccess, NO_WAREHOUSE_SENTINEL, scopedWarehouseId } from '../common/warehouse-scope';
import { releaseLocationIfEmpty } from '../common/location-status.util';
import { isCheckViolation } from '../common/doc-no';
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
}
