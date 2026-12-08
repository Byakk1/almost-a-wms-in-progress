/**
 * Compiled in-memory index for RateCard zone prefix lookup and O(log K) binary-search
 * tier matching. Eliminates per-quote DB round-trips and linear scans during monthly
 * billing and high-frequency fee estimation.
 */

export interface IndexedZoneRow {
  origin: string;
  destination: string;
  zone: string;
}

export interface IndexedRateCardItem {
  id: string;
  itemCode: string | null;
  itemName: string | null;
  zone: string | null;
  tierBasis: string;
  rangeStart: unknown;
  rangeEnd: unknown;
  chargeUnit: string;
  unitPrice: unknown;
  minFee: unknown;
  quoteOnRequest: boolean;
  note: string | null;
}

export interface CompiledZoneIndex {
  /** origin -> (normalized destination prefix -> zone) */
  byOrigin: Map<string, Map<string, string>>;
  /** True if the card defines any non-empty origin-partitioned zones. */
  hasOrigins: boolean;
}

export interface CompiledTierBand<T extends IndexedRateCardItem = IndexedRateCardItem> {
  lo: number;
  hi: number;
  item: T;
}

export interface CompiledCardData<T extends IndexedRateCardItem = IndexedRateCardItem> {
  loadedAt: number;
  zones: CompiledZoneIndex | null;
  items: T[];
  /** Sorted buckets keyed by `${itemCode ?? ''}|${zone ?? ''}|${tierBasis ?? ''}` for O(1) slice lookup. */
  byExactFilter: Map<string, T[]>;
}

export function rangeLo(v: unknown): number {
  return v === null || v === undefined ? 0 : Number(v);
}

export function rangeHi(v: unknown): number {
  return v === null || v === undefined ? Infinity : Number(v);
}

/** Build O(1) prefix map per origin for a shipping rate card's zones. */
export function compileZoneIndex(rows: readonly IndexedZoneRow[]): CompiledZoneIndex {
  const byOrigin = new Map<string, Map<string, string>>();
  let hasOrigins = false;
  for (const r of rows) {
    const origin = r.origin ?? '';
    if (origin !== '') hasOrigins = true;
    let map = byOrigin.get(origin);
    if (!map) {
      map = new Map<string, string>();
      byOrigin.set(origin, map);
    }
    map.set(r.destination.replace(/\s+/g, '').toUpperCase(), r.zone);
  }
  return { byOrigin, hasOrigins };
}

/**
 * Longest-prefix zone lookup in O(L) where L is the postcode length (typically <= 7).
 * Mirrors RateCardsService.resolveZone: falls back to origin '' ONLY when the card has
 * no origin-partitioned zones at all.
 */
export function resolveZoneIndexed(
  index: CompiledZoneIndex,
  destination: string,
  origin = '',
): string | null {
  const key = destination.replace(/\s+/g, '').toUpperCase();
  if (!key) return null;

  const primary = index.byOrigin.get(origin);
  if (primary) {
    for (let len = key.length; len > 0; len--) {
      const hit = primary.get(key.slice(0, len));
      if (hit !== undefined) return hit;
    }
  }

  if (origin !== '' && !index.hasOrigins) {
    const fallback = index.byOrigin.get('');
    if (fallback) {
      for (let len = key.length; len > 0; len--) {
        const hit = fallback.get(key.slice(0, len));
        if (hit !== undefined) return hit;
      }
    }
  }

  return null;
}

/**
 * Binary search over sorted contiguous/non-overlapping half-open tier bands [lo, hi).
 * O(log K) vs O(K) linear scan.
 */
export function findTierBinary<T extends IndexedRateCardItem>(
  sortedItems: readonly T[],
  value: number,
): T | undefined {
  if (!Number.isFinite(value) || sortedItems.length === 0) return undefined;
  let left = 0;
  let right = sortedItems.length - 1;
  while (left <= right) {
    const mid = (left + right) >>> 1;
    const item = sortedItems[mid];
    const lo = rangeLo(item.rangeStart);
    const hi = rangeHi(item.rangeEnd);
    if (value < lo) {
      right = mid - 1;
    } else if (value >= hi) {
      left = mid + 1;
    } else {
      return item;
    }
  }
  return undefined;
}

/** Pre-index a card's items so exact (itemCode, zone, tierBasis) queries are O(1). */
export function compileCardItems<T extends IndexedRateCardItem>(
  items: readonly T[],
): Map<string, T[]> {
  const sorted = [...items].sort((a, b) => rangeLo(a.rangeStart) - rangeLo(b.rangeStart));
  const map = new Map<string, T[]>();

  const push = (k: string, item: T) => {
    let arr = map.get(k);
    if (!arr) {
      arr = [];
      map.set(k, arr);
    }
    arr.push(item);
  };

  for (const item of sorted) {
    const ic = item.itemCode ?? '';
    const zn = item.zone ?? '';
    const tb = item.tierBasis ?? '';
    // Index all 8 wildcard combinations of (itemCode?, zone?, tierBasis?) so any quote filter is O(1).
    push(`${ic}|${zn}|${tb}`, item);
    push(`*|${zn}|${tb}`, item);
    push(`${ic}|*|${tb}`, item);
    push(`${ic}|${zn}|*`, item);
    push(`*|*|${tb}`, item);
    push(`*|${zn}|*`, item);
    push(`${ic}|*|*`, item);
    push(`*|*|*`, item);
  }
  return map;
}

export function queryCompiledItems<T extends IndexedRateCardItem>(
  byExactFilter: Map<string, T[]>,
  filter: { itemCode?: string; zone?: string | null; tierBasis?: string },
): T[] {
  const ic = filter.itemCode ?? '*';
  const zn = filter.zone ?? '*';
  const tb = filter.tierBasis ?? '*';
  return byExactFilter.get(`${ic}|${zn}|${tb}`) ?? [];
}
