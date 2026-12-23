import {
  BadRequestException,
  ConflictException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from './operation-log.service';
import type { ToggleableModuleKey } from './decorators/require-module.decorator';
import type { UpdateSystemModulesDto } from './dto/system-modules.dto';

export interface SystemModulesState {
  billingEnabled: boolean;
  fbaTransitEnabled: boolean;
  returnsVasEnabled: boolean;
  defaultCustomerId: string | null;
  defaultCustomerCode: string | null;
  defaultCustomerName: string | null;
  setupCompleted: boolean;
  setupCompletedAt: Date | null;
  updatedBy: string | null;
  updatedAt: Date | null;
}

export interface ModuleInFlightBlocker {
  module: ToggleableModuleKey;
  entity: string;
  label: string;
  count: number;
}

const DEFAULT_STATE: SystemModulesState = {
  billingEnabled: true,
  fbaTransitEnabled: true,
  returnsVasEnabled: true,
  defaultCustomerId: null,
  defaultCustomerCode: null,
  defaultCustomerName: null,
  setupCompleted: false,
  setupCompletedAt: null,
  updatedBy: null,
  updatedAt: null,
};

const SELF_CUSTOMER_CODE = 'SELF';
const SELF_CUSTOMER_NAME = 'Self-Operated Warehouse (自营默认货主)';
const CACHE_TTL_MS = 3_000;

export const MODULE_LABELS: Record<ToggleableModuleKey, { en: string; zh: string }> = {
  billing: { en: '3PL Billing & Rate Cards', zh: '3PL 计费与账单' },
  fbaTransit: { en: 'FBA & Transit / Pickups', zh: 'FBA 与中转揽收' },
  returnsVas: { en: 'Returns, RMA & VAS', zh: '退货质检与 VAS 增值' },
};

@Injectable()
export class SystemModulesService {
  private cache: { value: SystemModulesState; expiresAt: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly opLog?: OperationLogService,
  ) {}

  invalidateCache(): void {
    this.cache = null;
  }

  /**
   * Returns current system-wide module flags.
   * Approach A invariant: when no SystemModuleConfig row exists (fresh or legacy DB),
   * all 3 modules default to enabled (`true`) with `setupCompleted: false`.
   */
  async getConfig(options?: { bypassCache?: boolean }): Promise<SystemModulesState> {
    if (
      !options?.bypassCache &&
      this.cache &&
      Date.now() < this.cache.expiresAt
    ) {
      return this.cache.value;
    }

    const repo = (this.prisma as any)?.systemModuleConfig;
    if (!repo || typeof repo.findUnique !== 'function') {
      return { ...DEFAULT_STATE };
    }

    let row: any = null;
    try {
      row = await repo.findUnique({ where: { id: 'default' } });
    } catch (err: any) {
      // Graceful fallback when running against a database that has not yet applied
      // s5_1_system_module_config_additive.sql (Prisma P2021: table does not exist).
      if (err?.code === 'P2021') {
        const fallback: SystemModulesState = { ...DEFAULT_STATE };
        this.cache = { value: fallback, expiresAt: Date.now() + CACHE_TTL_MS };
        return fallback;
      }
      throw err;
    }
    if (!row) {
      const state: SystemModulesState = { ...DEFAULT_STATE };
      this.cache = { value: state, expiresAt: Date.now() + CACHE_TTL_MS };
      return state;
    }

    let defaultCustomerCode: string | null = null;
    let defaultCustomerName: string | null = null;
    if (row.defaultCustomerId && typeof (this.prisma as any)?.customer?.findUnique === 'function') {
      const cust = await this.prisma.customer.findUnique({
        where: { id: row.defaultCustomerId },
        select: { code: true, name: true },
      });
      defaultCustomerCode = cust?.code ?? null;
      defaultCustomerName = cust?.name ?? null;
    }

    const state: SystemModulesState = {
      billingEnabled: Boolean(row.billingEnabled),
      fbaTransitEnabled: Boolean(row.fbaTransitEnabled),
      returnsVasEnabled: Boolean(row.returnsVasEnabled),
      defaultCustomerId: row.defaultCustomerId ?? null,
      defaultCustomerCode,
      defaultCustomerName,
      setupCompleted: Boolean(row.setupCompletedAt),
      setupCompletedAt: row.setupCompletedAt ?? null,
      updatedBy: row.updatedBy ?? null,
      updatedAt: row.updatedAt ?? null,
    };
    this.cache = { value: state, expiresAt: Date.now() + CACHE_TTL_MS };
    return state;
  }

  async isModuleEnabled(module: ToggleableModuleKey): Promise<boolean> {
    const cfg = await this.getConfig();
    if (module === 'billing') return cfg.billingEnabled;
    if (module === 'fbaTransit') return cfg.fbaTransitEnabled;
    if (module === 'returnsVas') return cfg.returnsVasEnabled;
    return true;
  }

  /**
   * Resolves customerId for Product / Receiving / Outbound creation.
   * - If caller supplied a non-empty customerId, returns it as-is.
   * - If omitted and `billing` module is OFF (1PL mode), returns `defaultCustomerId`
   *   (auto-provisioning the internal `SELF` customer if missing).
   * - If omitted and `billing` module is ON (3PL mode), throws 400 BadRequestException.
   */
  async resolveEffectiveCustomerId(inputCustomerId?: string | null): Promise<string> {
    const trimmed = String(inputCustomerId ?? '').trim();
    if (trimmed) return trimmed;

    const cfg = await this.getConfig();
    if (cfg.billingEnabled) {
      throw new BadRequestException('请选择归属货主（customerId 不能为空）');
    }

    if (cfg.defaultCustomerId) {
      const customerRepo = (this.prisma as any)?.customer;
      if (!customerRepo || typeof customerRepo.findUnique !== 'function') {
        return cfg.defaultCustomerId;
      }
      const bound = await customerRepo.findUnique({
        where: { id: cfg.defaultCustomerId },
        select: { id: true, status: true },
      });
      if (bound && bound.status === 'ACTIVE') {
        return bound.id;
      }
    }

    // Defensive self-heal: if billingEnabled=false without a valid ACTIVE defaultCustomerId
    // (e.g. bound customer was manually deleted/deactivated in DB), auto-provision or re-activate SELF.
    const self = await this.ensureDefaultCustomer(this.prisma, null);
    if (typeof (this.prisma as any)?.systemModuleConfig?.update === 'function') {
      await this.prisma.systemModuleConfig.update({
        where: { id: 'default' },
        data: { defaultCustomerId: self.id },
      });
      this.invalidateCache();
    }
    return self.id;
  }

  private async countSafe(model: any, where: Record<string, unknown>): Promise<number> {
    if (!model || typeof model.count !== 'function') return 0;
    return Number(await model.count({ where }));
  }

  /**
   * Checks for non-terminal in-flight documents before disabling a module.
   * Prevents stranding unpaid bills, frozen prepaid funds, in-transit FBA/transit orders,
   * or open returns/VAS work orders.
   */
  async inspectDisableBlockers(
    db: any,
    modulesToDisable: ToggleableModuleKey[],
  ): Promise<ModuleInFlightBlocker[]> {
    const blockers: ModuleInFlightBlocker[] = [];
    const pushIfPositive = (
      module: ToggleableModuleKey,
      entity: string,
      label: string,
      count: number,
    ) => {
      if (count > 0) blockers.push({ module, entity, label, count });
    };

    if (modulesToDisable.includes('billing')) {
      const [
        openBills,
        heldOrders,
        frozenCustomers,
        pendingNotices,
        pendingCreditApps,
        pendingManualCharges,
        openCarrierReconciles,
      ] = await Promise.all([
        this.countSafe(db.customerBill, {
          OR: [{ status: { in: ['unpaid', 'partially_paid'] } }, { isProvisional: true }],
        }),
        this.countSafe(db.outboundOrder, {
          OR: [
            { status: { in: ['ON_HOLD_FUNDS', 'ON_HOLD_PRICING'] } },
            {
              estimatedFreezeAmount: { gt: 0 },
              freezeReleasedAt: null,
              status: { notIn: ['SHIPPED', 'SIGNED', 'CANCELLED'] },
            },
          ],
        }),
        this.countSafe(db.customer, { frozenBalance: { gt: 0 } }),
        this.countSafe(db.paymentNotice, { status: 'PENDING' }),
        this.countSafe(db.creditLimitApplication, { status: 'PENDING' }),
        this.countSafe(db.manualCharge, { status: 'PENDING' }),
        this.countSafe(db.carrierBillImport, { status: { in: ['UPLOADED', 'RECONCILED'] } }),
      ]);

      pushIfPositive('billing', 'CustomerBill', '未结清/暂估月结账单', openBills);
      pushIfPositive('billing', 'OutboundOrder', '核价/欠费挂起或资金未解冻出库单', heldOrders);
      pushIfPositive('billing', 'Customer', '存在预冻结余额的客户', frozenCustomers);
      pushIfPositive('billing', 'PaymentNotice', '待核销汇款通知', pendingNotices);
      pushIfPositive('billing', 'CreditLimitApplication', '待审批授信申请', pendingCreditApps);
      pushIfPositive('billing', 'ManualCharge', '待出账手工费用/赔付单', pendingManualCharges);
      pushIfPositive('billing', 'CarrierBillImport', '未关账承运商对账批次', openCarrierReconciles);
    }

    if (modulesToDisable.includes('fbaTransit')) {
      const [
        openFbaOrders,
        openFbaTransfers,
        activeLpns,
        openTransitOrders,
        openTransitDispatches,
        openPickups,
      ] = await Promise.all([
        this.countSafe(db.fbaOrder, { status: { notIn: ['DISPATCHED', 'CANCELLED'] } }),
        this.countSafe(db.fbaTransfer, { status: { notIn: ['COMPLETED', 'CANCELLED'] } }),
        this.countSafe(db.lpnContainer, { status: { in: ['IN_STORAGE', 'STAGED'] } }),
        this.countSafe(db.transitOrder, { status: { notIn: ['SHIPPED'] } }),
        this.countSafe(db.transitDispatch, { status: { notIn: ['COMPLETED', 'CANCELLED'] } }),
        this.countSafe(db.pickupOrder, { status: { notIn: ['CONVERTED', 'CANCELLED'] } }),
      ]);

      pushIfPositive('fbaTransit', 'FbaOrder', '未发运 FBA 订单', openFbaOrders);
      pushIfPositive('fbaTransit', 'FbaTransfer', '进行中 FBA 转运单', openFbaTransfers);
      pushIfPositive('fbaTransit', 'LpnContainer', '在库/待发 LPN 托盘容器', activeLpns);
      pushIfPositive('fbaTransit', 'TransitOrder', '未发出中转集运单', openTransitOrders);
      pushIfPositive('fbaTransit', 'TransitDispatch', '未完结中转发运单', openTransitDispatches);
      pushIfPositive('fbaTransit', 'PickupOrder', '未完结上门揽收单', openPickups);
    }

    if (modulesToDisable.includes('returnsVas')) {
      const [openReturns, openVas, openUnclaimed] = await Promise.all([
        this.countSafe(db.returnOrder, { status: { notIn: ['COMPLETED', 'CANCELLED'] } }),
        this.countSafe(db.vasWorkOrder, { status: { notIn: ['COMPLETED', 'CANCELLED'] } }),
        this.countSafe(db.unclaimedParcel, {
          status: { notIn: ['CONVERTED_RECEIVING', 'CONVERTED_RETURN', 'DISPOSED'] },
        }),
      ]);

      pushIfPositive('returnsVas', 'ReturnOrder', '未完结退货单', openReturns);
      pushIfPositive('returnsVas', 'VasWorkOrder', '未完结 VAS 增值工单', openVas);
      pushIfPositive('returnsVas', 'UnclaimedParcel', '未处置无主包裹', openUnclaimed);
    }

    return blockers;
  }

  private async ensureDefaultCustomer(
    db: any,
    preferredCustomerId?: string | null,
  ): Promise<{ id: string; code: string; name: string }> {
    const trimmed = String(preferredCustomerId ?? '').trim();
    if (trimmed) {
      const existing = await db.customer.findUnique({
        where: { id: trimmed },
        select: { id: true, code: true, name: true, status: true },
      });
      if (!existing) {
        throw new BadRequestException('指定的默认货主不存在');
      }
      if (existing.status !== 'ACTIVE') {
        throw new BadRequestException(`默认货主 ${existing.code} 非启用状态，请先启用或更换`);
      }
      return existing;
    }

    const existingSelf = await db.customer.findUnique({
      where: { code: SELF_CUSTOMER_CODE },
      select: { id: true, code: true, name: true, status: true, enforcePrepaidHold: true },
    });
    if (existingSelf) {
      if (existingSelf.status !== 'ACTIVE' || existingSelf.enforcePrepaidHold) {
        return db.customer.update({
          where: { id: existingSelf.id },
          data: { status: 'ACTIVE', enforcePrepaidHold: false },
          select: { id: true, code: true, name: true },
        });
      }
      return existingSelf;
    }

    return db.customer.create({
      data: {
        code: SELF_CUSTOMER_CODE,
        name: SELF_CUSTOMER_NAME,
        settlementType: 'credit',
        enforcePrepaidHold: false,
        status: 'ACTIVE',
      },
      select: { id: true, code: true, name: true },
    });
  }

  async updateConfig(dto: UpdateSystemModulesDto, operatorId?: string): Promise<SystemModulesState> {
    const before = await this.getConfig({ bypassCache: true });
    const nextBilling = dto.billingEnabled ?? before.billingEnabled;
    const nextFbaTransit = dto.fbaTransitEnabled ?? before.fbaTransitEnabled;
    const nextReturnsVas = dto.returnsVasEnabled ?? before.returnsVasEnabled;

    const turningOff: ToggleableModuleKey[] = [];
    if (before.billingEnabled && !nextBilling) turningOff.push('billing');
    if (before.fbaTransitEnabled && !nextFbaTransit) turningOff.push('fbaTransit');
    if (before.returnsVasEnabled && !nextReturnsVas) turningOff.push('returnsVas');

    const updated = await this.prisma.$transaction(async (tx) => {
      if (turningOff.length > 0) {
        const blockers = await this.inspectDisableBlockers(tx, turningOff);
        if (blockers.length > 0) {
          const summary = blockers.map((b) => `${b.label} ${b.count} 笔`).join('、');
          throw new ConflictException({
            message: `存在未完结单据，禁止关闭所选模块：${summary}。请先处理完结或取消后再关闭。`,
            blockers,
          });
        }
      }

      let resolvedDefaultCustomerId: string | null =
        dto.defaultCustomerId !== undefined
          ? dto.defaultCustomerId?.trim() || null
          : before.defaultCustomerId;

      if (!nextBilling) {
        const defaultCust = await this.ensureDefaultCustomer(tx, resolvedDefaultCustomerId);
        resolvedDefaultCustomerId = defaultCust.id;
      } else if (resolvedDefaultCustomerId) {
        // Validate if explicitly specified while billing stays enabled
        await this.ensureDefaultCustomer(tx, resolvedDefaultCustomerId);
      }

      const setupCompletedAt = before.setupCompletedAt ?? new Date();
      const row = await tx.systemModuleConfig.upsert({
        where: { id: 'default' },
        create: {
          id: 'default',
          billingEnabled: nextBilling,
          fbaTransitEnabled: nextFbaTransit,
          returnsVasEnabled: nextReturnsVas,
          defaultCustomerId: resolvedDefaultCustomerId,
          setupCompletedAt,
          updatedBy: operatorId ?? null,
        },
        update: {
          billingEnabled: nextBilling,
          fbaTransitEnabled: nextFbaTransit,
          returnsVasEnabled: nextReturnsVas,
          defaultCustomerId: resolvedDefaultCustomerId,
          setupCompletedAt,
          updatedBy: operatorId ?? null,
        },
      });

      if (this.opLog) {
        await this.opLog.log(
          {
            entityType: 'SystemModuleConfig',
            entityId: 'default',
            action: 'UPDATE',
            beforeData: {
              billingEnabled: before.billingEnabled,
              fbaTransitEnabled: before.fbaTransitEnabled,
              returnsVasEnabled: before.returnsVasEnabled,
              defaultCustomerId: before.defaultCustomerId,
            },
            afterData: {
              billingEnabled: row.billingEnabled,
              fbaTransitEnabled: row.fbaTransitEnabled,
              returnsVasEnabled: row.returnsVasEnabled,
              defaultCustomerId: row.defaultCustomerId,
            },
            description: `更新系统功能模块开关：计费=${row.billingEnabled ? '开' : '关'}，FBA/中转=${row.fbaTransitEnabled ? '开' : '关'}，退货/VAS=${row.returnsVasEnabled ? '开' : '关'}`,
            operatorId,
          },
          tx,
        );
      }

      return row;
    });

    this.invalidateCache();
    return this.getConfig({ bypassCache: true }).then((fresh) => ({
      ...fresh,
      updatedAt: updated.updatedAt,
    }));
  }
}
