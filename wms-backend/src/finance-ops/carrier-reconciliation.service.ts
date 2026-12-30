import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { RateCardsService } from '../rate-cards/rate-cards.service';
import { assertTransition, CARRIER_BILL_IMPORT_TRANSITIONS } from '../common/state-machine';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import {
  GenerateClawbacksDto,
  ImportCarrierBillDto,
} from './dto/carrier-reconciliation.dto';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

const SHIPPING_FEE_TYPES = new Set([
  'SHIPPING',
  'FUEL_SURCHARGE',
  'RESIDENTIAL_SURCHARGE',
  'REMOTE_SURCHARGE',
  'ODA_SURCHARGE',
  'AHS_SURCHARGE',
  'ADDRESS_CORRECTION',
]);

@Injectable()
export class CarrierReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    @Optional() private readonly rateCards?: RateCardsService,
  ) {}

  private normalizeTracking(raw: string): string {
    return raw.trim().toUpperCase();
  }

  private async tryQuoteShipping(params: {
    customerId?: string;
    cardRole: 'SELL' | 'COST';
    carrier: string;
    destination?: string | null;
    origin?: string | null;
    weightKg: number;
    at?: Date | null;
  }): Promise<number | null> {
    if (!this.rateCards || !params.destination?.trim() || !(params.weightKg > 0)) {
      return null;
    }
    try {
      const q = await this.rateCards.quote({
        customerId: params.cardRole === 'SELL' ? params.customerId : undefined,
        type: 'SHIPPING',
        cardRole: params.cardRole,
        carrier: params.carrier,
        destination: params.destination.trim(),
        origin: params.origin?.trim() || undefined,
        tierBasis: 'WEIGHT_KG',
        value: params.weightKg,
        quantity: 1,
        at: (params.at ?? new Date()).toISOString(),
      } as any);
      if (q && !q.quoteOnRequest && q.amount !== null && q.amount !== undefined) {
        return round2(Number(q.amount));
      }
      return null;
    } catch {
      return null;
    }
  }

  // ─── Import & Auto-Reconcile CSV Bill ────────────────────────────────

  async importAndReconcile(dto: ImportCarrierBillDto, actor?: { sub?: string }) {
    const carrier = dto.carrier.trim().toUpperCase();
    const currency = (dto.currency || 'CAD').trim().toUpperCase();
    const surchargeMarkupPct = Number(dto.surchargeMarkupPct ?? 0);
    const dimToleranceKg = Number(dto.dimWeightToleranceKg ?? 0.05);
    const costOverbillTolerance = Number(dto.costOverbillTolerance ?? 0.5);

    const uniqueTrackings = Array.from(
      new Set(dto.lines.map((l) => this.normalizeTracking(l.trackingNo)).filter(Boolean)),
    );
    const rawTrackings = Array.from(
      new Set([...uniqueTrackings, ...dto.lines.map((l) => l.trackingNo.trim()).filter(Boolean)]),
    );

    // 1. Batch match OutboundOrders via trackingNo / trackingNo1 / OrderLabel.trackingNo
    const [directOrders, matchedLabels] = await Promise.all([
      this.prisma.outboundOrder.findMany({
        where: {
          OR: [
            { trackingNo: { in: rawTrackings } },
            { trackingNo1: { in: rawTrackings } },
          ],
        },
        include: {
          customer: { select: { id: true, code: true, name: true, billingCurrency: true } },
          warehouse: { select: { id: true, code: true, name: true } },
          labels: {
            select: {
              id: true,
              trackingNo: true,
              carrierAccountId: true,
              carrierQuotedCost: true,
              costCurrency: true,
              status: true,
            },
          },
        },
      }),
      (this.prisma as any).orderLabel?.findMany
        ? (this.prisma as any).orderLabel.findMany({
            where: { trackingNo: { in: rawTrackings } },
            include: {
              outboundOrder: {
                include: {
                  customer: { select: { id: true, code: true, name: true, billingCurrency: true } },
                  warehouse: { select: { id: true, code: true, name: true } },
                  labels: {
                    select: {
                      id: true,
                      trackingNo: true,
                      carrierAccountId: true,
                      carrierQuotedCost: true,
                      costCurrency: true,
                      status: true,
                    },
                  },
                },
              },
            },
          })
        : Promise.resolve([]),
    ]);

    const orderByTracking = new Map<string, any>();
    const labelByTracking = new Map<string, any>();

    for (const ord of directOrders) {
      if (ord.trackingNo) orderByTracking.set(this.normalizeTracking(ord.trackingNo), ord);
      if (ord.trackingNo1) orderByTracking.set(this.normalizeTracking(ord.trackingNo1), ord);
      for (const lbl of ord.labels ?? []) {
        if (lbl.trackingNo) labelByTracking.set(this.normalizeTracking(lbl.trackingNo), lbl);
      }
    }
    for (const lbl of matchedLabels as any[]) {
      const key = lbl.trackingNo ? this.normalizeTracking(lbl.trackingNo) : '';
      if (!key) continue;
      labelByTracking.set(key, lbl);
      if (lbl.outboundOrder && !orderByTracking.has(key)) {
        orderByTracking.set(key, lbl.outboundOrder);
      }
    }

    // 2. Load CarrierAccounts to detect BYOA (ownerType === 'CUSTOMER')
    const accountIds = Array.from(
      new Set(
        [...labelByTracking.values()]
          .map((l) => l.carrierAccountId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    );
    const carrierAccounts =
      accountIds.length > 0 && (this.prisma as any).carrierAccount?.findMany
        ? await (this.prisma as any).carrierAccount.findMany({
            where: { id: { in: accountIds } },
            select: { id: true, ownerType: true, name: true },
          })
        : [];
    const accountMap = new Map<string, { id: string; ownerType: string; name: string }>(
      (carrierAccounts as any[]).map((a) => [a.id, a]),
    );

    // 3. Batch load actual billed freight revenue from BillChargeDetail (Tier 1 AR)
    const matchedOrderIds = Array.from(new Set([...orderByTracking.values()].map((o) => o.id)));
    const billDetails =
      matchedOrderIds.length > 0 && (this.prisma as any).billChargeDetail?.findMany
        ? await (this.prisma as any).billChargeDetail.findMany({
            where: {
              sourceType: 'OUTBOUND_ORDER',
              sourceId: { in: matchedOrderIds },
            },
            select: { sourceId: true, feeType: true, kind: true, amount: true },
          })
        : [];

    const arByOrderId = new Map<string, number>();
    for (const bd of billDetails as any[]) {
      const isShippingCharge =
        SHIPPING_FEE_TYPES.has(String(bd.feeType)) ||
        String(bd.feeType).startsWith('SHIPPING') ||
        (bd.kind === 'SURCHARGE' && String(bd.feeType) !== 'HANDLING');
      if (!isShippingCharge) continue;
      arByOrderId.set(bd.sourceId, round2((arByOrderId.get(bd.sourceId) ?? 0) + Number(bd.amount ?? 0)));
    }

    // 4. Evaluate each line across Four-Quadrant + Cost Overbill Audit
    const preparedLines: any[] = [];
    let totalCarrierCost = 0;
    let totalCustomerRevenue = 0;
    let totalGrossMargin = 0;
    let matchedCount = 0;
    let discrepancyCount = 0;
    let ghostLabelCount = 0;
    let byoaSkipCount = 0;

    for (let idx = 0; idx < dto.lines.length; idx++) {
      const src = dto.lines[idx];
      const trackingNorm = this.normalizeTracking(src.trackingNo);
      const carrierBaseCost = round2(Number(src.carrierBaseCost ?? 0));
      const carrierFuelCost = round2(Number(src.carrierFuelCost ?? 0));
      const carrierSurchargesCost = round2(Number(src.carrierSurchargesCost ?? 0));
      const carrierTotalCost = round2(Number(src.carrierTotalCost));
      const carrierBilledWtKg =
        src.carrierBilledWtKg !== undefined && src.carrierBilledWtKg !== null
          ? round3(Number(src.carrierBilledWtKg))
          : null;

      totalCarrierCost = round2(totalCarrierCost + carrierTotalCost);

      const ord = orderByTracking.get(trackingNorm);
      const lbl = labelByTracking.get(trackingNorm);

      // Quadrant 4: Ghost Tracking (no matching system order)
      if (!ord) {
        ghostLabelCount += 1;
        preparedLines.push({
          rowNo: src.rowNo ?? idx + 1,
          trackingNo: src.trackingNo.trim(),
          outboundOrderId: null,
          outboundOrderNo: null,
          warehouseId: null,
          customerId: null,
          customerName: null,
          isByoa: false,
          warehouseBilledWtKg: null,
          carrierBilledWtKg,
          carrierDimensionsRaw: src.carrierDimensionsRaw?.trim() || null,
          carrierBaseCost,
          carrierFuelCost,
          carrierSurchargesCost,
          carrierSurchargeCodes: src.carrierSurchargeCodes?.trim() || null,
          carrierTotalCost,
          expectedCarrierCost: null,
          costVariance: null,
          customerBilledRevenue: null,
          revenueSource: 'NONE',
          grossMargin: null,
          suggestedClawback: 0,
          clawbackBasis: 'NONE',
          auditFlag: 'GHOST_TRACKING',
          auditReasonsJson: JSON.stringify(['系统查无此运单号（幽灵面单警报：请核查是否存在内部飞单或账号盗用）']),
          rawRowJson: src.rawRow ? JSON.stringify(src.rawRow) : null,
        });
        continue;
      }

      matchedCount += 1;
      const acct = lbl?.carrierAccountId ? accountMap.get(lbl.carrierAccountId) : null;
      const isByoa = acct?.ownerType === 'CUSTOMER';

      const whWtRaw = Number(
        ord.packageBillingWeight ?? ord.packageActualWeight ?? ord.totalWeightKg ?? 0,
      );
      const warehouseBilledWtKg = whWtRaw > 0 ? round3(whWtRaw) : null;

      if (isByoa) {
        byoaSkipCount += 1;
        preparedLines.push({
          rowNo: src.rowNo ?? idx + 1,
          trackingNo: src.trackingNo.trim(),
          outboundOrderId: ord.id,
          outboundOrderNo: ord.orderNo,
          warehouseId: ord.warehouseId,
          customerId: ord.customerId,
          customerName: ord.customer?.name ?? null,
          isByoa: true,
          warehouseBilledWtKg,
          carrierBilledWtKg,
          carrierDimensionsRaw: src.carrierDimensionsRaw?.trim() || null,
          carrierBaseCost,
          carrierFuelCost,
          carrierSurchargesCost,
          carrierSurchargeCodes: src.carrierSurchargeCodes?.trim() || null,
          carrierTotalCost,
          expectedCarrierCost: lbl?.carrierQuotedCost != null ? round2(Number(lbl.carrierQuotedCost)) : null,
          costVariance: null,
          customerBilledRevenue: null,
          revenueSource: 'BYOA_EXEMPT',
          grossMargin: null,
          suggestedClawback: 0,
          clawbackBasis: 'NONE',
          auditFlag: 'BYOA_SKIP',
          auditReasonsJson: JSON.stringify(['货主自有账号（BYOA）打单，运费由承运商直结货主，自动豁免负毛利告警']),
          rawRowJson: src.rawRow ? JSON.stringify(src.rawRow) : null,
        });
        continue;
      }

      // 3-Tier AR Resolution (Warehouse Account)
      let customerBilledRevenue: number | null = null;
      let revenueSource: 'BILL_DETAIL' | 'SELL_ESTIMATE' | 'NONE' = 'NONE';
      if (arByOrderId.has(ord.id)) {
        customerBilledRevenue = arByOrderId.get(ord.id)!;
        revenueSource = 'BILL_DETAIL';
      } else {
        const estSell = await this.tryQuoteShipping({
          customerId: ord.customerId,
          cardRole: 'SELL',
          carrier: ord.carrier || carrier,
          destination: ord.recipientZip,
          origin: ord.warehouse?.code,
          weightKg: warehouseBilledWtKg ?? carrierBilledWtKg ?? 0,
          at: ord.shippedAt ?? ord.createdAt,
        });
        if (estSell !== null) {
          customerBilledRevenue = estSell;
          revenueSource = 'SELL_ESTIMATE';
        } else if (ord.fee !== null && ord.fee !== undefined && Number(ord.fee) > 0) {
          customerBilledRevenue = round2(Number(ord.fee));
          revenueSource = 'SELL_ESTIMATE';
        }
      }

      // Expected Carrier Cost (COST RateCard -> OrderLabel.carrierQuotedCost)
      const costCardQuote = await this.tryQuoteShipping({
        cardRole: 'COST',
        carrier: ord.carrier || carrier,
        destination: ord.recipientZip,
        origin: ord.warehouse?.code,
        weightKg: carrierBilledWtKg ?? warehouseBilledWtKg ?? 0,
        at: ord.shippedAt ?? ord.createdAt,
      });
      const expectedCarrierCost =
        costCardQuote !== null
          ? costCardQuote
          : lbl?.carrierQuotedCost != null
            ? round2(Number(lbl.carrierQuotedCost))
            : null;
      const costVariance =
        expectedCarrierCost !== null ? round2(carrierTotalCost - expectedCarrierCost) : null;

      const grossMargin =
        customerBilledRevenue !== null ? round2(customerBilledRevenue - carrierTotalCost) : null;

      if (customerBilledRevenue !== null) {
        totalCustomerRevenue = round2(totalCustomerRevenue + customerBilledRevenue);
      }
      if (grossMargin !== null) {
        totalGrossMargin = round2(totalGrossMargin + grossMargin);
      }

      const isDimJump =
        carrierBilledWtKg !== null &&
        warehouseBilledWtKg !== null &&
        carrierBilledWtKg > warehouseBilledWtKg + dimToleranceKg;
      const hasExtraSurcharge = carrierSurchargesCost > 0;
      const isNegativeMargin = grossMargin !== null && grossMargin < 0;
      const isCarrierOverbill = costVariance !== null && costVariance > costOverbillTolerance;

      const reasons: string[] = [];
      if (isDimJump) {
        reasons.push(
          `承运商复测重跳档：仓库原计费重 ${warehouseBilledWtKg}kg -> 承运商复测 ${carrierBilledWtKg}kg` +
            (src.carrierDimensionsRaw ? `（实测尺寸 ${src.carrierDimensionsRaw.trim()}）` : ''),
        );
      }
      if (hasExtraSurcharge) {
        reasons.push(
          `产生额外附加费 ${carrierSurchargesCost} ${currency}` +
            (src.carrierSurchargeCodes ? `（${src.carrierSurchargeCodes.trim()}）` : ''),
        );
      }
      if (isNegativeMargin && grossMargin !== null) {
        reasons.push(
          `单票运费倒挂亏本：货主应收 ${customerBilledRevenue} < 承运商实扣 ${carrierTotalCost}（亏损 ${Math.abs(grossMargin)} ${currency}）`,
        );
      }
      if (isCarrierOverbill) {
        reasons.push(
          `承运商实扣超出底价卡/预估成本：预期 ${expectedCarrierCost}，实扣 ${carrierTotalCost}（多扣 +${costVariance} ${currency}，建议向承运商申诉）`,
        );
      }

      // Dual-strategy Suggested Clawback calculation
      let dimClawback = 0;
      let clawbackBasis = 'NONE';
      if (isDimJump && carrierBilledWtKg) {
        const requotedSell = await this.tryQuoteShipping({
          customerId: ord.customerId,
          cardRole: 'SELL',
          carrier: ord.carrier || carrier,
          destination: ord.recipientZip,
          origin: ord.warehouse?.code,
          weightKg: carrierBilledWtKg,
          at: ord.shippedAt ?? ord.createdAt,
        });
        if (requotedSell !== null && customerBilledRevenue !== null && requotedSell > customerBilledRevenue) {
          dimClawback = round2(requotedSell - customerBilledRevenue);
          clawbackBasis = 'SELL_REQUOTE';
        } else if (grossMargin !== null && grossMargin < 0) {
          dimClawback = round2(Math.abs(grossMargin));
          clawbackBasis = 'COST_DIFF';
        }
      }

      let surchargeClawback = 0;
      if (hasExtraSurcharge) {
        surchargeClawback = round2(carrierSurchargesCost * (1 + surchargeMarkupPct / 100));
        if (clawbackBasis === 'NONE') clawbackBasis = 'SURCHARGE_PASSTHROUGH';
      }

      let suggestedClawback = round2(dimClawback + surchargeClawback);
      if (suggestedClawback === 0 && isNegativeMargin && grossMargin !== null) {
        suggestedClawback = round2(Math.abs(grossMargin));
        clawbackBasis = 'COST_DIFF';
      }

      let auditFlag = 'OK';
      if (isDimJump) auditFlag = 'DIM_JUMP';
      else if (hasExtraSurcharge) auditFlag = 'EXTRA_SURCHARGE';
      else if (isNegativeMargin) auditFlag = 'NEGATIVE_MARGIN';
      else if (isCarrierOverbill) auditFlag = 'CARRIER_OVERBILL';

      if (auditFlag !== 'OK') {
        discrepancyCount += 1;
      }

      preparedLines.push({
        rowNo: src.rowNo ?? idx + 1,
        trackingNo: src.trackingNo.trim(),
        outboundOrderId: ord.id,
        outboundOrderNo: ord.orderNo,
        warehouseId: ord.warehouseId,
        customerId: ord.customerId,
        customerName: ord.customer?.name ?? null,
        isByoa: false,
        warehouseBilledWtKg,
        carrierBilledWtKg,
        carrierDimensionsRaw: src.carrierDimensionsRaw?.trim() || null,
        carrierBaseCost,
        carrierFuelCost,
        carrierSurchargesCost,
        carrierSurchargeCodes: src.carrierSurchargeCodes?.trim() || null,
        carrierTotalCost,
        expectedCarrierCost,
        costVariance,
        customerBilledRevenue,
        revenueSource,
        grossMargin,
        suggestedClawback,
        clawbackBasis,
        auditFlag,
        auditReasonsJson: reasons.length > 0 ? JSON.stringify(reasons) : null,
        rawRowJson: src.rawRow ? JSON.stringify(src.rawRow) : null,
      });
    }

    // 5. Persist batch + lines atomically with retry on importNo collision
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          if (typeof (tx as any).$executeRaw === 'function') {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('carrier_bill_import_no'))`;
          }
          const prefix = dailyPrefix('CBI');
          const last = await tx.carrierBillImport.findFirst({
            where: { importNo: { startsWith: prefix } },
            orderBy: { importNo: 'desc' },
            select: { importNo: true },
          });
          const importNo = nextDocNo(prefix, last?.importNo ?? null);

          const batch = await tx.carrierBillImport.create({
            data: {
              importNo,
              carrier,
              billingPeriod: dto.billingPeriod,
              fileName: dto.fileName.trim(),
              currency,
              columnMappingJson: dto.columnMapping ? JSON.stringify(dto.columnMapping) : null,
              totalRows: preparedLines.length,
              totalCarrierCost,
              totalCustomerRevenue,
              totalGrossMargin,
              matchedCount,
              discrepancyCount,
              ghostLabelCount,
              byoaSkipCount,
              clawbackGenerated: 0,
              status: 'RECONCILED',
              importedBy: actor?.sub ?? null,
              remark: dto.remark?.trim() || null,
              lines: { create: preparedLines },
            },
            include: { lines: { orderBy: { rowNo: 'asc' } } },
          });

          await this.opLog.log(
            {
              entityType: 'CARRIER_BILL_IMPORT',
              entityId: batch.id,
              action: 'IMPORT_RECONCILE',
              afterData: {
                importNo: batch.importNo,
                carrier,
                billingPeriod: dto.billingPeriod,
                totalRows: preparedLines.length,
                matchedCount,
                discrepancyCount,
                ghostLabelCount,
                totalCarrierCost,
                totalGrossMargin,
              },
              description: `导入核销 ${carrier} ${dto.billingPeriod} 账单 ${batch.importNo}：共 ${preparedLines.length} 票，命中差异 ${discrepancyCount} 票，幽灵面单 ${ghostLabelCount} 票`,
              operatorId: actor?.sub,
            },
            tx,
          );

          return this.formatBatch(batch);
        });
      } catch (e) {
        if (isUniqueViolation(e) && attempt < 4) continue;
        throw e;
      }
    }

    throw new ConflictException('生成承运商账单核销批次号冲突，请重试');
  }

  // ─── List & Detail ───────────────────────────────────────────────────

  async listImports(query: {
    carrier?: string;
    billingPeriod?: string;
    status?: string;
    page?: number;
    pageSize?: number;
  }) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const where: Record<string, unknown> = {};
    if (query.carrier?.trim()) where.carrier = query.carrier.trim().toUpperCase();
    if (query.billingPeriod?.trim()) where.billingPeriod = query.billingPeriod.trim();
    if (query.status?.trim()) where.status = query.status.trim();

    const [rows, total] = await Promise.all([
      this.prisma.carrierBillImport.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.carrierBillImport.count({ where }),
    ]);

    return {
      data: rows.map((r) => this.formatBatchSummary(r)),
      pagination: { page, pageSize, total },
    };
  }

  async getImportDetail(
    id: string,
    query: { auditFlag?: string; customerId?: string; q?: string; unclawedOnly?: boolean },
  ) {
    const batch = await this.prisma.carrierBillImport.findUnique({
      where: { id },
    });
    if (!batch) throw new NotFoundException('承运商核销批次不存在');

    const lineWhere: Record<string, unknown> = { importId: id };
    if (query.auditFlag && query.auditFlag !== 'ALL') {
      if (query.auditFlag === 'DISCREPANCIES') {
        lineWhere.auditFlag = { in: ['DIM_JUMP', 'EXTRA_SURCHARGE', 'NEGATIVE_MARGIN', 'CARRIER_OVERBILL'] };
      } else {
        lineWhere.auditFlag = query.auditFlag;
      }
    }
    if (query.customerId?.trim()) lineWhere.customerId = query.customerId.trim();
    if (query.unclawedOnly) lineWhere.clawbackManualChargeId = null;
    if (query.q?.trim()) {
      const q = query.q.trim();
      lineWhere.OR = [
        { trackingNo: { contains: q, mode: 'insensitive' } },
        { outboundOrderNo: { contains: q, mode: 'insensitive' } },
        { customerName: { contains: q, mode: 'insensitive' } },
        { carrierSurchargeCodes: { contains: q, mode: 'insensitive' } },
      ];
    }

    const lines = await this.prisma.carrierBillLine.findMany({
      where: lineWhere,
      orderBy: { rowNo: 'asc' },
      take: 2000,
    });

    return {
      ...this.formatBatchSummary(batch),
      columnMapping: batch.columnMappingJson ? JSON.parse(batch.columnMappingJson) : null,
      lines: lines.map((l) => this.formatLine(l)),
    };
  }

  // ─── One-Click Batch Clawback -> ManualCharge ────────────────────────

  async generateClawbacks(importId: string, dto: GenerateClawbacksDto, actor?: { sub?: string }) {
    const batch = await this.prisma.carrierBillImport.findUnique({ where: { id: importId } });
    if (!batch) throw new NotFoundException('承运商核销批次不存在');
    if (batch.status === 'CLOSED') {
      throw new BadRequestException('该核销批次已关账，禁止继续生成追补单');
    }

    const chargeDate = dto.chargeDate ? new Date(dto.chargeDate) : new Date();
    const lineIds = dto.items.map((i) => i.lineId);

    return this.prisma.$transaction(async (tx) => {
      const lines = await tx.carrierBillLine.findMany({
        where: { importId, id: { in: lineIds } },
      });
      const lineMap = new Map(lines.map((l) => [l.id, l]));

      if (typeof (tx as any).$executeRaw === 'function') {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('manual_charge_no'))`;
      }
      const mcPrefix = dailyPrefix('MC');
      const lastMc = await tx.manualCharge.findFirst({
        where: { chargeNo: { startsWith: mcPrefix } },
        orderBy: { chargeNo: 'desc' },
        select: { chargeNo: true },
      });
      let lastNo = lastMc?.chargeNo ?? null;

      const createdCharges: Array<{
        lineId: string;
        trackingNo: string;
        manualChargeId: string;
        chargeNo: string;
        amount: number;
      }> = [];
      let totalAdded = 0;

      for (const req of dto.items) {
        const line = lineMap.get(req.lineId);
        if (!line) throw new NotFoundException(`未找到核销明细行：${req.lineId}`);
        if (line.clawbackManualChargeId) {
          throw new ConflictException(`运单 ${line.trackingNo} 已生成过追补单（${line.clawbackManualChargeNo ?? line.clawbackManualChargeId}），禁止重复追收`);
        }
        if (!line.customerId) {
          throw new BadRequestException(`运单 ${line.trackingNo} 未匹配到货主（幽灵面单），无法生成货主追补单`);
        }
        const amount = round2(
          req.amount !== undefined && req.amount !== null
            ? Number(req.amount)
            : Number(line.suggestedClawback ?? 0),
        );
        if (!(amount > 0)) {
          throw new BadRequestException(`运单 ${line.trackingNo} 的追补金额必须大于 0`);
        }

        const chargeNo = nextDocNo(mcPrefix, lastNo);
        lastNo = chargeNo;

        const evidenceParts: string[] = [
          `${batch.carrier} ${batch.billingPeriod} 尾程差价追补`,
          `运单 ${line.trackingNo}`,
        ];
        if (line.outboundOrderNo) evidenceParts.push(`出库单 ${line.outboundOrderNo}`);
        if (line.carrierBilledWtKg && line.warehouseBilledWtKg) {
          evidenceParts.push(
            `重量 ${Number(line.warehouseBilledWtKg)}kg->${Number(line.carrierBilledWtKg)}kg`,
          );
        }
        if (line.carrierDimensionsRaw) evidenceParts.push(`实测尺寸 ${line.carrierDimensionsRaw}`);
        if (line.carrierSurchargeCodes) evidenceParts.push(`附加费 ${line.carrierSurchargeCodes}`);

        const description = req.description?.trim() || evidenceParts.join(' · ');

        const mc = await tx.manualCharge.create({
          data: {
            chargeNo,
            customerId: line.customerId,
            warehouseId: line.warehouseId || null,
            chargeType: 'CARRIER_CLAWBACK',
            description,
            amount,
            currency: batch.currency,
            taxable: req.taxable ?? true,
            chargeDate,
            status: 'PENDING',
            remark: `来源核销批次 ${batch.importNo}（审计类型 ${line.auditFlag}，承运商实扣 ${Number(line.carrierTotalCost)} ${batch.currency}）`,
            createdBy: actor?.sub ?? null,
          },
        });

        // Atomic guard prevents concurrent double-clawback on the same line
        const claimed = await tx.carrierBillLine.updateMany({
          where: { id: line.id, clawbackManualChargeId: null },
          data: {
            clawbackManualChargeId: mc.id,
            clawbackManualChargeNo: mc.chargeNo,
            clawbackAmount: amount,
          },
        });
        if (claimed.count === 0) {
          throw new ConflictException(`运单 ${line.trackingNo} 正在被并发追补，请刷新后重试`);
        }

        totalAdded = round2(totalAdded + amount);
        createdCharges.push({
          lineId: line.id,
          trackingNo: line.trackingNo,
          manualChargeId: mc.id,
          chargeNo: mc.chargeNo,
          amount,
        });
      }

      await tx.carrierBillImport.update({
        where: { id: importId },
        data: { clawbackGenerated: { increment: totalAdded } },
      });

      await this.opLog.log(
        {
          entityType: 'CARRIER_BILL_IMPORT',
          entityId: importId,
          action: 'GENERATE_CLAWBACK',
          afterData: {
            count: createdCharges.length,
            totalAdded,
            chargeNos: createdCharges.map((c) => c.chargeNo),
          },
          description: `核销批次 ${batch.importNo} 批量生成 ${createdCharges.length} 条货主差价追补单，合计 ${totalAdded} ${batch.currency}`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return {
        importId,
        importNo: batch.importNo,
        createdCount: createdCharges.length,
        totalClawbackAmount: totalAdded,
        currency: batch.currency,
        charges: createdCharges,
      };
    });
  }

  // ─── Close Import Batch ──────────────────────────────────────────────

  async closeImport(importId: string, actor?: { sub?: string }) {
    const batch = await this.prisma.carrierBillImport.findUnique({ where: { id: importId } });
    if (!batch) throw new NotFoundException('承运商核销批次不存在');
    assertTransition(batch.status, 'CLOSED', CARRIER_BILL_IMPORT_TRANSITIONS, '承运商核销批次');

    const updated = await this.prisma.carrierBillImport.update({
      where: { id: importId },
      data: {
        status: 'CLOSED',
        closedBy: actor?.sub ?? null,
        closedAt: new Date(),
      },
    });

    await this.opLog.log({
      entityType: 'CARRIER_BILL_IMPORT',
      entityId: importId,
      action: 'CLOSE',
      beforeData: { status: batch.status },
      afterData: { status: 'CLOSED' },
      description: `承运商核销批次 ${batch.importNo} 已关账归档`,
      operatorId: actor?.sub,
    });

    return this.formatBatchSummary(updated);
  }

  // ─── Real Freight Margin Analytics Dashboard ─────────────────────────

  async getMarginSummary(query: { billingPeriod?: string; carrier?: string; importId?: string }) {
    const batchWhere: Record<string, unknown> = {};
    if (query.importId?.trim()) batchWhere.id = query.importId.trim();
    if (query.billingPeriod?.trim()) batchWhere.billingPeriod = query.billingPeriod.trim();
    if (query.carrier?.trim()) batchWhere.carrier = query.carrier.trim().toUpperCase();

    const batches = await this.prisma.carrierBillImport.findMany({
      where: batchWhere,
      select: { id: true, carrier: true, billingPeriod: true, currency: true },
    });
    if (batches.length === 0) {
      return {
        overview: {
          batchCount: 0,
          totalShipments: 0,
          matchedWarehouseShipments: 0,
          byoaShipments: 0,
          ghostLabels: 0,
          discrepancyCount: 0,
          totalRevenue: 0,
          totalCarrierCost: 0,
          totalGrossMargin: 0,
          marginPct: 0,
          totalClawbackRecovered: 0,
          adjustedGrossMargin: 0,
          adjustedMarginPct: 0,
        },
        byCustomer: [],
        byCarrier: [],
      };
    }

    const batchMeta = new Map(batches.map((b) => [b.id, b]));
    const lines = await this.prisma.carrierBillLine.findMany({
      where: { importId: { in: batches.map((b) => b.id) } },
    });

    let totalShipments = 0;
    let matchedWarehouseShipments = 0;
    let byoaShipments = 0;
    let ghostLabels = 0;
    let discrepancyCount = 0;
    let totalRevenue = 0;
    let totalCarrierCost = 0;
    let totalGrossMargin = 0;
    let totalClawbackRecovered = 0;

    const custAgg = new Map<
      string,
      {
        customerId: string;
        customerName: string;
        shipments: number;
        revenue: number;
        carrierCost: number;
        grossMargin: number;
        clawbackRecovered: number;
        discrepancyCount: number;
      }
    >();
    const carrierAgg = new Map<
      string,
      {
        carrier: string;
        shipments: number;
        revenue: number;
        carrierCost: number;
        grossMargin: number;
        clawbackRecovered: number;
        dimJumpCount: number;
        surchargeCount: number;
        overbillCount: number;
        ghostCount: number;
      }
    >();

    for (const l of lines) {
      totalShipments += 1;
      const carrier = batchMeta.get(l.importId)?.carrier ?? 'OTHER';
      const ca = carrierAgg.get(carrier) ?? {
        carrier,
        shipments: 0,
        revenue: 0,
        carrierCost: 0,
        grossMargin: 0,
        clawbackRecovered: 0,
        dimJumpCount: 0,
        surchargeCount: 0,
        overbillCount: 0,
        ghostCount: 0,
      };
      ca.shipments += 1;

      if (l.auditFlag === 'GHOST_TRACKING') {
        ghostLabels += 1;
        ca.ghostCount += 1;
        carrierAgg.set(carrier, ca);
        continue;
      }
      if (l.isByoa || l.auditFlag === 'BYOA_SKIP') {
        byoaShipments += 1;
        carrierAgg.set(carrier, ca);
        continue;
      }

      matchedWarehouseShipments += 1;
      const rev = Number(l.customerBilledRevenue ?? 0);
      const cost = Number(l.carrierTotalCost ?? 0);
      const margin = l.grossMargin !== null && l.grossMargin !== undefined ? Number(l.grossMargin) : round2(rev - cost);
      const claw = Number(l.clawbackAmount ?? 0);
      const isDisc = l.auditFlag !== 'OK';

      if (isDisc) discrepancyCount += 1;
      if (l.auditFlag === 'DIM_JUMP') ca.dimJumpCount += 1;
      if (l.auditFlag === 'EXTRA_SURCHARGE') ca.surchargeCount += 1;
      if (l.auditFlag === 'CARRIER_OVERBILL') ca.overbillCount += 1;

      totalRevenue = round2(totalRevenue + rev);
      totalCarrierCost = round2(totalCarrierCost + cost);
      totalGrossMargin = round2(totalGrossMargin + margin);
      totalClawbackRecovered = round2(totalClawbackRecovered + claw);

      ca.revenue = round2(ca.revenue + rev);
      ca.carrierCost = round2(ca.carrierCost + cost);
      ca.grossMargin = round2(ca.grossMargin + margin);
      ca.clawbackRecovered = round2(ca.clawbackRecovered + claw);
      carrierAgg.set(carrier, ca);

      if (l.customerId) {
        const cu = custAgg.get(l.customerId) ?? {
          customerId: l.customerId,
          customerName: l.customerName ?? l.customerId,
          shipments: 0,
          revenue: 0,
          carrierCost: 0,
          grossMargin: 0,
          clawbackRecovered: 0,
          discrepancyCount: 0,
        };
        cu.shipments += 1;
        cu.revenue = round2(cu.revenue + rev);
        cu.carrierCost = round2(cu.carrierCost + cost);
        cu.grossMargin = round2(cu.grossMargin + margin);
        cu.clawbackRecovered = round2(cu.clawbackRecovered + claw);
        if (isDisc) cu.discrepancyCount += 1;
        custAgg.set(l.customerId, cu);
      }
    }

    const adjustedGrossMargin = round2(totalGrossMargin + totalClawbackRecovered);
    const pct = (m: number, r: number) => (r > 0 ? round2((m / r) * 100) : 0);

    return {
      overview: {
        batchCount: batches.length,
        totalShipments,
        matchedWarehouseShipments,
        byoaShipments,
        ghostLabels,
        discrepancyCount,
        totalRevenue,
        totalCarrierCost,
        totalGrossMargin,
        marginPct: pct(totalGrossMargin, totalRevenue),
        totalClawbackRecovered,
        adjustedGrossMargin,
        adjustedMarginPct: pct(adjustedGrossMargin, round2(totalRevenue + totalClawbackRecovered)),
      },
      byCustomer: [...custAgg.values()]
        .map((c) => ({
          ...c,
          adjustedMargin: round2(c.grossMargin + c.clawbackRecovered),
          marginPct: pct(c.grossMargin, c.revenue),
        }))
        .sort((a, b) => a.grossMargin - b.grossMargin), // worst margin first for fast action
      byCarrier: [...carrierAgg.values()]
        .map((c) => ({
          ...c,
          adjustedMargin: round2(c.grossMargin + c.clawbackRecovered),
          marginPct: pct(c.grossMargin, c.revenue),
        }))
        .sort((a, b) => b.carrierCost - a.carrierCost),
    };
  }

  // ─── Formatters ──────────────────────────────────────────────────────

  private formatBatchSummary(row: any) {
    return {
      ...row,
      totalCarrierCost: Number(row.totalCarrierCost ?? 0),
      totalCustomerRevenue: Number(row.totalCustomerRevenue ?? 0),
      totalGrossMargin: Number(row.totalGrossMargin ?? 0),
      clawbackGenerated: Number(row.clawbackGenerated ?? 0),
    };
  }

  private formatBatch(row: any) {
    return {
      ...this.formatBatchSummary(row),
      lines: (row.lines ?? []).map((l: any) => this.formatLine(l)),
    };
  }

  private formatLine(l: any) {
    let auditReasons: string[] = [];
    if (typeof l.auditReasonsJson === 'string' && l.auditReasonsJson.trim()) {
      try {
        const parsed = JSON.parse(l.auditReasonsJson);
        if (Array.isArray(parsed)) auditReasons = parsed.map(String);
      } catch {
        auditReasons = [];
      }
    }
    return {
      ...l,
      warehouseBilledWtKg: l.warehouseBilledWtKg != null ? Number(l.warehouseBilledWtKg) : null,
      carrierBilledWtKg: l.carrierBilledWtKg != null ? Number(l.carrierBilledWtKg) : null,
      carrierBaseCost: Number(l.carrierBaseCost ?? 0),
      carrierFuelCost: Number(l.carrierFuelCost ?? 0),
      carrierSurchargesCost: Number(l.carrierSurchargesCost ?? 0),
      carrierTotalCost: Number(l.carrierTotalCost ?? 0),
      expectedCarrierCost: l.expectedCarrierCost != null ? Number(l.expectedCarrierCost) : null,
      costVariance: l.costVariance != null ? Number(l.costVariance) : null,
      customerBilledRevenue: l.customerBilledRevenue != null ? Number(l.customerBilledRevenue) : null,
      grossMargin: l.grossMargin != null ? Number(l.grossMargin) : null,
      suggestedClawback: Number(l.suggestedClawback ?? 0),
      clawbackAmount: l.clawbackAmount != null ? Number(l.clawbackAmount) : null,
      auditReasons,
    };
  }
}
