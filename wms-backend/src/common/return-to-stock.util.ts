import { BadRequestException } from '@nestjs/common';
import { dailyPrefix, nextDocNo } from './doc-no';
import { releaseLocationIfEmpty } from './location-status.util';
import type { InventoryTransactionService } from './inventory-transaction.service';
import type { OperationLogService } from './operation-log.service';

const POST_PICK_ORDER_STATUSES = new Set(['PICKED', 'PACKING', 'PACKED']);

export interface ReleaseOrderResult {
  unfrozenQty: number;
  returnToStockQty: number;
  createdPutawayTasks: Array<{ id: string; taskNo: string; productId: string; qty: number }>;
  voidedBoxes: number;
}

/**
 * Shared release & return-to-stock handler for outbound cancellation, pre-ship
 * exceptions, and order interception completion.
 *
 * - Stock NOT yet physically picked off the shelf (ALLOCATED / WAVE_ASSIGNED /
 *   unpicked qty during PICKING): unfreezes frozenQty -> availableQty in place.
 * - Stock ALREADY physically picked or packed (pickedQty > 0 or PICKED /
 *   PACKING / PACKED): deducts frozenQty & totalQty from the original bin
 *   (releasing the bin to EMPTY if depleted) and spawns a RETURN_TO_STOCK
 *   PutawayTask preserving storageType, inboundDate, and batchNo. Stock only
 *   becomes available again once physically shelved via PutawayTasksService.
 * - Voids unshipped Box rows (PENDING / MEASURED) attached to the order so no
 *   orphan or duplicate boxes survive cancel/retry.
 */
export async function releaseOrderAllocations(
  tx: any,
  invTx: InventoryTransactionService,
  opLog: OperationLogService | undefined,
  params: {
    order: { id: string; orderNo: string; warehouseId: string; status: string };
    refType: 'OUTBOUND_ORDER' | 'ORDER_INTERCEPT';
    refId: string;
    refNo: string;
    unfreezeReason: string;
    returnReason: string;
    operatorId?: string;
  },
): Promise<ReleaseOrderResult> {
  const { order, refType, refId, refNo, unfreezeReason, returnReason, operatorId } = params;

  const items = await tx.outboundItem.findMany({
    where: { outboundOrderId: order.id },
    include: { allocations: true },
  });

  const isPostPickOrder = POST_PICK_ORDER_STATUSES.has(order.status);
  let unfrozenQty = 0;
  let returnToStockQty = 0;
  const createdPutawayTasks: Array<{ id: string; taskNo: string; productId: string; qty: number }> = [];

  for (const item of items) {
    const pickedTotal = isPostPickOrder
      ? Number(item.requiredQty ?? 0)
      : Math.max(0, Number(item.pickedQty ?? 0));
    let remainingPicked = pickedTotal;

    for (const alloc of item.allocations ?? []) {
      const allocQty = Number(alloc.qty ?? 0);
      if (allocQty <= 0) {
        await tx.outboundAllocation.delete({ where: { id: alloc.id } });
        continue;
      }

      const returnQty = Math.min(allocQty, remainingPicked);
      const unfreezeQty = allocQty - returnQty;
      remainingPicked -= returnQty;

      if (unfreezeQty > 0) {
        const released = await tx.inventory.updateMany({
          where: { id: alloc.inventoryId, frozenQty: { gte: unfreezeQty } },
          data: {
            frozenQty: { decrement: unfreezeQty },
            availableQty: { increment: unfreezeQty },
          },
        });
        if (released.count > 0) {
          const postInv = await tx.inventory.findUniqueOrThrow({ where: { id: alloc.inventoryId } });
          await invTx.record(
            {
              warehouseId: postInv.warehouseId,
              customerId: postInv.customerId,
              productId: postInv.productId,
              locationId: postInv.locationId,
              batchNo: postInv.batchNo ?? undefined,
              type: 'UNFREEZE',
              qtyBefore: postInv.availableQty - unfreezeQty,
              qtyChange: unfreezeQty,
              qtyAfter: postInv.availableQty,
              refType,
              refId,
              refNo,
              reason: unfreezeReason,
              operatorId,
            },
            tx,
          );
          unfrozenQty += unfreezeQty;
        }
      }

      if (returnQty > 0) {
        const deducted = await tx.inventory.updateMany({
          where: {
            id: alloc.inventoryId,
            frozenQty: { gte: returnQty },
            totalQty: { gte: returnQty },
          },
          data: {
            frozenQty: { decrement: returnQty },
            totalQty: { decrement: returnQty },
          },
        });
        if (deducted.count === 0) {
          throw new BadRequestException(
            `回库库存扣减失败（allocation ${alloc.id} 冻结数量不足）`,
          );
        }
        const postInv = await tx.inventory.findUniqueOrThrow({ where: { id: alloc.inventoryId } });

        await invTx.record(
          {
            warehouseId: postInv.warehouseId,
            customerId: postInv.customerId,
            inventoryId: postInv.id,
            productId: postInv.productId,
            locationId: postInv.locationId,
            batchNo: postInv.batchNo ?? undefined,
            type: 'TRANSFER',
            qtyBefore: postInv.totalQty + returnQty,
            qtyChange: -returnQty,
            qtyAfter: postInv.totalQty,
            refType,
            refId,
            refNo,
            reason: returnReason,
            operatorId,
          },
          tx,
        );

        await releaseLocationIfEmpty(tx, postInv.locationId);

        if (typeof tx.$executeRaw === 'function') {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('putaway_task_no'))`;
        }
        const prefix = dailyPrefix('PTR');
        const lastTask = await tx.putawayTask.findFirst({
          where: { taskNo: { startsWith: prefix } },
          orderBy: { taskNo: 'desc' },
          select: { taskNo: true },
        });
        const taskNo = nextDocNo(prefix, lastTask?.taskNo ?? null);

        const task = await tx.putawayTask.create({
          data: {
            taskNo,
            receivingOrderId: null,
            outboundOrderId: order.id,
            sourceType: 'RETURN_TO_STOCK',
            storageType: postInv.storageType ?? null,
            originInboundDate: postInv.inboundDate ?? null,
            originBatchNo: postInv.batchNo ?? null,
            expiryDate: postInv.expiryDate ?? null,
            productId: item.productId,
            warehouseId: order.warehouseId,
            locationId: null,
            qty: returnQty,
            status: 'PENDING',
          },
        });

        createdPutawayTasks.push({
          id: task.id,
          taskNo: task.taskNo,
          productId: item.productId,
          qty: returnQty,
        });

        await opLog?.log(
          {
            entityType: 'PUTAWAY_TASK',
            entityId: task.id,
            action: 'CREATE_RETURN_TO_STOCK',
            afterData: {
              taskNo: task.taskNo,
              sourceType: 'RETURN_TO_STOCK',
              outboundOrderId: order.id,
              orderNo: order.orderNo,
              productId: item.productId,
              qty: returnQty,
            },
            description: `出库单 ${order.orderNo} 已下架商品生成回库上架任务 ${task.taskNo}（数量 ${returnQty}）`,
            operatorId,
          },
          tx,
        );

        returnToStockQty += returnQty;
      }

      await tx.outboundAllocation.delete({ where: { id: alloc.id } });
    }
  }

  let voidedBoxes = 0;
  if (typeof tx?.box?.deleteMany === 'function') {
    const deleted = await tx.box.deleteMany({
      where: {
        outboundOrderId: order.id,
        status: { in: ['PENDING', 'MEASURED'] },
      },
    });
    voidedBoxes = Number(deleted?.count ?? 0);
    if (voidedBoxes > 0) {
      await opLog?.log(
        {
          entityType: 'OUTBOUND_ORDER',
          entityId: order.id,
          action: 'VOID_BOXES',
          afterData: { voidedBoxes },
          description: `出库单 ${order.orderNo} 释放/取消作废 ${voidedBoxes} 个未签出包裹箱`,
          operatorId,
        },
        tx,
      );
    }
  }

  return {
    unfrozenQty,
    returnToStockQty,
    createdPutawayTasks,
    voidedBoxes,
  };
}
