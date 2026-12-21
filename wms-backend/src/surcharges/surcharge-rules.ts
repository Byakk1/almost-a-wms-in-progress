import { BadRequestException } from '@nestjs/common';

export const PER_UNIT_VALUES = ['ORDER', 'PARCEL', 'ITEM', 'KG'] as const;
export type PerUnitValue = (typeof PER_UNIT_VALUES)[number];

export interface SurchargeConditions {
  minLongestSideCm?: number;
  minGirthCm?: number;
  minActualKg?: number;
  minBillableKg?: number;
  hazmat?: boolean;
  battery?: boolean;
  residential?: boolean;
  oda?: boolean;
  weekdays?: number[];
  localTimeAfter?: string;
  dateFrom?: string;
  dateTo?: string;
  countries?: string[];
  carriers?: string[];
  storageType?: string;
}

export interface SurchargeOrderContext {
  longestSideCm: number | null;
  girthCm: number | null;
  actualKg: number | null;
  billableKg: number | null;
  hasHazmat: boolean;
  hasBattery: boolean;
  isResidential: boolean;
  isOdaRemote: boolean;
  eventDate: Date | null;
  timezone: string;
  countryCode: string | null;
  carrier: string | null;
  storageType: string | null;
  parcelCount: number;
  totalPieces: number;
}

export interface SurchargeEvaluationResult {
  matched: boolean;
  matchedConditions: string[];
  missingDimsWarning: boolean;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function parseSurchargeConditions(
  raw: string | SurchargeConditions | null | undefined,
): SurchargeConditions {
  if (!raw) return {};
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '{}') return {};
    try {
      obj = JSON.parse(trimmed);
    } catch {
      throw new BadRequestException('附加费触发条件（conditionsJson）不是合法 JSON');
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new BadRequestException('附加费触发条件必须为 JSON 对象');
  }
  const src = obj as Record<string, unknown>;
  const out: SurchargeConditions = {};

  const numField = (key: keyof SurchargeConditions) => {
    const v = src[key];
    if (v === undefined || v === null || v === '') return;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) {
      throw new BadRequestException(`条件字段 ${String(key)} 必须为非负数字`);
    }
    (out as Record<string, unknown>)[key] = n;
  };
  numField('minLongestSideCm');
  numField('minGirthCm');
  numField('minActualKg');
  numField('minBillableKg');

  const boolField = (key: keyof SurchargeConditions) => {
    const v = src[key];
    if (v === undefined || v === null) return;
    if (typeof v !== 'boolean') {
      throw new BadRequestException(`条件字段 ${String(key)} 必须为布尔值`);
    }
    if (v) (out as Record<string, unknown>)[key] = true;
  };
  boolField('hazmat');
  boolField('battery');
  boolField('residential');
  boolField('oda');

  if (src.weekdays !== undefined && src.weekdays !== null) {
    if (!Array.isArray(src.weekdays)) {
      throw new BadRequestException('weekdays 必须为 0..6 的整数数组');
    }
    const days = Array.from(
      new Set(
        src.weekdays.map((d) => {
          const n = Number(d);
          if (!Number.isInteger(n) || n < 0 || n > 6) {
            throw new BadRequestException('weekdays 元素必须为 0(周日)..6(周六) 的整数');
          }
          return n;
        }),
      ),
    ).sort((a, b) => a - b);
    if (days.length > 0) out.weekdays = days;
  }

  if (src.localTimeAfter !== undefined && src.localTimeAfter !== null && src.localTimeAfter !== '') {
    const s = String(src.localTimeAfter).trim();
    if (!TIME_RE.test(s)) {
      throw new BadRequestException('localTimeAfter 格式必须为 HH:mm（例如 17:00）');
    }
    out.localTimeAfter = s;
  }

  if (src.dateFrom !== undefined && src.dateFrom !== null && src.dateFrom !== '') {
    const s = String(src.dateFrom).trim();
    if (!DATE_RE.test(s)) throw new BadRequestException('dateFrom 格式必须为 YYYY-MM-DD');
    out.dateFrom = s;
  }
  if (src.dateTo !== undefined && src.dateTo !== null && src.dateTo !== '') {
    const s = String(src.dateTo).trim();
    if (!DATE_RE.test(s)) throw new BadRequestException('dateTo 格式必须为 YYYY-MM-DD');
    out.dateTo = s;
  }
  if (out.dateFrom && out.dateTo && out.dateTo <= out.dateFrom) {
    throw new BadRequestException('dateTo 必须晚于 dateFrom（半开区间 [dateFrom, dateTo)）');
  }

  if (src.countries !== undefined && src.countries !== null) {
    if (!Array.isArray(src.countries)) throw new BadRequestException('countries 必须为国家代码数组');
    const arr = src.countries.map((c) => String(c).trim().toUpperCase()).filter(Boolean);
    if (arr.length > 0) out.countries = Array.from(new Set(arr));
  }

  if (src.carriers !== undefined && src.carriers !== null) {
    if (!Array.isArray(src.carriers)) throw new BadRequestException('carriers 必须为承运商数组');
    const arr = src.carriers.map((c) => String(c).trim().toUpperCase()).filter(Boolean);
    if (arr.length > 0) out.carriers = Array.from(new Set(arr));
  }

  if (src.storageType !== undefined && src.storageType !== null && src.storageType !== '') {
    out.storageType = String(src.storageType).trim().toUpperCase();
  }

  return out;
}

export function hasAnyConditions(conds: SurchargeConditions): boolean {
  return Object.keys(conds).length > 0;
}

/**
 * Resolve effective surcharges for a customer:
 * - Active customer-specific rule (`customerScope === customerId`) overrides global rule (`customerScope === ''`)
 *   with the same `code`.
 * - Inactive customer overrides are excluded (so deactivating a customer override cleanly falls back to global).
 * - An active customer override with `value === 0` explicitly exempts the customer from that surcharge code.
 */
export function resolveEffectiveSurcharges<
  T extends { code: string; customerScope: string; isActive?: boolean; priority?: number },
>(rows: T[], customerId: string): T[] {
  const byCode = new Map<string, { global?: T; customer?: T }>();
  for (const row of rows) {
    if (row.isActive === false) continue;
    const scope = (row.customerScope ?? '').trim();
    if (scope !== '' && scope !== customerId) continue;
    const key = row.code.toUpperCase();
    const slot = byCode.get(key) ?? {};
    if (scope === customerId) slot.customer = row;
    else slot.global = row;
    byCode.set(key, slot);
  }

  const resolved: T[] = [];
  for (const slot of byCode.values()) {
    const winner = slot.customer ?? slot.global;
    if (winner) resolved.push(winner);
  }

  return resolved.sort((a, b) => {
    const pDiff = Number(b.priority ?? 100) - Number(a.priority ?? 100);
    if (pDiff !== 0) return pDiff;
    return a.code.localeCompare(b.code);
  });
}

export function getLocalTimeParts(
  date: Date,
  timezone: string,
): { localDate: string; weekday: number; localTime: string } {
  let tz = timezone?.trim() || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(date);
  } catch {
    tz = 'UTC';
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const localDate = `${get('year')}-${get('month')}-${get('day')}`;
  const weekday = WEEKDAY_MAP[get('weekday')] ?? date.getUTCDay();
  const hour = get('hour').padStart(2, '0');
  const minute = get('minute').padStart(2, '0');
  return { localDate, weekday, localTime: `${hour}:${minute}` };
}

/**
 * Pure rule predicate evaluator for a single outbound order / event context.
 * All specified conditions are AND-combined.
 */
export function evaluateSurchargeRule(
  conds: SurchargeConditions,
  ctx: SurchargeOrderContext,
): SurchargeEvaluationResult {
  if (!hasAnyConditions(conds)) {
    return { matched: true, matchedConditions: ['UNCONDITIONAL'], missingDimsWarning: false };
  }

  const matchedConditions: string[] = [];

  // Dimension checks — flag missingDimsWarning instead of silently skipping when rule needs dims
  if (conds.minLongestSideCm !== undefined) {
    if (ctx.longestSideCm === null) {
      return { matched: false, matchedConditions: [], missingDimsWarning: true };
    }
    if (ctx.longestSideCm < conds.minLongestSideCm) {
      return { matched: false, matchedConditions: [], missingDimsWarning: false };
    }
    matchedConditions.push(`longestSideCm(${ctx.longestSideCm})>=${conds.minLongestSideCm}`);
  }

  if (conds.minGirthCm !== undefined) {
    if (ctx.girthCm === null) {
      return { matched: false, matchedConditions: [], missingDimsWarning: true };
    }
    if (ctx.girthCm < conds.minGirthCm) {
      return { matched: false, matchedConditions: [], missingDimsWarning: false };
    }
    matchedConditions.push(`girthCm(${ctx.girthCm})>=${conds.minGirthCm}`);
  }

  if (conds.minActualKg !== undefined) {
    if (ctx.actualKg === null || ctx.actualKg < conds.minActualKg) {
      return { matched: false, matchedConditions: [], missingDimsWarning: false };
    }
    matchedConditions.push(`actualKg(${ctx.actualKg})>=${conds.minActualKg}`);
  }

  if (conds.minBillableKg !== undefined) {
    if (ctx.billableKg === null || ctx.billableKg < conds.minBillableKg) {
      return { matched: false, matchedConditions: [], missingDimsWarning: false };
    }
    matchedConditions.push(`billableKg(${ctx.billableKg})>=${conds.minBillableKg}`);
  }

  if (conds.hazmat) {
    if (!ctx.hasHazmat) return { matched: false, matchedConditions: [], missingDimsWarning: false };
    matchedConditions.push('hazmat=true');
  }

  if (conds.battery) {
    if (!ctx.hasBattery) return { matched: false, matchedConditions: [], missingDimsWarning: false };
    matchedConditions.push('battery=true');
  }

  if (conds.residential) {
    if (!ctx.isResidential) return { matched: false, matchedConditions: [], missingDimsWarning: false };
    matchedConditions.push('residential=true');
  }

  if (conds.oda) {
    if (!ctx.isOdaRemote) return { matched: false, matchedConditions: [], missingDimsWarning: false };
    matchedConditions.push('oda=true');
  }

  if (conds.countries && conds.countries.length > 0) {
    const cc = ctx.countryCode?.trim().toUpperCase() ?? '';
    if (!cc || !conds.countries.includes(cc)) {
      return { matched: false, matchedConditions: [], missingDimsWarning: false };
    }
    matchedConditions.push(`country=${cc}`);
  }

  if (conds.carriers && conds.carriers.length > 0) {
    const car = ctx.carrier?.trim().toUpperCase() ?? '';
    if (!car || !conds.carriers.includes(car)) {
      return { matched: false, matchedConditions: [], missingDimsWarning: false };
    }
    matchedConditions.push(`carrier=${car}`);
  }

  if (conds.storageType) {
    const st = ctx.storageType?.trim().toUpperCase() ?? '';
    if (st !== conds.storageType) {
      return { matched: false, matchedConditions: [], missingDimsWarning: false };
    }
    matchedConditions.push(`storageType=${st}`);
  }

  if (conds.weekdays || conds.localTimeAfter || conds.dateFrom || conds.dateTo) {
    if (!ctx.eventDate) {
      return { matched: false, matchedConditions: [], missingDimsWarning: false };
    }
    const { localDate, weekday, localTime } = getLocalTimeParts(ctx.eventDate, ctx.timezone);

    if (conds.weekdays && conds.weekdays.length > 0) {
      if (!conds.weekdays.includes(weekday)) {
        return { matched: false, matchedConditions: [], missingDimsWarning: false };
      }
      matchedConditions.push(`weekday(${ctx.timezone})=${weekday}`);
    }

    if (conds.localTimeAfter) {
      if (localTime < conds.localTimeAfter) {
        return { matched: false, matchedConditions: [], missingDimsWarning: false };
      }
      matchedConditions.push(`localTime(${localTime})>=${conds.localTimeAfter}`);
    }

    // Half-open peak date window [dateFrom, dateTo) — consistent with Z3 I6 tax window convention
    if (conds.dateFrom && localDate < conds.dateFrom) {
      return { matched: false, matchedConditions: [], missingDimsWarning: false };
    }
    if (conds.dateTo && localDate >= conds.dateTo) {
      return { matched: false, matchedConditions: [], missingDimsWarning: false };
    }
    if (conds.dateFrom || conds.dateTo) {
      matchedConditions.push(`date(${localDate}) in [${conds.dateFrom ?? '-inf'},${conds.dateTo ?? '+inf'})`);
    }
  }

  return { matched: true, matchedConditions, missingDimsWarning: false };
}

export function scaleSurchargeValue(
  baseValue: number,
  calcType: string,
  perUnit: string,
  ctx: Pick<SurchargeOrderContext, 'parcelCount' | 'totalPieces' | 'billableKg' | 'actualKg'>,
): { effectiveValue: number; multiplier: number } {
  if (calcType !== 'FLAT') {
    return { effectiveValue: baseValue, multiplier: 1 };
  }
  let multiplier = 1;
  switch ((perUnit || 'ORDER').toUpperCase()) {
    case 'PARCEL':
      multiplier = Math.max(1, ctx.parcelCount || 1);
      break;
    case 'ITEM':
      multiplier = Math.max(1, ctx.totalPieces || 1);
      break;
    case 'KG':
      multiplier = Math.max(0, ctx.billableKg ?? ctx.actualKg ?? 0);
      break;
    default:
      multiplier = 1;
  }
  return {
    effectiveValue: Math.round(baseValue * multiplier * 10000) / 10000,
    multiplier,
  };
}

/** Compute longest side and girth (L + 2*(W + H)) in cm from boxes or package dimensions. */
export function extractOrderDimensionsCm(order: {
  boxes?: Array<{
    length?: unknown;
    width?: unknown;
    height?: unknown;
    lengthCm?: unknown;
    widthCm?: unknown;
    heightCm?: unknown;
  }>;
  packageLength?: unknown;
  packageWidth?: unknown;
  packageHeight?: unknown;
  packageLengthCm?: unknown;
  packageWidthCm?: unknown;
  packageHeightCm?: unknown;
}): { longestSideCm: number | null; girthCm: number | null; parcelCount: number } {
  const candidates: Array<[number, number, number]> = [];
  if (Array.isArray(order.boxes) && order.boxes.length > 0) {
    for (const b of order.boxes) {
      const l = Number(b.length ?? b.lengthCm ?? 0);
      const w = Number(b.width ?? b.widthCm ?? 0);
      const h = Number(b.height ?? b.heightCm ?? 0);
      if (l > 0 && w > 0 && h > 0) candidates.push([l, w, h]);
    }
  }
  if (candidates.length === 0) {
    const l = Number(order.packageLength ?? order.packageLengthCm ?? 0);
    const w = Number(order.packageWidth ?? order.packageWidthCm ?? 0);
    const h = Number(order.packageHeight ?? order.packageHeightCm ?? 0);
    if (l > 0 && w > 0 && h > 0) candidates.push([l, w, h]);
  }
  const parcelCount = Array.isArray(order.boxes) && order.boxes.length > 0 ? order.boxes.length : 1;
  if (candidates.length === 0) {
    return { longestSideCm: null, girthCm: null, parcelCount };
  }

  let maxLongest = 0;
  let maxGirth = 0;
  for (const [a, b, c] of candidates) {
    const sorted = [a, b, c].sort((x, y) => y - x); // [L, W, H] where L >= W >= H
    const longest = sorted[0];
    const girth = sorted[0] + 2 * (sorted[1] + sorted[2]);
    if (longest > maxLongest) maxLongest = longest;
    if (girth > maxGirth) maxGirth = girth;
  }
  return {
    longestSideCm: Math.round(maxLongest * 10) / 10,
    girthCm: Math.round(maxGirth * 10) / 10,
    parcelCount,
  };
}
