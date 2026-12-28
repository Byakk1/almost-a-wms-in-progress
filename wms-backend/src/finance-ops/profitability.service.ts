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
  revenueScope: 'WAREHOUSE_DETAIL' | 'ACCOUNT_TOTAL';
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
  fxWarnings: string[];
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
   * Formula (all amounts converted into customer's billing currency via Currency.exchangeRateToBase):
   *   Contribution Profit = Billed Revenue (SELL)
   *                       - Carrier Actual/Quoted Cost (COST)
   *                       - Packaging Material Cost
   *                       - Allocated Floor Labor Hours * Warehouse Hourly Rate
   *                       - Claims / Damage Compensation Credits
   */
  async customerPnl(query: { period?: string; warehouseId?: string; reportingCurrency?: string }) {
    const { period, start, end } = resolvePeriodRange(query.period);
    const scopedWh = scopedWarehouseId();
    if (scopedWh === NO_WAREHOUSE_SENTINEL) {
      return {
        period,
        warehouseId: null,
        summary: {
          customersCount: 0,
          lossMakingCount: 0,
          summaryCurrency: (query.reportingCurrency?.trim() || 'CAD').toUpperCase(),
          totalRevenue: 0,
          totalCarrierCost: 0,
          totalPackagingCost: 0,
          totalLaborCost: 0,
          totalClaimsCost: 0,
          totalContributionProfit: 0,
          overallMarginPct: null,
          avgHourlyLaborRate: DEFAULT_HOURLY_LABOR_RATE,
          warnings: [] as string[],
          summaryFxWarnings: [] as string[],
        },
        rows: [] as CustomerPnlRow[],
      };
    }
    const targetWh = scopedWh ?? query.warehouseId?.trim() ?? undefined;

    const [
      warehouses,
      customers,
      currencies,
      bills,
      orders,
      packagings,
      vasOrders,
      receivings,
      claimCharges,
    ] = await Promise.all([
      this.prisma.warehouse.findMany({
        where: targetWh ? { id: targetWh } : {},
        select: { id: true, code: true, name: true, hourlyLaborRate: true },
      }),
      this.prisma.customer.findMany({
        select: { id: true, code: true, name: true, billingCurrency: true },
      }),
      typeof (this.prisma as any).currency?.findMany === 'function'
        ? this.prisma.currency.findMany({
            where: { isActive: true },
            select: { code: true, exchangeRateToBase: true, isBase: true },
          })
        : Promise.resolve([]),
      this.prisma.customerBill.findMany({
        where: { period },
        select: { id: true, customerId: true, amount: true, currency: true },
      }),
      // Shipped-first period attribution prevents Nov 30 packed / Dec 1 shipped orders from being double-counted.
      this.prisma.outboundOrder.findMany({
        where: {
          ...(targetWh ? { warehouseId: targetWh } : {}),
          status: { in: ['PACKED', 'SHIPPED', 'SIGNED'] },
          OR: [
            { shippedAt: { gte: start, lt: end } },
            { shippedAt: null, status: 'PACKED', packedAt: { gte: start, lt: end } },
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
            select: { carrierQuotedCost: true, costCurrency: true },
            take: 1,
          },
        },
      }),
      this.prisma.packagingConsumption.findMany({
        where: {
          ...(targetWh ? { warehouseId: targetWh } : {}),
          consumedAt: { gte: start, lt: end },
        },
        select: { customerId: true, totalAmount: true, currency: true },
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
      // Align strictly with schema.prisma ManualCharge.status ('PENDING' | 'BILLED' | 'VOID')
      // and chargeType ('HANDLING' | 'STORAGE_ADJ' | 'VAS' | 'CLAIM_CREDIT' | 'OTHER').
      this.prisma.manualCharge.findMany({
        where: {
          ...(targetWh ? { warehouseId: targetWh } : {}),
          status: { notIn: ['VOID', 'VOIDED'] },
          chargeDate: { gte: start, lt: end },
          OR: [
            { amount: { lt: 0 } },
            { chargeType: { in: ['CLAIM_CREDIT', 'CLAIM', 'COMPENSATION', 'CREDIT_MEMO'] } },
          ],
        },
        select: { customerId: true, amount: true, currency: true },
      }),
    ]);

    // PRD-402: Attribute carrier invoice costs to the order's actual ship period
    // (`outboundOrderId IN periodOrderIds`), falling back to `importBatch.billingPeriod`
    // for unmatched/ghost tracking lines — never to CSV upload `createdAt`.
    // Chunk IN-clauses at 5,000 IDs to stay well below PostgreSQL's 32,767 bind-parameter limit.
    const CARRIER_LINE_ORDER_BATCH_SIZE = 5_000;
    const periodOrderIds = [...new Set(orders.map((o) => o.id).filter(Boolean))];
    const carrierLineBaseWhere = {
      ...(targetWh ? { warehouseId: targetWh } : {}),
      isByoa: false,
      customerId: { not: null },
    };
    const carrierLineSelect = {
      outboundOrderId: true,
      customerId: true,
      carrierTotalCost: true,
      importBatch: { select: { currency: true } },
    } as const;

    const carrierLines: Array<{
      outboundOrderId: string | null;
      customerId: string | null;
      carrierTotalCost: unknown;
      importBatch?: { currency?: string | null } | null;
    }> = [];

    if (periodOrderIds.length <= CARRIER_LINE_ORDER_BATCH_SIZE) {
      const carrierLineOr: Array<Record<string, unknown>> = [
        { outboundOrderId: null, importBatch: { billingPeriod: period } },
      ];
      if (periodOrderIds.length > 0) {
        carrierLineOr.unshift({ outboundOrderId: { in: periodOrderIds } });
      }
      const batchRows = await this.prisma.carrierBillLine.findMany({
        where: { ...carrierLineBaseWhere, OR: carrierLineOr },
        select: carrierLineSelect,
      });
      carrierLines.push(...batchRows);
    } else {
      for (let i = 0; i < periodOrderIds.length; i += CARRIER_LINE_ORDER_BATCH_SIZE) {
        const orderBatch = periodOrderIds.slice(i, i + CARRIER_LINE_ORDER_BATCH_SIZE);
        const batchWhere =
          i === 0
            ? {
                ...carrierLineBaseWhere,
                OR: [
                  { outboundOrderId: { in: orderBatch } },
                  { outboundOrderId: null, importBatch: { billingPeriod: period } },
                ],
              }
            : {
                ...carrierLineBaseWhere,
                outboundOrderId: { in: orderBatch },
              };
        const batchRows = await this.prisma.carrierBillLine.findMany({
          where: batchWhere,
          select: carrierLineSelect,
        });
        carrierLines.push(...batchRows);
      }
    }

    // When filtering by a single warehouse, prefer per-warehouse BillChargeDetail lines over whole-account CustomerBill totals.
    const targetWhCode = targetWh
      ? (warehouses.find((w) => w.id === targetWh) ?? warehouses[0])?.code?.trim().toUpperCase() ?? null
      : null;
    const billIds = bills.map((b) => b.id).filter(Boolean);
    const warehouseBillDetails =
      targetWh &&
      targetWhCode &&
      billIds.length > 0 &&
      typeof (this.prisma as any).billChargeDetail?.findMany === 'function'
        ? await this.prisma.billChargeDetail.findMany({
            where: { billId: { in: billIds } },
            select: { billId: true, amount: true, currency: true, meta: true },
          })
        : [];

    const rateByCode = new Map<string, number>();
    let baseCurrency = 'USD';
    for (const c of currencies as Array<{ code: string; exchangeRateToBase: unknown; isBase?: boolean }>) {
      const code = c.code.trim().toUpperCase();
      const rate = Number(c.exchangeRateToBase);
      if (Number.isFinite(rate) && rate > 0) rateByCode.set(code, rate);
      if (c.isBase) baseCurrency = code;
    }

    const summaryWarnings = new Set<string>();

    const convertToCurrency = (
      amount: number,
      fromCurrency: string | null | undefined,
      toCurrency: string,
      rowWarnings: Set<string>,
      label: string,
    ): number => {
      if (!Number.isFinite(amount) || amount === 0) return 0;
      const src = (fromCurrency || toCurrency).trim().toUpperCase();
      const dst = toCurrency.trim().toUpperCase();
      if (src === dst) return amount;
      const fromRate = rateByCode.get(src);
      const toRate = rateByCode.get(dst);
      if (!fromRate || !toRate) {
        const msg = `FX_MISSING (${src} -> ${dst}) on ${label}`;
        rowWarnings.add(msg);
        summaryWarnings.add(msg);
        return amount;
      }
      return amount * (fromRate / toRate);
    };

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
        revenueScope: 'WAREHOUSE_DETAIL' | 'ACCOUNT_TOTAL';
        reconciledCarrierCost: number;
        quotedCarrierCost: number;
        packagingCost: number;
        laborMinutes: number;
        laborCost: number;
        claimsCost: number;
        fxWarnings: Set<string>;
      }
    >();

    const ensureCust = (customerId: string) => {
      let cur = accMap.get(customerId);
      if (!cur) {
        const meta = customers.find((c) => c.id === customerId);
        cur = {
          customerCode: meta?.code ?? customerId,
          customerName: meta?.name ?? customerId,
          currency: (meta?.billingCurrency || baseCurrency).toUpperCase(),
          ordersCount: 0,
          unitsHandled: 0,
          billedRevenue: 0,
          revenueScope: 'ACCOUNT_TOTAL',
          reconciledCarrierCost: 0,
          quotedCarrierCost: 0,
          packagingCost: 0,
          laborMinutes: 0,
          laborCost: 0,
          claimsCost: 0,
          fxWarnings: new Set<string>(),
        };
        accMap.set(customerId, cur);
      }
      return cur;
    };

    // Index BillChargeDetail by billId when filtering by single warehouse
    const detailsByBill = new Map<string, Array<{ amount: unknown; currency: string; warehouseCode: string | null }>>();
    for (const d of warehouseBillDetails) {
      const meta = (d.meta && typeof d.meta === 'object' && !Array.isArray(d.meta)
        ? d.meta
        : {}) as Record<string, unknown>;
      const whCode = typeof meta.warehouseCode === 'string' ? meta.warehouseCode.trim().toUpperCase() : null;
      const list = detailsByBill.get(d.billId) ?? [];
      list.push({ amount: d.amount, currency: d.currency, warehouseCode: whCode });
      detailsByBill.set(d.billId, list);
    }

    for (const b of bills) {
      const c = ensureCust(b.customerId);
      if (b.currency) c.currency = b.currency.toUpperCase();
      if (targetWh && targetWhCode) {
        const dets = detailsByBill.get(b.id) ?? [];
        const hasTaggedWhDetails = dets.some((d) => d.warehouseCode !== null);
        if (hasTaggedWhDetails) {
          c.revenueScope = 'WAREHOUSE_DETAIL';
          for (const d of dets) {
            if (d.warehouseCode === targetWhCode) {
              c.billedRevenue += convertToCurrency(
                Number(d.amount ?? 0),
                d.currency,
                c.currency,
                c.fxWarnings,
                'bill revenue',
              );
            }
          }
          continue;
        }
        // Fallback when single-warehouse filter is active on a bill lacking warehouse-tagged details
        const warn = `SINGLE_WAREHOUSE_REVENUE_FALLBACK: bill ${b.id} has no per-warehouse detail tags; showing account total`;
        c.fxWarnings.add(warn);
        summaryWarnings.add(warn);
      }
      c.billedRevenue += convertToCurrency(
        Number(b.amount ?? 0),
        b.currency,
        c.currency,
        c.fxWarnings,
        'bill revenue',
      );
    }

    const reconciledOrderIds = new Set<string>();
    for (const cl of carrierLines) {
      if (!cl.customerId) continue;
      if (cl.outboundOrderId) reconciledOrderIds.add(cl.outboundOrderId);
      const c = ensureCust(cl.customerId);
      const lineCurrency = (cl as any).importBatch?.currency ?? c.currency;
      c.reconciledCarrierCost += convertToCurrency(
        Number(cl.carrierTotalCost ?? 0),
        lineCurrency,
        c.currency,
        c.fxWarnings,
        'carrier cost',
      );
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
      c.laborCost += convertToCurrency(
        (totalMins / 60) * whRate,
        baseCurrency,
        c.currency,
        c.fxWarnings,
        'labor cost',
      );

      if (!reconciledOrderIds.has(o.id)) {
        const lbl = o.labels?.[0];
        const quoted = Number(lbl?.carrierQuotedCost ?? 0);
        if (quoted > 0) {
          c.quotedCarrierCost += convertToCurrency(
            quoted,
            (lbl as any)?.costCurrency ?? c.currency,
            c.currency,
            c.fxWarnings,
            'quoted carrier cost',
          );
        }
      }
    }

    for (const p of packagings) {
      const c = ensureCust(p.customerId);
      c.packagingCost += convertToCurrency(
        Number(p.totalAmount ?? 0),
        (p as any).currency,
        c.currency,
        c.fxWarnings,
        'packaging cost',
      );
    }

    for (const v of vasOrders) {
      const c = ensureCust(v.customerId);
      const mins = Math.max(0, Number(v.laborMinutes ?? 0));
      const whRate = rateByWh.get(v.warehouseId) ?? avgHourlyLaborRate;
      c.laborMinutes += mins;
      c.laborCost += convertToCurrency(
        (mins / 60) * whRate,
        baseCurrency,
        c.currency,
        c.fxWarnings,
        'VAS labor cost',
      );
    }

    for (const r of receivings) {
      const c = ensureCust(r.customerId);
      const qty = Math.max(0, Number(r.actualQuantity ?? 0));
      c.unitsHandled += qty;
      const mins = qty * 0.15;
      const whRate = rateByWh.get(r.warehouseId) ?? avgHourlyLaborRate;
      c.laborMinutes += mins;
      c.laborCost += convertToCurrency(
        (mins / 60) * whRate,
        baseCurrency,
        c.currency,
        c.fxWarnings,
        'receiving labor cost',
      );
    }

    for (const ch of claimCharges) {
      const c = ensureCust(ch.customerId);
      c.claimsCost += convertToCurrency(
        Math.abs(Number(ch.amount ?? 0)),
        (ch as any).currency,
        c.currency,
        c.fxWarnings,
        'claims credit',
      );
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
        revenueScope: a.revenueScope,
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
        fxWarnings: [...a.fxWarnings],
      });
    }

    // Surface loss-making customers at the top so commercial teams can act immediately
    rows.sort((x, y) => x.contributionProfit - y.contributionProfit);

    // PRD-402: Normalize cross-currency customer rows into a single summaryCurrency
    // (defaulting to baseCurrency) so CAD + USD totals are never summed raw.
    const summaryCurrency = (query.reportingCurrency?.trim() || baseCurrency).toUpperCase();
    const summaryFxWarnings = new Set<string>();
    const toSummary = (amount: number, fromCurr: string, label: string) =>
      convertToCurrency(amount, fromCurr, summaryCurrency, summaryFxWarnings, label);

    const totalRevenue = round2(
      rows.reduce((s, r) => s + toSummary(r.billedRevenue, r.currency, 'summary revenue'), 0),
    );
    const totalCarrierCost = round2(
      rows.reduce((s, r) => s + toSummary(r.carrierActualCost, r.currency, 'summary carrier cost'), 0),
    );
    const totalPackagingCost = round2(
      rows.reduce((s, r) => s + toSummary(r.packagingCost, r.currency, 'summary packaging cost'), 0),
    );
    const totalLaborCost = round2(
      rows.reduce((s, r) => s + toSummary(r.laborCost, r.currency, 'summary labor cost'), 0),
    );
    const totalClaimsCost = round2(
      rows.reduce((s, r) => s + toSummary(r.claimsCost, r.currency, 'summary claims cost'), 0),
    );
    const totalContributionProfit = round2(
      totalRevenue - totalCarrierCost - totalPackagingCost - totalLaborCost - totalClaimsCost,
    );

    return {
      period,
      warehouseId: targetWh ?? null,
      summary: {
        customersCount: rows.length,
        lossMakingCount: rows.filter((r) => r.isLossMaking).length,
        summaryCurrency,
        totalRevenue,
        totalCarrierCost,
        totalPackagingCost,
        totalLaborCost,
        totalClaimsCost,
        totalContributionProfit,
        overallMarginPct:
          totalRevenue > 0 ? round2((totalContributionProfit / totalRevenue) * 100) : null,
        avgHourlyLaborRate,
        warnings: [...summaryWarnings],
        summaryFxWarnings: [...summaryFxWarnings],
      },
      rows,
    };
  }

  /**
   * PRD-312: LMS Lite — Operator Productivity Leaderboard (UPH / LPH).
   * Active hours are estimated from distinct active scan hour-buckets + VAS labor minutes
   * (advisory operational benchmark, not a payroll timeclock).
   */
  async lmsLeaderboard(query: { period?: string; warehouseId?: string }) {
    const { period, start, end } = resolvePeriodRange(query.period);
    const scopedWh = scopedWarehouseId();
    if (scopedWh === NO_WAREHOUSE_SENTINEL) {
      return {
        period,
        warehouseId: null,
        isEstimated: true,
        estimationNote:
          'Active hours are estimated from distinct scan hour-buckets + VAS labor minutes (benchmark reference only, not payroll timeclock).',
        operators: [] as LmsOperatorRow[],
      };
    }
    const targetWh = scopedWh ?? query.warehouseId?.trim() ?? undefined;

    const FLOOR_ACTIONS = ['PICK', 'PACK', 'COMPLETE_PACKING', 'PACK_BY_SKU', 'RECEIVE', 'PUTAWAY', 'COMPLETE'];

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

      // PRD-402: OperationLog.afterData is persisted as a JSON string (`String?`).
      // Parse safely so real unit quantities are counted instead of always falling back to 1.
      let after: Record<string, unknown> = {};
      if (log.afterData) {
        if (typeof log.afterData === 'string') {
          try {
            const parsed = JSON.parse(log.afterData);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              after = parsed as Record<string, unknown>;
            }
          } catch {
            after = {};
          }
        } else if (typeof log.afterData === 'object') {
          after = log.afterData as Record<string, unknown>;
        }
      }
      const units = Number(
        after.qty ??
          after.movedQty ??
          after.scannedQty ??
          after.receivedQty ??
          after.pickedQty ??
          after.packedQty ??
          1,
      );
      s.unitsProcessed += Number.isFinite(units) && units > 0 ? units : 1;

      if (log.action === 'PICK') s.pickActions += 1;
      else if (log.action === 'PACK' || log.action === 'COMPLETE_PACKING' || log.action === 'PACK_BY_SKU') s.packActions += 1;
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
    return {
      period,
      warehouseId: targetWh ?? null,
      isEstimated: true,
      estimationNote:
        'Active hours are estimated from distinct scan hour-buckets + VAS labor minutes (benchmark reference only, not payroll timeclock).',
      operators,
    };
  }
}
