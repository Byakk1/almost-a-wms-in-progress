/**
 * Pure dimensional (volumetric) weight & Metric/Imperial unit conversion calculator
 * shared across FeeService, BillsService, and OutboundOrdersService.
 *
 * Precedence for divisor:
 *   Customer.customDimDivisor -> RateCard.dimDivisor -> DEFAULT_VOLUMETRIC_DIVISOR (5000 metric / 139 imperial).
 *
 * Exemption rule (免泡比):
 *   When `dimExemptionRatio >= 1` and actual weight > 0 and
 *   `volumetricWeight <= actualWeight * dimExemptionRatio`, the parcel is
 *   exempt from DIM billing and charges at actual weight.
 */

export type UnitSystem = 'METRIC' | 'IMPERIAL';

export const DEFAULT_VOLUMETRIC_DIVISOR = 5000;
export const DEFAULT_IMPERIAL_DIVISOR = 139;

export const KG_PER_LB = 0.45359237;
export const OZ_PER_LB = 16;
export const CM_PER_INCH = 2.54;
export const CUFT_PER_CBM = 35.31466672148859;
export const UNIT_BOUNDARY_EPSILON = 1e-4;

const round3 = (n: number): number => Math.round((n + Number.EPSILON) * 1000) / 1000;
const round4 = (n: number): number => Math.round((n + Number.EPSILON) * 10000) / 10000;
const round6 = (n: number): number => Math.round((n + Number.EPSILON) * 1000000) / 1000000;

/**
 * Snap values within `eps` of an integer boundary (e.g. `1.000017 lb` or `16.00027 oz`
 * from `0.4536 kg` stored in 4-decimal DB columns) so metric<->imperial round-trips
 * never jump across strict carrier tier thresholds like `1.00 lb` or `16.00 oz`.
 */
export function snapBoundary(value: number, eps: number = UNIT_BOUNDARY_EPSILON): number {
  if (!Number.isFinite(value)) return 0;
  const nearest = Math.round(value);
  if (Math.abs(value - nearest) <= eps) return nearest;
  return round4(value);
}

export function kgToLb(kg: number): number {
  if (!Number.isFinite(kg) || kg <= 0) return 0;
  return snapBoundary(kg / KG_PER_LB, UNIT_BOUNDARY_EPSILON);
}

export function kgToOz(kg: number): number {
  if (!Number.isFinite(kg) || kg <= 0) return 0;
  // 5e-4 oz (~0.014 g) absorbs 4-decimal kg storage rounding (0.4536 kg -> 16 oz)
  // while preserving 15.99 oz / 15.999 oz USPS boundaries strictly below 16 oz.
  return snapBoundary((kg / KG_PER_LB) * OZ_PER_LB, 5e-4);
}

export function lbToKg(lb: number): number {
  if (!Number.isFinite(lb) || lb <= 0) return 0;
  return round6(lb * KG_PER_LB);
}

export function ozToKg(oz: number): number {
  if (!Number.isFinite(oz) || oz <= 0) return 0;
  return round6((oz / OZ_PER_LB) * KG_PER_LB);
}

export function cmToInch(cm: number): number {
  if (!Number.isFinite(cm) || cm <= 0) return 0;
  return snapBoundary(cm / CM_PER_INCH, UNIT_BOUNDARY_EPSILON);
}

export function inchToCm(inch: number): number {
  if (!Number.isFinite(inch) || inch <= 0) return 0;
  return round6(inch * CM_PER_INCH);
}

export function cbmToCuft(cbm: number): number {
  if (!Number.isFinite(cbm) || cbm <= 0) return 0;
  return round4(cbm * CUFT_PER_CBM);
}

export interface DimWeightInput {
  actualWeightKg: number;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  volumeCm3?: number | null;
  dimDivisor?: number | null;
  dimExemptionRatio?: number | null;
  unitSystem?: UnitSystem | null;
}

export interface DimWeightResult {
  unitSystem: UnitSystem;
  actualWeightKg: number;
  volumetricWeightKg: number;
  chargeableWeightKg: number;
  actualWeightLb: number;
  volumetricWeightLb: number;
  chargeableWeightLb: number;
  chargeableWeightOz: number;
  basis: 'ACTUAL' | 'VOLUMETRIC';
  dimDivisor: number;
  dimExempted: boolean;
}

export function computeChargeableWeight(input: DimWeightInput): DimWeightResult {
  const unitSystem: UnitSystem = input.unitSystem === 'IMPERIAL' ? 'IMPERIAL' : 'METRIC';
  const actual = Number.isFinite(input.actualWeightKg) && input.actualWeightKg > 0
    ? input.actualWeightKg
    : 0;
  const fallbackDivisor =
    unitSystem === 'IMPERIAL' ? DEFAULT_IMPERIAL_DIVISOR : DEFAULT_VOLUMETRIC_DIVISOR;
  const dimDivisor =
    typeof input.dimDivisor === 'number' && Number.isFinite(input.dimDivisor) && input.dimDivisor > 0
      ? Math.trunc(input.dimDivisor)
      : fallbackDivisor;

  let volumeCm3 = 0;
  if (typeof input.volumeCm3 === 'number' && Number.isFinite(input.volumeCm3) && input.volumeCm3 > 0) {
    volumeCm3 = input.volumeCm3;
  } else {
    const l = Number(input.lengthCm ?? 0);
    const w = Number(input.widthCm ?? 0);
    const h = Number(input.heightCm ?? 0);
    if (l > 0 && w > 0 && h > 0) {
      volumeCm3 = l * w * h;
    }
  }

  const ratio =
    typeof input.dimExemptionRatio === 'number' &&
    Number.isFinite(input.dimExemptionRatio) &&
    input.dimExemptionRatio >= 1
      ? input.dimExemptionRatio
      : null;

  if (unitSystem === 'IMPERIAL') {
    const actualLb = kgToLb(actual);
    const volumeIn3 = volumeCm3 > 0 ? volumeCm3 / (CM_PER_INCH * CM_PER_INCH * CM_PER_INCH) : 0;
    const rawVolLb = volumeIn3 > 0 ? volumeIn3 / dimDivisor : 0;
    const isVolLarger = rawVolLb > actualLb;
    const dimExempted = Boolean(
      isVolLarger && ratio !== null && actualLb > 0 && rawVolLb <= actualLb * ratio,
    );
    const chargeableLb = snapBoundary(dimExempted ? actualLb : Math.max(actualLb, rawVolLb));
    const chargeableOz = snapBoundary(chargeableLb * OZ_PER_LB);
    const basis: 'ACTUAL' | 'VOLUMETRIC' = !dimExempted && isVolLarger ? 'VOLUMETRIC' : 'ACTUAL';

    return {
      unitSystem: 'IMPERIAL',
      actualWeightKg: round3(actual),
      volumetricWeightKg: round3(rawVolLb * KG_PER_LB),
      chargeableWeightKg: round3(chargeableLb * KG_PER_LB),
      actualWeightLb: actualLb,
      volumetricWeightLb: snapBoundary(rawVolLb),
      chargeableWeightLb: chargeableLb,
      chargeableWeightOz: chargeableOz,
      basis,
      dimDivisor,
      dimExempted,
    };
  }

  const rawVol = volumeCm3 > 0 ? volumeCm3 / dimDivisor : 0;
  const isVolLarger = rawVol > actual;
  const dimExempted = Boolean(
    isVolLarger && ratio !== null && actual > 0 && rawVol <= actual * ratio,
  );

  const chargeable = dimExempted ? actual : Math.max(actual, rawVol);
  const basis: 'ACTUAL' | 'VOLUMETRIC' = !dimExempted && isVolLarger ? 'VOLUMETRIC' : 'ACTUAL';
  const chargeableLb = kgToLb(chargeable);

  return {
    unitSystem: 'METRIC',
    actualWeightKg: round3(actual),
    volumetricWeightKg: round3(rawVol),
    chargeableWeightKg: round3(chargeable),
    actualWeightLb: kgToLb(actual),
    volumetricWeightLb: kgToLb(rawVol),
    chargeableWeightLb: chargeableLb,
    chargeableWeightOz: kgToOz(chargeable),
    basis,
    dimDivisor,
    dimExempted,
  };
}
