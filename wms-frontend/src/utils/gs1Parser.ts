/**
 * PRD-403: GS1-128 / FNC1 Barcode Application Identifier (AI) Parser.
 * Supports both human-readable parenthesized strings:
 *   "(01)00614141123452(10)LOT99(17)271231"
 * and raw hardware scanner FNC1 / GS (\x1d) streams with optional symbology prefix (]C1 / ]d2 / ]e0):
 *   "]C101006141411234521727123110LOT99\x1d21SN1001"
 */

export interface Gs1ParsedBarcode {
  isGs1: boolean;
  raw: string;
  /** AI (01) GTIN-14 */
  gtin?: string;
  /** AI (00) SSCC-18 */
  sscc?: string;
  /** AI (10) Batch / Lot number */
  lotNo?: string;
  /** AI (17) Expiry date normalized to ISO YYYY-MM-DD */
  expiryDate?: string;
  /** AI (21) Serial number */
  serialNo?: string;
  /** AI (37) Count / Quantity of trade items */
  qty?: number;
  /** Best candidate code to match against WMS SKU / Barcode dictionary */
  primaryCode: string;
}

const FNC1 = '\x1d';

function parseGs1DateYymmdd(yymmdd: string): string | undefined {
  if (!/^\d{6}$/.test(yymmdd)) return undefined;
  const yy = Number(yymmdd.slice(0, 2));
  const mm = Number(yymmdd.slice(2, 4));
  let dd = Number(yymmdd.slice(4, 6));
  if (mm < 1 || mm > 12) return undefined;
  // GS1 standard: century pivot 2000-2099 for modern WMS expiry dates
  const yyyy = 2000 + yy;
  if (dd === 0) {
    // GS1 rule: DD=00 means last calendar day of the month
    dd = new Date(Date.UTC(yyyy, mm, 0)).getUTCDate();
  }
  const maxDay = new Date(Date.UTC(yyyy, mm, 0)).getUTCDate();
  if (dd < 1 || dd > maxDay) return undefined;
  return `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

function applyAi(result: Gs1ParsedBarcode, ai: string, value: string): void {
  const v = value.trim();
  if (!v) return;
  switch (ai) {
    case '01':
      if (/^\d{14}$/.test(v)) result.gtin = v;
      break;
    case '00':
      if (/^\d{18}$/.test(v)) result.sscc = v;
      break;
    case '10':
      result.lotNo = v;
      break;
    case '17': {
      const iso = parseGs1DateYymmdd(v);
      if (iso) result.expiryDate = iso;
      break;
    }
    case '21':
      result.serialNo = v;
      break;
    case '37': {
      const n = Number(v);
      if (Number.isInteger(n) && n > 0) result.qty = n;
      break;
    }
    default:
      break;
  }
}

export function parseGs1Barcode(rawInput: string): Gs1ParsedBarcode {
  const trimmed = String(rawInput ?? '').trim();
  const base: Gs1ParsedBarcode = { isGs1: false, raw: trimmed, primaryCode: trimmed };
  if (!trimmed) return base;

  // 1. Human-readable parenthesized format: (01)00614141123452(10)LOT99(17)271231
  if (/^\(\d{2,4}\)/.test(trimmed)) {
    const matches = [...trimmed.matchAll(/\((\d{2,4})\)([^(]+)/g)];
    if (matches.length > 0) {
      const parsed: Gs1ParsedBarcode = { isGs1: true, raw: trimmed, primaryCode: trimmed };
      for (const m of matches) {
        applyAi(parsed, m[1], m[2]);
      }
      if (parsed.gtin || parsed.sscc || parsed.lotNo || parsed.expiryDate || parsed.serialNo || parsed.qty) {
        parsed.primaryCode = parsed.gtin || parsed.sscc || trimmed;
        return parsed;
      }
    }
  }

  // 2. Raw scanner stream with symbology prefix (]C1 / ]d2 / ]e0) or FNC1 (\x1d) or canonical leading AI
  let body = trimmed;
  let hasPrefix = false;
  if (/^\](C1|d2|e0|Q3)/i.test(body)) {
    body = body.slice(3);
    hasPrefix = true;
  }
  const hasFnc1 = body.includes(FNC1);
  // Only attempt raw fixed/variable AI parsing when explicitly marked GS1 or clearly multi-AI (e.g. 01 + 14 digits + another AI)
  const looksLikeRawGs1 =
    hasPrefix ||
    hasFnc1 ||
    (/^01\d{14}(10|17|21|37)/.test(body) && body.length > 16) ||
    (/^00\d{18}(10|17|21|37)?$/.test(body) && body.length >= 20);

  if (!looksLikeRawGs1) return base;

  const parsed: Gs1ParsedBarcode = { isGs1: true, raw: trimmed, primaryCode: trimmed };
  let idx = 0;
  let aiCount = 0;

  while (idx < body.length) {
    if (body[idx] === FNC1) {
      idx += 1;
      continue;
    }
    const ai2 = body.slice(idx, idx + 2);
    if (ai2 === '01' && idx + 16 <= body.length) {
      applyAi(parsed, '01', body.slice(idx + 2, idx + 16));
      idx += 16;
      aiCount += 1;
    } else if (ai2 === '00' && idx + 20 <= body.length) {
      applyAi(parsed, '00', body.slice(idx + 2, idx + 20));
      idx += 20;
      aiCount += 1;
    } else if (ai2 === '17' && idx + 8 <= body.length) {
      applyAi(parsed, '17', body.slice(idx + 2, idx + 8));
      idx += 8;
      aiCount += 1;
    } else if (ai2 === '10' || ai2 === '21' || ai2 === '37') {
      const nextSep = body.indexOf(FNC1, idx + 2);
      const end = nextSep === -1 ? body.length : nextSep;
      applyAi(parsed, ai2, body.slice(idx + 2, end));
      idx = nextSep === -1 ? body.length : nextSep + 1;
      aiCount += 1;
    } else {
      break;
    }
  }

  if (aiCount > 0 && (parsed.gtin || parsed.sscc || parsed.lotNo || parsed.expiryDate || parsed.serialNo || parsed.qty)) {
    parsed.primaryCode = parsed.gtin || parsed.sscc || trimmed;
    return parsed;
  }

  return base;
}
