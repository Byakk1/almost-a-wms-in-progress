import { Prisma } from '@prisma/client';
import { DEFAULT_VOLUMETRIC_DIVISOR } from '../billing-charges/dim-weight';
import { ConfirmationCode } from './dto/bill.dto';

/**
 * Monthly customer billing.
 *
 * Every figure here comes from a rate card applied to a real recorded event. The
 * previous implementation invented them — a `Math.random()` bill number and three
 * hardcoded amounts (500 / 150.5 / 850.75) presented as a finished invoice.
 *
 * ── What is billed ───────────────────────────────────────────────────
 *
 *   出库操作费  OUTBOUND_HANDLING  per order shipped in the period, by weight
 *   基础运费    SHIPPING           per order, by (postcode → zone, weight)
 *   入库操作费  INBOUND_HANDLING   per receipt completed in the period, by weight
 *   附加费      SURCHARGE          per active Surcharge row (FLAT / % / 实报实销)
 *   销售税      TAX                GST/HST/PST/QST by destination province (E4)
 *
 * ── Tax (E4, PRD §10) ────────────────────────────────────────────────
 *
 * Place of supply = the DESTINATION province for an outbound order, and the
 * WAREHOUSE's province for inbound handling. Rates come from `TaxRate` rows
 * resolved AS OF period end, same as rate cards. Handling follows the main
 * supply's rate (ancillary rule) — it rides in `additionalTaxableBase`.
 *
 * Non-CA destinations hit a 0 % EXPORT row and are FLAGGED for manual review;
 * an unresolvable province is untaxed and flagged. Both keep the bill
 * `isProvisional` until finalize() receives the matching confirmation code — a
 * bill never silently settles at 0 % because nobody looked.
 *
 * ── Provisional bills ────────────────────────────────────────────────
 *
 * `isProvisional` is true while any line is not final: a PASS_THROUGH surcharge
 * (fuel) with no carrier actual, or a review flag above. finalize() is the ONLY
 * path that clears it. mark-paid is allowed on a provisional bill (payment
 * against an escrow-style amount — decision 6); finalize then posts only the
 * delta, so the ledger always sums to the balance.
 *
 * ── Storage (M10) ────────────────────────────────────────────────────
 *
 * Priced per CBM·day by age band (STORAGE_DROPSHIP / STORAGE_FBA, tierBasis
 * STORAGE_DAYS) from the daily stock snapshots: each snapshot row is one lot on
 * one day, charged at the band its age falls in. Taxed at the warehouse's
 * province, like inbound handling.
 *
 * Only days that have a snapshot are charged. A month that ended before the
 * first snapshot ever taken is not billed for storage and says so. Inside the
 * covered range, a day without a snapshot keeps the bill provisional: a day that
 * has not come yet clears itself once its snapshot exists; a day that passed
 * without one needs the STORAGE_GAPS_ACCEPTED confirmation at finalize.
 *
 * ── Unpriceable events are surfaced, never dropped ───────────────────
 *
 * An order with no postcode, a 面议 band, or no applicable card becomes a zero-
 * amount line naming the reason, and is counted in `warnings`. Silently omitting
 * it would under-bill by exactly the amount nobody noticed was missing.
 */

export const BILLABLE_OUTBOUND = ['SHIPPED', 'SIGNED'];
export const BILLABLE_RECEIVING = [
  'COMPLETED', 'PUTAWAY_PENDING', 'PUTAWAY_PARTIAL', 'PUTAWAY_COMPLETED',
];

// cm³ → volumetric kg. Same divisor as BoxesService.measure and FeeService, so a
// parcel is never quoted on one and billed on another.
export const VOLUMETRIC_DIVISOR = DEFAULT_VOLUMETRIC_DIVISOR;
export const WEIGHT_SCALED_UNITS = new Set(['PER_KG', 'PER_LB', 'PER_OZ']);
export const QTY_SCALED_UNITS = new Set(['PER_ITEM', 'PER_CARTON', 'PER_PALLET', 'PER_LABEL']);

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type LineKind = 'BASE' | 'SURCHARGE' | 'TAX' | 'UNPRICED';

export type Line = {
  feeType: string;
  description: string;
  qty: number;
  unitPrice: number;
  totalAmount: number;
  kind: LineKind;
  isProvisional: boolean;
};

export type ChargeDetailDraft = {
  sourceType:
    | 'OUTBOUND_ORDER'
    | 'RECEIVING_ORDER'
    | 'RETURN_ORDER'
    | 'TRANSIT_ORDER'
    | 'PICKUP_ORDER'
    | 'PACKAGING_CONSUMPTION'
    | 'FBA_CHARGE'
    | 'VAS_WORK_ORDER'
    | 'MANUAL_CHARGE'
    | 'STORAGE_SNAPSHOT'
    | 'CONTRACT_MINIMUM';
  sourceId: string;
  sourceNo: string | null;
  feeType: string;
  kind: LineKind;
  description: string | null;
  eventDate: Date | null;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  amount: number;
  currency: string;
  meta?: Prisma.InputJsonValue;
};

export type UnpricedEventDetail = {
  sourceType: string;
  sourceId: string | null;
  sourceNo: string | null;
  reason: string;
  eventDate: Date | null;
};

export type Computed = {
  lines: Line[];
  chargeDetails: ChargeDetailDraft[];
  unpricedDetails: UnpricedEventDetail[];
  total: number;
  warnings: string[];
  isProvisional: boolean;
  /** Codes still awaiting a carrier actual (PASS_THROUGH). */
  pendingCodes: string[];
  /** Confirmation codes still required to clear review flags. */
  pendingConfirmations: ConfirmationCode[];
  /** Reasons nothing supplied at finalize can clear yet (the month is not over). */
  blockers: string[];
  sourceEvents: {
    outboundOrders: number;
    receivingOrders: number;
    returnOrders: number;
    transitOrders?: number;
    pickupOrders?: number;
    packagingConsumptions?: number;
  };
  includedManualChargeIds: string[];
  billedFreezeOrderIds: string[];
};

export const LABEL: Record<string, string> = {
  OUTBOUND_HANDLING: '出库操作费',
  OUTBOUND_EXTRA_PICK: '出库续件操作费',
  PLATFORM_LABEL_PRINT_FEE: '半托管平台面单打印/贴标费',
  SHIPPING: '基础运费',
  FUEL_SURCHARGE: '燃油附加费',
  ODA_REMOTE: '偏远地区附加费 (ODA)',
  INBOUND_HANDLING: '入库操作费',
  FBA_INBOUND_HANDLING: '入库操作费（FBA转运）',
  UNLOAD_20GP: '拆柜卸货费（20GP 散货柜）',
  UNLOAD_40HQ: '拆柜卸货费（40HQ 散货柜）',
  UNLOAD_45HQ: '拆柜卸货费（45HQ 散货柜）',
  UNLOAD_CONTAINER_PALLET: '拆柜卸货费（托盘整柜）',
  INBOUND_PALLET: '入库托盘操作费',
  INBOUND_CARTON: '入库按箱清点费',
  CONTAINER_SKU_MIX: '混 SKU 拆柜分拣附加费',
  OVER_RECEIPT_COUNT: '入库超收清点费',
  RETURN_RECEIVE: '退货回仓处理费',
  TRANSIT_HANDLING: '中转集运操作费',
  PICKUP_FEE: '上门揽收费',
  PACKAGING_MATERIAL: '包材耗材费',
  FBA_VAS_FEE: 'FBA 增值与手工费',
  VAS_WORK_ORDER_FEE: 'VAS 增值服务工单费',
  MANUAL_RECEIVABLE: '手工应收/调账费',
  CARRIER_CLAWBACK: '尾程差价追补费',
  MIN_MONTHLY_SHORTFALL: '月最低消费保底补差',
  STORAGE_DROPSHIP: '仓储费（一件代发）',
  STORAGE_FBA: '仓储费（FBA转运）',
  STORAGE_PALLET_FBA: '仓储费（FBA 托盘/容器）',
};

export const ARRIVAL_TYPE_FEE_CODE: Record<string, string> = {
  CONTAINER_20GP_FLOOR: 'UNLOAD_20GP',
  CONTAINER_40HQ_FLOOR: 'UNLOAD_40HQ',
  CONTAINER_45HQ_FLOOR: 'UNLOAD_45HQ',
  CONTAINER_PALLETIZED: 'UNLOAD_CONTAINER_PALLET',
  PALLETIZED: 'INBOUND_PALLET',
};

export function parsePeakSeasonMonths(raw?: string | null): Set<number> {
  const out = new Set<number>();
  if (!raw?.trim()) return out;
  for (const part of raw.split(/[,;\s]+/)) {
    const m = Number(part.trim());
    if (Number.isInteger(m) && m >= 1 && m <= 12) out.add(m);
  }
  return out;
}

export const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

export function localPeriodOf(date: Date, timeZone: string): string {
  const tz = timeZone?.trim() || 'UTC';
  if (tz.toUpperCase() === 'UTC') {
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}`;
}

export function zonedMidnightToUtc(year: number, month1: number, day: number, timeZone: string): Date {
  if (!timeZone || timeZone.toUpperCase() === 'UTC') {
    return new Date(Date.UTC(year, month1 - 1, day));
  }
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const targetUtcMs = Date.UTC(year, month1 - 1, day, 0, 0, 0);
  let guess = targetUtcMs;
  for (let i = 0; i < 2; i++) {
    const parts = Object.fromEntries(
      fmt.formatToParts(new Date(guess)).map((p) => [p.type, p.value]),
    );
    const asUtcMs = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour === '24' ? 0 : parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
    const diff = targetUtcMs - asUtcMs;
    guess += diff;
    if (diff === 0) break;
  }
  return new Date(guess);
}
