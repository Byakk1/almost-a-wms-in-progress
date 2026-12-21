// Labels for the rate card system's enum-like String columns.
// Mirrors wms-backend/src/rate-cards/rate-card.constants.ts — keep in sync.

export const TYPE_LABEL_MAP: Record<string, { en: string; zh: string }> = {
  STORAGE: { en: 'Storage', zh: '仓储' },
  FULFILLMENT: { en: 'Fulfillment', zh: '操作' },
  SHIPPING: { en: 'Shipping', zh: '运费' },
  EXTRA: { en: 'Extra / VAS', zh: '增值' },
};

export const TYPE_LABEL: Record<string, string> = Object.fromEntries(
  Object.entries(TYPE_LABEL_MAP).map(([k, v]) => [k, v.en]),
);

export const TYPE_COLOR: Record<string, string> = {
  STORAGE: 'blue',
  FULFILLMENT: 'green',
  SHIPPING: 'purple',
  EXTRA: 'orange',
};

export const STATUS_LABEL_MAP: Record<string, { en: string; zh: string }> = {
  DRAFT: { en: 'Draft', zh: '草稿' },
  ACTIVE: { en: 'Active', zh: '已启用' },
  ARCHIVED: { en: 'Archived', zh: '已归档' },
};

export const STATUS_LABEL: Record<string, string> = Object.fromEntries(
  Object.entries(STATUS_LABEL_MAP).map(([k, v]) => [k, v.en]),
);

export const STATUS_COLOR: Record<string, string> = {
  DRAFT: 'default',
  ACTIVE: 'success',
  ARCHIVED: 'warning',
};

export const CHARGE_UNIT_LABEL_MAP: Record<string, { en: string; zh: string }> = {
  PER_CBM_DAY: { en: 'CBM · Day', zh: '立方米·天' },
  PER_CBM: { en: 'CBM', zh: '立方米' },
  PER_CUFT_DAY: { en: 'cu.ft · Day', zh: '立方英尺·天 (cu.ft·day)' },
  PER_CUFT: { en: 'cu.ft', zh: '立方英尺 (cu.ft)' },
  PER_KG: { en: 'kg', zh: '公斤 (kg)' },
  PER_LB: { en: 'lb', zh: '磅 (lb)' },
  PER_OZ: { en: 'oz', zh: '盎司 (oz)' },
  PER_PALLET: { en: 'Pallet', zh: '托' },
  PER_CARTON: { en: 'Carton', zh: '箱' },
  PER_CONTAINER: { en: 'Container', zh: '柜' },
  PER_ORDER: { en: 'Order', zh: '单' },
  PER_ITEM: { en: 'Item', zh: '件' },
  PER_LABEL: { en: 'Label', zh: '张' },
};

export const CHARGE_UNIT_LABEL: Record<string, string> = Object.fromEntries(
  Object.entries(CHARGE_UNIT_LABEL_MAP).map(([k, v]) => [k, v.en]),
);

export const TIER_BASIS_LABEL_MAP: Record<string, { en: string; zh: string }> = {
  NONE: { en: 'Flat', zh: '不分档' },
  WEIGHT_KG: { en: 'Weight (kg)', zh: '重量 (kg)' },
  WEIGHT_LB: { en: 'Weight (lb)', zh: '重量 (lb)' },
  WEIGHT_OZ: { en: 'Light Parcel (oz)', zh: '轻小件 (oz)' },
  STORAGE_DAYS: { en: 'Storage Age (days)', zh: '库龄 (天)' },
  VOLUME_CBM: { en: 'Volume (CBM)', zh: '体积 (CBM)' },
  VOLUME_CUFT: { en: 'Volume (cu.ft)', zh: '体积 (cu.ft)' },
  QUANTITY: { en: 'Quantity', zh: '数量' },
};

export const TIER_BASIS_LABEL: Record<string, string> = Object.fromEntries(
  Object.entries(TIER_BASIS_LABEL_MAP).map(([k, v]) => [k, v.en]),
);

// The commercial floor — mirrors MIN_DISCOUNT_RATIO on the backend. The server
// refuses anything below this; the form stops it earlier so the user gets the
// message before a round trip.
export const MIN_DISCOUNT_RATIO = 0.7;
export const MAX_DISCOUNT_RATIO = 1.0;

/** Tier bounds are nullable: null start means 0, null end means unbounded. */
export function bandLabel(start: unknown, end: unknown): string {
  const s = start === null || start === undefined ? 0 : Number(start);
  if (end === null || end === undefined) return `≥ ${trim(s)}`;
  return `${trim(s)} – ${trim(Number(end))}`;
}

/** Bounds are stored at 6dp for lb→kg conversions; trailing zeros help nobody. */
function trim(n: number): string {
  return String(Number(n.toFixed(6)));
}
