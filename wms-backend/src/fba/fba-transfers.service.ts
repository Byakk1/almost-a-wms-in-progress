import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { assertTransition, FBA_TRANSFER_TRANSITIONS } from '../common/state-machine';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  CreateFbaTransferDto,
  FbaTransferDispatchDto,
  FbaTransferExceptionDto,
  FbaTransferPackLabelDto,
  FbaTransferReceiveDto,
  ResolveFbaTransferExceptionDto,
} from './dto/fba.dto';
import type { Actor } from '../users/users.service';

@Injectable()
export class FbaTransfersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async list(query: { status?: string; q?: string }) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const where: Record<string, unknown> = {};
    if (scope) where.warehouseId = scope;
    if (query.status) where.status = query.status;
    const q = query.q?.trim();
    if (q) {
      where.OR = [
        { transferNo: { contains: q, mode: 'insensitive' } },
        { fcCode: { contains: q, mode: 'insensitive' } },
        { amazonShipmentId: { contains: q, mode: 'insensitive' } },
        { firstMileTrackingNo: { contains: q, mode: 'insensitive' } },
        { lastMileTrackingNo: { contains: q, mode: 'insensitive' } },
      ];
    }
    return this.prisma.fbaTransfer.findMany({
      where,
      include: {
        customer: { select: { code: true, name: true } },
        warehouse: { select: { code: true, name: true } },
        exceptions: { orderBy: { createdAt: 'desc' } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async listExceptions(status?: string) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    return this.prisma.fbaTransferException.findMany({
      where: {
        ...(status ? { status } : {}),
        ...(scope ? { transfer: { warehouseId: scope } } : {}),
      },
      include: {
        transfer: {
          select: {
            id: true,
            transferNo: true,
            fcCode: true,
            status: true,
            customer: { select: { code: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async create(dto: CreateFbaTransferDto, actor?: Actor) {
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

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('fba_transfer_no'))`;
      const prefix = dailyPrefix('FBAT');
      const last = await tx.fbaTransfer.findFirst({
        where: { transferNo: { startsWith: prefix } },
        orderBy: { transferNo: 'desc' },
        select: { transferNo: true },
      });
      const transferNo = nextDocNo(prefix, last?.transferNo ?? null);

      const created = await tx.fbaTransfer.create({
        data: {
          transferNo,
          warehouseId,
          customerId: dto.customerId,
          fcCode: dto.fcCode.trim().toUpperCase(),
          amazonShipmentId: dto.amazonShipmentId?.trim() || null,
          logisticsProductCode: dto.logisticsProductCode?.trim().toUpperCase() || null,
          firstMileTrackingNo: dto.firstMileTrackingNo?.trim() || null,
          expectedBoxes: dto.expectedBoxes,
          totalWeightKg: dto.totalWeightKg ?? 0,
          status: 'PENDING',
          remark: dto.remark?.trim() || null,
          createdBy: actor?.sub ?? null,
        },
      });

      await this.opLog.log(
        {
          entityType: 'FBA_TRANSFER',
          entityId: created.id,
          action: 'CREATE',
          afterData: { transferNo, fcCode: created.fcCode, expectedBoxes: created.expectedBoxes },
          description: `新建 FBA 转运单 ${transferNo}（目标 FC: ${created.fcCode}，${created.expectedBoxes} 箱）`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return created;
    });
  }

  async firstMileReceive(id: string, dto: FbaTransferReceiveDto, actor?: Actor) {
    const row = await this.prisma.fbaTransfer.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('FBA 转运单不存在');
    assertWarehouseAccess(row.warehouseId);
    assertTransition(row.status, 'FIRST_MILE_RECEIVED', FBA_TRANSFER_TRANSITIONS, 'FBA 转运单');

    const updated = await this.prisma.fbaTransfer.update({
      where: { id },
      data: {
        status: 'FIRST_MILE_RECEIVED',
        receivedBoxes: dto.receivedBoxes ?? row.expectedBoxes,
        ...(dto.totalWeightKg !== undefined ? { totalWeightKg: dto.totalWeightKg } : {}),
        ...(dto.trackingNo?.trim() ? { firstMileTrackingNo: dto.trackingNo.trim() } : {}),
        firstMileReceivedAt: new Date(),
      },
    });
    await this.opLog.log({
      entityType: 'FBA_TRANSFER',
      entityId: id,
      action: 'FIRST_MILE_RECEIVE',
      beforeData: { status: row.status },
      afterData: { status: 'FIRST_MILE_RECEIVED', receivedBoxes: updated.receivedBoxes },
      description: `FBA 转运单 ${row.transferNo} 头程收货（实收 ${updated.receivedBoxes} 箱）`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async packAndLabel(id: string, dto: FbaTransferPackLabelDto, actor?: Actor) {
    const row = await this.prisma.fbaTransfer.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('FBA 转运单不存在');
    assertWarehouseAccess(row.warehouseId);
    assertTransition(row.status, 'PACKED_LABELED', FBA_TRANSFER_TRANSITIONS, 'FBA 转运单');

    const updated = await this.prisma.fbaTransfer.update({
      where: { id },
      data: {
        status: 'PACKED_LABELED',
        packedBoxes: dto.packedBoxes ?? row.receivedBoxes ?? row.expectedBoxes,
        labeledBoxes: dto.labeledBoxes ?? dto.packedBoxes ?? row.receivedBoxes ?? row.expectedBoxes,
        ...(dto.totalWeightKg !== undefined ? { totalWeightKg: dto.totalWeightKg } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'FBA_TRANSFER',
      entityId: id,
      action: 'PACK_LABEL',
      beforeData: { status: row.status },
      afterData: { status: 'PACKED_LABELED', packedBoxes: updated.packedBoxes, labeledBoxes: updated.labeledBoxes },
      description: `FBA 转运单 ${row.transferNo} 完成转运装箱与贴标`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async firstMileDispatch(id: string, dto: FbaTransferDispatchDto, actor?: Actor) {
    const row = await this.prisma.fbaTransfer.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('FBA 转运单不存在');
    assertWarehouseAccess(row.warehouseId);
    assertTransition(row.status, 'FIRST_MILE_DISPATCHED', FBA_TRANSFER_TRANSITIONS, 'FBA 转运单');

    const updated = await this.prisma.fbaTransfer.update({
      where: { id },
      data: {
        status: 'FIRST_MILE_DISPATCHED',
        ...(dto.carrier?.trim() ? { carrier: dto.carrier.trim() } : {}),
        ...(dto.trackingNo?.trim() ? { firstMileTrackingNo: dto.trackingNo.trim() } : {}),
        firstMileDispatchedAt: new Date(),
      },
    });
    await this.opLog.log({
      entityType: 'FBA_TRANSFER',
      entityId: id,
      action: 'FIRST_MILE_DISPATCH',
      beforeData: { status: row.status },
      afterData: { status: 'FIRST_MILE_DISPATCHED' },
      description: `FBA 转运单 ${row.transferNo} 头程签出`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async lastMileReceive(id: string, dto: FbaTransferReceiveDto, actor?: Actor) {
    const row = await this.prisma.fbaTransfer.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('FBA 转运单不存在');
    assertWarehouseAccess(row.warehouseId);
    assertTransition(row.status, 'LAST_MILE_RECEIVED', FBA_TRANSFER_TRANSITIONS, 'FBA 转运单');

    const updated = await this.prisma.fbaTransfer.update({
      where: { id },
      data: {
        status: 'LAST_MILE_RECEIVED',
        ...(dto.receivedBoxes !== undefined ? { receivedBoxes: dto.receivedBoxes } : {}),
        ...(dto.trackingNo?.trim() ? { lastMileTrackingNo: dto.trackingNo.trim() } : {}),
        lastMileReceivedAt: new Date(),
      },
    });
    await this.opLog.log({
      entityType: 'FBA_TRANSFER',
      entityId: id,
      action: 'LAST_MILE_RECEIVE',
      beforeData: { status: row.status },
      afterData: { status: 'LAST_MILE_RECEIVED' },
      description: `FBA 转运单 ${row.transferNo} 尾程收货到达`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async lastMileDispatch(id: string, dto: FbaTransferDispatchDto, actor?: Actor) {
    const row = await this.prisma.fbaTransfer.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('FBA 转运单不存在');
    assertWarehouseAccess(row.warehouseId);
    // Allowed from both LAST_MILE_RECEIVED and PACKED_LABELED (same-warehouse shortcut)
    assertTransition(row.status, 'LAST_MILE_DISPATCHED', FBA_TRANSFER_TRANSITIONS, 'FBA 转运单');

    const updated = await this.prisma.fbaTransfer.update({
      where: { id },
      data: {
        status: 'LAST_MILE_DISPATCHED',
        ...(dto.carrier?.trim() ? { carrier: dto.carrier.trim() } : {}),
        ...(dto.trackingNo?.trim() ? { lastMileTrackingNo: dto.trackingNo.trim() } : {}),
        lastMileDispatchedAt: new Date(),
      },
    });
    await this.opLog.log({
      entityType: 'FBA_TRANSFER',
      entityId: id,
      action: 'LAST_MILE_DISPATCH',
      beforeData: { status: row.status },
      afterData: { status: 'LAST_MILE_DISPATCHED', lastMileTrackingNo: updated.lastMileTrackingNo },
      description: `FBA 转运单 ${row.transferNo} 尾程签出发往 ${row.fcCode}`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async complete(id: string, actor?: Actor) {
    const row = await this.prisma.fbaTransfer.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('FBA 转运单不存在');
    assertWarehouseAccess(row.warehouseId);
    assertTransition(row.status, 'COMPLETED', FBA_TRANSFER_TRANSITIONS, 'FBA 转运单');

    const updated = await this.prisma.fbaTransfer.update({
      where: { id },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });
    await this.opLog.log({
      entityType: 'FBA_TRANSFER',
      entityId: id,
      action: 'COMPLETE',
      beforeData: { status: row.status },
      afterData: { status: 'COMPLETED' },
      description: `FBA 转运单 ${row.transferNo} 送达 Amazon FC 完工`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async flagException(id: string, dto: FbaTransferExceptionDto, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.fbaTransfer.findUnique({ where: { id } });
      if (!row) throw new NotFoundException('FBA 转运单不存在');
      assertWarehouseAccess(row.warehouseId);
      assertTransition(row.status, 'EXCEPTION', FBA_TRANSFER_TRANSITIONS, 'FBA 转运单');

      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('fba_transfer_ex_no'))`;
      const prefix = dailyPrefix('FBAEX');
      const last = await tx.fbaTransferException.findFirst({
        where: { exceptionNo: { startsWith: prefix } },
        orderBy: { exceptionNo: 'desc' },
        select: { exceptionNo: true },
      });
      const exceptionNo = nextDocNo(prefix, last?.exceptionNo ?? null);

      const ex = await tx.fbaTransferException.create({
        data: {
          exceptionNo,
          transferId: id,
          type: dto.type,
          reason: dto.reason.trim(),
          status: 'OPEN',
          createdBy: actor?.sub ?? null,
        },
      });
      const updated = await tx.fbaTransfer.update({
        where: { id },
        data: { status: 'EXCEPTION', previousStatus: row.status },
      });
      await this.opLog.log(
        {
          entityType: 'FBA_TRANSFER',
          entityId: id,
          action: 'FLAG_EXCEPTION',
          beforeData: { status: row.status },
          afterData: { status: 'EXCEPTION', exceptionNo, type: dto.type },
          description: `FBA 转运单 ${row.transferNo} 标记异常 ${exceptionNo}（${dto.type}）`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return { transfer: updated, exception: ex };
    });
  }

  async resolveException(exId: string, dto: ResolveFbaTransferExceptionDto, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      const ex = await tx.fbaTransferException.findUnique({
        where: { id: exId },
        include: { transfer: true },
      });
      if (!ex) throw new NotFoundException('FBA 转运异常不存在');
      assertWarehouseAccess(ex.transfer.warehouseId);
      if (ex.status !== 'OPEN') {
        throw new BadRequestException('该转运异常已被处理');
      }

      const targetStatus =
        dto.action === 'CANCEL'
          ? 'CANCELLED'
          : ex.transfer.previousStatus && ex.transfer.previousStatus !== 'LAST_MILE_DISPATCHED'
            ? ex.transfer.previousStatus
            : 'FIRST_MILE_RECEIVED';
      assertTransition(ex.transfer.status, targetStatus, FBA_TRANSFER_TRANSITIONS, 'FBA 转运单');

      const updatedEx = await tx.fbaTransferException.update({
        where: { id: exId },
        data: {
          status: 'RESOLVED',
          resolution: dto.resolution?.trim() || dto.action,
          resolvedBy: actor?.sub ?? null,
          resolvedAt: new Date(),
        },
      });
      const updatedTr = await tx.fbaTransfer.update({
        where: { id: ex.transferId },
        data: { status: targetStatus },
      });
      await this.opLog.log(
        {
          entityType: 'FBA_TRANSFER',
          entityId: ex.transferId,
          action: 'RESOLVE_EXCEPTION',
          beforeData: { status: ex.transfer.status },
          afterData: { status: targetStatus, exceptionNo: ex.exceptionNo, action: dto.action },
          description: `处理 FBA 转运异常 ${ex.exceptionNo} → 恢复为 ${targetStatus}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return { transfer: updatedTr, exception: updatedEx };
    });
  }
}
