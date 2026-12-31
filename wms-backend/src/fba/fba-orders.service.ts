import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { assertTransition, FBA_ORDER_TRANSITIONS } from '../common/state-machine';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import { releaseLocationIfEmpty } from '../common/location-status.util';
import { StaleStateException } from '../common/stale-state.exception';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  CreateFbaCartonDto,
  CreateFbaOrderDto,
  DispatchFbaOrderDto,
  PickFbaOrderDto,
  RemeasureFbaCartonDto,
  VerifyFbaLabelsDto,
} from './dto/fba.dto';
import type { Actor } from '../users/users.service';

export const AMAZON_MAX_BOX_WEIGHT_KG = 22.7; // 50 lbs (Team Lift required above this)
export const AMAZON_MAX_SIDE_CM = 63.5; // 25 inches (Oversize above this)
const VOL_DIVISOR = 5000;
const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

export function evaluateAmazonCartonCompliance(dims: {
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  actualWeightKg: number;
}) {
  const volWeightKg = round3((dims.lengthCm * dims.widthCm * dims.heightCm) / VOL_DIVISOR);
  const chargeWeightKg = round3(Math.max(volWeightKg, dims.actualWeightKg));
  const isOverweight = dims.actualWeightKg > AMAZON_MAX_BOX_WEIGHT_KG;
  const isOversize = Math.max(dims.lengthCm, dims.widthCm, dims.heightCm) > AMAZON_MAX_SIDE_CM;
  const alerts: string[] = [];
  if (isOverweight) alerts.push(`超重 (${dims.actualWeightKg}kg > ${AMAZON_MAX_BOX_WEIGHT_KG}kg，请贴 TEAM LIFT 重货标)`);
  if (isOversize) alerts.push(`单边超长 (> ${AMAZON_MAX_SIDE_CM}cm，请按 Amazon 超大件贴标)`);
  return { volWeightKg, chargeWeightKg, isOverweight, isOversize, alerts };
}

@Injectable()
export class FbaOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly invTx: InventoryTransactionService,
  ) {}

  async list(query: { status?: string; pickingOnly?: boolean; q?: string }) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const where: Record<string, unknown> = {};
    if (scope) where.warehouseId = scope;
    if (query.pickingOnly) {
      where.status = { in: ['ALLOCATED', 'PICKING'] };
    } else if (query.status) {
      where.status = query.status;
    }
    const q = query.q?.trim();
    if (q) {
      where.OR = [
        { orderNo: { contains: q, mode: 'insensitive' } },
        { fcCode: { contains: q, mode: 'insensitive' } },
        { amazonShipmentId: { contains: q, mode: 'insensitive' } },
        { trackingNo: { contains: q, mode: 'insensitive' } },
      ];
    }
    return this.prisma.fbaOrder.findMany({
      where,
      include: {
        customer: { select: { code: true, name: true } },
        warehouse: { select: { code: true, name: true } },
        items: { include: { product: { select: { sku: true, name: true } } } },
        cartons: { orderBy: { createdAt: 'asc' } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async detail(id: string) {
    const order = await this.prisma.fbaOrder.findUnique({
      where: { id },
      include: {
        customer: { select: { code: true, name: true } },
        warehouse: { select: { code: true, name: true } },
        items: {
          include: {
            product: { select: { sku: true, externalSkuId: true, name: true, barcode: true } },
            allocations: { include: { inventory: { include: { location: true } } } },
          },
        },
        cartons: { orderBy: { createdAt: 'asc' } },
        charges: { orderBy: { chargedAt: 'desc' } },
      },
    });
    if (!order) throw new NotFoundException('FBA 订单不存在');
    assertWarehouseAccess(order.warehouseId);

    const logs = await this.prisma.operationLog.findMany({
      where: { entityType: 'FBA_ORDER', entityId: id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return { ...order, logs };
  }

  async create(dto: CreateFbaOrderDto, actor?: Actor) {
    let warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId);
    if (!warehouseId) {
      const first = await this.prisma.warehouse.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (!first) throw new BadRequestException('请指定所属仓库');
      warehouseId = first.id;
    }

    const cust = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!cust) throw new NotFoundException('客户不存在');

    const productIds = [...new Set(dto.items.map((i) => i.productId))];
    if (productIds.length !== dto.items.length) {
      throw new BadRequestException('FBA 订单明细包含重复商品');
    }
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds }, customerId: dto.customerId },
      select: { id: true },
    });
    if (products.length !== productIds.length) {
      throw new BadRequestException('部分商品不存在或不属于该客户');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('fba_order_no'))`;
      const prefix = dailyPrefix('FBAO');
      const last = await tx.fbaOrder.findFirst({
        where: { orderNo: { startsWith: prefix } },
        orderBy: { orderNo: 'desc' },
        select: { orderNo: true },
      });
      const orderNo = nextDocNo(prefix, last?.orderNo ?? null);
      const totalQty = dto.items.reduce((s, i) => s + i.requiredQty, 0);

      const created = await tx.fbaOrder.create({
        data: {
          orderNo,
          warehouseId,
          customerId: dto.customerId,
          fcCode: dto.fcCode.trim().toUpperCase(),
          amazonShipmentId: dto.amazonShipmentId?.trim() || null,
          referenceId: dto.referenceId?.trim() || null,
          logisticsProductCode: dto.logisticsProductCode?.trim().toUpperCase() || null,
          status: 'PENDING',
          totalQty,
          remark: dto.remark?.trim() || null,
          createdBy: actor?.sub ?? null,
          items: {
            create: dto.items.map((i) => ({
              productId: i.productId,
              fnsku: i.fnsku?.trim() || null,
              requiredQty: i.requiredQty,
            })),
          },
        },
        include: { items: { include: { product: { select: { sku: true, name: true } } } } },
      });

      await this.opLog.log(
        {
          entityType: 'FBA_ORDER',
          entityId: created.id,
          action: 'CREATE',
          afterData: { orderNo, fcCode: created.fcCode, totalQty },
          description: `新建 FBA 订单 ${orderNo}（目标 FC: ${created.fcCode}，${totalQty} 件）`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return created;
    });
  }

  // ─── Allocate unified Inventory (FEFO/FIFO atomic reserve) ──────────

  async allocate(id: string, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.fbaOrder.findUnique({
        where: { id },
        include: { items: { include: { product: true } } },
      });
      if (!order) throw new NotFoundException('FBA 订单不存在');
      assertWarehouseAccess(order.warehouseId);
      assertTransition(order.status, 'ALLOCATED', FBA_ORDER_TRANSITIONS, 'FBA 订单');

      // PRD-402: Atomically claim PENDING -> ALLOCATED before mutating Inventory so
      // concurrent allocate() calls can never double-freeze stock or duplicate allocations.
      if (typeof tx.fbaOrder.updateMany === 'function') {
        const claimed = await tx.fbaOrder.updateMany({
          where: { id, status: order.status },
          data: { status: 'ALLOCATED' },
        });
        if (claimed.count === 0) {
          throw new StaleStateException('FBA 订单状态已并发变更，请刷新后重试。');
        }
      }

      const now = new Date();
      const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

      for (const item of order.items) {
        let remaining = item.requiredQty;
        const minShelfLifeDays = Math.max(
          0,
          Number((item.product as { minShelfLifeDays?: number | null })?.minShelfLifeDays ?? 0),
        );
        const minExpiryUtc = new Date(todayUtc.getTime() + minShelfLifeDays * 86_400_000);
        const candidates = await tx.inventory.findMany({
          where: {
            warehouseId: order.warehouseId,
            customerId: order.customerId,
            productId: item.productId,
            inventoryStatus: 'QUALIFIED',
            availableQty: { gt: 0 },
            OR: [{ expiryDate: null }, { expiryDate: { gte: minExpiryUtc } }],
          },
          orderBy: [
            { expiryDate: { sort: 'asc', nulls: 'last' } },
            { inboundDate: 'asc' },
            { createdAt: 'asc' },
          ],
        });

        const MAX_LOT_RETRIES = 3;
        for (const inv of candidates) {
          if (remaining <= 0) break;

          // Z3 I4c: Retry partial-take on the same lot if a concurrent allocation shrunk
          // availableQty between read and CAS (prevents spurious out-of-stock errors
          // when remaining lot stock + later lots still satisfy requiredQty).
          let attemptAvailable = inv.availableQty;
          for (
            let attempt = 0;
            attempt < MAX_LOT_RETRIES && remaining > 0 && attemptAvailable > 0;
            attempt++
          ) {
            const take = Math.min(remaining, attemptAvailable);
            const reserved = await tx.inventory.updateMany({
              where: { id: inv.id, availableQty: { gte: take } },
              data: { availableQty: { decrement: take }, frozenQty: { increment: take } },
            });
            if (reserved.count === 0) {
              const fresh = await tx.inventory.findUnique({
                where: { id: inv.id },
                select: { availableQty: true },
              });
              attemptAvailable = fresh?.availableQty ?? 0;
              continue;
            }

            const postInv =
              typeof tx.inventory.findUniqueOrThrow === 'function'
                ? await tx.inventory.findUniqueOrThrow({ where: { id: inv.id } })
                : await tx.inventory.findUnique({ where: { id: inv.id } });
            const postAvailable = postInv?.availableQty ?? attemptAvailable - take;

            const createdAlloc = await tx.fbaOrderAllocation.create({
              data: { fbaOrderItemId: item.id, inventoryId: inv.id, qty: take },
            });
            await this.invTx.record(
              {
                warehouseId: inv.warehouseId,
                customerId: inv.customerId,
                inventoryId: inv.id,
                productId: inv.productId,
                locationId: inv.locationId,
                batchNo: inv.batchNo ?? undefined,
                type: 'FREEZE',
                qtyBefore: postAvailable + take,
                qtyChange: -take,
                qtyAfter: postAvailable,
                refType: 'FBA_ORDER',
                refId: order.id,
                refNo: order.orderNo,
                sourceKey: createdAlloc?.id ? `FBA_ALLOC:${createdAlloc.id}` : undefined,
                reason: `FBA 订单预占库存 ${order.orderNo}`,
              },
              tx,
            );
            remaining -= take;
            break;
          }
        }

        if (remaining > 0) {
          throw new BadRequestException(
            `SKU ${item.product.sku} 可用库存不足，尚缺 ${remaining} 件`,
          );
        }
      }

      const updated =
        typeof tx.fbaOrder.updateMany === 'function'
          ? await tx.fbaOrder.findUniqueOrThrow({ where: { id } })
          : await tx.fbaOrder.update({
              where: { id },
              data: { status: 'ALLOCATED' },
            });
      await this.opLog.log(
        {
          entityType: 'FBA_ORDER',
          entityId: id,
          action: 'ALLOCATE',
          beforeData: { status: order.status },
          afterData: { status: 'ALLOCATED' },
          description: `FBA 订单 ${order.orderNo} 库存分配成功`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }

  // ─── Pick ───────────────────────────────────────────────────────────

  async pick(id: string, dto: PickFbaOrderDto, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.fbaOrder.findUnique({
        where: { id },
        include: { items: { include: { product: true } } },
      });
      if (!order) throw new NotFoundException('FBA 订单不存在');
      assertWarehouseAccess(order.warehouseId);

      const targetStatus = dto.completeAll ? 'PICKED' : 'PICKING';
      if (order.status !== 'PICKING' || targetStatus === 'PICKED') {
        assertTransition(order.status, targetStatus, FBA_ORDER_TRANSITIONS, 'FBA 订单');
      }

      if (dto.completeAll) {
        for (const it of order.items) {
          await tx.fbaOrderItem.update({
            where: { id: it.id },
            data: { pickedQty: it.requiredQty },
          });
        }
      } else if (dto.sku) {
        const hit = order.items.find((i) => i.product.sku === dto.sku!.trim());
        if (!hit) throw new NotFoundException(`订单中不存在 SKU ${dto.sku}`);
        const addQty = dto.qty ?? 1;
        if (hit.pickedQty + addQty > hit.requiredQty) {
          throw new BadRequestException('拣货数量超出需求数量');
        }
        await tx.fbaOrderItem.update({
          where: { id: hit.id },
          data: { pickedQty: hit.pickedQty + addQty },
        });
      }

      const refreshed = await tx.fbaOrderItem.findMany({ where: { fbaOrderId: id } });
      const allPicked = refreshed.every((i) => i.pickedQty >= i.requiredQty);
      const nextStatus = allPicked ? 'PICKED' : 'PICKING';
      const updated = await tx.fbaOrder.update({
        where: { id },
        data: { status: nextStatus },
      });

      await this.opLog.log(
        {
          entityType: 'FBA_ORDER',
          entityId: id,
          action: 'PICK',
          beforeData: { status: order.status },
          afterData: { status: nextStatus, completeAll: Boolean(dto.completeAll) },
          description: `FBA 订单 ${order.orderNo} 拣货更新 → ${nextStatus}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }

  // ─── S12: Pack Carton + Amazon 22.7kg / 63.5cm Compliance Alert ────

  async addCarton(id: string, dto: CreateFbaCartonDto, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.fbaOrder.findUnique({
        where: { id },
        include: { cartons: true, items: true },
      });
      if (!order) throw new NotFoundException('FBA 订单不存在');
      assertWarehouseAccess(order.warehouseId);
      if (!['PICKED', 'PACKED'].includes(order.status)) {
        assertTransition(order.status, 'PACKED', FBA_ORDER_TRANSITIONS, 'FBA 订单');
      }

      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('fba_carton_no'))`;
      const prefix = dailyPrefix('FBAC');
      const last = await tx.fbaOrderCarton.findFirst({
        where: { cartonNo: { startsWith: prefix } },
        orderBy: { cartonNo: 'desc' },
        select: { cartonNo: true },
      });
      const cartonNo = nextDocNo(prefix, last?.cartonNo ?? null);

      const calc = evaluateAmazonCartonCompliance({
        lengthCm: dto.lengthCm,
        widthCm: dto.widthCm,
        heightCm: dto.heightCm,
        actualWeightKg: dto.actualWeightKg,
      });

      const carton = await tx.fbaOrderCarton.create({
        data: {
          cartonNo,
          fbaOrderId: id,
          boxLabelCode: dto.boxLabelCode?.trim() || `${order.orderNo}-B${order.cartons.length + 1}`,
          pieces: dto.pieces,
          lengthCm: dto.lengthCm,
          widthCm: dto.widthCm,
          heightCm: dto.heightCm,
          actualWeightKg: dto.actualWeightKg,
          volWeightKg: calc.volWeightKg,
          chargeWeightKg: calc.chargeWeightKg,
          isOverweight: calc.isOverweight,
          isOversize: calc.isOversize,
        },
      });

      const allCartons = [...order.cartons, carton];
      const totalActualWeightKg = round3(
        allCartons.reduce((s, c) => s + Number(c.remeasuredWeightKg ?? c.actualWeightKg), 0),
      );
      const totalChargeWeightKg = round3(
        allCartons.reduce((s, c) => s + Number(c.chargeWeightKg), 0),
      );

      if (dto.markOrderPacked && order.status === 'PICKED') {
        assertTransition(order.status, 'PACKED', FBA_ORDER_TRANSITIONS, 'FBA 订单');
        for (const it of order.items) {
          await tx.fbaOrderItem.update({ where: { id: it.id }, data: { packedQty: it.requiredQty } });
        }
      }

      const updatedOrder = await tx.fbaOrder.update({
        where: { id },
        data: {
          totalCartons: allCartons.length,
          totalActualWeightKg,
          totalChargeWeightKg,
          ...(dto.markOrderPacked && order.status === 'PICKED' ? { status: 'PACKED' } : {}),
        },
      });

      await this.opLog.log(
        {
          entityType: 'FBA_ORDER',
          entityId: id,
          action: 'PACK_CARTON',
          afterData: {
            cartonNo,
            actualWeightKg: dto.actualWeightKg,
            chargeWeightKg: calc.chargeWeightKg,
            isOverweight: calc.isOverweight,
            isOversize: calc.isOversize,
          },
          description: `FBA 订单 ${order.orderNo} 装箱 ${cartonNo}（${dto.actualWeightKg}kg${calc.isOverweight ? ' · 超重预警' : ''}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return { carton, order: updatedOrder, complianceAlerts: calc.alerts };
    });
  }

  // ─── S12: Remeasure Carton ──────────────────────────────────────────

  async remeasureCarton(cartonNo: string, dto: RemeasureFbaCartonDto, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const carton = await tx.fbaOrderCarton.findUnique({
        where: { cartonNo: cartonNo.trim() },
        include: { fbaOrder: true },
      });
      if (!carton) throw new NotFoundException(`FBA 箱号「${cartonNo}」不存在`);
      assertWarehouseAccess(carton.fbaOrder.warehouseId);

      const calc = evaluateAmazonCartonCompliance({
        lengthCm: dto.lengthCm,
        widthCm: dto.widthCm,
        heightCm: dto.heightCm,
        actualWeightKg: dto.actualWeightKg,
      });
      const deltaKg = round3(dto.actualWeightKg - Number(carton.actualWeightKg));

      const updated = await tx.fbaOrderCarton.update({
        where: { id: carton.id },
        data: {
          lengthCm: dto.lengthCm,
          widthCm: dto.widthCm,
          heightCm: dto.heightCm,
          volWeightKg: calc.volWeightKg,
          chargeWeightKg: calc.chargeWeightKg,
          remeasuredWeightKg: dto.actualWeightKg,
          remeasureDeltaKg: deltaKg,
          remeasuredAt: new Date(),
          isOverweight: calc.isOverweight,
          isOversize: calc.isOversize,
        },
      });

      const allCartons = await tx.fbaOrderCarton.findMany({ where: { fbaOrderId: carton.fbaOrderId } });
      await tx.fbaOrder.update({
        where: { id: carton.fbaOrderId },
        data: {
          totalActualWeightKg: round3(
            allCartons.reduce((s, c) => s + Number(c.remeasuredWeightKg ?? c.actualWeightKg), 0),
          ),
          totalChargeWeightKg: round3(
            allCartons.reduce((s, c) => s + Number(c.chargeWeightKg), 0),
          ),
        },
      });

      await this.opLog.log(
        {
          entityType: 'FBA_ORDER',
          entityId: carton.fbaOrderId,
          action: 'REMEASURE_CARTON',
          beforeData: { actualWeightKg: Number(carton.actualWeightKg) },
          afterData: { cartonNo: carton.cartonNo, remeasuredWeightKg: dto.actualWeightKg, remeasureDeltaKg: deltaKg },
          description: `FBA 箱 ${carton.cartonNo} 重测复核：${dto.actualWeightKg}kg (差值 ${deltaKg >= 0 ? '+' : ''}${deltaKg}kg)`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return { carton: updated, complianceAlerts: calc.alerts };
    });
  }

  // ─── S13: Verify FNSKU & Carton Labels ──────────────────────────────

  async verifyLabels(id: string, dto: VerifyFbaLabelsDto, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.fbaOrder.findUnique({
        where: { id },
        include: { cartons: true, items: true },
      });
      if (!order) throw new NotFoundException('FBA 订单不存在');
      assertWarehouseAccess(order.warehouseId);
      assertTransition(order.status, 'LABELED', FBA_ORDER_TRANSITIONS, 'FBA 订单');

      const now = new Date();
      if (dto.cartonNos?.length) {
        await tx.fbaOrderCarton.updateMany({
          where: { fbaOrderId: id, cartonNo: { in: dto.cartonNos } },
          data: { labelVerified: true, labeledAt: now },
        });
      } else {
        await tx.fbaOrderCarton.updateMany({
          where: { fbaOrderId: id },
          data: { labelVerified: true, labeledAt: now },
        });
      }
      for (const it of order.items) {
        await tx.fbaOrderItem.update({ where: { id: it.id }, data: { labeledQty: it.requiredQty } });
      }

      const updated = await tx.fbaOrder.update({
        where: { id },
        data: { status: 'LABELED' },
      });

      await this.opLog.log(
        {
          entityType: 'FBA_ORDER',
          entityId: id,
          action: 'VERIFY_LABELS',
          beforeData: { status: order.status },
          afterData: { status: 'LABELED', cartonsVerified: order.cartons.length },
          description: `FBA 订单 ${order.orderNo} FNSKU 与箱唛贴标核验完成`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }

  // ─── S15: Dispatch (deducts unified Inventory & records FBA_OUTBOUND) ─

  async dispatch(id: string, dto: DispatchFbaOrderDto, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.fbaOrder.findUnique({
        where: { id },
        include: { items: { include: { allocations: true } } },
      });
      if (!order) throw new NotFoundException('FBA 订单不存在');
      assertWarehouseAccess(order.warehouseId);
      assertTransition(order.status, 'DISPATCHED', FBA_ORDER_TRANSITIONS, 'FBA 订单');

      const dispatchData = {
        status: 'DISPATCHED',
        carrier: dto.carrier.trim(),
        trackingNo: dto.trackingNo.trim(),
        dispatchedAt: new Date(),
      };
      // PRD-402: Atomically claim status -> DISPATCHED before deducting frozen Inventory
      // so concurrent dispatch() calls can never double-deduct or steal sibling frozen stock.
      if (typeof tx.fbaOrder.updateMany === 'function') {
        const claimed = await tx.fbaOrder.updateMany({
          where: { id, status: order.status },
          data: dispatchData,
        });
        if (claimed.count === 0) {
          throw new StaleStateException('FBA 订单已并发签出或状态变更，请刷新后重试。');
        }
      }

      for (const item of order.items) {
        for (const alloc of item.allocations) {
          const deducted = await tx.inventory.updateMany({
            where: { id: alloc.inventoryId, frozenQty: { gte: alloc.qty }, totalQty: { gte: alloc.qty } },
            data: { frozenQty: { decrement: alloc.qty }, totalQty: { decrement: alloc.qty } },
          });
          if (deducted.count === 0) {
            throw new BadRequestException(`FBA 签出扣减库存失败（冻结量不足）`);
          }
          const postInv = await tx.inventory.findUniqueOrThrow({ where: { id: alloc.inventoryId } });
          await this.invTx.record(
            {
              warehouseId: postInv.warehouseId,
              customerId: postInv.customerId,
              inventoryId: postInv.id,
              productId: postInv.productId,
              locationId: postInv.locationId,
              batchNo: postInv.batchNo ?? undefined,
              type: 'OUTBOUND',
              qtyBefore: postInv.totalQty + alloc.qty,
              qtyChange: -alloc.qty,
              qtyAfter: postInv.totalQty,
              refType: 'FBA_ORDER',
              refId: order.id,
              refNo: order.orderNo,
              sourceKey: `FBA_DISPATCH:${alloc.id}`,
              reason: `FBA 订单签出扣减 ${order.orderNo}`,
            },
            tx,
          );
          await releaseLocationIfEmpty(tx, postInv.locationId);
        }
      }

      const updated =
        typeof tx.fbaOrder.updateMany === 'function'
          ? await tx.fbaOrder.findUniqueOrThrow({ where: { id } })
          : await tx.fbaOrder.update({
              where: { id },
              data: dispatchData,
            });

      await this.opLog.log(
        {
          entityType: 'FBA_ORDER',
          entityId: id,
          action: 'DISPATCH',
          beforeData: { status: order.status },
          afterData: { status: 'DISPATCHED', carrier: updated.carrier, trackingNo: updated.trackingNo },
          description: `FBA 订单 ${order.orderNo} 签出派送至 ${order.fcCode}（${updated.carrier} ${updated.trackingNo}）`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }

  // ─── Cancel (releases frozen Inventory back to availableQty) ────────

  async cancel(id: string, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.fbaOrder.findUnique({
        where: { id },
        include: { items: { include: { allocations: true } } },
      });
      if (!order) throw new NotFoundException('FBA 订单不存在');
      assertWarehouseAccess(order.warehouseId);
      assertTransition(order.status, 'CANCELLED', FBA_ORDER_TRANSITIONS, 'FBA 订单');

      // PRD-402: Atomically claim status -> CANCELLED before releasing frozen Inventory.
      if (typeof tx.fbaOrder.updateMany === 'function') {
        const claimed = await tx.fbaOrder.updateMany({
          where: { id, status: order.status },
          data: { status: 'CANCELLED' },
        });
        if (claimed.count === 0) {
          throw new StaleStateException('FBA 订单状态已并发变更，请刷新后重试。');
        }
      }

      for (const item of order.items) {
        for (const alloc of item.allocations) {
          const inv = await tx.inventory.findUnique({ where: { id: alloc.inventoryId } });
          if (inv) {
            const releaseQty = Math.min(alloc.qty, inv.frozenQty);
            if (releaseQty > 0) {
              const released = await tx.inventory.updateMany({
                where: { id: inv.id, frozenQty: { gte: releaseQty } },
                data: { frozenQty: { decrement: releaseQty }, availableQty: { increment: releaseQty } },
              });
              if (released.count === 0) {
                throw new StaleStateException('FBA 取消释放预占库存时发生并发变更，请重试。');
              }
              await this.invTx.record(
                {
                  warehouseId: inv.warehouseId,
                  customerId: inv.customerId,
                  inventoryId: inv.id,
                  productId: inv.productId,
                  locationId: inv.locationId,
                  batchNo: inv.batchNo ?? undefined,
                  type: 'UNFREEZE',
                  qtyBefore: inv.availableQty,
                  qtyChange: releaseQty,
                  qtyAfter: inv.availableQty + releaseQty,
                  refType: 'FBA_ORDER',
                  refId: order.id,
                  refNo: order.orderNo,
                  sourceKey: `FBA_CANCEL:${alloc.id}`,
                  reason: `取消 FBA 订单释放预占库存 ${order.orderNo}`,
                },
                tx,
              );
            }
          }
        }
        await tx.fbaOrderAllocation.deleteMany({ where: { fbaOrderItemId: item.id } });
      }

      const updated =
        typeof tx.fbaOrder.updateMany === 'function'
          ? await tx.fbaOrder.findUniqueOrThrow({ where: { id } })
          : await tx.fbaOrder.update({
              where: { id },
              data: { status: 'CANCELLED' },
            });
      await this.opLog.log(
        {
          entityType: 'FBA_ORDER',
          entityId: id,
          action: 'CANCEL',
          beforeData: { status: order.status },
          afterData: { status: 'CANCELLED' },
          description: `取消 FBA 订单 ${order.orderNo} 并释放预占库存`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }
}
