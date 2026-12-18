export interface SkuMappingRule {
  platform: string;
  externalSkuCode: string;
  productId: string;
  productSku: string;
  bundleMultiplier: number;
}

export interface DirectProductRef {
  id: string;
  sku: string;
  externalSkuId: string | null;
}

export interface IncomingChannelLine {
  skuCode: string;
  qty: number;
  declaredValue?: number;
  currency?: string;
}

export interface ResolvedPhysicalLine {
  productId: string;
  productSku: string;
  requiredQty: number;
  declaredValue?: number;
  currency?: string;
  matchedFrom: Array<{ externalSkuCode: string; sourceQty: number; multiplier: number; via: 'MAPPING' | 'DIRECT_SKU' }>;
}

export interface SkuResolutionResult {
  lines: ResolvedPhysicalLine[];
  unresolvedSkus: string[];
}

function norm(s: string): string {
  return s.trim().toUpperCase();
}

/**
 * Resolve storefront / ERP SKU lines into physical warehouse Product lines.
 *
 * Resolution precedence per external SKU code:
 *  1. Exact platform ChannelSkuMapping rows (may be 1:1 alias OR 1:N combo bundle).
 *  2. Wildcard 'ALL' platform ChannelSkuMapping rows.
 *  3. Direct match on Product.sku or Product.externalSkuId (multiplier = 1).
 *
 * Duplicate physical productIds across multiple incoming lines / bundles are merged
 * by summing requiredQty so OutboundOrder creation stays normalized.
 */
export function resolveChannelSkuLines(params: {
  platform: string;
  incoming: IncomingChannelLine[];
  mappings: SkuMappingRule[];
  directProducts: DirectProductRef[];
}): SkuResolutionResult {
  const plat = norm(params.platform || 'ALL');

  // Index mappings by (platform, externalSkuCode)
  const exactMap = new Map<string, SkuMappingRule[]>();
  const allMap = new Map<string, SkuMappingRule[]>();
  for (const m of params.mappings) {
    const codeKey = norm(m.externalSkuCode);
    const mPlat = norm(m.platform || 'ALL');
    if (mPlat === plat && plat !== 'ALL') {
      const list = exactMap.get(codeKey) ?? [];
      list.push(m);
      exactMap.set(codeKey, list);
    } else if (mPlat === 'ALL') {
      const list = allMap.get(codeKey) ?? [];
      list.push(m);
      allMap.set(codeKey, list);
    }
  }

  // Index direct products by sku and externalSkuId
  const directByCode = new Map<string, DirectProductRef>();
  for (const p of params.directProducts) {
    directByCode.set(norm(p.sku), p);
    if (p.externalSkuId?.trim()) {
      directByCode.set(norm(p.externalSkuId), p);
    }
  }

  const merged = new Map<string, ResolvedPhysicalLine>();
  const unresolvedSkus: string[] = [];

  const addLine = (
    productId: string,
    productSku: string,
    addQty: number,
    externalSkuCode: string,
    sourceQty: number,
    multiplier: number,
    via: 'MAPPING' | 'DIRECT_SKU',
    declaredValue?: number,
    currency?: string,
  ) => {
    const existing = merged.get(productId);
    if (existing) {
      existing.requiredQty += addQty;
      existing.matchedFrom.push({ externalSkuCode, sourceQty, multiplier, via });
    } else {
      merged.set(productId, {
        productId,
        productSku,
        requiredQty: addQty,
        ...(declaredValue !== undefined ? { declaredValue } : {}),
        ...(currency ? { currency } : {}),
        matchedFrom: [{ externalSkuCode, sourceQty, multiplier, via }],
      });
    }
  };

  for (const item of params.incoming) {
    const rawCode = item.skuCode.trim();
    const codeKey = norm(rawCode);
    const qty = Math.max(1, Math.round(item.qty));

    const matchedRules = exactMap.get(codeKey) ?? allMap.get(codeKey);
    if (matchedRules && matchedRules.length > 0) {
      for (const rule of matchedRules) {
        const mult = Math.max(1, Math.round(rule.bundleMultiplier));
        addLine(
          rule.productId,
          rule.productSku,
          qty * mult,
          rawCode,
          qty,
          mult,
          'MAPPING',
          item.declaredValue,
          item.currency,
        );
      }
      continue;
    }

    const direct = directByCode.get(codeKey);
    if (direct) {
      addLine(
        direct.id,
        direct.sku,
        qty,
        rawCode,
        qty,
        1,
        'DIRECT_SKU',
        item.declaredValue,
        item.currency,
      );
      continue;
    }

    if (!unresolvedSkus.includes(rawCode)) {
      unresolvedSkus.push(rawCode);
    }
  }

  return {
    lines: Array.from(merged.values()),
    unresolvedSkus,
  };
}

/**
 * Compute maximum fulfillable sets for a mapped external SKU / bundle given physical
 * available quantities by productId: min_i(floor(available_i / multiplier_i)).
 */
export function computeBundleAvailableQty(
  rules: Array<{ productId: string; bundleMultiplier: number }>,
  availableByProductId: ReadonlyMap<string, number>,
): number {
  if (rules.length === 0) return 0;
  let minSets = Number.POSITIVE_INFINITY;
  for (const r of rules) {
    const mult = Math.max(1, Math.round(r.bundleMultiplier));
    const avail = Math.max(0, Math.floor(availableByProductId.get(r.productId) ?? 0));
    const sets = Math.floor(avail / mult);
    if (sets < minSets) minSets = sets;
  }
  return Number.isFinite(minSets) ? minSets : 0;
}
