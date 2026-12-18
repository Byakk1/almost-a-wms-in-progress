import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { ExceptionStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PutawayRulesService, Recommendation } from '../putaway-rules/putaway-rules.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { OperationLogService } from '../common/operation-log.service';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import {
  assertTransition,
  EXCEPTION_CASE_TRANSITIONS,
  PUTAWAY_TASK_TRANSITIONS,
  RECEIVING_TRANSITIONS,
} from '../common/state-machine';
import { PutawayDto, ResolvePutawayDiffDto } from './dto/putaway.dto';
import { assertWarehouseAccess, scopedWarehouseId } from '../common/warehouse-scope';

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
          receivingOrder: { select: { receivingNo: true } },
          outboundOrder: { select: { orderNo: true } },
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
      recommendations = this.putawayRules.recommendForTasks(
        pendingRows.map((t) => ({
          id: t.id,
          warehouseId: t.warehouseId,
          itemType: t.product?.itemType ?? null,
        })),
        rules,
        emptyLocations,
      );
    }

    const data = rows.map((t) => {
      const rec = recommendations.get(t.id);
      return {
        id: t.id,
        taskNo: t.taskNo,
        sourceType: t.sourceType ?? 'RECEIVING',
        receivingNo: t.receivingOrder?.receivingNo ?? null,
        outboundOrderNo: t.outboundOrder?.orderNo ?? null,
        sku: t.product?.sku,
        productName: t.product?.name,
        qty: t.qty,
        locationId: t.locationId,
        locationCode: t.location?.code ?? null,
        recommendedLocationId: rec?.recommendedLocationId ?? null,
        recommendedLocationCode: rec?.recommendedLocationCode ?? null,
        status: t.status,
        createdAt: t.createdAt,
      };
    });

    return { data, pagination: { page, pageSize, total } };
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
        const targetInventoryStatus = isOverReceiptQuarantine ? 'PENDING_CHECK' : 'QUALIFIED';
        const existing = await tx.inventory.findFirst({
          where: {
            warehouseId: task.warehouseId,
            productId: task.productId,
            locationId: location.id,
            storageType,
            ...(isOverReceiptQuarantine ? { inventoryStatus: targetInventoryStatus } : {}),
            inboundDate: { gte: dayStart, lt: dayEnd },
          },
        });

        let stock;
        if (existing) {
          // Added in the database, not written as a total computed from the read
          // above: an allocation or adjustment that commits in between must survive.
          stock = await tx.inventory.update({
            where: { id: existing.id },
            data: isOverReceiptQuarantine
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
            task.originBatchNo ||
            `BATCH-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${task.id.slice(-4)}`;
          stock = await tx.inventory.create({
            data: {
              warehouseId: task.warehouseId,
              customerId: task.product.customerId,
              productId: task.productId,
              locationId: location.id,
              batchNo,
              availableQty: isOverReceiptQuarantine ? 0 : qty,
              ...(isOverReceiptQuarantine ? { frozenQty: qty, inventoryStatus: targetInventoryStatus } : {}),
              totalQty: qty,
              inboundDate: effectiveInboundDate,
              storageType,
            },
          });
        }

        const isReturnToStock = (task.sourceType ?? 'RECEIVING') === 'RETURN_TO_STOCK';
        const sourceLabel = isOverReceiptQuarantine
          ? `超收暂存上架 收货单 ${task.receivingOrder?.receivingNo ?? task.taskNo}`
          : isReturnToStock
            ? `回库上架 出库单 ${task.outboundOrder?.orderNo ?? task.taskNo}`
            : `上架入库 收货单 ${task.receivingOrder?.receivingNo ?? task.taskNo}`;

        // qtyBefore/qtyAfter track availableQty (or frozenQty for quarantine putaway).
        const trackedAfter = isOverReceiptQuarantine ? stock.frozenQty : stock.availableQty;
        await this.invTx.record(
          {
            warehouseId: stock.warehouseId,
            customerId: stock.customerId,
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
