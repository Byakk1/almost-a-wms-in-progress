import { Injectable, Optional } from '@nestjs/common';
import { computeChargeableWeight, DEFAULT_VOLUMETRIC_DIVISOR, kgToLb, kgToOz } from '../billing-charges/dim-weight';
import { normalizeDestination, parseWarehouseAddress } from '../common/destination';
import { RateCardsService } from '../rate-cards/rate-cards.service';

const BOX_VOL_DIVISOR = DEFAULT_VOLUMETRIC_DIVISOR;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;
const WEIGHT_SCALED_UNITS = new Set(['PER_KG', 'PER_LB', 'PER_OZ']);
const QTY_SCALED_UNITS = new Set(['PER_ITEM', 'PER_CARTON', 'PER_PALLET', 'PER_LABEL']);

@Injectable()
export class OutboundPricingService {
  constructor(@Optional() private readonly rateCards?: RateCardsService) {}

  async estimateOrderFreeze(
    tx: any,
    order: {
      customerId: string;
      carrier?: string | null;
      recipientCountry?: string | null;
      recipientProvince?: string | null;
      recipientZip?: string | null;
      isOdaRemote?: boolean;
      totalWeightKg?: unknown;
      packageActualWeight?: unknown;
      packageLength?: unknown;
      packageWidth?: unknown;
      packageHeight?: unknown;
      warehouse?: { code?: string | null; address?: string | null } | null;
      labels?: Array<{ source?: string | null; status?: string | null; carrierAccount?: { ownerType?: string | null } | null }>;
      items: Array<{ requiredQty: number; product?: { weight?: unknown; length?: unknown; width?: unknown; height?: unknown } | null }>;
    },
    customer: { billingCurrency?: string | null; customDimDivisor?: number | null },
  ): Promise<{
    pricingStatus:
      | 'PRICED'
      | 'MISSING_WEIGHT'
      | 'RATE_CARD_MISSING'
      | 'QUOTE_ON_REQUEST'
      | 'FX_MISSING'
      | 'QUOTE_ERROR';
    estimatedAmount: number | null;
    currency: string;
    reason?: string;
    snapshot: Record<string, unknown>;
  }> {
    const billCurrency = (customer.billingCurrency || 'CAD').trim().toUpperCase();
    const now = new Date();
    const atIso = now.toISOString();

    if (!this.rateCards || typeof this.rateCards.quote !== 'function') {
      return {
        pricingStatus: 'QUOTE_ERROR',
        estimatedAmount: null,
        currency: billCurrency,
        reason: '价卡报价服务不可用，无法进行预付费冻结估算',
        snapshot: { at: atIso, currency: billCurrency, status: 'QUOTE_ERROR' },
      };
    }

    const dimPolicy =
      typeof this.rateCards.resolveDimPolicy === 'function'
        ? await this.rateCards.resolveDimPolicy({
            customerId: order.customerId,
            customDimDivisor: customer.customDimDivisor ?? null,
            type: 'SHIPPING',
            carrier: order.carrier ?? undefined,
            at: now,
          })
        : { dimDivisor: customer.customDimDivisor ?? BOX_VOL_DIVISOR, dimExemptionRatio: null };

    const itemActualWeight = order.items.reduce(
      (s, it) => s + Number(it.product?.weight ?? 0) * Number(it.requiredQty ?? 0),
      0,
    );
    const actualWeight =
      Number(order.packageActualWeight ?? 0) || Number(order.totalWeightKg ?? 0) || itemActualWeight;
    const itemVolCm3 = order.items.reduce((s, it) => {
      const l = Number(it.product?.length ?? 0);
      const w = Number(it.product?.width ?? 0);
      const h = Number(it.product?.height ?? 0);
      return s + (l > 0 && w > 0 && h > 0 ? l * w * h * Number(it.requiredQty ?? 0) : 0);
    }, 0);
    const hasPkgDims =
      Number(order.packageLength ?? 0) > 0 &&
      Number(order.packageWidth ?? 0) > 0 &&
      Number(order.packageHeight ?? 0) > 0;
    const weightKg = computeChargeableWeight({
      actualWeightKg: actualWeight,
      lengthCm: hasPkgDims ? Number(order.packageLength) : null,
      widthCm: hasPkgDims ? Number(order.packageWidth) : null,
      heightCm: hasPkgDims ? Number(order.packageHeight) : null,
      volumeCm3: hasPkgDims ? null : itemVolCm3 > 0 ? itemVolCm3 : null,
      dimDivisor: dimPolicy.dimDivisor,
      dimExemptionRatio: dimPolicy.dimExemptionRatio,
    }).chargeableWeightKg;

    if (weightKg <= 0) {
      return {
        pricingStatus: 'MISSING_WEIGHT',
        estimatedAmount: null,
        currency: billCurrency,
        reason: '订单与商品均缺少有效重量或尺寸，无法计算预冻结金额（禁止按 0 元放行）',
        snapshot: { at: atIso, currency: billCurrency, actualWeight, itemVolCm3, status: 'MISSING_WEIGHT' },
      };
    }

    const fxRows = tx?.currency?.findMany
      ? await tx.currency.findMany({ where: { isActive: true }, select: { code: true, exchangeRateToBase: true } })
      : [];
    const fxMap = new Map<string, number>();
    for (const r of fxRows as Array<{ code: string; exchangeRateToBase: unknown }>) {
      const rate = Number(r.exchangeRateToBase);
      if (Number.isFinite(rate) && rate > 0) fxMap.set(r.code.trim().toUpperCase(), rate);
    }

    const fxUsed: Array<{ from: string; to: string; rate: number; component: string }> = [];
    class FxMissingError extends Error {
      constructor(
        public readonly from: string,
        public readonly to: string,
        public readonly component: string,
      ) {
        super(`缺少有效汇率配置（${from} → ${to}，费项：${component}），禁止按 1:1 放行`);
      }
    }

    const toBillCurrency = (amt: number, src: string | null | undefined, component: string) => {
      const s = (src || billCurrency).trim().toUpperCase();
      if (s === billCurrency) return round2(amt);
      const fr = fxMap.get(s);
      const tr = fxMap.get(billCurrency);
      if (!fr || !tr) {
        throw new FxMissingError(s, billCurrency, component);
      }
      const rate = round4(fr / tr);
      fxUsed.push({ from: s, to: billCurrency, rate, component });
      return round2(amt * (fr / tr));
    };

    const quoteScaledStrict = async (
      dto: Record<string, unknown>,
      qtyScale: number,
      component: string,
      required: boolean,
    ): Promise<
      | { ok: true; amount: number; cardName?: string; sourceCurrency?: string }
      | {
          ok: false;
          status: 'RATE_CARD_MISSING' | 'QUOTE_ON_REQUEST' | 'FX_MISSING' | 'QUOTE_ERROR';
          reason: string;
        }
    > => {
      try {
        const probe = await this.rateCards!.quote({ ...(dto as any), quantity: 1 });
        if (probe.quoteOnRequest) {
          if (!required) return { ok: true, amount: 0 };
          return {
            ok: false,
            status: 'QUOTE_ON_REQUEST',
            reason: `${component}命中面议价（Quote on Request），需人工核价后放行`,
          };
        }
        if (probe.amount === null || probe.amount === undefined) {
          if (!required) return { ok: true, amount: 0 };
          return {
            ok: false,
            status: 'RATE_CARD_MISSING',
            reason: `${component}未匹配到有效价卡金额`,
          };
        }
        let q: Awaited<ReturnType<RateCardsService['quote']>> = probe;
        if (WEIGHT_SCALED_UNITS.has(probe.chargeUnit)) {
          const scaledWeight =
            probe.chargeUnit === 'PER_LB'
              ? kgToLb(weightKg)
              : probe.chargeUnit === 'PER_OZ'
                ? kgToOz(weightKg)
                : weightKg;
          if (scaledWeight > 0 && scaledWeight !== 1) {
            q = await this.rateCards!.quote({ ...(dto as any), quantity: scaledWeight });
          }
        } else if (QTY_SCALED_UNITS.has(probe.chargeUnit) && qtyScale > 0 && qtyScale !== 1) {
          q = await this.rateCards!.quote({ ...(dto as any), quantity: qtyScale });
        }
        if (q.quoteOnRequest) {
          if (!required) return { ok: true, amount: 0 };
          return {
            ok: false,
            status: 'QUOTE_ON_REQUEST',
            reason: `${component}按量缩放后为面议价，需人工核价后放行`,
          };
        }
        if (q.amount === null || q.amount === undefined) {
          if (!required) return { ok: true, amount: 0 };
          return {
            ok: false,
            status: 'RATE_CARD_MISSING',
            reason: `${component}按量缩放后未匹配到有效价卡金额`,
          };
        }
        return {
          ok: true,
          amount: toBillCurrency(q.amount, q.currency, component),
          cardName: q.rateCardName,
          sourceCurrency: q.currency,
        };
      } catch (err) {
        if (err instanceof FxMissingError) {
          return { ok: false, status: 'FX_MISSING', reason: err.message };
        }
        if (!required) return { ok: true, amount: 0 };
        const errMsg = err instanceof Error ? err.message : String(err);
        const isMissing = /未找到|不存在|未匹配|no active|not found/i.test(errMsg);
        return {
          ok: false,
          status: isMissing ? 'RATE_CARD_MISSING' : 'QUOTE_ERROR',
          reason: `${component}报价失败：${errMsg}`,
        };
      }
    };

    const totalPieces = order.items.reduce((s, it) => s + Number(it.requiredQty ?? 0), 0) || 1;
    let total = 0;

    // 1. Outbound handling (REQUIRED for prepaid hold) + optional extra pick
    const handlingRes = await quoteScaledStrict(
      {
        customerId: order.customerId,
        type: 'FULFILLMENT',
        itemCode: 'OUTBOUND_HANDLING',
        tierBasis: 'WEIGHT_KG',
        value: weightKg,
        at: atIso,
      },
      totalPieces,
      '出库操作费 (OUTBOUND_HANDLING)',
      true,
    );
    if (!handlingRes.ok) {
      return {
        pricingStatus: handlingRes.status,
        estimatedAmount: null,
        currency: billCurrency,
        reason: handlingRes.reason,
        snapshot: { at: atIso, currency: billCurrency, weightKg, failedComponent: 'OUTBOUND_HANDLING', status: handlingRes.status },
      };
    }
    total += handlingRes.amount;

    let extraPickAmount = 0;
    if (totalPieces > 1) {
      const extraQty = totalPieces - 1;
      const epRes = await quoteScaledStrict(
        {
          customerId: order.customerId,
          type: 'FULFILLMENT',
          itemCode: 'OUTBOUND_EXTRA_PICK',
          value: extraQty,
          quantity: extraQty,
          at: atIso,
        },
        extraQty,
        '出库续件费 (OUTBOUND_EXTRA_PICK)',
        false,
      );
      if (!epRes.ok) {
        return {
          pricingStatus: epRes.status,
          estimatedAmount: null,
          currency: billCurrency,
          reason: epRes.reason,
          snapshot: { at: atIso, currency: billCurrency, weightKg, failedComponent: 'OUTBOUND_EXTRA_PICK', status: epRes.status },
        };
      }
      extraPickAmount = epRes.amount;
      total += extraPickAmount;
    }

    // 2. Freight + live FuelSurchargeRate
    // Exempt warehouse freight if customer attached a BYOA label OR Semi-Managed PLATFORM_PROVIDED label.
    const isByoa = (order.labels ?? []).some(
      (l) =>
        l.status !== 'VOIDED' &&
        (l.source === 'PLATFORM_PROVIDED' || l.carrierAccount?.ownerType === 'CUSTOMER'),
    );
    const hasCarrier = Boolean(order.carrier?.trim());
    const hasZip = Boolean(order.recipientZip?.trim());
    const shippingDeferred = !isByoa && !hasCarrier;

    let freight = 0;
    let fuelAmount = 0;
    let freightCardName: string | undefined;
    if (!isByoa && hasCarrier && hasZip) {
      let origin: string | undefined;
      if (tx?.dictionary?.findMany && order.warehouse) {
        const rows = await tx.dictionary.findMany({
          where: { category: 'SHIPPING_ORIGIN_MAP', isActive: true },
          select: { code: true, label: true },
        });
        const map = new Map<string, string>(
          (rows as Array<{ code: string; label: string }>).map((r) => [r.code.trim().toUpperCase(), r.label.trim()]),
        );
        if (order.warehouse.code) {
          origin = map.get(order.warehouse.code.trim().toUpperCase());
        }
        if (!origin && order.warehouse.address) {
          const parsed = parseWarehouseAddress(order.warehouse.address);
          if (parsed.countryCode && parsed.jurisdiction) {
            origin = map.get(`${parsed.countryCode}/${parsed.jurisdiction}`.toUpperCase());
          }
        }
      }
      const freightRes = await quoteScaledStrict(
        {
          customerId: order.customerId,
          type: 'SHIPPING',
          carrier: order.carrier ?? undefined,
          origin,
          destination: order.recipientZip,
          tierBasis: 'WEIGHT_KG',
          value: weightKg,
          at: atIso,
        },
        1,
        `尾程运费 (${order.carrier})`,
        true,
      );
      if (!freightRes.ok) {
        return {
          pricingStatus: freightRes.status,
          estimatedAmount: null,
          currency: billCurrency,
          reason: freightRes.reason,
          snapshot: {
            at: atIso,
            currency: billCurrency,
            weightKg,
            carrier: order.carrier,
            destination: order.recipientZip,
            failedComponent: 'SHIPPING',
            status: freightRes.status,
          },
        };
      }
      freight = freightRes.amount;
      freightCardName = freightRes.cardName;
      total += freight;

      if (freight > 0 && order.carrier && tx?.fuelSurchargeRate?.findFirst) {
        const fuel = await tx.fuelSurchargeRate.findFirst({
          where: {
            carrier: { equals: order.carrier.trim(), mode: 'insensitive' },
            isActive: true,
            effectiveFrom: { lte: now },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
          },
          orderBy: { effectiveFrom: 'desc' },
        });
        if (fuel) {
          fuelAmount = round2((freight * Number(fuel.ratePct)) / 100);
          total += fuelAmount;
        }
      }
    }

    // 3. ODA Remote Area surcharge (strict FX check)
    let odaAmount = 0;
    if (!isByoa && order.isOdaRemote && order.recipientZip && tx?.odaRemoteArea?.findMany) {
      const dest = normalizeDestination(order.recipientCountry, order.recipientProvince);
      if (dest.countryCode) {
        const compactPostal = order.recipientZip.replace(/\s+/g, '').toUpperCase();
        const carrierKey = (order.carrier ?? '').trim().toUpperCase();
        const candidates = await tx.odaRemoteArea.findMany({
          where: {
            countryCode: dest.countryCode,
            isActive: true,
            carrierCode: { in: carrierKey ? [carrierKey, ''] : [''] },
          },
        });
        const matched = (candidates as Array<{
          postalPrefix: string;
          carrierCode: string;
          surchargeAmount: unknown;
          currency: string;
        }>)
          .filter((c) => compactPostal.startsWith(c.postalPrefix.replace(/\s+/g, '').toUpperCase()))
          .sort((a, b) => {
            const aSpec = a.carrierCode ? 1 : 0;
            const bSpec = b.carrierCode ? 1 : 0;
            if (bSpec !== aSpec) return bSpec - aSpec;
            return b.postalPrefix.length - a.postalPrefix.length;
          });
        if (matched[0]?.surchargeAmount != null) {
          try {
            odaAmount = toBillCurrency(Number(matched[0].surchargeAmount), matched[0].currency, 'ODA 偏远附加费');
            total += odaAmount;
          } catch (err) {
            if (err instanceof FxMissingError) {
              return {
                pricingStatus: 'FX_MISSING',
                estimatedAmount: null,
                currency: billCurrency,
                reason: err.message,
                snapshot: { at: atIso, currency: billCurrency, weightKg, failedComponent: 'ODA_REMOTE', status: 'FX_MISSING' },
              };
            }
            throw err;
          }
        }
      }
    }

    return {
      pricingStatus: 'PRICED',
      estimatedAmount: round2(total),
      currency: billCurrency,
      snapshot: {
        at: atIso,
        currency: billCurrency,
        weightKg,
        dimDivisor: dimPolicy.dimDivisor,
        handling: handlingRes.amount,
        handlingCard: handlingRes.cardName ?? null,
        extraPick: extraPickAmount,
        freight,
        freightCard: freightCardName ?? null,
        fuel: fuelAmount,
        oda: odaAmount,
        isByoa,
        shippingDeferred,
        fxUsed,
        estimatedTotal: round2(total),
      },
    };
  }
}
