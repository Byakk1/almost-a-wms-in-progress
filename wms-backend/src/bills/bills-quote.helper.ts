import { BadRequestException, Injectable } from '@nestjs/common';
import { RateCardsService } from '../rate-cards/rate-cards.service';
import { computeChargeableWeight, kgToLb, kgToOz } from '../billing-charges/dim-weight';
import { resolveSnapshotTimezone } from '../storage/storage-types';
import {
  QTY_SCALED_UNITS,
  round2,
  round4,
  VOLUMETRIC_DIVISOR,
  WEIGHT_SCALED_UNITS,
  zonedMidnightToUtc,
} from './bills.constants';

@Injectable()
export class BillsQuoteHelper {
  constructor(private readonly rateCards: RateCardsService) {}

  resolveEventTz(wh?: { timezone?: string | null } | null): string {
    const fallback = (process.env.BILLING_TIMEZONE ?? 'UTC').trim() || 'UTC';
    return wh?.timezone && wh.timezone !== 'UTC' ? wh.timezone : fallback;
  }

  periodBounds(period: string) {
    const [y, m] = period.split('-').map(Number);
    const { from, to } = this.window(period);
    const utcFrom = new Date(Date.UTC(y, m - 1, 1));
    const utcTo = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1));
    // Envelope covering UTC-12 .. UTC+14 around the calendar month before per-warehouse filtering.
    const queryFrom = new Date(Math.min(from.getTime(), utcFrom.getTime()) - 14 * 3600_000);
    const queryTo = new Date(Math.max(to.getTime(), utcTo.getTime()) + 14 * 3600_000);
    return { from, to, utcFrom, utcTo, queryFrom, queryTo };
  }

  window(period: string) {
    const [y, m] = period.split('-').map(Number);
    const tz = (process.env.BILLING_TIMEZONE ?? 'UTC').trim() || 'UTC';
    const from = zonedMidnightToUtc(y, m, 1, tz);
    const to = zonedMidnightToUtc(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1, tz);
    return { from, to };
  }

  chargeableWeight(
    o: {
      packageBillingWeight: any; packageActualWeight: any; totalWeightKg: any;
      packageLength: any; packageWidth: any; packageHeight: any;
    },
    dimPolicy: { dimDivisor: number; dimExemptionRatio: number | null } = {
      dimDivisor: VOLUMETRIC_DIVISOR,
      dimExemptionRatio: null,
    },
  ) {
    const actual = Number(o.packageActualWeight ?? 0) || Number(o.totalWeightKg ?? 0);
    const l = Number(o.packageLength ?? 0);
    const w = Number(o.packageWidth ?? 0);
    const h = Number(o.packageHeight ?? 0);
    if (l > 0 && w > 0 && h > 0) {
      return computeChargeableWeight({
        actualWeightKg: actual,
        lengthCm: l,
        widthCm: w,
        heightCm: h,
        dimDivisor: dimPolicy.dimDivisor,
        dimExemptionRatio: dimPolicy.dimExemptionRatio,
      });
    }
    const billing = Number(o.packageBillingWeight ?? 0);
    if (billing > 0) {
      return {
        actualWeightKg: actual,
        volumetricWeightKg: 0,
        chargeableWeightKg: billing,
        basis: 'ACTUAL' as const,
        dimDivisor: dimPolicy.dimDivisor,
        dimExempted: false,
      };
    }
    return computeChargeableWeight({
      actualWeightKg: actual,
      dimDivisor: dimPolicy.dimDivisor,
      dimExemptionRatio: dimPolicy.dimExemptionRatio,
    });
  }

  boxChargeableWeight(
    b: { length?: any; width?: any; height?: any; actualWeight?: any; chargeWeight?: any },
    dimPolicy: { dimDivisor: number; dimExemptionRatio: number | null },
  ): number {
    const actual = Number(b.actualWeight ?? 0);
    const l = Number(b.length ?? 0);
    const w = Number(b.width ?? 0);
    const h = Number(b.height ?? 0);
    if (l > 0 && w > 0 && h > 0) {
      return computeChargeableWeight({
        actualWeightKg: actual,
        lengthCm: l,
        widthCm: w,
        heightCm: h,
        dimDivisor: dimPolicy.dimDivisor,
        dimExemptionRatio: dimPolicy.dimExemptionRatio,
      }).chargeableWeightKg;
    }
    return Number(b.chargeWeight ?? b.actualWeight ?? 0);
  }

  /**
   * P0-1: Probe-then-scale quote helper.
   * Fixes the PER_KG / PER_ITEM quantity=1 bug: if the matched band prices PER_KG,
   * re-quotes with quantity=weightForScale; if PER_ITEM/PER_CARTON/PER_PALLET/PER_LABEL,
   * re-quotes with quantity=qtyForScale.
   */
  async tryQuoteScaled(args: {
    customerId: string;
    type: string;
    carrier?: string;
    itemCode?: string;
    origin?: string;
    destination?: string;
    tierBasis?: string;
    value?: number;
    at: string;
    weightForScale: number;
    qtyForScale: number;
  }): Promise<{ amount: number | null; card?: string; currency?: string; chargeUnit?: string; reason: string }> {
    try {
      const baseDto = {
        customerId: args.customerId,
        type: args.type,
        carrier: args.carrier,
        itemCode: args.itemCode,
        origin: args.origin,
        destination: args.destination,
        tierBasis: args.tierBasis,
        value: args.value,
        at: args.at,
      };
      const tryAttempt = async (attemptDto: Record<string, unknown>) => {
        const probe = await this.rateCards.quote({ ...(attemptDto as any), quantity: 1 });
        if (probe.quoteOnRequest || probe.amount === null) {
          return { amount: null, card: probe.rateCardName, currency: probe.currency, chargeUnit: probe.chargeUnit, reason: '该区间为面议价' };
        }
        let finalQuote: Awaited<ReturnType<RateCardsService['quote']>> = probe;
        if (WEIGHT_SCALED_UNITS.has(probe.chargeUnit) && args.weightForScale > 0) {
          const scaledWeight =
            probe.chargeUnit === 'PER_LB'
              ? kgToLb(args.weightForScale)
              : probe.chargeUnit === 'PER_OZ'
                ? kgToOz(args.weightForScale)
                : args.weightForScale;
          if (scaledWeight > 0 && scaledWeight !== 1) {
            finalQuote = await this.rateCards.quote({ ...(attemptDto as any), quantity: scaledWeight });
          }
        } else if (QTY_SCALED_UNITS.has(probe.chargeUnit) && args.qtyForScale > 0 && args.qtyForScale !== 1) {
          finalQuote = await this.rateCards.quote({ ...(attemptDto as any), quantity: args.qtyForScale });
        }
        if (finalQuote.quoteOnRequest || finalQuote.amount === null) {
          return { amount: null, card: finalQuote.rateCardName, currency: finalQuote.currency, chargeUnit: finalQuote.chargeUnit, reason: '该区间为面议价' };
        }
        return {
          amount: finalQuote.amount,
          card: finalQuote.rateCardName,
          currency: finalQuote.currency,
          chargeUnit: finalQuote.chargeUnit,
          reason: '',
        };
      };

      try {
        return await tryAttempt(baseDto);
      } catch (primaryErr: any) {
        if (args.tierBasis === 'WEIGHT_KG' && typeof args.value === 'number' && args.value > 0) {
          const lb = kgToLb(args.value);
          const oz = kgToOz(args.value);
          const imperialAttempts: Array<{ tierBasis: string; value: number }> =
            lb < 1
              ? [
                  { tierBasis: 'WEIGHT_OZ', value: oz },
                  { tierBasis: 'WEIGHT_LB', value: lb },
                ]
              : [
                  { tierBasis: 'WEIGHT_LB', value: lb },
                  { tierBasis: 'WEIGHT_OZ', value: oz },
                ];
          for (const imp of imperialAttempts) {
            try {
              return await tryAttempt({ ...baseDto, tierBasis: imp.tierBasis, value: imp.value });
            } catch {
              // continue to next imperial tier basis
            }
          }
        }
        return { amount: null, reason: primaryErr?.message ?? '未知错误' };
      }
    } catch (e: any) {
      return { amount: null, reason: e?.message ?? '未知错误' };
    }
  }

  /** Optional multi-piece extra pick quote (OUTBOUND_EXTRA_PICK). Silently returns null when unconfigured. */
  async tryQuoteOptionalExtraPick(args: {
    customerId: string;
    extraQty: number;
    at: string;
  }): Promise<{ amount: number | null; card?: string; currency?: string } | null> {
    try {
      const q = await this.rateCards.quote({
        customerId: args.customerId,
        type: 'FULFILLMENT',
        itemCode: 'OUTBOUND_EXTRA_PICK',
        value: args.extraQty,
        quantity: args.extraQty,
        at: args.at,
      });
      if (q.quoteOnRequest || q.amount === null) return null;
      return { amount: q.amount, card: q.rateCardName, currency: q.currency };
    } catch {
      return null;
    }
  }
}
