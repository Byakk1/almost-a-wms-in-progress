import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RateCardsService } from '../rate-cards/rate-cards.service';
import { OperationLogService } from '../common/operation-log.service';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import { RunZoneSimulationDto } from './dto/zone-simulator.dto';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
const WEIGHT_SCALED_UNITS = new Set(['PER_KG']);

const SIMULATABLE_STATUSES = [
  'ALLOCATED',
  'WAVE_ASSIGNED',
  'PICKING',
  'PICKED',
  'PACKING',
  'PACKED',
  'SHIPPED',
  'SIGNED',
];

interface NormalizedSimOrder {
  orderRef: string;
  destination: string;
  province: string;
  country: string;
  weightKg: number;
  items: Array<{ sku: string; productName: string; qty: number }>;
}

interface OriginQuoteResult {
  amount: number;
  zone: string;
  currency: string;
}

/** Extract clean 3-char postal prefix (CA FSA like M5V / US 3-digit SCF like 902). */
export function extractRegionPrefix(rawZip: string): string {
  const clean = rawZip.replace(/\s+/g, '').toUpperCase();
  if (!clean) return 'UNKNOWN';
  return clean.slice(0, Math.min(3, clean.length));
}

@Injectable()
export class ZoneSimulatorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateCards: RateCardsService,
    @Optional() private readonly opLog?: OperationLogService,
  ) {}

  // ─── Options Discovery (Active Carriers, Origins & Fuel Rates) ───────

  async getOptions(carrierFilter?: string) {
    const [cards, warehouses, fuelRates] = await Promise.all([
      this.prisma.rateCard.findMany({
        where: {
          type: 'SHIPPING',
          status: 'ACTIVE',
          ...(carrierFilter?.trim() ? { carrier: carrierFilter.trim() } : {}),
        },
        select: { id: true, name: true, carrier: true, cardRole: true, currency: true },
        orderBy: { effectiveAt: 'desc' },
      }),
      this.prisma.warehouse.findMany({
        where: { isActive: true },
        select: { id: true, code: true, name: true, address: true },
        orderBy: { code: 'asc' },
      }),
      (this.prisma as any).fuelSurchargeRate?.findMany
        ? (this.prisma as any).fuelSurchargeRate.findMany({
            where: { isActive: true },
            orderBy: { effectiveFrom: 'desc' },
          })
        : Promise.resolve([]),
    ]);

    const cardIds = cards.map((c) => c.id);
    const zoneRows =
      cardIds.length > 0 && this.prisma.shippingZone?.findMany
        ? await this.prisma.shippingZone.findMany({
            where: { rateCardId: { in: cardIds } },
            distinct: ['rateCardId', 'origin'],
            select: { rateCardId: true, origin: true },
          })
        : [];

    const cardById = new Map(cards.map((c) => [c.id, c]));
    const originsByCarrier = new Map<string, Set<string>>();
    const carrierCurrency = new Map<string, string>();
    for (const c of cards) {
      if (!c.carrier) continue;
      if (!originsByCarrier.has(c.carrier)) originsByCarrier.set(c.carrier, new Set());
      if (!carrierCurrency.has(c.carrier)) carrierCurrency.set(c.carrier, c.currency || 'CAD');
    }
    for (const z of zoneRows) {
      const card = cardById.get(z.rateCardId);
      if (!card?.carrier || !z.origin?.trim()) continue;
      const set = originsByCarrier.get(card.carrier) ?? new Set<string>();
      set.add(z.origin.trim());
      originsByCarrier.set(card.carrier, set);
    }

    const fuelByCarrier = new Map<string, number>();
    for (const fr of fuelRates as any[]) {
      const key = String(fr.carrier ?? '').trim().toUpperCase();
      if (key && !fuelByCarrier.has(key)) {
        fuelByCarrier.set(key, Number(fr.ratePct ?? 0));
      }
    }

    const carriers = [...originsByCarrier.entries()].map(([carrier, origSet]) => ({
      carrier,
      currency: carrierCurrency.get(carrier) ?? 'CAD',
      origins: [...origSet].sort(),
      activeFuelRatePct: fuelByCarrier.get(carrier.toUpperCase()) ?? 0,
    }));

    return { carriers, warehouses };
  }

  // ─── Multi-Node Zone Skipping Simulation Engine ──────────────────────

  async simulate(dto: RunZoneSimulationDto, actor?: { sub?: string }) {
    const carrier = dto.carrier.trim();
    const cardRole = dto.cardRole ?? 'SELL';
    const lookbackDays = Number(dto.lookbackDays ?? 90);
    const baselineOrigin = dto.baselineOrigin.trim();
    const candidateOrigins = Array.from(
      new Set(dto.candidateOrigins.map((o) => o.trim()).filter(Boolean)),
    );
    if (candidateOrigins.length < 2) {
      throw new BadRequestException('请至少选择 2 个不重复的候选发货仓进行多仓对比');
    }

    const extraTransferCost = round2(Number(dto.extraTransferCost ?? 0));

    // Resolve active fuel rate unless explicitly overridden
    let fuelRatePct =
      dto.fuelRatePctOverride !== undefined && dto.fuelRatePctOverride !== null
        ? Number(dto.fuelRatePctOverride)
        : 0;
    if (
      (dto.fuelRatePctOverride === undefined || dto.fuelRatePctOverride === null) &&
      (this.prisma as any).fuelSurchargeRate?.findFirst
    ) {
      const now = new Date();
      const fuelRow = await (this.prisma as any).fuelSurchargeRate.findFirst({
        where: {
          carrier: { equals: carrier, mode: 'insensitive' },
          isActive: true,
          effectiveFrom: { lte: now },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
        },
        orderBy: { effectiveFrom: 'desc' },
      });
      if (fuelRow) fuelRatePct = Number(fuelRow.ratePct ?? 0);
    }
    const fuelMultiplier = 1 + fuelRatePct / 100;

    // 1. Load & normalize orders from selected source
    let customerName: string | null = null;
    if (dto.customerId && this.prisma.customer?.findUnique) {
      const cust = await this.prisma.customer.findUnique({
        where: { id: dto.customerId },
        select: { id: true, name: true },
      });
      if (!cust) throw new NotFoundException('指定货主不存在');
      customerName = cust.name;
    }

    const orders: NormalizedSimOrder[] = [];
    if (dto.sourceType === 'HISTORICAL_ORDERS') {
      const since = new Date(Date.now() - lookbackDays * 86_400_000);
      const dbOrders = await this.prisma.outboundOrder.findMany({
        where: {
          ...(dto.customerId ? { customerId: dto.customerId } : {}),
          status: { in: SIMULATABLE_STATUSES as any },
          createdAt: { gte: since },
          recipientZip: { not: null },
        },
        include: {
          items: {
            include: {
              product: { select: { sku: true, name: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 5000,
      });

      for (const o of dbOrders) {
        const dest = (o.recipientZip ?? '').trim();
        if (!dest) continue;
        const wt = Number(
          o.packageBillingWeight ?? o.packageActualWeight ?? o.totalWeightKg ?? 0,
        );
        orders.push({
          orderRef: o.orderNo,
          destination: dest,
          province: (o.recipientProvince ?? '').trim().toUpperCase(),
          country: (o.recipientCountry ?? '').trim().toUpperCase(),
          weightKg: wt > 0 ? round3(wt) : 0.5,
          items: (o.items ?? []).map((it: any) => ({
            sku: it.product?.sku ?? it.productId,
            productName: it.product?.name ?? it.product?.sku ?? '',
            qty: Number(it.quantity ?? 1),
          })),
        });
      }
    } else {
      const rawOrders = dto.orders ?? [];
      if (rawOrders.length === 0) {
        throw new BadRequestException('CSV 模式至少需要提供 1 条订单样本（含邮编与重量）');
      }
      rawOrders.forEach((o, idx) => {
        const dest = o.destination.trim();
        if (!dest) return;
        orders.push({
          orderRef: o.orderRef?.trim() || `ROW-${idx + 1}`,
          destination: dest,
          province: (o.province ?? '').trim().toUpperCase(),
          country: (o.country ?? '').trim().toUpperCase(),
          weightKg: round3(Number(o.weightKg)),
          items: o.sku?.trim()
            ? [
                {
                  sku: o.sku.trim(),
                  productName: o.productName?.trim() || o.sku.trim(),
                  qty: Number(o.qty ?? 1),
                },
              ]
            : [],
        });
      });
    }

    if (orders.length === 0) {
      throw new BadRequestException(
        dto.sourceType === 'HISTORICAL_ORDERS'
          ? `过去 ${lookbackDays} 天内未找到含收件邮编的有效出库单，请调整时间范围或改用 CSV 样本试算`
          : '未解析到包含有效邮编的订单行',
      );
    }

    // 2. Cached per-(origin, destination, weight) rate card evaluator
    const atIso = new Date().toISOString();
    const quoteCache = new Map<string, OriginQuoteResult | null>();

    const quoteOrigin = async (
      origin: string,
      destination: string,
      weightKg: number,
    ): Promise<OriginQuoteResult | null> => {
      const cacheKey = `${origin}|${destination.replace(/\s+/g, '').toUpperCase()}|${weightKg}`;
      if (quoteCache.has(cacheKey)) return quoteCache.get(cacheKey)!;

      try {
        const ask = (qty: number) =>
          this.rateCards.quote({
            customerId: cardRole === 'SELL' ? dto.customerId : undefined,
            type: 'SHIPPING',
            cardRole,
            carrier,
            destination,
            origin,
            tierBasis: 'WEIGHT_KG',
            value: weightKg,
            quantity: qty,
            at: atIso,
          } as any);

        const probe = await ask(1);
        const q = WEIGHT_SCALED_UNITS.has(probe.chargeUnit) ? await ask(weightKg) : probe;
        if (!q || q.quoteOnRequest || q.amount === null || q.amount === undefined) {
          quoteCache.set(cacheKey, null);
          return null;
        }
        const totalWithFuel = round2(Number(q.amount) * fuelMultiplier);
        const res: OriginQuoteResult = {
          amount: totalWithFuel,
          zone: String(q.zone ?? 'N/A'),
          currency: String(q.currency ?? 'CAD'),
        };
        quoteCache.set(cacheKey, res);
        return res;
      } catch {
        quoteCache.set(cacheKey, null);
        return null;
      }
    };

    // 3. Evaluate all orders across baseline + candidate origins
    let currency = 'CAD';
    let pricedCount = 0;
    let unpricedCount = 0;
    let baselineTotalCost = 0;
    let optimizedTotalCost = 0;
    let shiftedOrderCount = 0;

    const nodeAgg = new Map<
      string,
      {
        origin: string;
        orderCount: number;
        totalWeightKg: number;
        totalFreightCost: number;
        zoneNumSum: number;
        zoneNumCount: number;
        savingsContributed: number;
      }
    >();
    for (const orig of candidateOrigins) {
      nodeAgg.set(orig, {
        origin: orig,
        orderCount: 0,
        totalWeightKg: 0,
        totalFreightCost: 0,
        zoneNumSum: 0,
        zoneNumCount: 0,
        savingsContributed: 0,
      });
    }

    const regionAgg = new Map<
      string,
      {
        regionKey: string;
        province: string;
        orderCount: number;
        baselineCost: number;
        optimizedCost: number;
        savings: number;
        baseZoneCounts: Map<string, number>;
        bestOriginCounts: Map<string, number>;
        bestZoneCounts: Map<string, number>;
      }
    >();

    const shiftAgg = new Map<
      string,
      { fromZone: string; toZone: string; orderCount: number; totalSavings: number }
    >();

    const skuAgg = new Map<
      string,
      {
        sku: string;
        productName: string;
        totalUnits: number;
        totalOrders: number;
        byOrigin: Map<string, { units: number; orders: number }>;
      }
    >();

    const sampleRoutes: Array<{
      orderRef: string;
      destination: string;
      province: string;
      weightKg: number;
      baselineZone: string;
      baselineCost: number;
      bestOrigin: string;
      bestZone: string;
      bestCost: number;
      savings: number;
    }> = [];

    for (const ord of orders) {
      const baseQ = await quoteOrigin(baselineOrigin, ord.destination, ord.weightKg);
      if (!baseQ) {
        unpricedCount += 1;
        continue;
      }
      currency = baseQ.currency;

      let bestOrigin = baselineOrigin;
      let bestQ = baseQ;
      let foundAnyCandidate = false;

      for (const cand of candidateOrigins) {
        const candQ = await quoteOrigin(cand, ord.destination, ord.weightKg);
        if (!candQ) continue;
        if (!foundAnyCandidate) {
          foundAnyCandidate = true;
          bestOrigin = cand;
          bestQ = candQ;
        } else if (
          candQ.amount < bestQ.amount - 0.001 ||
          (Math.abs(candQ.amount - bestQ.amount) <= 0.001 && cand === baselineOrigin)
        ) {
          bestOrigin = cand;
          bestQ = candQ;
        }
      }

      if (!foundAnyCandidate) {
        unpricedCount += 1;
        continue;
      }

      pricedCount += 1;
      const savings = round2(baseQ.amount - bestQ.amount);
      baselineTotalCost = round2(baselineTotalCost + baseQ.amount);
      optimizedTotalCost = round2(optimizedTotalCost + bestQ.amount);
      if (bestOrigin !== baselineOrigin) shiftedOrderCount += 1;

      // Node aggregation
      const nRow = nodeAgg.get(bestOrigin)!;
      nRow.orderCount += 1;
      nRow.totalWeightKg = round3(nRow.totalWeightKg + ord.weightKg);
      nRow.totalFreightCost = round2(nRow.totalFreightCost + bestQ.amount);
      nRow.savingsContributed = round2(nRow.savingsContributed + savings);
      const zNum = Number(bestQ.zone.replace(/[^0-9.]/g, ''));
      if (Number.isFinite(zNum) && zNum > 0) {
        nRow.zoneNumSum += zNum;
        nRow.zoneNumCount += 1;
      }

      // Region / Postcode heatmap aggregation
      const regionKey = extractRegionPrefix(ord.destination);
      const rRow = regionAgg.get(regionKey) ?? {
        regionKey,
        province: ord.province || ord.country || '—',
        orderCount: 0,
        baselineCost: 0,
        optimizedCost: 0,
        savings: 0,
        baseZoneCounts: new Map<string, number>(),
        bestOriginCounts: new Map<string, number>(),
        bestZoneCounts: new Map<string, number>(),
      };
      rRow.orderCount += 1;
      rRow.baselineCost = round2(rRow.baselineCost + baseQ.amount);
      rRow.optimizedCost = round2(rRow.optimizedCost + bestQ.amount);
      rRow.savings = round2(rRow.savings + savings);
      if (rRow.province === '—' && ord.province) rRow.province = ord.province;
      rRow.baseZoneCounts.set(baseQ.zone, (rRow.baseZoneCounts.get(baseQ.zone) ?? 0) + 1);
      rRow.bestOriginCounts.set(bestOrigin, (rRow.bestOriginCounts.get(bestOrigin) ?? 0) + 1);
      rRow.bestZoneCounts.set(bestQ.zone, (rRow.bestZoneCounts.get(bestQ.zone) ?? 0) + 1);
      regionAgg.set(regionKey, rRow);

      // Zone shift aggregation (only when zone or origin improved)
      if (baseQ.zone !== bestQ.zone || bestOrigin !== baselineOrigin) {
        const sKey = `${baseQ.zone}->${bestQ.zone}`;
        const sRow = shiftAgg.get(sKey) ?? {
          fromZone: baseQ.zone,
          toZone: bestQ.zone,
          orderCount: 0,
          totalSavings: 0,
        };
        sRow.orderCount += 1;
        sRow.totalSavings = round2(sRow.totalSavings + savings);
        shiftAgg.set(sKey, sRow);
      }

      // SKU-level split allocation aggregation
      for (const it of ord.items) {
        if (!it.sku) continue;
        const sk = skuAgg.get(it.sku) ?? {
          sku: it.sku,
          productName: it.productName || it.sku,
          totalUnits: 0,
          totalOrders: 0,
          byOrigin: new Map<string, { units: number; orders: number }>(),
        };
        sk.totalUnits += it.qty;
        sk.totalOrders += 1;
        const origStat = sk.byOrigin.get(bestOrigin) ?? { units: 0, orders: 0 };
        origStat.units += it.qty;
        origStat.orders += 1;
        sk.byOrigin.set(bestOrigin, origStat);
        skuAgg.set(it.sku, sk);
      }

      if (sampleRoutes.length < 50) {
        sampleRoutes.push({
          orderRef: ord.orderRef,
          destination: ord.destination,
          province: ord.province || '—',
          weightKg: ord.weightKg,
          baselineZone: baseQ.zone,
          baselineCost: baseQ.amount,
          bestOrigin,
          bestZone: bestQ.zone,
          bestCost: bestQ.amount,
          savings,
        });
      }
    }

    if (pricedCount === 0) {
      throw new BadRequestException(
        `所选承运商「${carrier}」在基准仓「${baselineOrigin}」下未能成功匹配任何订单邮编分区，请核查 ShippingZone 配置`,
      );
    }

    const grossSavings = round2(baselineTotalCost - optimizedTotalCost);
    const netSavings = round2(grossSavings - extraTransferCost);
    const savingsPct = baselineTotalCost > 0 ? round2((grossSavings / baselineTotalCost) * 100) : 0;
    const avgSavingsPerOrder = round2(grossSavings / pricedCount);
    const annualFactor = 365 / Math.max(1, lookbackDays);
    const annualizedGrossSavings = round2(grossSavings * annualFactor);
    const annualizedNetSavings = round2(netSavings * annualFactor);
    const roiPct = extraTransferCost > 0 ? round2((netSavings / extraTransferCost) * 100) : null;

    const topKey = (m: Map<string, number>) => {
      let best = '—';
      let bestCnt = -1;
      for (const [k, v] of m.entries()) {
        if (v > bestCnt) {
          best = k;
          bestCnt = v;
        }
      }
      return best;
    };

    const nodeBreakdown = [...nodeAgg.values()]
      .map((n) => ({
        origin: n.origin,
        orderCount: n.orderCount,
        orderSharePct: round2((n.orderCount / pricedCount) * 100),
        totalWeightKg: n.totalWeightKg,
        totalFreightCost: n.totalFreightCost,
        avgFreightCost: n.orderCount > 0 ? round2(n.totalFreightCost / n.orderCount) : 0,
        avgZone: n.zoneNumCount > 0 ? round2(n.zoneNumSum / n.zoneNumCount) : null,
        savingsContributed: n.savingsContributed,
      }))
      .sort((a, b) => b.orderCount - a.orderCount);

    const rawHeatmap = [...regionAgg.values()].sort((a, b) => b.orderCount - a.orderCount).slice(0, 25);
    const maxRegionCount = Math.max(1, ...rawHeatmap.map((r) => r.orderCount));
    const heatmap = rawHeatmap.map((r) => ({
      regionKey: r.regionKey,
      province: r.province,
      orderCount: r.orderCount,
      orderSharePct: round2((r.orderCount / pricedCount) * 100),
      baselineZone: topKey(r.baseZoneCounts),
      bestOrigin: topKey(r.bestOriginCounts),
      bestZone: topKey(r.bestZoneCounts),
      baselineCost: r.baselineCost,
      optimizedCost: r.optimizedCost,
      savings: r.savings,
      heatIntensity: Math.round((r.orderCount / maxRegionCount) * 100),
    }));

    const zoneShifts = [...shiftAgg.values()]
      .map((s) => ({
        ...s,
        avgSavingsPerOrder: s.orderCount > 0 ? round2(s.totalSavings / s.orderCount) : 0,
      }))
      .sort((a, b) => b.totalSavings - a.totalSavings)
      .slice(0, 20);

    const skuAllocations = [...skuAgg.values()]
      .sort((a, b) => b.totalUnits - a.totalUnits)
      .slice(0, 100)
      .map((sk) => ({
        sku: sk.sku,
        productName: sk.productName,
        totalUnits: sk.totalUnits,
        totalOrders: sk.totalOrders,
        splits: candidateOrigins.map((orig) => {
          const st = sk.byOrigin.get(orig) ?? { units: 0, orders: 0 };
          return {
            origin: orig,
            units: st.units,
            orders: st.orders,
            sharePct: sk.totalUnits > 0 ? round2((st.units / sk.totalUnits) * 100) : 0,
          };
        }),
      }));

    const resultPayload = {
      summary: {
        sourceType: dto.sourceType,
        customerId: dto.customerId ?? null,
        customerName,
        carrier,
        cardRole,
        lookbackDays,
        baselineOrigin,
        candidateOrigins,
        currency,
        fuelRatePct,
        extraTransferCost,
        orderCount: orders.length,
        pricedCount,
        unpricedCount,
        shiftedOrderCount,
        shiftedOrderPct: round2((shiftedOrderCount / pricedCount) * 100),
        baselineTotalCost,
        optimizedTotalCost,
        grossSavings,
        netSavings,
        savingsPct,
        avgSavingsPerOrder,
        annualizedGrossSavings,
        annualizedNetSavings,
        roiPct,
      },
      nodeBreakdown,
      heatmap,
      zoneShifts,
      skuAllocations,
      sampleRoutes,
    };

    if (!dto.saveReport) {
      return { savedReport: null, ...resultPayload };
    }

    // 4. Persist ZoneSimulationReport snapshot when saveReport === true
    const title =
      dto.title?.trim() ||
      `${customerName ? `${customerName} · ` : ''}${carrier} 多仓分仓方案 (${baselineOrigin} → ${candidateOrigins.join('+')})`;

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const saved = await this.prisma.$transaction(async (tx) => {
          if (typeof (tx as any).$executeRaw === 'function') {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('zone_sim_report_no'))`;
          }
          const prefix = dailyPrefix('ZSM');
          const last = await tx.zoneSimulationReport.findFirst({
            where: { reportNo: { startsWith: prefix } },
            orderBy: { reportNo: 'desc' },
            select: { reportNo: true },
          });
          const reportNo = nextDocNo(prefix, last?.reportNo ?? null);

          const row = await tx.zoneSimulationReport.create({
            data: {
              reportNo,
              title,
              sourceType: dto.sourceType,
              customerId: dto.customerId ?? null,
              customerName,
              carrier,
              cardRole,
              lookbackDays,
              baselineOrigin,
              candidateOriginsJson: JSON.stringify(candidateOrigins),
              currency,
              fuelRatePct,
              extraTransferCost,
              orderCount: orders.length,
              pricedCount,
              unpricedCount,
              baselineTotalCost,
              optimizedTotalCost,
              grossSavings,
              netSavings,
              savingsPct,
              annualizedNetSavings,
              resultJson: JSON.stringify(resultPayload),
              createdBy: actor?.sub ?? null,
            },
          });

          await this.opLog?.log(
            {
              entityType: 'ZONE_SIMULATION_REPORT',
              entityId: row.id,
              action: 'CREATE',
              afterData: {
                reportNo: row.reportNo,
                carrier,
                baselineOrigin,
                candidateOrigins,
                netSavings,
                annualizedNetSavings,
              },
              description: `保存多仓分仓测算方案 ${row.reportNo}：${title}（净省 ${netSavings} ${currency}，年化 ${annualizedNetSavings} ${currency}）`,
              operatorId: actor?.sub,
            },
            tx,
          );

          return row;
        });

        return {
          savedReport: this.formatReportSummary(saved),
          ...resultPayload,
        };
      } catch (e) {
        if (isUniqueViolation(e) && attempt < 4) continue;
        throw e;
      }
    }

    throw new ConflictException('生成测算报告编号冲突，请重试');
  }

  // ─── Saved Report Snapshots CRUD ─────────────────────────────────────

  async listReports(query: { customerId?: string; carrier?: string; page?: number; pageSize?: number }) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const where: Record<string, unknown> = {};
    if (query.customerId?.trim()) where.customerId = query.customerId.trim();
    if (query.carrier?.trim()) where.carrier = query.carrier.trim();

    const [rows, total] = await Promise.all([
      this.prisma.zoneSimulationReport.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.zoneSimulationReport.count({ where }),
    ]);

    return {
      data: rows.map((r) => this.formatReportSummary(r)),
      pagination: { page, pageSize, total },
    };
  }

  async getReport(id: string) {
    const row = await this.prisma.zoneSimulationReport.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('分仓测算报告不存在');
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(row.resultJson);
    } catch {
      parsed = {};
    }
    return {
      ...this.formatReportSummary(row),
      ...parsed,
    };
  }

  async deleteReport(id: string, actor?: { sub?: string }) {
    const row = await this.prisma.zoneSimulationReport.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('分仓测算报告不存在');
    await this.prisma.zoneSimulationReport.delete({ where: { id } });
    await this.opLog?.log({
      entityType: 'ZONE_SIMULATION_REPORT',
      entityId: id,
      action: 'DELETE',
      beforeData: { reportNo: row.reportNo, title: row.title },
      description: `删除多仓分仓测算报告 ${row.reportNo}`,
      operatorId: actor?.sub,
    });
    return { deleted: true, id };
  }

  private formatReportSummary(r: any) {
    let candidateOrigins: string[] = [];
    try {
      const p = JSON.parse(r.candidateOriginsJson);
      if (Array.isArray(p)) candidateOrigins = p.map(String);
    } catch {
      candidateOrigins = [];
    }
    return {
      id: r.id,
      reportNo: r.reportNo,
      title: r.title,
      sourceType: r.sourceType,
      customerId: r.customerId,
      customerName: r.customerName,
      carrier: r.carrier,
      cardRole: r.cardRole,
      lookbackDays: r.lookbackDays,
      baselineOrigin: r.baselineOrigin,
      candidateOrigins,
      currency: r.currency,
      fuelRatePct: Number(r.fuelRatePct ?? 0),
      extraTransferCost: Number(r.extraTransferCost ?? 0),
      orderCount: r.orderCount,
      pricedCount: r.pricedCount,
      unpricedCount: r.unpricedCount,
      baselineTotalCost: Number(r.baselineTotalCost ?? 0),
      optimizedTotalCost: Number(r.optimizedTotalCost ?? 0),
      grossSavings: Number(r.grossSavings ?? 0),
      netSavings: Number(r.netSavings ?? 0),
      savingsPct: Number(r.savingsPct ?? 0),
      annualizedNetSavings: Number(r.annualizedNetSavings ?? 0),
      createdBy: r.createdBy,
      createdAt: r.createdAt,
    };
  }
}
