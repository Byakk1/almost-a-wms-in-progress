/**
 * Pure 5-field cron matcher with IANA timezone awareness for WaveTemplate scheduling (PRD-307).
 *
 * Standard 5-field syntax: `<minute> <hour> <dayOfMonth> <month> <dayOfWeek>`
 *   - minute:     0-59
 *   - hour:       0-23
 *   - dayOfMonth: 1-31
 *   - month:      1-12
 *   - dayOfWeek:  0-7 (0 and 7 both map to Sunday)
 *
 * Supports `*`, `*\/n`, single integers `k`, ranges `a-b`, stepped ranges `a-b/n`,
 * and comma-separated lists of any of the above.
 */

interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

function parseField(raw: string, min: number, max: number, normalizeDow = false): Set<number> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const out = new Set<number>();

  const parts = trimmed.split(',');
  for (const part of parts) {
    if (!part) return null;
    const slashSplit = part.split('/');
    if (slashSplit.length > 2) return null;
    const rangePart = slashSplit[0];
    const stepStr = slashSplit[1];
    let step = 1;
    if (stepStr !== undefined) {
      if (!/^\d+$/.test(stepStr)) return null;
      step = Number(stepStr);
      if (!Number.isInteger(step) || step < 1) return null;
    }

    let start: number;
    let end: number;
    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart.includes('-')) {
      const [sStr, eStr] = rangePart.split('-');
      if (!/^\d+$/.test(sStr) || !/^\d+$/.test(eStr)) return null;
      start = Number(sStr);
      end = Number(eStr);
      if (start < min || end > max || start > end) return null;
    } else {
      if (!/^\d+$/.test(rangePart)) return null;
      start = Number(rangePart);
      if (start < min || start > max) return null;
      end = stepStr !== undefined ? max : start;
    }

    for (let v = start; v <= end; v += step) {
      out.add(normalizeDow && v === 7 ? 0 : v);
    }
  }

  return out.size > 0 ? out : null;
}

export function parseCronExpression(expr: string): ParsedCron | null {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return null;

  const [mRaw, hRaw, domRaw, monRaw, dowRaw] = fields;
  const minutes = parseField(mRaw, 0, 59);
  const hours = parseField(hRaw, 0, 23);
  const daysOfMonth = parseField(domRaw, 1, 31);
  const months = parseField(monRaw, 1, 12);
  const daysOfWeek = parseField(dowRaw, 0, 7, true);

  if (!minutes || !hours || !daysOfMonth || !months || !daysOfWeek) return null;
  return {
    minutes,
    hours,
    daysOfMonth,
    months,
    daysOfWeek,
    domWildcard: domRaw === '*',
    dowWildcard: dowRaw === '*',
  };
}

export function isValidCronExpression(expr: string): boolean {
  return parseCronExpression(expr) !== null;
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

function zonedParts(date: Date, timezone: string): {
  minute: number;
  hour: number;
  dayOfMonth: number;
  month: number;
  dayOfWeek: number;
} {
  let tz = timezone?.trim() || 'UTC';
  let dtf: Intl.DateTimeFormat;
  try {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
    });
  } catch {
    tz = 'UTC';
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
    });
  }

  const parts = dtf.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const hourRaw = Number(get('hour'));
  return {
    minute: Number(get('minute')),
    hour: hourRaw === 24 ? 0 : hourRaw,
    dayOfMonth: Number(get('day')),
    month: Number(get('month')),
    dayOfWeek: WEEKDAY_MAP[get('weekday')] ?? 0,
  };
}

function matchesParsedCron(parsed: ParsedCron, date: Date, timezone: string): boolean {
  const z = zonedParts(date, timezone);
  if (!parsed.minutes.has(z.minute)) return false;
  if (!parsed.hours.has(z.hour)) return false;
  if (!parsed.months.has(z.month)) return false;

  const domHit = parsed.daysOfMonth.has(z.dayOfMonth);
  const dowHit = parsed.daysOfWeek.has(z.dayOfWeek);
  // Standard Vixie cron semantics: if both DOM and DOW are restricted, either match fires.
  if (!parsed.domWildcard && !parsed.dowWildcard) {
    return domHit || dowHit;
  }
  return domHit && dowHit;
}

/**
 * Returns the latest UTC minute boundary (seconds/ms zeroed) within `[now - (windowMinutes - 1)m, now]`
 * that satisfies `expr` in `timezone`, or `null` if no minute in the window matches.
 */
export function latestMatchedCronMinuteInWindow(
  expr: string,
  now: Date,
  timezone: string = 'UTC',
  windowMinutes: number = 10,
): Date | null {
  const parsed = parseCronExpression(expr);
  if (!parsed) return null;

  const floorNowMs = Math.floor(now.getTime() / 60_000) * 60_000;
  const span = Math.max(1, Math.floor(windowMinutes));
  for (let offset = 0; offset < span; offset += 1) {
    const candidate = new Date(floorNowMs - offset * 60_000);
    if (matchesParsedCron(parsed, candidate, timezone)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Determines whether a WaveTemplate should fire on the current scheduler tick.
 * Fires iff a cron trigger minute exists in the trailing window AND `lastRunAt`
 * is either null or strictly earlier than that trigger minute (deduping within the window).
 */
export function isWaveTemplateDue(params: {
  scheduleCron: string;
  lastRunAt?: Date | string | null;
  timezone?: string | null;
  now?: Date;
  windowMinutes?: number;
}): boolean {
  const now = params.now ?? new Date();
  const matched = latestMatchedCronMinuteInWindow(
    params.scheduleCron,
    now,
    params.timezone || 'UTC',
    params.windowMinutes ?? 10,
  );
  if (!matched) return false;
  if (!params.lastRunAt) return true;
  const lastMs =
    params.lastRunAt instanceof Date
      ? params.lastRunAt.getTime()
      : new Date(params.lastRunAt).getTime();
  if (!Number.isFinite(lastMs)) return true;
  return lastMs < matched.getTime();
}
