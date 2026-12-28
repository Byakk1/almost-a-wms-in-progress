import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ExceptionStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PutawayRulesService, Recommendation } from '../putaway-rules/putaway-rules.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { OperationLogService } from '../common/operation-log.service';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import {
  assertTransition,
  EXCEPTION_CASE_TRANSITIONS,
  PUTAWAY_TASK_TRANSITIONS,
  RECEIVING_TRANSITIONS,
} from '../common/state-machine';
import { PutawayDto, ReservePutawayBinDto, ResolvePutawayDiffDto } from './dto/putaway.dto';
import { assertWarehouseAccess, scopedWarehouseId } from '../common/warehouse-scope';
import { currentActor } from '../common/actor-context';
import { unitVolumeCbm } from '../storage/storage-types';

interface ListPutawayQuery {
  page?: number;
  pageSize?: number;
  status?: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
}

interface ListPutawayDiffsQuery {
  page?: number;
  pageSize?: number;
  status?: string;
  keyword?: string;
}

@Injectable()
export class PutawayTasksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly putawayRules: PutawayRulesService,
    private readonly invTx: InventoryTransactionService,
    private readonly opLog: OperationLogService,
  ) {}

  async list(query: ListPutawayQuery) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);
    const wh = scopedWarehouseId();

    const where: any = {};
    if (wh) where.warehouseId = wh;
    if (query.status) where.status = query.status;

    const [rows, total] = await Promise.all([
      this.prisma.putawayTask.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          product: true,
          location: true,
          warehouse: { select: { id: true, code: true, name: true } },
          receivingOrder: { select: { receivingNo: true } },
          outboundOrder: { select: { orderNo: true } },
          reservation: {
            include: { location: { select: { id: true, code: true } } },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.putawayTask.count({ where }),
    ]);

    // Recommend an EMPTY location for PENDING tasks (additive, advisory — see
    // PutawayRulesService.recommendForTasks). Guarded so non-PENDING pages add 0 queries.
    const pendingRows = rows.filter((t) => t.status === 'PENDING');
    let recommendations = new Map<string, Recommendation>();
    if (pendingRows.length > 0) {
      const warehouseIds = [...new Set(pendingRows.map((t) => t.warehouseId))];
      const [rules, emptyLocations] = await Promise.all([
        this.prisma.putawayRule.findMany({
          where: { warehouseId: { in: warehouseIds }, isActive: true },
          orderBy: { priority: 'desc' },
        }),
        this.prisma.location.findMany({
          where: { warehouseId: { in: warehouseIds }, status: 'EMPTY' },
          orderBy: [{ zone: 'asc' }, { code: 'asc' }],
        }),
      ]);
      const needsConsolidate = rules.some((r) => r.strategy === 'CONSOLIDATE_SAME_SKU_LOT');
      const needsDirectToPick = rules.some((r) => r.strategy === 'DIRECT_TO_PICK');

      const productIds = [...new Set(pendingRows.map((t) => t.productId).filter(Boolean))];
      const [occupiedSameSkuBins, dedicatedPickBins] = await Promise.all([
        needsConsolidate && productIds.length > 0
          ? this.prisma.inventory
              .findMany({
                where: {
                  warehouseId: { in: warehouseIds },
                  productId: { in: productIds },
                  totalQty: { gt: 0 },
                  location: { status: { not: 'DISABLED' } },
                },
                include: {
                  location: {
                    select: { id: true, code: true, zone: true, maxQty: true },
                  },
                },
              })
              .then((invs) =>
                invs
                  .filter((inv) => inv.location)
                  .map((inv) => ({
                    locationId: inv.location!.id,
                    locationCode: inv.location!.code,
                    warehouseId: inv.warehouseId,
                    zone: inv.location!.zone,
                    customerId: inv.customerId,
                    productId: inv.productId,
                    batchNo: inv.batchNo ?? null,
                    currentQty: inv.totalQty,
                    maxQty: inv.location!.maxQty ?? null,
                  })),
              )
          : Promise.resolve([]),
        needsDirectToPick && productIds.length > 0
          ? this.prisma.location
              .findMany({
                where: {
                  warehouseId: { in: warehouseIds },
                  locationType: 'PICK',
                  status: { not: 'DISABLED' },
                  dedicatedProductId: { in: productIds },
                },
                include: {
                  inventoryItems: {
                    select: { totalQty: true },
                  },
                },
              })
              .then((locs) =>
                locs.map((loc) => ({
                  id: loc.id,
                  code: loc.code,
                  warehouseId: loc.warehouseId,
                  zone: loc.zone,
                  locationType: loc.locationType,
                  dedicatedCustomerId: loc.dedicatedCustomerId,
                  dedicatedProductId: loc.dedicatedProductId,
                  maxQty: loc.maxQty,
                  currentQty: loc.inventoryItems.reduce((sum, i) => sum + i.totalQty, 0),
                })),
              )
          : Promise.resolve([]),
      ]);

      recommendations = this.putawayRules.recommendForTasks(
        pendingRows.map((t) => ({
          id: t.id,
          warehouseId: t.warehouseId,
          itemType: t.product?.itemType ?? null,
          customerId: t.product?.customerId ?? null,
          productId: t.productId,
          batchNo: t.originBatchNo ?? null,
          qty: t.qty,
        })),
        rules,
        emptyLocations,
        { occupiedSameSkuBins, dedicatedPickBins },
      );
    }

    const now = new Date();
    const data = rows.map((t) => {
      const rec = recommendations.get(t.id);
      const resv = (t as any).reservation;
      const activeResv =
        resv && resv.status === 'ACTIVE' && new Date(resv.expiresAt) > now ? resv : null;
      return {
        id: t.id,
        taskNo: t.taskNo,
        warehouseId: t.warehouseId,
        warehouseCode: t.warehouse?.code ?? null,
        sourceType: t.sourceType ?? 'RECEIVING',
        receivingNo: t.receivingOrder?.receivingNo ?? null,
        outboundOrderNo: t.outboundOrder?.orderNo ?? null,
        sku: t.product?.sku,
        productName: t.product?.name,
        originBatchNo: t.originBatchNo ?? null,
        expiryDate: (t as { expiryDate?: Date | null }).expiryDate
          ? (t as { expiryDate?: Date | null }).expiryDate!.toISOString().slice(0, 10)
          : null,
        qty: t.qty,
        locationId: t.locationId,
        locationCode: t.location?.code ?? null,
        recommendedLocationId: activeResv?.locationId ?? rec?.recommendedLocationId ?? null,
        recommendedLocationCode: activeResv?.location?.code ?? rec?.recommendedLocationCode ?? null,
        reservedLocationId: activeResv?.locationId ?? null,
        reservedLocationCode: activeResv?.location?.code ?? null,
        reservationExpiresAt: activeResv?.expiresAt ?? null,
        status: t.status,
        createdAt: t.createdAt,
      };
    });

    return { data, pagination: { page, pageSize, total } };
  }

  // ─── S3-T3: Bin Capacity, Temperature & Mixed-SKU Validator + Concurrent Reservation ──

  private computeTaskMetrics(
    product: {
      length?: unknown;
      width?: unknown;
      height?: unknown;
      dimensionUnit?: string | null;
      weight?: unknown;
    },
    qty: number,
  ): { cbm: number; weightKg: number } {
    const unitCbm = unitVolumeCbm({
      length: product.length != null ? Number(product.length) : null,
      width: product.width != null ? Number(product.width) : null,
      height: product.height != null ? Number(product.height) : null,
      dimensionUnit: product.dimensionUnit ?? 'cm',
    });
    const cbm = unitCbm !== null ? Math.round(unitCbm * qty * 10000) / 10000 : 0;
    const weightKg = Math.round(Number(product.weight ?? 0) * qty * 1000) / 1000;
    return { cbm, weightKg };
  }

  private async validateBinFitInTx(
    tx: any,
    params: {
      location: {
        id: string;
        code: string;
        warehouseId: string;
        zone: string | null;
        locationTypeConfigId?: string | null;
      };
      product: {
        id: string;
        sku: string;
        isRefrigerated?: boolean;
        length?: unknown;
        width?: unknown;
        height?: unknown;
        dimensionUnit?: string | null;
        weight?: unknown;
      };
      qty: number;
      excludePutawayTaskId?: string;
    },
  ): Promise<{
    ok: boolean;
    violations: string[];
    allowMixedSku: boolean;
    hasTypeConfig: boolean;
    taskCbm: number;
    taskWeightKg: number;
  }> {
    const { location, product, qty, excludePutawayTaskId } = params;
    const { cbm: taskCbm, weightKg: taskWeightKg } = this.computeTaskMetrics(product, qty);
    const violations: string[] = [];

    // 1. Zone temperature check (WarehouseZone.temperatureType vs Product.isRefrigerated)
    if (location.zone && typeof tx.warehouseZone?.findFirst === 'function') {
      const zoneRow = await tx.warehouseZone.findFirst({
        where: { warehouseId: location.warehouseId, code: location.zone, isActive: true },
        select: { code: true, temperatureType: true },
      });
      if (zoneRow) {
        const temp = (zoneRow.temperatureType || 'AMBIENT').toUpperCase();
        if (product.isRefrigerated && temp === 'AMBIENT') {
          violations.push(
            `温层不符：冷藏商品 ${product.sku} 不可上架至常温库区 ${zoneRow.code}（需 COLD / FROZEN 库区）`,
          );
        } else if (!product.isRefrigerated && temp === 'FROZEN') {
          violations.push(
            `温层不符：常温商品 ${product.sku} 不可上架至冷冻库区 ${zoneRow.code}`,
          );
        }
      }
    }

    // 2. LocationTypeConfig checks (allowMixedSku, maxVolumeCbm, maxWeightKg)
    let typeConfig: {
      maxVolumeCbm: unknown;
      maxWeightKg: unknown;
      allowMixedSku: boolean;
    } | null = null;
    if (
      location.locationTypeConfigId &&
      typeof tx.locationTypeConfig?.findUnique === 'function'
    ) {
      typeConfig = await tx.locationTypeConfig.findUnique({
        where: { id: location.locationTypeConfigId },
        select: { maxVolumeCbm: true, maxWeightKg: true, allowMixedSku: true },
      });
    }

    const allowMixedSku = typeConfig ? Boolean(typeConfig.allowMixedSku) : true;
    const now = new Date();

    if (typeConfig && typeof tx.inventory?.findMany === 'function') {
      const existingInv = await tx.inventory.findMany({
        where: { locationId: location.id, totalQty: { gt: 0 } },
        include: {
          product: {
            select: { id: true, weight: true, length: true, width: true, height: true, dimensionUnit: true },
          },
        },
      });
      const activeResvs =
        typeof tx.locationReservation?.findMany === 'function'
          ? await tx.locationReservation.findMany({
              where: {
                locationId: location.id,
                status: 'ACTIVE',
                expiresAt: { gt: now },
                ...(excludePutawayTaskId ? { putawayTaskId: { not: excludePutawayTaskId } } : {}),
              },
              include: { putawayTask: { select: { productId: true } } },
            })
          : [];

      if (!allowMixedSku) {
        const hasOtherSkuInv = existingInv.some((r: any) => r.productId !== product.id);
        const hasOtherResv = activeResvs.length > 0;
        if (hasOtherSkuInv) {
          violations.push(`库位 ${location.code} 配置为禁止混放（allowMixedSku=false），已存放其他 SKU`);
        } else if (hasOtherResv) {
          violations.push(`库位 ${location.code} 禁止混放且已被其他上架任务并发预占`);
        }
      }

      const maxCbm = typeConfig.maxVolumeCbm != null ? Number(typeConfig.maxVolumeCbm) : null;
      const maxKg = typeConfig.maxWeightKg != null ? Number(typeConfig.maxWeightKg) : null;

      if (maxCbm !== null || maxKg !== null) {
        let occupiedCbm = 0;
        let occupiedKg = 0;
        for (const r of existingInv) {
          const m = this.computeTaskMetrics(r.product ?? {}, Number(r.totalQty ?? 0));
          occupiedCbm += m.cbm;
          occupiedKg += m.weightKg;
        }
        const reservedCbm = activeResvs.reduce(
          (s: number, r: any) => s + Number(r.reservedCbm ?? 0),
          0,
        );
        const reservedKg = activeResvs.reduce(
          (s: number, r: any) => s + Number(r.reservedWeightKg ?? 0),
          0,
        );

        if (maxCbm !== null && occupiedCbm + reservedCbm + taskCbm > maxCbm + 1e-6) {
          violations.push(
            `库位 ${location.code} 容积超限：已用+预占 ${(occupiedCbm + reservedCbm).toFixed(4)} + 本次 ${taskCbm.toFixed(4)} > 上限 ${maxCbm.toFixed(4)} CBM`,
          );
        }
        if (maxKg !== null && occupiedKg + reservedKg + taskWeightKg > maxKg + 1e-4) {
          violations.push(
            `库位 ${location.code} 承重超限：已用+预占 ${(occupiedKg + reservedKg).toFixed(2)} + 本次 ${taskWeightKg.toFixed(2)} > 上限 ${maxKg.toFixed(2)} kg`,
          );
        }
      }
    }

    return {
      ok: violations.length === 0,
      violations,
      allowMixedSku,
      hasTypeConfig: Boolean(typeConfig),
      taskCbm,
      taskWeightKg,
    };
  }

  /**
   * S3-T3: Concurrency-safe bin recommendation & reservation (15-min TTL by default).
   * Acquires `SELECT id FROM "Location" WHERE id = $1 FOR UPDATE` on candidate bin(s)
   * before evaluating remaining volume/weight/mixed-SKU/temperature, and sets
   * `activeLocationLock = locationId` on exclusive (non-mixed) bins.
   */
  async reserveBin(
    idOrNo: string,
    dto: ReservePutawayBinDto = {},
    actor?: { sub?: string; email?: string },
  ) {
    const ref = idOrNo.trim();
    const ttlMinutes = Math.min(120, Math.max(1, Number(dto.ttlMinutes ?? 15)));

    return this.prisma.$transaction(async (tx) => {
      let task = await tx.putawayTask.findUnique({
        where: { id: ref },
        include: { product: true, reservation: true },
      });
      if (!task) {
        task = await tx.putawayTask.findFirst({
          where: { taskNo: ref },
          include: { product: true, reservation: true },
        });
      }
      if (!task) throw new NotFoundException('上架任务不存在');
      assertWarehouseAccess(task.warehouseId);
      if (task.status !== 'PENDING' && task.status !== 'IN_PROGRESS') {
        throw new BadRequestException(`上架任务 ${task.taskNo} 当前状态为 ${task.status}，不可预占库位`);
      }

      const now = new Date();
      // Expire overdue reservations inside this warehouse first so freed bins are immediately reusable.
      await tx.locationReservation.updateMany({
        where: {
          status: 'ACTIVE',
          expiresAt: { lte: now },
          location: { warehouseId: task.warehouseId },
        },
        data: { status: 'EXPIRED', activeLocationLock: null },
      });

      // Return existing active reservation idempotently if no explicit location change requested
      if (
        task.reservation &&
        task.reservation.status === 'ACTIVE' &&
        task.reservation.expiresAt > now &&
        !dto.locationId?.trim()
      ) {
        const loc = await tx.location.findUnique({
          where: { id: task.reservation.locationId },
          select: { id: true, code: true, zone: true },
        });
        return {
          ...task.reservation,
          locationCode: loc?.code ?? null,
          zone: loc?.zone ?? null,
        };
      }

      // If task had a previous reservation record (expired/released/different bin), remove it cleanly before re-reserving.
      if (task.reservation) {
        await tx.locationReservation.delete({ where: { id: task.reservation.id } });
      }

      // Build ordered candidate locations
      let candidates: Array<{
        id: string;
        code: string;
        warehouseId: string;
        zone: string | null;
        status: string;
        locationTypeConfigId: string | null;
      }> = [];

      if (dto.locationId?.trim()) {
        const target = await tx.location.findFirst({
          where: {
            warehouseId: task.warehouseId,
            OR: [{ id: dto.locationId.trim() }, { code: dto.locationId.trim() }],
          },
          select: {
            id: true,
            code: true,
            warehouseId: true,
            zone: true,
            status: true,
            locationTypeConfigId: true,
          },
        });
        if (!target) throw new NotFoundException('指定预占库位不存在');
        if (target.status === 'DISABLED' || target.status === 'RESERVED') {
          throw new BadRequestException(`库位 ${target.code} 状态为 ${target.status}，不可预占`);
        }
        candidates = [target];
      } else {
        const [rules, allLocs] = await Promise.all([
          tx.putawayRule.findMany({
            where: {
              warehouseId: task.warehouseId,
              isActive: true,
              AND: [
                { OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: now } }] },
                { OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
              ],
            },
            orderBy: { priority: 'desc' },
          }),
          tx.location.findMany({
            where: {
              warehouseId: task.warehouseId,
              status: { in: ['EMPTY', 'OCCUPIED'] },
            },
            select: {
              id: true,
              code: true,
              warehouseId: true,
              zone: true,
              status: true,
              locationTypeConfigId: true,
            },
            orderBy: [{ status: 'asc' }, { zone: 'asc' }, { code: 'asc' }],
            take: 100,
          }),
        ]);

        const cat = task.product?.itemType ?? null;
        const preferredZones: string[] = [];
        for (const r of rules) {
          if (r.productCategory === cat || r.productCategory === '*' || r.productCategory === null) {
            if (!preferredZones.includes(r.zone)) preferredZones.push(r.zone);
          }
        }
        const preferred = allLocs.filter((l) => l.zone && preferredZones.includes(l.zone));
        const rest = allLocs.filter((l) => !l.zone || !preferredZones.includes(l.zone));
        candidates = [...preferred, ...rest];
      }

      const lastViolations: string[] = [];
      for (const cand of candidates) {
        // Row-level lock serializes concurrent capacity & exclusivity checks on the same bin
        if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === 'function') {
          await tx.$queryRaw`SELECT "id" FROM "Location" WHERE "id" = ${cand.id} FOR UPDATE`;
        }

        const fit = await this.validateBinFitInTx(tx, {
          location: cand,
          product: task.product,
          qty: Math.max(1, task.qty),
          excludePutawayTaskId: task.id,
        });
        if (!fit.ok) {
          lastViolations.push(...fit.violations);
          continue;
        }

        // Exclusive (non-mixed) bins set activeLocationLock = cand.id; mixed bins rely on Location FOR UPDATE + capacity check.
        const activeLocationLock = !fit.hasTypeConfig || !fit.allowMixedSku ? cand.id : null;
        const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);

        try {
          const created = await tx.locationReservation.create({
            data: {
              locationId: cand.id,
              putawayTaskId: task.id,
              activeLocationLock,
              reservedQty: Math.max(1, task.qty),
              reservedCbm: fit.taskCbm,
              reservedWeightKg: fit.taskWeightKg,
              expiresAt,
              status: 'ACTIVE',
            },
          });

          await this.opLog.log(
            {
              entityType: 'PUTAWAY_TASK',
              entityId: task.id,
              action: 'RESERVE_BIN',
              afterData: {
                reservationId: created.id,
                locationId: cand.id,
                locationCode: cand.code,
                reservedQty: created.reservedQty,
                reservedCbm: Number(created.reservedCbm),
                reservedWeightKg: Number(created.reservedWeightKg),
                expiresAt: created.expiresAt.toISOString(),
              },
              description: `上架任务 ${task.taskNo} 预占库位 ${cand.code}（${ttlMinutes} 分钟有效）`,
              operatorId: actor?.sub,
            },
            tx,
          );

          return {
            ...created,
            reservedCbm: Number(created.reservedCbm),
            reservedWeightKg: Number(created.reservedWeightKg),
            locationCode: cand.code,
            zone: cand.zone,
          };
        } catch (err) {
          if (isUniqueViolation(err)) {
            // Another worker grabbed this exclusive bin concurrently — continue to next candidate
            lastViolations.push(`库位 ${cand.code} 刚被其他上架任务预占`);
            continue;
          }
          throw err;
        }
      }

      throw new BadRequestException(
        lastViolations.length > 0
          ? `无可预占库位：${Array.from(new Set(lastViolations)).slice(0, 3).join('；')}`
          : '当前仓库暂无满足容积、承重与温层要求的可预占库位',
      );
    });
  }

  async releaseReservation(idOrNo: string, actor?: { sub?: string }) {
    const ref = idOrNo.trim();
    return this.prisma.$transaction(async (tx) => {
      const task =
        (await tx.putawayTask.findUnique({ where: { id: ref }, include: { reservation: true } })) ??
        (await tx.putawayTask.findFirst({ where: { taskNo: ref }, include: { reservation: true } }));
      if (!task) throw new NotFoundException('上架任务不存在');
      assertWarehouseAccess(task.warehouseId);
      if (!task.reservation || task.reservation.status !== 'ACTIVE') {
        return { released: false, taskId: task.id };
      }
      const updated = await tx.locationReservation.update({
        where: { id: task.reservation.id },
        data: { status: 'RELEASED', activeLocationLock: null },
      });
      await this.opLog.log(
        {
          entityType: 'PUTAWAY_TASK',
          entityId: task.id,
          action: 'RELEASE_BIN',
          afterData: { reservationId: updated.id, locationId: updated.locationId },
          description: `上架任务 ${task.taskNo} 手动释放库位预占`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return { released: true, reservation: updated };
    });
  }

  /**
   * Shelve a task: by default the quantity receiving counted becomes stock at one bin.
   * When `allowDiff: true` and `qty !== task.qty`, records the actual shelved quantity
   * (including 0 when all units are missing/damaged) and opens an ExceptionCase
   * (`PUTAWAY_TASK` / `QUANTITY_MISMATCH`) inside the same transaction for review.
   */
  async putaway(idOrNo: string, body: PutawayDto, actor: { sub?: string; email?: string }) {
    const ref = idOrNo.trim();
    return this.prisma.$transaction(async (tx) => {
      const taskInclude = {
        product: true,
        receivingOrder: { select: { receivingNo: true, storageType: true, status: true } },
        outboundOrder: { select: { orderNo: true } },
      };
      let task = await tx.putawayTask.findUnique({
        where: { id: ref },
        include: taskInclude,
      });
      if (!task && typeof tx.putawayTask.findFirst === 'function') {
        task = await tx.putawayTask.findFirst({
          where: { taskNo: ref },
          include: taskInclude,
        });
      }
      if (!task) throw new NotFoundException('上架任务不存在');
      const id = task.id;
      assertWarehouseAccess(task.warehouseId);
      assertTransition(task.status, 'COMPLETED', PUTAWAY_TASK_TRANSITIONS, '上架任务');

      // PutawayDto checks the request shape as well; the checks are repeated in
      // this method because scripts call it without the ValidationPipe. For the
      // bin it matters more than usual: Prisma drops `undefined` from a filter,
      // so a missing value would match whichever Location row comes first.
      if (typeof body.locationId !== 'string' || !body.locationId.trim()) {
        throw new BadRequestException('库位不能为空');
      }

      // Scope by task.warehouseId so identical bin codes across warehouses never collide.
      const location = await tx.location.findFirst({
        where: {
          warehouseId: task.warehouseId,
          OR: [{ id: body.locationId }, { code: body.locationId }],
        },
      });
      if (!location) {
        const otherWhLoc = await tx.location.findFirst({
          where: { OR: [{ id: body.locationId }, { code: body.locationId }] },
          select: { id: true, warehouseId: true },
        });
        if (otherWhLoc && otherWhLoc.warehouseId !== task.warehouseId) {
          throw new BadRequestException('库位与任务不属于同一仓库');
        }
        throw new NotFoundException('库位不存在');
      }
      if (location.status === 'DISABLED' || location.status === 'RESERVED') {
        throw new BadRequestException(`库位 ${location.code} 当前状态为 ${location.status}，不可上架`);
      }

      const allowDiff = body.allowDiff === true;
      const qty = Number(body.qty);
      if (!Number.isInteger(qty) || qty < 0 || (!allowDiff && qty < 1)) {
        throw new BadRequestException(allowDiff ? '差异上架数量必须为 ≥ 0 的整数' : '上架数量必须为正整数');
      }
      const isDiff = qty !== task.qty;
      if (isDiff && !allowDiff) {
        throw new BadRequestException(
          `上架数量必须等于任务数量 ${task.qty}（收到 ${qty}）。实物数量不符时，请开启差异上架并填写原因，或按任务数量上架后再做库存调整`,
        );
      }
      const diffReason = (body.diffReason ?? '').trim();
      if (isDiff && !diffReason) {
        throw new BadRequestException('差异上架必须填写差异原因（diffReason）');
      }

      // S3-T3: Acquire Location row lock and enforce bin capacity / mixed-SKU / temperature rules.
      // Strict block by default; SUPER_ADMIN / WAREHOUSE_ADMIN may pass forceOverride + overrideReason.
      if (qty > 0) {
        if (typeof (tx as { $queryRaw?: unknown }).$queryRaw === 'function') {
          await tx.$queryRaw`SELECT "id" FROM "Location" WHERE "id" = ${location.id} FOR UPDATE`;
        }
        const fit = await this.validateBinFitInTx(tx, {
          location,
          product: task.product,
          qty,
          excludePutawayTaskId: task.id,
        });
        if (!fit.ok) {
          if (body.forceOverride) {
            const role = (actor as { role?: string })?.role ?? currentActor()?.role ?? '';
            if (role !== 'SUPER_ADMIN' && role !== 'WAREHOUSE_ADMIN') {
              throw new ForbiddenException('仅仓库管理员或超级管理员可强制越权上架');
            }
            const overrideReason = (body.overrideReason ?? '').trim();
            if (!overrideReason) {
              throw new BadRequestException('管理员特批强制上架必须填写特批原因（overrideReason）');
            }
            await this.opLog.log(
              {
                entityType: 'PUTAWAY_TASK',
                entityId: task.id,
                action: 'PUTAWAY_CAPACITY_OVERRIDE',
                afterData: {
                  locationId: location.id,
                  locationCode: location.code,
                  violations: fit.violations,
                  overrideReason,
                },
                description: `管理员特批强制上架 ${task.taskNo} -> ${location.code}：${overrideReason}（越过规则：${fit.violations.join('；')}）`,
                operatorId: actor.sub,
              },
              tx,
            );
          } else {
            throw new BadRequestException(fit.violations.join('；'));
          }
        }
      }

      const now = new Date();
      // The status check above ran before any lock was held, so two submissions of
      // one task can both pass it. This conditional update is the real guard: the
      // second waits on the row lock, then matches nothing.
      const claimed = await tx.putawayTask.updateMany({
        where: { id, status: { in: ['PENDING', 'IN_PROGRESS'] } },
        data: { locationId: location.id, status: 'COMPLETED', completedAt: now },
      });
      if (claimed.count === 0) {
        const latest = await tx.putawayTask.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? task.status, 'COMPLETED', PUTAWAY_TASK_TRANSITIONS, '上架任务');
      }

      // S3-T3: Consume active LocationReservation and immediately release activeLocationLock.
      if (typeof (tx as { locationReservation?: { updateMany?: unknown } }).locationReservation?.updateMany === 'function') {
        await tx.locationReservation.updateMany({
          where: { putawayTaskId: task.id, status: 'ACTIVE' },
          data: { status: 'CONSUMED', activeLocationLock: null },
        });
      }

      if (qty > 0) {
        await tx.location.update({
          where: { id: location.id },
          data: { status: 'OCCUPIED' },
        });

        // Storage is billed by age and by service line, so stock only joins a row
        // that shares both: same line, shelved the same UTC day. Return-to-stock
        // tasks preserve original inboundDate & storageType so storage age never resets.
        const effectiveInboundDate = task.originInboundDate ?? now;
        const dayStart = new Date(
          Date.UTC(
            effectiveInboundDate.getUTCFullYear(),
            effectiveInboundDate.getUTCMonth(),
            effectiveInboundDate.getUTCDate(),
          ),
        );
        const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
        const storageType = task.receivingOrder?.storageType ?? task.storageType ?? 'DROPSHIP';
        const isOverReceiptQuarantine = task.sourceType === 'OVER_RECEIPT_QUARANTINE';
        const isExpiredQuarantine = task.sourceType === 'EXPIRED_QUARANTINE';
        const isDamagedQuarantine = task.sourceType === 'DAMAGED_QUARANTINE';
        const isQuarantinePutaway =
          isOverReceiptQuarantine || isExpiredQuarantine || isDamagedQuarantine;
        const targetInventoryStatus = isDamagedQuarantine
          ? 'DAMAGED'
          : isQuarantinePutaway
            ? 'PENDING_CHECK'
            : 'QUALIFIED';
        const targetBatchNo = task.originBatchNo?.trim() || null;
        const targetExpiryDate = (task as { expiryDate?: Date | null }).expiryDate ?? null;

        // S1-T2 / PRD-402: Never merge rows with different inventoryStatus, batchNo (including explicit NULL), or expiryDate.
        const existing = await tx.inventory.findFirst({
          where: {
            warehouseId: task.warehouseId,
            productId: task.productId,
            locationId: location.id,
            storageType,
            inventoryStatus: targetInventoryStatus,
            expiryDate: targetExpiryDate,
            batchNo: targetBatchNo,
            inboundDate: { gte: dayStart, lt: dayEnd },
          },
        });

        let stock;
        if (existing) {
          // Added in the database, not written as a total computed from the read
          // above: an allocation or adjustment that commits in between must survive.
          stock = await tx.inventory.update({
            where: { id: existing.id },
            data: isQuarantinePutaway
              ? {
                  frozenQty: { increment: qty },
                  totalQty: { increment: qty },
                }
              : {
                  availableQty: { increment: qty },
                  totalQty: { increment: qty },
                },
          });
        } else {
          const batchNo =
            targetBatchNo ||
            `BATCH-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${task.id.slice(-4)}`;
          stock = await tx.inventory.create({
            data: {
              warehouseId: task.warehouseId,
              customerId: task.product.customerId,
              productId: task.productId,
              locationId: location.id,
              batchNo,
              expiryDate: targetExpiryDate,
              availableQty: isQuarantinePutaway ? 0 : qty,
              ...(isQuarantinePutaway ? { frozenQty: qty, inventoryStatus: targetInventoryStatus } : {}),
              totalQty: qty,
              inboundDate: effectiveInboundDate,
              storageType,
            },
          });
        }

        const isReturnToStock = (task.sourceType ?? 'RECEIVING') === 'RETURN_TO_STOCK';
        const sourceLabel = isDamagedQuarantine
          ? `破损隔离上架 收货单 ${task.receivingOrder?.receivingNo ?? task.taskNo}`
          : isOverReceiptQuarantine
            ? `超收暂存上架 收货单 ${task.receivingOrder?.receivingNo ?? task.taskNo}`
            : isExpiredQuarantine
              ? `临期/过期隔离上架 收货单 ${task.receivingOrder?.receivingNo ?? task.taskNo}`
              : isReturnToStock
                ? `回库上架 出库单 ${task.outboundOrder?.orderNo ?? task.taskNo}`
                : `上架入库 收货单 ${task.receivingOrder?.receivingNo ?? task.taskNo}`;

        // qtyBefore/qtyAfter track availableQty (or frozenQty for quarantine putaway).
        const trackedAfter = isQuarantinePutaway ? stock.frozenQty : stock.availableQty;
        await this.invTx.record(
          {
            warehouseId: stock.warehouseId,
            customerId: stock.customerId,
            inventoryId: stock.id,
            productId: stock.productId,
            locationId: stock.locationId,
            batchNo: stock.batchNo ?? undefined,
            type: 'PUTAWAY',
            qtyBefore: trackedAfter - qty,
            qtyChange: qty,
            qtyAfter: trackedAfter,
            refType: 'PUTAWAY_TASK',
            refId: task.id,
            refNo: task.taskNo,
            sourceKey: `PUTAWAY:${task.id}`,
            reason: isDiff
              ? `差异${sourceLabel}（计划 ${task.qty}，实收 ${qty}：${diffReason}）`
              : sourceLabel,
            operatorId: actor.sub,
          },
          tx,
        );
      }

      const diffQty = qty - task.qty;
      let exceptionCase: { id: string; caseNo: string; status: ExceptionStatus } | null = null;
      if (isDiff) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('exception_case_no'))`;
        const prefix = dailyPrefix('EXC', now);
        const latest = await tx.exceptionCase.findFirst({
          where: { caseNo: { startsWith: prefix } },
          orderBy: { caseNo: 'desc' },
          select: { caseNo: true },
        });
        const caseNo = nextDocNo(prefix, latest?.caseNo ?? null);
        const signedDiff = diffQty > 0 ? `+${diffQty}` : String(diffQty);
        const severity = qty === 0 || Math.abs(diffQty) >= task.qty ? 'HIGH' : 'MEDIUM';

        const createdExc = await tx.exceptionCase.create({
          data: {
            caseNo,
            entityType: 'PUTAWAY_TASK',
            entityId: task.id,
            entityNo: task.taskNo,
            type: 'QUANTITY_MISMATCH',
            severity,
            title: `上架差异 ${task.taskNo}（${task.product.sku} ${signedDiff}）`,
            description: `${task.receivingOrder ? `收货单 ${task.receivingOrder.receivingNo}` : `回库单 ${task.outboundOrder?.orderNo ?? task.taskNo}`}，应上架 ${task.qty}，实上架 ${qty}，差异 ${signedDiff}。原因：${diffReason}`,
            status: ExceptionStatus.OPEN,
            warehouseId: task.warehouseId,
            customerId: task.product.customerId,
            productId: task.productId,
            locationId: location.id,
            createdBy: actor.email ?? actor.sub ?? null,
          },
        });
        exceptionCase = { id: createdExc.id, caseNo: createdExc.caseNo, status: createdExc.status };

        await this.opLog.log(
          {
            entityType: 'EXCEPTION_CASE',
            entityId: createdExc.id,
            action: 'CREATE',
            afterData: {
              caseNo: createdExc.caseNo,
              entityType: 'PUTAWAY_TASK',
              entityId: task.id,
              expectedQty: task.qty,
              actualQty: qty,
              diffQty,
              diffReason,
            },
            description: `上架差异自动生成异常工单 ${createdExc.caseNo}（${task.taskNo} 差异 ${signedDiff}）`,
            operatorId: actor.sub,
          },
          tx,
        );
      }

      await this.opLog.log(
        {
          entityType: 'PUTAWAY_TASK',
          entityId: task.id,
          action: isDiff ? 'PUTAWAY_DIFF' : 'PUTAWAY',
          beforeData: { status: task.status, locationId: task.locationId, expectedQty: task.qty },
          afterData: {
            status: 'COMPLETED',
            locationId: location.id,
            locationCode: location.code,
            qty,
            ...(isDiff ? { expectedQty: task.qty, diffQty, diffReason, exceptionCaseNo: exceptionCase?.caseNo } : {}),
          },
          description: isDiff
            ? `差异上架任务 ${task.taskNo}：${task.product.sku} 计划 ${task.qty} / 实收 ${qty} → ${location.code}（${diffReason}）`
            : `上架任务 ${task.taskNo}：${task.product.sku} × ${qty} → ${location.code}`,
          operatorId: actor.sub,
        },
        tx,
      );

      // Advance the parent receipt from PUTAWAY_PENDING -> PUTAWAY_PARTIAL -> PUTAWAY_COMPLETED
      // so the dashboard open-receipt count drains as putaway finishes.
      // Return-to-stock tasks have no receivingOrderId and skip receipt advancement.
      if (task.receivingOrderId && task.receivingOrder) {
        const remainingTasks = await tx.putawayTask.count({
          where: { receivingOrderId: task.receivingOrderId, status: { not: 'COMPLETED' } },
        });
        const nextReceiptStatus = remainingTasks === 0 ? 'PUTAWAY_COMPLETED' : 'PUTAWAY_PARTIAL';
        if (
          (task.receivingOrder.status === 'PUTAWAY_PENDING' || task.receivingOrder.status === 'PUTAWAY_PARTIAL') &&
          task.receivingOrder.status !== nextReceiptStatus
        ) {
          assertTransition(task.receivingOrder.status, nextReceiptStatus, RECEIVING_TRANSITIONS, '收货单');
          await tx.receivingOrder.update({
            where: { id: task.receivingOrderId },
            data: {
              status: nextReceiptStatus,
              ...(nextReceiptStatus === 'PUTAWAY_COMPLETED' ? { putawayCompletedAt: now } : {}),
            },
          });
          await this.opLog.log(
            {
              entityType: 'RECEIVING_ORDER',
              entityId: task.receivingOrderId,
              action: 'PUTAWAY_PROGRESS',
              beforeData: { status: task.receivingOrder.status },
              afterData: { status: nextReceiptStatus },
              description: `收货单 ${task.receivingOrder.receivingNo} 上架进度：${nextReceiptStatus === 'PUTAWAY_COMPLETED' ? '上架完成' : '部分上架'}`,
              operatorId: actor.sub,
            },
            tx,
          );
        }
      }

      const updated = await tx.putawayTask.findUniqueOrThrow({ where: { id } });
      return { ...updated, actualQty: qty, diffQty, exceptionCase };
    });
  }

  /**
   * List differential putaway review tickets (backed by ExceptionCase rows of
   * entityType=PUTAWAY_TASK & type=QUANTITY_MISMATCH, with actual shelved qty
   * derived from the immutable InventoryTransaction ledger).
   */
  async listDiffs(query: ListPutawayDiffsQuery) {
    const page = Math.max(1, Number(query.page ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize ?? 20) || 20));
    const wh = scopedWarehouseId();

    const where: any = {
      entityType: 'PUTAWAY_TASK',
      type: 'QUANTITY_MISMATCH',
    };
    if (wh) where.warehouseId = wh;

    const statusParam = (query.status ?? '').trim().toUpperCase();
    if (statusParam === 'PENDING') {
      where.status = { in: [ExceptionStatus.OPEN, ExceptionStatus.IN_PROGRESS] };
    } else if (statusParam === 'RESOLVED') {
      where.status = { in: [ExceptionStatus.RESOLVED, ExceptionStatus.CLOSED] };
    } else if (
      statusParam === 'OPEN' ||
      statusParam === 'IN_PROGRESS' ||
      statusParam === 'CLOSED' ||
      statusParam === 'CANCELLED'
    ) {
      where.status = statusParam;
    }

    const kw = (query.keyword ?? '').trim();
    if (kw) {
      where.OR = [
        { caseNo: { contains: kw, mode: 'insensitive' } },
        { entityNo: { contains: kw, mode: 'insensitive' } },
        { title: { contains: kw, mode: 'insensitive' } },
        { description: { contains: kw, mode: 'insensitive' } },
      ];
    }

    const [cases, total] = await Promise.all([
      this.prisma.exceptionCase.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.exceptionCase.count({ where }),
    ]);

    if (cases.length === 0) {
      return { data: [], pagination: { page, pageSize, total } };
    }

    const taskIds = [...new Set(cases.map((c) => c.entityId))];
    const [tasks, txRows] = await Promise.all([
      this.prisma.putawayTask.findMany({
        where: { id: { in: taskIds } },
        include: {
          product: { select: { sku: true, name: true } },
          location: { select: { code: true } },
          warehouse: { select: { name: true } },
          receivingOrder: { select: { receivingNo: true } },
        },
      }),
      this.prisma.inventoryTransaction.findMany({
        where: {
          refType: 'PUTAWAY_TASK',
          type: 'PUTAWAY',
          refId: { in: taskIds },
        },
        select: { refId: true, qtyChange: true },
      }),
    ]);

    const taskById = new Map(tasks.map((t) => [t.id, t]));
    const actualByTaskId = new Map<string, number>();
    for (const row of txRows) {
      if (!row.refId) continue;
      actualByTaskId.set(row.refId, (actualByTaskId.get(row.refId) ?? 0) + row.qtyChange);
    }

    const data = cases.map((exc) => {
      const task = taskById.get(exc.entityId);
      const expectedQty = task?.qty ?? 0;
      const actualPutawayQty = actualByTaskId.get(exc.entityId) ?? 0;
      const diffQty = actualPutawayQty - expectedQty;
      const isPending = exc.status === ExceptionStatus.OPEN || exc.status === ExceptionStatus.IN_PROGRESS;
      return {
        id: exc.id,
        caseNo: exc.caseNo,
        taskId: exc.entityId,
        taskNo: task?.taskNo ?? exc.entityNo ?? null,
        receiptNo: task?.receivingOrder?.receivingNo ?? null,
        warehouseId: exc.warehouseId,
        warehouseName: task?.warehouse?.name ?? null,
        sku: task?.product?.sku ?? null,
        productName: task?.product?.name ?? null,
        locationCode: task?.location?.code ?? null,
        expectedQty,
        actualPutawayQty,
        diffQty,
        reason: exc.description ?? exc.title,
        status: isPending ? 'PENDING' : 'RESOLVED',
        exceptionStatus: exc.status,
        resolution: exc.resolution,
        resolvedBy: exc.resolvedBy,
        resolvedAt: exc.resolvedAt,
        createdBy: exc.createdBy,
        createdAt: exc.createdAt,
      };
    });

    return { data, pagination: { page, pageSize, total } };
  }

  /**
   * Reconcile / approve a putaway quantity difference ticket.
   */
  async resolveDiff(caseId: string, body: ResolvePutawayDiffDto, actor: { sub?: string; email?: string }) {
    const resolution = (body.resolution ?? '').trim();
    if (!resolution) {
      throw new BadRequestException('平账备注不能为空（resolution）');
    }

    return this.prisma.$transaction(async (tx) => {
      const record = await tx.exceptionCase.findUnique({ where: { id: caseId } });
      if (!record || record.entityType !== 'PUTAWAY_TASK' || record.type !== 'QUANTITY_MISMATCH') {
        throw new NotFoundException('上架差异记录不存在');
      }
      assertWarehouseAccess(record.warehouseId);
      assertTransition(record.status, ExceptionStatus.RESOLVED, EXCEPTION_CASE_TRANSITIONS, '异常工单');

      const now = new Date();
      const claimed = await tx.exceptionCase.updateMany({
        where: {
          id: caseId,
          status: { in: [ExceptionStatus.OPEN, ExceptionStatus.IN_PROGRESS] },
        },
        data: {
          status: ExceptionStatus.RESOLVED,
          resolution,
          resolvedBy: actor.email ?? actor.sub ?? null,
          resolvedAt: now,
        },
      });
      if (claimed.count === 0) {
        const latest = await tx.exceptionCase.findUnique({ where: { id: caseId }, select: { status: true } });
        assertTransition(latest?.status ?? record.status, ExceptionStatus.RESOLVED, EXCEPTION_CASE_TRANSITIONS, '异常工单');
      }

      const updated = await tx.exceptionCase.findUniqueOrThrow({ where: { id: caseId } });
      await this.opLog.log(
        {
          entityType: 'EXCEPTION_CASE',
          entityId: caseId,
          action: 'PUTAWAY_DIFF_RESOLVE',
          beforeData: { status: record.status },
          afterData: { status: updated.status, resolution, resolvedBy: updated.resolvedBy },
          description: `核销上架差异 ${record.caseNo}（任务 ${record.entityNo ?? record.entityId}）：${resolution}`,
          operatorId: actor.sub,
        },
        tx,
      );

      return updated;
    });
  }
}
