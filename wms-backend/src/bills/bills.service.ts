import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RateCardsService } from '../rate-cards/rate-cards.service';
import { OperationLogService } from '../common/operation-log.service';
import { isUniqueViolation, nextDocNo } from '../common/doc-no';
import { assertTransition, BILL_TRANSITIONS } from '../common/state-machine';
import { normalizeDestination, parseWarehouseAddress } from '../common/destination';
import {
  assembleCharges, SurchargeDef, TaxRateDef, ActualCost, SurchargeCalcType,
} from '../billing-charges/charge-calculator';
import {
  cbmToCuft,
  computeChargeableWeight,
  DEFAULT_VOLUMETRIC_DIVISOR,
  kgToLb,
  kgToOz,
} from '../billing-charges/dim-weight';
import { ActualDto, ConfirmationCode, ListBillsQueryDto } from './dto/bill.dto';
import {
  addDays,
  isoDay,
  localDayUtc,
  resolveSnapshotTimezone,
  STORAGE_ITEM_CODE,
  StorageType,
} from '../storage/storage-types';
import {
  evaluateSurchargeRule,
  extractOrderDimensionsCm,
  hasAnyConditions,
  parseSurchargeConditions,
  resolveEffectiveSurcharges,
  scaleSurchargeValue,
  type SurchargeOrderContext,
} from '../surcharges/surcharge-rules';

/**
 * Monthly customer billing.
 *
 * Every figure here comes from a rate card applied to a real recorded event. The
 * previous implementation invented them — a `Math.random()` bill number and three
 * hardcoded amounts (500 / 150.5 / 850.75) presented as a finished invoice.
 *
 * ── What is billed ───────────────────────────────────────────────────
 *
 *   出库操作费  OUTBOUND_HANDLING  per order shipped in the period, by weight
 *   基础运费    SHIPPING           per order, by (postcode → zone, weight)
 *   入库操作费  INBOUND_HANDLING   per receipt completed in the period, by weight
 *   附加费      SURCHARGE          per active Surcharge row (FLAT / % / 实报实销)
 *   销售税      TAX                GST/HST/PST/QST by destination province (E4)
 *
 * ── Tax (E4, PRD §10) ────────────────────────────────────────────────
 *
 * Place of supply = the DESTINATION province for an outbound order, and the
 * WAREHOUSE's province for inbound handling. Rates come from `TaxRate` rows
 * resolved AS OF period end, same as rate cards. Handling follows the main
 * supply's rate (ancillary rule) — it rides in `additionalTaxableBase`.
 *
 * Non-CA destinations hit a 0 % EXPORT row and are FLAGGED for manual review;
 * an unresolvable province is untaxed and flagged. Both keep the bill
 * `isProvisional` until finalize() receives the matching confirmation code — a
 * bill never silently settles at 0 % because nobody looked.
 *
 * ── Provisional bills ────────────────────────────────────────────────
 *
 * `isProvisional` is true while any line is not final: a PASS_THROUGH surcharge
 * (fuel) with no carrier actual, or a review flag above. finalize() is the ONLY
 * path that clears it. mark-paid is allowed on a provisional bill (payment
 * against an escrow-style amount — decision 6); finalize then posts only the
 * delta, so the ledger always sums to the balance.
 *
 * ── Storage (M10) ────────────────────────────────────────────────────
 *
 * Priced per CBM·day by age band (STORAGE_DROPSHIP / STORAGE_FBA, tierBasis
 * STORAGE_DAYS) from the daily stock snapshots: each snapshot row is one lot on
 * one day, charged at the band its age falls in. Taxed at the warehouse's
 * province, like inbound handling.
 *
 * Only days that have a snapshot are charged. A month that ended before the
 * first snapshot ever taken is not billed for storage and says so. Inside the
 * covered range, a day without a snapshot keeps the bill provisional: a day that
 * has not come yet clears itself once its snapshot exists; a day that passed
 * without one needs the STORAGE_GAPS_ACCEPTED confirmation at finalize.
 *
 * ── Unpriceable events are surfaced, never dropped ───────────────────
 *
 * An order with no postcode, a 面议 band, or no applicable card becomes a zero-
 * amount line naming the reason, and is counted in `warnings`. Silently omitting
 * it would under-bill by exactly the amount nobody noticed was missing.
 */

const BILLABLE_OUTBOUND = ['SHIPPED', 'SIGNED'];
const BILLABLE_RECEIVING = [
  'COMPLETED', 'PUTAWAY_PENDING', 'PUTAWAY_PARTIAL', 'PUTAWAY_COMPLETED',
];

// cm³ → volumetric kg. Same divisor as BoxesService.measure and FeeService, so a
// parcel is never quoted on one and billed on another.
const VOLUMETRIC_DIVISOR = DEFAULT_VOLUMETRIC_DIVISOR;
const WEIGHT_SCALED_UNITS = new Set(['PER_KG', 'PER_LB', 'PER_OZ']);
const QTY_SCALED_UNITS = new Set(['PER_ITEM', 'PER_CARTON', 'PER_PALLET', 'PER_LABEL']);

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type LineKind = 'BASE' | 'SURCHARGE' | 'TAX' | 'UNPRICED';

type Line = {
  feeType: string;
  description: string;
  qty: number;
  unitPrice: number;
  totalAmount: number;
  kind: LineKind;
  isProvisional: boolean;
};

type ChargeDetailDraft = {
  sourceType:
    | 'OUTBOUND_ORDER'
    | 'RECEIVING_ORDER'
    | 'RETURN_ORDER'
    | 'TRANSIT_ORDER'
    | 'PICKUP_ORDER'
    | 'PACKAGING_CONSUMPTION'
    | 'FBA_CHARGE'
    | 'VAS_WORK_ORDER'
    | 'MANUAL_CHARGE'
    | 'STORAGE_SNAPSHOT'
    | 'CONTRACT_MINIMUM';
  sourceId: string;
  sourceNo: string | null;
  feeType: string;
  kind: LineKind;
  description: string | null;
  eventDate: Date | null;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  amount: number;
  currency: string;
  meta?: Prisma.InputJsonValue;
};

export type UnpricedEventDetail = {
  sourceType: string;
  sourceId: string | null;
  sourceNo: string | null;
  reason: string;
  eventDate: Date | null;
};

type Computed = {
  lines: Line[];
  chargeDetails: ChargeDetailDraft[];
  unpricedDetails: UnpricedEventDetail[];
  total: number;
  warnings: string[];
  isProvisional: boolean;
  /** Codes still awaiting a carrier actual (PASS_THROUGH). */
  pendingCodes: string[];
  /** Confirmation codes still required to clear review flags. */
  pendingConfirmations: ConfirmationCode[];
  /** Reasons nothing supplied at finalize can clear yet (the month is not over). */
  blockers: string[];
  sourceEvents: {
    outboundOrders: number;
    receivingOrders: number;
    returnOrders: number;
    transitOrders?: number;
    pickupOrders?: number;
    packagingConsumptions?: number;
  };
  includedManualChargeIds: string[];
  billedFreezeOrderIds: string[];
};

const LABEL: Record<string, string> = {
  OUTBOUND_HANDLING: '出库操作费',
  OUTBOUND_EXTRA_PICK: '出库续件操作费',
  PLATFORM_LABEL_PRINT_FEE: '半托管平台面单打印/贴标费',
  SHIPPING: '基础运费',
  FUEL_SURCHARGE: '燃油附加费',
  ODA_REMOTE: '偏远地区附加费 (ODA)',
  INBOUND_HANDLING: '入库操作费',
  FBA_INBOUND_HANDLING: '入库操作费（FBA转运）',
  UNLOAD_20GP: '拆柜卸货费（20GP 散货柜）',
  UNLOAD_40HQ: '拆柜卸货费（40HQ 散货柜）',
  UNLOAD_45HQ: '拆柜卸货费（45HQ 散货柜）',
  UNLOAD_CONTAINER_PALLET: '拆柜卸货费（托盘整柜）',
  INBOUND_PALLET: '入库托盘操作费',
  INBOUND_CARTON: '入库按箱清点费',
  CONTAINER_SKU_MIX: '混 SKU 拆柜分拣附加费',
  OVER_RECEIPT_COUNT: '入库超收清点费',
  RETURN_RECEIVE: '退货回仓处理费',
  TRANSIT_HANDLING: '中转集运操作费',
  PICKUP_FEE: '上门揽收费',
  PACKAGING_MATERIAL: '包材耗材费',
  FBA_VAS_FEE: 'FBA 增值与手工费',
  VAS_WORK_ORDER_FEE: 'VAS 增值服务工单费',
  MANUAL_RECEIVABLE: '手工应收/调账费',
  CARRIER_CLAWBACK: '尾程差价追补费',
  MIN_MONTHLY_SHORTFALL: '月最低消费保底补差',
  STORAGE_DROPSHIP: '仓储费（一件代发）',
  STORAGE_FBA: '仓储费（FBA转运）',
  STORAGE_PALLET_FBA: '仓储费（FBA 托盘/容器）',
};

const ARRIVAL_TYPE_FEE_CODE: Record<string, string> = {
  CONTAINER_20GP_FLOOR: 'UNLOAD_20GP',
  CONTAINER_40HQ_FLOOR: 'UNLOAD_40HQ',
  CONTAINER_45HQ_FLOOR: 'UNLOAD_45HQ',
  CONTAINER_PALLETIZED: 'UNLOAD_CONTAINER_PALLET',
  PALLETIZED: 'INBOUND_PALLET',
};

function parsePeakSeasonMonths(raw?: string | null): Set<number> {
  const out = new Set<number>();
  if (!raw?.trim()) return out;
  for (const part of raw.split(/[,;\s]+/)) {
    const m = Number(part.trim());
    if (Number.isInteger(m) && m >= 1 && m <= 12) out.add(m);
  }
  return out;
}

const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

function localPeriodOf(date: Date, timeZone: string): string {
  const tz = timeZone?.trim() || 'UTC';
  if (tz.toUpperCase() === 'UTC') {
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}`;
}

function zonedMidnightToUtc(year: number, month1: number, day: number, timeZone: string): Date {
  if (!timeZone || timeZone.toUpperCase() === 'UTC') {
    return new Date(Date.UTC(year, month1 - 1, day));
  }
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const targetUtcMs = Date.UTC(year, month1 - 1, day, 0, 0, 0);
  let guess = targetUtcMs;
  for (let i = 0; i < 2; i++) {
    const parts = Object.fromEntries(
      fmt.formatToParts(new Date(guess)).map((p) => [p.type, p.value]),
    );
    const asUtcMs = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour === '24' ? 0 : parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
    const diff = targetUtcMs - asUtcMs;
    guess += diff;
    if (diff === 0) break;
  }
  return new Date(guess);
}

@Injectable()
export class BillsService {
  constructor(
    private prisma: PrismaService,
    private rateCards: RateCardsService,
    private opLog: OperationLogService,
  ) {}

  // ─── Generate ───────────────────────────────────────────────────────

  private assertUnpricedWaiveRole(confirmations: ConfirmationCode[], actorRole?: string) {
    if (
      confirmations.includes('UNPRICED_WAIVED') &&
      actorRole &&
      actorRole !== 'SUPER_ADMIN' &&
      actorRole !== 'FINANCE'
    ) {
      throw new ForbiddenException(
        '仅财务（FINANCE）或超级管理员（SUPER_ADMIN）有权豁免未定价账单项（UNPRICED_WAIVED）',
      );
    }
  }

  async generateMonthlyBill(
    customerId: string,
    period: string,
    actuals: ActualDto[] = [],
    confirmations: ConfirmationCode[] = [],
    operatorId?: string,
    actorRole?: string,
  ) {
    this.assertUnpricedWaiveRole(confirmations, actorRole);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      throw new BadRequestException(`账期格式应为 YYYY-MM，收到 ${period}`);
    }

    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new NotFoundException('客户不存在');

    const refuseIfBilled = async () => {
      const existing = await this.prisma.customerBill.findFirst({ where: { customerId, period } });
      if (existing) {
        throw new ConflictException(`客户 ${customer.name} 的 ${period} 账单已存在（${existing.billNo}）`);
      }
    };
    await refuseIfBilled();

    const currency = (customer.billingCurrency || 'CAD').toUpperCase();
    const c = await this.compute(customerId, period, actuals, confirmations, undefined, currency);
    const { from, to } = this.window(period);
    const details = c.chargeDetails ?? [];

    // The whole transaction is retried on a billNo collision: retrying inside it
    // would run against an already-aborted transaction.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const billNo = await this.nextBillNo(tx, period);

          const bill = await tx.customerBill.create({
            data: {
              billNo, customerId, period, currency, amount: c.total, status: 'unpaid',
              dueDate: new Date(to.getTime() + 15 * 24 * 60 * 60 * 1000),
              isProvisional: c.isProvisional,
              warnings: c.warnings,
              taxRegistrationNo: process.env.BILLING_TAX_REG_NO ?? null,
              items: { create: c.lines },
              ...(details.length > 0 ? { chargeDetails: { create: details } } : {}),
            },
            include: { items: true },
          });

          // Phase 4: Mark strictly the ManualCharge IDs included by compute() (respecting warehouse timezone) as BILLED
          if (tx.manualCharge?.updateMany && c.includedManualChargeIds.length > 0) {
            await tx.manualCharge.updateMany({
              where: {
                id: { in: c.includedManualChargeIds },
                status: 'PENDING',
              },
              data: { status: 'BILLED', billId: bill.id },
            });
          }

          // P0-1: Atomically release pre-frozen wallet holds on outbound orders settled by this monthly bill.
          if (c.billedFreezeOrderIds.length > 0 && tx.outboundOrder?.findMany && tx.outboundOrder?.updateMany) {
            const frozenOrders = await tx.outboundOrder.findMany({
              where: {
                id: { in: c.billedFreezeOrderIds },
                freezeReleasedAt: null,
                estimatedFreezeAmount: { gt: 0 },
              },
              select: { id: true, estimatedFreezeAmount: true },
            });
            if (frozenOrders.length > 0) {
              const releaseTotal = round2(
                frozenOrders.reduce((s, o) => s + Number(o.estimatedFreezeAmount ?? 0), 0),
              );
              await tx.outboundOrder.updateMany({
                where: { id: { in: frozenOrders.map((o) => o.id) }, freezeReleasedAt: null },
                data: { freezeReleasedAt: new Date() },
              });
              if (releaseTotal > 0) {
                if (typeof (tx as any).$executeRaw === 'function') {
                  await tx.$executeRaw`SELECT id FROM "Customer" WHERE id = ${customerId} FOR UPDATE`;
                }
                const custRow = await tx.customer.findUnique({
                  where: { id: customerId },
                  select: { frozenBalance: true },
                });
                const curFrozen = round2(Number(custRow?.frozenBalance ?? 0));
                const nextFrozen = round2(Math.max(0, curFrozen - releaseTotal));
                await tx.customer.update({
                  where: { id: customerId },
                  data: { frozenBalance: nextFrozen },
                });
              }
            }
          }

          // The balance is the point of a bill. Posting it here — in the same
          // transaction — is what makes the customer's account reflect what they
          // owe (or credit back when a net negative credit memo bill is issued).
          // Mutate balance atomically FIRST so balanceBefore/balanceAfter are race-free.
          const { before, after } = await this.moveBalance(tx, customerId, c.total !== 0 ? -c.total : 0);
          if (c.total !== 0) {
            await tx.customerTransaction.create({
              data: {
                customerId,
                type: c.total > 0 ? 'deduction' : 'adjustment',
                amount: -c.total,
                currency,
                balanceBefore: before,
                balanceAfter: after,
                refType: 'CUSTOMER_BILL',
                refId: bill.id,
                operatorId: operatorId ?? null,
                description: `${period} 月度账单 ${billNo}`,
              },
            });
          }

          await this.opLog.log({
            entityType: 'CustomerBill', entityId: bill.id, action: 'GENERATE',
            operatorId,
            beforeData: { balance: before },
            afterData: { balance: after, amount: c.total, currency, billNo, isProvisional: c.isProvisional },
            description:
              `生成 ${period} 账单 ${billNo}，共 ${c.lines.length} 项，合计 ${c.total} ${currency}` +
              `${c.isProvisional ? '（待确认）' : ''}` +
              `${c.warnings.length ? `，${c.warnings.length} 项提示` : ''}`,
          }, tx);

          return {
            ...bill,
            balanceBefore: before,
            balanceAfter: after,
            sourceEvents: c.sourceEvents,
            warnings: c.warnings,
          };
        });
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        // Two unique indexes can refuse the insert. If this customer-month now has
        // a bill, a concurrent generate won and that is final; otherwise the billNo
        // collided with another customer's bill for the period, and a retry fixes it.
        await refuseIfBilled();
      }
    }
    throw new BadRequestException('账单号生成冲突，请重试');
  }

  /** Phase 4 (M6.5): Live unbilled charge preview without persisting a CustomerBill row. */
  async previewUnbilled(customerId: string, period: string) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, code: true, name: true, billingCurrency: true, balance: true, creditLimit: true },
    });
    if (!customer) throw new NotFoundException('客户不存在');
    const existing = await this.prisma.customerBill.findUnique({
      where: { customerId_period: { customerId, period } },
      select: { id: true, billNo: true, status: true, amount: true },
    });
    const computed = await this.compute(customerId, period, [], []);
    return {
      customer,
      period,
      alreadyBilled: Boolean(existing),
      existingBill: existing,
      total: computed.total,
      isProvisional: computed.isProvisional,
      warnings: computed.warnings,
      lines: computed.lines,
      unpricedDetails: computed.unpricedDetails,
      sourceEvents: computed.sourceEvents,
    };
  }

  // ─── Finalize ───────────────────────────────────────────────────────

  /**
   * Clear a provisional bill by supplying what was missing at generation: the
   * carrier actuals for pass-through lines and/or the review confirmations.
   *
   * The month is RECOMPUTED through the same compute() as generate — not patched —
   * so tax is re-derived over the now-complete base. Items are replaced, and only
   * the DELTA is posted to the ledger: a bill the customer already paid is not
   * charged twice, and Σ CustomerTransaction stays equal to Customer.balance.
   */
  async previewFinalize(id: string, actuals: ActualDto[] = [], confirmations: ConfirmationCode[] = []) {
    const bill = await this.getOrThrow(id);
    if (!bill.isProvisional) {
      return {
        isProvisional: false,
        pendingCodes: [] as string[],
        pendingConfirmations: [] as ConfirmationCode[],
        blockers: [] as string[],
        unpricedDetails: [] as UnpricedEventDetail[],
        total: Number(bill.amount),
      };
    }
    const c = await this.compute(bill.customerId, bill.period, actuals, confirmations, bill.id);
    return {
      isProvisional: c.isProvisional,
      pendingCodes: c.pendingCodes,
      pendingConfirmations: c.pendingConfirmations,
      blockers: c.blockers,
      unpricedDetails: c.unpricedDetails,
      total: c.total,
    };
  }

  async finalize(
    id: string,
    actuals: ActualDto[] = [],
    confirmations: ConfirmationCode[] = [],
    operatorId?: string,
    actorRole?: string,
  ) {
    this.assertUnpricedWaiveRole(confirmations, actorRole);
    const bill = await this.getOrThrow(id);
    const notProvisional = () =>
      new BadRequestException(`账单 ${bill.billNo} 不是待确认状态，无需 finalize`);
    if (!bill.isProvisional) throw notProvisional();

    const currency = ((bill as { currency?: string }).currency || 'CAD').toUpperCase();
    const c = await this.compute(bill.customerId, bill.period, actuals, confirmations, bill.id, currency);
    const details = c.chargeDetails ?? [];

    if (c.isProvisional) {
      const parts: string[] = [];
      if (c.pendingCodes.length) parts.push(`仍缺实报实销金额：${c.pendingCodes.join('、')}`);
      if (c.pendingConfirmations.length) parts.push(`仍需人工确认：${c.pendingConfirmations.join('、')}`);
      parts.push(...c.blockers);
      throw new BadRequestException(`无法完成 finalize —— ${parts.join('；')}`);
    }

    const oldAmount = Number(bill.amount);
    const delta = round2(c.total - oldAmount);
    const confirmedNote = confirmations.length
      ? `已于 finalize 人工确认：${confirmations.join('、')}`
      : '已于 finalize 补录实报实销金额';

    return this.prisma.$transaction(async (tx) => {
      // Claim the bill before touching anything: of several concurrent finalizes
      // only one still finds it provisional, so the delta below is posted once.
      const claimed = await tx.customerBill.updateMany({
        where: { id, isProvisional: true },
        data: { isProvisional: false },
      });
      if (claimed.count === 0) throw notProvisional();

      // Re-read status AFTER acquiring the row lock so a concurrent markPaid()
      // is strictly serialized with this finalize(). If the bill was already paid
      // against the provisional amount and finalize() adds a positive delta,
      // re-open it to `partially_paid` so finance never sees an unpaid balance
      // labelled as settled.
      const locked = await tx.customerBill.findUniqueOrThrow({
        where: { id },
        select: { status: true },
      });
      const reopenedToPartial = locked.status === 'paid' && delta > 0;
      if (reopenedToPartial) {
        assertTransition(locked.status, 'partially_paid', BILL_TRANSITIONS, '账单');
      }
      const nextStatus = reopenedToPartial ? 'partially_paid' : locked.status;
      const partialNote = reopenedToPartial
        ? `已付暂估账单补录增额 ${delta}，状态转为部分已付（待补收尾款）`
        : null;

      await tx.billItem.deleteMany({ where: { billId: id } });
      if ((tx as any).billChargeDetail?.deleteMany) {
        await (tx as any).billChargeDetail.deleteMany({ where: { billId: id } });
      }
      const updated = await tx.customerBill.update({
        where: { id },
        data: {
          amount: c.total,
          status: nextStatus,
          isProvisional: false,
          finalizedAt: new Date(),
          warnings: partialNote ? [...c.warnings, confirmedNote, partialNote] : [...c.warnings, confirmedNote],
          items: { create: c.lines },
          ...(details.length > 0 ? { chargeDetails: { create: details } } : {}),
        },
        include: { items: true, customer: { select: { code: true, name: true } } },
      });

      const { before, after } = await this.moveBalance(tx, bill.customerId, -delta);
      if (delta !== 0) {
        await tx.customerTransaction.create({
          data: {
            customerId: bill.customerId,
            type: 'deduction',
            amount: -delta,
            currency,
            balanceBefore: before,
            balanceAfter: after,
            refType: 'CUSTOMER_BILL',
            refId: bill.id,
            operatorId: operatorId ?? null,
            description: `${bill.period} 账单 ${bill.billNo} finalize 调整`,
          },
        });
      }

      await this.opLog.log({
        entityType: 'CustomerBill', entityId: id, action: 'FINALIZE',
        operatorId,
        beforeData: { status: locked.status, amount: oldAmount, isProvisional: true, balance: before },
        afterData: { status: nextStatus, amount: c.total, isProvisional: false, balance: after, delta },
        description:
          `finalize ${bill.period} 账单 ${bill.billNo}：${oldAmount} → ${c.total}（差额 ${delta}）` +
          `${reopenedToPartial ? '，状态 paid → partially_paid' : ''}；${confirmedNote}`,
      }, tx);

      return {
        ...updated,
        balanceBefore: before,
        balanceAfter: after,
        delta,
        sourceEvents: c.sourceEvents,
        warnings: updated.warnings,
      };
    });
  }

  // ─── Mark paid ──────────────────────────────────────────────────────

  /**
   * Record receipt of payment (full payment for `unpaid`, or remaining tail
   * settlement for `partially_paid` after a paid provisional bill was finalized
   * upward). Allowed on a provisional bill: the customer pays the knowable
   * amount; if finalize() later increases the bill, status moves to
   * `partially_paid` and a second markPaid() collects ONLY the unpaid delta.
   */
  async markPaid(id: string, operatorId?: string) {
    const bill = await this.getOrThrow(id);
    assertTransition(bill.status, 'paid', BILL_TRANSITIONS, '账单');

    return this.prisma.$transaction(async (tx) => {
      // The check above read the bill outside this transaction, so two callers can
      // both pass it. This conditional update is the real guard: a second caller
      // waits on the row lock, then matches nothing.
      const claimed = await tx.customerBill.updateMany({
        where: { id, status: { in: ['unpaid', 'partially_paid'] } },
        data: { status: 'paid', paidAt: new Date() },
      });
      if (claimed.count === 0) {
        const latest = await tx.customerBill.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? bill.status, 'paid', BILL_TRANSITIONS, '账单');
      }

      const updated = await tx.customerBill.findUniqueOrThrow({
        where: { id },
        include: { items: true, customer: { select: { code: true, name: true } } },
      });

      // Read after the claim, not from `bill`: a finalize() that committed in
      // between may have changed `amount`, and `paidAmount` carries the exact
      // amount already settled on a `partially_paid` bill so the customer is
      // never double-credited.
      const alreadyPaid = round2(Number(updated.paidAmount ?? 0));
      const billAmount = round2(Number(updated.amount));
      const amount = round2(Math.max(0, billAmount - alreadyPaid));
      const currency = ((updated as { currency?: string }).currency || 'CAD').toUpperCase();

      const settled = await tx.customerBill.update({
        where: { id },
        data: { paidAmount: billAmount },
        include: { items: true, customer: { select: { code: true, name: true } } },
      });

      const { before, after } = await this.moveBalance(tx, bill.customerId, amount);
      if (amount !== 0) {
        await tx.customerTransaction.create({
          data: {
            customerId: bill.customerId,
            type: 'payment',
            amount,
            currency,
            balanceBefore: before,
            balanceAfter: after,
            refType: 'CUSTOMER_BILL',
            refId: bill.id,
            operatorId: operatorId ?? null,
            description:
              alreadyPaid > 0
                ? `${bill.period} 账单 ${bill.billNo} 尾款收款`
                : `${bill.period} 账单 ${bill.billNo} 收款`,
          },
        });
      }

      await this.opLog.log({
        entityType: 'CustomerBill', entityId: id, action: 'MARK_PAID',
        operatorId,
        beforeData: { status: bill.status, paidAmount: alreadyPaid, balance: before },
        afterData: { status: 'paid', paidAmount: billAmount, balance: after, amount, billAmount, isProvisional: settled.isProvisional },
        description:
          alreadyPaid > 0
            ? `账单 ${bill.billNo} 补收尾款 ${amount}（累计已付 ${billAmount}，状态结清）`
            : `账单 ${bill.billNo} 标记已付 ${amount}${settled.isProvisional ? '（账单仍待确认）' : ''}`,
      }, tx);

      return { ...settled, paidDelta: amount, remainingAmount: 0, balanceBefore: before, balanceAfter: after };
    });
  }

  // ─── Read ───────────────────────────────────────────────────────────

  async listBills(q: ListBillsQueryDto = {}) {
    const page = Math.max(1, Number(q.page) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(q.pageSize) || 20));

    const where: Prisma.CustomerBillWhereInput = {};
    if (q.customerId) where.customerId = q.customerId;
    if (q.period) where.period = q.period;
    if (q.status) where.status = q.status;
    if (q.isProvisional !== undefined) where.isProvisional = q.isProvisional === 'true';

    const [data, total] = await this.prisma.$transaction([
      this.prisma.customerBill.findMany({
        where,
        include: { customer: { select: { code: true, name: true } }, items: true },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.customerBill.count({ where }),
    ]);
    return { data, pagination: { page, pageSize, total } };
  }

  async getBill(id: string) {
    const bill = await this.prisma.customerBill.findUnique({
      where: { id },
      include: { customer: { select: { code: true, name: true } }, items: true },
    });
    if (!bill) throw new NotFoundException('账单不存在');

    const { queryFrom, queryTo } = this.periodBounds(bill.period);
    const [rawOutbound, rawReceiving, rawReturns] = await Promise.all([
      this.prisma.outboundOrder.findMany({
        where: { customerId: bill.customerId, status: { in: BILLABLE_OUTBOUND as any }, shippedAt: { gte: queryFrom, lt: queryTo } },
        select: { shippedAt: true, warehouse: { select: { timezone: true } } },
      }),
      this.prisma.receivingOrder.findMany({
        where: {
          customerId: bill.customerId,
          status: { in: BILLABLE_RECEIVING as any },
          OR: [
            { completedAt: { gte: queryFrom, lt: queryTo } },
            { completedAt: null, updatedAt: { gte: queryFrom, lt: queryTo } },
          ],
        },
        select: { completedAt: true, updatedAt: true, warehouse: { select: { timezone: true } } },
      }),
      this.prisma.returnOrder.findMany({
        where: {
          customerId: bill.customerId,
          status: 'COMPLETED',
          completedAt: { gte: queryFrom, lt: queryTo },
        },
        select: { completedAt: true, warehouse: { select: { timezone: true } } },
      }),
    ]);
    const outboundOrders = rawOutbound.filter(
      (o) => o.shippedAt && localPeriodOf(o.shippedAt, this.resolveEventTz(o.warehouse)) === bill.period,
    ).length;
    const receivingOrders = rawReceiving.filter(
      (r) => localPeriodOf(r.completedAt ?? r.updatedAt, this.resolveEventTz(r.warehouse)) === bill.period,
    ).length;
    const returnOrders = rawReturns.filter(
      (r) => r.completedAt && localPeriodOf(r.completedAt, this.resolveEventTz(r.warehouse)) === bill.period,
    ).length;
    return { ...bill, sourceEvents: { outboundOrders, receivingOrders, returnOrders } };
  }

  // ─── The engine ─────────────────────────────────────────────────────

  /**
   * Price one customer-month. Pure with respect to the bill table: it reads
   * events, cards, tax rates and surcharge definitions, and returns lines. Both
   * generate() and finalize() go through here so a finalized bill is exactly what
   * a fresh generation with the same actuals would produce.
   */
  private async compute(
    customerId: string,
    period: string,
    actualsIn: ActualDto[],
    confirmations: ConfirmationCode[],
    forBillId?: string,
    currency: string = 'CAD',
  ): Promise<Computed> {
    const billCurrency = (currency || 'CAD').toUpperCase();
    const chargeDetails: ChargeDetailDraft[] = [];
    const { utcFrom, utcTo, queryFrom, queryTo } = this.periodBounds(period);
    // Prices, tax rates, and surcharge windows use half-open [effectiveFrom, effectiveTo)
    // stored at UTC midnight calendar dates (e.g. NS HST 15%->14% effectiveTo=2025-04-01T00:00Z).
    // Resolve them at the UTC end of the calendar month (YYYY-MM-DDT23:59:59.999Z) so negative-UTC
    // billing timezones (e.g. America/Toronto) never spill past midnight into next month's rates,
    // while event membership still uses warehouse/BILLING_TIMEZONE via resolveEventTz().
    const at = new Date(utcTo.getTime() - 1);
    const atIso = at.toISOString();

    const actuals: ActualCost[] = actualsIn.map((a) => ({ code: a.code, amount: a.amount }));
    const confirmed = new Set<ConfirmationCode>(confirmations);

    const warnings: string[] = [];
    const unpriced = new Map<string, number>();
    const unpricedDetails: UnpricedEventDetail[] = [];
    const bump = (
      key: string,
      detail?: { sourceType: string; sourceId?: string | null; sourceNo?: string | null; eventDate?: Date | null },
    ) => {
      unpriced.set(key, (unpriced.get(key) ?? 0) + 1);
      if (detail) {
        unpricedDetails.push({
          sourceType: detail.sourceType,
          sourceId: detail.sourceId ?? null,
          sourceNo: detail.sourceNo ?? null,
          reason: key,
          eventDate: detail.eventDate ?? null,
        });
      }
    };

    // Monthly aggregates. BASE buckets keep the v4.38 shape (qty = events, avg
    // unit price); SURCHARGE and TAX buckets are keyed by code.
    const base = new Map<string, { qty: number; total: number; card?: string }>();
    const addBase = (feeType: string, amount: number, card?: string) => {
      const b = base.get(feeType) ?? { qty: 0, total: 0, card };
      b.qty += 1; b.total += amount; if (card) b.card = card;
      base.set(feeType, b);
    };
    const sur = new Map<string, { name: string; qty: number; total: number; pending: number; calcType: SurchargeCalcType }>();
    const tax = new Map<string, { taxType: string; jurisdiction: string; rate: number; qty: number; basis: number; total: number }>();

    let exportReview = 0;
    let unresolvedReview = 0;
    const pendingCodes = new Set<string>();

    const [
      surchargeRows,
      activeTaxRows,
      originDictRows,
      rawOrders,
      rawReceipts,
      rawReturns,
      rawPackaging,
      rawFbaCharges,
      rawManualCharges,
      fuelRateRows,
      odaAreaRows,
      currencyRows,
      customerProfile,
      rawVasOrders,
      rawTransitOrders,
      rawPickupOrders,
    ] = await Promise.all([
        this.prisma.surcharge.findMany({
          where: {
            isActive: true,
            customerScope: { in: ['', customerId] },
            effectiveFrom: { lte: at },
            // HALF-OPEN windows [effectiveFrom, effectiveTo): load any rule overlapping the
            // billing month [queryFrom, at] so mid-month rules resolve against each event's own date.
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: queryFrom } }],
          },
        }),
        this.prisma.taxRate.findMany({
          where: {
            isActive: true,
            effectiveFrom: { lte: at },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
          },
          orderBy: { taxType: 'asc' },
        }),
        this.prisma.dictionary.findMany({
          where: { category: 'SHIPPING_ORIGIN_MAP', isActive: true },
          select: { code: true, label: true },
        }),
        this.prisma.outboundOrder.findMany({
          where: {
            customerId,
            status: { in: BILLABLE_OUTBOUND as any },
            shippedAt: { gte: queryFrom, lt: queryTo },
          },
          include: {
            warehouse: { select: { code: true, address: true, timezone: true } },
            boxes: { orderBy: { createdAt: 'asc' } },
            items: {
              select: {
                requiredQty: true,
                packedQty: true,
                shippedQty: true,
                product: { select: { isHazardous: true, batteryConfig: true } },
              },
            },
            labels: {
              where: { status: 'ACTIVE' },
              select: {
                id: true,
                source: true,
                status: true,
                carrierAccount: { select: { ownerType: true, code: true } },
              },
            },
          },
        }),
        this.prisma.receivingOrder.findMany({
          where: {
            customerId,
            status: { in: BILLABLE_RECEIVING as any },
            OR: [
              { completedAt: { gte: queryFrom, lt: queryTo } },
              { completedAt: null, updatedAt: { gte: queryFrom, lt: queryTo } },
            ],
          },
          include: {
            items: { include: { product: true } },
            warehouse: { select: { address: true, timezone: true } },
          },
        }),
        this.prisma.returnOrder.findMany({
          where: {
            customerId,
            status: 'COMPLETED',
            completedAt: { gte: queryFrom, lt: queryTo },
          },
          include: {
            items: { include: { product: true } },
            warehouse: { select: { address: true, timezone: true } },
          },
        }),
        this.prisma.packagingConsumption.findMany({
          where: {
            customerId,
            billable: true,
            consumedAt: { gte: queryFrom, lt: queryTo },
          },
          include: {
            material: { select: { code: true, name: true } },
            warehouse: { select: { address: true, timezone: true } },
          },
        }),
        this.prisma.fbaChargeRecord.findMany({
          where: {
            customerId,
            billable: true,
            chargedAt: { gte: queryFrom, lt: queryTo },
          },
          include: {
            warehouse: { select: { address: true, timezone: true } },
          },
        }),
        this.prisma.manualCharge?.findMany
          ? this.prisma.manualCharge.findMany({
              where: {
                customerId,
                ...(forBillId
                  ? { OR: [{ status: 'PENDING' }, { billId: forBillId }] }
                  : { status: 'PENDING' }),
                chargeDate: { gte: queryFrom, lt: queryTo },
              },
              include: {
                warehouse: { select: { address: true, timezone: true } },
              },
            })
          : Promise.resolve([]),
        this.prisma.fuelSurchargeRate?.findMany
          ? this.prisma.fuelSurchargeRate.findMany({
              where: {
                isActive: true,
                effectiveFrom: { lte: queryTo },
                OR: [{ effectiveTo: null }, { effectiveTo: { gt: queryFrom } }],
              },
              orderBy: { effectiveFrom: 'desc' },
            })
          : Promise.resolve([]),
        this.prisma.odaRemoteArea?.findMany
          ? this.prisma.odaRemoteArea.findMany({
              where: { isActive: true },
            })
          : Promise.resolve([]),
        this.prisma.currency?.findMany
          ? this.prisma.currency.findMany({
              where: { isActive: true },
              select: { code: true, exchangeRateToBase: true },
            })
          : Promise.resolve([]),
        this.prisma.customer?.findUnique
          ? this.prisma.customer.findUnique({
              where: { id: customerId },
              select: { customDimDivisor: true, minMonthlyCharge: true, freeStorageDays: true },
            })
          : Promise.resolve(null),
        this.prisma.vasWorkOrder?.findMany
          ? this.prisma.vasWorkOrder.findMany({
              where: {
                customerId,
                status: 'COMPLETED',
                completedAt: { gte: queryFrom, lt: queryTo },
              },
              include: {
                warehouse: { select: { address: true, timezone: true } },
                feeItems: { where: { billable: true } },
              },
            })
          : Promise.resolve([]),
        (this.prisma as any).transitOrder?.findMany
          ? (this.prisma as any).transitOrder.findMany({
              where: {
                customerId,
                status: 'SHIPPED',
                updatedAt: { gte: queryFrom, lt: queryTo },
              },
              include: {
                warehouse: { select: { code: true, address: true, timezone: true } },
                boxes: true,
                items: { include: { product: { select: { weight: true } } } },
              },
            })
          : Promise.resolve([]),
        (this.prisma as any).pickupOrder?.findMany
          ? (this.prisma as any).pickupOrder.findMany({
              where: {
                customerId,
                status: { in: ['PICKED_UP', 'CONVERTED'] },
                updatedAt: { gte: queryFrom, lt: queryTo },
              },
              include: {
                warehouse: { select: { code: true, address: true, timezone: true } },
              },
            })
          : Promise.resolve([]),
      ]);

    // P0-1: Pre-index active currencies for cross-currency FX conversion into billCurrency.
    const currencyRateMap = new Map<string, number>();
    for (const cRow of currencyRows as Array<{ code: string; exchangeRateToBase: unknown }>) {
      const rate = Number(cRow.exchangeRateToBase);
      if (Number.isFinite(rate) && rate > 0) {
        currencyRateMap.set(cRow.code.trim().toUpperCase(), rate);
      }
    }
    const convertCurrency = (
      amount: number,
      sourceCurrency?: string | null,
      contextLabel?: string,
    ): { amount: number; fxRate: number; converted: boolean; sourceCurrency: string } => {
      const src = (sourceCurrency || billCurrency).trim().toUpperCase();
      if (src === billCurrency) {
        return { amount: round2(amount), fxRate: 1, converted: false, sourceCurrency: src };
      }
      const fromRate = currencyRateMap.get(src);
      const toRate = currencyRateMap.get(billCurrency);
      if (!fromRate || !toRate) {
        bump(`跨币种汇率缺失（${src} → ${billCurrency}），${contextLabel ?? '费用'}无法自动折算，已按 0 阻断合并，请先维护汇率`);
        return { amount: 0, fxRate: 0, converted: false, sourceCurrency: src };
      }
      const fxRate = Number((fromRate / toRate).toFixed(6));
      return { amount: round2(amount * fxRate), fxRate, converted: true, sourceCurrency: src };
    };

    // P0-1: Memoize DIM policy per carrier within this bill compute().
    const customDimDivisor =
      customerProfile?.customDimDivisor && customerProfile.customDimDivisor > 0
        ? customerProfile.customDimDivisor
        : null;
    const dimPolicyCache = new Map<string, { dimDivisor: number; dimExemptionRatio: number | null }>();
    const getDimPolicy = async (carrier?: string | null) => {
      const key = (carrier ?? '').trim().toUpperCase();
      const cached = dimPolicyCache.get(key);
      if (cached) return cached;
      let policy = { dimDivisor: customDimDivisor ?? VOLUMETRIC_DIVISOR, dimExemptionRatio: null as number | null };
      if (typeof this.rateCards?.resolveDimPolicy === 'function') {
        policy = await this.rateCards.resolveDimPolicy({
          customerId,
          customDimDivisor,
          type: 'SHIPPING',
          carrier: carrier ?? undefined,
          at,
        });
      }
      dimPolicyCache.set(key, policy);
      return policy;
    };

    const resolveFuelRateForOrder = (carrier: string | null | undefined, shippedAt: Date | null | undefined) => {
      if (!carrier) return null;
      const cKey = carrier.trim().toUpperCase();
      const refTime = (shippedAt ?? at).getTime();
      for (const r of fuelRateRows as Array<{
        carrier: string;
        ratePct: unknown;
        effectiveFrom: Date;
        effectiveTo: Date | null;
      }>) {
        if (r.carrier.trim().toUpperCase() !== cKey) continue;
        if (r.effectiveFrom.getTime() > refTime) continue;
        if (r.effectiveTo && r.effectiveTo.getTime() <= refTime) continue;
        const pct = Number(r.ratePct);
        if (Number.isFinite(pct) && pct > 0) return { ratePct: pct, carrier: r.carrier };
      }
      return null;
    };

    const resolveOdaForOrder = (
      countryCode: string | null,
      postal: string | null | undefined,
      carrier: string | null | undefined,
    ) => {
      if (!countryCode || !postal) return null;
      const compactPostal = postal.replace(/\s+/g, '').toUpperCase();
      if (!compactPostal) return null;
      const carrierKey = (carrier ?? '').trim().toUpperCase();
      const matched = (odaAreaRows as Array<{
        countryCode: string;
        postalPrefix: string;
        carrierCode: string;
        surchargeAmount: unknown;
        currency: string;
        regionName: string | null;
      }>)
        .filter(
          (a) =>
            a.countryCode.trim().toUpperCase() === countryCode &&
            (a.carrierCode === '' || a.carrierCode.trim().toUpperCase() === carrierKey) &&
            compactPostal.startsWith(a.postalPrefix.replace(/\s+/g, '').toUpperCase()),
        )
        .sort((a, b) => {
          // Specific carrier match beats wildcard, then longest postal prefix wins.
          const aSpec = a.carrierCode ? 1 : 0;
          const bSpec = b.carrierCode ? 1 : 0;
          if (bSpec !== aSpec) return bSpec - aSpec;
          return b.postalPrefix.length - a.postalPrefix.length;
        });
      return matched[0] ?? null;
    };

    // Pre-index all active TaxRates in memory once (0 per-event tax DB round-trips).
    const taxByKey = new Map<string, TaxRateDef[]>();
    for (const r of activeTaxRows) {
      const def: TaxRateDef = {
        jurisdiction: r.jurisdiction,
        taxType: r.taxType,
        ratePercent: Number(r.ratePercent),
      };
      const modes: Array<'DOMESTIC' | 'EXPORT' | 'ANY'> =
        r.taxType === 'EXPORT' ? ['EXPORT', 'ANY'] : ['DOMESTIC', 'ANY'];
      for (const m of modes) {
        const k = `${r.countryCode}/${r.jurisdiction}/${m}`;
        let list = taxByKey.get(k);
        if (!list) {
          list = [];
          taxByKey.set(k, list);
        }
        list.push(def);
      }
    }
    const taxesFor = (
      countryCode: string,
      jurisdiction: string,
      mode: 'DOMESTIC' | 'EXPORT' | 'ANY',
    ): TaxRateDef[] => taxByKey.get(`${countryCode}/${jurisdiction}/${mode}`) ?? [];

    // Pre-normalize SurchargeDef objects once outside fold(), resolving customer overrides over global rules.
    const effectiveSurchargeRows = resolveEffectiveSurcharges(
      surchargeRows.map((s) => ({
        ...s,
        customerScope: (s as { customerScope?: string }).customerScope ?? '',
      })),
      customerId,
    );
    const preparedSurcharges = effectiveSurchargeRows.map((s) => {
      const conditions = parseSurchargeConditions((s as { conditionsJson?: string }).conditionsJson);
      return {
        appliesTo: s.appliesTo,
        carrier: s.carrier,
        customerScope: s.customerScope,
        perUnit: (s as { perUnit?: string }).perUnit ?? 'ORDER',
        conditions,
        isConditional: hasAnyConditions(conditions),
        effectiveFrom: s.effectiveFrom ?? null,
        effectiveTo: s.effectiveTo ?? null,
        def: {
          code: s.code,
          name: s.name,
          calcType: s.calcType as SurchargeCalcType,
          value: s.value === null ? null : Number(s.value),
          taxable: s.taxable,
          note: s.note,
        } satisfies SurchargeDef,
      };
    });

    /**
     * Run one event's priced lines through the charge assembler and fold the result
     * into the monthly buckets. `dest` decides the tax rows; `originCountry` (when
     * known) separates domestic supply from cross-border zero-rated exports.
     */
    const fold = (args: {
      freight: number | null; freightCard?: string;
      handling: { feeType: string; amount: number; card?: string } | null;
      extraBaseLines?: Array<{
        feeType: string;
        amount: number;
        card?: string;
        quantity?: number;
        unit?: string;
        unitPrice?: number;
        description?: string;
      }>;
      extraSurcharges?: SurchargeDef[];
      skipSurchargeCodes?: Set<string>;
      eventActuals?: ActualCost[];
      surchargeContext?: SurchargeOrderContext;
      originCountry?: string | null;
      dest: { countryCode: string | null; jurisdiction: string | null };
      carrier: string | null;
      appliesTo: Array<'SHIPPING' | 'HANDLING' | 'STORAGE'>;
      source: {
        sourceType: ChargeDetailDraft['sourceType'];
        sourceId: string;
        sourceNo: string | null;
        eventDate: Date | null;
        quantity?: number | null;
        unit?: string | null;
        unitPrice?: number | null;
        description?: string | null;
        meta?: Record<string, unknown> | null;
      };
    }) => {
      const { freight, handling, extraBaseLines = [], extraSurcharges = [], skipSurchargeCodes, eventActuals, dest, originCountry, source } = args;
      const baseMeta = source.meta ?? {};
      if (freight !== null) {
        addBase('SHIPPING', freight, args.freightCard);
        chargeDetails.push({
          sourceType: source.sourceType,
          sourceId: source.sourceId,
          sourceNo: source.sourceNo,
          feeType: 'SHIPPING',
          kind: 'BASE',
          description: `${LABEL.SHIPPING}${args.carrier ? ` (${args.carrier})` : ''}`,
          eventDate: source.eventDate,
          quantity: 1,
          unit: 'order',
          unitPrice: round4(freight),
          amount: round2(freight),
          currency: billCurrency,
          meta: { ...baseMeta, card: args.freightCard ?? null } as Prisma.InputJsonValue,
        });
      }
      if (handling) {
        addBase(handling.feeType, handling.amount, handling.card);
        chargeDetails.push({
          sourceType: source.sourceType,
          sourceId: source.sourceId,
          sourceNo: source.sourceNo,
          feeType: handling.feeType,
          kind: 'BASE',
          description: source.description ?? (LABEL[handling.feeType] ?? handling.feeType),
          eventDate: source.eventDate,
          quantity: source.quantity ?? 1,
          unit: source.unit ?? 'order',
          unitPrice: source.unitPrice ?? round4(handling.amount),
          amount: round2(handling.amount),
          currency: billCurrency,
          meta: { ...baseMeta, card: handling.card ?? null } as Prisma.InputJsonValue,
        });
      }
      for (const eb of extraBaseLines) {
        addBase(eb.feeType, eb.amount, eb.card);
        chargeDetails.push({
          sourceType: source.sourceType,
          sourceId: source.sourceId,
          sourceNo: source.sourceNo,
          feeType: eb.feeType,
          kind: 'BASE',
          description: eb.description ?? (LABEL[eb.feeType] ?? eb.feeType),
          eventDate: source.eventDate,
          quantity: eb.quantity ?? 1,
          unit: eb.unit ?? 'pcs',
          unitPrice: eb.unitPrice ?? round4(eb.amount),
          amount: round2(eb.amount),
          currency: billCurrency,
          meta: { ...baseMeta, card: eb.card ?? null } as Prisma.InputJsonValue,
        });
      }

      let taxes: TaxRateDef[] = [];
      if (dest.countryCode && dest.jurisdiction) {
        const mode: 'DOMESTIC' | 'EXPORT' | 'ANY' = originCountry
          ? originCountry === dest.countryCode
            ? 'DOMESTIC'
            : 'EXPORT'
          : 'ANY';
        taxes = taxesFor(dest.countryCode, dest.jurisdiction, mode);
        if (mode === 'EXPORT' && taxes.length === 0) {
          taxes = [{ jurisdiction: dest.jurisdiction, taxType: 'EXPORT', ratePercent: 0 }];
        }
        if (mode === 'EXPORT' || taxes.some((t) => t.taxType === 'EXPORT')) exportReview += 1;
      } else {
        unresolvedReview += 1;
      }

      const defs: SurchargeDef[] = [];
      const matchedConditionsByCode = new Map<string, string[]>();
      const evalInstant = source.eventDate ?? at;

      for (let i = 0; i < preparedSurcharges.length; i++) {
        const ps = preparedSurcharges[i];
        if (ps.appliesTo !== 'ALL' && !args.appliesTo.includes(ps.appliesTo as any)) continue;
        if (ps.carrier && ps.carrier !== args.carrier) continue;
        if (skipSurchargeCodes?.has(ps.def.code.toUpperCase())) continue;

        // Half-open [effectiveFrom, effectiveTo) checked at the event's own timestamp
        if (ps.effectiveFrom && evalInstant < ps.effectiveFrom) continue;
        if (ps.effectiveTo && evalInstant >= ps.effectiveTo) continue;

        if (ps.isConditional) {
          if (!args.surchargeContext) continue;
          const evalRes = evaluateSurchargeRule(ps.conditions, args.surchargeContext);
          if (evalRes.missingDimsWarning) {
            bump(
              `出库单 ${source.sourceNo ?? source.sourceId} 缺少实测尺寸，无法判定尺寸类附加费 ${ps.def.code}（${ps.def.name}），请核查补录尺寸`,
            );
            continue;
          }
          if (!evalRes.matched) continue;
          matchedConditionsByCode.set(ps.def.code, evalRes.matchedConditions);
        }

        if (ps.def.calcType === 'FLAT' && ps.def.value !== null) {
          const scaled = args.surchargeContext
            ? scaleSurchargeValue(ps.def.value, ps.def.calcType, ps.perUnit, args.surchargeContext)
            : { effectiveValue: ps.def.value, multiplier: 1 };
          // Explicit customer exemption (`customerScope` set with value === 0): skip $0 noise line
          if (ps.customerScope && scaled.effectiveValue === 0) continue;
          defs.push({ ...ps.def, value: scaled.effectiveValue });
        } else {
          defs.push(ps.def);
        }
      }
      for (const es of extraSurcharges) {
        defs.push(es);
      }

      const additionalTaxableBase: Array<{ code: string; name: string; amount: number }> = [];
      if (handling) {
        additionalTaxableBase.push({
          code: handling.feeType,
          name: LABEL[handling.feeType] ?? handling.feeType,
          amount: handling.amount,
        });
      }
      for (const eb of extraBaseLines) {
        additionalTaxableBase.push({
          code: eb.feeType,
          name: LABEL[eb.feeType] ?? eb.feeType,
          amount: eb.amount,
        });
      }

      const bd = assembleCharges({
        base: freight ?? 0,
        surcharges: defs,
        taxes,
        actuals: eventActuals ?? actuals,
        additionalTaxableBase,
      });

      for (const l of bd.lines) {
        if (l.kind === 'SURCHARGE') {
          const b = sur.get(l.code) ?? { name: l.name, qty: 0, total: 0, pending: 0, calcType: l.calcType! };
          b.qty += 1;
          if (l.pending) { b.pending += 1; pendingCodes.add(l.code); }
          else b.total += l.amount ?? 0;
          sur.set(l.code, b);
          const surAmt = l.pending ? 0 : round2(l.amount ?? 0);
          chargeDetails.push({
            sourceType: source.sourceType,
            sourceId: source.sourceId,
            sourceNo: source.sourceNo,
            feeType: l.code,
            kind: 'SURCHARGE',
            description: l.pending ? `${l.name}（待录入承运商实报实销）` : l.name,
            eventDate: source.eventDate,
            quantity: 1,
            unit: 'event',
            unitPrice: round4(surAmt),
            amount: surAmt,
            currency: billCurrency,
            meta: {
              ...baseMeta,
              pending: Boolean(l.pending),
              calcType: l.calcType ?? null,
              matchedConditions: matchedConditionsByCode.get(l.code) ?? null,
            } as Prisma.InputJsonValue,
          });
        } else if (l.kind === 'TAX') {
          const t = taxes.find((x) => `${x.taxType}_${x.jurisdiction}` === l.code)!;
          const b = tax.get(l.code) ?? { taxType: t.taxType, jurisdiction: t.jurisdiction, rate: t.ratePercent, qty: 0, basis: 0, total: 0 };
          b.qty += 1; b.basis += bd.taxableSubtotal; b.total += l.amount ?? 0;
          tax.set(l.code, b);
          const taxAmt = round2(l.amount ?? 0);
          chargeDetails.push({
            sourceType: source.sourceType,
            sourceId: source.sourceId,
            sourceNo: source.sourceNo,
            feeType: l.code,
            kind: 'TAX',
            description: `销售税 ${t.taxType} ${t.ratePercent}%（${t.jurisdiction}）`,
            eventDate: source.eventDate,
            quantity: round4(bd.taxableSubtotal),
            unit: billCurrency,
            unitPrice: round4(t.ratePercent / 100),
            amount: taxAmt,
            currency: billCurrency,
            meta: {
              ...baseMeta,
              taxType: t.taxType,
              jurisdiction: t.jurisdiction,
              ratePercent: t.ratePercent,
              taxableSubtotal: round2(bd.taxableSubtotal),
            } as Prisma.InputJsonValue,
          });
        }
      }
    };

    const originMap = new Map(
      originDictRows.map((r) => [r.code.trim().toUpperCase(), r.label.trim()]),
    );
    const resolveOrigin = (wh?: { code?: string | null; address?: string | null } | null): string | undefined => {
      if (!wh) return undefined;
      if (wh.code) {
        const byCode = originMap.get(wh.code.trim().toUpperCase());
        if (byCode) return byCode;
      }
      const dest = parseWarehouseAddress(wh.address);
      if (dest.countryCode && dest.jurisdiction) {
        const byRegion = originMap.get(`${dest.countryCode}/${dest.jurisdiction}`.toUpperCase());
        if (byRegion) return byRegion;
      }
      return undefined;
    };

    // ─── Outbound: handling + extra pick + freight + fuel + ODA + surcharges + tax ──
    const orders = rawOrders.filter(
      (o) => o.shippedAt && localPeriodOf(o.shippedAt, this.resolveEventTz(o.warehouse)) === period,
    );

    const billedFreezeOrderIds: string[] = [];
    type PricedOutbound = {
      order: (typeof orders)[number];
      weight: number;
      totalPieces: number;
      dimDivisor: number;
      dimExempted: boolean;
      handling: { feeType: string; amount: number; card?: string } | null;
      extraBaseLines: Array<{
        feeType: string;
        amount: number;
        card?: string;
        quantity: number;
        unit: string;
        unitPrice: number;
        description?: string;
      }>;
      freight: number | null;
      freightCard?: string;
      isByoaCustomerCarrier: boolean;
      extraSurcharges: SurchargeDef[];
      skipSurchargeCodes: Set<string>;
      dest: { countryCode: string | null; jurisdiction: string | null };
      originCountry: string | null;
    };
    const pricedOrders: PricedOutbound[] = [];

    for (const o of orders) {
      if (Number((o as any).estimatedFreezeAmount ?? 0) > 0 && !(o as any).freezeReleasedAt) {
        billedFreezeOrderIds.push(o.id);
      }

      const dimPolicy = await getDimPolicy(o.carrier);
      const weightInfo = this.chargeableWeight(o, dimPolicy);
      const weight = weightInfo.chargeableWeightKg;
      const totalPieces =
        (o as any).items?.reduce(
          (s: number, it: { shippedQty?: number; packedQty?: number; requiredQty?: number }) =>
            s + Number(it.shippedQty || it.packedQty || it.requiredQty || 0),
          0,
        ) || 1;

      let handling: { feeType: string; amount: number; card?: string } | null = null;
      const extraBaseLines: PricedOutbound['extraBaseLines'] = [];
      let freight: number | null = null;
      let freightCard: string | undefined;

      const obSource = { sourceType: 'OUTBOUND_ORDER', sourceId: o.id, sourceNo: o.orderNo, eventDate: o.shippedAt };
      if (weight <= 0) {
        bump('出库单缺少重量，无法按重量档计费', obSource);
      } else {
        const h = await this.tryQuoteScaled({
          customerId, type: 'FULFILLMENT', itemCode: 'OUTBOUND_HANDLING',
          tierBasis: 'WEIGHT_KG', value: weight, at: atIso,
          weightForScale: weight, qtyForScale: totalPieces,
        });
        if (h.amount === null) {
          bump(`出库操作费无法计价：${h.reason}`, obSource);
        } else {
          const conv = convertCurrency(h.amount, h.currency, `出库操作费 ${o.orderNo}`);
          handling = { feeType: 'OUTBOUND_HANDLING', amount: conv.amount, card: h.card };
        }

        // P0-1: Multi-piece Additional Pick (首件 + 续件 OUTBOUND_EXTRA_PICK) — optional per rate card.
        if (totalPieces > 1) {
          const extraQty = totalPieces - 1;
          const ep = await this.tryQuoteOptionalExtraPick({
            customerId, extraQty, at: atIso,
          });
          if (ep && ep.amount !== null && ep.amount > 0) {
            const convEp = convertCurrency(ep.amount, ep.currency, `出库续件费 ${o.orderNo}`);
            extraBaseLines.push({
              feeType: 'OUTBOUND_EXTRA_PICK',
              amount: convEp.amount,
              card: ep.card,
              quantity: extraQty,
              unit: 'pcs',
              unitPrice: round4(convEp.amount / extraQty),
              description: `${LABEL.OUTBOUND_EXTRA_PICK}（续件 ${extraQty} 件）`,
            });
          }
        }

        // P0-2 & PRD-306: BYOA (customer-owned carrier account) OR Semi-Managed Platform-Provided
        // label (e.g. Temu / TikTok Shop / SHEIN official PDF/ZPL label) — exempt warehouse
        // SHIPPING, FUEL_SURCHARGE & ODA_REMOTE; bill handling + packaging + optional PLATFORM_LABEL_PRINT_FEE.
        const orderLabels = Array.isArray((o as any).labels) ? ((o as any).labels as Array<any>) : [];
        const isPlatformProvidedLabel = orderLabels.some(
          (lb) => (lb.status === 'ACTIVE' || !lb.status) && lb.source === 'PLATFORM_PROVIDED',
        );
        const isByoaCustomerCarrier =
          isPlatformProvidedLabel ||
          orderLabels.some(
            (lb) =>
              (lb.status === 'ACTIVE' || !lb.status) &&
              lb.carrierAccount?.ownerType === 'CUSTOMER',
          );

        if (isPlatformProvidedLabel) {
          try {
            const lblFee = await this.tryQuoteScaled({
              customerId,
              type: 'EXTRA',
              itemCode: 'PLATFORM_LABEL_PRINT_FEE',
              tierBasis: 'NONE',
              at: atIso,
              weightForScale: 1,
              qtyForScale: Math.max(1, o.boxes?.length || 1),
            });
            if (lblFee.amount !== null && lblFee.amount > 0) {
              const convLbl = convertCurrency(lblFee.amount, lblFee.currency, `平台面单贴标费 ${o.orderNo}`);
              if (convLbl.amount > 0) {
                const boxCnt = Math.max(1, o.boxes?.length || 1);
                extraBaseLines.push({
                  feeType: 'PLATFORM_LABEL_PRINT_FEE',
                  amount: convLbl.amount,
                  card: lblFee.card,
                  quantity: boxCnt,
                  unit: 'label',
                  unitPrice: round4(convLbl.amount / boxCnt),
                  description: `${LABEL.PLATFORM_LABEL_PRINT_FEE}（${boxCnt} 张）`,
                });
              }
            }
          } catch {
            // Optional fee: skip silently if not configured
          }
        }

        if (!isByoaCustomerCarrier) {
          if (!o.recipientZip) {
            bump('出库单缺少收件邮编，无法匹配运费分区', obSource);
          } else {
            const origin = resolveOrigin(o.warehouse);
            if (o.multiPackage && o.boxes && o.boxes.length > 1) {
              let boxFreightSum = 0;
              let allBoxesPriced = true;
              for (let idx = 0; idx < o.boxes.length; idx++) {
                const b = o.boxes[idx];
                const boxWeight = this.boxChargeableWeight(b, dimPolicy);
                if (boxWeight <= 0) {
                  bump('出库单多箱包裹缺少重量，无法按箱计费', obSource);
                  allBoxesPriced = false;
                  break;
                }
                const f = await this.tryQuoteScaled({
                  customerId, type: 'SHIPPING', carrier: o.carrier ?? undefined,
                  origin, destination: o.recipientZip, tierBasis: 'WEIGHT_KG',
                  value: boxWeight, at: atIso, weightForScale: boxWeight, qtyForScale: 1,
                });
                if (f.amount === null) {
                  bump(`基础运费无法计价（多箱第 ${idx + 1} 箱）：${f.reason}`, obSource);
                  allBoxesPriced = false;
                  break;
                }
                const convBox = convertCurrency(f.amount, f.currency, `基础运费 ${o.orderNo}`);
                boxFreightSum += convBox.amount;
                freightCard ??= f.card;
              }
              if (allBoxesPriced) freight = round2(boxFreightSum);
            } else {
              const f = await this.tryQuoteScaled({
                customerId, type: 'SHIPPING', carrier: o.carrier ?? undefined,
                origin, destination: o.recipientZip, tierBasis: 'WEIGHT_KG',
                value: weight, at: atIso, weightForScale: weight, qtyForScale: totalPieces,
              });
              if (f.amount === null) {
                bump(`基础运费无法计价：${f.reason}`, obSource);
              } else {
                const convF = convertCurrency(f.amount, f.currency, `基础运费 ${o.orderNo}`);
                freight = convF.amount;
                freightCard = f.card;
              }
            }
          }
        }
      }

      // An order that priced nothing has no taxable base; skip assembly so it
      // does not raise a tax-review flag on top of its UNPRICED line.
      if (freight === null && !handling && extraBaseLines.length === 0) continue;

      const orderLabelsAfter = Array.isArray((o as any).labels) ? ((o as any).labels as Array<any>) : [];
      const isByoaCustomerCarrier = orderLabelsAfter.some(
        (lb) =>
          (lb.status === 'ACTIVE' || !lb.status) &&
          lb.carrierAccount?.ownerType === 'CUSTOMER',
      );

      const dest = normalizeDestination(o.recipientCountry, o.recipientProvince);
      const originCountry = parseWarehouseAddress(o.warehouse?.address).countryCode;
      const extraSurcharges: SurchargeDef[] = [];
      const skipSurchargeCodes = new Set<string>();

      if (!isByoaCustomerCarrier) {
        // P0-1: Live carrier FuelSurchargeRate lookup at order shippedAt (supersedes PASS_THROUGH FUEL).
        if (freight !== null && freight > 0) {
          const liveFuel = resolveFuelRateForOrder(o.carrier, o.shippedAt);
          if (liveFuel) {
            extraSurcharges.push({
              code: 'FUEL_SURCHARGE',
              name: `燃油附加费 (${liveFuel.ratePct}%)`,
              calcType: 'PERCENT_OF_BASE',
              value: liveFuel.ratePct,
              taxable: true,
            });
            skipSurchargeCodes.add('FUEL');
          }
        }

        // P0-1: ODA remote area surcharge auto-wiring.
        if ((o as any).isOdaRemote) {
          const oda = resolveOdaForOrder(dest.countryCode, o.recipientZip, o.carrier);
          const rawOdaAmt = oda?.surchargeAmount != null ? Number(oda.surchargeAmount) : 0;
          if (rawOdaAmt > 0 && oda) {
            const convOda = convertCurrency(rawOdaAmt, oda.currency, `ODA偏远费 ${o.orderNo}`);
            extraSurcharges.push({
              code: 'ODA_REMOTE',
              name: `偏远地区附加费 (${oda.postalPrefix})`,
              calcType: 'FLAT',
              value: convOda.amount,
              taxable: true,
            });
          } else {
            bump('偏远地区订单（ODA）未配置附加费金额，待人工核价');
          }
        }
      }

      pricedOrders.push({
        order: o,
        weight,
        totalPieces,
        dimDivisor: weightInfo.dimDivisor,
        dimExempted: weightInfo.dimExempted,
        handling,
        extraBaseLines,
        freight,
        freightCard,
        isByoaCustomerCarrier,
        extraSurcharges,
        skipSurchargeCodes,
        dest,
        originCountry,
      });
    }

    // P0-1: Allocate bill-level PASS_THROUGH actuals proportionally across eligible outbound
    // orders by base freight so SUM(order shares) === actual.amount (strictly 1×, never N×).
    const passThroughActualsByOrder = new Map<string, ActualCost[]>();
    const actualMap = new Map(actuals.map((a) => [a.code.toUpperCase(), a]));
    const passThroughDefs = preparedSurcharges.filter((ps) => ps.def.calcType === 'PASS_THROUGH');
    for (const ps of passThroughDefs) {
      const codeKey = ps.def.code.toUpperCase();
      const supplied = actualMap.get(codeKey);
      if (!supplied) continue;
      const eligible = pricedOrders.filter(
        (po) =>
          !(ps.appliesTo === 'SHIPPING' && po.isByoaCustomerCarrier) &&
          (ps.appliesTo === 'ALL' || ps.appliesTo === 'SHIPPING' || ps.appliesTo === 'HANDLING') &&
          (!ps.carrier || ps.carrier === po.order.carrier) &&
          !po.skipSurchargeCodes.has(codeKey),
      );
      if (eligible.length === 0) continue;
      const totalFreightWeight = eligible.reduce((s, po) => s + Math.max(0, po.freight ?? 0), 0);
      let remaining = round2(supplied.amount);
      for (let i = 0; i < eligible.length; i++) {
        const po = eligible[i];
        const share =
          i === eligible.length - 1
            ? round2(remaining)
            : totalFreightWeight > 0
              ? round2((supplied.amount * Math.max(0, po.freight ?? 0)) / totalFreightWeight)
              : round2(supplied.amount / eligible.length);
        remaining = round2(remaining - share);
        const list = passThroughActualsByOrder.get(po.order.id) ?? [];
        list.push({ code: ps.def.code, amount: Math.max(0, share) });
        passThroughActualsByOrder.set(po.order.id, list);
      }
    }

    for (const po of pricedOrders) {
      const o = po.order;
      const eventActuals = passThroughActualsByOrder.get(o.id) ?? [];
      const dims = extractOrderDimensionsCm(o as any);
      const orderItems = Array.isArray((o as any).items) ? ((o as any).items as Array<any>) : [];
      const hasHazmat = orderItems.some((it) => Boolean(it.product?.isHazardous));
      const hasBattery = orderItems.some((it) => {
        const cfg = String(it.product?.batteryConfig ?? '').trim();
        return Boolean(cfg && cfg !== '不含电池' && cfg.toUpperCase() !== 'NONE');
      });
      const actualKg =
        (o as any).packageActualWeight != null ? Number((o as any).packageActualWeight) : po.weight;
      const surchargeContext: SurchargeOrderContext = {
        longestSideCm: dims.longestSideCm,
        girthCm: dims.girthCm,
        actualKg: actualKg > 0 ? actualKg : null,
        billableKg: po.weight > 0 ? po.weight : null,
        hasHazmat,
        hasBattery,
        isResidential: String((o as any).addressType ?? '').toUpperCase() === 'RESIDENTIAL',
        isOdaRemote: Boolean((o as any).isOdaRemote),
        eventDate: o.shippedAt ?? null,
        timezone: this.resolveEventTz(o.warehouse),
        countryCode: po.dest.countryCode ?? o.recipientCountry ?? null,
        carrier: o.carrier ?? null,
        storageType: 'DROPSHIP',
        parcelCount: dims.parcelCount,
        totalPieces: po.totalPieces,
      };
      await fold({
        freight: po.freight,
        freightCard: po.freightCard,
        handling: po.handling,
        extraBaseLines: po.extraBaseLines,
        extraSurcharges: po.extraSurcharges,
        skipSurchargeCodes: po.skipSurchargeCodes,
        eventActuals,
        surchargeContext,
        originCountry: po.originCountry,
        dest: po.dest,
        carrier: o.carrier ?? null,
        appliesTo: po.isByoaCustomerCarrier ? ['HANDLING'] : ['SHIPPING', 'HANDLING'],
        source: {
          sourceType: 'OUTBOUND_ORDER',
          sourceId: o.id,
          sourceNo: o.orderNo,
          eventDate: o.shippedAt ?? null,
          quantity: round4(po.weight),
          unit: 'kg',
          unitPrice: po.handling ? round4(po.handling.amount) : null,
          meta: {
            trackingNo: o.trackingNo ?? null,
            carrier: o.carrier ?? null,
            weightKg: round4(po.weight),
            totalPieces: po.totalPieces,
            dimDivisor: po.dimDivisor,
            dimExempted: po.dimExempted,
            isByoaCustomerCarrier: po.isByoaCustomerCarrier,
            isOdaRemote: Boolean((o as any).isOdaRemote),
            recipientZip: o.recipientZip ?? null,
            recipientProvince: o.recipientProvince ?? null,
            recipientCountry: o.recipientCountry ?? null,
            warehouseCode: o.warehouse?.code ?? null,
          },
        },
      });
    }

    // ─── Inbound: handling (+ tax at the warehouse's province) ────────
    const receipts = rawReceipts.filter(
      (r) => localPeriodOf(r.completedAt ?? r.updatedAt, this.resolveEventTz(r.warehouse)) === period,
    );

    const inboundDimPolicy = await getDimPolicy(null);
    for (const r of receipts) {
      const weight = r.items.reduce((s, i) => {
        const qty = Number(i.receivedQty ?? 0);
        if (qty <= 0) return s;
        const unitActual = Number(i.product.weight ?? 0);
        const unitL = Number((i.product as any).length ?? 0);
        const unitW = Number((i.product as any).width ?? 0);
        const unitH = Number((i.product as any).height ?? 0);
        const unitChargeable =
          unitL > 0 && unitW > 0 && unitH > 0
            ? computeChargeableWeight({
                actualWeightKg: unitActual,
                lengthCm: unitL,
                widthCm: unitW,
                heightCm: unitH,
                dimDivisor: inboundDimPolicy.dimDivisor,
                dimExemptionRatio: inboundDimPolicy.dimExemptionRatio,
              }).chargeableWeightKg
            : unitActual;
        return s + unitChargeable * qty;
      }, 0);
      const totalInboundQty = r.items.reduce((s, i) => s + Number(i.receivedQty ?? 0), 0);
      const totalOverReceivedQty = r.items.reduce(
        (s, i) => s + Number((i as any).overReceivedQty ?? 0),
        0,
      );
      const arrivalType = ((r as any).arrivalType || 'PARCEL').trim().toUpperCase();
      const palletCount = Number((r as any).palletCount ?? 0);
      const cartonCount = Number((r as any).cartonCount ?? 0);
      const distinctSkuCount = new Set(
        r.items.filter((i) => Number(i.receivedQty ?? 0) > 0).map((i: any) => i.productId ?? i.product?.id ?? i.id),
      ).size;

      // PRD-303: Prefer arrival-mode pricing (PER_CONTAINER / PER_PALLET / PER_CARTON) when configured
      // on customer/default FULFILLMENT/EXTRA cards; otherwise fall back seamlessly to legacy WEIGHT_KG.
      let inboundFeeType = r.storageType === 'FBA' ? 'FBA_INBOUND_HANDLING' : 'INBOUND_HANDLING';
      let inboundUnit = 'kg';
      let inboundQtyForDetail = round4(weight);
      let q: { amount: number | null; card?: string; currency?: string; reason?: string } | null = null;

      const preferredArrivalCode =
        ARRIVAL_TYPE_FEE_CODE[arrivalType] ?? (cartonCount > 0 && arrivalType === 'PARCEL' ? 'INBOUND_CARTON' : null);
      if (preferredArrivalCode) {
        const arrivalScale =
          preferredArrivalCode === 'INBOUND_PALLET'
            ? Math.max(1, palletCount || 1)
            : preferredArrivalCode === 'INBOUND_CARTON'
              ? Math.max(1, cartonCount || 1)
              : 1;
        const arrivalQuote = await this.tryQuoteScaled({
          customerId,
          type: 'FULFILLMENT',
          itemCode: preferredArrivalCode,
          tierBasis: 'NONE',
          at: atIso,
          weightForScale: Math.max(1, weight),
          qtyForScale: arrivalScale,
        });
        if (arrivalQuote.amount !== null) {
          q = arrivalQuote;
          inboundFeeType = preferredArrivalCode;
          inboundUnit =
            preferredArrivalCode === 'INBOUND_PALLET'
              ? 'pallet'
              : preferredArrivalCode === 'INBOUND_CARTON'
                ? 'carton'
                : 'container';
          inboundQtyForDetail = arrivalScale;
        }
      }

      if (!q) {
        if (weight <= 0) {
          bump('入库单商品未登记重量，无法按重量档计费', {
            sourceType: 'RECEIVING_ORDER',
            sourceId: r.id,
            sourceNo: r.receivingNo,
            eventDate: r.completedAt ?? r.updatedAt,
          });
          continue;
        }
        q = await this.tryQuoteScaled({
          customerId, type: 'FULFILLMENT', itemCode: inboundFeeType,
          tierBasis: 'WEIGHT_KG', value: weight, at: atIso,
          weightForScale: weight, qtyForScale: totalInboundQty || 1,
        });
      }
      if (q.amount === null) {
        bump(`入库操作费无法计价：${q.reason}`, {
          sourceType: 'RECEIVING_ORDER',
          sourceId: r.id,
          sourceNo: r.receivingNo,
          eventDate: r.completedAt ?? r.updatedAt,
        });
        continue;
      }
      const convIn = convertCurrency(q.amount, q.currency, `入库操作费 ${r.receivingNo}`);

      // P1-2 & PRD-303: Optional Over-Receipt Counting Fee + Container SKU-Mix Surcharge.
      const extraInboundLines: Array<{
        feeType: string;
        amount: number;
        card?: string;
        quantity?: number;
        unit?: string;
        unitPrice?: number;
        description?: string;
      }> = [];
      if (arrivalType.startsWith('CONTAINER_') && distinctSkuCount > 1) {
        try {
          const skuMixQ = await this.tryQuoteScaled({
            customerId,
            type: 'EXTRA',
            itemCode: 'CONTAINER_SKU_MIX',
            tierBasis: 'QUANTITY',
            value: distinctSkuCount,
            at: atIso,
            weightForScale: 1,
            qtyForScale: distinctSkuCount,
          });
          if (skuMixQ.amount !== null && skuMixQ.amount > 0) {
            const convMix = convertCurrency(skuMixQ.amount, skuMixQ.currency, `混 SKU 拆柜分拣费 ${r.receivingNo}`);
            if (convMix.amount > 0) {
              extraInboundLines.push({
                feeType: 'CONTAINER_SKU_MIX',
                amount: convMix.amount,
                card: skuMixQ.card,
                quantity: distinctSkuCount,
                unit: 'sku',
                unitPrice: round4(convMix.amount / distinctSkuCount),
                description: `${LABEL.CONTAINER_SKU_MIX}（${distinctSkuCount} 个 SKU）`,
              });
            }
          }
        } catch {
          // Optional fee: skip silently if not configured
        }
      }
      if (totalOverReceivedQty > 0) {
        try {
          const ovQ = await this.tryQuoteScaled({
            customerId,
            type: 'EXTRA',
            itemCode: 'OVER_RECEIPT_COUNT',
            tierBasis: 'NONE',
            at: atIso,
            weightForScale: 1,
            qtyForScale: totalOverReceivedQty,
          });
          if (ovQ.amount !== null && ovQ.amount > 0) {
            const convOv = convertCurrency(ovQ.amount, ovQ.currency, `入库超收清点费 ${r.receivingNo}`);
            if (convOv.amount > 0) {
              extraInboundLines.push({
                feeType: 'OVER_RECEIPT_COUNT',
                amount: convOv.amount,
                card: ovQ.card,
                quantity: totalOverReceivedQty,
                unit: 'pcs',
                unitPrice: round4(convOv.amount / totalOverReceivedQty),
                description: `${LABEL.OVER_RECEIPT_COUNT}（超收 ${totalOverReceivedQty} 件）`,
              });
            }
          }
        } catch {
          // Optional fee: skip silently if customer/default EXTRA card has no OVER_RECEIPT_COUNT item
        }
      }

      const rxDest = parseWarehouseAddress(r.warehouse?.address);
      await fold({
        freight: null,
        handling: { feeType: inboundFeeType, amount: convIn.amount, card: q.card },
        extraBaseLines: extraInboundLines,
        eventActuals: [],
        originCountry: rxDest.countryCode,
        dest: rxDest,
        carrier: null,
        appliesTo: ['HANDLING'],
        source: {
          sourceType: 'RECEIVING_ORDER',
          sourceId: r.id,
          sourceNo: r.receivingNo,
          eventDate: r.completedAt ?? r.updatedAt,
          quantity: inboundQtyForDetail,
          unit: inboundUnit,
          unitPrice: round4(convIn.amount),
          meta: {
            weightKg: round4(weight),
            arrivalType,
            ...(palletCount > 0 ? { palletCount } : {}),
            ...(cartonCount > 0 ? { cartonCount } : {}),
            ...(distinctSkuCount > 0 ? { distinctSkuCount } : {}),
            storageType: r.storageType ?? null,
            ...(totalOverReceivedQty > 0 ? { overReceivedQty: totalOverReceivedQty } : {}),
          },
        },
      });
    }

    // ─── Returns: RETURN_RECEIVE handling (+ tax at warehouse province) ──
    const returns = rawReturns.filter(
      (r) => r.completedAt && localPeriodOf(r.completedAt, this.resolveEventTz(r.warehouse)) === period,
    );

    for (const ret of returns) {
      const explicitWeight = Number(ret.totalWeightKg ?? 0);
      const itemWeight = ret.items.reduce(
        (s, i) => s + Number(i.product?.weight ?? 0) * (i.receivedQty ?? 0),
        0,
      );
      const totalRetQty = ret.items.reduce((s, i) => s + Number(i.receivedQty ?? 0), 0);
      const weight = explicitWeight > 0 ? explicitWeight : itemWeight;
      const retSource = { sourceType: 'RETURN_ORDER', sourceId: ret.id, sourceNo: ret.returnNo, eventDate: ret.completedAt };
      if (weight <= 0) {
        bump('退货单未登记重量，无法按重量档计费', retSource);
        continue;
      }
      const q = await this.tryQuoteScaled({
        customerId,
        type: 'EXTRA',
        itemCode: 'RETURN_RECEIVE',
        tierBasis: 'WEIGHT_KG',
        value: weight,
        at: atIso,
        weightForScale: weight,
        qtyForScale: totalRetQty || 1,
      });
      if (q.amount === null) {
        bump(`退货回仓处理费无法计价：${q.reason}`, retSource);
        continue;
      }
      const convRet = convertCurrency(q.amount, q.currency, `退货回仓处理费 ${ret.returnNo}`);

      const retDest = parseWarehouseAddress(ret.warehouse?.address);
      await fold({
        freight: null,
        handling: { feeType: 'RETURN_RECEIVE', amount: convRet.amount, card: q.card },
        eventActuals: [],
        originCountry: retDest.countryCode,
        dest: retDest,
        carrier: null,
        appliesTo: ['HANDLING'],
        source: {
          sourceType: 'RETURN_ORDER',
          sourceId: ret.id,
          sourceNo: ret.returnNo,
          eventDate: ret.completedAt ?? null,
          quantity: round4(weight),
          unit: 'kg',
          unitPrice: round4(convRet.amount),
          meta: { weightKg: round4(weight), originalOrderNo: ret.originalOrderNo ?? null },
        },
      });
    }

    // ─── Phase 2: Packaging material consumptions (+ tax at warehouse province) ─
    const packagingConsumptions = rawPackaging.filter(
      (p) => localPeriodOf(p.consumedAt, this.resolveEventTz(p.warehouse)) === period,
    );
    for (const pkg of packagingConsumptions) {
      const rawAmt = round2(Number(pkg.totalAmount ?? 0));
      if (rawAmt <= 0) continue;
      const convPkg = convertCurrency(rawAmt, pkg.currency, `包材耗材 ${pkg.orderNo ?? pkg.id}`);
      const amount = convPkg.amount;
      const pkgDest = parseWarehouseAddress(pkg.warehouse?.address);
      await fold({
        freight: null,
        handling: { feeType: 'PACKAGING_MATERIAL', amount, card: '包材实耗单价' },
        eventActuals: [],
        originCountry: pkgDest.countryCode,
        dest: pkgDest,
        carrier: null,
        appliesTo: ['HANDLING'],
        source: {
          sourceType: 'PACKAGING_CONSUMPTION',
          sourceId: pkg.id,
          sourceNo: pkg.orderNo ?? pkg.material?.code ?? null,
          eventDate: pkg.consumedAt ?? null,
          quantity: Number(pkg.qty ?? 1),
          unit: 'pcs',
          unitPrice: round4(Number(pkg.unitPriceSnapshot ?? amount) * convPkg.fxRate),
          description: pkg.material?.name ? `包材耗材：${pkg.material.name}` : LABEL.PACKAGING_MATERIAL,
          meta: {
            materialCode: pkg.material?.code ?? null,
            materialName: pkg.material?.name ?? null,
            orderNo: pkg.orderNo ?? null,
            ...(convPkg.converted ? { sourceCurrency: convPkg.sourceCurrency, fxRate: convPkg.fxRate } : {}),
          },
        },
      });
    }

    // ─── Phase 3: FBA VAS & Manual Charges (+ tax at warehouse province) ─
    const fbaCharges = rawFbaCharges.filter(
      (f) => localPeriodOf(f.chargedAt, this.resolveEventTz(f.warehouse)) === period,
    );
    for (const fc of fbaCharges) {
      const rawAmt = round2(Number(fc.totalAmount ?? 0));
      if (rawAmt <= 0) continue;
      const convFba = convertCurrency(rawAmt, fc.currency, `FBA增值费 ${fc.refNo}`);
      const amount = convFba.amount;
      const fcDest = parseWarehouseAddress(fc.warehouse?.address);
      await fold({
        freight: null,
        handling: { feeType: 'FBA_VAS_FEE', amount, card: 'FBA增值/手工价目' },
        eventActuals: [],
        originCountry: fcDest.countryCode,
        dest: fcDest,
        carrier: null,
        appliesTo: ['HANDLING'],
        source: {
          sourceType: 'FBA_CHARGE',
          sourceId: fc.id,
          sourceNo: fc.refNo ?? null,
          eventDate: fc.chargedAt ?? null,
          quantity: Number(fc.qty ?? 1),
          unit: 'pcs',
          unitPrice: round4(Number(fc.unitPriceSnapshot ?? amount) * convFba.fxRate),
          description: fc.feeName || LABEL.FBA_VAS_FEE,
          meta: {
            feeRuleCode: fc.feeRuleCode ?? null,
            feeName: fc.feeName ?? null,
            ...(convFba.converted ? { sourceCurrency: convFba.sourceCurrency, fxRate: convFba.fxRate } : {}),
          },
        },
      });
    }

    // ─── P1-1: VAS Work Order Billable Fees (+ tax at warehouse province) ─
    const vasOrders = (rawVasOrders as any[]).filter(
      (v) => v.completedAt && localPeriodOf(v.completedAt, this.resolveEventTz(v.warehouse)) === period,
    );
    for (const vas of vasOrders) {
      const vasDest = parseWarehouseAddress(vas.warehouse?.address);
      const billableFees = Array.isArray(vas.feeItems)
        ? (vas.feeItems as any[]).filter((fi) => fi.billable !== false && Number(fi.amount ?? 0) > 0)
        : [];
      for (const fi of billableFees) {
        const rawAmt = round2(Number(fi.amount ?? 0));
        if (rawAmt <= 0) continue;
        const convVas = convertCurrency(rawAmt, vas.currency, `VAS增值工单 ${vas.vasNo}`);
        const amount = convVas.amount;
        await fold({
          freight: null,
          handling: { feeType: 'VAS_WORK_ORDER_FEE', amount, card: `VAS增值工单 (${vas.vasType})` },
          eventActuals: [],
          originCountry: vasDest.countryCode,
          dest: vasDest,
          carrier: null,
          appliesTo: ['HANDLING'],
          source: {
            sourceType: 'VAS_WORK_ORDER',
            sourceId: `${vas.id}:${fi.id}`,
            sourceNo: vas.vasNo,
            eventDate: vas.completedAt ?? null,
            quantity: Number(fi.qty ?? 1),
            unit: 'pcs',
            unitPrice: round4(Number(fi.unitPrice ?? amount) * convVas.fxRate),
            description: `${vas.vasNo} · ${fi.feeName || LABEL.VAS_WORK_ORDER_FEE}`,
            meta: {
              vasWorkOrderId: vas.id,
              vasNo: vas.vasNo,
              vasType: vas.vasType,
              itemCode: fi.itemCode,
              feeName: fi.feeName,
              laborMinutes: vas.laborMinutes ?? 0,
              ...(convVas.converted ? { sourceCurrency: convVas.sourceCurrency, fxRate: convVas.fxRate } : {}),
            },
          },
        });
      }
    }

    // ─── Phase 4: Manual Receivables / Credit Memos ──────────────────
    const manualCharges = (rawManualCharges as any[]).filter(
      (m) => localPeriodOf(m.chargeDate, this.resolveEventTz(m.warehouse)) === period,
    );
    const includedManualChargeIds: string[] = [];
    for (const mc of manualCharges) {
      const rawAmt = round2(Number(mc.amount ?? 0));
      if (rawAmt === 0) continue;
      const convMc = convertCurrency(rawAmt, mc.currency, `手工应收 ${mc.chargeNo ?? mc.id}`);
      const amount = convMc.amount;
      includedManualChargeIds.push(mc.id);
      const isClawback = mc.chargeType === 'CARRIER_CLAWBACK';
      const mcFeeType = isClawback ? 'CARRIER_CLAWBACK' : 'MANUAL_RECEIVABLE';
      const mcCardLabel = isClawback ? '尾程账单核销追补' : '手工应收台账';
      if (mc.taxable) {
        const mcDest = parseWarehouseAddress(mc.warehouse?.address);
        if (!mcDest.countryCode || !mcDest.jurisdiction) {
          bump(`应税手工费 ${mc.chargeNo ?? mc.id} 缺少仓库结构化地址，无法自动计税，需人工核定`);
        }
        await fold({
          freight: null,
          handling: { feeType: mcFeeType, amount, card: mcCardLabel },
          eventActuals: [],
          originCountry: mcDest.countryCode,
          dest: mcDest,
          carrier: null,
          appliesTo: ['HANDLING'],
          source: {
            sourceType: 'MANUAL_CHARGE',
            sourceId: mc.id,
            sourceNo: mc.chargeNo ?? null,
            eventDate: mc.chargeDate ?? null,
            quantity: 1,
            unit: 'charge',
            unitPrice: round4(amount),
            description: mc.description || LABEL[mcFeeType],
            meta: {
              chargeType: mc.chargeType ?? null,
              taxable: true,
              unresolvedWarehouseTax: !mcDest.countryCode || !mcDest.jurisdiction,
              ...(convMc.converted ? { sourceCurrency: convMc.sourceCurrency, fxRate: convMc.fxRate } : {}),
            },
          },
        });
      } else {
        addBase(mcFeeType, amount, `${mcCardLabel}（免税）`);
        chargeDetails.push({
          sourceType: 'MANUAL_CHARGE',
          sourceId: mc.id,
          sourceNo: mc.chargeNo ?? null,
          feeType: mcFeeType,
          kind: 'BASE',
          description: mc.description || '手工应收台账（免税）',
          eventDate: mc.chargeDate ?? null,
          quantity: 1,
          unit: 'charge',
          unitPrice: round4(amount),
          amount: round2(amount),
          currency: billCurrency,
          meta: {
            chargeType: mc.chargeType ?? null,
            taxable: false,
            ...(convMc.converted ? { sourceCurrency: convMc.sourceCurrency, fxRate: convMc.fxRate } : {}),
          } as Prisma.InputJsonValue,
        });
      }
    }

    // ─── PRD-303: Transit Orders (中转集运单) & Pickup Orders (上门揽收单) ───
    const transitOrders = (rawTransitOrders as any[]).filter(
      (t) => t.updatedAt && localPeriodOf(t.updatedAt, this.resolveEventTz(t.warehouse)) === period,
    );
    for (const t of transitOrders) {
      const boxCount = Array.isArray(t.boxes) ? t.boxes.length : 0;
      const boxWeight = (t.boxes ?? []).reduce(
        (s: number, b: any) => s + Number(b.chargeWeight ?? b.actualWeight ?? 0),
        0,
      );
      const itemWeight = (t.items ?? []).reduce(
        (s: number, it: any) => s + Number(it.product?.weight ?? 0) * Number(it.actualQty || it.expectedQty || 0),
        0,
      );
      const transitWeight = round4(boxWeight > 0 ? boxWeight : itemWeight);
      let tq =
        transitWeight > 0
          ? await this.tryQuoteScaled({
              customerId,
              type: 'FULFILLMENT',
              itemCode: 'TRANSIT_HANDLING',
              tierBasis: 'WEIGHT_KG',
              value: transitWeight,
              at: atIso,
              weightForScale: transitWeight,
              qtyForScale: Math.max(1, boxCount || 1),
            })
          : { amount: null, reason: '缺少重量' };
      if (tq.amount === null) {
        tq = await this.tryQuoteScaled({
          customerId,
          type: 'FULFILLMENT',
          itemCode: 'TRANSIT_HANDLING',
          tierBasis: 'NONE',
          at: atIso,
          weightForScale: Math.max(1, transitWeight),
          qtyForScale: Math.max(1, boxCount || 1),
        });
      }
      if (tq.amount === null) {
        bump(`中转集运操作费无法计价：${tq.reason ?? '未配置 TRANSIT_HANDLING 价卡'}`, {
          sourceType: 'TRANSIT_ORDER',
          sourceId: t.id,
          sourceNo: t.orderNo,
          eventDate: t.updatedAt ?? null,
        });
        continue;
      }
      const convTr = convertCurrency(tq.amount, tq.currency, `中转操作费 ${t.orderNo}`);
      const trDest = parseWarehouseAddress(t.warehouse?.address);
      await fold({
        freight: null,
        handling: { feeType: 'TRANSIT_HANDLING', amount: convTr.amount, card: tq.card },
        eventActuals: [],
        originCountry: trDest.countryCode,
        dest: trDest,
        carrier: null,
        appliesTo: ['HANDLING'],
        source: {
          sourceType: 'TRANSIT_ORDER',
          sourceId: t.id,
          sourceNo: t.orderNo,
          eventDate: t.updatedAt ?? null,
          quantity: boxCount > 0 ? boxCount : Math.max(1, transitWeight),
          unit: boxCount > 0 ? 'box' : 'kg',
          unitPrice: round4(convTr.amount),
          description: `${LABEL.TRANSIT_HANDLING}（${t.orderNo}，${boxCount} 箱 / ${transitWeight} kg）`,
          meta: {
            boxCount,
            weightKg: transitWeight,
            ...(convTr.converted ? { sourceCurrency: convTr.sourceCurrency, fxRate: convTr.fxRate } : {}),
          },
        },
      });
    }

    const pickupOrders = (rawPickupOrders as any[]).filter(
      (p) => p.updatedAt && localPeriodOf(p.updatedAt, this.resolveEventTz(p.warehouse)) === period,
    );
    for (const p of pickupOrders) {
      const boxes = Math.max(1, Number(p.expectedBoxes ?? 1));
      let pq = await this.tryQuoteScaled({
        customerId,
        type: 'EXTRA',
        itemCode: 'PICKUP_FEE',
        tierBasis: 'NONE',
        at: atIso,
        weightForScale: 1,
        qtyForScale: boxes,
      });
      if (pq.amount === null) {
        pq = await this.tryQuoteScaled({
          customerId,
          type: 'FULFILLMENT',
          itemCode: 'PICKUP_FEE',
          tierBasis: 'NONE',
          at: atIso,
          weightForScale: 1,
          qtyForScale: boxes,
        });
      }
      if (pq.amount === null) {
        bump(`上门揽收费无法计价：${pq.reason ?? '未配置 PICKUP_FEE 价卡'}`, {
          sourceType: 'PICKUP_ORDER',
          sourceId: p.id,
          sourceNo: p.pickupNo,
          eventDate: p.updatedAt ?? null,
        });
        continue;
      }
      const convPu = convertCurrency(pq.amount, pq.currency, `上门揽收费 ${p.pickupNo}`);
      const puDest = parseWarehouseAddress(p.warehouse?.address);
      await fold({
        freight: null,
        handling: { feeType: 'PICKUP_FEE', amount: convPu.amount, card: pq.card },
        eventActuals: [],
        originCountry: puDest.countryCode,
        dest: puDest,
        carrier: null,
        appliesTo: ['HANDLING'],
        source: {
          sourceType: 'PICKUP_ORDER',
          sourceId: p.id,
          sourceNo: p.pickupNo,
          eventDate: p.updatedAt ?? null,
          quantity: boxes,
          unit: 'box',
          unitPrice: round4(convPu.amount / boxes),
          description: `${LABEL.PICKUP_FEE}（${p.pickupNo}，${boxes} 箱）`,
          meta: {
            expectedBoxes: boxes,
            pickupAddress: p.pickupAddress ?? null,
            ...(convPu.converted ? { sourceCurrency: convPu.sourceCurrency, fxRate: convPu.fxRate } : {}),
          },
        },
      });
    }

    // ─── Storage: CBM·day by age band, from the daily snapshots ───────
    const freeStorageDays =
      (customerProfile as any)?.freeStorageDays !== undefined &&
      (customerProfile as any)?.freeStorageDays !== null &&
      Number((customerProfile as any).freeStorageDays) > 0
        ? Math.trunc(Number((customerProfile as any).freeStorageDays))
        : 0;
    const storage = await this.storageCharges(
      customerId,
      utcFrom,
      utcTo,
      atIso,
      bump,
      new Date(),
      freeStorageDays,
    );
    for (const g of storage.groups) {
      const convSt = convertCurrency(g.amount, g.currency, `仓储费 ${g.warehouseCode ?? g.warehouseId}`);
      const stDest = parseWarehouseAddress(g.warehouseAddress);
      await fold({
        freight: null,
        handling: { feeType: g.feeType, amount: convSt.amount, card: g.card },
        eventActuals: [],
        originCountry: stDest.countryCode,
        dest: stDest,
        carrier: null,
        appliesTo: ['STORAGE'],
        source: {
          sourceType: 'STORAGE_SNAPSHOT',
          sourceId: `${g.warehouseId}:${period}:${g.feeType}`,
          sourceNo: `${g.warehouseCode ?? g.warehouseId}/${period}`,
          eventDate: utcTo,
          quantity: round4(g.cbmDays),
          unit: 'CBM·day',
          unitPrice: g.cbmDays > 0 ? round4(convSt.amount / g.cbmDays) : 0,
          description: `${LABEL[g.feeType] ?? g.feeType}（${g.warehouseCode ?? g.warehouseId}，${round4(g.cbmDays)} CBM·天）`,
          meta: {
            warehouseId: g.warehouseId,
            warehouseCode: g.warehouseCode ?? null,
            cbmDays: round4(g.cbmDays),
            period,
            ...(convSt.converted ? { sourceCurrency: convSt.sourceCurrency, fxRate: convSt.fxRate } : {}),
          },
        },
      });
    }
    const storageGapsOpen = storage.gapDays.length > 0 && !confirmed.has('STORAGE_GAPS_ACCEPTED');
    const storageOpen = storageGapsOpen || storage.pendingDays.length > 0;

    // ─── PRD-303: Customer Minimum Monthly Charge Shortfall (月最低消费补差) ─
    const minMonthlyCharge =
      (customerProfile as any)?.minMonthlyCharge !== undefined &&
      (customerProfile as any)?.minMonthlyCharge !== null
        ? round2(Number((customerProfile as any).minMonthlyCharge))
        : 0;
    const hasBillableActivity =
      base.size > 0 ||
      sur.size > 0 ||
      orders.length > 0 ||
      receipts.length > 0 ||
      returns.length > 0 ||
      transitOrders.length > 0 ||
      pickupOrders.length > 0 ||
      storage.groups.length > 0;
    if (minMonthlyCharge > 0 && hasBillableActivity) {
      const currentPreTaxTotal = round2(
        [...base.values()].reduce((s, b) => s + b.total, 0) +
          [...sur.values()].reduce((s, b) => s + b.total, 0),
      );
      const shortfall = round2(minMonthlyCharge - currentPreTaxTotal);
      if (shortfall > 0) {
        const primaryWhAddress =
          storage.groups[0]?.warehouseAddress ??
          orders[0]?.warehouse?.address ??
          receipts[0]?.warehouse?.address ??
          transitOrders[0]?.warehouse?.address ??
          pickupOrders[0]?.warehouse?.address ??
          null;
        const minDest = parseWarehouseAddress(primaryWhAddress);
        if (minDest.countryCode && minDest.jurisdiction) {
          await fold({
            freight: null,
            handling: { feeType: 'MIN_MONTHLY_SHORTFALL', amount: shortfall, card: '合同月最低消费保底' },
            eventActuals: [],
            originCountry: minDest.countryCode,
            dest: minDest,
            carrier: null,
            appliesTo: ['HANDLING'],
            source: {
              sourceType: 'CONTRACT_MINIMUM',
              sourceId: `${customerId}:${period}:MIN_MONTHLY`,
              sourceNo: `${period}/MIN-FLOOR`,
              eventDate: utcTo,
              quantity: 1,
              unit: 'month',
              unitPrice: shortfall,
              description: `${LABEL.MIN_MONTHLY_SHORTFALL}（合同保底 ${minMonthlyCharge} ${billCurrency} − 实际发生 ${currentPreTaxTotal} ${billCurrency}）`,
              meta: { minMonthlyCharge, currentPreTaxTotal, shortfall },
            },
          });
        } else {
          addBase('MIN_MONTHLY_SHORTFALL', shortfall, '合同月最低消费保底');
          chargeDetails.push({
            sourceType: 'CONTRACT_MINIMUM',
            sourceId: `${customerId}:${period}:MIN_MONTHLY`,
            sourceNo: `${period}/MIN-FLOOR`,
            feeType: 'MIN_MONTHLY_SHORTFALL',
            kind: 'BASE',
            description: `${LABEL.MIN_MONTHLY_SHORTFALL}（合同保底 ${minMonthlyCharge} ${billCurrency} − 实际发生 ${currentPreTaxTotal} ${billCurrency}）`,
            eventDate: utcTo,
            quantity: 1,
            unit: 'month',
            unitPrice: shortfall,
            amount: shortfall,
            currency: billCurrency,
            meta: { minMonthlyCharge, currentPreTaxTotal, shortfall } as Prisma.InputJsonValue,
          });
        }
      }
    }

    // ─── Assemble the lines ───────────────────────────────────────────
    const lines: Line[] = [];

    for (const [feeType, b] of base) {
      const cbmDays = storage.cbmDays.get(feeType);
      if (cbmDays !== undefined) {
        lines.push({
          feeType,
          description:
            `${LABEL[feeType] ?? feeType} · ${round4(cbmDays)} CBM·天 · ` +
            `按价卡「${b.card ?? '—'}」按库龄分档逐日计价（单价为均价）`,
          qty: round4(cbmDays),
          unitPrice: cbmDays > 0 ? round4(b.total / cbmDays) : 0,
          totalAmount: round2(b.total),
          kind: 'BASE', isProvisional: storageOpen,
        });
        continue;
      }
      lines.push({
        feeType,
        // unitPrice is an AVERAGE: each event was priced on its own weight band,
        // so there is no single unit price. The total is exact; this column is a
        // convenience and says so.
        description:
          `${LABEL[feeType] ?? feeType} · ${b.qty} 笔 · 按价卡「${b.card ?? '—'}」逐笔计价（单价为均价）`,
        qty: b.qty, unitPrice: round2(b.total / b.qty), totalAmount: round2(b.total),
        kind: 'BASE', isProvisional: false,
      });
    }

    for (const [code, b] of sur) {
      const pending = b.pending > 0;
      lines.push({
        feeType: code,
        description: pending
          ? `${b.name} · ${b.qty} 笔 · 实报实销，待录入承运商账单`
          : `${b.name} · ${b.qty} 笔${b.calcType === 'PASS_THROUGH' ? ' · 按承运商账单实报实销' : ''}`,
        qty: b.qty, unitPrice: pending ? 0 : round2(b.total / b.qty), totalAmount: round2(b.total),
        kind: 'SURCHARGE', isProvisional: pending,
      });
    }

    for (const [code, t] of tax) {
      const review = t.taxType === 'EXPORT' && !confirmed.has('EXPORT_ZERO_RATED');
      lines.push({
        feeType: code,
        description: `销售税 ${t.taxType} ${t.rate}%（${t.jurisdiction}）· ${t.qty} 笔 · 计税基数 ${round2(t.basis)}` +
          (t.taxType === 'EXPORT' ? ' · 出口零税率' : ''),
        qty: t.qty, unitPrice: round2(t.basis), totalAmount: round2(t.total),
        kind: 'TAX', isProvisional: review,
      });
    }

    const unpricedWaived = confirmed.has('UNPRICED_WAIVED');
    for (const [reason, count] of unpriced) {
      warnings.push(`${reason}（${count} 笔）`);
      lines.push({
        feeType: 'UNPRICED', description: `待人工核价：${reason}`,
        qty: count, unitPrice: 0, totalAmount: 0, kind: 'UNPRICED', isProvisional: !unpricedWaived,
      });
    }

    // ─── Review flags → warnings + provisional ────────────────────────
    const pendingConfirmations: ConfirmationCode[] = [];
    if (unpriced.size > 0) {
      const unpricedTotalCount = [...unpriced.values()].reduce((s, c) => s + c, 0);
      if (unpricedWaived) {
        warnings.push(`未定价账单项已由财务显式豁免确认（共 ${unpricedTotalCount} 笔）`);
      } else {
        pendingConfirmations.push('UNPRICED_WAIVED');
      }
    }
    for (const code of pendingCodes) {
      const s = sur.get(code)!;
      warnings.push(`${s.name}（${code}）为实报实销，尚未收到承运商账单，未计入合计（${s.pending} 笔）`);
    }
    if (exportReview > 0) {
      if (confirmed.has('EXPORT_ZERO_RATED')) warnings.push(`出口零税率已人工确认（${exportReview} 笔）`);
      else { warnings.push(`出口零税率，待人工复核（${exportReview} 笔）`); pendingConfirmations.push('EXPORT_ZERO_RATED'); }
    }
    if (unresolvedReview > 0) {
      if (confirmed.has('TAX_REVIEW_ACCEPTED')) warnings.push(`目的地无法识别、按未计税处理已人工确认（${unresolvedReview} 笔）`);
      else { warnings.push(`目的地省份/国家无法识别，该单未计税（${unresolvedReview} 笔）`); pendingConfirmations.push('TAX_REVIEW_ACCEPTED'); }
    }
    warnings.push(...storage.notes);
    const blockers: string[] = [];
    if (storage.gapDays.length) {
      const days = `${storage.gapDays.length} 天：${storage.gapDays.join('、')}`;
      if (storageGapsOpen) {
        warnings.push(`仓储费缺少库存快照的日期未计入，待人工确认（${days}）`);
        pendingConfirmations.push('STORAGE_GAPS_ACCEPTED');
      } else {
        warnings.push(`仓储费缺少库存快照的日期未计入，已人工确认（${days}）`);
      }
    }
    if (storage.pendingDays.length) {
      const msg =
        `仓储费尚未计完：${storage.pendingDays[0]} 至 ${storage.pendingDays[storage.pendingDays.length - 1]} ` +
        `的库存快照还未产生（${storage.pendingDays.length} 天），账期结束后再 finalize`;
      warnings.push(msg);
      blockers.push(msg);
    }

    // Reconcile per-bucket rounding residuals onto the last detail row of each
    // non-UNPRICED bucket so SUM(BillChargeDetail.amount) === CustomerBill.amount
    // holds identically to the cent.
    for (const line of lines) {
      if (line.kind === 'UNPRICED') continue;
      const bucketDetails = chargeDetails.filter(
        (d) => d.kind === line.kind && d.feeType === line.feeType,
      );
      if (bucketDetails.length === 0) continue;
      const detailSum = round2(bucketDetails.reduce((s, d) => s + d.amount, 0));
      const diff = round2(line.totalAmount - detailSum);
      if (diff !== 0) {
        const last = bucketDetails[bucketDetails.length - 1];
        last.amount = round2(last.amount + diff);
        const prevMeta = (last.meta && typeof last.meta === 'object' && !Array.isArray(last.meta)
          ? last.meta
          : {}) as Record<string, unknown>;
        last.meta = { ...prevMeta, roundingAdjustment: diff } as Prisma.InputJsonValue;
      }
    }

    const total = round2(lines.reduce((s, l) => s + l.totalAmount, 0));
    const isProvisional =
      pendingCodes.size > 0 || pendingConfirmations.length > 0 || blockers.length > 0;

    return {
      lines, chargeDetails, unpricedDetails, total, warnings, isProvisional,
      pendingCodes: [...pendingCodes], pendingConfirmations, blockers,
      sourceEvents: {
        outboundOrders: orders.length,
        receivingOrders: receipts.length,
        returnOrders: returns.length,
        transitOrders: transitOrders.length,
        pickupOrders: pickupOrders.length,
      },
      includedManualChargeIds,
      billedFreezeOrderIds,
    };
  }

  /**
   * Storage for one customer-month, from the daily snapshots.
   *
   *   groups       one priced total per (warehouse, service line) — the taxable supply
   *   cbmDays      volume·days behind each fee type, for the line's quantity
   *   gapDays      past days inside the covered range with no snapshot
   *   pendingDays  today or later: their snapshot does not exist yet
   *   notes        warnings to print as they are
   *
   * A customer who provably held nothing all month gets no storage section at all,
   * so a missed snapshot does not hold up the bill of someone it cannot affect.
   */
  private async storageCharges(
    customerId: string,
    from: Date,
    to: Date,
    atIso: string,
    bump: (reason: string, detail?: { sourceType: string; sourceId?: string | null; sourceNo?: string | null; eventDate?: Date | null }) => void,
    now: Date = new Date(),
    freeStorageDays: number = 0,
  ) {
    const out = {
      groups: [] as Array<{
        warehouseId: string;
        warehouseCode: string | null;
        feeType: string;
        amount: number;
        cbmDays: number;
        card?: string;
        currency?: string;
        warehouseAddress: string | null;
      }>,
      cbmDays: new Map<string, number>(),
      gapDays: [] as string[],
      pendingDays: [] as string[],
      notes: [] as string[],
    };

    const first = await this.prisma.inventorySnapshotRun.findFirst({ orderBy: { snapshotDate: 'asc' } });
    if (!first || first.snapshotDate >= to) {
      out.notes.push(
        '仓储费未计入：本账期早于逐日库存快照的启用日' +
        `${first ? `（${isoDay(first.snapshotDate)}）` : ''}，当时的在库体积无法追溯。`,
      );
      return out;
    }
    const coveredFrom = first.snapshotDate > from ? first.snapshotDate : from;

    const [rows, lpnRows, moved, lastBefore] = await Promise.all([
      this.prisma.inventoryDailySnapshot.findMany({
        where: { customerId, snapshotDate: { gte: from, lt: to } },
      }),
      (this.prisma as any).lpnDailySnapshot?.findMany
        ? (this.prisma as any).lpnDailySnapshot.findMany({
            where: { customerId, snapshotDate: { gte: from, lt: to } },
          })
        : Promise.resolve([]),
      this.prisma.inventoryTransaction.count({ where: { customerId, createdAt: { gte: from, lt: to } } }),
      this.prisma.inventorySnapshotRun.findFirst({
        where: { snapshotDate: { lt: from } }, orderBy: { snapshotDate: 'desc' },
      }),
    ]);
    const carriedIn = lastBefore
      ? await this.prisma.inventoryDailySnapshot.count({ where: { customerId, snapshotDate: lastBefore.snapshotDate } })
      : 0;
    if (!rows.length && !(lpnRows as any[]).length && !moved && !carriedIn) return out;

    if (coveredFrom > from) {
      out.notes.push(`仓储费自 ${isoDay(coveredFrom)} 起计：此前没有库存快照，无法追溯。`);
    }

    const runs = await this.prisma.inventorySnapshotRun.findMany({
      where: { snapshotDate: { gte: coveredFrom, lt: to } }, select: { snapshotDate: true },
    });
    const taken = new Set(runs.map((r) => isoDay(r.snapshotDate)));
    // Use the same SNAPSHOT_TIMEZONE local calendar day as StorageSnapshotService.take()
    // so late-evening billing in negative-UTC zones (e.g. America/Toronto) does not
    // misclassify the local current day as a missed historical gapDay.
    const today = localDayUtc(now, resolveSnapshotTimezone());
    for (let d = coveredFrom; d < to; d = addDays(d, 1)) {
      if (taken.has(isoDay(d))) continue;
      (d >= today ? out.pendingDays : out.gapDays).push(isoDay(d));
    }

    // One quote per age band, not per lot-day: the quote reports the band it hit.
    // The band's unit price is used as is — a minimum fee per lot per day would
    // not be a floor on anything a customer recognises, and the storage cards carry none.
    type Band = {
      lo: number;
      hi: number;
      unitPrice: number | null;
      chargeUnit?: string;
      card?: string;
      currency?: string;
      peakMonths: Set<number>;
      peakMultiplier: number;
      reason: string;
    };
    const bands = new Map<string, Band[]>();
    const priceFor = async (type: StorageType, age: number): Promise<Band> => {
      const known = (bands.get(type) ?? []).find((b) => age >= b.lo && age < b.hi);
      if (known) return known;
      let band: Band;
      try {
        const q: any = await this.rateCards.quote({
          customerId, type: 'STORAGE', itemCode: STORAGE_ITEM_CODE[type],
          tierBasis: 'STORAGE_DAYS', value: age, quantity: 1, at: atIso,
        } as any);
        band = {
          lo: q.rangeStart === null ? 0 : Number(q.rangeStart),
          hi: q.rangeEnd === null ? Infinity : Number(q.rangeEnd),
          unitPrice: q.quoteOnRequest || q.unitPrice === null ? null : q.unitPrice,
          chargeUnit: q.chargeUnit,
          card: q.rateCardName,
          currency: q.currency,
          peakMonths: parsePeakSeasonMonths(q.peakSeasonMonths),
          peakMultiplier:
            q.peakMultiplier !== null && q.peakMultiplier !== undefined && Number(q.peakMultiplier) > 1
              ? Number(q.peakMultiplier)
              : 1,
          reason: '该库龄区间为面议价',
        };
      } catch (e: any) {
        band = {
          lo: age,
          hi: age + 1,
          unitPrice: null,
          peakMonths: new Set<number>(),
          peakMultiplier: 1,
          reason: e?.message ?? '未知错误',
        };
      }
      bands.set(type, [...(bands.get(type) ?? []), band]);
      return band;
    };

    const groups = new Map<string, { warehouseId: string; feeType: string; amount: number; cbmDays: number; card?: string; currency?: string }>();
    let freeStorageExemptDays = 0;
    let peakSeasonAppliedDays = 0;
    for (const r of rows) {
      if (r.storageType !== 'DROPSHIP' && r.storageType !== 'FBA') {
        bump('在库库存未标注业务线（一件代发 / FBA转运），无法确定仓储费率', {
          sourceType: 'STORAGE_SNAPSHOT',
          sourceId: r.id,
          sourceNo: r.inventoryId,
          eventDate: r.snapshotDate,
        });
        continue;
      }
      if (r.volumeCbm === null) {
        bump('在库商品未登记尺寸，无法计算仓储体积', {
          sourceType: 'STORAGE_SNAPSHOT',
          sourceId: r.id,
          sourceNo: r.inventoryId,
          eventDate: r.snapshotDate,
        });
        continue;
      }
      if (freeStorageDays > 0 && r.ageDays <= freeStorageDays) {
        freeStorageExemptDays += 1;
        continue;
      }
      const band = await priceFor(r.storageType, r.ageDays);
      if (band.unitPrice === null) {
        bump(`仓储费无法计价：${band.reason}`, {
          sourceType: 'STORAGE_SNAPSHOT',
          sourceId: r.id,
          sourceNo: r.inventoryId,
          eventDate: r.snapshotDate,
        });
        continue;
      }
      const feeType = STORAGE_ITEM_CODE[r.storageType];
      const key = `${r.warehouseId}/${feeType}`;
      const g = groups.get(key) ?? { warehouseId: r.warehouseId, feeType, amount: 0, cbmDays: 0, card: band.card, currency: band.currency };
      const cbm = Number(r.volumeCbm);
      const snapMonth = r.snapshotDate instanceof Date ? r.snapshotDate.getUTCMonth() + 1 : new Date(r.snapshotDate).getUTCMonth() + 1;
      const effMult = band.peakMultiplier > 1 && band.peakMonths.has(snapMonth) ? band.peakMultiplier : 1;
      if (effMult > 1) peakSeasonAppliedDays += 1;
      const billableVolume =
        band.chargeUnit === 'PER_CUFT_DAY' || band.chargeUnit === 'PER_CUFT'
          ? cbmToCuft(cbm)
          : cbm;
      g.amount += band.unitPrice * effMult * billableVolume;
      g.cbmDays += cbm;
      groups.set(key, g);
    }
    if (freeStorageExemptDays > 0) {
      out.notes.push(`已应用客户入库免租期（前 ${freeStorageDays} 天免仓租），共免计 ${freeStorageExemptDays} 条库存日快照。`);
    }
    if (peakSeasonAppliedDays > 0) {
      out.notes.push(`已应用旺季仓租乘数，共覆盖 ${peakSeasonAppliedDays} 条旺季库存日快照。`);
    }

    // P1-2: Bill FBA / transit LPN container daily snapshots (prefer PER_PALLET_DAY card, else fallback to CBM·day)
    const palletBandCache = new Map<number, { unitPrice: number | null; card?: string; currency?: string }>();
    const tryQuotePalletDay = async (age: number) => {
      if (palletBandCache.has(age)) return palletBandCache.get(age)!;
      try {
        const q = await this.rateCards.quote({
          customerId,
          type: 'STORAGE',
          itemCode: 'STORAGE_PALLET_FBA',
          tierBasis: 'STORAGE_DAYS',
          value: age,
          quantity: 1,
          at: atIso,
        } as any);
        const res = {
          unitPrice: q.quoteOnRequest || q.unitPrice === null ? null : q.unitPrice,
          card: q.rateCardName,
          currency: q.currency,
        };
        palletBandCache.set(age, res);
        return res;
      } catch {
        const miss = { unitPrice: null };
        palletBandCache.set(age, miss);
        return miss;
      }
    };

    for (const lr of lpnRows as any[]) {
      const age = Math.max(1, Number(lr.ageDays ?? 1));
      const cbm = Number(lr.volumeCbm ?? 0);
      if (lr.containerType === 'PALLET') {
        const pal = await tryQuotePalletDay(age);
        if (pal.unitPrice !== null) {
          const feeType = 'STORAGE_PALLET_FBA';
          const key = `${lr.warehouseId}/${feeType}`;
          const g = groups.get(key) ?? {
            warehouseId: lr.warehouseId,
            feeType,
            amount: 0,
            cbmDays: 0,
            card: pal.card,
            currency: pal.currency,
          };
          g.amount += pal.unitPrice; // 1 pallet-day
          g.cbmDays += 1;
          groups.set(key, g);
          continue;
        }
      }
      const stType: StorageType = lr.storageType === 'DROPSHIP' ? 'DROPSHIP' : 'FBA';
      const band = await priceFor(stType, age);
      if (band.unitPrice === null) {
        bump(`FBA 容器仓储费无法计价：${band.reason}`);
        continue;
      }
      const feeType = STORAGE_ITEM_CODE[stType];
      const key = `${lr.warehouseId}/${feeType}`;
      const g = groups.get(key) ?? {
        warehouseId: lr.warehouseId,
        feeType,
        amount: 0,
        cbmDays: 0,
        card: band.card,
        currency: band.currency,
      };
      g.amount += band.unitPrice * Math.max(0.0001, cbm);
      g.cbmDays += Math.max(0.0001, cbm);
      groups.set(key, g);
    }

    const warehouses = await this.prisma.warehouse.findMany({
      where: { id: { in: [...groups.values()].map((g) => g.warehouseId) } },
      select: { id: true, code: true, address: true },
    });
    const whMap = new Map(warehouses.map((w) => [w.id, w]));
    for (const g of groups.values()) {
      const wh = whMap.get(g.warehouseId);
      out.groups.push({
        warehouseId: g.warehouseId,
        warehouseCode: wh?.code ?? null,
        feeType: g.feeType,
        amount: round2(g.amount),
        cbmDays: g.cbmDays,
        card: g.card,
        currency: g.currency,
        warehouseAddress: wh?.address ?? null,
      });
      out.cbmDays.set(g.feeType, (out.cbmDays.get(g.feeType) ?? 0) + g.cbmDays);
    }
    return out;
  }

  // ─── helpers ────────────────────────────────────────────────────────

  private resolveEventTz(wh?: { timezone?: string | null } | null): string {
    const fallback = (process.env.BILLING_TIMEZONE ?? 'UTC').trim() || 'UTC';
    return wh?.timezone && wh.timezone !== 'UTC' ? wh.timezone : fallback;
  }

  private periodBounds(period: string) {
    const [y, m] = period.split('-').map(Number);
    const { from, to } = this.window(period);
    const utcFrom = new Date(Date.UTC(y, m - 1, 1));
    const utcTo = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1));
    // Envelope covering UTC-12 .. UTC+14 around the calendar month before per-warehouse filtering.
    const queryFrom = new Date(Math.min(from.getTime(), utcFrom.getTime()) - 14 * 3600_000);
    const queryTo = new Date(Math.max(to.getTime(), utcTo.getTime()) + 14 * 3600_000);
    return { from, to, utcFrom, utcTo, queryFrom, queryTo };
  }

  private window(period: string) {
    const [y, m] = period.split('-').map(Number);
    const tz = (process.env.BILLING_TIMEZONE ?? 'UTC').trim() || 'UTC';
    const from = zonedMidnightToUtc(y, m, 1, tz);
    const to = zonedMidnightToUtc(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1, tz);
    return { from, to };
  }

  /**
   * Apply `delta` to the customer's balance and report the balance on either side.
   * The arithmetic runs in the database (balance = balance + delta) so concurrent
   * movements queue on the row lock; writing a total computed from an earlier read
   * lets each of them overwrite the others.
   */
  private async moveBalance(tx: Prisma.TransactionClient, customerId: string, delta: number) {
    if (delta === 0) {
      const customer = await tx.customer.findUniqueOrThrow({ where: { id: customerId } });
      const balance = Number(customer.balance);
      return { before: balance, after: balance };
    }
    const customer = await tx.customer.update({
      where: { id: customerId },
      data: { balance: { increment: delta } },
    });
    return { before: Number(customer.balance.minus(delta)), after: Number(customer.balance) };
  }

  private async getOrThrow(id: string) {
    const bill = await this.prisma.customerBill.findUnique({ where: { id } });
    if (!bill) throw new NotFoundException('账单不存在');
    return bill;
  }

  /**
   * Sequential per period: BILL-YYYYMM-NNNN.
   *
   * Derived from the highest EXISTING number for the period rather than from a
   * row count — a count regenerates a used number as soon as any middle bill is
   * deleted. Same bug class as receivingNo/taskNo/exceptionNo (report v4.28).
   */
  private async nextBillNo(tx: any, period: string): Promise<string> {
    const prefix = `BILL-${period.replace('-', '')}-`;
    const last = await tx.customerBill.findFirst({
      where: { billNo: { startsWith: prefix } },
      orderBy: { billNo: 'desc' },
      select: { billNo: true },
    });
    return nextDocNo(prefix, last?.billNo ?? null);
  }

  /**
   * P0-1: Configurable DIM weight calculation (Customer.customDimDivisor -> RateCard.dimDivisor -> 5000,
   * with optional dimExemptionRatio). Falls back to packageBillingWeight when no explicit dimensions exist.
   */
  private chargeableWeight(
    o: {
      packageBillingWeight: any; packageActualWeight: any; totalWeightKg: any;
      packageLength: any; packageWidth: any; packageHeight: any;
    },
    dimPolicy: { dimDivisor: number; dimExemptionRatio: number | null } = {
      dimDivisor: VOLUMETRIC_DIVISOR,
      dimExemptionRatio: null,
    },
  ) {
    const actual = Number(o.packageActualWeight ?? 0) || Number(o.totalWeightKg ?? 0);
    const l = Number(o.packageLength ?? 0);
    const w = Number(o.packageWidth ?? 0);
    const h = Number(o.packageHeight ?? 0);
    if (l > 0 && w > 0 && h > 0) {
      return computeChargeableWeight({
        actualWeightKg: actual,
        lengthCm: l,
        widthCm: w,
        heightCm: h,
        dimDivisor: dimPolicy.dimDivisor,
        dimExemptionRatio: dimPolicy.dimExemptionRatio,
      });
    }
    const billing = Number(o.packageBillingWeight ?? 0);
    if (billing > 0) {
      return {
        actualWeightKg: actual,
        volumetricWeightKg: 0,
        chargeableWeightKg: billing,
        basis: 'ACTUAL' as const,
        dimDivisor: dimPolicy.dimDivisor,
        dimExempted: false,
      };
    }
    return computeChargeableWeight({
      actualWeightKg: actual,
      dimDivisor: dimPolicy.dimDivisor,
      dimExemptionRatio: dimPolicy.dimExemptionRatio,
    });
  }

  private boxChargeableWeight(
    b: { length?: any; width?: any; height?: any; actualWeight?: any; chargeWeight?: any },
    dimPolicy: { dimDivisor: number; dimExemptionRatio: number | null },
  ): number {
    const actual = Number(b.actualWeight ?? 0);
    const l = Number(b.length ?? 0);
    const w = Number(b.width ?? 0);
    const h = Number(b.height ?? 0);
    if (l > 0 && w > 0 && h > 0) {
      return computeChargeableWeight({
        actualWeightKg: actual,
        lengthCm: l,
        widthCm: w,
        heightCm: h,
        dimDivisor: dimPolicy.dimDivisor,
        dimExemptionRatio: dimPolicy.dimExemptionRatio,
      }).chargeableWeightKg;
    }
    return Number(b.chargeWeight ?? b.actualWeight ?? 0);
  }

  /**
   * P0-1: Probe-then-scale quote helper.
   * Fixes the PER_KG / PER_ITEM quantity=1 bug: if the matched band prices PER_KG,
   * re-quotes with quantity=weightForScale; if PER_ITEM/PER_CARTON/PER_PALLET/PER_LABEL,
   * re-quotes with quantity=qtyForScale.
   */
  private async tryQuoteScaled(args: {
    customerId: string;
    type: string;
    carrier?: string;
    itemCode?: string;
    origin?: string;
    destination?: string;
    tierBasis?: string;
    value?: number;
    at: string;
    weightForScale: number;
    qtyForScale: number;
  }): Promise<{ amount: number | null; card?: string; currency?: string; chargeUnit?: string; reason: string }> {
    try {
      const baseDto = {
        customerId: args.customerId,
        type: args.type,
        carrier: args.carrier,
        itemCode: args.itemCode,
        origin: args.origin,
        destination: args.destination,
        tierBasis: args.tierBasis,
        value: args.value,
        at: args.at,
      };
      const tryAttempt = async (attemptDto: Record<string, unknown>) => {
        const probe = await this.rateCards.quote({ ...(attemptDto as any), quantity: 1 });
        if (probe.quoteOnRequest || probe.amount === null) {
          return { amount: null, card: probe.rateCardName, currency: probe.currency, chargeUnit: probe.chargeUnit, reason: '该区间为面议价' };
        }
        let finalQuote: Awaited<ReturnType<RateCardsService['quote']>> = probe;
        if (WEIGHT_SCALED_UNITS.has(probe.chargeUnit) && args.weightForScale > 0) {
          const scaledWeight =
            probe.chargeUnit === 'PER_LB'
              ? kgToLb(args.weightForScale)
              : probe.chargeUnit === 'PER_OZ'
                ? kgToOz(args.weightForScale)
                : args.weightForScale;
          if (scaledWeight > 0 && scaledWeight !== 1) {
            finalQuote = await this.rateCards.quote({ ...(attemptDto as any), quantity: scaledWeight });
          }
        } else if (QTY_SCALED_UNITS.has(probe.chargeUnit) && args.qtyForScale > 0 && args.qtyForScale !== 1) {
          finalQuote = await this.rateCards.quote({ ...(attemptDto as any), quantity: args.qtyForScale });
        }
        if (finalQuote.quoteOnRequest || finalQuote.amount === null) {
          return { amount: null, card: finalQuote.rateCardName, currency: finalQuote.currency, chargeUnit: finalQuote.chargeUnit, reason: '该区间为面议价' };
        }
        return {
          amount: finalQuote.amount,
          card: finalQuote.rateCardName,
          currency: finalQuote.currency,
          chargeUnit: finalQuote.chargeUnit,
          reason: '',
        };
      };

      try {
        return await tryAttempt(baseDto);
      } catch (primaryErr: any) {
        if (args.tierBasis === 'WEIGHT_KG' && typeof args.value === 'number' && args.value > 0) {
          const lb = kgToLb(args.value);
          const oz = kgToOz(args.value);
          const imperialAttempts: Array<{ tierBasis: string; value: number }> =
            lb < 1
              ? [
                  { tierBasis: 'WEIGHT_OZ', value: oz },
                  { tierBasis: 'WEIGHT_LB', value: lb },
                ]
              : [
                  { tierBasis: 'WEIGHT_LB', value: lb },
                  { tierBasis: 'WEIGHT_OZ', value: oz },
                ];
          for (const imp of imperialAttempts) {
            try {
              return await tryAttempt({ ...baseDto, tierBasis: imp.tierBasis, value: imp.value });
            } catch {
              // continue to next imperial tier basis
            }
          }
        }
        return { amount: null, reason: primaryErr?.message ?? '未知错误' };
      }
    } catch (e: any) {
      return { amount: null, reason: e?.message ?? '未知错误' };
    }
  }

  /** Optional multi-piece extra pick quote (OUTBOUND_EXTRA_PICK). Silently returns null when unconfigured. */
  private async tryQuoteOptionalExtraPick(args: {
    customerId: string;
    extraQty: number;
    at: string;
  }): Promise<{ amount: number | null; card?: string; currency?: string } | null> {
    try {
      const q = await this.rateCards.quote({
        customerId: args.customerId,
        type: 'FULFILLMENT',
        itemCode: 'OUTBOUND_EXTRA_PICK',
        value: args.extraQty,
        quantity: args.extraQty,
        at: args.at,
      });
      if (q.quoteOnRequest || q.amount === null) return null;
      return { amount: q.amount, card: q.rateCardName, currency: q.currency };
    } catch {
      return null;
    }
  }
}
