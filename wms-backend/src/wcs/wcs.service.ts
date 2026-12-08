import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import { assertTransition, EQUIPMENT_TASK_TRANSITIONS } from '../common/state-machine';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  CompensateEquipmentTaskDto,
  CreateEquipmentTaskDto,
  EquipmentCallbackDto,
  SweepTimeoutsDto,
} from './dto/wcs.dto';

/**
 * P2-07: WCS / AGV Equipment Task Orchestration Abstraction.
 * Lifecycle: PENDING -> DISPATCHED -> ACKED -> COMPLETED
 * Fault path: DISPATCHED | ACKED -> TIMEOUT / FAILED -> COMPENSATED
 */
@Injectable()
export class WcsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async list(query: { page?: number; pageSize?: number; status?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) return { data: [], pagination: { page, pageSize, total: 0 } };

    const where: any = {};
    if (wh) where.warehouseId = wh;
    if (query.status?.trim()) where.status = query.status.trim();

    const [rows, total] = await Promise.all([
      this.prisma.equipmentTask.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: { warehouse: { select: { code: true, name: true } } },
      }),
      this.prisma.equipmentTask.count({ where }),
    ]);
    return { data: rows, pagination: { page, pageSize, total } };
  }

  async create(dto: CreateEquipmentTaskDto, actor?: { sub?: string }) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId);
    if (!warehouseId) throw new BadRequestException('必须指定所属仓库（warehouseId）');

    const timeoutSec = dto.timeoutSec ?? 300;
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('equipment_task_no'))`;
      const prefix = dailyPrefix('EQ');
      const last = await tx.equipmentTask.findFirst({
        where: { taskNo: { startsWith: prefix } },
        orderBy: { taskNo: 'desc' },
        select: { taskNo: true },
      });
      const taskNo = nextDocNo(prefix, last?.taskNo ?? null);
      const created = await tx.equipmentTask.create({
        data: {
          taskNo,
          warehouseId,
          equipmentType: dto.equipmentType ?? 'AGV',
          taskType: dto.taskType,
          refType: dto.refType ?? null,
          refId: dto.refId ?? null,
          refNo: dto.refNo ?? null,
          fromLocationCode: dto.fromLocationCode ?? null,
          toLocationCode: dto.toLocationCode ?? null,
          sku: dto.sku ?? null,
          qty: dto.qty ?? 0,
          status: 'PENDING',
          timeoutAt: new Date(Date.now() + timeoutSec * 1000),
          payload: JSON.stringify({ timeoutSec }),
        },
      });
      await this.opLog.log(
        {
          entityType: 'EQUIPMENT_TASK',
          entityId: created.id,
          action: 'CREATE',
          afterData: { taskNo, equipmentType: created.equipmentType, taskType: created.taskType },
          description: `创建设备任务 ${taskNo}（${created.equipmentType} / ${created.taskType}）`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return created;
    });
  }

  async dispatch(id: string, actor?: { sub?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const task = await tx.equipmentTask.findUnique({ where: { id } });
      if (!task) throw new NotFoundException('设备任务不存在');
      assertWarehouseAccess(task.warehouseId);
      assertTransition(task.status, 'DISPATCHED', EQUIPMENT_TASK_TRANSITIONS, '设备任务');

      const externalTaskId = `WCS-${randomUUID().slice(0, 8).toUpperCase()}`;
      const claimed = await tx.equipmentTask.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'DISPATCHED', externalTaskId, dispatchedAt: new Date() },
      });
      if (claimed.count === 0) {
        const latest = await tx.equipmentTask.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? task.status, 'DISPATCHED', EQUIPMENT_TASK_TRANSITIONS, '设备任务');
      }

      await this.opLog.log(
        {
          entityType: 'EQUIPMENT_TASK',
          entityId: id,
          action: 'DISPATCH',
          afterData: { status: 'DISPATCHED', externalTaskId },
          description: `下发设备任务 ${task.taskNo}（外部单号 ${externalTaskId}）`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return tx.equipmentTask.findUniqueOrThrow({ where: { id } });
    });
  }

  async callback(id: string, dto: EquipmentCallbackDto, actor?: { sub?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const task = await tx.equipmentTask.findUnique({ where: { id } });
      if (!task) throw new NotFoundException('设备任务不存在');
      assertWarehouseAccess(task.warehouseId);

      if (dto.event === 'ACK') {
        assertTransition(task.status, 'ACKED', EQUIPMENT_TASK_TRANSITIONS, '设备任务');
        const claimed = await tx.equipmentTask.updateMany({
          where: { id, status: 'DISPATCHED' },
          data: { status: 'ACKED', ackedAt: new Date(), ...(dto.externalTaskId ? { externalTaskId: dto.externalTaskId } : {}) },
        });
        if (claimed.count === 0) {
          const latest = await tx.equipmentTask.findUnique({ where: { id }, select: { status: true } });
          assertTransition(latest?.status ?? task.status, 'ACKED', EQUIPMENT_TASK_TRANSITIONS, '设备任务');
        }
      } else if (dto.event === 'COMPLETE') {
        assertTransition(task.status, 'COMPLETED', EQUIPMENT_TASK_TRANSITIONS, '设备任务');
        const claimed = await tx.equipmentTask.updateMany({
          where: { id, status: { in: ['DISPATCHED', 'ACKED'] } },
          data: { status: 'COMPLETED', completedAt: new Date() },
        });
        if (claimed.count === 0) {
          const latest = await tx.equipmentTask.findUnique({ where: { id }, select: { status: true } });
          assertTransition(latest?.status ?? task.status, 'COMPLETED', EQUIPMENT_TASK_TRANSITIONS, '设备任务');
        }
      } else {
        assertTransition(task.status, 'FAILED', EQUIPMENT_TASK_TRANSITIONS, '设备任务');
        const claimed = await tx.equipmentTask.updateMany({
          where: { id, status: { in: ['PENDING', 'DISPATCHED', 'ACKED'] } },
          data: { status: 'FAILED', lastError: dto.errorMessage ?? '设备执行失败' },
        });
        if (claimed.count === 0) {
          const latest = await tx.equipmentTask.findUnique({ where: { id }, select: { status: true } });
          assertTransition(latest?.status ?? task.status, 'FAILED', EQUIPMENT_TASK_TRANSITIONS, '设备任务');
        }
      }

      const updated = await tx.equipmentTask.findUniqueOrThrow({ where: { id } });
      await this.opLog.log(
        {
          entityType: 'EQUIPMENT_TASK',
          entityId: id,
          action: `CALLBACK_${dto.event}`,
          afterData: { status: updated.status, errorMessage: dto.errorMessage },
          description: `设备任务 ${task.taskNo} 回执 ${dto.event} → ${updated.status}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }

  async sweepTimeouts(dto: SweepTimeoutsDto = {}, actor?: { sub?: string }) {
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) return { timedOutCount: 0, compensatedCount: 0, taskIds: [] };

    const now = new Date();
    const overdue = await this.prisma.equipmentTask.findMany({
      where: {
        ...(wh ? { warehouseId: wh } : {}),
        status: { in: ['DISPATCHED', 'ACKED'] },
        timeoutAt: { lt: now },
      },
    });

    let timedOutCount = 0;
    let compensatedCount = 0;
    const taskIds: string[] = [];

    for (const t of overdue) {
      await this.prisma.$transaction(async (tx) => {
        const nextStatus = dto.autoCompensate ? 'COMPENSATED' : 'TIMEOUT';
        assertTransition(t.status, nextStatus, EQUIPMENT_TASK_TRANSITIONS, '设备任务');
        const claimed = await tx.equipmentTask.updateMany({
          where: { id: t.id, status: { in: ['DISPATCHED', 'ACKED'] } },
          data: {
            status: nextStatus,
            lastError: '设备任务超时未回执',
            ...(dto.autoCompensate ? { compensatedAt: now, compensationNote: '超时自动转人工补偿处理' } : {}),
          },
        });
        if (claimed.count === 0) return;
        timedOutCount += 1;
        if (dto.autoCompensate) compensatedCount += 1;
        taskIds.push(t.id);
        await this.opLog.log(
          {
            entityType: 'EQUIPMENT_TASK',
            entityId: t.id,
            action: dto.autoCompensate ? 'TIMEOUT_AUTO_COMPENSATE' : 'TIMEOUT',
            afterData: { status: nextStatus },
            description: `设备任务 ${t.taskNo} 超时 → ${nextStatus}`,
            operatorId: actor?.sub,
          },
          tx,
        );
      });
    }

    return { timedOutCount, compensatedCount, taskIds };
  }

  async compensate(id: string, dto: CompensateEquipmentTaskDto, actor?: { sub?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const task = await tx.equipmentTask.findUnique({ where: { id } });
      if (!task) throw new NotFoundException('设备任务不存在');
      assertWarehouseAccess(task.warehouseId);
      assertTransition(task.status, 'COMPENSATED', EQUIPMENT_TASK_TRANSITIONS, '设备任务');

      const claimed = await tx.equipmentTask.updateMany({
        where: { id, status: { in: ['TIMEOUT', 'FAILED'] } },
        data: { status: 'COMPENSATED', compensatedAt: new Date(), compensationNote: dto.note.trim() },
      });
      if (claimed.count === 0) {
        const latest = await tx.equipmentTask.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? task.status, 'COMPENSATED', EQUIPMENT_TASK_TRANSITIONS, '设备任务');
      }

      await this.opLog.log(
        {
          entityType: 'EQUIPMENT_TASK',
          entityId: id,
          action: 'COMPENSATE',
          afterData: { status: 'COMPENSATED', note: dto.note.trim() },
          description: `人工补偿设备任务 ${task.taskNo}：${dto.note.trim()}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return tx.equipmentTask.findUniqueOrThrow({ where: { id } });
    });
  }
}
