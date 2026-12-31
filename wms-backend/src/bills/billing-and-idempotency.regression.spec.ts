import { ConflictException } from '@nestjs/common';
import { delay, lastValueFrom, of, throwError } from 'rxjs';
import { BillsService } from './bills.service';
import { IdempotencyInterceptor } from '../integrations/idempotency.interceptor';
import { releaseOrderFundsHoldInTx } from '../common/wallet-hold.util';

describe('Billing Timezone, ManualCharge Tax & IdempotencyInterceptor Regressions', () => {
  const origEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...origEnv };
  });

  // ─── 1. Storage gapDays uses SNAPSHOT_TIMEZONE local day (not UTC) ─────────
  describe('BillsService.storageCharges() — SNAPSHOT_TIMEZONE parity', () => {
    it('classifies local current day as pendingDays (not gapDays) when UTC has crossed midnight in America/Toronto', async () => {
      process.env.SNAPSHOT_TIMEZONE = 'America/Toronto';
      // 2026-12-17 02:00 UTC == 2026-12-16 21:00 EST (Toronto local day is still 2026-12-16)
      const torontoLateEvening = new Date('2026-12-17T02:00:00.000Z');

      const prisma: any = {
        inventorySnapshotRun: {
          findFirst: jest.fn(async ({ orderBy }) =>
            orderBy?.snapshotDate === 'asc'
              ? { snapshotDate: new Date('2026-12-15T00:00:00.000Z') }
              : null,
          ),
          findMany: jest.fn(async () => [
            { snapshotDate: new Date('2026-12-15T00:00:00.000Z') },
          ]),
        },
        inventoryDailySnapshot: {
          findMany: jest.fn(async () => [
            {
              snapshotDate: new Date('2026-12-15T00:00:00.000Z'),
              warehouseId: 'wh-tor',
              storageType: 'DROPSHIP',
              volumeCbm: 1,
              ageDays: 5,
            },
          ]),
          count: jest.fn(async () => 0),
        },
        inventoryTransaction: { count: jest.fn(async () => 0) },
        warehouse: {
          findMany: jest.fn(async () => [
            { id: 'wh-tor', code: 'WH-CA-TOR', address: 'CA/ON/Toronto' },
          ]),
        },
      };
      const rateCards: any = {
        quote: jest.fn(async () => ({
          rangeStart: 0,
          rangeEnd: 30,
          quoteOnRequest: false,
          unitPrice: 1.0,
          rateCardName: 'Demo Storage',
        })),
      };
      const svc = new BillsService(prisma, rateCards, { log: jest.fn() } as any);

      const res = await (svc as any).storageCharges(
        'cust-1',
        new Date('2026-12-01T00:00:00.000Z'),
        new Date('2027-01-01T00:00:00.000Z'),
        '2026-12-31T23:59:59.999Z',
        jest.fn(),
        torontoLateEvening,
      );

      expect(res.gapDays).toEqual([]);
      expect(res.pendingDays).toContain('2026-12-16');
      expect(res.pendingDays).toContain('2026-12-17');
    });
  });

  // ─── 2. Taxable ManualCharge without warehouse address must NOT silently become tax-exempt ─
  describe('BillsService.preview() — ManualCharge taxable guard', () => {
    const makeBillPrisma = (manualCharges: any[]) => ({
      customer: {
        findUnique: jest.fn(async () => ({ id: 'cust-1', code: 'CUST001', name: 'Alpha' })),
      },
      outboundOrder: { findMany: jest.fn(async () => []) },
      receivingOrder: { findMany: jest.fn(async () => []) },
      returnOrder: { findMany: jest.fn(async () => []) },
      packagingConsumption: { findMany: jest.fn(async () => []) },
      fbaChargeRecord: { findMany: jest.fn(async () => []) },
      manualCharge: { findMany: jest.fn(async () => manualCharges) },
      surcharge: { findMany: jest.fn(async () => []) },
      taxRate: { findMany: jest.fn(async () => []) },
      dictionary: { findMany: jest.fn(async () => []) },
      rateCard: { findFirst: jest.fn(async () => ({ currency: 'CAD' })) },
      inventorySnapshotRun: {
        findFirst: jest.fn(async () => null),
        findMany: jest.fn(async () => []),
      },
      inventoryDailySnapshot: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
      inventoryTransaction: { count: jest.fn(async () => 0) },
    });

    it('flags provisional TAX_REVIEW_ACCEPTED + warning when taxable ManualCharge lacks warehouse address', async () => {
      const prisma: any = makeBillPrisma([
        {
          id: 'mc-1',
          chargeNo: 'MC-261217-0001',
          chargeDate: new Date('2026-12-10T12:00:00.000Z'),
          amount: 100,
          taxable: true,
          chargeType: 'RELABEL',
          description: 'Emergency relabeling',
          warehouse: null,
        },
      ]);
      const svc = new BillsService(prisma, {} as any, { log: jest.fn() } as any);

      const preview = await (svc as any).compute('cust-1', '2026-12', [], []);

      expect(preview.isProvisional).toBe(true);
      expect(preview.pendingConfirmations).toContain('TAX_REVIEW_ACCEPTED');
      expect(preview.warnings.some((w: string) => w.includes('MC-261217-0001') && w.includes('缺少仓库结构化地址'))).toBe(true);
      expect(preview.lines.some((i: any) => i.description?.includes('免税'))).toBe(false);
    });

    it('still bills genuinely tax-exempt ManualCharge (taxable=false) cleanly without unresolved tax review', async () => {
      const prisma: any = makeBillPrisma([
        {
          id: 'mc-2',
          chargeNo: 'MC-261217-0002',
          chargeDate: new Date('2026-12-10T12:00:00.000Z'),
          amount: 50,
          taxable: false,
          chargeType: 'CREDIT_MEMO',
          description: 'Duty reimbursement',
          warehouse: null,
        },
      ]);
      const svc = new BillsService(prisma, {} as any, { log: jest.fn() } as any);

      const preview = await (svc as any).compute('cust-1', '2026-12', [], []);

      expect(preview.isProvisional).toBe(false);
      expect(preview.pendingConfirmations).not.toContain('TAX_REVIEW_ACCEPTED');
      expect(preview.lines.some((i: any) => i.description?.includes('手工应收台账（免税）'))).toBe(true);
    });
  });

  // ─── 3. IdempotencyInterceptor awaits persistence, replays exact match, rejects mismatched payload ─
  describe('IdempotencyInterceptor — replay, conflict & persistence ordering', () => {
    const makeCtx = (req: any, res: any): any => ({
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => res,
      }),
    });

    it('awaits upsert before resolving, replays cached response on exact retry, and rejects payload mismatch with 409', async () => {
      const store = new Map<string, any>();
      const keyOf = (k: any) =>
        `${k.idempotencyKey}|${k.actorScope}|${k.method}|${k.path}`;

      const prisma: any = {
        idempotencyRecord: {
          findUnique: jest.fn(async ({ where }) =>
            store.get(keyOf(where.idempotencyKey_actorScope_method_path)) ?? null,
          ),
          upsert: jest.fn(async ({ where, create }) => {
            // Simulate realistic async DB write latency to verify concatMap awaits completion
            await new Promise((r) => setTimeout(r, 15));
            const k = keyOf(where.idempotencyKey_actorScope_method_path);
            store.set(k, create);
            return create;
          }),
        },
      };

      const interceptor = new IdempotencyInterceptor(prisma);
      const handlerFn = jest.fn(() => of({ ok: true, id: 'ord-123' }));

      const headers1: Record<string, string> = {};
      const res1 = {
        statusCode: 201,
        setHeader: jest.fn((k: string, v: string) => { headers1[k] = v; }),
        status: jest.fn(),
      };
      const req1 = {
        method: 'POST',
        originalUrl: '/api/v1/outbound-orders?foo=1',
        headers: { 'idempotency-key': 'idem-key-001' },
        user: { sub: 'user-1' },
        body: { sku: 'SKU-1', qty: 2 },
      };

      const first = await lastValueFrom(interceptor.intercept(makeCtx(req1, res1), { handle: handlerFn }));
      expect(first).toEqual({ ok: true, id: 'ord-123' });
      expect(handlerFn).toHaveBeenCalledTimes(1);
      // Record MUST already be persisted by the time first response resolves
      expect(store.size).toBe(1);

      // Immediate retry with identical key + body replays without calling handler again
      const headers2: Record<string, string> = {};
      const res2 = {
        statusCode: 200,
        setHeader: jest.fn((k: string, v: string) => { headers2[k] = v; }),
        status: jest.fn(),
      };
      const second = await lastValueFrom(interceptor.intercept(makeCtx(req1, res2), { handle: handlerFn }));
      expect(second).toEqual({ ok: true, id: 'ord-123' });
      expect(handlerFn).toHaveBeenCalledTimes(1);
      expect(headers2['X-Idempotent-Replay']).toBe('true');
      expect(res2.status).toHaveBeenCalledWith(201);

      // Same key with DIFFERENT payload throws 409 Conflict
      const reqConflict = { ...req1, body: { sku: 'SKU-1', qty: 99 } };
      await expect(
        lastValueFrom(interceptor.intercept(makeCtx(reqConflict, res2), { handle: handlerFn })),
      ).rejects.toThrow(ConflictException);
    });

    it('blocks overlapping concurrent requests with same Idempotency-Key via atomic in-flight lock and releases lock on handler error', async () => {
      const store = new Map<string, any>();
      const keyOf = (k: any) =>
        `${k.idempotencyKey}|${k.actorScope}|${k.method}|${k.path}`;

      const prisma: any = {
        idempotencyRecord: {
          create: jest.fn(async ({ data }) => {
            const k = keyOf(data);
            if (store.has(k)) {
              const err: any = new Error('Unique constraint failed');
              err.code = 'P2002';
              throw err;
            }
            store.set(k, { ...data });
            return data;
          }),
          findUnique: jest.fn(async ({ where }) =>
            store.get(keyOf(where.idempotencyKey_actorScope_method_path)) ?? null,
          ),
          upsert: jest.fn(async ({ where, create, update }) => {
            const k = keyOf(where.idempotencyKey_actorScope_method_path);
            const merged = store.has(k) ? { ...store.get(k), ...update } : { ...create };
            store.set(k, merged);
            return merged;
          }),
          deleteMany: jest.fn(async ({ where }) => {
            const k = keyOf(where);
            const cur = store.get(k);
            if (cur && cur.statusCode === where.statusCode && cur.responseBody === where.responseBody) {
              store.delete(k);
              return { count: 1 };
            }
            return { count: 0 };
          }),
        },
      };

      const interceptor = new IdempotencyInterceptor(prisma);
      const req = {
        method: 'POST',
        originalUrl: '/api/v1/outbound-orders/ord-1/pick',
        headers: { 'idempotency-key': 'pda-offline-key-001' },
        user: { sub: 'op-1' },
        body: { sku: 'SKU-A', qty: 1 },
      };
      const mkRes = () => ({ statusCode: 200, setHeader: jest.fn(), status: jest.fn() });

      // Fire 2 overlapping concurrent requests while handler takes 30ms
      const slowHandler = jest.fn(() => of({ picked: true }).pipe(delay(30)));
      const resInFlight = mkRes();
      const p1 = lastValueFrom(interceptor.intercept(makeCtx(req, mkRes()), { handle: slowHandler }));
      const p2 = lastValueFrom(interceptor.intercept(makeCtx(req, resInFlight), { handle: slowHandler }));

      let caughtInFlight: unknown = null;
      try {
        await p2;
      } catch (err) {
        caughtInFlight = err;
      }
      expect(caughtInFlight).toBeInstanceOf(ConflictException);
      expect((caughtInFlight as ConflictException).getResponse()).toEqual({
        message: '相同 Idempotency-Key 的请求正在处理中，请稍后重试',
        code: 'IDEMPOTENCY_IN_FLIGHT',
      });
      expect(resInFlight.setHeader).toHaveBeenCalledWith('Retry-After', '5');
      const firstResult = await p1;
      expect(firstResult).toEqual({ picked: true });
      expect(slowHandler).toHaveBeenCalledTimes(1);

      // Once completed, retry replays cached response cleanly
      const replayRes = mkRes();
      const thirdResult = await lastValueFrom(interceptor.intercept(makeCtx(req, replayRes), { handle: slowHandler }));
      expect(thirdResult).toEqual({ picked: true });
      expect(slowHandler).toHaveBeenCalledTimes(1);
      expect(replayRes.setHeader).toHaveBeenCalledWith('X-Idempotent-Replay', 'true');

      // When handler fails transiently, in-flight lock is released so next retry succeeds
      const reqFail = { ...req, headers: { 'idempotency-key': 'pda-offline-key-002' } };
      const failingHandler = jest.fn(() => throwError(() => new Error('Transient DB timeout')));
      await expect(
        lastValueFrom(interceptor.intercept(makeCtx(reqFail, mkRes()), { handle: failingHandler })),
      ).rejects.toThrow('Transient DB timeout');
      expect(store.has('pda-offline-key-002|op-1|POST|/api/v1/outbound-orders/ord-1/pick')).toBe(false);

      const recoveryHandler = jest.fn(() => of({ recovered: true }));
      const recovered = await lastValueFrom(
        interceptor.intercept(makeCtx(reqFail, mkRes()), { handle: recoveryHandler }),
      );
      expect(recovered).toEqual({ recovered: true });
      expect(recoveryHandler).toHaveBeenCalledTimes(1);
    });

    it('emits IDEMPOTENCY_IN_FLIGHT + Retry-After: 5 on both acquireInFlightLock race paths (concurrent delete retry & expired reclaim contention)', async () => {
      const p2002 = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      const mkRes = () => ({ statusCode: 200, setHeader: jest.fn(), status: jest.fn() });
      const req = {
        method: 'POST',
        originalUrl: '/api/v1/outbound-orders/ord-2/pick',
        headers: { 'idempotency-key': 'pda-race-key-001' },
        user: { sub: 'op-1' },
        body: { sku: 'SKU-B', qty: 1 },
      };

      // Site 2: P2002 -> findUnique returns null (concurrent delete) -> retry create throws
      const prismaConcurrentDelete: any = {
        idempotencyRecord: {
          create: jest.fn().mockRejectedValue(p2002),
          findUnique: jest.fn().mockResolvedValue(null),
        },
      };
      const resSite2 = mkRes();
      let errSite2: unknown = null;
      try {
        await lastValueFrom(
          new IdempotencyInterceptor(prismaConcurrentDelete).intercept(makeCtx(req, resSite2), {
            handle: () => of({ ok: true }),
          }),
        );
      } catch (err) {
        errSite2 = err;
      }
      expect(errSite2).toBeInstanceOf(ConflictException);
      expect((errSite2 as ConflictException).getResponse()).toEqual({
        message: '相同 Idempotency-Key 的请求正在处理中，请稍后重试',
        code: 'IDEMPOTENCY_IN_FLIGHT',
      });
      expect(resSite2.setHeader).toHaveBeenCalledWith('Retry-After', '5');

      // Site 3: P2002 -> findUnique returns expired row -> updateMany loses reclaim race (count: 0)
      const prismaReclaimRace: any = {
        idempotencyRecord: {
          create: jest.fn().mockRejectedValue(p2002),
          findUnique: jest.fn().mockResolvedValue({
            requestHash: 'old',
            statusCode: 102,
            responseBody: '__IN_FLIGHT__',
            expiresAt: new Date(Date.now() - 10_000),
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
      };
      const resSite3 = mkRes();
      let errSite3: unknown = null;
      try {
        await lastValueFrom(
          new IdempotencyInterceptor(prismaReclaimRace).intercept(makeCtx(req, resSite3), {
            handle: () => of({ ok: true }),
          }),
        );
      } catch (err) {
        errSite3 = err;
      }
      expect(errSite3).toBeInstanceOf(ConflictException);
      expect((errSite3 as ConflictException).getResponse()).toEqual({
        message: '相同 Idempotency-Key 的请求正在处理中，请稍后重试',
        code: 'IDEMPOTENCY_IN_FLIGHT',
      });
      expect(resSite3.setHeader).toHaveBeenCalledWith('Retry-After', '5');
    });
  });

  // ─── 4. releaseOrderFundsHoldInTx locks Customer row FOR UPDATE before mutating frozenBalance ─
  describe('releaseOrderFundsHoldInTx() — Customer row lock ordering', () => {
    it('executes SELECT ... FOR UPDATE on Customer strictly before reading and updating frozenBalance', async () => {
      const callOrder: string[] = [];
      const tx: any = {
        outboundOrder: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'ord-hold-1',
            customerId: 'cust-hold-1',
            estimatedFreezeAmount: 45.5,
            freezeCurrency: 'CAD',
            freezeReleasedAt: null,
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        $executeRaw: jest.fn(async () => {
          callOrder.push('FOR_UPDATE');
          return 1;
        }),
        customer: {
          findUnique: jest.fn(async () => {
            callOrder.push('FIND_CUSTOMER');
            return { frozenBalance: 100 };
          }),
          update: jest.fn(async ({ data }: any) => {
            callOrder.push(`UPDATE_FROZEN:${data.frozenBalance}`);
            return { frozenBalance: data.frozenBalance };
          }),
        },
      };
      const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };

      const released = await releaseOrderFundsHoldInTx(tx, opLog, {
        orderId: 'ord-hold-1',
        orderNo: 'OUT-261218-0001',
        reason: 'order cancelled',
      });

      expect(released).toBe(45.5);
      expect(callOrder).toEqual(['FOR_UPDATE', 'FIND_CUSTOMER', 'UPDATE_FROZEN:54.5']);
    });
  });
});
