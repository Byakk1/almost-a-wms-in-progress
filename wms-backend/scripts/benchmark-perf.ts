/**
 * Reproducible BEFORE-vs-AFTER performance benchmark suite for Cherry WMS hot paths.
 * Run: cd wms-backend && npx ts-node scripts/benchmark-perf.ts
 */

import { performance } from 'node:perf_hooks';
import {
  compileCardItems,
  compileZoneIndex,
  findTierBinary,
  queryCompiledItems,
  resolveZoneIndexed,
} from '../src/rate-cards/rate-card-index';
import { bucketDailySeries } from '../src/dashboard/dashboard.service';
import { RateCardsService } from '../src/rate-cards/rate-cards.service';
import { OperationLogService, computeOperationLogHash } from '../src/common/operation-log.service';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function benchRateCardPureCpu() {
  // Production scale from Cherry WMS: 15,584 zones, 8,211 tier items
  const origins = ['多伦多', '温哥华'];
  const zones: Array<{ origin: string; destination: string; zone: string }> = [];
  const fsaLetters = 'ABCEGHJKLMNPRSTVXY';
  for (let i = 0; i < 15_584; i++) {
    const origin = origins[i % 2];
    const l1 = fsaLetters[i % fsaLetters.length];
    const d1 = Math.floor(i / fsaLetters.length) % 10;
    const l2 = fsaLetters[Math.floor(i / (fsaLetters.length * 10)) % fsaLetters.length];
    const d2 = Math.floor(i / (fsaLetters.length * 10 * fsaLetters.length)) % 10;
    zones.push({ origin, destination: `${l1}${d1}${l2}${d2}`, zone: `Z${(i % 20) + 1}` });
  }

  const items: Array<any> = [];
  let idx = 0;
  for (let z = 1; z <= 20; z++) {
    // 410 contiguous tiers per zone (~8,200 total items)
    for (let t = 0; t < 410; t++) {
      items.push({
        id: `it-${idx++}`,
        itemCode: 'SHIPPING',
        itemName: 'Shipping',
        zone: `Z${z}`,
        tierBasis: 'WEIGHT_KG',
        rangeStart: t * 0.1,
        rangeEnd: t === 409 ? null : (t + 1) * 0.1,
        chargeUnit: 'PER_ORDER',
        unitPrice: 5 + t * 0.25,
        minFee: null,
        quoteOnRequest: false,
        note: null,
      });
    }
  }

  const queries = Array.from({ length: 2_000 }, (_, i) => ({
    origin: origins[i % 2],
    dest: `${zones[(i * 7) % zones.length].destination}9A`,
    weight: ((i * 13) % 409) * 0.1 + 0.05,
  }));

  // BEFORE: unindexed linear prefix scan + linear tier scan
  const t0 = performance.now();
  let sumBefore = 0;
  for (const q of queries) {
    const key = q.dest.replace(/\s+/g, '').toUpperCase();
    const prefixes = new Set<string>();
    for (let n = key.length; n > 0; n--) prefixes.add(key.slice(0, n));
    const matches = zones.filter((z) => z.origin === q.origin && prefixes.has(z.destination));
    matches.sort((a, b) => b.destination.length - a.destination.length);
    const zone = matches[0]?.zone;
    const item = items.find(
      (it) =>
        it.zone === zone &&
        q.weight >= (it.rangeStart ?? 0) &&
        q.weight < (it.rangeEnd ?? Infinity),
    );
    sumBefore += Number(item?.unitPrice ?? 0);
  }
  const beforeMs = performance.now() - t0;

  // AFTER: compiled O(L) zone Map + O(1) filter bucket + O(log K) binary search
  const tCompile = performance.now();
  const zIndex = compileZoneIndex(zones);
  const iIndex = compileCardItems(items);
  const compileMs = performance.now() - tCompile;

  const t1 = performance.now();
  let sumAfter = 0;
  for (const q of queries) {
    const zone = resolveZoneIndexed(zIndex, q.dest, q.origin);
    const bucket = queryCompiledItems(iIndex, { itemCode: 'SHIPPING', zone, tierBasis: 'WEIGHT_KG' });
    const item = findTierBinary(bucket, q.weight);
    sumAfter += Number(item?.unitPrice ?? 0);
  }
  const afterMs = performance.now() - t1;

  if (Math.abs(sumBefore - sumAfter) > 1e-6) {
    throw new Error(`Mismatch! before=${sumBefore} after=${sumAfter}`);
  }
  return {
    name: 'RateCard Quote CPU (15,584 zones × 8,200 tiers × 2,000 quotes)',
    beforeMs: +beforeMs.toFixed(2),
    afterMs: +afterMs.toFixed(2),
    compileMs: +compileMs.toFixed(2),
    speedup: +(beforeMs / Math.max(afterMs, 0.001)).toFixed(1),
  };
}

async function benchRateCardServiceDbRoundTrips() {
  // Realistic 1ms DB RTT per Prisma query over 500 quotes in a monthly billing run
  const RTT_MS = 1;
  let dbCalls = 0;

  const card = {
    id: 'rc-1',
    name: 'CanadaPost',
    type: 'SHIPPING',
    carrier: 'CANADAPOST',
    currency: 'CAD',
    isDefault: true,
    status: 'ACTIVE',
    effectiveAt: new Date('2025-01-01'),
    expiredAt: null,
  };
  const zoneRows = Array.from({ length: 500 }, (_, i) => ({
    origin: '多伦多',
    destination: `M${i % 10}${String.fromCharCode(65 + (i % 26))}`,
    zone: `Z${(i % 10) + 1}`,
  }));
  const itemRows = Array.from({ length: 200 }, (_, i) => ({
    id: `it-${i}`,
    rateCardId: 'rc-1',
    itemCode: 'SHIPPING',
    itemName: 'Shipping',
    zone: `Z${(i % 10) + 1}`,
    tierBasis: 'WEIGHT_KG',
    rangeStart: Math.floor(i / 10) * 1,
    rangeEnd: Math.floor(i / 10) === 19 ? null : (Math.floor(i / 10) + 1) * 1,
    chargeUnit: 'PER_ORDER',
    unitPrice: 12.5,
    minFee: null,
    quoteOnRequest: false,
    note: null,
  }));

  const prisma = {
    customerRateCard: {
      findMany: async () => {
        dbCalls++;
        await sleep(RTT_MS);
        return [];
      },
    },
    rateCard: {
      findMany: async () => {
        dbCalls++;
        await sleep(RTT_MS);
        return [card];
      },
    },
    shippingZone: {
      findMany: async () => {
        dbCalls++;
        await sleep(RTT_MS);
        return zoneRows;
      },
    },
    rateCardItem: {
      findMany: async () => {
        dbCalls++;
        await sleep(RTT_MS);
        return itemRows;
      },
    },
  } as any;
  const opLog = { log: async () => {} } as any;
  const svc = new RateCardsService(prisma, opLog);

  const atIso = '2026-11-30T23:59:59.000Z';
  const N = 250;

  // BEFORE: cache off (every quote hits DB)
  process.env.RATE_CARD_CACHE = 'off';
  dbCalls = 0;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) {
    await svc.quote({
      type: 'SHIPPING',
      carrier: 'CANADAPOST',
      origin: '多伦多',
      destination: zoneRows[i % zoneRows.length].destination + '1A1',
      tierBasis: 'WEIGHT_KG',
      value: (i % 19) + 0.5,
      quantity: 1,
      at: atIso,
    });
  }
  const beforeMs = performance.now() - t0;
  const beforeQueries = dbCalls;

  // AFTER: compiled cache enabled
  delete process.env.RATE_CARD_CACHE;
  svc.invalidateCache();
  dbCalls = 0;
  const t1 = performance.now();
  for (let i = 0; i < N; i++) {
    await svc.quote({
      type: 'SHIPPING',
      carrier: 'CANADAPOST',
      origin: '多伦多',
      destination: zoneRows[i % zoneRows.length].destination + '1A1',
      tierBasis: 'WEIGHT_KG',
      value: (i % 19) + 0.5,
      quantity: 1,
      at: atIso,
    });
  }
  const afterMs = performance.now() - t1;
  const afterQueries = dbCalls;

  return {
    name: `RateCardsService.quote DB batch (${N} quotes, 1ms RTT)`,
    beforeMs: +beforeMs.toFixed(2),
    afterMs: +afterMs.toFixed(2),
    beforeQueries,
    afterQueries,
    speedup: +(beforeMs / Math.max(afterMs, 0.001)).toFixed(1),
    queryReduction: +(beforeQueries / Math.max(afterQueries, 1)).toFixed(1),
  };
}

function benchDashboardTrend() {
  const DAYS = 365;
  const N = 50_000;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const buckets = Array.from({ length: DAYS }, (_, i) => {
    const start = new Date(today);
    start.setDate(start.getDate() - (DAYS - 1 - i));
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { start, end };
  });
  const startMs = buckets[0].start.getTime();
  const spanMs = buckets[DAYS - 1].end.getTime() - startMs;
  const records = Array.from({ length: N }, (_, i) => ({
    createdAt: new Date(startMs + ((i * 7919) % spanMs)),
    actualQuantity: (i % 25) + 1,
  }));

  // BEFORE: O(DAYS * N)
  const t0 = performance.now();
  const before = buckets.map((b) =>
    records
      .filter((r) => r.createdAt >= b.start && r.createdAt < b.end)
      .reduce((s, r) => s + r.actualQuantity, 0),
  );
  const beforeMs = performance.now() - t0;

  // AFTER: O(N + DAYS) single-pass bucketDailySeries
  const starts = buckets.map((b) => b.start.getTime());
  const ends = buckets.map((b) => b.end.getTime());
  const t1 = performance.now();
  const after = bucketDailySeries(
    records,
    starts,
    ends,
    (r) => r.createdAt.getTime(),
    (r) => r.actualQuantity,
  );
  const afterMs = performance.now() - t1;

  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new Error('Dashboard trend bucket mismatch!');
  }
  return {
    name: `DashboardService.trend (${DAYS} days × ${N.toLocaleString()} rows)`,
    beforeMs: +beforeMs.toFixed(2),
    afterMs: +afterMs.toFixed(2),
    speedup: +(beforeMs / Math.max(afterMs, 0.001)).toFixed(1),
  };
}

async function benchAuditChainVerify() {
  const N = 250;
  const RTT_MS = 1;
  const rows = Array.from({ length: N }, (_, i) => {
    const prevHash = `external-parent-${i}`;
    const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, i));
    const entryHash = computeOperationLogHash({
      prevHash,
      entityType: 'ORDER',
      entityId: `ord-${i}`,
      action: 'CREATE',
      beforeData: null,
      afterData: '{"ok":true}',
      description: 'bench',
      operatorId: 'u-1',
      createdAtIso: createdAt.toISOString(),
    });
    return {
      id: `log-${i}`,
      entityType: 'ORDER',
      entityId: `ord-${i}`,
      action: 'CREATE',
      beforeData: null,
      afterData: '{"ok":true}',
      description: 'bench',
      operatorId: 'u-1',
      prevHash,
      entryHash,
      createdAt,
    };
  });

  // BEFORE: simulated N+1 findFirst loop (exact old behavior)
  let beforeQueries = 0;
  const t0 = performance.now();
  for (const r of rows) {
    beforeQueries++;
    await sleep(RTT_MS);
    void r.prevHash;
  }
  const beforeMs = performance.now() - t0;

  // AFTER: real OperationLogService.verifyHashChain (single batched findMany)
  let afterQueries = 0;
  const prisma = {
    operationLog: {
      count: async () => 0,
      findMany: async (args: any) => {
        afterQueries++;
        await sleep(RTT_MS);
        if (args?.where?.entryHash?.in) {
          return args.where.entryHash.in.map((h: string) => ({ entryHash: h }));
        }
        return rows;
      },
    },
  } as any;
  const svc = new OperationLogService(prisma);
  const t1 = performance.now();
  const res = await svc.verifyHashChain(N);
  const afterMs = performance.now() - t1;
  if (!res.valid) throw new Error('Expected valid hash chain');

  return {
    name: `OperationLogService.verifyHashChain (${N} external links, 1ms RTT)`,
    beforeMs: +beforeMs.toFixed(2),
    afterMs: +afterMs.toFixed(2),
    beforeQueries,
    afterQueries: afterQueries - 1, // ancestor lookup query count
    speedup: +(beforeMs / Math.max(afterMs, 0.001)).toFixed(1),
  };
}

async function main() {
  const results = [
    await benchRateCardPureCpu(),
    await benchRateCardServiceDbRoundTrips(),
    benchDashboardTrend(),
    await benchAuditChainVerify(),
  ];
  console.log('\n=== CHERRY WMS PERFORMANCE BENCHMARKS (BEFORE vs AFTER) ===');
  console.table(results);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
