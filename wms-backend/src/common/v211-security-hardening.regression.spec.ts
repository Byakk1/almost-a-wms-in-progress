jest.mock('@nestjs/schedule', () => ({
  Cron: () => () => undefined,
}));

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { runAsActor } from './actor-context';
import { ROLES_KEY } from './decorators/roles.decorator';
import { RolesGuard } from './guards/roles.guard';
import { CarriersService } from '../carriers/carriers.service';
import { InboundWebhookLogService } from '../erp-connectors/inbound-webhook-log.service';
import { ScheduledJobsService } from '../jobs/scheduled-jobs.service';
import { JobsController } from '../jobs/jobs.controller';

describe('v2.1.1 Security Hardening Regressions (F-03, F-06, F-10)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ─── F-03a: CarriersService.updateAccount() Multi-Warehouse Scope Escape ───

  describe('F-03a: CarriersService.updateAccount() blocks warehouse-to-global promotion', () => {
    function buildCarriersHarness(initialWarehouseId: string | null = 'wh-1') {
      let persistedWarehouseId: string | null = initialWarehouseId;
      const existing = {
        id: 'acc-1',
        code: 'UPS_WH1',
        name: 'WH1 UPS',
        adapterType: 'SANDBOX',
        ownerType: 'WAREHOUSE',
        warehouseId: initialWarehouseId,
        customerId: null,
        carrierCode: 'UPS',
        encryptedApiToken: null,
        tokenHint: null,
        externalAccountId: null,
        apiBaseUrl: null,
        labelFormat: 'ZPL',
        isDefault: false,
        isActive: true,
      };
      const prisma: any = {
        carrierAccount: {
          findUnique: jest.fn(async () => ({ ...existing, warehouseId: persistedWarehouseId })),
          updateMany: jest.fn(async () => ({ count: 0 })),
          update: jest.fn(async ({ data }: any) => {
            persistedWarehouseId = data.warehouseId;
            return {
              ...existing,
              ...data,
              warehouse: persistedWarehouseId ? { id: persistedWarehouseId, code: 'WH1', name: 'WH1' } : null,
              customer: null,
            };
          }),
        },
      };
      prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
      const svc = new CarriersService(prisma, { log: jest.fn() } as any, {} as any, {} as any);
      return { svc, prisma, getPersistedWarehouseId: () => persistedWarehouseId };
    }

    it('prevents scoped WAREHOUSE_ADMIN from promoting an account to warehouseId=null (global)', async () => {
      const { svc, getPersistedWarehouseId } = buildCarriersHarness('wh-1');
      const whAdmin = { sub: 'u-wh1', role: 'WAREHOUSE_ADMIN', warehouseId: 'wh-1' };

      const updated = await runAsActor(whAdmin, () =>
        svc.updateAccount('acc-1', { warehouseId: null }, whAdmin),
      );
      expect(updated.warehouseId).toBe('wh-1');
      expect(getPersistedWarehouseId()).toBe('wh-1');

      // Empty string also stays pinned to wh-1
      const updatedEmpty = await runAsActor(whAdmin, () =>
        svc.updateAccount('acc-1', { warehouseId: '' }, whAdmin),
      );
      expect(updatedEmpty.warehouseId).toBe('wh-1');
      expect(getPersistedWarehouseId()).toBe('wh-1');

      // Reassigning to another warehouse is rejected with 403
      await expect(
        runAsActor(whAdmin, () => svc.updateAccount('acc-1', { warehouseId: 'wh-2' }, whAdmin)),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows unscoped SUPER_ADMIN to set warehouseId=null (global)', async () => {
      const { svc, getPersistedWarehouseId } = buildCarriersHarness('wh-1');
      const superAdmin = { sub: 'u-sa', role: 'SUPER_ADMIN', warehouseId: null };

      const updated = await runAsActor(superAdmin, () =>
        svc.updateAccount('acc-1', { warehouseId: null }, superAdmin),
      );
      expect(updated.warehouseId).toBeNull();
      expect(getPersistedWarehouseId()).toBeNull();
    });
  });

  // ─── F-03b: InboundWebhookLogService Scope Isolation on null warehouseId ───

  describe('F-03b: InboundWebhookLogService isolates warehouseId=null DLQ rows', () => {
    function buildWebhookLogHarness() {
      const rows = new Map<string, any>([
        ['log-global', { id: 'log-global', provider: 'SHOPIFY', warehouseId: null, status: 'FAILED' }],
        ['log-wh1', { id: 'log-wh1', provider: 'SHOPIFY', warehouseId: 'wh-1', status: 'FAILED' }],
        ['log-wh2', { id: 'log-wh2', provider: 'SHOPIFY', warehouseId: 'wh-2', status: 'FAILED' }],
      ]);
      const findManyWhereCalls: any[] = [];
      const prisma: any = {
        inboundWebhookLog: {
          create: jest.fn(),
          findUnique: jest.fn(async ({ where }: any) => rows.get(where.id) ?? null),
          findMany: jest.fn(async ({ where }: any) => {
            findManyWhereCalls.push(where);
            return [...rows.values()].filter(
              (r) => where.warehouseId === undefined || r.warehouseId === where.warehouseId,
            );
          }),
          count: jest.fn(async ({ where }: any) =>
            [...rows.values()].filter(
              (r) => where.warehouseId === undefined || r.warehouseId === where.warehouseId,
            ).length,
          ),
        },
      };
      return { svc: new InboundWebhookLogService(prisma), findManyWhereCalls };
    }

    it('rejects warehouse-scoped and unassigned WAREHOUSE_ADMIN on findByIdScoped() for warehouseId=null rows', async () => {
      const { svc } = buildWebhookLogHarness();
      const wh1Admin = { sub: 'u-wh1', role: 'WAREHOUSE_ADMIN', warehouseId: 'wh-1' };
      const unassignedAdmin = { sub: 'u-none', role: 'WAREHOUSE_ADMIN', warehouseId: null };
      const superAdmin = { sub: 'u-sa', role: 'SUPER_ADMIN', warehouseId: null };
      const hqCs = { sub: 'u-cs', role: 'CUSTOMER_SERVICE', warehouseId: null };

      // Scoped WAREHOUSE_ADMIN blocked on global (null) and other warehouse rows, allowed on own warehouse
      await expect(runAsActor(wh1Admin, () => svc.findByIdScoped('log-global'))).rejects.toThrow(
        ForbiddenException,
      );
      await expect(runAsActor(wh1Admin, () => svc.findByIdScoped('log-wh2'))).rejects.toThrow(
        ForbiddenException,
      );
      await expect(runAsActor(wh1Admin, () => svc.findByIdScoped('log-wh1'))).resolves.toEqual(
        expect.objectContaining({ id: 'log-wh1', warehouseId: 'wh-1' }),
      );

      // Unassigned WAREHOUSE_ADMIN blocked on BOTH global (null) and warehouse-bound rows
      await expect(runAsActor(unassignedAdmin, () => svc.findByIdScoped('log-global'))).rejects.toThrow(
        ForbiddenException,
      );
      await expect(runAsActor(unassignedAdmin, () => svc.findByIdScoped('log-wh1'))).rejects.toThrow(
        ForbiddenException,
      );

      // Unscoped HQ roles (SUPER_ADMIN, HQ CUSTOMER_SERVICE) may read global DLQ rows
      await expect(runAsActor(superAdmin, () => svc.findByIdScoped('log-global'))).resolves.toEqual(
        expect.objectContaining({ id: 'log-global', warehouseId: null }),
      );
      await expect(runAsActor(hqCs, () => svc.findByIdScoped('log-global'))).resolves.toEqual(
        expect.objectContaining({ id: 'log-global', warehouseId: null }),
      );
    });

    it('prevents scoped and unassigned WAREHOUSE_ADMIN from listing warehouseId=null rows in listLogs()', async () => {
      const { svc, findManyWhereCalls } = buildWebhookLogHarness();
      const wh1Admin = { sub: 'u-wh1', role: 'WAREHOUSE_ADMIN', warehouseId: 'wh-1' };
      const unassignedAdmin = { sub: 'u-none', role: 'WAREHOUSE_ADMIN', warehouseId: null };

      const wh1Res = await runAsActor(wh1Admin, () => svc.listLogs({ warehouseId: 'wh-2' }));
      expect(findManyWhereCalls[0]).toEqual({ warehouseId: 'wh-1' });
      expect(wh1Res.data.map((r: any) => r.id)).toEqual(['log-wh1']);

      const unassignedRes = await runAsActor(unassignedAdmin, () => svc.listLogs());
      expect(unassignedRes.data).toEqual([]);
      expect(unassignedRes.pagination.total).toBe(0);
      expect(findManyWhereCalls).toHaveLength(1); // short-circuited without querying DB
    });
  });

  // ─── F-06: OPS_ALERT_WEBHOOK_URL SSRF Guard ────────────────────────────────

  describe('F-06: ScheduledJobsService.auditStorageSnapshots() enforces safeExternalFetch SSRF guard', () => {
    const origWebhookUrl = process.env.OPS_ALERT_WEBHOOK_URL;

    afterEach(() => {
      if (origWebhookUrl === undefined) delete process.env.OPS_ALERT_WEBHOOK_URL;
      else process.env.OPS_ALERT_WEBHOOK_URL = origWebhookUrl;
    });

    function buildJobsHarness() {
      const prisma: any = {
        announcement: {
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 'ann-1' }),
        },
      };
      const storageSnapshots: any = {
        checkGaps: jest.fn().mockResolvedValue({ missingDays: ['2026-12-28'], takenDays: [] }),
      };
      return new ScheduledJobsService(
        { runWithLock: jest.fn(async (_n, _t, fn) => fn()) } as any,
        prisma,
        {} as any,
        {} as any,
        storageSnapshots,
      );
    }

    it.each([
      'http://127.0.0.1:9000/alert',
      'https://127.0.0.1/alert',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.1/internal-hook',
      'http://hooks.example.com/plain-http-disallowed',
    ])('blocks %s with SSRF_BLOCKED and never invokes global fetch', async (badUrl) => {
      process.env.OPS_ALERT_WEBHOOK_URL = badUrl;
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200 } as Response);
      const jobs = buildJobsHarness();

      await expect(jobs.auditStorageSnapshots(7)).rejects.toThrow(BadRequestException);
      await expect(jobs.auditStorageSnapshots(7)).rejects.toThrow(/SSRF_BLOCKED/);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('dispatches valid HTTPS public OPS_ALERT_WEBHOOK_URL with redirect: manual', async () => {
      process.env.OPS_ALERT_WEBHOOK_URL = 'https://hooks.example.com/ops-alert';
      const fetchSpy = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue({ ok: true, status: 200 } as Response);
      const jobs = buildJobsHarness();

      const res = await jobs.auditStorageSnapshots(7);
      expect(res.ok).toBe(false);
      expect(res.webhookDispatched).toBe(true);
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://hooks.example.com/ops-alert',
        expect.objectContaining({
          method: 'POST',
          redirect: 'manual',
        }),
      );
    });
  });

  // ─── F-10: JobsController RBAC Hardening ───────────────────────────────────

  describe('F-10: JobsController restricts POST :job/run strictly to SUPER_ADMIN', () => {
    const reflector = new Reflector();
    const rolesGuard = new RolesGuard(reflector);

    function makeContext(handler: (...args: any[]) => unknown, role: string) {
      return {
        getHandler: () => handler,
        getClass: () => JobsController,
        switchToHttp: () => ({
          getRequest: () => ({ user: { sub: 'u-1', role } }),
        }),
      } as any;
    }

    it('restricts POST :job/run to SUPER_ADMIN only and rejects WAREHOUSE_ADMIN / FINANCE', () => {
      const roles = reflector.getAllAndOverride<string[]>(ROLES_KEY, [
        JobsController.prototype.runNow,
        JobsController,
      ]);
      expect(roles).toEqual(['SUPER_ADMIN']);

      expect(rolesGuard.canActivate(makeContext(JobsController.prototype.runNow, 'SUPER_ADMIN'))).toBe(
        true,
      );
      expect(() =>
        rolesGuard.canActivate(makeContext(JobsController.prototype.runNow, 'WAREHOUSE_ADMIN')),
      ).toThrow(ForbiddenException);
      expect(() =>
        rolesGuard.canActivate(makeContext(JobsController.prototype.runNow, 'FINANCE')),
      ).toThrow(ForbiddenException);
    });

    it('keeps GET /integrations/jobs readable for SUPER_ADMIN, WAREHOUSE_ADMIN, and FINANCE', () => {
      expect(rolesGuard.canActivate(makeContext(JobsController.prototype.health, 'SUPER_ADMIN'))).toBe(
        true,
      );
      expect(
        rolesGuard.canActivate(makeContext(JobsController.prototype.health, 'WAREHOUSE_ADMIN')),
      ).toBe(true);
      expect(rolesGuard.canActivate(makeContext(JobsController.prototype.health, 'FINANCE'))).toBe(true);
      expect(() =>
        rolesGuard.canActivate(makeContext(JobsController.prototype.health, 'OPERATOR')),
      ).toThrow(ForbiddenException);
    });
  });
});
