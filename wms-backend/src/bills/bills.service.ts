import {
  BadRequestException, ConflictException, Injectable, NotFoundException,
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
import { ActualDto, ConfirmationCode, ListBillsQueryDto } from './dto/bill.dto';
import {
  addDays,
  isoDay,
  localDayUtc,
  resolveSnapshotTimezone,
  STORAGE_ITEM_CODE,
  StorageType,
} from '../storage/storage-types';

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
const VOLUMETRIC_DIVISOR = 5000;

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
    | 'PACKAGING_CONSUMPTION'
    | 'FBA_CHARGE'
    | 'MANUAL_CHARGE'
    | 'STORAGE_SNAPSHOT';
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

type Computed = {
  lines: Line[];
  chargeDetails: ChargeDetailDraft[];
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
    packagingConsumptions?: number;
  };
  includedManualChargeIds: string[];
};

const LABEL: Record<string, string> = {
  OUTBOUND_HANDLING: '出库操作费',
  SHIPPING: '基础运费',
  INBOUND_HANDLING: '入库操作费',
  FBA_INBOUND_HANDLING: '入库操作费（FBA转运）',
  RETURN_RECEIVE: '退货回仓处理费',
  PACKAGING_MATERIAL: '包材耗材费',
  FBA_VAS_FEE: 'FBA 增值与手工费',
  MANUAL_RECEIVABLE: '手工应收/调账费',
  STORAGE_DROPSHIP: '仓储费（一件代发）',
  STORAGE_FBA: '仓储费（FBA转运）',
};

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

  async generateMonthlyBill(
    customerId: string,
    period: string,
    actuals: ActualDto[] = [],
    confirmations: ConfirmationCode[] = [],
    operatorId?: string,
  ) {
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
        total: Number(bill.amount),
      };
    }
    const c = await this.compute(bill.customerId, bill.period, actuals, confirmations, bill.id);
    return {
      isProvisional: c.isProvisional,
      pendingCodes: c.pendingCodes,
      pendingConfirmations: c.pendingConfirmations,
      blockers: c.blockers,
      total: c.total,
    };
  }

  async finalize(
    id: string,
    actuals: ActualDto[] = [],
    confirmations: ConfirmationCode[] = [],
    operatorId?: string,
  ) {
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
    const bump = (key: string) => unpriced.set(key, (unpriced.get(key) ?? 0) + 1);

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
    ] = await Promise.all([
        this.prisma.surcharge.findMany({
          where: {
            isActive: true,
            effectiveFrom: { lte: at },
            // HALF-OPEN windows [effectiveFrom, effectiveTo): effectiveTo is the first
            // instant the row NO LONGER applies. Exclusive here, and the period-end `at`
            // is the last instant of the month (23:59:59.999Z), so a row ending on the
            // month's last DAY covers it. An inclusive `gte` let the row's midnight
            // end-date fall short of the period-end instant — the NS 15→14 % boundary
            // bug the adversarial audit found (E4; see e4_billing_tax_additive.sql).
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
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
      ]);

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

    // Pre-normalize SurchargeDef objects once outside fold().
    const preparedSurcharges = surchargeRows.map((s) => ({
      appliesTo: s.appliesTo,
      carrier: s.carrier,
      def: {
        code: s.code,
        name: s.name,
        calcType: s.calcType as SurchargeCalcType,
        value: s.value === null ? null : Number(s.value),
        taxable: s.taxable,
        note: s.note,
      } satisfies SurchargeDef,
    }));

    /**
     * Run one event's priced lines through the charge assembler and fold the result
     * into the monthly buckets. `dest` decides the tax rows; `originCountry` (when
     * known) separates domestic supply from cross-border zero-rated exports.
     */
    const fold = (args: {
      freight: number | null; freightCard?: string;
      handling: { feeType: string; amount: number; card?: string } | null;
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
      const { freight, handling, dest, originCountry, source } = args;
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
      for (let i = 0; i < preparedSurcharges.length; i++) {
        const ps = preparedSurcharges[i];
        if (ps.appliesTo !== 'ALL' && !args.appliesTo.includes(ps.appliesTo as any)) continue;
        if (ps.carrier && ps.carrier !== args.carrier) continue;
        defs.push(ps.def);
      }

      const bd = assembleCharges({
        base: freight ?? 0,
        surcharges: defs,
        taxes,
        actuals,
        additionalTaxableBase: handling
          ? [{ code: handling.feeType, name: LABEL[handling.feeType] ?? handling.feeType, amount: handling.amount }]
          : [],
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
            meta: { ...baseMeta, pending: Boolean(l.pending), calcType: l.calcType ?? null } as Prisma.InputJsonValue,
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

    // ─── Outbound: handling + freight + surcharges + tax ──────────────
    const orders = rawOrders.filter(
      (o) => o.shippedAt && localPeriodOf(o.shippedAt, this.resolveEventTz(o.warehouse)) === period,
    );

    for (const o of orders) {
      const weight = this.chargeableWeight(o);
      let handling: { feeType: string; amount: number; card?: string } | null = null;
      let freight: number | null = null;
      let freightCard: string | undefined;

      if (weight <= 0) {
        bump('出库单缺少重量，无法按重量档计费');
      } else {
        const h = await this.tryQuote({
          customerId, type: 'FULFILLMENT', itemCode: 'OUTBOUND_HANDLING',
          tierBasis: 'WEIGHT_KG', value: weight, quantity: 1, at: atIso,
        });
        if (h.amount === null) bump(`出库操作费无法计价：${h.reason}`);
        else handling = { feeType: 'OUTBOUND_HANDLING', amount: h.amount, card: h.card };

        if (!o.recipientZip) {
          bump('出库单缺少收件邮编，无法匹配运费分区');
        } else {
          const origin = resolveOrigin(o.warehouse);
          if (o.multiPackage && o.boxes && o.boxes.length > 1) {
            let boxFreightSum = 0;
            let allBoxesPriced = true;
            for (let idx = 0; idx < o.boxes.length; idx++) {
              const b = o.boxes[idx];
              const boxWeight = Number(b.chargeWeight ?? b.actualWeight ?? 0);
              if (boxWeight <= 0) {
                bump('出库单多箱包裹缺少重量，无法按箱计费');
                allBoxesPriced = false;
                break;
              }
              const f = await this.tryQuote({
                customerId, type: 'SHIPPING', carrier: o.carrier ?? undefined,
                origin, destination: o.recipientZip, tierBasis: 'WEIGHT_KG',
                value: boxWeight, quantity: 1, at: atIso,
              });
              if (f.amount === null) {
                bump(`基础运费无法计价（多箱第 ${idx + 1} 箱）：${f.reason}`);
                allBoxesPriced = false;
                break;
              }
              boxFreightSum += f.amount;
              freightCard ??= f.card;
            }
            if (allBoxesPriced) freight = round2(boxFreightSum);
          } else {
            const f = await this.tryQuote({
              customerId, type: 'SHIPPING', carrier: o.carrier ?? undefined,
              origin, destination: o.recipientZip, tierBasis: 'WEIGHT_KG',
              value: weight, quantity: 1, at: atIso,
            });
            if (f.amount === null) bump(`基础运费无法计价：${f.reason}`);
            else { freight = f.amount; freightCard = f.card; }
          }
        }
      }

      // An order that priced nothing has no taxable base; skip assembly so it
      // does not raise a tax-review flag on top of its UNPRICED line.
      if (freight === null && !handling) continue;

      await fold({
        freight, freightCard, handling,
        originCountry: parseWarehouseAddress(o.warehouse?.address).countryCode,
        dest: normalizeDestination(o.recipientCountry, o.recipientProvince),
        carrier: o.carrier ?? null,
        appliesTo: ['SHIPPING', 'HANDLING'],
        source: {
          sourceType: 'OUTBOUND_ORDER',
          sourceId: o.id,
          sourceNo: o.orderNo,
          eventDate: o.shippedAt ?? null,
          quantity: round4(weight),
          unit: 'kg',
          unitPrice: handling ? round4(handling.amount) : null,
          meta: {
            trackingNo: o.trackingNo ?? null,
            carrier: o.carrier ?? null,
            weightKg: round4(weight),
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

    for (const r of receipts) {
      const weight = r.items.reduce(
        (s, i) => s + Number(i.product.weight ?? 0) * (i.receivedQty ?? 0), 0,
      );
      if (weight <= 0) {
        bump('入库单商品未登记重量，无法按重量档计费');
        continue;
      }
      const inboundFeeType = r.storageType === 'FBA' ? 'FBA_INBOUND_HANDLING' : 'INBOUND_HANDLING';
      const q = await this.tryQuote({
        customerId, type: 'FULFILLMENT', itemCode: inboundFeeType,
        tierBasis: 'WEIGHT_KG', value: weight, quantity: 1, at: atIso,
      });
      if (q.amount === null) { bump(`入库操作费无法计价：${q.reason}`); continue; }

      const rxDest = parseWarehouseAddress(r.warehouse?.address);
      await fold({
        freight: null,
        handling: { feeType: inboundFeeType, amount: q.amount, card: q.card },
        originCountry: rxDest.countryCode,
        dest: rxDest,
        carrier: null,
        appliesTo: ['HANDLING'],
        source: {
          sourceType: 'RECEIVING_ORDER',
          sourceId: r.id,
          sourceNo: r.receivingNo,
          eventDate: r.completedAt ?? r.updatedAt,
          quantity: round4(weight),
          unit: 'kg',
          unitPrice: round4(q.amount),
          meta: { weightKg: round4(weight), storageType: r.storageType ?? null },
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
      const weight = explicitWeight > 0 ? explicitWeight : itemWeight;
      if (weight <= 0) {
        bump('退货单未登记重量，无法按重量档计费');
        continue;
      }
      const q = await this.tryQuote({
        customerId,
        type: 'EXTRA',
        itemCode: 'RETURN_RECEIVE',
        tierBasis: 'WEIGHT_KG',
        value: weight,
        quantity: 1,
        at: atIso,
      });
      if (q.amount === null) {
        bump(`退货回仓处理费无法计价：${q.reason}`);
        continue;
      }

      const retDest = parseWarehouseAddress(ret.warehouse?.address);
      await fold({
        freight: null,
        handling: { feeType: 'RETURN_RECEIVE', amount: q.amount, card: q.card },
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
          unitPrice: round4(q.amount),
          meta: { weightKg: round4(weight), originalOrderNo: ret.originalOrderNo ?? null },
        },
      });
    }

    // ─── Phase 2: Packaging material consumptions (+ tax at warehouse province) ─
    const packagingConsumptions = rawPackaging.filter(
      (p) => localPeriodOf(p.consumedAt, this.resolveEventTz(p.warehouse)) === period,
    );
    for (const pkg of packagingConsumptions) {
      const amount = round2(Number(pkg.totalAmount ?? 0));
      if (amount <= 0) continue;
      const pkgDest = parseWarehouseAddress(pkg.warehouse?.address);
      await fold({
        freight: null,
        handling: { feeType: 'PACKAGING_MATERIAL', amount, card: '包材实耗单价' },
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
          unitPrice: round4(Number(pkg.unitPriceSnapshot ?? amount)),
          description: pkg.material?.name ? `包材耗材：${pkg.material.name}` : LABEL.PACKAGING_MATERIAL,
          meta: { materialCode: pkg.material?.code ?? null, materialName: pkg.material?.name ?? null, orderNo: pkg.orderNo ?? null },
        },
      });
    }

    // ─── Phase 3: FBA VAS & Manual Charges (+ tax at warehouse province) ─
    const fbaCharges = rawFbaCharges.filter(
      (f) => localPeriodOf(f.chargedAt, this.resolveEventTz(f.warehouse)) === period,
    );
    for (const fc of fbaCharges) {
      const amount = round2(Number(fc.totalAmount ?? 0));
      if (amount <= 0) continue;
      const fcDest = parseWarehouseAddress(fc.warehouse?.address);
      await fold({
        freight: null,
        handling: { feeType: 'FBA_VAS_FEE', amount, card: 'FBA增值/手工价目' },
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
          unitPrice: round4(Number(fc.unitPriceSnapshot ?? amount)),
          description: fc.feeName || LABEL.FBA_VAS_FEE,
          meta: { feeRuleCode: fc.feeRuleCode ?? null, feeName: fc.feeName ?? null },
        },
      });
    }

    // ─── Phase 4: Manual Receivables / Credit Memos ──────────────────
    const manualCharges = (rawManualCharges as any[]).filter(
      (m) => localPeriodOf(m.chargeDate, this.resolveEventTz(m.warehouse)) === period,
    );
    const includedManualChargeIds: string[] = [];
    for (const mc of manualCharges) {
      const amount = round2(Number(mc.amount ?? 0));
      if (amount === 0) continue;
      includedManualChargeIds.push(mc.id);
      if (mc.taxable) {
        const mcDest = parseWarehouseAddress(mc.warehouse?.address);
        if (!mcDest.countryCode || !mcDest.jurisdiction) {
          bump(`应税手工费 ${mc.chargeNo ?? mc.id} 缺少仓库结构化地址，无法自动计税，需人工核定`);
        }
        await fold({
          freight: null,
          handling: { feeType: 'MANUAL_RECEIVABLE', amount, card: '手工应收台账' },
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
            description: mc.description || LABEL.MANUAL_RECEIVABLE,
            meta: {
              chargeType: mc.chargeType ?? null,
              taxable: true,
              unresolvedWarehouseTax: !mcDest.countryCode || !mcDest.jurisdiction,
            },
          },
        });
      } else {
        addBase('MANUAL_RECEIVABLE', amount, '手工应收台账（免税）');
        chargeDetails.push({
          sourceType: 'MANUAL_CHARGE',
          sourceId: mc.id,
          sourceNo: mc.chargeNo ?? null,
          feeType: 'MANUAL_RECEIVABLE',
          kind: 'BASE',
          description: mc.description || '手工应收台账（免税）',
          eventDate: mc.chargeDate ?? null,
          quantity: 1,
          unit: 'charge',
          unitPrice: round4(amount),
          amount: round2(amount),
          currency: billCurrency,
          meta: { chargeType: mc.chargeType ?? null, taxable: false } as Prisma.InputJsonValue,
        });
      }
    }

    // ─── Storage: CBM·day by age band, from the daily snapshots ───────
    const storage = await this.storageCharges(customerId, utcFrom, utcTo, atIso, bump);
    for (const g of storage.groups) {
      const stDest = parseWarehouseAddress(g.warehouseAddress);
      await fold({
        freight: null,
        handling: { feeType: g.feeType, amount: g.amount, card: g.card },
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
          unitPrice: g.cbmDays > 0 ? round4(g.amount / g.cbmDays) : 0,
          description: `${LABEL[g.feeType] ?? g.feeType}（${g.warehouseCode ?? g.warehouseId}，${round4(g.cbmDays)} CBM·天）`,
          meta: { warehouseId: g.warehouseId, warehouseCode: g.warehouseCode ?? null, cbmDays: round4(g.cbmDays), period },
        },
      });
    }
    const storageGapsOpen = storage.gapDays.length > 0 && !confirmed.has('STORAGE_GAPS_ACCEPTED');
    const storageOpen = storageGapsOpen || storage.pendingDays.length > 0;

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

    for (const [reason, count] of unpriced) {
      warnings.push(`${reason}（${count} 笔）`);
      lines.push({
        feeType: 'UNPRICED', description: `待人工核价：${reason}`,
        qty: count, unitPrice: 0, totalAmount: 0, kind: 'UNPRICED', isProvisional: false,
      });
    }

    // ─── Review flags → warnings + provisional ────────────────────────
    const pendingConfirmations: ConfirmationCode[] = [];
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
      lines, chargeDetails, total, warnings, isProvisional,
      pendingCodes: [...pendingCodes], pendingConfirmations, blockers,
      sourceEvents: {
        outboundOrders: orders.length,
        receivingOrders: receipts.length,
        returnOrders: returns.length,
      },
      includedManualChargeIds,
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
    bump: (reason: string) => void,
    now: Date = new Date(),
  ) {
    const out = {
      groups: [] as Array<{
        warehouseId: string;
        warehouseCode: string | null;
        feeType: string;
        amount: number;
        cbmDays: number;
        card?: string;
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

    const [rows, moved, lastBefore] = await Promise.all([
      this.prisma.inventoryDailySnapshot.findMany({
        where: { customerId, snapshotDate: { gte: from, lt: to } },
      }),
      this.prisma.inventoryTransaction.count({ where: { customerId, createdAt: { gte: from, lt: to } } }),
      this.prisma.inventorySnapshotRun.findFirst({
        where: { snapshotDate: { lt: from } }, orderBy: { snapshotDate: 'desc' },
      }),
    ]);
    const carriedIn = lastBefore
      ? await this.prisma.inventoryDailySnapshot.count({ where: { customerId, snapshotDate: lastBefore.snapshotDate } })
      : 0;
    if (!rows.length && !moved && !carriedIn) return out;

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
    type Band = { lo: number; hi: number; unitPrice: number | null; card?: string; reason: string };
    const bands = new Map<string, Band[]>();
    const priceFor = async (type: StorageType, age: number): Promise<Band> => {
      const known = (bands.get(type) ?? []).find((b) => age >= b.lo && age < b.hi);
      if (known) return known;
      let band: Band;
      try {
        const q = await this.rateCards.quote({
          customerId, type: 'STORAGE', itemCode: STORAGE_ITEM_CODE[type],
          tierBasis: 'STORAGE_DAYS', value: age, quantity: 1, at: atIso,
        } as any);
        band = {
          lo: q.rangeStart === null ? 0 : Number(q.rangeStart),
          hi: q.rangeEnd === null ? Infinity : Number(q.rangeEnd),
          unitPrice: q.quoteOnRequest || q.unitPrice === null ? null : q.unitPrice,
          card: q.rateCardName, reason: '该库龄区间为面议价',
        };
      } catch (e: any) {
        band = { lo: age, hi: age + 1, unitPrice: null, reason: e?.message ?? '未知错误' };
      }
      bands.set(type, [...(bands.get(type) ?? []), band]);
      return band;
    };

    const groups = new Map<string, { warehouseId: string; feeType: string; amount: number; cbmDays: number; card?: string }>();
    for (const r of rows) {
      if (r.storageType !== 'DROPSHIP' && r.storageType !== 'FBA') {
        bump('在库库存未标注业务线（一件代发 / FBA转运），无法确定仓储费率');
        continue;
      }
      if (r.volumeCbm === null) {
        bump('在库商品未登记尺寸，无法计算仓储体积');
        continue;
      }
      const band = await priceFor(r.storageType, r.ageDays);
      if (band.unitPrice === null) {
        bump(`仓储费无法计价：${band.reason}`);
        continue;
      }
      const feeType = STORAGE_ITEM_CODE[r.storageType];
      const key = `${r.warehouseId}/${feeType}`;
      const g = groups.get(key) ?? { warehouseId: r.warehouseId, feeType, amount: 0, cbmDays: 0, card: band.card };
      const cbm = Number(r.volumeCbm);
      g.amount += band.unitPrice * cbm;
      g.cbmDays += cbm;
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

  /** max(actual, volumetric), preferring the figures packing actually recorded. */
  private chargeableWeight(o: {
    packageBillingWeight: any; packageActualWeight: any; totalWeightKg: any;
    packageLength: any; packageWidth: any; packageHeight: any;
  }): number {
    const billing = Number(o.packageBillingWeight ?? 0);
    if (billing > 0) return billing; // packing already settled it
    const actual = Number(o.packageActualWeight ?? 0) || Number(o.totalWeightKg ?? 0);
    const vol =
      (Number(o.packageLength ?? 0) * Number(o.packageWidth ?? 0) * Number(o.packageHeight ?? 0)) /
      VOLUMETRIC_DIVISOR;
    return Math.max(actual, vol);
  }

  /**
   * quote() but non-fatal: one unpriceable order must not abort a whole month's
   * bill, so the reason is returned and recorded as a line instead.
   */
  private async tryQuote(args: any): Promise<{ amount: number | null; card?: string; reason: string }> {
    try {
      const q = await this.rateCards.quote(args);
      if (q.quoteOnRequest || q.amount === null) {
        return { amount: null, card: q.rateCardName, reason: '该区间为面议价' };
      }
      return { amount: q.amount, card: q.rateCardName, reason: '' };
    } catch (e: any) {
      return { amount: null, reason: e?.message ?? '未知错误' };
    }
  }
}
