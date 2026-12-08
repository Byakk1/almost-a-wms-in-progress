/** Service line a receipt's stock is stored under. Each has its own storage rate. */
export const STORAGE_TYPES = ['DROPSHIP', 'FBA'] as const;
export type StorageType = (typeof STORAGE_TYPES)[number];

/** Rate-card item that prices each line (tierBasis STORAGE_DAYS, PER_CBM_DAY). */
export const STORAGE_ITEM_CODE: Record<StorageType, string> = {
  DROPSHIP: 'STORAGE_DROPSHIP',
  FBA: 'STORAGE_FBA',
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Midnight UTC of the day `d` falls on. Billing periods are UTC months. */
export const utcDay = (d: Date) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY_MS);

export const dayDiff = (later: Date, earlier: Date) =>
  Math.round((utcDay(later).getTime() - utcDay(earlier).getTime()) / DAY_MS);

export const isoDay = (d: Date) => d.toISOString().slice(0, 10);

const TO_METRES: Record<string, number> = { cm: 0.01, mm: 0.001, m: 1, in: 0.0254 };

/** Volume of one unit in m³, or null when any side is missing or the unit is unknown. */
export function unitVolumeCbm(p: {
  length: unknown; width: unknown; height: unknown; dimensionUnit: string;
}): number | null {
  const k = TO_METRES[(p.dimensionUnit ?? '').toLowerCase()];
  const sides = [p.length, p.width, p.height].map((v) => (v === null || v === undefined ? NaN : Number(v)));
  if (!k || sides.some((v) => !Number.isFinite(v) || v <= 0)) return null;
  return sides[0] * k * sides[1] * k * sides[2] * k;
}
