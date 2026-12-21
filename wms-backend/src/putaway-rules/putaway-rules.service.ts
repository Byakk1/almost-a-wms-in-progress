import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import {
  assertWarehouseAccess,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import { CreatePutawayRuleDto, UpdatePutawayRuleDto } from './dto/putaway-rule.dto';

// Minimal shapes the recommendation engine needs. Kept local so the engine is a
// pure function over plain data — the caller (putaway-tasks list) owns DB access.
export interface TaskForRec {
  id: string;
  warehouseId: string;
  itemType: string | null;
  customerId?: string | null;
  productId?: string | null;
  batchNo?: string | null;
  qty?: number;
}
export interface RuleRow {
  warehouseId: string;
  zone: string;
  strategy?: string | null;
  productCategory: string | null;
  priority: number;
  effectiveFrom?: Date | null;
  effectiveTo?: Date | null;
}
export interface LocationRow {
  id: string;
  code: string;
  warehouseId: string;
  zone: string | null;
  locationType?: string | null;
  dedicatedCustomerId?: string | null;
  dedicatedProductId?: string | null;
  maxQty?: number | null;
}
export interface OccupiedBinCandidate {
  locationId: string;
  locationCode: string;
  warehouseId: string;
  zone: string | null;
  customerId: string;
  productId: string;
  batchNo: string | null;
  currentQty: number;
  maxQty?: number | null;
}
export interface Recommendation {
  recommendedLocationId: string | null;
  recommendedLocationCode: string | null;
  matchedStrategy?: string;
}

@Injectable()
export class PutawayRulesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly opLog?: OperationLogService,
  ) {}

  async findAll(warehouseId?: string) {
    const effectiveWh = scopedWarehouseId() ?? warehouseId;
    return this.prisma.putawayRule.findMany({
      where: effectiveWh ? { warehouseId: effectiveWh } : {},
      include: { warehouse: { select: { id: true, code: true, name: true } } },
      orderBy: [{ warehouseId: 'asc' }, { priority: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async create(dto: CreatePutawayRuleDto, actor?: { sub?: string }) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId)!;
    const effectiveFrom = dto.effectiveFrom ? new Date(dto.effectiveFrom) : null;
    const effectiveTo = dto.effectiveTo ? new Date(dto.effectiveTo) : null;
    if (effectiveFrom && effectiveTo && effectiveTo.getTime() <= effectiveFrom.getTime()) {
      throw new BadRequestException('失效时间必须晚于生效时间');
    }

    const created = await this.prisma.putawayRule.create({
      data: {
        warehouseId,
        zone: dto.zone.trim(),
        strategy: dto.strategy ?? 'EMPTY_BY_ZONE',
        productCategory: dto.productCategory?.trim() || null,
        priority: dto.priority ?? 0,
        isActive: dto.isActive ?? true,
        effectiveFrom,
        effectiveTo,
      },
      include: { warehouse: { select: { id: true, code: true, name: true } } },
    });

    await this.opLog?.log({
      entityType: 'PUTAWAY_RULE',
      entityId: created.id,
      action: 'CREATE',
      afterData: created,
      description: `新增上架规则：区 ${created.zone} / 品类 ${created.productCategory ?? '*'}（优先级 ${created.priority}）`,
      operatorId: actor?.sub,
    });
    return created;
  }

  async update(id: string, dto: UpdatePutawayRuleDto, actor?: { sub?: string }) {
    const before = await this.prisma.putawayRule.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('上架规则不存在');
    assertWarehouseAccess(before.warehouseId);

    const effectiveFrom =
      dto.effectiveFrom === undefined
        ? before.effectiveFrom
        : dto.effectiveFrom === null
          ? null
          : new Date(dto.effectiveFrom);
    const effectiveTo =
      dto.effectiveTo === undefined
        ? before.effectiveTo
        : dto.effectiveTo === null
          ? null
          : new Date(dto.effectiveTo);
    if (effectiveFrom && effectiveTo && effectiveTo.getTime() <= effectiveFrom.getTime()) {
      throw new BadRequestException('失效时间必须晚于生效时间');
    }

    const updated = await this.prisma.putawayRule.update({
      where: { id },
      data: {
        ...(dto.zone !== undefined ? { zone: dto.zone.trim() } : {}),
        ...(dto.strategy !== undefined ? { strategy: dto.strategy } : {}),
        ...(dto.productCategory !== undefined
          ? { productCategory: dto.productCategory?.trim() || null }
          : {}),
        ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.effectiveFrom !== undefined ? { effectiveFrom } : {}),
        ...(dto.effectiveTo !== undefined ? { effectiveTo } : {}),
      },
      include: { warehouse: { select: { id: true, code: true, name: true } } },
    });

    await this.opLog?.log({
      entityType: 'PUTAWAY_RULE',
      entityId: id,
      action: 'UPDATE',
      beforeData: before,
      afterData: updated,
      description: `更新上架规则 ${id}（区 ${updated.zone}，优先级 ${updated.priority}）`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async remove(id: string, actor?: { sub?: string }) {
    const before = await this.prisma.putawayRule.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('上架规则不存在');
    assertWarehouseAccess(before.warehouseId);
    await this.prisma.putawayRule.delete({ where: { id } });
    await this.opLog?.log({
      entityType: 'PUTAWAY_RULE',
      entityId: id,
      action: 'DELETE',
      beforeData: before,
      description: `删除上架规则 ${id}（区 ${before.zone}）`,
      operatorId: actor?.sub,
    });
    return { deleted: true, id };
  }

  /**
   * Recommend an EMPTY location for each task. Pure function over pre-fetched data.
   *
   * For each task, in input order:
   *   1. pick the highest-priority active rule (same warehouse) whose productCategory
   *      matches the product's itemType — an exact match wins over the '*'/NULL catch-all;
   *   2. take the first EMPTY location in that rule's zone (same warehouse) not already
   *      handed to an earlier task in THIS response;
   *   3. fall back to any EMPTY same-warehouse location; else null (operator picks manually).
   *
   * Dedup is response-scoped: within one list() call two tasks never receive the same
   * single-occupancy location. This is advisory only — it is NOT a reservation. putaway()
   * remains the source of truth that actually flips a location to OCCUPIED.
   *
   * @param rules MUST be pre-sorted by priority DESC.
   */
  recommendForTasks(
    tasks: TaskForRec[],
    rules: RuleRow[],
    emptyLocations: LocationRow[],
    context?: {
      occupiedSameSkuBins?: OccupiedBinCandidate[];
      dedicatedPickBins?: Array<LocationRow & { currentQty: number }>;
    },
  ): Map<string, Recommendation> {
    const used = new Set<string>();
    const result = new Map<string, Recommendation>();

    const now = new Date();
    for (const task of tasks) {
      const cat = task.itemType ?? null;
      const whRules = rules.filter(
        (r) =>
          r.warehouseId === task.warehouseId &&
          (!r.effectiveFrom || now >= r.effectiveFrom) &&
          (!r.effectiveTo || now < r.effectiveTo),
      );
      const rule =
        whRules.find((r) => r.productCategory === cat) ??
        whRules.find((r) => r.productCategory === '*' || r.productCategory === null);

      const strategy = rule?.strategy ?? 'EMPTY_BY_ZONE';
      let matchedLoc: { id: string; code: string } | undefined;
      let matchedStrategy = 'EMPTY_FALLBACK';

      // Strategy 1: DIRECT_TO_PICK — route straight to a dedicated PICK bin that is below maxQty
      if (
        strategy === 'DIRECT_TO_PICK' &&
        task.customerId &&
        task.productId &&
        context?.dedicatedPickBins?.length
      ) {
        const pickHit = context.dedicatedPickBins.find(
          (b) =>
            b.warehouseId === task.warehouseId &&
            b.dedicatedCustomerId === task.customerId &&
            b.dedicatedProductId === task.productId &&
            (!b.maxQty || b.currentQty + (task.qty ?? 1) <= b.maxQty),
        );
        if (pickHit) {
          matchedLoc = { id: pickHit.id, code: pickHit.code };
          matchedStrategy = 'DIRECT_TO_PICK';
        }
      }

      // Strategy 2: CONSOLIDATE_SAME_SKU_LOT — merge into an occupied bin holding the same (customer, product, batch)
      if (
        !matchedLoc &&
        strategy === 'CONSOLIDATE_SAME_SKU_LOT' &&
        task.customerId &&
        task.productId &&
        context?.occupiedSameSkuBins?.length
      ) {
        const consolHit = context.occupiedSameSkuBins.find(
          (b) =>
            b.warehouseId === task.warehouseId &&
            (!rule?.zone || b.zone === rule.zone) &&
            b.customerId === task.customerId &&
            b.productId === task.productId &&
            (b.batchNo ?? null) === (task.batchNo ?? null) &&
            (!b.maxQty || b.currentQty + (task.qty ?? 1) <= b.maxQty),
        );
        if (consolHit) {
          matchedLoc = { id: consolHit.locationId, code: consolHit.locationCode };
          matchedStrategy = 'CONSOLIDATE_SAME_SKU_LOT';
        }
      }

      // Strategy 3: EMPTY_BY_ZONE (or fallback when DIRECT_TO_PICK / CONSOLIDATE had no eligible bin)
      if (!matchedLoc && rule) {
        const emptyZone = emptyLocations.find(
          (l) =>
            l.warehouseId === task.warehouseId &&
            l.zone === rule.zone &&
            !used.has(l.id),
        );
        if (emptyZone) {
          used.add(emptyZone.id);
          matchedLoc = { id: emptyZone.id, code: emptyZone.code };
          matchedStrategy = 'EMPTY_BY_ZONE';
        }
      }
      if (!matchedLoc) {
        const anyEmpty = emptyLocations.find(
          (l) => l.warehouseId === task.warehouseId && !used.has(l.id),
        );
        if (anyEmpty) {
          used.add(anyEmpty.id);
          matchedLoc = { id: anyEmpty.id, code: anyEmpty.code };
          matchedStrategy = 'EMPTY_FALLBACK';
        }
      }

      if (matchedLoc) {
        result.set(task.id, {
          recommendedLocationId: matchedLoc.id,
          recommendedLocationCode: matchedLoc.code,
          matchedStrategy,
        });
      } else {
        result.set(task.id, {
          recommendedLocationId: null,
          recommendedLocationCode: null,
        });
      }
    }

    return result;
  }
}
