import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import {
  assertSafeExternalUrlSync,
  assertSafeExternalUrlWithDns,
  assertValidShopifyDomain,
  isPrivateIp,
  isPrivateIpv4,
  isPrivateIpv6,
  requestWithPinnedIp,
  safeDownloadBuffer,
  safeExternalFetch,
} from './safe-http.util';
import { runAsActor } from './actor-context';
import { VasService } from '../vas/vas.service';
import { computeOperationLogHash, OperationLogService } from './operation-log.service';
import { CustomersController } from '../customers/customers.controller';
import { CustomersService } from '../customers/customers.service';
import { AuthController } from '../auth/auth.controller';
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

    it('blocks NAT64, 6to4, SIIT, deprecated ::127.0.0.1, 198.18/15, Class E, and trailing-dot internal FQDNs', () => {
      for (const ip of [
        '0.0.0.1',
        '192.0.0.1',
        '192.0.2.1',
        '198.18.0.1',
        '198.19.255.254',
        '198.51.100.1',
        '203.0.113.1',
        '240.0.0.1',
        '255.255.255.255',
      ]) {
        expect(isPrivateIpv4(ip)).toBe(true);
        expect(isPrivateIp(ip)).toBe(true);
        expect(() => assertSafeExternalUrlSync(`https://${ip}/hook`)).toThrow(/SSRF_BLOCKED/);
      }

      for (const ip6 of [
        '::127.0.0.1',
        '::169.254.169.254',
        '::ffff:0:127.0.0.1',
        '::ffff:0:169.254.169.254',
        '0000:0000:0000:0000:0000:ffff:a9fe:a9fe',
        '64:ff9b::169.254.169.254',
        '64:ff9b:1::1',
        '2002:a9fe:a9fe::',
        '2002:7f00:0001::',
        '2001:0000::1',
        '100::1',
        '2001:db8::1',
        'fec0::1',
        'fe80::1',
        'fc00::1',
        'ff02::1',
      ]) {
        expect(isPrivateIpv6(ip6)).toBe(true);
        expect(isPrivateIp(ip6)).toBe(true);
        expect(() => assertSafeExternalUrlSync(`https://[${ip6}]/hook`)).toThrow(/SSRF_BLOCKED/);
      }

      expect(isPrivateIp('2606:4700:4700::1111')).toBe(false);
      expect(isPrivateIp('::ffff:8.8.8.8')).toBe(false);
      expect(isPrivateIp('::ffff:0:8.8.8.8')).toBe(false);

      for (const fqdn of [
        'localhost.',
        'sub.localhost.',
        'printer.local.',
        'meta.internal.',
        '1.0.0.127.in-addr.arpa.',
        'postgres.',
      ]) {
        expect(() => assertSafeExternalUrlSync(`https://${fqdn}/admin`)).toThrow(/SSRF_BLOCKED/);
      }
    });

    it('pins validated DNS IP at socket layer (requestWithPinnedIp loopback + safeExternalFetch single-lookup TLS SNI)', async () => {
      // 1. Real loopback TCP proof: unresolvable .invalid domain connects directly to pinned 127.0.0.1
      const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, host: req.headers.host }));
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address() as { port: number };
      try {
        const resp = await requestWithPinnedIp(
          new URL(`http://backend-pin-proof.invalid:${addr.port}/ping`),
          { method: 'GET' },
          { address: '127.0.0.1', family: 4 },
          5000,
        );
        expect(resp.status).toBe(200);
        const body = (await resp.json()) as { ok: boolean; host: string };
        expect(body).toEqual({ ok: true, host: `backend-pin-proof.invalid:${addr.port}` });
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }

      // 2. End-to-end safeExternalFetch proof: dnsLookupFn called strictly once & pinned into https.request lookup + SNI
      let dnsCalls = 0;
      let capturedOpts: https.RequestOptions | null = null;
      const httpsSpy = jest.spyOn(https, 'request').mockImplementation(((
        options: https.RequestOptions,
        cb?: (res: http.IncomingMessage) => void,
      ) => {
        capturedOpts = options;
        const req = new EventEmitter() as unknown as http.ClientRequest;
        req.end = (() => {
          const res = new EventEmitter() as unknown as http.IncomingMessage;
          res.statusCode = 200;
          res.statusMessage = 'OK';
          res.headers = { 'content-type': 'application/json' };
          res.pause = () => res;
          res.resume = () => res;
          res.destroy = () => res;
          cb?.(res);
          queueMicrotask(() => {
            res.emit('data', Buffer.from(JSON.stringify({ verified: true }), 'utf8'));
            res.emit('end');
          });
          return req;
        }) as unknown as http.ClientRequest['end'];
        return req;
      }) as unknown as typeof https.request);

      try {
        const resp = await safeExternalFetch(
          'https://hooks.partner.example./event',
          { method: 'POST', body: JSON.stringify({ id: 1 }) },
          {
            allowedHostSuffixes: ['partner.example'],
            dnsLookupFn: async () => {
              dnsCalls += 1;
              return dnsCalls === 1
                ? [{ address: '93.184.216.34', family: 4 }]
                : [{ address: '169.254.169.254', family: 4 }];
            },
          },
        );
        expect(resp.status).toBe(200);
        expect(await resp.json()).toEqual({ verified: true });
        expect(dnsCalls).toBe(1);
        expect(capturedOpts).not.toBeNull();
        expect((capturedOpts as unknown as https.RequestOptions).servername).toBe('hooks.partner.example');

        const lookupFn = (capturedOpts as unknown as https.RequestOptions).lookup!;
        const pinnedAll = await new Promise<unknown>((resolve, reject) => {
          lookupFn('hooks.partner.example', { all: true }, (err, records) =>
            err ? reject(err) : resolve(records),
          );
        });
        expect(pinnedAll).toEqual([{ address: '93.184.216.34', family: 4 }]);
      } finally {
        httpsSpy.mockRestore();
      }
    });

    it('decompresses gzip/br/stacked responses, strips encoding/length headers, and aborts gzip-bombs exceeding maxBytes', async () => {
      const gzipJson = gzipSync(
        Buffer.from(JSON.stringify({ ok: true, vendor: 'shopify', compressed: true }), 'utf8'),
      );
      const brotliJson = brotliCompressSync(
        Buffer.from(JSON.stringify({ ok: true, codec: 'br' }), 'utf8'),
      );
      const stackedJson = gzipSync(
        deflateSync(Buffer.from(JSON.stringify({ ok: true, stacked: true }), 'utf8')),
      );
      // ~350 bytes compressed, 256 KB decompressed -> exceeds maxBytes=4096 even though compressed Content-Length < 4096
      const gzipBomb = gzipSync(Buffer.alloc(256 * 1024, 0x41));
      expect(gzipBomb.byteLength).toBeLessThan(4096);

      const server = http.createServer((req, res) => {
        if (req.method === 'HEAD') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Encoding': 'gzip',
            'Content-Length': String(gzipJson.byteLength),
          });
          res.end();
          return;
        }
        if (req.url === '/gzip-json') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Encoding': 'gzip',
            'Content-Length': String(gzipJson.byteLength),
          });
          res.end(gzipJson);
          return;
        }
        if (req.url === '/br-json') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Encoding': 'br',
            'Content-Length': String(brotliJson.byteLength),
          });
          res.end(brotliJson);
          return;
        }
        if (req.url === '/stacked-json') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Encoding': 'deflate, gzip',
            'Content-Length': String(stackedJson.byteLength),
          });
          res.end(stackedJson);
          return;
        }
        if (req.url === '/gzip-bomb') {
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Encoding': 'gzip',
            'Content-Length': String(gzipBomb.byteLength),
          });
          res.end(gzipBomb);
          return;
        }
        res.writeHead(404);
        res.end();
      });

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as { port: number };
      const origHttpRequest = http.request.bind(http);
      const httpSpy = jest.spyOn(http, 'request').mockImplementation(((
        options: http.RequestOptions,
        cb?: (res: http.IncomingMessage) => void,
      ) => {
        // Redirect the validated pinned socket target to our local test server while exercising real node:http + node:zlib
        return origHttpRequest(
          {
            ...options,
            lookup: (_host, opts, done) => {
              if (typeof opts === 'function') {
                (opts as (err: NodeJS.ErrnoException | null, addr: string, fam: number) => void)(
                  null,
                  '127.0.0.1',
                  4,
                );
                return;
              }
              if (opts && typeof opts === 'object' && opts.all) {
                (
                  done as unknown as (
                    err: NodeJS.ErrnoException | null,
                    records: Array<{ address: string; family: number }>,
                  ) => void
                )(null, [{ address: '127.0.0.1', family: 4 }]);
                return;
              }
              done(null, '127.0.0.1', 4);
            },
          },
          cb,
        );
      }) as unknown as typeof http.request);

      const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
      try {
        // 1. safeExternalFetch decompresses Content-Encoding: gzip JSON & strips encoding/length headers
        const gzResp = await safeExternalFetch(
          `http://compressed.partner.example:${port}/gzip-json`,
          { method: 'GET' },
          { allowHttp: true, dnsLookupFn: publicDns },
        );
        expect(gzResp.status).toBe(200);
        expect(gzResp.headers.get('content-encoding')).toBeNull();
        expect(gzResp.headers.get('content-length')).toBeNull();
        expect(await gzResp.json()).toEqual({ ok: true, vendor: 'shopify', compressed: true });

        // 2. Brotli decompression
        const brResp = await safeExternalFetch(
          `http://compressed.partner.example:${port}/br-json`,
          { method: 'GET' },
          { allowHttp: true, dnsLookupFn: publicDns },
        );
        expect(brResp.headers.get('content-encoding')).toBeNull();
        expect(await brResp.json()).toEqual({ ok: true, codec: 'br' });

        // 3. Stacked encodings ("deflate, gzip" decoded in reverse order)
        const stackedResp = await safeExternalFetch(
          `http://compressed.partner.example:${port}/stacked-json`,
          { method: 'GET' },
          { allowHttp: true, dnsLookupFn: publicDns },
        );
        expect(await stackedResp.json()).toEqual({ ok: true, stacked: true });

        // 4. HEAD request skips decompression and preserves headers
        const headResp = await safeExternalFetch(
          `http://compressed.partner.example:${port}/gzip-json`,
          { method: 'HEAD' },
          { allowHttp: true, dnsLookupFn: publicDns },
        );
        expect(headResp.status).toBe(200);
        expect(headResp.headers.get('content-encoding')).toBe('gzip');

        // 5. Gzip-bomb defense: compressed Content-Length < 4096, decompressed 256 KB -> rejected by safeDownloadBuffer
        await expect(
          safeDownloadBuffer(`http://compressed.partner.example:${port}/gzip-bomb`, {
            allowHttp: true,
            dnsLookupFn: publicDns,
            maxBytes: 4096,
          }),
        ).rejects.toThrow(/EXTERNAL_ASSET_TOO_LARGE/);
      } finally {
        httpSpy.mockRestore();
        await new Promise<void>((resolve) => server.close(() => resolve()));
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

  describe('3. CustomersController & CustomersService Finance-Only SoD (Diff-Checked)', () => {
    it('allows non-Finance full-form edits when financial fields are unchanged, and blocks actual mutations', async () => {
      const existingCustomer = {
        id: 'c1',
        code: 'CUST001',
        name: 'Alpha',
        contactName: 'Old',
        phone: '123',
        status: 'ACTIVE',
        settlementType: 'prepaid',
        billingCurrency: 'CAD',
        creditLimit: 5000,
        balance: 0,
        frozenBalance: 0,
        customDimDivisor: 5000,
        enforcePrepaidHold: true,
        minMonthlyCharge: 100,
        freeStorageDays: 30,
        invoiceLocale: 'en-US',
        salesOwnerId: null,
        departmentId: null,
        createdAt: new Date(),
      };
      const tx = {
        customer: {
          findUnique: jest.fn().mockResolvedValue(existingCustomer),
          update: jest.fn().mockImplementation(async ({ data }) => ({ ...existingCustomer, ...data })),
        },
      };
      const prisma = { $transaction: jest.fn(async (fn) => fn(tx)) } as any;
      const svc = new CustomersService(prisma, { log: jest.fn() } as any);
      const ctrl = new CustomersController(svc);

      // P1-2: Non-Finance submitting full form with unchanged creditLimit/enforcePrepaidHold succeeds
      await ctrl.update(
        'c1',
        {
          phone: '999-8888',
          creditLimit: 5000,
          enforcePrepaidHold: true,
          minMonthlyCharge: 100,
          freeStorageDays: 30,
          billingCurrency: 'CAD',
          customDimDivisor: 5000,
        },
        { user: { role: 'WAREHOUSE_ADMIN' } },
      );
      expect(tx.customer.update).toHaveBeenCalledTimes(1);

      // Actual change to creditLimit by WAREHOUSE_ADMIN is blocked (403)
      await expect(
        ctrl.update('c1', { creditLimit: 50000 }, { user: { role: 'WAREHOUSE_ADMIN' } }),
      ).rejects.toThrow(ForbiddenException);

      // Actual change to enforcePrepaidHold by CUSTOMER_SERVICE is blocked (403)
      await expect(
        ctrl.update('c1', { enforcePrepaidHold: false }, { user: { role: 'CUSTOMER_SERVICE' } }),
      ).rejects.toThrow(ForbiddenException);

      // FINANCE is allowed to mutate financial fields
      await ctrl.update('c1', { creditLimit: 25000 }, { user: { role: 'FINANCE' } });
      expect(tx.customer.update).toHaveBeenCalledTimes(2);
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
      const decoded: { exp: number; iat: number } = jwt.decode(loginRes.accessToken);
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

    it('[P1-1] sets Secure cookie based on request HTTPS / X-Forwarded-Proto instead of hardcoding NODE_ENV=production', async () => {
      const prevEnv = process.env.NODE_ENV;
      const prevSecure = process.env.COOKIE_SECURE;
      process.env.NODE_ENV = 'production';
      delete process.env.COOKIE_SECURE;
      try {
        const ctrl = new AuthController({
          login: jest.fn().mockResolvedValue({
            accessToken: 'a',
            refreshToken: 'r',
            user: { id: 'u1' },
          }),
        } as any);

        const httpRes = { cookie: jest.fn() } as any;
        await ctrl.login(
          { email: 'a@b.com', password: 'pw' },
          { secure: false, headers: {} } as any,
          httpRes,
        );
        expect(httpRes.cookie).toHaveBeenCalledWith(
          'cherry_refresh_token',
          'r',
          expect.objectContaining({ httpOnly: true, secure: false }),
        );

        const httpsRes = { cookie: jest.fn() } as any;
        await ctrl.login(
          { email: 'a@b.com', password: 'pw' },
          { secure: false, headers: { 'x-forwarded-proto': 'https' } } as any,
          httpsRes,
        );
        expect(httpsRes.cookie).toHaveBeenCalledWith(
          'cherry_refresh_token',
          'r',
          expect.objectContaining({ httpOnly: true, secure: true }),
        );
      } finally {
        if (prevEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevEnv;
        if (prevSecure === undefined) delete process.env.COOKIE_SECURE;
        else process.env.COOKIE_SECURE = prevSecure;
      }
    });

    it('[P1-3] resets failedLoginAttempts to 1 after lockout expiry instead of immediately re-locking', async () => {
      const jwt = new JwtService();
      const pwHash = await bcrypt.hash('CorrectPass123!', 4);
      const userRow: any = {
        id: 'u_lock',
        email: 'lock@example.com',
        name: 'Lock',
        role: 'OPERATOR',
        warehouseId: 'WH_A',
        customerId: null,
        isActive: true,
        mustChangePassword: false,
        passwordHash: pwHash,
        tokenVersion: 0,
        failedLoginAttempts: 5,
        lockedUntil: new Date(Date.now() - 60_000), // Lockout expired 1 minute ago
      };
      const txMock = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        user: {
          findUnique: jest.fn().mockImplementation(async () => ({
            failedLoginAttempts: userRow.failedLoginAttempts,
            lockedUntil: userRow.lockedUntil,
          })),
          update: jest.fn().mockImplementation(async ({ data }) => {
            if (typeof data.failedLoginAttempts === 'number') {
              userRow.failedLoginAttempts = data.failedLoginAttempts;
            } else if (data.failedLoginAttempts?.increment) {
              userRow.failedLoginAttempts += data.failedLoginAttempts.increment;
            }
            if ('lockedUntil' in data) userRow.lockedUntil = data.lockedUntil;
            return { failedLoginAttempts: userRow.failedLoginAttempts };
          }),
        },
      };
      const prisma = {
        user: { findUnique: jest.fn().mockResolvedValue(userRow) },
        $transaction: jest.fn(async (fn) => fn(txMock)),
      } as any;
      const auth = new AuthService(jwt, prisma, { log: jest.fn() } as any);

      await expect(auth.login('lock@example.com', 'WrongPass')).rejects.toThrow();
      expect(userRow.failedLoginAttempts).toBe(1);
      expect(userRow.lockedUntil).toBeNull();
    });

    it('[P2-2] logout() refuses to revoke another user refresh token family', async () => {
      const updateMany = jest.fn().mockResolvedValue({ count: 0 });
      const prisma = {
        refreshToken: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'rt_victim',
            userId: 'u_victim',
            familyId: 'fam_victim',
          }),
        },
        $transaction: jest.fn(async (fn) =>
          fn({
            refreshToken: { updateMany },
            user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
          }),
        ),
      } as any;
      const auth = new AuthService(new JwtService(), prisma, { log: jest.fn() } as any);

      await runAsActor(
        { sub: 'u_attacker', email: 'atk@example.com', role: 'OPERATOR', warehouseId: 'WH_A' },
        () => auth.logout('victims-refresh-token'),
      );
      // Victim's family MUST NOT be touched
      expect(updateMany).not.toHaveBeenCalled();
    });

    it('[P2-1] verifyHashChain() rejects silent downgrade from hmac: to unkeyed SHA-256 when AUDIT_HMAC_KEY is active', async () => {
      const prevKey = process.env.AUDIT_HMAC_KEY;
      process.env.AUDIT_HMAC_KEY = 'audit_hmac_secret_key_for_prd401_test';
      try {
        const t1 = new Date('2026-12-28T01:00:00.000Z');
        const t2 = new Date('2026-12-28T01:01:00.000Z');
        const h1 = computeOperationLogHash({
          prevHash: 'GENESIS',
          entityType: 'ORDER',
          entityId: 'o1',
          action: 'CREATE',
          beforeData: null,
          afterData: null,
          description: 'first',
          operatorId: 'u1',
          createdAtIso: t1.toISOString(),
        });
        expect(h1.startsWith('hmac:')).toBe(true);

        // Attacker tampers row 2 and writes an unkeyed SHA-256 digest without knowing AUDIT_HMAC_KEY
        const downgradedH2 = createHash('sha256')
          .update(JSON.stringify([h1, 'ORDER', 'o1', 'TAMPER', null, null, 'hacked', 'u1', t2.toISOString()]))
          .digest('hex');

        const prisma = {
          operationLog: {
            count: jest.fn().mockResolvedValue(0),
            // verifyHashChain queries desc and reverses
            findMany: jest.fn().mockResolvedValue([
              {
                id: 'row2',
                entityType: 'ORDER',
                entityId: 'o1',
                action: 'TAMPER',
                beforeData: null,
                afterData: null,
                description: 'hacked',
                operatorId: 'u1',
                prevHash: h1,
                entryHash: downgradedH2,
                createdAt: t2,
              },
              {
                id: 'row1',
                entityType: 'ORDER',
                entityId: 'o1',
                action: 'CREATE',
                beforeData: null,
                afterData: null,
                description: 'first',
                operatorId: 'u1',
                prevHash: 'GENESIS',
                entryHash: h1,
                createdAt: t1,
              },
            ]),
          },
        } as any;
        const opLog = new OperationLogService(prisma);
        const res = await opLog.verifyHashChain(100);
        expect(res.valid).toBe(false);
        expect(res.brokenRows).toContain('row2');
      } finally {
        if (prevKey === undefined) delete process.env.AUDIT_HMAC_KEY;
        else process.env.AUDIT_HMAC_KEY = prevKey;
      }
    });
  });
});
