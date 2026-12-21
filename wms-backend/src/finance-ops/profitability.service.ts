import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NO_WAREHOUSE_SENTINEL, scopedWarehouseId } from '../common/warehouse-scope';

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DEFAULT_HOURLY_LABOR_RATE = 22;

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

function resolvePeriodRange(periodInput?: string): { period: string; start: Date; end: Date } {
  const now = new Date();
  const period =
    periodInput?.trim() ||
    `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  if (!PERIOD_RE.test(period)) {
    throw new BadRequestException(`无效的账期格式：${period}（应为 YYYY-MM）`);
  }
  const [y, m] = period.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(y, m, 1, 0, 0, 0, 0));
  return { period, start, end };
}

function boundedDurationMinutes(
  startedAt: Date | null | undefined,
  endedAt: Date | null | undefined,
  fallbackMinutes: number,
): number {
  if (startedAt && endedAt) {
    const mins = (endedAt.getTime() - startedAt.getTime()) / 60_000;
    if (Number.isFinite(mins) && mins >= 0.25 && mins <= 45) {
      return mins;
    }
  }
  return fallbackMinutes;
}

export interface CustomerPnlRow {
  customerId: string;
  customerCode: string;
  customerName: string;
  currency: string;
  ordersCount: number;
  unitsHandled: number;
  billedRevenue: number;
  carrierActualCost: number;
  carrierCostSource: 'RECONCILED' | 'QUOTED' | 'MIXED' | 'NONE';
  packagingCost: number;
  laborMinutes: number;
  laborHours: number;
  laborCost: number;
  claimsCost: number;
  contributionProfit: number;
  marginPct: number | null;
  isLossMaking: boolean;
}

export interface LmsOperatorRow {
  operatorId: string;
  operatorName: string;
  role: string;
  totalActions: number;
  unitsProcessed: number;
  pickActions: number;
  packActions: number;
  receiveActions: number;
  putawayActions: number;
  vasMinutes: number;
  activeHours: number;
  uph: number;
  lph: number;
}

@Injectable()
export class ProfitabilityService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * PRD-312: Customer Real Contribution P&L.
   * Formula:
   *   Contribution Profit = Billed Revenue (SELL)
   *                       - Carrier Actual/Quoted Cost (COST)
   *                       - Packaging Material Cost
   *                       - Allocated Floor Labor Hours * Warehouse Hourly Rate
   *                       - Claims / Damage Compensation Credits
   */
  async customerPnl(query: { period?: string; warehouseId?: string }) {
    const { period, start, end } = resolvePeriodRange(query.period);
    const scopedWh = scopedWarehouseId();
    if (scopedWh === NO_WAREHOUSE_SENTINEL) {
      return {
        period,
        warehouseId: null,
        summary: {
          customersCount: 0,
          lossMakingCount: 0,
          totalRevenue: 0,
          totalCarrierCost: 0,
          totalPackagingCost: 0,
          totalLaborCost: 0,
          totalClaimsCost: 0,
          totalContributionProfit: 0,
          overallMarginPct: null,
          avgHourlyLaborRate: DEFAULT_HOURLY_LABOR_RATE,
        },
        rows: [] as CustomerPnlRow[],
      };
    }
    const targetWh = scopedWh ?? query.warehouseId?.trim() ?? undefined;

    const [warehouses, customers, bills, orders, carrierLines, packagings, vasOrders, receivings, claimCharges] =
      await Promise.all([
        this.prisma.warehouse.findMany({
          where: targetWh ? { id: targetWh } : {},
          select: { id: true, code: true, name: true, hourlyLaborRate: true },
        }),
        this.prisma.customer.findMany({
          select: { id: true, code: true, name: true, billingCurrency: true },
        }),
        this.prisma.customerBill.findMany({
          where: { period },
          select: { customerId: true, amount: true, currency: true },
        }),
        this.prisma.outboundOrder.findMany({
          where: {
            ...(targetWh ? { warehouseId: targetWh } : {}),
            status: { in: ['PACKED', 'SHIPPED', 'SIGNED'] },
            OR: [
              { shippedAt: { gte: start, lt: end } },
              { packedAt: { gte: start, lt: end } },
            ],
          },
          select: {
            id: true,
            customerId: true,
            warehouseId: true,
            pickingStartedAt: true,
            pickedAt: true,
            packingStartedAt: true,
            packedAt: true,
            items: { select: { requiredQty: true } },
            labels: {
              where: { status: 'ACTIVE', source: 'CARRIER_API' },
              select: { carrierQuotedCost: true },
              take: 1,
            },
          },
        }),
        this.prisma.carrierBillLine.findMany({
          where: {
            ...(targetWh ? { warehouseId: targetWh } : {}),
            isByoa: false,
            customerId: { not: null },
            createdAt: { gte: start, lt: end },
          },
          select: {
            outboundOrderId: true,
            customerId: true,
            carrierTotalCost: true,
          },
        }),
        this.prisma.packagingConsumption.findMany({
          where: {
            ...(targetWh ? { warehouseId: targetWh } : {}),
            consumedAt: { gte: start, lt: end },
          },
          select: { customerId: true, totalAmount: true },
        }),
        this.prisma.vasWorkOrder.findMany({
          where: {
            ...(targetWh ? { warehouseId: targetWh } : {}),
            status: 'COMPLETED',
            completedAt: { gte: start, lt: end },
          },
          select: { customerId: true, warehouseId: true, laborMinutes: true },
        }),
        this.prisma.receivingOrder.findMany({
          where: {
            ...(targetWh ? { warehouseId: targetWh } : {}),
            status: 'COMPLETED',
            updatedAt: { gte: start, lt: end },
          },
          select: { customerId: true, warehouseId: true, actualQuantity: true },
        }),
        this.prisma.manualCharge.findMany({
          where: {
            ...(targetWh ? { warehouseId: targetWh } : {}),
            status: { not: 'VOIDED' },
            createdAt: { gte: start, lt: end },
            OR: [{ amount: { lt: 0 } }, { chargeType: { in: ['CLAIM', 'COMPENSATION', 'CREDIT_MEMO'] } }],
          },
          select: { customerId: true, amount: true },
        }),
      ]);

    const rateByWh = new Map<string, number>();
    for (const w of warehouses) {
      const r = Number((w as any).hourlyLaborRate ?? DEFAULT_HOURLY_LABOR_RATE);
      rateByWh.set(w.id, Number.isFinite(r) && r >= 0 ? r : DEFAULT_HOURLY_LABOR_RATE);
    }
    const avgHourlyLaborRate =
      warehouses.length > 0
        ? round2([...rateByWh.values()].reduce((s, v) => s + v, 0) / warehouses.length)
        : DEFAULT_HOURLY_LABOR_RATE;

    const accMap = new Map<
      string,
      {
        customerCode: string;
        customerName: string;
        currency: string;
        ordersCount: number;
        unitsHandled: number;
        billedRevenue: number;
        reconciledCarrierCost: number;
        quotedCarrierCost: number;
        packagingCost: number;
        laborMinutes: number;
        laborCost: number;
        claimsCost: number;
      }
    >();

    const ensureCust = (customerId: string) => {
      let cur = accMap.get(customerId);
      if (!cur) {
        const meta = customers.find((c) => c.id === customerId);
        cur = {
          customerCode: meta?.code ?? customerId,
          customerName: meta?.name ?? customerId,
          currency: (meta?.billingCurrency || 'USD').toUpperCase(),
          ordersCount: 0,
          unitsHandled: 0,
          billedRevenue: 0,
          reconciledCarrierCost: 0,
          quotedCarrierCost: 0,
          packagingCost: 0,
          laborMinutes: 0,
          laborCost: 0,
          claimsCost: 0,
        };
        accMap.set(customerId, cur);
      }
      return cur;
    };

    for (const b of bills) {
      const c = ensureCust(b.customerId);
      c.billedRevenue += Number(b.amount ?? 0);
      if (b.currency) c.currency = b.currency.toUpperCase();
    }

    const reconciledOrderIds = new Set<string>();
    for (const cl of carrierLines) {
      if (!cl.customerId) continue;
      if (cl.outboundOrderId) reconciledOrderIds.add(cl.outboundOrderId);
      const c = ensureCust(cl.customerId);
      c.reconciledCarrierCost += Number(cl.carrierTotalCost ?? 0);
    }

    for (const o of orders) {
      const c = ensureCust(o.customerId);
      c.ordersCount += 1;
      const units = Math.max(
        1,
        ((o as any).items ?? []).reduce((s: number, it: { requiredQty?: number }) => s + Number(it.requiredQty ?? 0), 0),
      );
      c.unitsHandled += units;

      const pickMins = boundedDurationMinutes(o.pickingStartedAt, o.pickedAt, 1.0 + units * 0.2);
      const packMins = boundedDurationMinutes(o.packingStartedAt, o.packedAt, 0.75 + units * 0.1);
      const totalMins = pickMins + packMins;
      const whRate = rateByWh.get(o.warehouseId) ?? avgHourlyLaborRate;
      c.laborMinutes += totalMins;
      c.laborCost += (totalMins / 60) * whRate;

      if (!reconciledOrderIds.has(o.id)) {
        const quoted = Number(o.labels?.[0]?.carrierQuotedCost ?? 0);
        if (quoted > 0) c.quotedCarrierCost += quoted;
      }
    }

    for (const p of packagings) {
      const c = ensureCust(p.customerId);
      c.packagingCost += Number(p.totalAmount ?? 0);
    }

    for (const v of vasOrders) {
      const c = ensureCust(v.customerId);
      const mins = Math.max(0, Number(v.laborMinutes ?? 0));
      const whRate = rateByWh.get(v.warehouseId) ?? avgHourlyLaborRate;
      c.laborMinutes += mins;
      c.laborCost += (mins / 60) * whRate;
    }

    for (const r of receivings) {
      const c = ensureCust(r.customerId);
      const qty = Math.max(0, Number(r.actualQuantity ?? 0));
      c.unitsHandled += qty;
      const mins = qty * 0.15;
      const whRate = rateByWh.get(r.warehouseId) ?? avgHourlyLaborRate;
      c.laborMinutes += mins;
      c.laborCost += (mins / 60) * whRate;
    }

    for (const ch of claimCharges) {
      const c = ensureCust(ch.customerId);
      c.claimsCost += Math.abs(Number(ch.amount ?? 0));
    }

    const rows: CustomerPnlRow[] = [];
    for (const [customerId, a] of accMap.entries()) {
      const billedRevenue = round2(a.billedRevenue);
      const carrierActualCost = round2(a.reconciledCarrierCost + a.quotedCarrierCost);
      const packagingCost = round2(a.packagingCost);
      const laborMinutes = round2(a.laborMinutes);
      const laborHours = round2(a.laborMinutes / 60);
      const laborCost = round2(a.laborCost);
      const claimsCost = round2(a.claimsCost);
      const contributionProfit = round2(
        billedRevenue - carrierActualCost - packagingCost - laborCost - claimsCost,
      );
      const marginPct =
        billedRevenue > 0 ? round2((contributionProfit / billedRevenue) * 100) : null;
      const carrierCostSource: CustomerPnlRow['carrierCostSource'] =
        a.reconciledCarrierCost > 0 && a.quotedCarrierCost > 0
          ? 'MIXED'
          : a.reconciledCarrierCost > 0
            ? 'RECONCILED'
            : a.quotedCarrierCost > 0
              ? 'QUOTED'
              : 'NONE';

      rows.push({
        customerId,
        customerCode: a.customerCode,
        customerName: a.customerName,
        currency: a.currency,
        ordersCount: a.ordersCount,
        unitsHandled: a.unitsHandled,
        billedRevenue,
        carrierActualCost,
        carrierCostSource,
        packagingCost,
        laborMinutes,
        laborHours,
        laborCost,
        claimsCost,
        contributionProfit,
        marginPct,
        isLossMaking: contributionProfit < 0,
      });
    }

    // Surface loss-making customers at the top so commercial teams can act immediately
    rows.sort((x, y) => x.contributionProfit - y.contributionProfit);

    const totalRevenue = round2(rows.reduce((s, r) => s + r.billedRevenue, 0));
    const totalCarrierCost = round2(rows.reduce((s, r) => s + r.carrierActualCost, 0));
    const totalPackagingCost = round2(rows.reduce((s, r) => s + r.packagingCost, 0));
    const totalLaborCost = round2(rows.reduce((s, r) => s + r.laborCost, 0));
    const totalClaimsCost = round2(rows.reduce((s, r) => s + r.claimsCost, 0));
    const totalContributionProfit = round2(rows.reduce((s, r) => s + r.contributionProfit, 0));

    return {
      period,
      warehouseId: targetWh ?? null,
      summary: {
        customersCount: rows.length,
        lossMakingCount: rows.filter((r) => r.isLossMaking).length,
        totalRevenue,
        totalCarrierCost,
        totalPackagingCost,
        totalLaborCost,
        totalClaimsCost,
        totalContributionProfit,
        overallMarginPct:
          totalRevenue > 0 ? round2((totalContributionProfit / totalRevenue) * 100) : null,
        avgHourlyLaborRate,
      },
      rows,
    };
  }

  /**
   * PRD-312: LMS Lite — Operator Productivity Leaderboard (UPH / LPH).
   * Aggregates floor scan actions from OperationLog + PutawayTask + VasWorkOrder by operator.
   */
  async lmsLeaderboard(query: { period?: string; warehouseId?: string }) {
    const { period, start, end } = resolvePeriodRange(query.period);
    const scopedWh = scopedWarehouseId();
    if (scopedWh === NO_WAREHOUSE_SENTINEL) {
      return { period, warehouseId: null, operators: [] as LmsOperatorRow[] };
    }
    const targetWh = scopedWh ?? query.warehouseId?.trim() ?? undefined;

    const FLOOR_ACTIONS = ['PICK', 'PACK', 'COMPLETE_PACKING', 'RECEIVE', 'PUTAWAY', 'COMPLETE'];

    const [logs, users, vasOrders] = await Promise.all([
      this.prisma.operationLog.findMany({
        where: {
          operatorId: { not: null },
          action: { in: FLOOR_ACTIONS },
          createdAt: { gte: start, lt: end },
        },
        select: {
          operatorId: true,
          entityType: true,
          action: true,
          afterData: true,
          createdAt: true,
        },
      }),
      this.prisma.user.findMany({
        where: targetWh ? { warehouseId: targetWh } : {},
        select: { id: true, name: true, email: true, role: true, warehouseId: true },
      }),
      this.prisma.vasWorkOrder.findMany({
        where: {
          ...(targetWh ? { warehouseId: targetWh } : {}),
          status: 'COMPLETED',
          operatorId: { not: null },
          completedAt: { gte: start, lt: end },
        },
        select: { operatorId: true, laborMinutes: true, completedAt: true },
      }),
    ]);

    const userMap = new Map(users.map((u) => [u.id, u]));
    const allowedUserIds = targetWh ? new Set(users.map((u) => u.id)) : null;

    const stats = new Map<
      string,
      {
        totalActions: number;
        unitsProcessed: number;
        pickActions: number;
        packActions: number;
        receiveActions: number;
        putawayActions: number;
        vasMinutes: number;
        activeHourBuckets: Set<string>;
      }
    >();

    const ensureOp = (opId: string) => {
      let cur = stats.get(opId);
      if (!cur) {
        cur = {
          totalActions: 0,
          unitsProcessed: 0,
          pickActions: 0,
          packActions: 0,
          receiveActions: 0,
          putawayActions: 0,
          vasMinutes: 0,
          activeHourBuckets: new Set<string>(),
        };
        stats.set(opId, cur);
      }
      return cur;
    };

    for (const log of logs) {
      const opId = log.operatorId;
      if (!opId) continue;
      if (allowedUserIds && !allowedUserIds.has(opId)) continue;
      const s = ensureOp(opId);
      s.totalActions += 1;
      s.activeHourBuckets.add(log.createdAt.toISOString().slice(0, 13)); // YYYY-MM-DDTHH

      const after = (log.afterData && typeof log.afterData === 'object' ? log.afterData : {}) as Record<string, unknown>;
      const units = Number(after.qty ?? after.movedQty ?? after.scannedQty ?? after.pickedQty ?? after.packedQty ?? 1);
      s.unitsProcessed += Number.isFinite(units) && units > 0 ? units : 1;

      if (log.action === 'PICK') s.pickActions += 1;
      else if (log.action === 'PACK' || log.action === 'COMPLETE_PACKING') s.packActions += 1;
      else if (log.action === 'RECEIVE') s.receiveActions += 1;
      else if (log.action === 'PUTAWAY') s.putawayActions += 1;
    }

    for (const v of vasOrders) {
      if (!v.operatorId) continue;
      if (allowedUserIds && !allowedUserIds.has(v.operatorId)) continue;
      const s = ensureOp(v.operatorId);
      s.vasMinutes += Math.max(0, Number(v.laborMinutes ?? 0));
      if (v.completedAt) s.activeHourBuckets.add(v.completedAt.toISOString().slice(0, 13));
    }

    const operators: LmsOperatorRow[] = [];
    for (const [opId, s] of stats.entries()) {
      const u = userMap.get(opId);
      const activeHours = round2(Math.max(1, s.activeHourBuckets.size + s.vasMinutes / 60));
      operators.push({
        operatorId: opId,
        operatorName: u?.name || u?.email || opId,
        role: u?.role || 'OPERATOR',
        totalActions: s.totalActions,
        unitsProcessed: Math.round(s.unitsProcessed),
        pickActions: s.pickActions,
        packActions: s.packActions,
        receiveActions: s.receiveActions,
        putawayActions: s.putawayActions,
        vasMinutes: Math.round(s.vasMinutes),
        activeHours,
        uph: round2(s.unitsProcessed / activeHours),
        lph: round2(s.totalActions / activeHours),
      });
    }

    operators.sort((a, b) => b.uph - a.uph);
    return { period, warehouseId: targetWh ?? null, operators };
  }
}
