jest.mock('@nestjs/schedule', () => ({
  Cron: () => () => undefined,
}));

import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SystemModulesService } from './system-modules.service';
import { ModuleEnabledGuard } from './guards/module-enabled.guard';
import { REQUIRE_MODULE_KEY, type RequireModuleMetadata } from './decorators/require-module.decorator';
import { OutboundOrdersService } from '../outbound-orders/outbound-orders.service';
import { ScheduledJobsService } from '../jobs/scheduled-jobs.service';
import { CustomersController } from '../customers/customers.controller';
import { CustomerTransactionsController } from '../customers/customer-transactions.controller';
import { CustomersService } from '../customers/customers.service';
import { BoxesController } from '../boxes/boxes.controller';

describe('Milestone A: 3-Module Feature Switches (Approach A) Regressions', () => {
  it('defaults to full 3PL mode (all 3 modules ON, setupCompleted=false) when SystemModuleConfig has no row', async () => {
    const prisma: any = {
      systemModuleConfig: { findUnique: jest.fn(async () => null) },
    };
    const svc = new SystemModulesService(prisma);
    const cfg = await svc.getConfig();

    expect(cfg.billingEnabled).toBe(true);
    expect(cfg.fbaTransitEnabled).toBe(true);
    expect(cfg.returnsVasEnabled).toBe(true);
    expect(cfg.setupCompleted).toBe(false);
    expect(cfg.defaultCustomerId).toBeNull();
    // In 3PL mode (billing ON), omitting customerId must still throw 400
    await expect(svc.resolveEffectiveCustomerId(undefined)).rejects.toThrow(BadRequestException);
  });

  it('blocks disabling billing / fbaTransit / returnsVas with 409 Conflict when non-terminal in-flight documents exist', async () => {
    const baseCounts = {
      customerBill: { count: jest.fn(async () => 0) },
      outboundOrder: { count: jest.fn(async () => 0) },
      customer: { count: jest.fn(async () => 0), findUnique: jest.fn(async () => null) },
      paymentNotice: { count: jest.fn(async () => 0) },
      creditLimitApplication: { count: jest.fn(async () => 0) },
      manualCharge: { count: jest.fn(async () => 0) },
      carrierBillImport: { count: jest.fn(async () => 0) },
      fbaOrder: { count: jest.fn(async () => 0) },
      fbaTransfer: { count: jest.fn(async () => 0) },
      lpnContainer: { count: jest.fn(async () => 0) },
      transitOrder: { count: jest.fn(async () => 0) },
      transitDispatch: { count: jest.fn(async () => 0) },
      pickupOrder: { count: jest.fn(async () => 0) },
      returnOrder: { count: jest.fn(async () => 0) },
      vasWorkOrder: { count: jest.fn(async () => 0) },
      unclaimedParcel: { count: jest.fn(async () => 0) },
    };

    const prisma: any = {
      ...baseCounts,
      systemModuleConfig: {
        findUnique: jest.fn(async () => null),
        upsert: jest.fn(),
      },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    const svc = new SystemModulesService(prisma);

    // 1. Open bill + frozen customer balance blocks disabling billing
    baseCounts.customerBill.count.mockResolvedValueOnce(2);
    baseCounts.customer.count.mockResolvedValueOnce(1);
    await expect(svc.updateConfig({ billingEnabled: false }, 'admin-1')).rejects.toThrow(ConflictException);
    expect(prisma.systemModuleConfig.upsert).not.toHaveBeenCalled();

    // 2. Active LPN container blocks disabling fbaTransit
    baseCounts.lpnContainer.count.mockResolvedValueOnce(3);
    await expect(svc.updateConfig({ fbaTransitEnabled: false }, 'admin-1')).rejects.toThrow(ConflictException);

    // 3. Open VAS work order blocks disabling returnsVas
    baseCounts.vasWorkOrder.count.mockResolvedValueOnce(1);
    await expect(svc.updateConfig({ returnsVasEnabled: false }, 'admin-1')).rejects.toThrow(ConflictException);
  });

  it('auto-provisions internal SELF customer (enforcePrepaidHold=false) when turning billing OFF and auto-fills customerId', async () => {
    let storedRow: any = null;
    const selfCustomer = {
      id: 'cust-self-1',
      code: 'SELF',
      name: 'Self-Operated Warehouse (自营默认货主)',
      status: 'ACTIVE',
      enforcePrepaidHold: false,
    };

    const prisma: any = {
      customerBill: { count: jest.fn(async () => 0) },
      outboundOrder: { count: jest.fn(async () => 0) },
      paymentNotice: { count: jest.fn(async () => 0) },
      creditLimitApplication: { count: jest.fn(async () => 0) },
      manualCharge: { count: jest.fn(async () => 0) },
      carrierBillImport: { count: jest.fn(async () => 0) },
      customer: {
        count: jest.fn(async () => 0),
        findUnique: jest.fn(async ({ where }: any) => {
          if (where.id === 'cust-self-1') return selfCustomer;
          return null;
        }),
        create: jest.fn(async ({ data }: any) => ({ ...selfCustomer, ...data })),
      },
      systemModuleConfig: {
        findUnique: jest.fn(async () => storedRow),
        upsert: jest.fn(async ({ create }: any) => {
          storedRow = { ...create, updatedAt: new Date() };
          return storedRow;
        }),
      },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };

    const opLog: any = { log: jest.fn(async () => undefined) };
    const svc = new SystemModulesService(prisma, opLog);

    const updated = await svc.updateConfig({ billingEnabled: false }, 'admin-1');
    expect(updated.billingEnabled).toBe(false);
    expect(updated.setupCompleted).toBe(true);
    expect(updated.defaultCustomerId).toBe('cust-self-1');
    expect(updated.defaultCustomerCode).toBe('SELF');
    expect(prisma.customer.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ code: 'SELF', enforcePrepaidHold: false }),
      }),
    );

    // Omitting customerId now resolves to SELF automatically
    expect(await svc.resolveEffectiveCustomerId(undefined)).toBe('cust-self-1');
    expect(await svc.resolveEffectiveCustomerId('explicit-cust')).toBe('explicit-cust');
  });

  it('ModuleEnabledGuard allows historical GET reads, blocks POST/PUT/DELETE mutations, and blocks blockReads portals', async () => {
    const modulesMock: any = {
      isModuleEnabled: jest.fn(async (m: string) => m !== 'billing'),
    };
    const makeCtx = (method: string, meta: RequireModuleMetadata) => {
      const reflector = {
        getAllAndOverride: jest.fn((key: string) => (key === REQUIRE_MODULE_KEY ? meta : undefined)),
      } as unknown as Reflector;
      const guard = new ModuleEnabledGuard(reflector, modulesMock);
      const ctx: any = {
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({ getRequest: () => ({ method }) }),
      };
      return { guard, ctx };
    };

    // Historical GET /bills stays allowed when billing is OFF
    const getBills = makeCtx('GET', { module: 'billing', blockReads: false });
    await expect(getBills.guard.canActivate(getBills.ctx)).resolves.toBe(true);

    // POST /bills/generate is blocked with 403 Forbidden
    const postBills = makeCtx('POST', { module: 'billing', blockReads: false });
    await expect(postBills.guard.canActivate(postBills.ctx)).rejects.toThrow(ForbiddenException);

    // GET /portal/* (blockReads: true) is blocked when billing is OFF
    const getPortal = makeCtx('GET', { module: 'billing', blockReads: true });
    await expect(getPortal.guard.canActivate(getPortal.ctx)).rejects.toThrow(ForbiddenException);

    // Enabled module (fbaTransit) allows POST freely
    const postFba = makeCtx('POST', { module: 'fbaTransit', blockReads: false });
    await expect(postFba.guard.canActivate(postFba.ctx)).resolves.toBe(true);
  });

  it('skips prepaid pricing hold in OutboundOrdersService.allocate() and skips storage snapshot cron jobs when billing is OFF', async () => {
    const modulesOff: any = {
      isModuleEnabled: jest.fn(async (m: string) => m !== 'billing'),
      resolveEffectiveCustomerId: jest.fn(async () => 'cust-self-1'),
    };

    // 1. OutboundOrdersService.allocate() with enforcePrepaidHold=true & NO rate cards -> allocates cleanly when billing=OFF
    const order = {
      id: 'ord-1pl-1',
      orderNo: 'OB-1PL-001',
      warehouseId: 'wh-1',
      customerId: 'cust-self-1',
      status: 'PENDING',
      items: [{ id: 'oi-1', productId: 'prod-1', requiredQty: 2, product: { id: 'prod-1', sku: 'SKU-1', name: 'Box' } }],
      warehouse: { code: 'WH1', address: null },
      labels: [],
    };
    const invRow = {
      id: 'inv-1',
      warehouseId: 'wh-1',
      customerId: 'cust-self-1',
      productId: 'prod-1',
      locationId: 'loc-1',
      availableQty: 5,
      frozenQty: 0,
      totalQty: 5,
      inboundDate: new Date('2026-01-01T00:00:00Z'),
      createdAt: new Date('2026-01-01T00:00:00Z'),
    };
    const prismaOutbound: any = {
      outboundOrder: {
        findUnique: jest.fn(async () => order),
        findUniqueOrThrow: jest.fn(async () => ({ ...order, status: 'ALLOCATED' })),
        updateMany: jest.fn(async () => ({ count: 1 })),
        update: jest.fn(async ({ data }: any) => ({ ...order, ...data })),
      },
      customer: {
        findUnique: jest.fn(async () => ({ id: 'cust-self-1', enforcePrepaidHold: true, balance: 0, frozenBalance: 0, creditLimit: 0 })),
      },
      inventory: {
        findMany: jest.fn(async () => [invRow]),
        updateMany: jest.fn(async () => ({ count: 1 })),
        findUniqueOrThrow: jest.fn(async () => ({ ...invRow, availableQty: 3, frozenQty: 2 })),
      },
      outboundAllocation: { create: jest.fn(async ({ data }: any) => data) },
      $transaction: jest.fn(async (fn: any) => fn(prismaOutbound)),
    };

    const outboundSvc = new OutboundOrdersService(
      prismaOutbound,
      { log: jest.fn(async () => undefined) } as any,
      { record: jest.fn(async () => undefined) } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      modulesOff,
    );
    const allocated: any = await outboundSvc.allocate('ord-1pl-1');
    expect(allocated.status).toBe('ALLOCATED');
    // Customer prepaid hold lookup was never even invoked
    expect(prismaOutbound.customer.findUnique).not.toHaveBeenCalled();

    // 2. ScheduledJobsService skips storage.snapshot & storage.snapshot.audit cleanly when billing=OFF
    const snapshotTake = jest.fn();
    const lockRun = jest.fn();
    const jobsSvc = new ScheduledJobsService(
      { runWithLock: lockRun } as any,
      {} as any,
      {} as any,
      {} as any,
      { take: snapshotTake, checkGaps: jest.fn() } as any,
      undefined,
      undefined,
      modulesOff,
    );

    const snapRes: any = await jobsSvc.runJobNow('storage.snapshot');
    expect(snapRes.acquired).toBe(false);
    expect(snapRes.result).toEqual({ skipped: true, reason: 'BILLING_MODULE_DISABLED' });
    const auditRes: any = await jobsSvc.runJobNow('storage.snapshot.audit');
    expect(auditRes.acquired).toBe(false);
    expect(auditRes.result).toEqual({ skipped: true, reason: 'BILLING_MODULE_DISABLED' });
    expect(snapshotTake).not.toHaveBeenCalled();
    expect(lockRun).not.toHaveBeenCalled();
  });

  it('decorates CustomersController, CustomerTransactionsController, and BoxesController with expected @RequireModule metadata', () => {
    expect(Reflect.getMetadata(REQUIRE_MODULE_KEY, CustomersController)).toEqual({
      module: 'billing',
      blockReads: false,
    });
    expect(Reflect.getMetadata(REQUIRE_MODULE_KEY, CustomerTransactionsController)).toEqual({
      module: 'billing',
      blockReads: false,
    });
    expect(Reflect.getMetadata(REQUIRE_MODULE_KEY, BoxesController)).toEqual({
      module: 'fbaTransit',
      blockReads: false,
    });
  });

  it('prevents deleting or deactivating a customer bound as SystemModuleConfig.defaultCustomerId (409 Conflict)', async () => {
    const boundCustomer = {
      id: 'cust-self-1',
      code: 'SELF',
      name: 'Self-Operated Warehouse',
      contactName: null,
      phone: null,
      status: 'ACTIVE',
      settlementType: 'credit',
      billingCurrency: 'CAD',
      balance: 0,
      frozenBalance: 0,
      creditLimit: 0,
      enforcePrepaidHold: false,
      minMonthlyCharge: null,
      freeStorageDays: null,
      customDimDivisor: null,
      invoiceLocale: 'en-US',
      salesOwnerId: null,
      departmentId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const prisma: any = {
      customer: {
        findUnique: jest.fn(async () => boundCustomer),
        delete: jest.fn(),
        update: jest.fn(async ({ data }: any) => ({ ...boundCustomer, ...data })),
      },
      systemModuleConfig: {
        findUnique: jest.fn(async () => ({ defaultCustomerId: 'cust-self-1' })),
      },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    const svc = new CustomersService(prisma, { log: jest.fn(async () => undefined) } as any);

    await expect(svc.remove('cust-self-1')).rejects.toThrow(ConflictException);
    expect(prisma.customer.delete).not.toHaveBeenCalled();

    await expect(svc.changeStatus('cust-self-1', 'INACTIVE')).rejects.toThrow(ConflictException);
    expect(prisma.customer.update).not.toHaveBeenCalled();

    // Activating (non-destructive) remains allowed
    await expect(svc.changeStatus('cust-self-1', 'ACTIVE')).resolves.toMatchObject({
      id: 'cust-self-1',
      status: 'ACTIVE',
    });
  });

  it('self-heals resolveEffectiveCustomerId() when bound defaultCustomerId is INACTIVE or deleted', async () => {
    const healedSelf = {
      id: 'cust-self-healed',
      code: 'SELF',
      name: 'Self-Operated Warehouse (自营默认货主)',
      status: 'ACTIVE',
      enforcePrepaidHold: false,
    };
    let boundId = 'cust-stale-inactive';
    const prisma: any = {
      systemModuleConfig: {
        findUnique: jest.fn(async () => ({
          id: 'default',
          billingEnabled: false,
          fbaTransitEnabled: false,
          returnsVasEnabled: false,
          defaultCustomerId: boundId,
          setupCompletedAt: new Date(),
          updatedBy: 'admin-1',
          updatedAt: new Date(),
        })),
        update: jest.fn(async ({ data }: any) => {
          boundId = data.defaultCustomerId;
          return { id: 'default', defaultCustomerId: boundId };
        }),
      },
      customer: {
        findUnique: jest.fn(async ({ where }: any) => {
          if (where.id === 'cust-stale-inactive') {
            return { id: 'cust-stale-inactive', code: 'OLD', name: 'Old', status: 'INACTIVE' };
          }
          if (where.code === 'SELF') {
            return { ...healedSelf, status: 'INACTIVE', enforcePrepaidHold: true };
          }
          return null;
        }),
        update: jest.fn(async () => healedSelf),
      },
    };
    const svc = new SystemModulesService(prisma);

    const resolved = await svc.resolveEffectiveCustomerId(undefined);
    expect(resolved).toBe('cust-self-healed');
    expect(prisma.customer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'cust-self-healed' },
        data: { status: 'ACTIVE', enforcePrepaidHold: false },
      }),
    );
    expect(prisma.systemModuleConfig.update).toHaveBeenCalledWith({
      where: { id: 'default' },
      data: { defaultCustomerId: 'cust-self-healed' },
    });
  });
});
