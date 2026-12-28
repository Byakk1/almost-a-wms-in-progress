import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RateCardsService } from '../rate-cards/rate-cards.service';
import { OperationLogService } from '../common/operation-log.service';
import { isUniqueViolation, nextDocNo } from '../common/doc-no';
import { assertTransition, BILL_TRANSITIONS } from '../common/state-machine';
import { cbmToCuft } from '../billing-charges/dim-weight';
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
  BILLABLE_OUTBOUND,
  BILLABLE_RECEIVING,
  type ChargeDetailDraft,
  type Computed,
  LABEL,
  type Line,
  type LineKind,
  localPeriodOf,
  parsePeakSeasonMonths,
  round2,
  round4,
  type UnpricedEventDetail,
} from './bills.constants';
import { BillsQuoteHelper } from './bills-quote.helper';
import { BillsChargeEngineService } from './bills-charge-engine.service';

export type { LineKind, UnpricedEventDetail };

@Injectable()
export class BillsService {
  private readonly quoteHelper: BillsQuoteHelper;
  private readonly chargeEngine: BillsChargeEngineService;

  constructor(
    private prisma: PrismaService,
    private rateCards: RateCardsService,
    private opLog: OperationLogService,
    @Optional() quoteHelper?: BillsQuoteHelper,
    @Optional() chargeEngine?: BillsChargeEngineService,
  ) {
    this.quoteHelper = quoteHelper ?? new BillsQuoteHelper(rateCards);
    this.chargeEngine = chargeEngine ?? new BillsChargeEngineService(prisma, rateCards, this.quoteHelper);
  }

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
          const termDays = Math.min(
            180,
            Math.max(0, Math.trunc(Number((customer as any).paymentTermDays ?? 15))),
          );

          const bill = await tx.customerBill.create({
            data: {
              billNo, customerId, period, currency, amount: c.total, status: 'unpaid',
              dueDate: new Date(to.getTime() + termDays * 24 * 60 * 60 * 1000),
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
      // between may have changed `amount`, `paidAmount` carries the amount already
      // settled on a `partially_paid` bill, and `creditedAmount` (PRD-407) carries
      // applied formal CreditNotes already credited back to Customer.balance so the
      // customer is never double-credited.
      const alreadyPaid = round2(Number(updated.paidAmount ?? 0));
      const alreadyCredited = round2(Number((updated as any).creditedAmount ?? 0));
      const billAmount = round2(Number(updated.amount));
      const targetPaid = round2(Math.max(0, billAmount - alreadyCredited));
      const amount = round2(Math.max(0, targetPaid - alreadyPaid));
      const currency = ((updated as { currency?: string }).currency || 'CAD').toUpperCase();

      const settled = await tx.customerBill.update({
        where: { id },
        data: { paidAmount: targetPaid },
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
              alreadyPaid > 0 || alreadyCredited > 0
                ? `${bill.period} 账单 ${bill.billNo} 尾款收款`
                : `${bill.period} 账单 ${bill.billNo} 收款`,
          },
        });
      }

      await this.opLog.log({
        entityType: 'CustomerBill', entityId: id, action: 'MARK_PAID',
        operatorId,
        beforeData: { status: bill.status, paidAmount: alreadyPaid, creditedAmount: alreadyCredited, balance: before },
        afterData: {
          status: 'paid',
          paidAmount: targetPaid,
          creditedAmount: alreadyCredited,
          balance: after,
          amount,
          billAmount,
          isProvisional: settled.isProvisional,
        },
        description:
          alreadyPaid > 0 || alreadyCredited > 0
            ? `账单 ${bill.billNo} 补收尾款 ${amount}（累计实付 ${targetPaid} + 贷项冲抵 ${alreadyCredited}，状态结清）`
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

  // ─── The engine (delegated to BillsChargeEngineService) ─────────────

  private resolveEventTz(wh?: { timezone?: string | null } | null): string {
    return this.quoteHelper.resolveEventTz(wh);
  }

  private periodBounds(period: string) {
    return this.quoteHelper.periodBounds(period);
  }

  private window(period: string) {
    return this.quoteHelper.window(period);
  }

  private async compute(
    customerId: string,
    period: string,
    actualsIn: ActualDto[],
    confirmations: ConfirmationCode[],
    forBillId?: string,
    currency: string = 'CAD',
  ): Promise<Computed> {
    return this.chargeEngine.compute(
      customerId,
      period,
      actualsIn,
      confirmations,
      forBillId,
      currency,
      (cid, from, to, atIso, bump, now, freeDays) =>
        this.storageCharges(cid, from, to, atIso, bump, now, freeDays),
    );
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
}
