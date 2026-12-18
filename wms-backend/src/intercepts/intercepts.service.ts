import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { OutboundOrderStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { CarriersService } from '../carriers/carriers.service';
import { releaseOrderAllocations } from '../common/return-to-stock.util';
import { releaseOrderFundsHoldInTx } from '../common/wallet-hold.util';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import {
  assertTransition,
  ORDER_INTERCEPT_TRANSITIONS,
  OUTBOUND_TRANSITIONS,
} from '../common/state-machine';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  CancelInterceptDto,
  CompleteInterceptDto,
  CreateInterceptDto,
  NotifyLogisticsInterceptDto,
} from './dto/intercept.dto';
import type { Actor } from '../users/users.service';

const ACTIVE_INTERCEPT_STATUSES = ['REQUESTED', 'LOGISTICS_NOTIFIED', 'WAREHOUSE_HOLDING'];
const PRE_SHIP_STATUSES: OutboundOrderStatus[] = [
  'PENDING',
  'ON_HOLD_FUNDS',
  'ALLOCATED',
  'WAVE_ASSIGNED',
  'PICKING',
  'PICKED',
  'PACKING',
  'PACKED',
  'EXCEPTION',
];

@Injectable()
export class InterceptsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly invTx: InventoryTransactionService,
    @Optional() private readonly carriers?: CarriersService,
  ) {}

  async list(query: { status?: string; q?: string; page?: number; pageSize?: number }) {
    const scope = scopedWarehouseId();
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    if (scope === NO_WAREHOUSE_SENTINEL) {
      return { data: [], pagination: { page, pageSize, total: 0 } };
    }

    const where: Record<string, unknown> = {};
    if (scope) where.warehouseId = scope;
    if (query.status?.trim()) where.status = query.status.trim();
    const q = query.q?.trim();
    if (q) {
      where.OR = [
        { interceptNo: { contains: q, mode: 'insensitive' } },
        { outboundOrder: { orderNo: { contains: q, mode: 'insensitive' } } },
        { outboundOrder: { trackingNo: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [rows, total] = await Promise.all([
      this.prisma.orderIntercept.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: {
          warehouse: { select: { id: true, code: true, name: true } },
          outboundOrder: {
            select: {
              id: true,
              orderNo: true,
              status: true,
              carrier: true,
              trackingNo: true,
              recipientName: true,
              customer: { select: { id: true, code: true, name: true } },
            },
          },
        },
      }),
      this.prisma.orderIntercept.count({ where }),
    ]);

    return { data: rows, pagination: { page, pageSize, total } };
  }

  async create(dto: CreateInterceptDto, actor?: Actor) {
    let order = null as null | {
      id: string;
      orderNo: string;
      warehouseId: string;
      status: string;
      trackingNo: string | null;
      shippedAt: Date | null;
    };

    if (dto.outboundOrderId?.trim()) {
      order = await this.prisma.outboundOrder.findUnique({
        where: { id: dto.outboundOrderId.trim() },
        select: { id: true, orderNo: true, warehouseId: true, status: true, trackingNo: true, shippedAt: true },
      });
    } else if (dto.orderNo?.trim()) {
      order = await this.prisma.outboundOrder.findUnique({
        where: { orderNo: dto.orderNo.trim() },
        select: { id: true, orderNo: true, warehouseId: true, status: true, trackingNo: true, shippedAt: true },
      });
    } else if (dto.trackingNo?.trim()) {
      order = await this.prisma.outboundOrder.findFirst({
        where: { trackingNo: dto.trackingNo.trim() },
        select: { id: true, orderNo: true, warehouseId: true, status: true, trackingNo: true, shippedAt: true },
      });
    } else {
      throw new BadRequestException('请提供出库单 ID、出库单号或跟踪号');
    }

    if (!order) throw new NotFoundException('出库单不存在');
    assertWarehouseAccess(order.warehouseId);

    if (order.status === 'CANCELLED') {
      throw new BadRequestException(`出库单 ${order.orderNo} 已取消，无需发起拦截`);
    }

    const activeExisting = await this.prisma.orderIntercept.findFirst({
      where: {
        outboundOrderId: order.id,
        status: { in: ACTIVE_INTERCEPT_STATUSES },
      },
      select: { id: true, interceptNo: true },
    });
    if (activeExisting) {
      throw new ConflictException(`出库单 ${order.orderNo} 已存在进行中的拦截单 ${activeExisting.interceptNo}`);
    }

    const interceptType =
      dto.interceptType ?? (order.shippedAt ? 'CARRIER_INTERCEPT' : 'WAREHOUSE_ONLY');

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('order_intercept_no'))`;
      const prefix = dailyPrefix('IC');
      const last = await tx.orderIntercept.findFirst({
        where: { interceptNo: { startsWith: prefix } },
        orderBy: { interceptNo: 'desc' },
        select: { interceptNo: true },
      });
      const interceptNo = nextDocNo(prefix, last?.interceptNo ?? null);

      const created = await tx.orderIntercept.create({
        data: {
          interceptNo,
          outboundOrderId: order.id,
          warehouseId: order.warehouseId,
          interceptType,
          status: 'REQUESTED',
          reason: dto.reason.trim(),
          requestedBy: actor?.sub ?? null,
        },
        include: {
          outboundOrder: {
            select: { id: true, orderNo: true, status: true, carrier: true, trackingNo: true },
          },
        },
      });

      await this.opLog.log(
        {
          entityType: 'ORDER_INTERCEPT',
          entityId: created.id,
          action: 'CREATE',
          afterData: {
            interceptNo: created.interceptNo,
            orderNo: order.orderNo,
            interceptType,
            reason: created.reason,
          },
          description: `创建拦截单 ${created.interceptNo}（订单 ${order.orderNo}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return created;
    });
  }

  async notifyLogistics(id: string, dto: NotifyLogisticsInterceptDto, actor?: Actor) {
    const existing = await this.prisma.orderIntercept.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('拦截单不存在');
    assertWarehouseAccess(existing.warehouseId);

    assertTransition(existing.status, 'LOGISTICS_NOTIFIED', ORDER_INTERCEPT_TRANSITIONS, '拦截单');

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.orderIntercept.update({
        where: { id },
        data: {
          status: 'LOGISTICS_NOTIFIED',
          interceptType: 'CARRIER_INTERCEPT',
          logisticsRef: dto.logisticsRef?.trim() || existing.logisticsRef,
          reason: dto.remark?.trim() ? `${existing.reason ?? ''} | ${dto.remark.trim()}` : existing.reason,
        },
      });
      await this.opLog.log(
        {
          entityType: 'ORDER_INTERCEPT',
          entityId: id,
          action: 'LOGISTICS_NOTIFY',
          beforeData: { status: existing.status },
          afterData: { status: updated.status, logisticsRef: updated.logisticsRef },
          description: `拦截单 ${existing.interceptNo} 已下发物流拦截`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }

  async markHolding(id: string, actor?: Actor) {
    const existing = await this.prisma.orderIntercept.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('拦截单不存在');
    assertWarehouseAccess(existing.warehouseId);

    assertTransition(existing.status, 'WAREHOUSE_HOLDING', ORDER_INTERCEPT_TRANSITIONS, '拦截单');

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.orderIntercept.update({
        where: { id },
        data: { status: 'WAREHOUSE_HOLDING' },
      });
      await this.opLog.log(
        {
          entityType: 'ORDER_INTERCEPT',
          entityId: id,
          action: 'HOLD',
          beforeData: { status: existing.status },
          afterData: { status: updated.status },
          description: `拦截单 ${existing.interceptNo} 进入仓内找货截留`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }

  async complete(id: string, dto: CompleteInterceptDto, actor?: Actor) {
    let voidTarget: { orderId: string; interceptNo: string } | null = null;

    const txResult = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.orderIntercept.findUnique({
        where: { id },
        include: { outboundOrder: true },
      });
      if (!existing) throw new NotFoundException('拦截单不存在');
      assertWarehouseAccess(existing.warehouseId);

      assertTransition(existing.status, 'COMPLETED', ORDER_INTERCEPT_TRANSITIONS, '拦截单');

      const order = existing.outboundOrder;
      const scanned = dto.scannedCode?.trim();
      if (scanned && scanned !== order.orderNo && scanned !== order.trackingNo) {
        throw new BadRequestException(
          `扫描单号「${scanned}」与拦截单目标（${order.orderNo}${order.trackingNo ? ` / ${order.trackingNo}` : ''}）不匹配`,
        );
      }

      const alreadyShipped = Boolean(order.shippedAt) || ['SHIPPED', 'SIGNED'].includes(order.status);
      if (alreadyShipped && existing.interceptType === 'WAREHOUSE_ONLY') {
        throw new BadRequestException(
          `出库单 ${order.orderNo} 已发货（${order.status}），仓内拦截无法核销完成；请先转物流拦截（notifyLogistics）或标记拦截失败`,
        );
      }

      // Atomically claim the active intercept row first so concurrent completions cannot double-unfreeze/double-restock.
      const completedAt = new Date();
      const claimedIntercept = await tx.orderIntercept.updateMany({
        where: { id, status: { in: ACTIVE_INTERCEPT_STATUSES } },
        data: {
          status: 'COMPLETED',
          completedBy: actor?.sub ?? null,
          completedAt,
        },
      });
      if (claimedIntercept.count === 0) {
        throw new ConflictException(`拦截单 ${existing.interceptNo} 已被处理或状态已变更，请刷新页面`);
      }

      let restocked = false;
      let returnToStockQty = 0;
      let createdPutawayTasks: Array<{ id: string; taskNo: string; productId: string; qty: number }> = [];

      if (!alreadyShipped && PRE_SHIP_STATUSES.includes(order.status)) {
        // Respect unified OUTBOUND_TRANSITIONS: PICKING/PICKED/PACKING/PACKED -> EXCEPTION -> CANCELLED
        if (['PICKING', 'PICKED', 'PACKING', 'PACKED'].includes(order.status)) {
          assertTransition(order.status, 'EXCEPTION', OUTBOUND_TRANSITIONS, '出库单');
          assertTransition('EXCEPTION', 'CANCELLED', OUTBOUND_TRANSITIONS, '出库单');
        } else {
          assertTransition(order.status, 'CANCELLED', OUTBOUND_TRANSITIONS, '出库单');
        }

        const claimedOrder = await tx.outboundOrder.updateMany({
          where: {
            id: order.id,
            shippedAt: null,
            status: { in: PRE_SHIP_STATUSES },
          },
          data: {
            status: 'CANCELLED',
            cancelledAt: completedAt,
            cancelResult: `拦截完成 ${existing.interceptNo}`,
          },
        });
        if (claimedOrder.count === 0) {
          throw new ConflictException(`出库单 ${order.orderNo} 状态已变更（可能已发货），请刷新后重试`);
        }

        // Remove any wave link
        const memberships = await tx.waveOrder.findMany({ where: { outboundOrderId: order.id } });
        if (memberships.length) {
          await tx.waveOrder.deleteMany({ where: { outboundOrderId: order.id } });
          await tx.wave.updateMany({
            where: { id: { in: memberships.map((m) => m.waveId) } },
            data: { orderCount: { decrement: 1 } },
          });
        }

        // Pre-pick stock unfreezes in place; picked/packed stock generates RETURN_TO_STOCK putaway tasks & voids boxes.
        const releaseRes = await releaseOrderAllocations(tx, this.invTx, this.opLog, {
          order: {
            id: order.id,
            orderNo: order.orderNo,
            warehouseId: order.warehouseId,
            status: order.status,
          },
          refType: 'ORDER_INTERCEPT',
          refId: existing.id,
          refNo: existing.interceptNo,
          unfreezeReason: `拦截释放预占库存（${order.orderNo}）`,
          returnReason: `拦截已下架回库待上架（${order.orderNo}）`,
          operatorId: actor?.sub ?? undefined,
        });
        restocked = releaseRes.unfrozenQty > 0;
        returnToStockQty = releaseRes.returnToStockQty;
        createdPutawayTasks = releaseRes.createdPutawayTasks;

        // Release any bound serial numbers back to IN_STOCK & release wallet freeze
        if (tx.productSerial) {
          await tx.productSerial.updateMany({
            where: { outboundOrderId: order.id, status: 'BOUND_OUTBOUND' },
            data: { status: 'IN_STOCK', outboundOrderId: null },
          });
        }
        await releaseOrderFundsHoldInTx(tx, this.opLog, {
          orderId: order.id,
          orderNo: order.orderNo,
          customerId: (order as any).customerId ?? null,
          reason: `订单拦截核销 ${existing.interceptNo}`,
          operatorId: actor?.sub ?? undefined,
        });

        // P0-2: Stage active CARRIER_API labels for post-commit best-effort void/refund (never hold DB lock across HTTP)
        if ((tx as any).orderLabel?.updateMany) {
          const staged = await (tx as any).orderLabel.updateMany({
            where: {
              outboundOrderId: order.id,
              source: 'CARRIER_API',
              externalShipmentId: { not: null },
              status: 'ACTIVE',
            },
            data: { status: 'VOID_REQUESTED' },
          });
          if (staged.count > 0) {
            voidTarget = { orderId: order.id, interceptNo: existing.interceptNo };
          }
        }
      }

      const updated = await tx.orderIntercept.update({
        where: { id },
        data: { restocked },
        include: {
          outboundOrder: { select: { id: true, orderNo: true, status: true, trackingNo: true } },
        },
      });

      await this.opLog.log(
        {
          entityType: 'ORDER_INTERCEPT',
          entityId: id,
          action: 'COMPLETE',
          beforeData: { status: existing.status, orderStatus: order.status },
          afterData: {
            status: 'COMPLETED',
            orderStatus: updated.outboundOrder.status,
            restocked,
            returnToStockQty,
            createdPutawayTasks: createdPutawayTasks.map((t) => t.taskNo),
          },
          description: `拦截单 ${existing.interceptNo} 核销完成（订单 ${order.orderNo}，原位释放=${restocked}，待回库=${returnToStockQty}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return { ...updated, returnToStockQty, createdPutawayTasks };
    });

    // P0-2: Best-effort carrier label void outside DB transaction so network failure never rolls back warehouse restock.
    let voidedLabels: Array<{ labelId: string; trackingNo: string | null; status: string; error?: string }> = [];
    if (voidTarget && this.carriers) {
      const target = voidTarget as { orderId: string; interceptNo: string };
      voidedLabels = await this.carriers.voidOrderLabels(
        target.orderId,
        `订单拦截自动作废 ${target.interceptNo}`,
        { sub: actor?.sub },
      );
    }

    return { ...txResult, voidedLabels };
  }

  async fail(id: string, dto: CancelInterceptDto, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.orderIntercept.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('拦截单不存在');
      assertWarehouseAccess(existing.warehouseId);

      assertTransition(existing.status, 'FAILED', ORDER_INTERCEPT_TRANSITIONS, '拦截单');

      const claimed = await tx.orderIntercept.updateMany({
        where: { id, status: { in: ACTIVE_INTERCEPT_STATUSES } },
        data: {
          status: 'FAILED',
          reason: dto.reason?.trim()
            ? `${existing.reason ?? ''} | 失败: ${dto.reason.trim()}`
            : existing.reason,
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException(`拦截单 ${existing.interceptNo} 状态已变更，请刷新页面`);
      }

      const updated = await tx.orderIntercept.findUniqueOrThrow({ where: { id } });
      await this.opLog.log(
        {
          entityType: 'ORDER_INTERCEPT',
          entityId: id,
          action: 'FAIL',
          beforeData: { status: existing.status },
          afterData: { status: 'FAILED' },
          description: `拦截单 ${existing.interceptNo} 标记拦截失败`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }

  async cancel(id: string, dto: CancelInterceptDto, actor?: Actor) {
    const existing = await this.prisma.orderIntercept.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('拦截单不存在');
    assertWarehouseAccess(existing.warehouseId);

    assertTransition(existing.status, 'CANCELLED', ORDER_INTERCEPT_TRANSITIONS, '拦截单');

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.orderIntercept.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          reason: dto.reason?.trim()
            ? `${existing.reason ?? ''} | 取消: ${dto.reason.trim()}`
            : existing.reason,
        },
      });
      await this.opLog.log(
        {
          entityType: 'ORDER_INTERCEPT',
          entityId: id,
          action: 'CANCEL',
          beforeData: { status: existing.status },
          afterData: { status: 'CANCELLED' },
          description: `取消拦截单 ${existing.interceptNo}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }
}
