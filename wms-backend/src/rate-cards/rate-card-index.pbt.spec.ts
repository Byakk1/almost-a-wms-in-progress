import * as fc from 'fast-check';
import {
  compileCardItems,
  compileZoneIndex,
  findTierBinary,
  IndexedRateCardItem,
  IndexedZoneRow,
  queryCompiledItems,
  rangeHi,
  rangeLo,
  resolveZoneIndexed,
} from './rate-card-index';
import { assertTiersAreSound } from './rate-cards.service';
import { bucketDailySeries } from '../dashboard/dashboard.service';

/** Naive O(Z) linear longest-prefix zone resolver (reference oracle matching pre-optimization code). */
function resolveZoneOracle(
  rows: readonly IndexedZoneRow[],
  destination: string,
  origin = '',
): string | null {
  const key = destination.replace(/\s+/g, '').toUpperCase();
  if (!key) return null;

  const hasOrigins = rows.some((r) => (r.origin ?? '') !== '');
  const searchOrigin = (orig: string): string | null => {
    // Keep last-write-wins semantics matching Map insertion order in compileZoneIndex.
    const candidates = new Map<string, string>();
    for (const r of rows) {
      if ((r.origin ?? '') === orig) {
        candidates.set(r.destination.replace(/\s+/g, '').toUpperCase(), r.zone);
      }
    }
    for (let len = key.length; len > 0; len--) {
      const hit = candidates.get(key.slice(0, len));
      if (hit !== undefined) return hit;
    }
    return null;
  };

  const primary = searchOrigin(origin);
  if (primary !== null) return primary;
  if (origin !== '' && !hasOrigins) return searchOrigin('');
  return null;
}

/** Naive O(K) linear scan tier lookup (reference oracle matching pre-optimization code). */
function findTierOracle<T extends IndexedRateCardItem>(
  items: readonly T[],
  value: number,
): T | undefined {
  if (!Number.isFinite(value)) return undefined;
  return items.find((c) => value >= rangeLo(c.rangeStart) && value < rangeHi(c.rangeEnd));
}

/** Naive O(D * N) daily bucketing (reference oracle matching pre-optimization DashboardService.trend). */
function bucketDailyOracle<T>(
  records: readonly T[],
  starts: readonly number[],
  ends: readonly number[],
  getTs: (r: T) => number,
  getVal: (r: T) => number,
): number[] {
  return starts.map((s, idx) => {
    const e = ends[idx];
    return records
      .filter((r) => {
        const ts = getTs(r);
        return ts >= s && ts < e;
      })
      .reduce((sum, r) => sum + getVal(r), 0);
  });
}

const arbCode = fc.stringMatching(/^[A-Z0-9]{1,6}$/);

const arbZoneRow: fc.Arbitrary<IndexedZoneRow> = fc.record({
  origin: fc.constantFrom('', 'TOR', 'YVR'),
  destination: arbCode,
  zone: fc.constantFrom('Z1', 'Z2', 'Z3', 'Z4', 'REMOTE'),
});

/** Generate a sound contiguous partition [0, b1), [b1, b2), ..., [b_{k-1}, +∞). */
const arbSoundTiers: fc.Arbitrary<IndexedRateCardItem[]> = fc
  .uniqueArray(fc.integer({ min: 1, max: 1000 }), { minLength: 1, maxLength: 15 })
  .map((cuts) => {
    const sorted = [...cuts].sort((a, b) => a - b);
    const boundaries = [0, ...sorted];
    return boundaries.map((start, i) => ({
      id: `tier-${i}`,
      itemCode: 'FREIGHT',
      itemName: `Band ${i}`,
      zone: 'Z1',
      tierBasis: 'WEIGHT_KG',
      rangeStart: start,
      rangeEnd: i === boundaries.length - 1 ? null : boundaries[i + 1],
      chargeUnit: 'PER_ORDER',
      unitPrice: (i + 1) * 5,
      minFee: null,
      quoteOnRequest: false,
      note: null,
    }));
  });

describe('Pillar 1 differential oracle property tests (100x+ optimizations)', () => {
  it('resolveZoneIndexed matches naive linear longest-prefix scan for all zone tables, destinations & origins', () => {
    fc.assert(
      fc.property(
        fc.array(arbZoneRow, { minLength: 0, maxLength: 60 }),
        fc.oneof(arbCode, fc.constant(''), fc.constant('  M5V 3L9  ')),
        fc.constantFrom('', 'TOR', 'YVR', 'MTL'),
        (rows, dest, origin) => {
          const compiled = compileZoneIndex(rows);
          const fast = resolveZoneIndexed(compiled, dest, origin);
          const oracle = resolveZoneOracle(rows, dest, origin);
          expect(fast).toBe(oracle);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('queryCompiledItems matches naive filter + sort for all 8 wildcard filter combinations', () => {
    const arbItem: fc.Arbitrary<IndexedRateCardItem> = fc.record({
      id: fc.uuid(),
      itemCode: fc.constantFrom(null, 'OUTBOUND_HANDLING', 'STORAGE', 'FREIGHT'),
      itemName: fc.constant('Item'),
      zone: fc.constantFrom(null, 'Z1', 'Z2'),
      tierBasis: fc.constantFrom('NONE', 'WEIGHT_KG', 'DAYS'),
      rangeStart: fc.integer({ min: 0, max: 100 }),
      rangeEnd: fc.option(fc.integer({ min: 101, max: 500 }), { nil: null }),
      chargeUnit: fc.constant('PER_ORDER'),
      unitPrice: fc.integer({ min: 1, max: 100 }),
      minFee: fc.constant(null),
      quoteOnRequest: fc.constant(false),
      note: fc.constant(null),
    });

    fc.assert(
      fc.property(
        fc.array(arbItem, { minLength: 0, maxLength: 40 }),
        fc.record({
          itemCode: fc.option(fc.constantFrom('OUTBOUND_HANDLING', 'STORAGE', 'FREIGHT', 'MISSING'), {
            nil: undefined,
          }),
          zone: fc.option(fc.constantFrom('Z1', 'Z2', 'Z9'), { nil: undefined }),
          tierBasis: fc.option(fc.constantFrom('NONE', 'WEIGHT_KG', 'DAYS'), { nil: undefined }),
        }),
        (items, filter) => {
          const idx = compileCardItems(items);
          const fastIds = queryCompiledItems(idx, filter).map((i) => i.id);
          const oracleIds = [...items]
            .sort((a, b) => rangeLo(a.rangeStart) - rangeLo(b.rangeStart))
            .filter(
              (i) =>
                (filter.itemCode === undefined || i.itemCode === filter.itemCode) &&
                (filter.zone === undefined || i.zone === filter.zone) &&
                (filter.tierBasis === undefined || i.tierBasis === filter.tierBasis),
            )
            .map((i) => i.id);
          expect(fastIds).toEqual(oracleIds);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('findTierBinary matches naive linear scan AND sound tiers cover every v >= 0 uniquely', () => {
    fc.assert(
      fc.property(
        arbSoundTiers,
        fc.oneof(
          fc.double({ min: -10, max: 1500, noNaN: true }),
          fc.constant(0),
          fc.constant(Number.NaN),
          fc.constant(Number.POSITIVE_INFINITY),
        ),
        (tiers, value) => {
          // Sound partition must always pass assertTiersAreSound
          expect(() => assertTiersAreSound(tiers)).not.toThrow();

          const fast = findTierBinary(tiers, value);
          const oracle = findTierOracle(tiers, value);
          expect(fast?.id).toBe(oracle?.id);

          if (Number.isFinite(value) && value >= 0) {
            expect(fast).toBeDefined();
            const hits = tiers.filter((t) => value >= rangeLo(t.rangeStart) && value < rangeHi(t.rangeEnd));
            expect(hits).toHaveLength(1);
          } else {
            expect(fast).toBeUndefined();
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('assertTiersAreSound rejects gaps, overlaps, NaN bounds, non-zero start, and closed top band', () => {
    fc.assert(
      fc.property(arbSoundTiers, fc.integer({ min: 1, max: 50 }), (tiers, delta) => {
        // 1. Non-zero start rejected
        const badStart = tiers.map((t, i) => (i === 0 ? { ...t, rangeStart: delta } : t));
        expect(() => assertTiersAreSound(badStart)).toThrow();

        // 2. Closed top band rejected
        const last = tiers[tiers.length - 1];
        const badClosed = tiers.map((t, i) =>
          i === tiers.length - 1 ? { ...t, rangeEnd: Number(last.rangeStart) + delta } : t,
        );
        expect(() => assertTiersAreSound(badClosed)).toThrow();

        // 3. NaN bound rejected (formal counterexample fix)
        const badNaN = tiers.map((t, i) => (i === 0 ? { ...t, rangeEnd: Number.NaN } : t));
        expect(() => assertTiersAreSound(badNaN)).toThrow();

        // 4. Gap / overlap rejected whenever >= 2 bands exist
        if (tiers.length >= 2) {
          const withGap = tiers.map((t, i) =>
            i === 1 ? { ...t, rangeStart: Number(t.rangeStart) + 0.5 } : t,
          );
          expect(() => assertTiersAreSound(withGap)).toThrow();

          const withOverlap = tiers.map((t, i) =>
            i === 1 ? { ...t, rangeStart: Number(t.rangeStart) - 0.5 } : t,
          );
          expect(() => assertTiersAreSound(withOverlap)).toThrow();
        }
      }),
      { numRuns: 100 },
    );
  });

  it('bucketDailySeries matches O(D * N) oracle across variable 23h/24h/25h DST day buckets', () => {
    const DAY_MS = 86_400_000;
    const HOUR_MS = 3_600_000;
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(23, 24, 25), { minLength: 1, maxLength: 40 }),
        fc.array(
          fc.record({
            offsetHours: fc.integer({ min: -48, max: 40 * 25 + 48 }),
            val: fc.integer({ min: 0, max: 1000 }),
          }),
          { minLength: 0, maxLength: 120 },
        ),
        (dayHours, rows) => {
          const origin = Date.UTC(2026, 2, 1);
          const starts: number[] = [];
          const ends: number[] = [];
          let cursor = origin;
          for (const h of dayHours) {
            starts.push(cursor);
            cursor += h * HOUR_MS;
            ends.push(cursor);
          }
          const records = rows.map((r) => ({ ts: origin + r.offsetHours * HOUR_MS + 1234, val: r.val }));
          const fast = bucketDailySeries(records, starts, ends, (r) => r.ts, (r) => r.val);
          const oracle = bucketDailyOracle(records, starts, ends, (r) => r.ts, (r) => r.val);
          expect(fast).toEqual(oracle);
          // Total conservation: sum of buckets equals sum of in-range records
          const inRangeSum = records
            .filter((r) => r.ts >= starts[0] && r.ts < ends[ends.length - 1])
            .reduce((s, r) => s + r.val, 0);
          expect(fast.reduce((s, x) => s + x, 0)).toBe(inRangeSum);
          void DAY_MS;
        },
      ),
      { numRuns: 200 },
    );
  });
});
