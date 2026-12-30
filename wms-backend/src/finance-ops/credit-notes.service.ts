import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { currentActor } from '../common/actor-context';
import {
  assertTransition,
  BILL_DISPUTE_TRANSITIONS,
  BILL_TRANSITIONS,
  CREDIT_NOTE_TRANSITIONS,
} from '../common/state-machine';
import { StaleStateException } from '../common/stale-state.exception';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import {
  CreateBillDisputeDto,
  CreateCreditNoteDto,
  ResolveBillDisputeDto,
} from './dto/global-finance.dto';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

@Injectable()
export class CreditNotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  // ─── Formal Credit Notes (DRAFT -> APPROVED -> APPLIED | VOID) ───────

  async listCreditNotes(params?: { customerId?: string; billId?: string; status?: string }) {
    return this.prisma.creditNote.findMany({
      where: {
        ...(params?.customerId ? { customerId: params.customerId } : {}),
        ...(params?.billId ? { billId: params.billId } : {}),
        ...(params?.status ? { status: params.status } : {}),
      },
      include: {
        customer: { select: { id: true, code: true, name: true } },
        bill: { select: { id: true, billNo: true, period: true, amount: true, creditedAmount: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async createCreditNote(dto: CreateCreditNoteDto, operatorId?: string) {
    const amount = round2(Number(dto.amount));
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('贷项通知单金额必须大于 0');
    }

    return this.prisma.$transaction(async (tx) => {
      const bill = await tx.customerBill.findUnique({
        where: { id: dto.billId },
        include: { customer: { select: { id: true, code: true, name: true } } },
      });
      if (!bill) throw new NotFoundException('关联账单不存在');
      if (bill.isProvisional) {
        throw new BadRequestException(
          `账单 ${bill.billNo} 仍处于暂估状态（isProvisional），请先完成账单定稿（finalize）后再开具贷项通知单`,
        );
      }

      const billAmount = round2(Number(bill.amount));
      const alreadyCredited = round2(Number((bill as any).creditedAmount ?? 0));
      if (billAmount <= 0 || alreadyCredited + amount > billAmount + 0.005) {
        throw new BadRequestException(
          `贷项金额 ${amount} 超出账单 ${bill.billNo} 剩余可冲抵额度（总额 ${billAmount}，已冲抵 ${alreadyCredited}）`,
        );
      }

      const prefix = dailyPrefix('CN');
      if (typeof (tx as any).$executeRaw === 'function') {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'docno:' + prefix}))`;
      }
      const last = await tx.creditNote.findFirst({
        where: { creditNoteNo: { startsWith: prefix } },
        orderBy: { creditNoteNo: 'desc' },
        select: { creditNoteNo: true },
      });
      const creditNoteNo = nextDocNo(prefix, last?.creditNoteNo ?? null);

      const cn = await tx.creditNote.create({
        data: {
          creditNoteNo,
          billId: bill.id,
          customerId: bill.customerId,
          billingEntityId: dto.billingEntityId ?? (bill as any).billingEntityId ?? null,
          status: 'DRAFT',
          reason: dto.reason.trim(),
          amount,
          currency: bill.currency || 'CAD',
          createdBy: operatorId || null,
        },
      });

      await this.opLog.log(
        {
          entityType: 'CreditNote',
          entityId: cn.id,
          action: 'CREATE',
          afterData: { creditNoteNo: cn.creditNoteNo, billId: bill.id, billNo: bill.billNo, amount, currency: cn.currency },
          description: `创建贷项通知单 ${cn.creditNoteNo}（关联账单 ${bill.billNo}，金额 ${amount} ${cn.currency}）`,
          operatorId,
        },
        tx,
      );

      return cn;
    });
  }

  async approveCreditNote(id: string, operatorId?: string, operatorRole?: string) {
    const cn = await this.prisma.creditNote.findUnique({ where: { id } });
    if (!cn) throw new NotFoundException('贷项通知单不存在');
    assertTransition(cn.status, 'APPROVED', CREDIT_NOTE_TRANSITIONS, '贷项通知单');

    // Practical SoD: prevent self-approval by non-SUPER_ADMIN; audit SUPER_ADMIN self-override explicitly.
    let sodOverride = false;
    if (cn.createdBy && operatorId && cn.createdBy === operatorId) {
      if (operatorRole !== 'SUPER_ADMIN') {
        throw new ForbiddenException(
          '职责分离（SoD）拦截：非超级管理员禁止审批自己创建的贷项通知单，请由另一名财务复核',
        );
      }
      sodOverride = true;
    }

    const updated = await this.prisma.creditNote.updateMany({
      where: { id, status: 'DRAFT' },
      data: { status: 'APPROVED', approvedBy: operatorId || null },
    });
    if (updated.count === 0) {
      throw new StaleStateException('贷项通知单状态已变更，请刷新页面');
    }

    await this.opLog.log({
      entityType: 'CreditNote',
      entityId: id,
      action: 'APPROVE',
      afterData: {
        creditNoteNo: cn.creditNoteNo,
        status: 'APPROVED',
        ...(sodOverride ? { sodOverride: true } : {}),
      },
      description: `财务审批通过贷项通知单 ${cn.creditNoteNo}${sodOverride ? '（SUPER_ADMIN SoD 特批自审）' : ''}`,
      operatorId,
    });

    return this.prisma.creditNote.findUnique({ where: { id } });
  }

  async voidCreditNote(id: string, reason?: string, operatorId?: string) {
    const cn = await this.prisma.creditNote.findUnique({ where: { id } });
    if (!cn) throw new NotFoundException('贷项通知单不存在');
    assertTransition(cn.status, 'VOID', CREDIT_NOTE_TRANSITIONS, '贷项通知单');

    const updated = await this.prisma.creditNote.updateMany({
      where: { id, status: cn.status },
      data: { status: 'VOID' },
    });
    if (updated.count === 0) {
      throw new StaleStateException('贷项通知单状态已变更，无法作废');
    }

    await this.opLog.log({
      entityType: 'CreditNote',
      entityId: id,
      action: 'VOID',
      afterData: { creditNoteNo: cn.creditNoteNo, status: 'VOID', reason: reason ?? null },
      description: `作废贷项通知单 ${cn.creditNoteNo}${reason ? `（${reason}）` : ''}`,
      operatorId,
    });

    return this.prisma.creditNote.findUnique({ where: { id } });
  }

  /**
   * PRD-407 / Z3 I12: Atomically applies an APPROVED CreditNote against its CustomerBill:
   *  - Guards `bill.creditedAmount + cn.amount <= bill.amount` (never over-credits)
   *  - Preserves finalized `bill.amount` immutability while incrementing `bill.creditedAmount`
   *  - Atomically increments `Customer.balance` and appends `CustomerTransaction(type='credit_note')`
   *    so Σ CustomerTransaction === Customer.balance holds unconditionally.
   */
  async applyCreditNote(id: string, operatorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const cn = await tx.creditNote.findUnique({ where: { id } });
      if (!cn) throw new NotFoundException('贷项通知单不存在');
      assertTransition(cn.status, 'APPLIED', CREDIT_NOTE_TRANSITIONS, '贷项通知单');

      if (typeof (tx as any).$executeRaw === 'function') {
        await tx.$executeRaw`SELECT id FROM "CustomerBill" WHERE id = ${cn.billId} FOR UPDATE`;
      }
      const bill = await tx.customerBill.findUnique({ where: { id: cn.billId } });
      if (!bill) throw new NotFoundException('关联账单不存在');
      if (bill.isProvisional) {
        throw new BadRequestException(
          `账单 ${bill.billNo} 仍处于暂估状态（isProvisional），禁止冲抵贷项通知单，请先完成账单定稿（finalize）`,
        );
      }

      const cnAmount = round2(Number(cn.amount));
      const billAmount = round2(Number(bill.amount));
      const curCredited = round2(Number((bill as any).creditedAmount ?? 0));
      const curPaid = round2(Number(bill.paidAmount ?? 0));

      if (cnAmount <= 0 || curCredited + cnAmount > billAmount + 0.005) {
        throw new BadRequestException(
          `冲抵失败：累计贷项 ${round2(curCredited + cnAmount)} 超出账单总额 ${billAmount}`,
        );
      }

      const now = new Date();
      const claimed = await tx.creditNote.updateMany({
        where: { id, status: 'APPROVED' },
        data: { status: 'APPLIED', appliedAt: now },
      });
      if (claimed.count === 0) {
        throw new StaleStateException('贷项通知单已被并发处理，请刷新重试');
      }

      const nextCredited = round2(curCredited + cnAmount);
      const nextSettled = round2(curPaid + nextCredited);
      const shouldMarkPaid = bill.status !== 'paid' && nextSettled >= billAmount - 0.005;
      if (shouldMarkPaid) {
        assertTransition(bill.status, 'paid', BILL_TRANSITIONS, '月结账单');
      }

      await tx.customerBill.update({
        where: { id: bill.id },
        data: {
          creditedAmount: nextCredited,
          ...(shouldMarkPaid ? { status: 'paid', paidAt: now } : {}),
        },
      });

      const updatedCustomer = await tx.customer.update({
        where: { id: cn.customerId },
        data: { balance: { increment: cnAmount } },
        select: { id: true, balance: true },
      });
      const after = round2(Number(updatedCustomer.balance));
      const before = round2(after - cnAmount);

      await tx.customerTransaction.create({
        data: {
          customerId: cn.customerId,
          type: 'credit_note',
          amount: cnAmount,
          currency: cn.currency,
          balanceBefore: before,
          balanceAfter: after,
          refType: 'CREDIT_NOTE',
          refId: cn.id,
          operatorId: operatorId || null,
          description: `贷项通知单冲抵入账 ${cn.creditNoteNo}（账单 ${bill.billNo}：${cn.reason}）`,
        },
      });

      await this.opLog.log(
        {
          entityType: 'CreditNote',
          entityId: cn.id,
          action: 'APPLY',
          beforeData: { balance: before, creditedAmount: curCredited, billStatus: bill.status },
          afterData: {
            creditNoteNo: cn.creditNoteNo,
            billNo: bill.billNo,
            amount: cnAmount,
            balance: after,
            creditedAmount: nextCredited,
            billStatus: shouldMarkPaid ? 'paid' : bill.status,
          },
          description: `贷项通知单 ${cn.creditNoteNo} 已冲抵入账 +${cnAmount} ${cn.currency}（账单 ${bill.billNo}）`,
          operatorId,
        },
        tx,
      );

      return {
        id: cn.id,
        creditNoteNo: cn.creditNoteNo,
        status: 'APPLIED',
        amount: cnAmount,
        currency: cn.currency,
        billId: bill.id,
        billNo: bill.billNo,
        billCreditedAmount: nextCredited,
        billStatus: shouldMarkPaid ? 'paid' : bill.status,
        balanceBefore: before,
        balanceAfter: after,
      };
    });
  }

  // ─── Customer Invoice Dispute Workflow ───────────────────────────────

  async listBillDisputes(params?: { customerId?: string; billId?: string; status?: string }) {
    return this.prisma.billDispute.findMany({
      where: {
        ...(params?.customerId ? { customerId: params.customerId } : {}),
        ...(params?.billId ? { billId: params.billId } : {}),
        ...(params?.status ? { status: params.status } : {}),
      },
      include: {
        customer: { select: { id: true, code: true, name: true } },
        bill: { select: { id: true, billNo: true, period: true, amount: true, currency: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async createBillDispute(
    dto: CreateBillDisputeDto,
    opts?: { portalCustomerId?: string; operatorId?: string },
  ) {
    const disputedAmount = round2(Number(dto.disputedAmount));
    if (!Number.isFinite(disputedAmount) || disputedAmount <= 0) {
      throw new BadRequestException('争议金额必须大于 0');
    }

    return this.prisma.$transaction(async (tx) => {
      const bill = await tx.customerBill.findUnique({ where: { id: dto.billId } });
      if (!bill) throw new NotFoundException('账单不存在');
      if (opts?.portalCustomerId && bill.customerId !== opts.portalCustomerId) {
        throw new NotFoundException('账单不存在');
      }

      if (dto.billChargeDetailId && tx.billChargeDetail?.findUnique) {
        const line = await tx.billChargeDetail.findUnique({
          where: { id: dto.billChargeDetailId },
          select: { id: true, billId: true },
        });
        if (!line || line.billId !== bill.id) {
          throw new BadRequestException('关联的费用明细不属于该账单');
        }
      }

      const prefix = dailyPrefix('DSP');
      if (typeof (tx as any).$executeRaw === 'function') {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'docno:' + prefix}))`;
      }
      const last = await tx.billDispute.findFirst({
        where: { disputeNo: { startsWith: prefix } },
        orderBy: { disputeNo: 'desc' },
        select: { disputeNo: true },
      });
      const disputeNo = nextDocNo(prefix, last?.disputeNo ?? null);

      const dispute = await tx.billDispute.create({
        data: {
          disputeNo,
          billId: bill.id,
          billChargeDetailId: dto.billChargeDetailId ?? null,
          customerId: bill.customerId,
          status: 'OPEN',
          disputedAmount,
          currency: bill.currency || 'CAD',
          reason: dto.reason.trim(),
          evidenceUrlsJson: (dto.evidenceUrls?.length ? dto.evidenceUrls : undefined) as any,
        },
      });

      await this.opLog.log(
        {
          entityType: 'BillDispute',
          entityId: dispute.id,
          action: 'CREATE',
          afterData: { disputeNo, billId: bill.id, billNo: bill.billNo, disputedAmount },
          description: `提交账单争议 ${disputeNo}（账单 ${bill.billNo}，争议金额 ${disputedAmount} ${dispute.currency}）`,
          operatorId: opts?.operatorId,
        },
        tx,
      );

      return dispute;
    });
  }

  async reviewBillDispute(id: string, operatorId?: string) {
    const dispute = await this.prisma.billDispute.findUnique({ where: { id } });
    if (!dispute) throw new NotFoundException('账单争议记录不存在');
    assertTransition(dispute.status, 'UNDER_REVIEW', BILL_DISPUTE_TRANSITIONS, '账单争议');

    const updated = await this.prisma.billDispute.updateMany({
      where: { id, status: 'OPEN' },
      data: { status: 'UNDER_REVIEW' },
    });
    if (updated.count === 0) throw new StaleStateException('争议状态已变更，请刷新');

    await this.opLog.log({
      entityType: 'BillDispute',
      entityId: id,
      action: 'UNDER_REVIEW',
      afterData: { disputeNo: dispute.disputeNo, status: 'UNDER_REVIEW' },
      description: `财务已受理账单争议 ${dispute.disputeNo}`,
      operatorId,
    });

    return this.prisma.billDispute.findUnique({ where: { id } });
  }

  async resolveBillDispute(
    id: string,
    dto: ResolveBillDisputeDto,
    operatorId?: string,
    operatorRole?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const dispute = await tx.billDispute.findUnique({
        where: { id },
        include: { bill: true },
      });
      if (!dispute) throw new NotFoundException('账单争议记录不存在');
      assertTransition(dispute.status, dto.outcome, BILL_DISPUTE_TRANSITIONS, '账单争议');

      const effectiveRole = operatorRole ?? currentActor()?.role;
      let creditNoteId: string | null = null;
      let creditNoteNo: string | null = null;
      if (dto.outcome === 'RESOLVED_CREDITED') {
        if (dispute.bill.isProvisional) {
          throw new BadRequestException(
            `账单 ${dispute.bill.billNo} 仍处于暂估状态（isProvisional），请先完成账单定稿（finalize）后再裁定生成贷项通知单`,
          );
        }
        if (dto.autoApproveCreditNote && effectiveRole !== 'SUPER_ADMIN') {
          throw new ForbiddenException(
            '职责分离（SoD）拦截：仅超级管理员允许在争议裁定时自动审批贷项通知单，请先生成草稿后由另一名财务复核',
          );
        }

        const cnAmount = round2(Number(dto.approvedCreditAmount ?? dispute.disputedAmount));
        const billAmount = round2(Number(dispute.bill.amount));
        const alreadyCredited = round2(Number((dispute.bill as any).creditedAmount ?? 0));
        if (cnAmount <= 0 || alreadyCredited + cnAmount > billAmount + 0.005) {
          throw new BadRequestException(
            `裁定调减金额 ${cnAmount} 超出账单剩余可冲抵额度（总额 ${billAmount}，已冲抵 ${alreadyCredited}）`,
          );
        }

        const cnPrefix = dailyPrefix('CN');
        if (typeof (tx as any).$executeRaw === 'function') {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'docno:' + cnPrefix}))`;
        }
        const lastCn = await tx.creditNote.findFirst({
          where: { creditNoteNo: { startsWith: cnPrefix } },
          orderBy: { creditNoteNo: 'desc' },
          select: { creditNoteNo: true },
        });
        creditNoteNo = nextDocNo(cnPrefix, lastCn?.creditNoteNo ?? null);
        // DP-2 & DP-7: Always create dispute CreditNote in DRAFT first; auto-approve only via
        // assertTransition('DRAFT' -> 'APPROVED') for SUPER_ADMIN with explicit sodOverride audit.
        const cn = await tx.creditNote.create({
          data: {
            creditNoteNo,
            billId: dispute.billId,
            customerId: dispute.customerId,
            billingEntityId: (dispute.bill as any).billingEntityId ?? null,
            status: 'DRAFT',
            reason: `[争议裁定 ${dispute.disputeNo}] ${dto.resolutionNote?.trim() || dispute.reason}`,
            amount: cnAmount,
            currency: dispute.currency,
            createdBy: operatorId || null,
            approvedBy: null,
          },
        });
        creditNoteId = cn.id;

        await this.opLog.log(
          {
            entityType: 'CreditNote',
            entityId: cn.id,
            action: 'CREATE',
            afterData: {
              creditNoteNo,
              billId: dispute.billId,
              disputeId: id,
              disputeNo: dispute.disputeNo,
              status: 'DRAFT',
              amount: cnAmount,
              currency: dispute.currency,
            },
            description: `争议裁定生成贷项通知单草稿 ${creditNoteNo}（争议 ${dispute.disputeNo}，金额 ${cnAmount} ${dispute.currency}）`,
            operatorId,
          },
          tx,
        );

        if (dto.autoApproveCreditNote) {
          assertTransition(cn.status, 'APPROVED', CREDIT_NOTE_TRANSITIONS, '贷项通知单');
          const approvedCn = await tx.creditNote.updateMany({
            where: { id: cn.id, status: 'DRAFT' },
            data: { status: 'APPROVED', approvedBy: operatorId || null },
          });
          if (approvedCn.count === 0) {
            throw new StaleStateException('贷项通知单状态已变更，请刷新页面');
          }
          await this.opLog.log(
            {
              entityType: 'CreditNote',
              entityId: cn.id,
              action: 'APPROVE',
              beforeData: { creditNoteNo, status: 'DRAFT' },
              afterData: {
                creditNoteNo,
                billId: dispute.billId,
                disputeId: id,
                disputeNo: dispute.disputeNo,
                status: 'APPROVED',
                sodOverride: true,
              },
              description: `财务审批通过贷项通知单 ${creditNoteNo}（争议 ${dispute.disputeNo} SUPER_ADMIN SoD 特批自审）`,
              operatorId,
            },
            tx,
          );
        }
      }

      const claimed = await tx.billDispute.updateMany({
        where: { id, status: dispute.status },
        data: {
          status: dto.outcome,
          resolutionNote: dto.resolutionNote?.trim() || null,
          creditNoteId,
          resolvedBy: operatorId || null,
          resolvedAt: new Date(),
        },
      });
      if (claimed.count === 0) throw new StaleStateException('争议已被并发处理');

      await this.opLog.log(
        {
          entityType: 'BillDispute',
          entityId: id,
          action: dto.outcome,
          afterData: {
            disputeNo: dispute.disputeNo,
            outcome: dto.outcome,
            creditNoteId,
            creditNoteNo,
            resolutionNote: dto.resolutionNote ?? null,
          },
          description: `办结账单争议 ${dispute.disputeNo}：${dto.outcome}${creditNoteNo ? `（已生成贷项单 ${creditNoteNo}）` : ''}`,
          operatorId,
        },
        tx,
      );

      return {
        id,
        disputeNo: dispute.disputeNo,
        status: dto.outcome,
        creditNoteId,
        creditNoteNo,
      };
    });
  }
}
