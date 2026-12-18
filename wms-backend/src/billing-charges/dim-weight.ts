/**
 * Pure dimensional (volumetric) weight calculator shared across FeeService,
 * BillsService, and OutboundOrdersService.
 *
 * Precedence for divisor:
 *   Customer.customDimDivisor -> RateCard.dimDivisor -> DEFAULT_VOLUMETRIC_DIVISOR (5000).
 *
 * Exemption rule (免泡比):
 *   When `dimExemptionRatio >= 1` and `actualWeightKg > 0` and
 *   `volumetricWeightKg <= actualWeightKg * dimExemptionRatio`, the parcel is
 *   exempt from DIM billing and charges at `actualWeightKg`.
 */

export const DEFAULT_VOLUMETRIC_DIVISOR = 5000;

export interface DimWeightInput {
  actualWeightKg: number;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  volumeCm3?: number | null;
  dimDivisor?: number | null;
  dimExemptionRatio?: number | null;
}

export interface DimWeightResult {
  actualWeightKg: number;
  volumetricWeightKg: number;
  chargeableWeightKg: number;
  basis: 'ACTUAL' | 'VOLUMETRIC';
  dimDivisor: number;
  dimExempted: boolean;
}

const round3 = (n: number): number => Math.round((n + Number.EPSILON) * 1000) / 1000;

export function computeChargeableWeight(input: DimWeightInput): DimWeightResult {
  const actual = Number.isFinite(input.actualWeightKg) && input.actualWeightKg > 0
    ? input.actualWeightKg
    : 0;
  const dimDivisor =
    typeof input.dimDivisor === 'number' && Number.isFinite(input.dimDivisor) && input.dimDivisor > 0
      ? Math.trunc(input.dimDivisor)
      : DEFAULT_VOLUMETRIC_DIVISOR;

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

  const rawVol = volumeCm3 > 0 ? volumeCm3 / dimDivisor : 0;
  const ratio =
    typeof input.dimExemptionRatio === 'number' &&
    Number.isFinite(input.dimExemptionRatio) &&
    input.dimExemptionRatio >= 1
      ? input.dimExemptionRatio
      : null;

  const isVolLarger = rawVol > actual;
  const dimExempted = Boolean(
    isVolLarger && ratio !== null && actual > 0 && rawVol <= actual * ratio,
  );

  const chargeable = dimExempted ? actual : Math.max(actual, rawVol);
  const basis: 'ACTUAL' | 'VOLUMETRIC' = !dimExempted && isVolLarger ? 'VOLUMETRIC' : 'ACTUAL';

  return {
    actualWeightKg: round3(actual),
    volumetricWeightKg: round3(rawVol),
    chargeableWeightKg: round3(chargeable),
    basis,
    dimDivisor,
    dimExempted,
  };
}
