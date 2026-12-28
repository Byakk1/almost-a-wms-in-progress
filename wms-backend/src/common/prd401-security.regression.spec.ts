import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import {
  assertSafeExternalUrlSync,
  assertSafeExternalUrlWithDns,
  assertValidShopifyDomain,
  isPrivateIp,
  safeDownloadBuffer,
  safeExternalFetch,
} from './safe-http.util';
import { runAsActor } from './actor-context';
import { VasService } from '../vas/vas.service';
import { OperationLogService } from './operation-log.service';
import { CustomersController } from '../customers/customers.controller';
import { AuthService } from '../auth/auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { PublicIpThrottlerGuard } from './guards/principal-throttler.guard';
import { ErpConnectorsService } from '../erp-connectors/erp-connectors.service';

describe('PRD-401 Zero-Trust Security Hardening Regression Suite', () => {
  beforeAll(() => {
    process.env.JWT_SECRET = 'prd401_test_access_secret_at_least_32_characters_long';
    process.env.JWT_REFRESH_SECRET = 'prd401_test_refresh_secret_at_least_32_characters_long';
  });

  describe('1. DNS-Safe SSRF Egress Guard', () => {
    it('blocks private IPv4, IPv6, IPv4-mapped IPv6, metadata, and internal hostnames', () => {
      expect(isPrivateIp('127.0.0.1')).toBe(true);
      expect(isPrivateIp('169.254.169.254')).toBe(true);
      expect(isPrivateIp('10.0.0.5')).toBe(true);
      expect(isPrivateIp('172.16.0.1')).toBe(true);
      expect(isPrivateIp('192.168.1.1')).toBe(true);
      expect(isPrivateIp('100.64.0.1')).toBe(true);
      expect(isPrivateIp('::1')).toBe(true);
      expect(isPrivateIp('::ffff:169.254.169.254')).toBe(true);
      expect(isPrivateIp('::ffff:7f00:1')).toBe(true);
      expect(isPrivateIp('8.8.8.8')).toBe(false);

      expect(() => assertSafeExternalUrlSync('http://127.0.0.1/admin', { allowHttp: true })).toThrow(/SSRF_BLOCKED/);
      expect(() => assertSafeExternalUrlSync('https://169.254.169.254/latest/meta-data')).toThrow(/SSRF_BLOCKED/);
      expect(() => assertSafeExternalUrlSync('https://postgres/db')).toThrow(/SSRF_BLOCKED/);
      expect(() => assertSafeExternalUrlSync('https://user:pass@api.example.com/v1')).toThrow(/SSRF_BLOCKED/);
      expect(() => assertSafeExternalUrlSync('http://api.example.com/v1', { allowHttp: false })).toThrow(/SSRF_BLOCKED/);
    });

    it('strictly enforces *.myshopify.com hostname format', () => {
      expect(assertValidShopifyDomain('https://My-Store-1.myshopify.com/')).toBe('my-store-1.myshopify.com');
      expect(() => assertValidShopifyDomain('evil.com')).toThrow();
      expect(() => assertValidShopifyDomain('169.254.169.254')).toThrow();
      expect(() => assertValidShopifyDomain('store.myshopify.com:8080')).toThrow();
      expect(() => assertValidShopifyDomain('store.myshopify.com/evil')).toThrow();
    });

    it('blocks DNS rebinding domains resolving to loopback, RFC1918, or metadata IPs', async () => {
      await expect(
        assertSafeExternalUrlWithDns('https://rebind.attacker.example/hook', {
          dnsLookupFn: async () => [{ address: '169.254.169.254', family: 4 }],
        }),
      ).rejects.toThrow(/SSRF_BLOCKED/);

      await expect(
        assertSafeExternalUrlWithDns('https://rebind6.attacker.example/hook', {
          dnsLookupFn: async () => [{ address: '::ffff:127.0.0.1', family: 6 }],
        }),
      ).rejects.toThrow(/SSRF_BLOCKED/);

      const okUrl = await assertSafeExternalUrlWithDns('https://hooks.partner.example/event', {
        dnsLookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      });
      expect(okUrl.hostname).toBe('hooks.partner.example');
    });

    it('blocks 3xx redirects and oversized external downloads', async () => {
      const origFetch = global.fetch;
      try {
        global.fetch = jest.fn().mockResolvedValue({
          status: 302,
          ok: false,
          headers: new Headers({ location: 'http://169.254.169.254/latest/meta-data' }),
        } as unknown as Response);

        await expect(
          safeExternalFetch('https://8.8.8.8/hook', { method: 'POST' }, { skipDnsLookup: true }),
        ).rejects.toThrow(/SSRF_REDIRECT_BLOCKED/);

        global.fetch = jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          headers: new Headers({ 'content-length': String(10 * 1024 * 1024) }),
        } as unknown as Response);

        await expect(
          safeDownloadBuffer('https://8.8.8.8/label.pdf', {
            skipDnsLookup: true,
            maxBytes: 1024,
          }),
        ).rejects.toThrow(/EXTERNAL_ASSET_TOO_LARGE/);
      } finally {
        global.fetch = origFetch;
      }
    });
  });

  describe('2. Multi-Warehouse Scope Isolation (VasService, OperationLogService, ErpConnectorsService)', () => {
    it('prevents WAREHOUSE_ADMIN from bypassing warehouse scope via ?customerId= in VasService.list()', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const count = jest.fn().mockResolvedValue(0);
      const prisma = { vasWorkOrder: { findMany, count } } as any;
      const svc = new VasService(prisma, { log: jest.fn() } as any, { record: jest.fn() } as any);

      await runAsActor(
        { sub: 'u_wh_a', role: 'WAREHOUSE_ADMIN', warehouseId: 'WH_A' },
        () => svc.list({ customerId: 'CUST_FROM_WH_B' }),
      );

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            warehouseId: 'WH_A',
            customerId: 'CUST_FROM_WH_B',
          }),
        }),
      );

      // Portal explicit option still scopes strictly to portalCustomerId across warehouses
      findMany.mockClear();
      await runAsActor(
        { sub: 'u_portal', role: 'CUSTOMER', warehouseId: null, customerId: 'CUST_1' },
        () => svc.list({ customerId: 'CUST_OTHER' }, { portalCustomerId: 'CUST_1' }),
      );
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ customerId: 'CUST_1' }),
        }),
      );
      expect(findMany.mock.calls[0][0].where.warehouseId).toBeUndefined();
    });

    it('enforces scopedWarehouseId() on OperationLogService audit queries', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const count = jest.fn().mockResolvedValue(0);
      const prisma = { operationLog: { findMany, count } } as any;
      const opLog = new OperationLogService(prisma);

      await runAsActor(
        { sub: 'u_wh_a', role: 'WAREHOUSE_ADMIN', warehouseId: 'WH_A' },
        () => opLog.listRecent(1, 20),
      );
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ warehouseId: 'WH_A' }) }),
      );

      // Unassigned WAREHOUSE_ADMIN fails closed with empty results
      findMany.mockClear();
      const empty = await runAsActor(
        { sub: 'u_unbound', role: 'WAREHOUSE_ADMIN', warehouseId: null },
        () => opLog.listRecent(1, 20),
      );
      expect(empty.data).toEqual([]);
      expect(findMany).not.toHaveBeenCalled();
    });

    it('enforces warehouse scope and Shopify domain validation on ErpConnectorsService', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const prisma = {
        erpIntegrationApp: { findMany, findUnique: jest.fn(), create: jest.fn() },
        customer: { findUnique: jest.fn().mockResolvedValue({ id: 'c1' }) },
        warehouse: { findUnique: jest.fn().mockResolvedValue({ id: 'WH_A' }) },
      } as any;
      const svc = new ErpConnectorsService(
        prisma,
        { log: jest.fn() } as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await runAsActor(
        { sub: 'u_wh_a', role: 'WAREHOUSE_ADMIN', warehouseId: 'WH_A' },
        () => svc.listApps({}),
      );
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ defaultWarehouseId: 'WH_A' }) }),
      );

      await expect(
        runAsActor(
          { sub: 'u_wh_a', role: 'WAREHOUSE_ADMIN', warehouseId: 'WH_A' },
          () =>
            svc.createApp({
              customerId: 'c1',
              defaultWarehouseId: 'WH_B',
              platform: 'SHOPIFY',
              shopDomainOrAppId: 'valid-store.myshopify.com',
            } as any),
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        runAsActor(
          { sub: 'u_wh_a', role: 'WAREHOUSE_ADMIN', warehouseId: 'WH_A' },
          () =>
            svc.createApp({
              customerId: 'c1',
              defaultWarehouseId: 'WH_A',
              platform: 'SHOPIFY',
              shopDomainOrAppId: '169.254.169.254',
            } as any),
        ),
      ).rejects.toThrow(/myshopify\.com/);
    });
  });

  describe('3. CustomersController Finance-Only SoD', () => {
    it('blocks WAREHOUSE_ADMIN and CUSTOMER_SERVICE from mutating creditLimit or enforcePrepaidHold', async () => {
      const update = jest.fn().mockResolvedValue({ id: 'c1' });
      const ctrl = new CustomersController({ update, create: jest.fn() } as any);

      await expect(
        ctrl.update('c1', { creditLimit: 50000 }, { user: { role: 'WAREHOUSE_ADMIN' } }),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        ctrl.update('c1', { enforcePrepaidHold: false }, { user: { role: 'CUSTOMER_SERVICE' } }),
      ).rejects.toThrow(ForbiddenException);

      // Non-financial contact fields remain editable by CUSTOMER_SERVICE
      await ctrl.update('c1', { contactName: 'Alice' }, { user: { role: 'CUSTOMER_SERVICE' } });
      expect(update).toHaveBeenCalledWith('c1', { contactName: 'Alice' });

      // FINANCE is allowed to edit financial fields
      await ctrl.update('c1', { creditLimit: 25000 }, { user: { role: 'FINANCE' } });
      expect(update).toHaveBeenCalledWith('c1', { creditLimit: 25000 });
    });
  });

  describe('4. Auth Session Hardening (15m JWT, Logout Revocation, Reuse Detection, Lockout, mustChangePassword)', () => {
    it('signs 15m access JWT by default, revokes via tokenVersion on logout, and revokes family on refresh reuse', async () => {
      const jwt = new JwtService();
      const pwHash = await bcrypt.hash('ValidPass123!', 4);
      const userRow = {
        id: 'u1',
        email: 'ops@example.com',
        name: 'Ops',
        role: 'OPERATOR',
        warehouseId: 'WH_A',
        customerId: null,
        isActive: true,
        mustChangePassword: false,
        passwordHash: pwHash,
        tokenVersion: 1,
        failedLoginAttempts: 0,
        lockedUntil: null,
      };
      const refreshRows: any[] = [];
      const txMock = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        user: {
          findUnique: jest.fn().mockResolvedValue(userRow),
          update: jest.fn().mockImplementation(async ({ data }) => {
            if (data.tokenVersion?.increment) userRow.tokenVersion += data.tokenVersion.increment;
            return userRow;
          }),
          updateMany: jest.fn().mockImplementation(async ({ data }) => {
            if (data.tokenVersion?.increment) userRow.tokenVersion += data.tokenVersion.increment;
            return { count: 1 };
          }),
        },
        refreshToken: {
          updateMany: jest.fn().mockImplementation(async ({ where, data }) => {
            let count = 0;
            for (const r of refreshRows) {
              const match =
                (!where.id || r.id === where.id) &&
                (!where.familyId || r.familyId === where.familyId) &&
                (!where.userId || r.userId === where.userId) &&
                (where.revokedAt === undefined || r.revokedAt === where.revokedAt);
              if (match) {
                r.revokedAt = data.revokedAt;
                count += 1;
              }
            }
            return { count };
          }),
          create: jest.fn().mockImplementation(async ({ data }) => {
            refreshRows.push({ ...data, revokedAt: null });
            return data;
          }),
        },
      };
      const prisma = {
        user: {
          findUnique: jest.fn().mockResolvedValue(userRow),
          update: jest.fn().mockResolvedValue(userRow),
        },
        refreshToken: {
          create: txMock.refreshToken.create,
          findUnique: jest.fn().mockImplementation(async ({ where }) =>
            refreshRows.find((r) => r.tokenHash === where.tokenHash) ?? null,
          ),
        },
        $transaction: jest.fn().mockImplementation(async (fn) => fn(txMock)),
      } as any;

      const auth = new AuthService(jwt, prisma, { log: jest.fn() } as any);
      const loginRes = await auth.login('ops@example.com', 'ValidPass123!');
      const decoded = jwt.decode(loginRes.accessToken) as { exp: number; iat: number };
      expect(decoded.exp - decoded.iat).toBe(15 * 60);

      // Rotate refresh token once
      const rotated = await auth.refresh(loginRes.refreshToken);
      expect(rotated.user.mustChangePassword).toBe(false);
      expect(rotated.user.customerId).toBeNull();

      // Replaying the old (revoked) refresh token triggers reuse detection & bumps tokenVersion
      const tvBeforeReplay = userRow.tokenVersion;
      await expect(auth.refresh(loginRes.refreshToken)).rejects.toThrow(/refresh_token/);
      expect(userRow.tokenVersion).toBe(tvBeforeReplay + 1);
      expect(refreshRows.every((r) => r.revokedAt !== null)).toBe(true);

      // Logout increments tokenVersion immediately
      const tvBeforeLogout = userRow.tokenVersion;
      await runAsActor(
        { sub: 'u1', email: 'ops@example.com', role: 'OPERATOR', warehouseId: 'WH_A' },
        () => auth.logout(rotated.refreshToken),
      );
      expect(userRow.tokenVersion).toBe(tvBeforeLogout + 1);
    });

    it('blocks mustChangePassword users in JwtAuthGuard on regular endpoints', async () => {
      const jwt = new JwtService();
      const token = jwt.sign(
        { sub: 'u_reset', email: 'new@example.com', role: 'OPERATOR', warehouseId: 'WH_A', tv: 0 },
        { secret: process.env.JWT_SECRET, expiresIn: '15m' },
      );
      const reflector = new Reflector();
      const prisma = {
        user: {
          findUnique: jest.fn().mockResolvedValue({
            isActive: true,
            email: 'new@example.com',
            role: 'OPERATOR',
            warehouseId: 'WH_A',
            customerId: null,
            mustChangePassword: true,
            tokenVersion: 0,
          }),
        },
      } as any;
      const guard = new JwtAuthGuard(reflector, jwt, prisma);
      const dummyHandler = () => {};
      const dummyClass = class {};
      const ctx = {
        getHandler: () => dummyHandler,
        getClass: () => dummyClass,
        switchToHttp: () => ({
          getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }),
        }),
      } as any;

      await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
    });

    it('does not let forged X-API-Key or Bearer headers bypass PublicIpThrottlerGuard default bucket', async () => {
      const superHandle = jest.spyOn(
        Object.getPrototypeOf(PublicIpThrottlerGuard.prototype),
        'handleRequest',
      );
      superHandle.mockResolvedValue(true);
      try {
        const guard = Object.create(PublicIpThrottlerGuard.prototype);
        guard.reflector = { getAllAndOverride: () => false };
        guard.getRequestResponse = () => ({
          req: { headers: { 'x-api-key': 'bogus-unverified-key' } },
          res: {},
        });

        await guard.handleRequest({
          context: { getHandler: () => {}, getClass: () => {} },
          throttler: { name: 'default' },
        });
        // Forged key MUST be metered by the tight `default` IP bucket (super.handleRequest called)
        expect(superHandle).toHaveBeenCalledTimes(1);

        // A cryptographically valid Bearer JWT bypasses `default` into `nat_burst`
        superHandle.mockClear();
        const validJwt = new JwtService().sign(
          { sub: 'u1' },
          { secret: process.env.JWT_SECRET, expiresIn: '15m' },
        );
        guard.getRequestResponse = () => ({
          req: { headers: { authorization: `Bearer ${validJwt}` } },
          res: {},
        });
        await guard.handleRequest({
          context: { getHandler: () => {}, getClass: () => {} },
          throttler: { name: 'default' },
        });
        expect(superHandle).not.toHaveBeenCalled();
      } finally {
        superHandle.mockRestore();
      }
    });
  });
});
