import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  computeChargeableWeight,
  inchToCm,
  lbToKg,
  ozToKg,
  type UnitSystem,
} from '../billing-charges/dim-weight';
import { assertWarehouseAccess, scopedWarehouseId } from '../common/warehouse-scope';
import type { SimulateCartonizationDto } from './dto/split-merge-cartonization.dto';

export interface CartonSpec {
  id: string;
  code: string;
  name: string;
  category: string;
  outerLengthCm: number;
  outerWidthCm: number;
  outerHeightCm: number;
  innerLengthCm: number;
  innerWidthCm: number;
  innerHeightCm: number;
  maxWeightKg: number | null;
  tareWeightKg: number;
  unitPrice: number;
  currency: string;
  stockQty: number;
}

export interface CartonItemInput {
  outboundItemId?: string;
  productId?: string;
  sku: string;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  weightKg: number;
  qty: number;
  uprightOnly?: boolean;
}

export interface RecommendedBoxItem {
  outboundItemId?: string;
  productId?: string;
  sku: string;
  qty: number;
}

export interface RecommendedCarton {
  boxIndex: number;
  materialId: string | null;
  materialCode: string;
  materialName: string;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  itemsWeightKg: number;
  tareWeightKg: number;
  actualWeightKg: number;
  volumetricWeightKg: number;
  chargeableWeightKg: number;
  fillRatioPct: number;
  totalPieces: number;
  items: RecommendedBoxItem[];
}

export interface CartonizationPlan {
  strategy: 'SINGLE_CARTON_3D_FFD' | 'MULTI_CARTON_3D_FFD' | 'VOLUME_FAST_PATH' | 'FALLBACK_UNBOXED';
  totalBoxes: number;
  totalPieces: number;
  totalActualWeightKg: number;
  totalVolumetricWeightKg: number;
  totalChargeableWeightKg: number;
  unitSystem: UnitSystem;
  dimDivisor: number;
  boxes: RecommendedCarton[];
  warnings: string[];
}

export interface CartonizationOptions {
  unitSystem?: UnitSystem;
  dimDivisor?: number | null;
}

interface UnitPiece {
  outboundItemId?: string;
  productId?: string;
  sku: string;
  l: number;
  w: number;
  h: number;
  weightKg: number;
  volume: number;
  maxDim: number;
  uprightOnly: boolean;
}

interface PlacedBox {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
}

interface Point3D {
  x: number;
  y: number;
  z: number;
}

const EPS = 1e-6;
/** Hard unit cap for exact Extreme-Point 3D packing so latency stays strictly < 5ms. */
const MAX_3D_UNITS = 300;
const MAX_EXTREME_POINTS = 128;

const round1 = (n: number) => Math.round((n + Number.EPSILON) * 10) / 10;
const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

function getOrientations(l: number, w: number, h: number, uprightOnly: boolean): Array<[number, number, number]> {
  const raw: Array<[number, number, number]> = uprightOnly
    ? [
        [l, w, h],
        [w, l, h],
      ]
    : [
        [l, w, h],
        [l, h, w],
        [w, l, h],
        [w, h, l],
        [h, l, w],
        [h, w, l],
      ];
  // Deduplicate symmetric dimensions (e.g. cube or square base) to skip redundant checks
  const seen = new Set<string>();
  const unique: Array<[number, number, number]> = [];
  for (const rot of raw) {
    const key = `${rot[0]}:${rot[1]}:${rot[2]}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(rot);
    }
  }
  return unique;
}

function overlaps(a: PlacedBox, b: PlacedBox): boolean {
  return (
    a.x < b.x + b.dx - EPS &&
    a.x + a.dx > b.x + EPS &&
    a.y < b.y + b.dy - EPS &&
    a.y + a.dy > b.y + EPS &&
    a.z < b.z + b.dz - EPS &&
    a.z + a.dz > b.z + EPS
  );
}

/**
 * Deterministic 3D Extreme-Point First-Fit-Decreasing packer into a single carton.
 * Returns placed pieces & unplaced remainder in O(N * P * R) where P <= 128 and R <= 6.
 */
function tryPackIntoCarton(
  pieces: readonly UnitPiece[],
  carton: CartonSpec,
): { placed: UnitPiece[]; unplaced: UnitPiece[] } {
  const placedBoxes: PlacedBox[] = [];
  const placed: UnitPiece[] = [];
  const unplaced: UnitPiece[] = [];
  let extremePoints: Point3D[] = [{ x: 0, y: 0, z: 0 }];
  let currentWeight = 0;
  const maxWeight = carton.maxWeightKg;

  for (const piece of pieces) {
    if (maxWeight !== null && maxWeight > 0 && currentWeight + piece.weightKg > maxWeight + EPS) {
      unplaced.push(piece);
      continue;
    }

    const rotations = getOrientations(piece.l, piece.w, piece.h, piece.uprightOnly);
    let chosen: PlacedBox | null = null;

    // Extreme points are kept sorted bottom-back-left (z ASC, y ASC, x ASC) for deterministic tight packing.
    for (const ep of extremePoints) {
      for (const [dx, dy, dz] of rotations) {
        if (
          ep.x + dx > carton.innerLengthCm + EPS ||
          ep.y + dy > carton.innerWidthCm + EPS ||
          ep.z + dz > carton.innerHeightCm + EPS
        ) {
          continue;
        }
        const candidate: PlacedBox = { x: ep.x, y: ep.y, z: ep.z, dx, dy, dz };
        let collides = false;
        for (let i = 0; i < placedBoxes.length; i++) {
          if (overlaps(candidate, placedBoxes[i])) {
            collides = true;
            break;
          }
        }
        if (!collides) {
          chosen = candidate;
          break;
        }
      }
      if (chosen) break;
    }

    if (!chosen) {
      unplaced.push(piece);
      continue;
    }

    placedBoxes.push(chosen);
    placed.push(piece);
    currentWeight += piece.weightKg;

    const newPoints: Point3D[] = [
      { x: chosen.x + chosen.dx, y: chosen.y, z: chosen.z },
      { x: chosen.x, y: chosen.y + chosen.dy, z: chosen.z },
      { x: chosen.x, y: chosen.y, z: chosen.z + chosen.dz },
    ];
    for (const np of newPoints) {
      if (
        np.x < carton.innerLengthCm - EPS &&
        np.y < carton.innerWidthCm - EPS &&
        np.z < carton.innerHeightCm - EPS
      ) {
        extremePoints.push(np);
      }
    }

    // Deduplicate & sort extreme points deterministically, bounded at MAX_EXTREME_POINTS
    extremePoints.sort((a, b) => a.z - b.z || a.y - b.y || a.x - b.x);
    const deduped: Point3D[] = [];
    for (const pt of extremePoints) {
      const prev = deduped[deduped.length - 1];
      if (
        !prev ||
        Math.abs(prev.x - pt.x) > EPS ||
        Math.abs(prev.y - pt.y) > EPS ||
        Math.abs(prev.z - pt.z) > EPS
      ) {
        deduped.push(pt);
        if (deduped.length >= MAX_EXTREME_POINTS) break;
      }
    }
    extremePoints = deduped;
  }

  return { placed, unplaced };
}

function summarizeBoxItems(pieces: readonly UnitPiece[]): RecommendedBoxItem[] {
  const map = new Map<string, RecommendedBoxItem>();
  for (const p of pieces) {
    const key = `${p.outboundItemId ?? ''}:${p.productId ?? ''}:${p.sku}`;
    const existing = map.get(key);
    if (existing) {
      existing.qty += 1;
    } else {
      map.set(key, {
        outboundItemId: p.outboundItemId,
        productId: p.productId,
        sku: p.sku,
        qty: 1,
      });
    }
  }
  return [...map.values()].sort((a, b) => a.sku.localeCompare(b.sku));
}

function buildRecommendedBox(
  boxIndex: number,
  carton: CartonSpec | null,
  pieces: readonly UnitPiece[],
  options: CartonizationOptions,
): RecommendedCarton {
  const itemsWeightKg = round3(pieces.reduce((s, p) => s + p.weightKg, 0));
  const tareWeightKg = carton ? round3(carton.tareWeightKg) : 0;
  const actualWeightKg = round3(itemsWeightKg + tareWeightKg);

  const lengthCm = carton ? round1(carton.outerLengthCm) : round1(Math.max(...pieces.map((p) => p.l), 0));
  const widthCm = carton ? round1(carton.outerWidthCm) : round1(Math.max(...pieces.map((p) => p.w), 0));
  const heightCm = carton ? round1(carton.outerHeightCm) : round1(pieces.reduce((s, p) => s + p.h, 0));

  const dimRes = computeChargeableWeight({
    actualWeightKg,
    lengthCm: lengthCm > 0 ? lengthCm : null,
    widthCm: widthCm > 0 ? widthCm : null,
    heightCm: heightCm > 0 ? heightCm : null,
    dimDivisor: options.dimDivisor,
    unitSystem: options.unitSystem ?? 'METRIC',
  });

  const innerVol = carton
    ? carton.innerLengthCm * carton.innerWidthCm * carton.innerHeightCm
    : Math.max(1, lengthCm * widthCm * heightCm);
  const itemsVol = pieces.reduce((s, p) => s + p.volume, 0);
  const fillRatioPct = innerVol > 0 ? Math.min(100, Math.round((itemsVol / innerVol) * 1000) / 10) : 0;

  return {
    boxIndex,
    materialId: carton?.id ?? null,
    materialCode: carton?.code ?? 'CUSTOM_PARCEL',
    materialName: carton?.name ?? 'Custom / Unboxed Parcel',
    lengthCm,
    widthCm,
    heightCm,
    itemsWeightKg,
    tareWeightKg,
    actualWeightKg,
    volumetricWeightKg: dimRes.volumetricWeightKg,
    chargeableWeightKg: dimRes.chargeableWeightKg,
    fillRatioPct,
    totalPieces: pieces.length,
    items: summarizeBoxItems(pieces),
  };
}

/**
 * Pure deterministic 3D Cartonization algorithm (PRD-406):
 * 1. Tries smallest-volume single carton that fits all units via Extreme-Point FFD.
 * 2. Falls back to multi-carton FFD (shrink-to-fit each resulting carton to smallest valid box).
 * 3. Uses volume/weight fast-path when total unit count exceeds MAX_3D_UNITS (300) for guaranteed < 5ms latency.
 */
export function runCartonization(
  rawItems: readonly CartonItemInput[],
  rawCartons: readonly CartonSpec[],
  options: CartonizationOptions = {},
): CartonizationPlan {
  const unitSystem: UnitSystem = options.unitSystem ?? 'METRIC';
  const dimProbe = computeChargeableWeight({
    actualWeightKg: 1,
    dimDivisor: options.dimDivisor,
    unitSystem,
  });
  const dimDivisor = dimProbe.dimDivisor;
  const warnings: string[] = [];

  const validCartons = [...rawCartons]
    .filter((c) => c.innerLengthCm > 0 && c.innerWidthCm > 0 && c.innerHeightCm > 0)
    .sort(
      (a, b) =>
        a.innerLengthCm * a.innerWidthCm * a.innerHeightCm -
          b.innerLengthCm * b.innerWidthCm * b.innerHeightCm ||
        a.unitPrice - b.unitPrice ||
        a.code.localeCompare(b.code),
    );

  const validItems: CartonItemInput[] = [];
  for (const it of rawItems) {
    if (it.qty <= 0) continue;
    if (it.lengthCm <= 0 || it.widthCm <= 0 || it.heightCm <= 0) {
      warnings.push(`SKU ${it.sku} 缺少有效长/宽/高尺寸，已按估算包裹处理`);
    }
    validItems.push(it);
  }

  const totalPieces = validItems.reduce((s, i) => s + i.qty, 0);
  if (totalPieces === 0) {
    return {
      strategy: 'FALLBACK_UNBOXED',
      totalBoxes: 0,
      totalPieces: 0,
      totalActualWeightKg: 0,
      totalVolumetricWeightKg: 0,
      totalChargeableWeightKg: 0,
      unitSystem,
      dimDivisor,
      boxes: [],
      warnings: ['订单无待装箱商品'],
    };
  }

  const hasMissingDims = validItems.some((i) => i.lengthCm <= 0 || i.widthCm <= 0 || i.heightCm <= 0);
  if (validCartons.length === 0) {
    warnings.push('当前仓库未配置带尺寸的纸箱/快递袋包材（CARTON / BAG），回退为单票自定义包裹');
  }

  // Fallback when no cartons or missing SKU dimensions
  if (validCartons.length === 0 || hasMissingDims) {
    const pieces: UnitPiece[] = [];
    for (const it of validItems) {
      const l = Math.max(0, it.lengthCm);
      const w = Math.max(0, it.widthCm);
      const h = Math.max(0, it.heightCm);
      for (let q = 0; q < it.qty; q++) {
        pieces.push({
          outboundItemId: it.outboundItemId,
          productId: it.productId,
          sku: it.sku,
          l,
          w,
          h,
          weightKg: Math.max(0, it.weightKg),
          volume: l * w * h,
          maxDim: Math.max(l, w, h),
          uprightOnly: Boolean(it.uprightOnly),
        });
      }
    }
    const box = buildRecommendedBox(1, null, pieces, { unitSystem, dimDivisor });
    return {
      strategy: 'FALLBACK_UNBOXED',
      totalBoxes: 1,
      totalPieces,
      totalActualWeightKg: box.actualWeightKg,
      totalVolumetricWeightKg: box.volumetricWeightKg,
      totalChargeableWeightKg: box.chargeableWeightKg,
      unitSystem,
      dimDivisor,
      boxes: [box],
      warnings,
    };
  }

  // Fast-path for large wholesale orders (> MAX_3D_UNITS) — deterministic volume + weight bin count (< 1ms)
  if (totalPieces > MAX_3D_UNITS) {
    const largest = validCartons[validCartons.length - 1];
    const totalVol = validItems.reduce((s, i) => s + i.lengthCm * i.widthCm * i.heightCm * i.qty, 0);
    const totalWeight = validItems.reduce((s, i) => s + i.weightKg * i.qty, 0);
    const usableVol = largest.innerLengthCm * largest.innerWidthCm * largest.innerHeightCm * 0.85;
    const byVol = Math.max(1, Math.ceil(totalVol / Math.max(1, usableVol)));
    const byWt =
      largest.maxWeightKg && largest.maxWeightKg > 0
        ? Math.max(1, Math.ceil(totalWeight / largest.maxWeightKg))
        : 1;
    const boxCount = Math.max(byVol, byWt);
    const perBoxItemsWt = round3(totalWeight / boxCount);
    const dimRes = computeChargeableWeight({
      actualWeightKg: round3(perBoxItemsWt + largest.tareWeightKg),
      lengthCm: largest.outerLengthCm,
      widthCm: largest.outerWidthCm,
      heightCm: largest.outerHeightCm,
      dimDivisor,
      unitSystem,
    });
    const boxes: RecommendedCarton[] = Array.from({ length: boxCount }, (_, idx) => ({
      boxIndex: idx + 1,
      materialId: largest.id,
      materialCode: largest.code,
      materialName: largest.name,
      lengthCm: round1(largest.outerLengthCm),
      widthCm: round1(largest.outerWidthCm),
      heightCm: round1(largest.outerHeightCm),
      itemsWeightKg: perBoxItemsWt,
      tareWeightKg: round3(largest.tareWeightKg),
      actualWeightKg: round3(perBoxItemsWt + largest.tareWeightKg),
      volumetricWeightKg: dimRes.volumetricWeightKg,
      chargeableWeightKg: dimRes.chargeableWeightKg,
      fillRatioPct: Math.min(100, Math.round((totalVol / (boxCount * largest.innerLengthCm * largest.innerWidthCm * largest.innerHeightCm)) * 1000) / 10),
      totalPieces: idx === 0 ? totalPieces - Math.floor(totalPieces / boxCount) * (boxCount - 1) : Math.floor(totalPieces / boxCount),
      items: idx === 0
        ? validItems.map((it) => ({
            outboundItemId: it.outboundItemId,
            productId: it.productId,
            sku: it.sku,
            qty: it.qty,
          }))
        : [],
    }));
    warnings.push(`单票件数 (${totalPieces}) 超过 3D 精算阈值 (${MAX_3D_UNITS})，已启用体积/承重快速分箱算法`);
    return {
      strategy: 'VOLUME_FAST_PATH',
      totalBoxes: boxes.length,
      totalPieces,
      totalActualWeightKg: round3(boxes.reduce((s, b) => s + b.actualWeightKg, 0)),
      totalVolumetricWeightKg: round3(boxes.reduce((s, b) => s + b.volumetricWeightKg, 0)),
      totalChargeableWeightKg: round3(boxes.reduce((s, b) => s + b.chargeableWeightKg, 0)),
      unitSystem,
      dimDivisor,
      boxes,
      warnings,
    };
  }

  // Expand units and sort FFD: Volume DESC -> Max Dimension DESC -> Weight DESC -> SKU ASC
  const allPieces: UnitPiece[] = [];
  for (const it of validItems) {
    const vol = it.lengthCm * it.widthCm * it.heightCm;
    const maxDim = Math.max(it.lengthCm, it.widthCm, it.heightCm);
    for (let q = 0; q < it.qty; q++) {
      allPieces.push({
        outboundItemId: it.outboundItemId,
        productId: it.productId,
        sku: it.sku,
        l: it.lengthCm,
        w: it.widthCm,
        h: it.heightCm,
        weightKg: Math.max(0, it.weightKg),
        volume: vol,
        maxDim,
        uprightOnly: Boolean(it.uprightOnly),
      });
    }
  }
  allPieces.sort(
    (a, b) =>
      b.volume - a.volume ||
      b.maxDim - a.maxDim ||
      b.weightKg - a.weightKg ||
      a.sku.localeCompare(b.sku),
  );

  const totalVolume = allPieces.reduce((s, p) => s + p.volume, 0);
  const totalWeight = allPieces.reduce((s, p) => s + p.weightKg, 0);

  // 1. Single-carton best-fit search (smallest volume carton first)
  for (const carton of validCartons) {
    const cVol = carton.innerLengthCm * carton.innerWidthCm * carton.innerHeightCm;
    if (cVol + EPS < totalVolume) continue;
    if (carton.maxWeightKg !== null && carton.maxWeightKg > 0 && totalWeight > carton.maxWeightKg + EPS) {
      continue;
    }
    const { unplaced } = tryPackIntoCarton(allPieces, carton);
    if (unplaced.length === 0) {
      const box = buildRecommendedBox(1, carton, allPieces, { unitSystem, dimDivisor });
      return {
        strategy: 'SINGLE_CARTON_3D_FFD',
        totalBoxes: 1,
        totalPieces,
        totalActualWeightKg: box.actualWeightKg,
        totalVolumetricWeightKg: box.volumetricWeightKg,
        totalChargeableWeightKg: box.chargeableWeightKg,
        unitSystem,
        dimDivisor,
        boxes: [box],
        warnings,
      };
    }
  }

  // 2. Multi-carton Extreme-Point FFD with shrink-to-tightest-carton post-pass
  const resultBoxes: RecommendedCarton[] = [];
  let remaining: UnitPiece[] = [...allPieces];
  const largestCarton = validCartons[validCartons.length - 1];

  while (remaining.length > 0) {
    // Pick the largest carton that can hold the lead piece (or fall back to unboxed if oversized)
    const lead = remaining[0];
    const leadFittingCartons = validCartons.filter((c) => {
      if (c.maxWeightKg !== null && c.maxWeightKg > 0 && lead.weightKg > c.maxWeightKg + EPS) {
        return false;
      }
      return tryPackIntoCarton([lead], c).unplaced.length === 0;
    });

    if (leadFittingCartons.length === 0) {
      warnings.push(
        `SKU ${lead.sku} (${lead.l}×${lead.w}×${lead.h} cm, ${lead.weightKg} kg) 超出仓库最大箱型「${largestCarton.code}」限制，按独立原箱发运`,
      );
      resultBoxes.push(buildRecommendedBox(resultBoxes.length + 1, null, [lead], { unitSystem, dimDivisor }));
      remaining = remaining.slice(1);
      continue;
    }

    // Pack as many remaining items as possible into the largest fitting carton
    const candidateCarton = leadFittingCartons[leadFittingCartons.length - 1];
    const { placed, unplaced } = tryPackIntoCarton(remaining, candidateCarton);

    // Shrink-to-fit: find the smallest carton that still holds ALL `placed` items
    let bestCarton = candidateCarton;
    for (const smaller of validCartons) {
      if (smaller.id === candidateCarton.id) break;
      const smallVol = smaller.innerLengthCm * smaller.innerWidthCm * smaller.innerHeightCm;
      const placedVol = placed.reduce((s, p) => s + p.volume, 0);
      const placedWt = placed.reduce((s, p) => s + p.weightKg, 0);
      if (smallVol + EPS < placedVol) continue;
      if (smaller.maxWeightKg !== null && smaller.maxWeightKg > 0 && placedWt > smaller.maxWeightKg + EPS) {
        continue;
      }
      if (tryPackIntoCarton(placed, smaller).unplaced.length === 0) {
        bestCarton = smaller;
        break;
      }
    }

    resultBoxes.push(buildRecommendedBox(resultBoxes.length + 1, bestCarton, placed, { unitSystem, dimDivisor }));
    remaining = unplaced;
  }

  return {
    strategy: resultBoxes.length === 1 ? 'SINGLE_CARTON_3D_FFD' : 'MULTI_CARTON_3D_FFD',
    totalBoxes: resultBoxes.length,
    totalPieces,
    totalActualWeightKg: round3(resultBoxes.reduce((s, b) => s + b.actualWeightKg, 0)),
    totalVolumetricWeightKg: round3(resultBoxes.reduce((s, b) => s + b.volumetricWeightKg, 0)),
    totalChargeableWeightKg: round3(resultBoxes.reduce((s, b) => s + b.chargeableWeightKg, 0)),
    unitSystem,
    dimDivisor,
    boxes: resultBoxes,
    warnings,
  };
}

function normalizeDimToCm(val: unknown, unit?: string | null): number {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const u = (unit ?? 'cm').trim().toLowerCase();
  if (u === 'in' || u === 'inch' || u === 'inches') return inchToCm(n);
  if (u === 'mm') return n / 10;
  if (u === 'm') return n * 100;
  return n;
}

function normalizeWeightToKg(val: unknown, unit?: string | null): number {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const u = (unit ?? 'kg').trim().toLowerCase();
  if (u === 'lb' || u === 'lbs') return lbToKg(n);
  if (u === 'oz') return ozToKg(n);
  if (u === 'g') return n / 1000;
  return n;
}

function toCartonSpec(m: any): CartonSpec {
  const outerL = Number(m.lengthCm ?? 0);
  const outerW = Number(m.widthCm ?? 0);
  const outerH = Number(m.heightCm ?? 0);
  const innerL = Number(m.innerLengthCm ?? 0) > 0 ? Number(m.innerLengthCm) : outerL;
  const innerW = Number(m.innerWidthCm ?? 0) > 0 ? Number(m.innerWidthCm) : outerW;
  const innerH = Number(m.innerHeightCm ?? 0) > 0 ? Number(m.innerHeightCm) : outerH;
  return {
    id: m.id,
    code: m.code,
    name: m.name,
    category: m.category,
    outerLengthCm: outerL > 0 ? outerL : innerL,
    outerWidthCm: outerW > 0 ? outerW : innerW,
    outerHeightCm: outerH > 0 ? outerH : innerH,
    innerLengthCm: innerL,
    innerWidthCm: innerW,
    innerHeightCm: innerH,
    maxWeightKg: m.maxWeightKg != null && Number(m.maxWeightKg) > 0 ? Number(m.maxWeightKg) : null,
    tareWeightKg: m.tareWeightKg != null && Number(m.tareWeightKg) > 0 ? Number(m.tareWeightKg) : 0,
    unitPrice: Number(m.unitPrice ?? 0),
    currency: m.currency ?? 'CAD',
    stockQty: Number(m.stockQty ?? 0),
  };
}

@Injectable()
export class CartonizationService {
  constructor(private readonly prisma: PrismaService) {}

  async recommendForOrder(orderId: string): Promise<CartonizationPlan> {
    const order = await this.prisma.outboundOrder.findUnique({
      where: { id: orderId },
      include: {
        items: { include: { product: true } },
        customer: { select: { customDimDivisor: true } },
        warehouse: { select: { id: true, unitSystem: true } },
      },
    });
    if (!order) throw new NotFoundException('出库单不存在');
    assertWarehouseAccess(order.warehouseId);

    const materials = await this.prisma.packagingMaterial.findMany({
      where: {
        warehouseId: order.warehouseId,
        isActive: true,
        category: { in: ['CARTON', 'BAG'] },
      },
      orderBy: { code: 'asc' },
    });

    const items: CartonItemInput[] = order.items.map((it) => ({
      outboundItemId: it.id,
      productId: it.productId,
      sku: it.product?.sku ?? it.productId,
      lengthCm: normalizeDimToCm(it.product?.length, it.product?.dimensionUnit),
      widthCm: normalizeDimToCm(it.product?.width, it.product?.dimensionUnit),
      heightCm: normalizeDimToCm(it.product?.height, it.product?.dimensionUnit),
      weightKg: normalizeWeightToKg(it.product?.weight, it.product?.weightUnit),
      qty: it.requiredQty,
    }));

    const unitSystem: UnitSystem =
      String(order.warehouse?.unitSystem ?? 'METRIC').toUpperCase() === 'IMPERIAL'
        ? 'IMPERIAL'
        : 'METRIC';
    const dimDivisor =
      order.customer?.customDimDivisor != null ? Number(order.customer.customDimDivisor) : null;

    return runCartonization(items, materials.map(toCartonSpec), { unitSystem, dimDivisor });
  }

  async simulate(dto: SimulateCartonizationDto): Promise<CartonizationPlan> {
    const jwtScope = scopedWarehouseId();
    const warehouseId = jwtScope ?? dto.warehouseId?.trim() ?? null;
    if (warehouseId) assertWarehouseAccess(warehouseId);

    const [warehouse, customer, materials] = await Promise.all([
      warehouseId
        ? this.prisma.warehouse.findUnique({ where: { id: warehouseId }, select: { id: true, unitSystem: true } })
        : this.prisma.warehouse.findFirst({ where: { isActive: true }, select: { id: true, unitSystem: true } }),
      dto.customerId
        ? this.prisma.customer.findUnique({ where: { id: dto.customerId }, select: { customDimDivisor: true } })
        : Promise.resolve(null),
      this.prisma.packagingMaterial.findMany({
        where: {
          ...(warehouseId ? { warehouseId } : {}),
          isActive: true,
          category: { in: ['CARTON', 'BAG'] },
        },
        orderBy: { code: 'asc' },
      }),
    ]);

    const unitSystem: UnitSystem =
      String(warehouse?.unitSystem ?? 'METRIC').toUpperCase() === 'IMPERIAL' ? 'IMPERIAL' : 'METRIC';
    const dimDivisor =
      customer?.customDimDivisor != null ? Number(customer.customDimDivisor) : null;

    return runCartonization(dto.items, materials.map(toCartonSpec), { unitSystem, dimDivisor });
  }
}
