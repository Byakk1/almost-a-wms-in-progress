/**
 * Allowed values for the Rate Card system's enum-like String columns.
 *
 * These are TEXT in Postgres, not enum types — see prisma/sql/rate_card_additive.sql
 * for why. That means the DB will accept anything, so these lists are the ONLY
 * enforcement: keep every write path behind a DTO that @IsIn(...)s against them.
 */

// ─── Card type ──────────────────────────────────────────────────────

export const RATE_CARD_TYPES = ['STORAGE', 'FULFILLMENT', 'SHIPPING', 'EXTRA'] as const;
export type RateCardType = (typeof RATE_CARD_TYPES)[number];

// ─── Card role (P0-1: dual-track SELL vs COST cards) ────────────────
export const RATE_CARD_ROLES = ['SELL', 'COST'] as const;
export type RateCardRole = (typeof RATE_CARD_ROLES)[number];

// ─── Unit system (PRD-304: Metric vs Imperial dual track) ────────────
export const UNIT_SYSTEMS = ['METRIC', 'IMPERIAL'] as const;
export type UnitSystemCode = (typeof UNIT_SYSTEMS)[number];

// ─── Card lifecycle ─────────────────────────────────────────────────

export const RATE_CARD_STATUSES = ['DRAFT', 'PENDING_REVIEW', 'REJECTED', 'ACTIVE', 'ARCHIVED'] as const;
export type RateCardStatus = (typeof RATE_CARD_STATUSES)[number];

// ─── What a price is charged PER ────────────────────────────────────
// Mixed within a single card on purpose: a fulfillment card prices bands 1–12 as
// a flat PER_ORDER figure and the >100kg tail as PER_KG. chargeUnit therefore
// lives on the item, never on the header.

export const CHARGE_UNITS = [
  'PER_CBM_DAY', // 仓储：立方米·天
  'PER_CBM',
  'PER_CUFT_DAY', // PRD-304 美制仓储：立方英尺·天
  'PER_CUFT',
  'PER_KG',
  'PER_LB', // PRD-304 美制重量：每磅
  'PER_OZ', // PRD-304 美制轻小件：每盎司
  'PER_PALLET', // 托
  'PER_CARTON', // 箱
  'PER_CONTAINER', // 柜：20GP / 40HQ / 45HQ
  'PER_ORDER', // 单
  'PER_ITEM', // 件
  'PER_LABEL', // 张
] as const;
export type ChargeUnit = (typeof CHARGE_UNITS)[number];

// ─── What rangeStart/rangeEnd MEASURE ───────────────────────────────
// Without this a tier is dimensionless: `0–15` is days for storage but kilograms
// for fulfillment, and nothing else on the row records which.

export const TIER_BASES = [
  'NONE', // flat price, not a tier
  'WEIGHT_KG',
  'WEIGHT_LB', // PRD-304 美制重量档（磅）
  'WEIGHT_OZ', // PRD-304 美制轻小件档（盎司）
  'STORAGE_DAYS',
  'VOLUME_CBM',
  'VOLUME_CUFT', // PRD-304 美制体积档（立方英尺）
  'QUANTITY',
] as const;
export type TierBasis = (typeof TIER_BASES)[number];

// ─── Contract discount ──────────────────────────────────────────────
// A customer may be assigned a card at a negotiated multiplier. 1.0 = list price;
// MIN_DISCOUNT_RATIO is the commercial hard floor and is NOT a soft default —
// anything below it must be refused, not clamped. Clamping would let a bad
// configuration bill quietly at the floor instead of failing loudly.
//
// Mirrored by the CHECK constraint in prisma/sql/customer_rate_card_discount.sql.

export const MIN_DISCOUNT_RATIO = 0.7;
export const MAX_DISCOUNT_RATIO = 1.0;
