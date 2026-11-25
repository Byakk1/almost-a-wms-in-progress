import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PutawayRulesService, Recommendation } from '../putaway-rules/putaway-rules.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { OperationLogService } from '../common/operation-log.service';
import { PutawayDto } from './dto/putaway.dto';

interface ListPutawayQuery {
  page?: number;
  pageSize?: number;
  status?: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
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

    const where = query.status ? { status: query.status } : {};

    const [rows, total] = await Promise.all([
      this.prisma.putawayTask.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          product: true,
          location: true,
          receivingOrder: { select: { receivingNo: true } },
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
        receivingNo: t.receivingOrder?.receivingNo,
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
   * Shelve a task: the quantity receiving counted becomes stock at one bin.
   *
   * The quantity is not the caller's to choose. A request for any other number is
   * refused instead of being written to stock; a count that proves wrong at the
   * shelf is corrected afterwards with an inventory adjustment, which carries a
   * reason. Stock, ledger row and audit row are written in one transaction.
   */
  async putaway(id: string, body: PutawayDto, actor: { sub?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const task = await tx.putawayTask.findUnique({
        where: { id },
        include: { product: true, receivingOrder: { select: { receivingNo: true } } },
      });
      if (!task) throw new NotFoundException('上架任务不存在');
      const alreadyDone = () => new BadRequestException('该上架任务已完成，不可重复操作');
      if (task.status === 'COMPLETED') throw alreadyDone();

      // PutawayDto checks the request shape as well; the checks are repeated in
      // this method because scripts call it without the ValidationPipe. For the
      // bin it matters more than usual: Prisma drops `undefined` from a filter,
      // so a missing value would match whichever Location row comes first.
      if (typeof body.locationId !== 'string' || !body.locationId.trim()) {
        throw new BadRequestException('库位不能为空');
      }

      // Accept either id or code for locationId param (mock used to)
      const location = await tx.location.findFirst({
        where: { OR: [{ id: body.locationId }, { code: body.locationId }] },
      });
      if (!location) throw new NotFoundException('库位不存在');
      if (location.warehouseId !== task.warehouseId) {
        throw new BadRequestException('库位与任务不属于同一仓库');
      }

      const qty = Number(body.qty);
      if (!Number.isInteger(qty) || qty < 1) {
        throw new BadRequestException('上架数量必须为正整数');
      }
      if (qty !== task.qty) {
        throw new BadRequestException(
          `上架数量必须等于任务数量 ${task.qty}（收到 ${qty}）。实物数量不符时，请按任务数量上架，再用库存调整登记差异`,
        );
      }

      // The status check above ran before any lock was held, so two submissions of
      // one task can both pass it. This conditional update is the real guard: the
      // second waits on the row lock, then matches nothing.
      const claimed = await tx.putawayTask.updateMany({
        where: { id, status: { not: 'COMPLETED' } },
        data: { locationId: location.id, status: 'COMPLETED' },
      });
      if (claimed.count === 0) throw alreadyDone();

      await tx.location.update({
        where: { id: location.id },
        data: { status: 'OCCUPIED' },
      });

      const existing = await tx.inventory.findFirst({
        where: {
          warehouseId: task.warehouseId,
          productId: task.productId,
          locationId: location.id,
        },
      });

      let stock;
      if (existing) {
        // Added in the database, not written as a total computed from the read
        // above: an allocation or adjustment that commits in between must survive.
        stock = await tx.inventory.update({
          where: { id: existing.id },
          data: {
            availableQty: { increment: qty },
            totalQty: { increment: qty },
          },
        });
      } else {
        const batchNo = `BATCH-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${task.id.slice(-4)}`;
        stock = await tx.inventory.create({
          data: {
            warehouseId: task.warehouseId,
            customerId: task.product.customerId,
            productId: task.productId,
            locationId: location.id,
            batchNo,
            availableQty: qty,
            totalQty: qty,
            inboundDate: new Date(),
          },
        });
      }

      // qtyBefore/qtyAfter track availableQty, as the ADJUST and FREEZE rows do.
      await this.invTx.record(
        {
          warehouseId: stock.warehouseId,
          customerId: stock.customerId,
          productId: stock.productId,
          locationId: stock.locationId,
          batchNo: stock.batchNo ?? undefined,
          type: 'PUTAWAY',
          qtyBefore: stock.availableQty - qty,
          qtyChange: qty,
          qtyAfter: stock.availableQty,
          refType: 'PUTAWAY_TASK',
          refId: task.id,
          refNo: task.taskNo,
          reason: `上架入库 收货单 ${task.receivingOrder.receivingNo}`,
          operatorId: actor.sub,
        },
        tx,
      );

      await this.opLog.log(
        {
          entityType: 'PUTAWAY_TASK', entityId: task.id, action: 'PUTAWAY',
          beforeData: { status: task.status, locationId: task.locationId },
          afterData: { status: 'COMPLETED', locationId: location.id, locationCode: location.code, qty },
          description: `上架任务 ${task.taskNo}：${task.product.sku} × ${qty} → ${location.code}`,
          operatorId: actor.sub,
        },
        tx,
      );

      return tx.putawayTask.findUniqueOrThrow({ where: { id } });
    });
  }
}
