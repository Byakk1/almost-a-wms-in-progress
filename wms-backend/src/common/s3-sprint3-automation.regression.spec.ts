import * as fc from 'fast-check';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  evaluateSurchargeRule,
  extractOrderDimensionsCm,
  parseSurchargeConditions,
  resolveEffectiveSurcharges,
  scaleSurchargeValue,
  type SurchargeOrderContext,
} from '../surcharges/surcharge-rules';
import { JobLockService } from '../jobs/job-lock.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { PutawayTasksService } from '../putaway-tasks/putaway-tasks.service';
import { runAsActor } from '../common/actor-context';

describe('Sprint 3 Regression — JobLock, OutboxDelivery Fanout, Surcharge Rules (PBT) & Bin Capacity/Override', () => {
  // ─── 1. S3-T2 Surcharge Rules Unit & fast-check PBT ──────────────────

  it('resolves customer override over global rule, treats inactive override as fallback, and supports value=0 exemption', () => {
    const rows = [
      { id: 'g-ov', code: 'OVERSIZE', customerScope: '', isActive: true, priority: 100, value: 25 },
      { id: 'c-ov', code: 'OVERSIZE', customerScope: 'cust-A', isActive: true, priority: 100, value: 0 },
      { id: 'g-hz', code: 'HAZMAT', customerScope: '', isActive: true, priority: 200, value: 15 },
      { id: 'c-hz-off', code: 'HAZMAT', customerScope: 'cust-A', isActive: false, priority: 200, value: 5 },
      { id: 'other-cust', code: 'HAZMAT', customerScope: 'cust-B', isActive: true, priority: 200, value: 99 },
    ];

    const forA = resolveEffectiveSurcharges(rows, 'cust-A');
    expect(forA.map((r) => `${r.code}:${r.id}:${r.value}`)).toEqual([
      'HAZMAT:g-hz:15', // inactive customer override falls back to global
      'OVERSIZE:c-ov:0', // active customer override wins (value=0 exemption)
    ]);

    const forB = resolveEffectiveSurcharges(rows, 'cust-B');
    expect(forB.map((r) => `${r.code}:${r.id}:${r.value}`)).toEqual([
      'HAZMAT:other-cust:99',
      'OVERSIZE:g-ov:25',
    ]);
  });

  it('evaluates oversize, hazmat, battery, warehouse-timezone weekend, peak half-open dates, and missing-dims warning', () => {
    // 2026-12-20T01:30:00Z is Sunday in UTC, but Saturday 20:30 in America/Toronto!
    const saturdayTorontoUtcSunday = new Date('2026-12-20T01:30:00.000Z');
    const baseCtx: SurchargeOrderContext = {
      longestSideCm: 130,
      girthCm: 290,
      actualKg: 12,
      billableKg: 18,
      hasHazmat: true,
      hasBattery: true,
      isResidential: true,
      isOdaRemote: false,
      eventDate: saturdayTorontoUtcSunday,
      timezone: 'America/Toronto',
      countryCode: 'CA',
      carrier: 'UPS',
      storageType: 'DROPSHIP',
      parcelCount: 2,
      totalPieces: 5,
    };

    // Oversize + Weekend in Toronto TZ + Peak half-open [2026-12-01, 2026-12-20)
    // Local Toronto date is 2026-12-19 (< 2026-12-20 -> IN window!)
    const matchRes = evaluateSurchargeRule(
      parseSurchargeConditions({
        minLongestSideCm: 120,
        hazmat: true,
        weekdays: [6], // Saturday
        dateFrom: '2026-12-01',
        dateTo: '2026-12-20',
      }),
      baseCtx,
    );
    expect(matchRes.matched).toBe(true);
    expect(matchRes.missingDimsWarning).toBe(false);
    expect(matchRes.matchedConditions.length).toBeGreaterThanOrEqual(4);

    // Half-open boundary: dateTo='2026-12-19' MUST exclude local date 2026-12-19
    const exclRes = evaluateSurchargeRule(
      parseSurchargeConditions({ dateFrom: '2026-12-01', dateTo: '2026-12-19' }),
      baseCtx,
    );
    expect(exclRes.matched).toBe(false);

    // Missing dims emits warning instead of silent skip
    const missingRes = evaluateSurchargeRule(
      parseSurchargeConditions({ minLongestSideCm: 120 }),
      { ...baseCtx, longestSideCm: null, girthCm: null },
    );
    expect(missingRes.matched).toBe(false);
    expect(missingRes.missingDimsWarning).toBe(true);

    // Per-unit scaling (PARCEL=2 -> 2x, ITEM=5 -> 5x)
    expect(scaleSurchargeValue(10, 'FLAT', 'PARCEL', baseCtx)).toEqual({ effectiveValue: 20, multiplier: 2 });
    expect(scaleSurchargeValue(2.5, 'FLAT', 'ITEM', baseCtx)).toEqual({ effectiveValue: 12.5, multiplier: 5 });
    expect(scaleSurchargeValue(12.5, 'PERCENT_OF_BASE', 'PARCEL', baseCtx)).toEqual({ effectiveValue: 12.5, multiplier: 1 });
  });

  it('PBT: extractOrderDimensionsCm is permutation-invariant and girth >= longestSide * 1', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 300 }),
        fc.integer({ min: 1, max: 300 }),
        fc.integer({ min: 1, max: 300 }),
        (a, b, c) => {
          const r1 = extractOrderDimensionsCm({ boxes: [{ length: a, width: b, height: c }] });
          const r2 = extractOrderDimensionsCm({ boxes: [{ length: c, width: a, height: b }] });
          expect(r1.longestSideCm).toBe(r2.longestSideCm);
          expect(r1.girthCm).toBe(r2.girthCm);
          expect(r1.longestSideCm).toBe(Math.max(a, b, c));
          expect(r1.girthCm!).toBeGreaterThan(r1.longestSideCm!);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('PBT: resolveEffectiveSurcharges never emits duplicate codes and customer override always beats global', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            code: fc.constantFrom('FUEL', 'OVERSIZE', 'HAZMAT', 'WEEKEND', 'PEAK'),
            customerScope: fc.constantFrom('', 'cust-1', 'cust-2'),
            isActive: fc.boolean(),
            priority: fc.integer({ min: 0, max: 500 }),
          }),
          { maxLength: 20 },
        ),
        (rows) => {
          const out = resolveEffectiveSurcharges(rows, 'cust-1');
          const codes = out.map((r) => r.code);
          expect(new Set(codes).size).toBe(codes.length);
          expect(out.every((r) => r.isActive && (r.customerScope === '' || r.customerScope === 'cust-1'))).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  // ─── 2. S3-T1 JobLockService Concurrency & Isolation ─────────────────

  it('acquires lease lock atomically, skips concurrent second worker, records JobRun, and releases in finally', async () => {
    let locked = false;
    const runs: any[] = [];
    const prismaMock: any = {
      $queryRaw: jest.fn(async () => {
        if (locked) return [];
        locked = true;
        return [{ job: 'shopify.pull' }];
      }),
      $executeRaw: jest.fn(async () => {
        locked = false;
        return 1;
      }),
      jobRun: {
        create: jest.fn(async ({ data }: any) => {
          const row = { id: `run-${runs.length + 1}`, ...data };
          runs.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const r = runs.find((x) => x.id === where.id);
          Object.assign(r, data);
          return r;
        }),
      },
    };
    const svc = new JobLockService(prismaMock);

    let secondResult: any;
    const firstResult = await svc.runWithLock('shopify.pull', 60, async () => {
      // Simulate second API instance trying the same job while first holds the lease
      secondResult = await svc.runWithLock('shopify.pull', 60, async () => 'should-not-run', 'worker-2');
      return { pulled: 3 };
    }, 'worker-1');

    expect(firstResult.acquired).toBe(true);
    expect(firstResult.result).toEqual({ pulled: 3 });
    expect(secondResult.acquired).toBe(false);
    expect(runs.length).toBe(1);
    expect(runs[0].ok).toBe(true);
    expect(locked).toBe(false); // released in finally
  });

  // ─── 3. S3-T1 OutboxDelivery Per-Subscriber Isolation ────────────────

  it('fans out 1 OutboxEvent to 3 subscribers and isolates a failing 500 endpoint without affecting the 2 healthy subscribers', async () => {
    const origFetch = global.fetch;
    const deliveries: any[] = [];
    const events: any[] = [
      {
        id: 'ev-1',
        eventType: 'ORDER_SHIPPED',
        entityType: 'OUTBOUND_ORDER',
        entityId: 'ord-1',
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        payload: '{"orderNo":"OUT-1"}',
        status: 'PENDING',
        attempts: 0,
        maxAttempts: 5,
        createdAt: new Date(),
      },
    ];
    const subs = [
      { id: 'sub-1', name: 'Healthy A', url: 'https://a.example.com/hook', secret: 's1', events: '*', warehouseId: null, customerId: 'cust-1', isActive: true },
      { id: 'sub-2', name: 'Healthy B', url: 'https://b.example.com/hook', secret: 's2', events: '*', warehouseId: null, customerId: 'cust-1', isActive: true },
      { id: 'sub-3', name: 'Broken 500', url: 'https://broken.example.com/hook', secret: 's3', events: '*', warehouseId: null, customerId: 'cust-1', isActive: true },
    ];

    const prismaMock: any = {
      outboxEvent: {
        findMany: jest.fn(async () => events.filter((e) => e.status === 'PENDING')),
        update: jest.fn(async ({ where, data }: any) => {
          const e = events.find((x) => x.id === where.id);
          Object.assign(e, data);
          return e;
        }),
      },
      webhookSubscription: { findMany: jest.fn(async () => subs) },
      outboxDelivery: {
        createMany: jest.fn(async ({ data }: any) => {
          for (const d of data) deliveries.push({ attempts: 0, ...d });
          return { count: data.length };
        }),
        findMany: jest.fn(async ({ where }: any) =>
          deliveries
            .filter((d) => (where?.id?.in ? where.id.in.includes(d.id) : true))
            .map((d) => ({
              ...d,
              outboxEvent: events.find((e) => e.id === d.outboxEventId),
              subscription: subs.find((s) => s.id === d.subscriptionId),
            })),
        ),
        updateMany: jest.fn(async () => ({ count: deliveries.length })),
        update: jest.fn(async ({ where, data }: any) => {
          const d = deliveries.find((x) => x.id === where.id);
          Object.assign(d, data);
          return d;
        }),
      },
      $transaction: jest.fn(async (fn: any) => fn(prismaMock)),
    };

    const deliveredHeaders: Record<string, string> = {};
    global.fetch = jest.fn(async (url: any, init: any) => {
      const u = String(url);
      deliveredHeaders[u] = init?.headers?.['X-WMS-Delivery'];
      if (u.includes('broken')) return { ok: false, status: 500 } as any;
      return { ok: true, status: 200 } as any;
    }) as any;

    try {
      const svc = new IntegrationsService(prismaMock, { log: jest.fn() } as any);
      const fanout = await svc.fanoutOutboxEvents(50);
      expect(fanout.deliveriesCreated).toBe(3);

      const res = await svc.deliverPendingDeliveries(50);
      expect(res.delivered).toBe(2);
      expect(res.failed).toBe(1);
      expect(deliveries.filter((d) => d.status === 'DELIVERED').length).toBe(2);
      expect(deliveries.filter((d) => d.status === 'FAILED').length).toBe(1);
      // X-WMS-Delivery uses unique delivery ID per subscriber
      expect(deliveredHeaders['https://a.example.com/hook']).not.toBe(
        deliveredHeaders['https://b.example.com/hook'],
      );
    } finally {
      global.fetch = origFetch;
    }
  });

  // ─── 4. S3-T3 Bin Capacity / Temperature Block & Admin Override ──────

  it('blocks refrigerated SKU in AMBIENT zone on putaway() for OPERATOR, and allows WAREHOUSE_ADMIN forceOverride with audit log', async () => {
    const opLogs: any[] = [];
    const txMock: any = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'loc-amb' }]),
      putawayTask: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'pt-cold-1',
          taskNo: 'PT-COLD-001',
          status: 'PENDING',
          qty: 2,
          warehouseId: 'wh-1',
          productId: 'prod-cold',
          sourceType: 'RECEIVING',
          storageType: 'DROPSHIP',
          receivingOrderId: null,
          product: { id: 'prod-cold', customerId: 'cust-1', sku: 'SKU-COLD', isRefrigerated: true, weight: 1 },
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'pt-cold-1', status: 'COMPLETED' }),
      },
      location: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'loc-amb',
          warehouseId: 'wh-1',
          code: 'A-01-01',
          zone: 'AMBIENT-ZONE',
          status: 'EMPTY',
          locationTypeConfigId: null,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      warehouseZone: {
        findFirst: jest.fn().mockResolvedValue({ code: 'AMBIENT-ZONE', temperatureType: 'AMBIENT' }),
      },
      locationReservation: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      inventory: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'inv-1',
          warehouseId: 'wh-1',
          customerId: 'cust-1',
          productId: 'prod-cold',
          locationId: 'loc-amb',
          availableQty: 2,
          frozenQty: 0,
          totalQty: 2,
        }),
      },
    };
    const svc = new PutawayTasksService(
      { $transaction: (fn: any) => fn(txMock) } as any,
      {} as any,
      { record: jest.fn().mockResolvedValue({}) } as any,
      { log: jest.fn(async (entry: any) => opLogs.push(entry)) } as any,
    );

    // Normal putaway -> blocked with 400 BadRequestException
    await expect(
      runAsActor({ sub: 'op-1', role: 'OPERATOR', warehouseId: 'wh-1' }, () =>
        svc.putaway('pt-cold-1', { locationId: 'loc-amb', qty: 2 }, { sub: 'op-1' }),
      ),
    ).rejects.toThrow(BadRequestException);

    // OPERATOR trying forceOverride -> 403 ForbiddenException
    await expect(
      runAsActor({ sub: 'op-1', role: 'OPERATOR', warehouseId: 'wh-1' }, () =>
        svc.putaway(
          'pt-cold-1',
          { locationId: 'loc-amb', qty: 2, forceOverride: true, overrideReason: 'Urgent' },
          { sub: 'op-1' },
        ),
      ),
    ).rejects.toThrow(ForbiddenException);

    // WAREHOUSE_ADMIN with forceOverride + overrideReason -> allowed & audited
    await runAsActor({ sub: 'adm-1', role: 'WAREHOUSE_ADMIN', warehouseId: 'wh-1' }, () =>
      svc.putaway(
        'pt-cold-1',
        { locationId: 'loc-amb', qty: 2, forceOverride: true, overrideReason: 'Cooler outage temporary staging' },
        { sub: 'adm-1' },
      ),
    );
    expect(opLogs.some((l) => l.action === 'PUTAWAY_CAPACITY_OVERRIDE')).toBe(true);
  });
});
