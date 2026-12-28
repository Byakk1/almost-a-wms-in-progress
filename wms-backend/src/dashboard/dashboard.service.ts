import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NO_WAREHOUSE_SENTINEL, scopedWarehouseId } from '../common/warehouse-scope';
import { SystemModulesService } from '../common/system-modules.service';

/**
 * Single-pass O(N + D) daily bucket aggregation.
 * Equivalent to scanning all records per day bucket O(D * N), but >100x faster on 365-day ranges.
 */
export function bucketDailySeries<T>(
  records: readonly T[],
  bucketStartsMs: readonly number[],
  bucketEndsMs: readonly number[],
  getTimestampMs: (r: T) => number,
  getValue: (r: T) => number,
): number[] {
  const len = bucketStartsMs.length;
  const totals = new Array<number>(len).fill(0);
  if (len === 0 || records.length === 0) return totals;

  const rangeStart = bucketStartsMs[0];
  const rangeEnd = bucketEndsMs[len - 1];
  const DAY_MS = 86_400_000;

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const ts = getTimestampMs(rec);
    if (ts < rangeStart || ts >= rangeEnd) continue;
    let idx = Math.floor((ts - rangeStart) / DAY_MS);
    if (idx >= len) idx = len - 1;
    // DST-safe adjustment (local midnight buckets can be 23h or 25h)
    while (idx > 0 && ts < bucketStartsMs[idx]) idx--;
    while (idx + 1 < len && ts >= bucketEndsMs[idx]) idx++;
    if (ts >= bucketStartsMs[idx] && ts < bucketEndsMs[idx]) {
      totals[idx] += getValue(rec);
    }
  }
  return totals;
}

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly systemModules?: SystemModulesService,
  ) {}

  // Start of the current calendar day (server local time); basis for "today" metrics.
  private startOfToday(): Date {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }

  /** Bound roles always use JWT scopedWarehouseId(); unscoped HQ roles may narrow via ?warehouseId=. */
  private resolveEffectiveWarehouse(requestedWarehouseId?: string): string | undefined {
    const jwtScope = scopedWarehouseId();
    if (jwtScope) return jwtScope;
    const trimmed = requestedWarehouseId?.trim();
    return trimmed || undefined;
  }

  async stats(requestedWarehouseId?: string) {
    const todayStart = this.startOfToday();
    const wh = this.resolveEffectiveWarehouse(requestedWarehouseId);
    const whFilter = wh ? { warehouseId: wh } : {};

    const [
      inboundAgg,
      outboundAgg,
      pendingOrders,
      pendingPick,
      pendingPutaway,
      pendingSignout,
      distinctSkus,
      recvExc,
      outExc,
    ] = await Promise.all([
      this.prisma.receivingOrder.aggregate({
        _sum: { actualQuantity: true },
        where: { ...whFilter, createdAt: { gte: todayStart } },
      }),
      this.prisma.outboundItem.aggregate({
        _sum: { packedQty: true },
        where: { outboundOrder: { ...whFilter, createdAt: { gte: todayStart } } },
      }),
      this.prisma.receivingOrder.count({
        where: { ...whFilter, status: { notIn: ['PUTAWAY_COMPLETED', 'EXCEPTION_CLOSED'] } },
      }),
      this.prisma.outboundOrder.count({
        where: { ...whFilter, status: { in: ['ALLOCATED', 'PICKING'] } },
      }),
      this.prisma.putawayTask.count({
        where: { ...whFilter, status: { not: 'COMPLETED' } },
      }),
      this.prisma.outboundOrder.count({
        where: { ...whFilter, status: { in: ['PACKED', 'SHIPPED'] } },
      }),
      this.prisma.inventory.findMany({
        where: whFilter,
        distinct: ['productId'],
        select: { productId: true },
      }),
      this.prisma.receivingOrder.count({ where: { ...whFilter, status: 'EXCEPTION' } }),
      this.prisma.outboundOrder.count({ where: { ...whFilter, status: 'EXCEPTION' } }),
    ]);

    return {
      todayInbound: inboundAgg._sum.actualQuantity ?? 0,
      todayOutbound: outboundAgg._sum.packedQty ?? 0,
      pendingOrders,
      pendingInbound: pendingOrders,
      pendingPick,
      pendingPutaway,
      totalSkus: distinctSkus.length,
      exceptionCount: recvExc + outExc,
      pendingSignout,
    };
  }

  async trend(days = 7, requestedWarehouseId?: string) {
    const parsed = Number(days);
    const len = Number.isFinite(parsed) ? Math.min(365, Math.max(1, Math.floor(parsed))) : 7;
    const today = this.startOfToday();
    const wh = this.resolveEffectiveWarehouse(requestedWarehouseId);
    const whFilter = wh ? { warehouseId: wh } : {};

    const buckets = Array.from({ length: len }, (_, i) => {
      const start = new Date(today);
      start.setDate(start.getDate() - (len - 1 - i));
      const end = new Date(start);
      end.setDate(end.getDate() + 1);
      const label = `${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
      return { start, end, label };
    });
    const rangeStart = buckets[0].start;

    const [receiving, outbound, billingEnabled] = await Promise.all([
      this.prisma.receivingOrder.findMany({
        where: { ...whFilter, createdAt: { gte: rangeStart } },
        select: { createdAt: true, actualQuantity: true },
      }),
      this.prisma.outboundItem.findMany({
        where: { outboundOrder: { ...whFilter, createdAt: { gte: rangeStart } } },
        select: {
          packedQty: true,
          outboundOrder: {
            select: {
              createdAt: true,
              carrier: true,
              customer: { select: { name: true, code: true } },
            },
          },
        },
      }),
      this.systemModules ? this.systemModules.isModuleEnabled('billing') : Promise.resolve(true),
    ]);

    const labels = buckets.map((b) => b.label);
    const startsMs = buckets.map((b) => b.start.getTime());
    const endsMs = buckets.map((b) => b.end.getTime());
    const inbound = bucketDailySeries(
      receiving,
      startsMs,
      endsMs,
      (r) => r.createdAt.getTime(),
      (r) => r.actualQuantity,
    );
    const outboundSeries = bucketDailySeries(
      outbound,
      startsMs,
      endsMs,
      (o) => o.outboundOrder.createdAt.getTime(),
      (o) => o.packedQty,
    );

    // Mode-aware Top 4 daily breakdown: 3PL slices by Customer; 1PL slices by Carrier / Channel.
    const breakdownDimension: 'customer' | 'carrier' = billingEnabled ? 'customer' : 'carrier';
    const dayMaps: Array<Map<string, number>> = Array.from({ length: len }, () => new Map());
    const DAY_MS = 86_400_000;
    const rangeStartMs = startsMs[0];
    const rangeEndMs = endsMs[len - 1];

    for (let i = 0; i < outbound.length; i++) {
      const o = outbound[i];
      const qty = Number(o.packedQty ?? 0);
      if (qty <= 0) continue;
      const ts = o.outboundOrder.createdAt.getTime();
      if (ts < rangeStartMs || ts >= rangeEndMs) continue;
      let idx = Math.floor((ts - rangeStartMs) / DAY_MS);
      if (idx >= len) idx = len - 1;
      while (idx > 0 && ts < startsMs[idx]) idx--;
      while (idx + 1 < len && ts >= endsMs[idx]) idx++;
      if (ts < startsMs[idx] || ts >= endsMs[idx]) continue;

      const key = billingEnabled
        ? (o.outboundOrder.customer?.name?.trim() || o.outboundOrder.customer?.code?.trim() || 'Unknown')
        : (o.outboundOrder.carrier?.trim() || 'Unassigned');
      dayMaps[idx].set(key, (dayMaps[idx].get(key) ?? 0) + qty);
    }

    const topBreakdown = dayMaps.map((m, idx) => {
      const dayTotal = Math.max(1, outboundSeries[idx] ?? 0);
      return [...m.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 4)
        .map(([label, qty]) => ({
          label,
          qty,
          pct: Math.min(100, Math.round((qty / dayTotal) * 100)),
        }));
    });

    return { labels, inbound, outbound: outboundSeries, breakdownDimension, topBreakdown };
  }

  async todos(requestedWarehouseId?: string) {
    const wh = this.resolveEffectiveWarehouse(requestedWarehouseId);
    const whFilter = wh ? { warehouseId: wh } : {};

    const [pendingReceiving, pendingPutaway, safetyProducts, activeWarehouses] = await Promise.all([
      this.prisma.receivingOrder.count({
        where: { ...whFilter, status: { notIn: ['PUTAWAY_COMPLETED', 'EXCEPTION_CLOSED'] } },
      }),
      this.prisma.putawayTask.count({ where: { ...whFilter, status: { not: 'COMPLETED' } } }),
      this.prisma.product.findMany({
        where: { safetyStock: { gt: 0 } },
        select: { id: true, safetyStock: true },
      }),
      this.prisma.warehouse.findMany({
        where: { isActive: true, ...(wh ? { id: wh } : {}) },
        select: { id: true },
      }),
    ]);

    let lowStock = 0;
    const activeWhSet = new Set(activeWarehouses.map((w) => w.id));
    if (safetyProducts.length > 0 && wh !== NO_WAREHOUSE_SENTINEL && (!wh || activeWhSet.has(wh))) {
      const invRows = await this.prisma.inventory.findMany({
        where: {
          ...whFilter,
          inventoryStatus: 'QUALIFIED',
          productId: { in: safetyProducts.map((p) => p.id) },
        },
        select: { warehouseId: true, productId: true, availableQty: true },
      });
      const availByKey = new Map<string, number>();
      const heldWhByProd = new Map<string, Set<string>>();
      for (const r of invRows) {
        if (!activeWhSet.has(r.warehouseId)) continue;
        const k = `${r.warehouseId}:${r.productId}`;
        availByKey.set(k, (availByKey.get(k) ?? 0) + r.availableQty);
        if (!heldWhByProd.has(r.productId)) heldWhByProd.set(r.productId, new Set());
        heldWhByProd.get(r.productId)!.add(r.warehouseId);
      }
      for (const p of safetyProducts) {
        if (wh) {
          if ((availByKey.get(`${wh}:${p.id}`) ?? 0) < p.safetyStock) lowStock++;
        } else {
          const whSet = heldWhByProd.get(p.id);
          if (!whSet || whSet.size === 0) {
            lowStock++;
          } else {
            for (const wId of whSet) {
              if ((availByKey.get(`${wId}:${p.id}`) ?? 0) < p.safetyStock) lowStock++;
            }
          }
        }
      }
    }

    return [
      { id: 'todo-1', type: 'receiving', title: '待完成收货单', count: pendingReceiving },
      { id: 'todo-2', type: 'putaway', title: '待上架任务', count: pendingPutaway },
      { id: 'todo-3', type: 'inventory', title: '低库存预警', count: lowStock },
    ];
  }

  async warehouseUtilization(requestedWarehouseId?: string) {
    const wh = this.resolveEffectiveWarehouse(requestedWarehouseId);
    const whFilter = wh ? { warehouseId: wh } : {};

    const rows = await this.prisma.location.findMany({
      where: { ...whFilter, status: { not: 'DISABLED' } },
      select: { zone: true, status: true },
    });

    let occupied = 0;
    let reserved = 0;
    let empty = 0;
    const byZone = new Map<string, { occupied: number; reserved: number; empty: number; total: number }>();

    for (const r of rows) {
      const z = r.zone?.trim() || '未分区';
      const bucket = byZone.get(z) ?? { occupied: 0, reserved: 0, empty: 0, total: 0 };
      bucket.total += 1;
      if (r.status === 'OCCUPIED') {
        occupied += 1;
        bucket.occupied += 1;
      } else if (r.status === 'RESERVED') {
        reserved += 1;
        bucket.reserved += 1;
      } else if (r.status === 'EMPTY') {
        empty += 1;
        bucket.empty += 1;
      }
      byZone.set(z, bucket);
    }

    const total = rows.length;
    const utilizationRate = Math.round(((occupied + reserved) / (total || 1)) * 100);
    const zones = [...byZone.entries()]
      .map(([zone, b]) => ({
        zone,
        total: b.total,
        occupied: b.occupied,
        reserved: b.reserved,
        empty: b.empty,
        utilizationRate: Math.round(((b.occupied + b.reserved) / (b.total || 1)) * 1000) / 10,
      }))
      .sort((a, b) => b.utilizationRate - a.utilizationRate || a.zone.localeCompare(b.zone));

    return { total, occupied, reserved, empty, utilizationRate, zones };
  }

  /**
   * P1-11 operational KPIs for the requested rolling window (default 30 days),
   * scoped to the caller's warehouse via M11 `scopedWarehouseId()`.
   */
  async kpi(days = 30, requestedWarehouseId?: string) {
    const windowDays = Math.min(365, Math.max(1, Number(days) || 30));
    const since = new Date(Date.now() - windowDays * 86400_000);
    const wh = this.resolveEffectiveWarehouse(requestedWarehouseId);
    const whFilter = wh ? { warehouseId: wh } : {};

    const round1 = (n: number) => Math.round((n + Number.EPSILON) * 10) / 10;
    const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
    const localDay = (d: Date, timeZone?: string | null): string => {
      const tz = timeZone?.trim() || 'UTC';
      try {
        const parts = Object.fromEntries(
          new Intl.DateTimeFormat('en-US', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          })
            .formatToParts(d)
            .map((p) => [p.type, p.value]),
        );
        return `${parts.year}-${parts.month}-${parts.day}`;
      } catch {
        return d.toISOString().slice(0, 10);
      }
    };

    const [shippedOrders, putawayReceipts, approvedCounts, invTx, postShipExceptionCount, returns] =
      await Promise.all([
        this.prisma.outboundOrder.findMany({
          where: { ...whFilter, shippedAt: { gte: since } },
          select: {
            createdAt: true,
            submittedAt: true,
            shippedAt: true,
            warehouse: { select: { timezone: true } },
          },
        }),
        this.prisma.receivingOrder.findMany({
          where: { ...whFilter, putawayCompletedAt: { gte: since } },
          select: { createdAt: true, arrivedAt: true, putawayCompletedAt: true },
        }),
        this.prisma.stockCount.findMany({
          where: { ...whFilter, status: 'APPROVED', approvedAt: { gte: since } },
          select: {
            id: true,
            lines: {
              select: { locationId: true, snapshotQty: true, movementSinceStart: true, varianceQty: true },
            },
          },
        }),
        this.prisma.inventoryTransaction.findMany({
          where: {
            ...whFilter,
            createdAt: { gte: since },
            type: { in: ['ADJUST', 'PUTAWAY', 'OUTBOUND', 'RETURN_IN', 'COUNT'] },
          },
          select: { type: true, qtyChange: true },
        }),
        this.prisma.outboundException.count({
          where: {
            stage: 'POST_SHIP',
            createdAt: { gte: since },
            ...(wh ? { outboundOrder: { warehouseId: wh } } : {}),
          },
        }),
        this.prisma.returnOrder.findMany({
          where: { ...whFilter, createdAt: { gte: since } },
          select: { status: true, receivedAt: true, completedAt: true },
        }),
      ]);

    const cycleHoursList: number[] = [];
    let sameDayShippedCount = 0;
    for (const o of shippedOrders) {
      if (!o.shippedAt) continue;
      const anchor = o.submittedAt ?? o.createdAt;
      const hrs = Math.max(0, (o.shippedAt.getTime() - anchor.getTime()) / 3600_000);
      cycleHoursList.push(hrs);
      if (localDay(anchor, o.warehouse?.timezone) === localDay(o.shippedAt, o.warehouse?.timezone)) {
        sameDayShippedCount++;
      }
    }
    const fulfillmentCycleHours =
      cycleHoursList.length > 0
        ? round2(cycleHoursList.reduce((s, v) => s + v, 0) / cycleHoursList.length)
        : null;
    const sameDayShipRate =
      shippedOrders.length > 0 ? round1((sameDayShippedCount / shippedOrders.length) * 100) : null;

    const dockHoursList = putawayReceipts
      .filter((r) => r.putawayCompletedAt)
      .map((r) => {
        const anchor = r.arrivedAt ?? r.createdAt;
        return Math.max(0, (r.putawayCompletedAt!.getTime() - anchor.getTime()) / 3600_000);
      });
    const dockToStockHours =
      dockHoursList.length > 0
        ? round2(dockHoursList.reduce((s, v) => s + v, 0) / dockHoursList.length)
        : null;

    const countLines = approvedCounts.flatMap((c) =>
      c.lines.map((l) => ({ ...l, stockCountId: c.id })),
    );
    let iraLocationRate: number | null = null;
    let iraSkuRate: number | null = null;
    if (countLines.length > 0) {
      const byLoc = new Map<string, boolean>();
      for (const l of countLines) {
        const key = `${l.stockCountId}:${l.locationId}`;
        byLoc.set(key, (byLoc.get(key) ?? true) && (l.varianceQty ?? 0) === 0);
      }
      const matchedLocs = [...byLoc.values()].filter(Boolean).length;
      iraLocationRate = byLoc.size > 0 ? round1((matchedLocs / byLoc.size) * 100) : null;
      const totalExpected = countLines.reduce(
        (s, l) => s + Math.max(0, l.snapshotQty + l.movementSinceStart),
        0,
      );
      const totalAbsVar = countLines.reduce((s, l) => s + Math.abs(l.varianceQty ?? 0), 0);
      iraSkuRate =
        totalExpected > 0
          ? round1(Math.max(0, (1 - totalAbsVar / totalExpected) * 100))
          : totalAbsVar === 0
            ? 100
            : 0;
    }

    const adjustRows = invTx.filter((t) => t.type === 'ADJUST');
    const adjustTxCount = adjustRows.length;
    const adjustAbsUnits = adjustRows.reduce((s, r) => s + Math.abs(r.qtyChange), 0);
    const inventoryAdjustRate =
      invTx.length > 0 ? round2((adjustTxCount / invTx.length) * 100) : null;

    const returnHoursList = returns
      .filter((r) => r.status === 'COMPLETED' && r.receivedAt && r.completedAt)
      .map((r) => Math.max(0, (r.completedAt!.getTime() - r.receivedAt!.getTime()) / 3600_000));
    const returnAvgCycleHours =
      returnHoursList.length > 0
        ? round2(returnHoursList.reduce((s, v) => s + v, 0) / returnHoursList.length)
        : null;

    return {
      windowDays,
      fulfillmentCycleHours,
      shippedOrderCount: shippedOrders.length,
      sameDayShipRate,
      sameDayShippedCount,
      eligibleOrderCount: shippedOrders.length,
      dockToStockHours,
      putawayCompletedCount: dockHoursList.length,
      iraLocationRate,
      iraSkuRate,
      approvedCountDocs: approvedCounts.length,
      inventoryAdjustRate,
      adjustTxCount,
      adjustAbsUnits,
      postShipExceptionCount,
      returnOrderCount: returns.length,
      returnAvgCycleHours,
    };
  }
}
