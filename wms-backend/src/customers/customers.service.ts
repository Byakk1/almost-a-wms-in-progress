import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { CustomerStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { CreateCustomerTransactionDto } from './dto/create-customer-transaction.dto';

interface ListCustomersQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  status?: 'ACTIVE' | 'INACTIVE';
  scope?: 'all' | 'mine';
  actorUserId?: string;
}

type CustomerApiRow = {
  id: string;
  customerCode: string;
  name: string;
  contactName: string;
  phone: string;
  level: 'NORMAL' | 'VIP' | 'VVIP';
  status: 'ACTIVE' | 'INACTIVE';
  settlementType: string | null;
  billingCurrency: string;
  salesOwnerId: string | null;
  salesOwnerName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  creditLimit: number;
  balance: number;
  frozenBalance: number;
  availableFunds: number;
  customDimDivisor: number | null;
  enforcePrepaidHold: boolean;
  minMonthlyCharge: number | null;
  freeStorageDays: number | null;
  invoiceLocale: 'en-US' | 'zh-CN';
  createdAt: string;
};

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async list(query: ListCustomersQuery) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);

    let mineFilter: Record<string, unknown> = {};
    if (query.scope === 'mine' && query.actorUserId) {
      const actor = await this.prisma.user.findUnique({
        where: { id: query.actorUserId },
        select: { id: true, departmentId: true },
      });
      if (actor?.departmentId) {
        mineFilter = { OR: [{ salesOwnerId: actor.id }, { departmentId: actor.departmentId }] };
      } else {
        mineFilter = { salesOwnerId: query.actorUserId };
      }
    }

    const keywordFilter = query.keyword
      ? {
          OR: [
            { name: { contains: query.keyword, mode: 'insensitive' as const } },
            { code: { contains: query.keyword, mode: 'insensitive' as const } },
            { phone: { contains: query.keyword, mode: 'insensitive' as const } },
          ],
        }
      : {};

    const where: any = {
      ...(query.status ? { status: query.status as CustomerStatus } : {}),
      AND: [mineFilter, keywordFilter].filter((x) => Object.keys(x).length > 0),
    };

    const [total, rows] = await Promise.all([
      this.prisma.customer.count({ where }),
      this.prisma.customer.findMany({
        where,
        include: {
          salesOwner: { select: { id: true, name: true } },
          department: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    return {
      data: rows.map((row) => this.toApiRow(row)),
      pagination: { page, pageSize, total },
    };
  }

  async create(body: {
    customerCode: string;
    name: string;
    contactName?: string;
    phone?: string;
    level?: 'NORMAL' | 'VIP' | 'VVIP';
    settlementType?: string;
    creditLimit?: number;
    billingCurrency?: string;
    customDimDivisor?: number | null;
    enforcePrepaidHold?: boolean;
    minMonthlyCharge?: number | null;
    freeStorageDays?: number | null;
    invoiceLocale?: 'en-US' | 'zh-CN';
    salesOwnerId?: string;
    departmentId?: string;
  }) {
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.customer.create({
        data: {
          code: body.customerCode,
          name: body.name,
          contactName: body.contactName ?? '',
          phone: body.phone ?? '',
          settlementType: body.settlementType ?? 'prepaid',
          creditLimit: Number(body.creditLimit ?? 0),
          billingCurrency: (body.billingCurrency || 'CAD').trim().toUpperCase(),
          customDimDivisor:
            body.customDimDivisor !== undefined && body.customDimDivisor !== null && Number(body.customDimDivisor) > 0
              ? Math.trunc(Number(body.customDimDivisor))
              : null,
          enforcePrepaidHold: body.enforcePrepaidHold ?? true,
          minMonthlyCharge:
            body.minMonthlyCharge !== undefined && body.minMonthlyCharge !== null && Number(body.minMonthlyCharge) >= 0
              ? Number(body.minMonthlyCharge)
              : null,
          freeStorageDays:
            body.freeStorageDays !== undefined && body.freeStorageDays !== null && Number(body.freeStorageDays) >= 0
              ? Math.trunc(Number(body.freeStorageDays))
              : null,
          invoiceLocale: body.invoiceLocale === 'zh-CN' ? 'zh-CN' : 'en-US',
          salesOwnerId: body.salesOwnerId || null,
          departmentId: body.departmentId || null,
          balance: 0,
          frozenBalance: 0,
          status: 'ACTIVE',
        },
        include: {
          salesOwner: { select: { id: true, name: true } },
          department: { select: { id: true, name: true } },
        },
      });
      await this.opLog.log(
        {
          entityType: 'CUSTOMER',
          entityId: created.id,
          action: 'CREATE',
          afterData: {
            code: created.code,
            name: created.name,
            creditLimit: Number(created.creditLimit),
            status: created.status,
          },
          description: `新建客户 ${created.code} ${created.name}`,
        },
        tx,
      );
      return created;
    });

    return this.toApiRow(row, body.level ?? 'NORMAL');
  }

  async detail(id: string) {
    const row = await this.prisma.customer.findUnique({ where: { id } });
    if (!row) {
      throw new NotFoundException('客户不存在');
    }
    return this.toApiRow(row);
  }

  // `balance` is deliberately not editable here: it changes only through
  // createTransaction() and billing, which write the matching ledger row.
  async update(
    id: string,
    body: Partial<{
      name: string;
      contactName: string;
      phone: string;
      level: 'NORMAL' | 'VIP' | 'VVIP';
      settlementType: string | null;
      creditLimit: number;
      billingCurrency: string;
      customDimDivisor: number | null;
      enforcePrepaidHold: boolean;
      minMonthlyCharge: number | null;
      freeStorageDays: number | null;
      invoiceLocale: 'en-US' | 'zh-CN';
      salesOwnerId: string | null;
      departmentId: string | null;
    }>,
    options?: { actorRole?: string },
  ) {
    const row = await this.prisma.$transaction(async (tx) => {
      const exists = await tx.customer.findUnique({ where: { id } });
      if (!exists) {
        throw new NotFoundException('客户不存在');
      }

      // PRD-401 [P1-2]: Enforce Finance-only SoD strictly when sensitive values actually change.
      const actorRole = options?.actorRole;
      if (actorRole && actorRole !== 'SUPER_ADMIN' && actorRole !== 'FINANCE') {
        const changedSodFields: string[] = [];
        if (
          body.creditLimit !== undefined &&
          Number(body.creditLimit) !== Number(exists.creditLimit)
        ) {
          changedSodFields.push('creditLimit');
        }
        if (
          body.enforcePrepaidHold !== undefined &&
          Boolean(body.enforcePrepaidHold) !== Boolean(exists.enforcePrepaidHold)
        ) {
          changedSodFields.push('enforcePrepaidHold');
        }
        if (body.minMonthlyCharge !== undefined) {
          const nextMin =
            body.minMonthlyCharge !== null && Number(body.minMonthlyCharge) >= 0
              ? Number(body.minMonthlyCharge)
              : null;
          const prevMin =
            exists.minMonthlyCharge !== null && exists.minMonthlyCharge !== undefined
              ? Number(exists.minMonthlyCharge)
              : null;
          if (nextMin !== prevMin) changedSodFields.push('minMonthlyCharge');
        }
        if (body.freeStorageDays !== undefined) {
          const nextFree =
            body.freeStorageDays !== null && Number(body.freeStorageDays) >= 0
              ? Math.trunc(Number(body.freeStorageDays))
              : null;
          const prevFree =
            exists.freeStorageDays !== null && exists.freeStorageDays !== undefined
              ? Math.trunc(Number(exists.freeStorageDays))
              : null;
          if (nextFree !== prevFree) changedSodFields.push('freeStorageDays');
        }
        if (body.billingCurrency !== undefined) {
          const nextCurr = body.billingCurrency.trim().toUpperCase();
          const prevCurr = String(exists.billingCurrency || 'CAD').trim().toUpperCase();
          if (nextCurr !== prevCurr) changedSodFields.push('billingCurrency');
        }
        if (body.customDimDivisor !== undefined) {
          const nextDiv =
            body.customDimDivisor !== null && Number(body.customDimDivisor) > 0
              ? Math.trunc(Number(body.customDimDivisor))
              : null;
          const prevDiv =
            exists.customDimDivisor !== null && exists.customDimDivisor !== undefined
              ? Math.trunc(Number(exists.customDimDivisor))
              : null;
          if (nextDiv !== prevDiv) changedSodFields.push('customDimDivisor');
        }
        if (changedSodFields.length > 0) {
          throw new ForbiddenException(
            `职责分离（SoD）：仅财务或超级管理员允许修改以下计费与信用字段：${changedSodFields.join(', ')}`,
          );
        }
      }

      const updated = await tx.customer.update({
        where: { id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.contactName !== undefined ? { contactName: body.contactName } : {}),
          ...(body.phone !== undefined ? { phone: body.phone } : {}),
          ...(body.settlementType !== undefined ? { settlementType: body.settlementType } : {}),
          ...(body.creditLimit !== undefined ? { creditLimit: Number(body.creditLimit) } : {}),
          ...(body.billingCurrency !== undefined ? { billingCurrency: body.billingCurrency.trim().toUpperCase() } : {}),
          ...(body.customDimDivisor !== undefined
            ? {
                customDimDivisor:
                  body.customDimDivisor !== null && Number(body.customDimDivisor) > 0
                    ? Math.trunc(Number(body.customDimDivisor))
                    : null,
              }
            : {}),
          ...(body.enforcePrepaidHold !== undefined ? { enforcePrepaidHold: Boolean(body.enforcePrepaidHold) } : {}),
          ...(body.minMonthlyCharge !== undefined
            ? {
                minMonthlyCharge:
                  body.minMonthlyCharge !== null && Number(body.minMonthlyCharge) >= 0
                    ? Number(body.minMonthlyCharge)
                    : null,
              }
            : {}),
          ...(body.freeStorageDays !== undefined
            ? {
                freeStorageDays:
                  body.freeStorageDays !== null && Number(body.freeStorageDays) >= 0
                    ? Math.trunc(Number(body.freeStorageDays))
                    : null,
              }
            : {}),
          ...(body.invoiceLocale !== undefined
            ? { invoiceLocale: body.invoiceLocale === 'zh-CN' ? 'zh-CN' : 'en-US' }
            : {}),
          ...(body.salesOwnerId !== undefined ? { salesOwnerId: body.salesOwnerId || null } : {}),
          ...(body.departmentId !== undefined ? { departmentId: body.departmentId || null } : {}),
        },
        include: {
          salesOwner: { select: { id: true, name: true } },
          department: { select: { id: true, name: true } },
        },
      });

      await this.opLog.log(
        {
          entityType: 'CUSTOMER',
          entityId: id,
          action: 'UPDATE',
          beforeData: {
            name: exists.name,
            contactName: exists.contactName,
            phone: exists.phone,
            creditLimit: Number(exists.creditLimit),
          },
          afterData: {
            name: updated.name,
            contactName: updated.contactName,
            phone: updated.phone,
            creditLimit: Number(updated.creditLimit),
          },
          description: `更新客户 ${updated.code} ${updated.name}`,
        },
        tx,
      );

      return updated;
    });

    return this.toApiRow(row, body.level);
  }

  async remove(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const exists = await tx.customer.findUnique({ where: { id } });
      if (!exists) {
        throw new NotFoundException('客户不存在');
      }
      const modCfg = await (tx as any)?.systemModuleConfig?.findUnique?.({
        where: { id: 'default' },
        select: { defaultCustomerId: true },
      });
      if (modCfg?.defaultCustomerId === id) {
        throw new ConflictException(
          `客户 ${exists.code} 当前绑定为 1PL 自营模式默认货主，禁止删除。请先在「系统设置 → 功能模块」中解绑或更换默认货主。`,
        );
      }
      await tx.customer.delete({ where: { id } });
      await this.opLog.log(
        {
          entityType: 'CUSTOMER',
          entityId: id,
          action: 'DELETE',
          beforeData: { code: exists.code, name: exists.name, status: exists.status },
          description: `删除客户 ${exists.code} ${exists.name}`,
        },
        tx,
      );
      return true;
    });
  }

  async changeStatus(id: string, status: 'ACTIVE' | 'INACTIVE') {
    const row = await this.prisma.$transaction(async (tx) => {
      const exists = await tx.customer.findUnique({ where: { id } });
      if (!exists) {
        throw new NotFoundException('客户不存在');
      }
      if (status === 'INACTIVE') {
        const modCfg = await (tx as any)?.systemModuleConfig?.findUnique?.({
          where: { id: 'default' },
          select: { defaultCustomerId: true },
        });
        if (modCfg?.defaultCustomerId === id) {
          throw new ConflictException(
            `客户 ${exists.code} 当前绑定为 1PL 自营模式默认货主，禁止停用。请先在「系统设置 → 功能模块」中解绑或更换默认货主。`,
          );
        }
      }

      const updated = await tx.customer.update({
        where: { id },
        data: { status: status as CustomerStatus },
      });

      await this.opLog.log(
        {
          entityType: 'CUSTOMER',
          entityId: id,
          action: 'CHANGE_STATUS',
          beforeData: { status: exists.status },
          afterData: { status: updated.status },
          description: `变更客户状态 ${updated.code}：${exists.status} → ${updated.status}`,
        },
        tx,
      );

      return updated;
    });

    return this.toApiRow(row);
  }

  private toApiRow(
    row: {
      id: string;
      code: string;
      name: string;
      contactName: string | null;
      phone: string | null;
      status: CustomerStatus;
      settlementType?: string | null;
      billingCurrency?: string | null;
      salesOwnerId?: string | null;
      salesOwner?: { id: string; name: string } | null;
      departmentId?: string | null;
      department?: { id: string; name: string } | null;
      creditLimit: unknown;
      balance: unknown;
      frozenBalance?: unknown;
      customDimDivisor?: number | null;
      enforcePrepaidHold?: boolean;
      minMonthlyCharge?: unknown;
      freeStorageDays?: number | null;
      invoiceLocale?: string | null;
      createdAt: Date;
    },
    level?: 'NORMAL' | 'VIP' | 'VVIP',
  ): CustomerApiRow {
    const balance = Number(row.balance ?? 0);
    const frozenBalance = Number(row.frozenBalance ?? 0);
    const creditLimit = Number(row.creditLimit ?? 0);
    const availableFunds = Math.round((balance - frozenBalance + creditLimit + Number.EPSILON) * 100) / 100;
    return {
      id: row.id,
      customerCode: row.code,
      name: row.name,
      contactName: row.contactName ?? '',
      phone: row.phone ?? '',
      level: level ?? 'NORMAL',
      status: row.status,
      settlementType: row.settlementType ?? 'prepaid',
      billingCurrency: row.billingCurrency ?? 'CAD',
      salesOwnerId: row.salesOwnerId ?? null,
      salesOwnerName: row.salesOwner?.name ?? null,
      departmentId: row.departmentId ?? null,
      departmentName: row.department?.name ?? null,
      creditLimit,
      balance,
      frozenBalance,
      availableFunds,
      customDimDivisor: row.customDimDivisor ?? null,
      enforcePrepaidHold: row.enforcePrepaidHold ?? true,
      minMonthlyCharge:
        row.minMonthlyCharge !== undefined && row.minMonthlyCharge !== null
          ? Number(row.minMonthlyCharge)
          : null,
      freeStorageDays: row.freeStorageDays ?? null,
      invoiceLocale: row.invoiceLocale === 'zh-CN' ? 'zh-CN' : 'en-US',
      createdAt: this.formatDate(row.createdAt),
    };
  }

  // ─── Account transactions (账户流水) ─────────────────────────────────

  /**
   * List account movements. `CustomerTransaction` has existed in the schema since the
   * initial import but had no code path at all — no endpoint ever read or wrote it.
   */
  async listTransactions(query: {
    page?: number;
    pageSize?: number;
    customerId?: string;
    type?: string;
  }) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);

    const where: any = {};
    if (query.customerId) where.customerId = query.customerId;
    if (query.type) where.type = query.type;

    const [rows, total] = await Promise.all([
      this.prisma.customerTransaction.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { customer: { select: { name: true, code: true, balance: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.customerTransaction.count({ where }),
    ]);

    return {
      data: rows.map((r) => ({
        id: r.id,
        customerId: r.customerId,
        customerName: r.customer?.name ?? '',
        customerCode: r.customer?.code ?? '',
        type: r.type,
        amount: Number(r.amount),
        currency: r.currency ?? 'CAD',
        balanceBefore: r.balanceBefore !== null && r.balanceBefore !== undefined ? Number(r.balanceBefore) : null,
        balanceAfter: r.balanceAfter !== null && r.balanceAfter !== undefined ? Number(r.balanceAfter) : null,
        refType: r.refType ?? null,
        refId: r.refId ?? null,
        operatorId: r.operatorId ?? null,
        description: r.description ?? '',
        createdAt: this.formatDate(r.createdAt),
      })),
      pagination: { page, pageSize, total },
    };
  }

  /**
   * Record an account movement and apply it to the customer's balance atomically.
   *
   * `amount` is the signed delta, so a deduction is negative; `type` only classifies
   * the movement. The delta is applied by the database (balance = balance + amount),
   * never as a total computed from an earlier read: a transaction alone does not
   * stop two concurrent movements from each writing their own total and losing the
   * other. The UPDATE's row lock is what queues them.
   *
   * No credit-limit check — see CreateCustomerTransactionDto for why.
   */
  async createTransaction(dto: CreateCustomerTransactionDto, operatorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findUnique({ where: { id: dto.customerId } });
      if (!customer) throw new NotFoundException('客户不存在');

      // Mutate balance atomically FIRST so balanceBefore/balanceAfter are race-free.
      const updated = await tx.customer.update({
        where: { id: dto.customerId },
        data: { balance: { increment: dto.amount } },
      });
      const after = Number(updated.balance);
      const before = Number(updated.balance.minus(dto.amount));
      const currency = (customer.billingCurrency || 'CAD').toUpperCase();

      const created = await tx.customerTransaction.create({
        data: {
          customerId: dto.customerId,
          type: dto.type,
          amount: dto.amount,
          currency,
          balanceBefore: before,
          balanceAfter: after,
          refType: 'MANUAL',
          refId: null,
          operatorId: operatorId ?? null,
          description: dto.description,
        },
      });

      await this.opLog.log(
        {
          entityType: 'CUSTOMER', entityId: dto.customerId, action: 'ACCOUNT_TRANSACTION',
          operatorId,
          beforeData: { balance: before },
          afterData: { balance: after, type: dto.type, amount: dto.amount, currency },
          description: `客户 ${customer.name} 账户${dto.type === 'topup' ? '充值' : dto.type === 'deduction' ? '扣款' : '调整'} ${dto.amount} ${currency}，余额 ${before} → ${after}`,
        },
        tx,
      );

      return {
        id: created.id,
        customerId: dto.customerId,
        customerName: customer.name,
        type: created.type,
        amount: Number(created.amount),
        currency,
        refType: created.refType,
        refId: created.refId,
        operatorId: created.operatorId,
        description: created.description ?? '',
        balanceBefore: before,
        balanceAfter: after,
        createdAt: this.formatDate(created.createdAt),
      };
    });
  }

  private formatDate(date: Date) {
    const iso = date.toISOString();
    return iso.slice(0, 19).replace('T', ' ');
  }
}