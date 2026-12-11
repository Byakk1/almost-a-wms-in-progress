import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import {
  assertTransition,
  BOX_TRANSITIONS,
  PICKUP_ORDER_TRANSITIONS,
  TRANSIT_DISPATCH_TRANSITIONS,
} from '../common/state-machine';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  CreatePickupOrderDto,
  CreateTransitDispatchDto,
  SchedulePickupDto,
} from './dto/transit-ops.dto';
import type { Actor } from '../users/users.service';

const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

@Injectable()
export class TransitOpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  private async resolveWarehouseId(inputWarehouseId?: string): Promise<string> {
    const resolved = resolveScopedWarehouseForWrite(inputWarehouseId);
    if (resolved) return resolved;
    const first = await this.prisma.warehouse.findFirst({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (!first) throw new BadRequestException('请指定所属仓库');
    return first.id;
  }

  // ─── Pickup Orders (揽收管理 M4.3) ──────────────────────────────────

  async listPickups(query: { status?: string; customerId?: string }) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    return this.prisma.pickupOrder.findMany({
      where: {
        ...(scope ? { warehouseId: scope } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.customerId ? { customerId: query.customerId } : {}),
      },
      include: {
        warehouse: { select: { code: true, name: true } },
        customer: { select: { code: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async createPickup(dto: CreatePickupOrderDto, actor?: Actor) {
    const warehouseId = await this.resolveWarehouseId(dto.warehouseId);
    const cust = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!cust) throw new NotFoundException('客户不存在');

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('pickup_order_no'))`;
      const prefix = dailyPrefix('PU');
      const last = await tx.pickupOrder.findFirst({
        where: { pickupNo: { startsWith: prefix } },
        orderBy: { pickupNo: 'desc' },
        select: { pickupNo: true },
      });
      const pickupNo = nextDocNo(prefix, last?.pickupNo ?? null);

      const created = await tx.pickupOrder.create({
        data: {
          pickupNo,
          warehouseId,
          customerId: dto.customerId,
          contactName: dto.contactName.trim(),
          contactPhone: dto.contactPhone.trim(),
          pickupAddress: dto.pickupAddress.trim(),
          scheduledDate: new Date(dto.scheduledDate),
          timeSlot: dto.timeSlot?.trim() || null,
          expectedBoxes: dto.expectedBoxes ?? 1,
          status: 'REQUESTED',
          remark: dto.remark?.trim() || null,
          createdBy: actor?.sub ?? null,
        },
        include: { customer: { select: { code: true, name: true } } },
      });

      await this.opLog.log(
        {
          entityType: 'PICKUP_ORDER',
          entityId: created.id,
          action: 'CREATE',
          afterData: { pickupNo: created.pickupNo, expectedBoxes: created.expectedBoxes },
          description: `新建上门揽收预约 ${created.pickupNo}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return created;
    });
  }

  async schedulePickup(id: string, dto: SchedulePickupDto, actor?: Actor) {
    const row = await this.prisma.pickupOrder.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('揽收单不存在');
    assertWarehouseAccess(row.warehouseId);
    assertTransition(row.status, 'SCHEDULED', PICKUP_ORDER_TRANSITIONS, '揽收单');

    const updated = await this.prisma.pickupOrder.update({
      where: { id },
      data: {
        status: 'SCHEDULED',
        driverName: dto.driverName.trim(),
        vehicleNo: dto.vehicleNo.trim().toUpperCase(),
        ...(dto.timeSlot !== undefined ? { timeSlot: dto.timeSlot.trim() || null } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'PICKUP_ORDER',
      entityId: id,
      action: 'SCHEDULE',
      beforeData: { status: row.status },
      afterData: { status: 'SCHEDULED', driverName: updated.driverName, vehicleNo: updated.vehicleNo },
      description: `揽收单 ${row.pickupNo} 派车 ${updated.driverName} (${updated.vehicleNo})`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async markPickedUp(id: string, actor?: Actor) {
    const row = await this.prisma.pickupOrder.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('揽收单不存在');
    assertWarehouseAccess(row.warehouseId);
    assertTransition(row.status, 'PICKED_UP', PICKUP_ORDER_TRANSITIONS, '揽收单');

    const updated = await this.prisma.pickupOrder.update({
      where: { id },
      data: { status: 'PICKED_UP' },
    });
    await this.opLog.log({
      entityType: 'PICKUP_ORDER',
      entityId: id,
      action: 'PICK_UP',
      beforeData: { status: row.status },
      afterData: { status: 'PICKED_UP' },
      description: `揽收单 ${row.pickupNo} 司机确认已提货`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async convertPickupToTransit(id: string, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.pickupOrder.findUnique({ where: { id } });
      if (!row) throw new NotFoundException('揽收单不存在');
      assertWarehouseAccess(row.warehouseId);
      assertTransition(row.status, 'CONVERTED', PICKUP_ORDER_TRANSITIONS, '揽收单');

      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('transit_order_no'))`;
      const prefix = dailyPrefix('TR');
      const last = await tx.transitOrder.findFirst({
        where: { orderNo: { startsWith: prefix } },
        orderBy: { orderNo: 'desc' },
        select: { orderNo: true },
      });
      const orderNo = nextDocNo(prefix, last?.orderNo ?? null);

      const transit = await tx.transitOrder.create({
        data: {
          orderNo,
          customerId: row.customerId,
          warehouseId: row.warehouseId,
          status: 'PENDING',
          trackingNo: row.pickupNo,
        },
      });

      const updated = await tx.pickupOrder.update({
        where: { id },
        data: { status: 'CONVERTED', transitOrderId: transit.id },
      });

      await this.opLog.log(
        {
          entityType: 'PICKUP_ORDER',
          entityId: id,
          action: 'CONVERT_TRANSIT',
          afterData: { transitOrderId: transit.id, transitOrderNo: transit.orderNo },
          description: `揽收单 ${row.pickupNo} 转化为中转单 ${transit.orderNo}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return { pickup: updated, transitOrder: transit };
    });
  }

  async cancelPickup(id: string, actor?: Actor) {
    const row = await this.prisma.pickupOrder.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('揽收单不存在');
    assertWarehouseAccess(row.warehouseId);
    assertTransition(row.status, 'CANCELLED', PICKUP_ORDER_TRANSITIONS, '揽收单');

    const updated = await this.prisma.pickupOrder.update({
      where: { id },
      data: { status: 'CANCELLED' },
    });
    await this.opLog.log({
      entityType: 'PICKUP_ORDER',
      entityId: id,
      action: 'CANCEL',
      beforeData: { status: row.status },
      afterData: { status: 'CANCELLED' },
      description: `取消揽收单 ${row.pickupNo}`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  // ─── Transit Dispatches (中转出货单管理 M4.4) ────────────────────────

  async listDispatches(status?: string) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    return this.prisma.transitDispatch.findMany({
      where: {
        ...(scope ? { warehouseId: scope } : {}),
        ...(status ? { status } : {}),
      },
      include: {
        warehouse: { select: { code: true, name: true } },
        boxes: { select: { id: true, boxNo: true, status: true, actualWeight: true, chargeWeight: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async createDispatch(dto: CreateTransitDispatchDto, actor?: Actor) {
    const warehouseId = await this.resolveWarehouseId(dto.warehouseId);
    const uniqueBoxIds = [...new Set(dto.boxIds)];

    return this.prisma.$transaction(async (tx) => {
      const boxes = await tx.box.findMany({
        where: { id: { in: uniqueBoxIds } },
        include: { transitOrder: { select: { warehouseId: true } } },
      });
      if (boxes.length !== uniqueBoxIds.length) {
        throw new NotFoundException('部分中转箱不存在');
      }
      for (const b of boxes) {
        if (!b.transitOrderId) {
          throw new BadRequestException(`箱子 ${b.boxNo} 不是中转箱，不可加入中转出货单`);
        }
        if (b.transitOrder?.warehouseId && b.transitOrder.warehouseId !== warehouseId) {
          throw new BadRequestException(`箱子 ${b.boxNo} 不属于当前仓库`);
        }
        if (b.status !== 'MEASURED') {
          throw new BadRequestException(`箱子 ${b.boxNo} 状态为 ${b.status}，仅已测量箱子可加入出货单`);
        }
        if (b.transitDispatchId) {
          throw new BadRequestException(`箱子 ${b.boxNo} 已归属其他中转出货单`);
        }
      }

      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('transit_dispatch_no'))`;
      const prefix = dailyPrefix('TD');
      const last = await tx.transitDispatch.findFirst({
        where: { dispatchNo: { startsWith: prefix } },
        orderBy: { dispatchNo: 'desc' },
        select: { dispatchNo: true },
      });
      const dispatchNo = nextDocNo(prefix, last?.dispatchNo ?? null);

      const totalWeightKg = round3(boxes.reduce((s, b) => s + Number(b.actualWeight ?? 0), 0));
      const totalChargeWeightKg = round3(
        boxes.reduce((s, b) => s + Number(b.chargeWeight ?? b.actualWeight ?? 0), 0),
      );

      const created = await tx.transitDispatch.create({
        data: {
          dispatchNo,
          warehouseId,
          carrier: dto.carrier.trim(),
          vehicleNo: dto.vehicleNo?.trim() || null,
          sealNo: dto.sealNo?.trim() || null,
          destination: dto.destination?.trim() || null,
          boxCount: boxes.length,
          totalWeightKg,
          totalChargeWeightKg,
          status: 'DRAFT',
          remark: dto.remark?.trim() || null,
          createdBy: actor?.sub ?? null,
        },
      });

      await tx.box.updateMany({
        where: { id: { in: uniqueBoxIds } },
        data: { transitDispatchId: created.id },
      });

      await this.opLog.log(
        {
          entityType: 'TRANSIT_DISPATCH',
          entityId: created.id,
          action: 'CREATE',
          afterData: { dispatchNo, boxCount: boxes.length, totalChargeWeightKg },
          description: `创建中转出货单 ${dispatchNo}（${boxes.length} 箱，计费重 ${totalChargeWeightKg}kg）`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return created;
    });
  }

  async dispatchShipment(id: string, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.transitDispatch.findUnique({
        where: { id },
        include: { boxes: true },
      });
      if (!row) throw new NotFoundException('中转出货单不存在');
      assertWarehouseAccess(row.warehouseId);
      assertTransition(row.status, 'DISPATCHED', TRANSIT_DISPATCH_TRANSITIONS, '中转出货单');

      const now = new Date();
      for (const b of row.boxes) {
        assertTransition(b.status, 'SIGNED_OUT', BOX_TRANSITIONS, `箱子 ${b.boxNo}`);
        await tx.box.update({
          where: { id: b.id },
          data: {
            status: 'SIGNED_OUT',
            courier: row.carrier,
            signedOutAt: now,
          },
        });
      }

      const updated = await tx.transitDispatch.update({
        where: { id },
        data: { status: 'DISPATCHED', dispatchedAt: now },
      });

      await this.opLog.log(
        {
          entityType: 'TRANSIT_DISPATCH',
          entityId: id,
          action: 'DISPATCH',
          beforeData: { status: row.status },
          afterData: { status: 'DISPATCHED', signedOutBoxes: row.boxes.length },
          description: `中转出货单 ${row.dispatchNo} 确认发运，批量签出 ${row.boxes.length} 箱`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }

  async completeDispatch(id: string, actor?: Actor) {
    const row = await this.prisma.transitDispatch.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('中转出货单不存在');
    assertWarehouseAccess(row.warehouseId);
    assertTransition(row.status, 'COMPLETED', TRANSIT_DISPATCH_TRANSITIONS, '中转出货单');

    const updated = await this.prisma.transitDispatch.update({
      where: { id },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });
    await this.opLog.log({
      entityType: 'TRANSIT_DISPATCH',
      entityId: id,
      action: 'COMPLETE',
      beforeData: { status: row.status },
      afterData: { status: 'COMPLETED' },
      description: `中转出货单 ${row.dispatchNo} 确认送达完工`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async cancelDispatch(id: string, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.transitDispatch.findUnique({ where: { id } });
      if (!row) throw new NotFoundException('中转出货单不存在');
      assertWarehouseAccess(row.warehouseId);
      assertTransition(row.status, 'CANCELLED', TRANSIT_DISPATCH_TRANSITIONS, '中转出货单');

      await tx.box.updateMany({
        where: { transitDispatchId: id },
        data: { transitDispatchId: null },
      });
      const updated = await tx.transitDispatch.update({
        where: { id },
        data: { status: 'CANCELLED' },
      });
      await this.opLog.log(
        {
          entityType: 'TRANSIT_DISPATCH',
          entityId: id,
          action: 'CANCEL',
          beforeData: { status: row.status },
          afterData: { status: 'CANCELLED' },
          description: `取消中转出货单 ${row.dispatchNo} 并解绑中转箱`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }
}
