import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { currentActor } from '../common/actor-context';
import {
  assertTransition,
  BILL_TRANSITIONS,
  CREDIT_APP_TRANSITIONS,
  MANUAL_CHARGE_TRANSITIONS,
  PAYMENT_NOTICE_TRANSITIONS,
} from '../common/state-machine';
import {
  CreateCreditAppDto,
  CreateCurrencyExchangeDto,
  CreateManualChargeDto,
  CreatePaymentNoticeDto,
  ReviewCreditAppDto,
  VerifyPaymentNoticeDto,
} from './dto/finance-ops.dto';
import { createWithDocNoRetry, nextSequentialDocNo } from './doc-sequence.util';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

@Injectable()
export class ReceivablesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  /** Resolve FX rate from `fromCurrency` to `toCurrency` via MasterData Currency table. Fails closed if unknown. */
  async resolveFxRate(fromCurrency: string, toCurrency: string): Promise<number> {
    const from = fromCurrency.trim().toUpperCase();
    const to = toCurrency.trim().toUpperCase();
    if (from === to) return 1;

    const currencies = await this.prisma.currency.findMany({
      where: { code: { in: [from, to] }, isActive: true },
    });
    const map = new Map(currencies.map((c) => [c.code.toUpperCase(), Number(c.exchangeRateToBase)]));
    const fromRate = map.get(from);
    const toRate = map.get(to);
    if (!fromRate || !Number.isFinite(fromRate) || fromRate <= 0) {
      throw new BadRequestException(`货币主数据中未找到或未启用源币种汇率：${from}`);
    }
    if (!toRate || !Number.isFinite(toRate) || toRate <= 0) {
      throw new BadRequestException(`货币主数据中未找到或未启用目标币种汇率：${to}`);
    }
    return Number((fromRate / toRate).toFixed(6));
  }

  // ─── Payment Notices & Bill Settlement (M6.6) ────────────────────────

  async listPaymentNotices(params: { customerId?: string; status?: string }) {
    return this.prisma.paymentNotice.findMany({
      where: {
        ...(params.customerId ? { customerId: params.customerId } : {}),
        ...(params.status ? { status: params.status } : {}),
      },
      include: {
        customer: { select: { id: true, code: true, name: true, billingCurrency: true, balance: true } },
        bill: { select: { id: true, billNo: true, period: true, amount: true, status: true } },
        bankAccount: { select: { id: true, accountCode: true, bankName: true, currencyCode: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async createPaymentNotice(dto: CreatePaymentNoticeDto, submittedBy?: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) throw new NotFoundException('客户不存在');

    if (dto.billId) {
      const bill = await this.prisma.customerBill.findUnique({ where: { id: dto.billId } });
      if (!bill || bill.customerId !== customer.id) {
        throw new BadRequestException('关联账单不存在或不属于该客户');
      }
    }

    const remitCurrency = (dto.remitCurrency || customer.billingCurrency || 'CAD').trim().toUpperCase();
    const creditedCurrency = (customer.billingCurrency || 'CAD').trim().toUpperCase();
    const exchangeRate = dto.exchangeRate ?? (await this.resolveFxRate(remitCurrency, creditedCurrency));
    const creditedAmount = round2(dto.remitAmount * exchangeRate);

    const created = await createWithDocNoRetry(
      'PAY',
      async (dayPrefix) => {
        const last = await this.prisma.paymentNotice.findFirst({
          where: { noticeNo: { startsWith: dayPrefix } },
          orderBy: { noticeNo: 'desc' },
          select: { noticeNo: true },
        });
        return last?.noticeNo ?? null;
      },
      (noticeNo) =>
        this.prisma.paymentNotice.create({
          data: {
            noticeNo,
            customerId: customer.id,
            billId: dto.billId || null,
            bankAccountId: dto.bankAccountId || null,
            remitCurrency,
            remitAmount: round2(dto.remitAmount),
            exchangeRate,
            creditedCurrency,
            creditedAmount,
            referenceNo: dto.referenceNo?.trim() || null,
            proofUrl: dto.proofUrl?.trim() || null,
            settleBill: dto.settleBill ?? Boolean(dto.billId),
            status: 'PENDING',
            submittedBy: submittedBy || null,
            remark: dto.remark?.trim() || null,
          },
          include: {
            customer: { select: { id: true, code: true, name: true } },
            bill: { select: { id: true, billNo: true, period: true, status: true } },
          },
        }),
    );

    await this.opLog.log({
      entityType: 'PaymentNotice',
      entityId: created.id,
      action: 'CREATE',
      afterData: { noticeNo: created.noticeNo, remitAmount: dto.remitAmount, remitCurrency, creditedAmount, creditedCurrency },
      description: `提交收款通知 ${created.noticeNo}（${dto.remitAmount} ${remitCurrency} -> ${creditedAmount} ${creditedCurrency}）`,
    });

    return created;
  }

  async verifyPaymentNotice(
    id: string,
    dto: VerifyPaymentNoticeDto,
    operatorId?: string,
    operatorRole?: string,
  ) {
    const notice = await this.prisma.paymentNotice.findUnique({
      where: { id },
      include: { customer: true, bill: true },
    });
    if (!notice) throw new NotFoundException('收款通知不存在');
    assertTransition(notice.status, 'VERIFIED', PAYMENT_NOTICE_TRANSITIONS, '收款通知');

    // Practical SoD (DP-7): prevent self-verification by non-SUPER_ADMIN; audit SUPER_ADMIN override explicitly.
    const effectiveRole = operatorRole ?? currentActor()?.role;
    let sodOverride = false;
    if (notice.submittedBy && operatorId && notice.submittedBy === operatorId) {
      if (effectiveRole !== 'SUPER_ADMIN') {
        throw new ForbiddenException(
          '职责分离（SoD）拦截：非超级管理员禁止核销自己提交的收款通知，请由另一名财务复核',
        );
      }
      sodOverride = true;
    }

    const fxRate = dto.exchangeRate ?? Number(notice.exchangeRate);
    const creditedAmount = round2(Number(notice.remitAmount) * fxRate);
    const shouldSettleBill = dto.settleBill ?? notice.settleBill;

    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.paymentNotice.updateMany({
        where: { id, status: 'PENDING' },
        data: {
          status: 'VERIFIED',
          exchangeRate: fxRate,
          creditedAmount,
          settleBill: shouldSettleBill,
          verifiedBy: operatorId || null,
          verifiedAt: new Date(),
          remark: dto.remark?.trim() || notice.remark,
        },
      });
      if (claimed.count === 0) {
        throw new BadRequestException('该收款通知已被处理，请刷新页面');
      }

      // Atomic balance increment avoids lost updates under concurrent payment/billing mutations.
      const updatedCustomer = await tx.customer.update({
        where: { id: notice.customerId },
        data: { balance: { increment: creditedAmount } },
        select: { id: true, balance: true },
      });
      const after = round2(Number(updatedCustomer.balance));
      const before = round2(after - creditedAmount);

      await tx.customerTransaction.create({
        data: {
          customerId: updatedCustomer.id,
          type: 'topup',
          amount: creditedAmount,
          currency: notice.creditedCurrency,
          balanceBefore: before,
          balanceAfter: after,
          refType: 'PAYMENT_NOTICE',
          refId: notice.id,
          operatorId: operatorId || null,
          description: `收款核销入账 ${notice.noticeNo}（实付 ${Number(notice.remitAmount)} ${notice.remitCurrency} @ ${fxRate}）`,
        },
      });

      let fxRecord: { id: string; exchangeNo: string } | null = null;
      if (notice.remitCurrency.toUpperCase() !== notice.creditedCurrency.toUpperCase()) {
        // Advisory transaction lock prevents P2002 / 25P02 aborted-tx collisions inside open $transaction.
        if (typeof tx.$executeRaw === 'function') {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('fx_exchange_no'))`;
        }
        const exchangeNo = await nextSequentialDocNo('FX', async (dayPrefix) => {
          const last = await tx.currencyExchangeRecord.findFirst({
            where: { exchangeNo: { startsWith: dayPrefix } },
            orderBy: { exchangeNo: 'desc' },
            select: { exchangeNo: true },
          });
          return last?.exchangeNo ?? null;
        });
        fxRecord = await tx.currencyExchangeRecord.create({
          data: {
            exchangeNo,
            customerId: updatedCustomer.id,
            paymentNoticeId: notice.id,
            fromCurrency: notice.remitCurrency.toUpperCase(),
            fromAmount: Number(notice.remitAmount),
            toCurrency: notice.creditedCurrency.toUpperCase(),
            toAmount: creditedAmount,
            exchangeRate: fxRate,
            operatorId: operatorId || null,
            remark: `关联收款通知 ${notice.noticeNo}`,
          },
          select: { id: true, exchangeNo: true },
        });
      }

      let billSettled = false;
      let billSettlementStatus: string | null = null;
      if (shouldSettleBill && notice.billId) {
        // Row-lock the bill to serialize partial/full settlement against concurrent verifyPaymentNotice() & markPaid().
        if (typeof tx.$executeRaw === 'function') {
          await tx.$executeRaw`SELECT id FROM "CustomerBill" WHERE id = ${notice.billId} FOR UPDATE`;
        }
        const bill = await tx.customerBill.findUnique({ where: { id: notice.billId } });
        if (bill && (bill.status === 'unpaid' || bill.status === 'partially_paid')) {
          const billTotal = round2(Number(bill.amount));
          const prevPaid = round2(Number(bill.paidAmount ?? 0));
          const prevCredited = round2(Number((bill as any).creditedAmount ?? 0));
          const netPayable = round2(Math.max(0, billTotal - prevCredited));
          const nextPaid = round2(Math.min(netPayable, prevPaid + creditedAmount));
          const isFullSettlement = nextPaid + prevCredited >= billTotal - 0.005;
          const nextBillStatus = isFullSettlement ? 'paid' : 'partially_paid';
          assertTransition(bill.status, nextBillStatus, BILL_TRANSITIONS, '账单');
          await tx.customerBill.update({
            where: { id: bill.id },
            data: {
              status: nextBillStatus,
              paidAmount: nextPaid,
              ...(isFullSettlement ? { paidAt: new Date() } : {}),
            },
          });
          billSettled = isFullSettlement;
          billSettlementStatus = nextBillStatus;
        }
      }

      await this.opLog.log(
        {
          entityType: 'PaymentNotice',
          entityId: id,
          action: 'VERIFY',
          beforeData: { status: 'PENDING', balance: before },
          afterData: {
            status: 'VERIFIED',
            balance: after,
            creditedAmount,
            fxNo: fxRecord?.exchangeNo ?? null,
            billSettled,
            billSettlementStatus,
            ...(sodOverride ? { sodOverride: true } : {}),
          },
          description: `审核通过收款通知 ${notice.noticeNo}，入账 ${creditedAmount} ${notice.creditedCurrency}${billSettlementStatus === 'paid' ? ' 并结清关联账单' : billSettlementStatus === 'partially_paid' ? ' 并部分核销关联账单' : ''}${sodOverride ? '（SUPER_ADMIN SoD 特批自审）' : ''}`,
          operatorId,
        },
        tx,
      );

      const updated = await tx.paymentNotice.findUniqueOrThrow({
        where: { id },
        include: {
          customer: { select: { id: true, code: true, name: true, balance: true } },
          bill: { select: { id: true, billNo: true, status: true, paidAmount: true } },
        },
      });

      return { ...updated, balanceBefore: before, balanceAfter: after, fxRecord, billSettled, billSettlementStatus };
    });
  }

  async rejectPaymentNotice(id: string, reason: string, operatorId?: string) {
    const notice = await this.prisma.paymentNotice.findUnique({ where: { id } });
    if (!notice) throw new NotFoundException('收款通知不存在');
    assertTransition(notice.status, 'REJECTED', PAYMENT_NOTICE_TRANSITIONS, '收款通知');

    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.paymentNotice.updateMany({
        where: { id, status: 'PENDING' },
        data: {
          status: 'REJECTED',
          rejectReason: reason.trim(),
          verifiedBy: operatorId || null,
          verifiedAt: new Date(),
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException('该收款通知已被处理，请刷新页面');
      }
      await this.opLog.log(
        {
          entityType: 'PaymentNotice',
          entityId: id,
          action: 'REJECT',
          afterData: { status: 'REJECTED', rejectReason: reason.trim() },
          description: `驳回收款通知 ${notice.noticeNo}：${reason.trim()}`,
        },
        tx,
      );
      return tx.paymentNotice.findUniqueOrThrow({ where: { id } });
    });
  }

  // ─── Currency Exchange Ledger (M6.6) ─────────────────────────────────

  async listCurrencyExchanges(customerId?: string) {
    return this.prisma.currencyExchangeRecord.findMany({
      where: customerId ? { customerId } : undefined,
      include: {
        customer: { select: { id: true, code: true, name: true } },
        paymentNotice: { select: { id: true, noticeNo: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async createManualExchange(dto: CreateCurrencyExchangeDto, operatorId?: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) throw new NotFoundException('客户不存在');

    const fromCurrency = dto.fromCurrency.trim().toUpperCase();
    const toCurrency = dto.toCurrency.trim().toUpperCase();
    if (fromCurrency === toCurrency) {
      throw new BadRequestException('兑换源币种与目标币种不能相同');
    }

    const rate = dto.exchangeRate ?? (await this.resolveFxRate(fromCurrency, toCurrency));
    const toAmount = round2(dto.fromAmount * rate);

    return this.prisma.$transaction(async (tx) => {
      if (typeof tx.$executeRaw === 'function') {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('fx_exchange_no'))`;
      }
      const exchangeNo = await nextSequentialDocNo('FX', async (dayPrefix) => {
        const last = await tx.currencyExchangeRecord.findFirst({
          where: { exchangeNo: { startsWith: dayPrefix } },
          orderBy: { exchangeNo: 'desc' },
          select: { exchangeNo: true },
        });
        return last?.exchangeNo ?? null;
      });
      const fx = await tx.currencyExchangeRecord.create({
        data: {
          exchangeNo,
          customerId: customer.id,
          fromCurrency,
          fromAmount: round2(dto.fromAmount),
          toCurrency,
          toAmount,
          exchangeRate: rate,
          operatorId: operatorId || null,
          remark: dto.remark?.trim() || null,
        },
        include: { customer: { select: { id: true, code: true, name: true } } },
      });

      const updatedCust = await tx.customer.update({
        where: { id: customer.id },
        data: { balance: { increment: toAmount } },
        select: { balance: true },
      });
      const after = round2(Number(updatedCust.balance));
      const before = round2(after - toAmount);
      await tx.customerTransaction.create({
        data: {
          customerId: customer.id,
          type: 'exchange',
          amount: toAmount,
          currency: toCurrency,
          balanceBefore: before,
          balanceAfter: after,
          refType: 'CURRENCY_EXCHANGE',
          refId: fx.id,
          operatorId: operatorId || null,
          description: `外币充值折算入账（Foreign-Currency Top-Up）${fx.exchangeNo}（实收 ${dto.fromAmount} ${fromCurrency} -> 入账 ${toAmount} ${toCurrency} @ ${rate}）`,
        },
      });

      await this.opLog.log(
        {
          entityType: 'CurrencyExchangeRecord',
          entityId: fx.id,
          action: 'FOREIGN_CURRENCY_TOPUP',
          afterData: {
            exchangeNo: fx.exchangeNo,
            mode: 'FOREIGN_CURRENCY_TOPUP',
            fromCurrency,
            fromAmount: dto.fromAmount,
            toCurrency,
            toAmount,
            rate,
            remark: dto.remark?.trim() || null,
          },
          description: `登记客户 ${customer.name} 外币充值折算入账 ${fx.exchangeNo}（${dto.fromAmount} ${fromCurrency} -> ${toAmount} ${toCurrency}）`,
        },
        tx,
      );

      return fx;
    });
  }

  // ─── Manual Charges (M6.7 — wired live into BillsService.compute) ────

  async listManualCharges(params: { customerId?: string; status?: string }) {
    return this.prisma.manualCharge.findMany({
      where: {
        ...(params.customerId ? { customerId: params.customerId } : {}),
        ...(params.status ? { status: params.status } : {}),
      },
      include: {
        customer: { select: { id: true, code: true, name: true } },
        warehouse: { select: { id: true, code: true, name: true } },
        bill: { select: { id: true, billNo: true, period: true } },
      },
      orderBy: { chargeDate: 'desc' },
      take: 200,
    });
  }

  async createManualCharge(dto: CreateManualChargeDto, operatorId?: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) throw new NotFoundException('客户不存在');
    if (dto.amount === 0) throw new BadRequestException('手工费用金额不能为 0');

    const created = await createWithDocNoRetry(
      'MC',
      async (dayPrefix) => {
        const last = await this.prisma.manualCharge.findFirst({
          where: { chargeNo: { startsWith: dayPrefix } },
          orderBy: { chargeNo: 'desc' },
          select: { chargeNo: true },
        });
        return last?.chargeNo ?? null;
      },
      (chargeNo) =>
        this.prisma.manualCharge.create({
          data: {
            chargeNo,
            customerId: customer.id,
            warehouseId: dto.warehouseId || null,
            chargeType: dto.chargeType || 'OTHER',
            description: dto.description.trim(),
            amount: round2(dto.amount),
            currency: (dto.currency || customer.billingCurrency || 'CAD').trim().toUpperCase(),
            taxable: dto.taxable ?? true,
            chargeDate: dto.chargeDate ? new Date(dto.chargeDate) : new Date(),
            status: 'PENDING',
            remark: dto.remark?.trim() || null,
            createdBy: operatorId || null,
          },
          include: {
            customer: { select: { id: true, code: true, name: true } },
            warehouse: { select: { id: true, code: true, name: true } },
          },
        }),
    );

    await this.opLog.log({
      entityType: 'ManualCharge',
      entityId: created.id,
      action: 'CREATE',
      afterData: { chargeNo: created.chargeNo, amount: Number(created.amount), chargeType: created.chargeType },
      description: `新增手工应收 ${created.chargeNo}（${customer.name} · ${created.description} · ${created.amount} ${created.currency}）`,
    });

    return created;
  }

  async voidManualCharge(id: string) {
    const existing = await this.prisma.manualCharge.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('手工应收记录不存在');
    assertTransition(existing.status, 'VOID', MANUAL_CHARGE_TRANSITIONS, '手工应收');
    const claimed = await this.prisma.manualCharge.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'VOID' },
    });
    if (claimed.count === 0) throw new ConflictException('该手工应收已入账或已作废，请刷新页面');
    return this.prisma.manualCharge.findUniqueOrThrow({ where: { id } });
  }

  // ─── Credit Limit Applications (M6.7 + /portal) ──────────────────────

  async listCreditApplications(params: { customerId?: string; status?: string }) {
    return this.prisma.creditLimitApplication.findMany({
      where: {
        ...(params.customerId ? { customerId: params.customerId } : {}),
        ...(params.status ? { status: params.status } : {}),
      },
      include: {
        customer: { select: { id: true, code: true, name: true, balance: true, creditLimit: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async createCreditApplication(dto: CreateCreditAppDto, submittedBy?: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) throw new NotFoundException('客户不存在');

    const created = await createWithDocNoRetry(
      'CR',
      async (dayPrefix) => {
        const last = await this.prisma.creditLimitApplication.findFirst({
          where: { applicationNo: { startsWith: dayPrefix } },
          orderBy: { applicationNo: 'desc' },
          select: { applicationNo: true },
        });
        return last?.applicationNo ?? null;
      },
      (applicationNo) =>
        this.prisma.creditLimitApplication.create({
          data: {
            applicationNo,
            customerId: customer.id,
            currentLimit: Number(customer.creditLimit),
            requestedLimit: round2(dto.requestedLimit),
            reason: dto.reason.trim(),
            status: 'PENDING',
            submittedBy: submittedBy || null,
          },
          include: { customer: { select: { id: true, code: true, name: true } } },
        }),
    );

    await this.opLog.log({
      entityType: 'CreditLimitApplication',
      entityId: created.id,
      action: 'CREATE',
      afterData: { applicationNo: created.applicationNo, currentLimit: Number(customer.creditLimit), requestedLimit: dto.requestedLimit },
      description: `提交信用额度申请 ${created.applicationNo}（${Number(customer.creditLimit)} -> ${dto.requestedLimit}）`,
    });

    return created;
  }

  async approveCreditApplication(
    id: string,
    dto: ReviewCreditAppDto,
    operatorId?: string,
    operatorRole?: string,
  ) {
    const app = await this.prisma.creditLimitApplication.findUnique({
      where: { id },
      include: { customer: true },
    });
    if (!app) throw new NotFoundException('额度申请不存在');
    assertTransition(app.status, 'APPROVED', CREDIT_APP_TRANSITIONS, '额度申请');

    // Practical SoD (DP-7): prevent self-approval by non-SUPER_ADMIN; audit SUPER_ADMIN override explicitly.
    const effectiveRole = operatorRole ?? currentActor()?.role;
    let sodOverride = false;
    if (app.submittedBy && operatorId && app.submittedBy === operatorId) {
      if (effectiveRole !== 'SUPER_ADMIN') {
        throw new ForbiddenException(
          '职责分离（SoD）拦截：非超级管理员禁止审批自己提交的信用额度申请，请由另一名财务复核',
        );
      }
      sodOverride = true;
    }

    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.creditLimitApplication.updateMany({
        where: { id, status: 'PENDING' },
        data: {
          status: 'APPROVED',
          reviewedBy: operatorId || null,
          reviewedAt: new Date(),
          reviewNote: dto.reviewNote?.trim() || null,
        },
      });
      if (claimed.count === 0) throw new BadRequestException('该额度申请已处理，请刷新页面');

      await tx.customer.update({
        where: { id: app.customerId },
        data: { creditLimit: app.requestedLimit },
      });

      await this.opLog.log(
        {
          entityType: 'CreditLimitApplication',
          entityId: id,
          action: 'APPROVE',
          beforeData: { creditLimit: Number(app.customer.creditLimit) },
          afterData: {
            creditLimit: Number(app.requestedLimit),
            ...(sodOverride ? { sodOverride: true } : {}),
          },
          description: `批准客户 ${app.customer.name} 信用额度申请 ${app.applicationNo}：${Number(app.customer.creditLimit)} -> ${Number(app.requestedLimit)}${sodOverride ? '（SUPER_ADMIN SoD 特批自审）' : ''}`,
          operatorId,
        },
        tx,
      );

      return tx.creditLimitApplication.findUniqueOrThrow({
        where: { id },
        include: { customer: { select: { id: true, code: true, name: true, creditLimit: true, balance: true } } },
      });
    });
  }

  async rejectCreditApplication(id: string, reason: string, operatorId?: string) {
    const app = await this.prisma.creditLimitApplication.findUnique({ where: { id } });
    if (!app) throw new NotFoundException('额度申请不存在');
    assertTransition(app.status, 'REJECTED', CREDIT_APP_TRANSITIONS, '额度申请');

    const claimed = await this.prisma.creditLimitApplication.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        status: 'REJECTED',
        reviewedBy: operatorId || null,
        reviewedAt: new Date(),
        reviewNote: reason.trim(),
      },
    });
    if (claimed.count === 0) throw new ConflictException('该额度申请已处理，请刷新页面');
    return this.prisma.creditLimitApplication.findUniqueOrThrow({ where: { id } });
  }

  // ─── Storage Fee Query & All-Charge Fee Ledger (M6.7) ────────────────

  async queryStorageFees(params: { customerId?: string; period?: string }) {
    const period = params.period || new Date().toISOString().slice(0, 7);
    const [y, m] = period.split('-').map(Number);
    const from = new Date(Date.UTC(y, (m || 1) - 1, 1));
    const to = new Date(Date.UTC(y, m || 1, 1));

    const snapshots = await this.prisma.inventoryDailySnapshot.findMany({
      where: {
        ...(params.customerId ? { customerId: params.customerId } : {}),
        snapshotDate: { gte: from, lt: to },
      },
      orderBy: { snapshotDate: 'desc' },
      take: 2000,
    });

    const customers = await this.prisma.customer.findMany({ select: { id: true, code: true, name: true } });
    const custMap = new Map(customers.map((c) => [c.id, c]));

    const agg = new Map<string, {
      customerId: string;
      customerCode: string;
      customerName: string;
      period: string;
      snapshotDays: Set<string>;
      totalQtyDays: number;
      totalCbmDays: number;
      maxAgeDays: number;
    }>();

    for (const s of snapshots) {
      const c = custMap.get(s.customerId);
      let row = agg.get(s.customerId);
      if (!row) {
        row = {
          customerId: s.customerId,
          customerCode: c?.code ?? s.customerId,
          customerName: c?.name ?? '—',
          period,
          snapshotDays: new Set(),
          totalQtyDays: 0,
          totalCbmDays: 0,
          maxAgeDays: 0,
        };
        agg.set(s.customerId, row);
      }
      row.snapshotDays.add(s.snapshotDate.toISOString().slice(0, 10));
      row.totalQtyDays += s.totalQty;
      row.totalCbmDays += Number(s.volumeCbm ?? 0);
      row.maxAgeDays = Math.max(row.maxAgeDays, s.ageDays);
    }

    return [...agg.values()].map((r) => ({
      customerId: r.customerId,
      customerCode: r.customerCode,
      customerName: r.customerName,
      period: r.period,
      snapshotDays: r.snapshotDays.size,
      totalQtyDays: r.totalQtyDays,
      totalCbmDays: Number(r.totalCbmDays.toFixed(4)),
      maxAgeDays: r.maxAgeDays,
    }));
  }

  async queryFeeLedger(params: { customerId?: string; period?: string }) {
    let dateRange: { gte: Date; lt: Date } | undefined;
    if (params.period && /^\d{4}-(0[1-9]|1[0-2])$/.test(params.period)) {
      const [y, m] = params.period.split('-').map(Number);
      dateRange = { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) };
    }

    const [manual, fba, packaging] = await Promise.all([
      this.prisma.manualCharge.findMany({
        where: {
          ...(params.customerId ? { customerId: params.customerId } : {}),
          ...(dateRange ? { chargeDate: dateRange } : {}),
        },
        include: { customer: { select: { code: true, name: true } } },
        orderBy: { chargeDate: 'desc' },
        take: 100,
      }),
      this.prisma.fbaChargeRecord.findMany({
        where: {
          ...(params.customerId ? { customerId: params.customerId } : {}),
          ...(dateRange ? { chargedAt: dateRange } : {}),
        },
        include: { customer: { select: { code: true, name: true } } },
        orderBy: { chargedAt: 'desc' },
        take: 100,
      }),
      this.prisma.packagingConsumption.findMany({
        where: {
          ...(params.customerId ? { customerId: params.customerId } : {}),
          ...(dateRange ? { consumedAt: dateRange } : {}),
        },
        include: { customer: { select: { code: true, name: true } }, material: { select: { code: true, name: true } } },
        orderBy: { consumedAt: 'desc' },
        take: 100,
      }),
    ]);

    const rows = [
      ...manual.map((m) => ({
        id: `MC-${m.id}`,
        source: 'MANUAL_CHARGE',
        refNo: m.chargeNo,
        customerCode: m.customer.code,
        customerName: m.customer.name,
        feeName: `${m.chargeType} · ${m.description}`,
        amount: Number(m.amount),
        currency: m.currency,
        status: m.status,
        occurredAt: m.chargeDate,
      })),
      ...fba.map((f) => ({
        id: `FBA-${f.id}`,
        source: 'FBA_VAS',
        refNo: f.refNo,
        customerCode: f.customer.code,
        customerName: f.customer.name,
        feeName: `${f.feeName} × ${f.qty}`,
        amount: Number(f.totalAmount),
        currency: f.currency,
        status: f.billable ? 'BILLABLE' : 'NON_BILLABLE',
        occurredAt: f.chargedAt,
      })),
      ...packaging.map((p) => ({
        id: `PKG-${p.id}`,
        source: 'PACKAGING',
        refNo: p.orderNo || p.id.slice(0, 8),
        customerCode: p.customer.code,
        customerName: p.customer.name,
        feeName: `${p.material.name} (${p.material.code}) × ${p.qty}`,
        amount: Number(p.totalAmount),
        currency: p.currency,
        status: p.billable ? 'BILLABLE' : 'NON_BILLABLE',
        occurredAt: p.consumedAt,
      })),
    ];

    const filtered = params.period
      ? rows.filter((r) => r.occurredAt.toISOString().slice(0, 7) === params.period)
      : rows;

    return filtered.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  }
}
