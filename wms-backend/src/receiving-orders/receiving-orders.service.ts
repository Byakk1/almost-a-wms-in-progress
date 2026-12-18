import { Injectable, NotFoundException, BadRequestException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ExceptionStatus, ReceivingOrderStatus } from '@prisma/client';
import { assertTransition, RECEIVING_TRANSITIONS, statusLabel } from '../common/state-machine';
import { StaleStateException } from '../common/stale-state.exception';
import { OperationLogService } from '../common/operation-log.service';
import { dailyPrefix, nextDocNo, isUniqueViolation } from '../common/doc-no';
import { STORAGE_TYPES } from '../storage/storage-types';
import { assertWarehouseAccess, resolveScopedWarehouseForWrite, scopedWarehouseId } from '../common/warehouse-scope';
import { SerialsService } from '../serials/serials.service';

interface ListReceivingQuery {
  page?: number;
  pageSize?: number;
  status?: ReceivingOrderStatus;
  customerName?: string;
}

@Injectable()
export class ReceivingOrdersService {
  constructor(
    private prisma: PrismaService,
    private opLog: OperationLogService,
    @Optional() private readonly serials?: SerialsService,
  ) {}

  // ─── List ───────────────────────────────────────────────────────────

  async list(query: ListReceivingQuery) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);
    const wh = scopedWarehouseId();

    const where: any = {};
    if (wh) where.warehouseId = wh;
    if (query.status) where.status = query.status;
    if (query.customerName) {
      where.customer = { name: { contains: query.customerName, mode: 'insensitive' } };
    }

    const [rows, total] = await Promise.all([
      this.prisma.receivingOrder.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: { customer: true, items: { include: { product: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.receivingOrder.count({ where }),
    ]);

    const data = rows.map((r) => ({
      id: r.id,
      receivingNo: r.receivingNo,
      customerName: r.customer?.name ?? 'Unknown',
      trackingNo: r.trackingNo,
      expectedQuantity: r.expectedQuantity,
      actualQuantity: r.actualQuantity,
      status: r.status,
      operatorId: r.operatorId,
      remark: r.remark,
      storageType: r.storageType,
      createdAt: r.createdAt,
      itemCount: r.items.length,
    }));

    return { data, pagination: { page, pageSize, total } };
  }

  // ─── Create ─────────────────────────────────────────────────────────

  async create(body: {
    customerId: string;
    warehouseId: string;
    trackingNo?: string;
    expectedQuantity: number;
    storageType?: string;
    items?: Array<{ productId: string; expectedQty: number }>;
  }) {
    // The service line decides which storage rate the stock is billed at.
    const warehouseId = resolveScopedWarehouseForWrite(body.warehouseId)!;
    const storageType = body.storageType ?? 'DROPSHIP';
    if (!(STORAGE_TYPES as readonly string[]).includes(storageType)) {
      throw new BadRequestException(`仓储业务线无效，可选：${STORAGE_TYPES.join(' / ')}`);
    }

    if (body.items?.length) {
      const productIds = body.items.map((i) => i.productId);
      const uniqueIds = [...new Set(productIds)];
      if (uniqueIds.length !== productIds.length) {
        throw new BadRequestException('收货明细包含重复商品');
      }
      const products = await this.prisma.product.findMany({
        where: { id: { in: uniqueIds } },
        select: { id: true, customerId: true },
      });
      if (
        products.length !== uniqueIds.length ||
        products.some((p) => p.customerId !== body.customerId)
      ) {
        throw new BadRequestException('商品不存在或不属于该客户');
      }
    }

    // Per-day sequential receivingNo derived from the highest existing number for
    // today's prefix — delete-safe, unlike the old count()+1. The bounded retry
    // covers a concurrent clash on the receivingNo unique constraint.
    const prefix = dailyPrefix('IN');
    const MAX_TRIES = 5;

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      const last = await this.prisma.receivingOrder.findFirst({
        where: { receivingNo: { startsWith: prefix } },
        orderBy: { receivingNo: 'desc' },
        select: { receivingNo: true },
      });
      const receivingNo = nextDocNo(prefix, last?.receivingNo ?? null);

      try {
        const order = await this.prisma.receivingOrder.create({
          data: {
            receivingNo,
            customerId: body.customerId,
            warehouseId,
            trackingNo: body.trackingNo,
            expectedQuantity: body.expectedQuantity,
            storageType,
            status: 'PENDING',
            items: body.items
              ? {
                  create: body.items.map((i) => ({
                    productId: i.productId,
                    expectedQty: i.expectedQty,
                  })),
                }
              : undefined,
          },
          include: { items: true },
        });

        await this.opLog.log({
          entityType: 'RECEIVING_ORDER', entityId: order.id, action: 'CREATE',
          beforeData: {},
          afterData: {
            receivingNo, status: 'PENDING',
            expectedQuantity: order.expectedQuantity, itemCount: order.items.length,
          },
          description: `收货单 ${receivingNo} 创建`,
        });

        return order;
      } catch (e) {
        if (isUniqueViolation(e) && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    throw new BadRequestException('生成收货单号冲突，请重试');
  }

  // ─── Detail ─────────────────────────────────────────────────────────

  async detail(id: string) {
    const order = await this.prisma.receivingOrder.findUnique({
      where: { id },
      include: {
        customer: true,
        items: { include: { product: true } },
        putawayTasks: true,
      },
    });
    if (!order) throw new NotFoundException('收货单不存在');
    assertWarehouseAccess(order.warehouseId);
    return order;
  }

  // ─── Action: Arrive (到仓) ──────────────────────────────────────────

  async arrive(id: string) {
    const order = await this.findOrThrow(id);
    assertTransition(order.status, 'ARRIVED', RECEIVING_TRANSITIONS, '收货单');

    const updated = await this.prisma.receivingOrder.update({
      where: { id },
      data: { status: 'ARRIVED', arrivedAt: order.arrivedAt ?? new Date() },
    });

    await this.opLog.log({
      entityType: 'RECEIVING_ORDER', entityId: id, action: 'ARRIVE',
      beforeData: { status: order.status }, afterData: { status: 'ARRIVED' },
      description: `收货单 ${order.receivingNo} 到仓`,
    });

    return updated;
  }

  // ─── Action: Start Checking (开始验收) ──────────────────────────────

  async startChecking(id: string) {
    const order = await this.findOrThrow(id);
    assertTransition(order.status, 'CHECKING', RECEIVING_TRANSITIONS, '收货单');

    const updated = await this.prisma.receivingOrder.update({
      where: { id },
      data: { status: 'CHECKING' },
    });

    await this.opLog.log({
      entityType: 'RECEIVING_ORDER', entityId: id, action: 'CHECK',
      beforeData: { status: order.status }, afterData: { status: 'CHECKING' },
      description: `收货单 ${order.receivingNo} 开始验收`,
    });

    return updated;
  }

  // ─── Action: Receive / Scan (扫码收货) ──────────────────────────────

  async receive(
    id: string,
    body: { sku: string; qty: number; locationId?: string; serialNos?: string[]; allowOverReceipt?: boolean },
  ) {
    const qty = Number(body.qty);
    if (!Number.isInteger(qty) || qty < 1) {
      throw new BadRequestException('收货数量必须为正整数');
    }

    return this.prisma.$transaction(async (tx) => {
      const order = await tx.receivingOrder.findUnique({
        where: { id },
        include: { items: { include: { product: true } } },
      });
      if (!order) throw new NotFoundException('收货单不存在');
      assertWarehouseAccess(order.warehouseId);

      // Must be in CHECKING or RECEIVING to scan
      if (order.status !== 'CHECKING' && order.status !== 'RECEIVING') {
        throw new StaleStateException(
          `收货单当前状态为「${statusLabel(RECEIVING_TRANSITIONS, order.status)}」，无法扫码收货。请刷新页面。`,
        );
      }

      // Find matching item by SKU
      const item = order.items.find((i) => i.product.sku === body.sku);
      if (!item) throw new NotFoundException(`订单中不存在 SKU: ${body.sku}`);

      // Phase 2: Enforce SN scan when product.hasSerialNumber === true
      const serialNos = (body.serialNos ?? []).map((s) => s.trim()).filter(Boolean);
      if (item.product.hasSerialNumber) {
        if (serialNos.length !== qty) {
          throw new BadRequestException(
            `商品 ${item.product.sku} 开启了序列号管理，需录入 ${qty} 个唯一序列号（当前 ${serialNos.length} 个）`,
          );
        }
        if (this.serials) {
          await this.serials.registerReceivedSerialsInTx(tx, {
            warehouseId: order.warehouseId,
            customerId: order.customerId,
            productId: item.productId,
            receivingOrderId: order.id,
            locationId: body.locationId,
            serialNos,
          });
        }
      }

      let normalQty = qty;
      let overQty = 0;

      if (body.allowOverReceipt) {
        // P1-2: Flexible over-receipt quarantine mode — never reject an ocean container at the dock.
        // Expected units fill receivedQty; excess units split into overReceivedQty for quarantine putaway.
        const latestItem = (await tx.receivingItem.findUnique({ where: { id: item.id } })) ?? item;
        const remainingExpected = Math.max(0, latestItem.expectedQty - latestItem.receivedQty);
        normalQty = Math.min(qty, remainingExpected);
        overQty = qty - normalQty;

        if (overQty > 0) {
          await tx.receivingItem.update({
            where: { id: item.id },
            data: {
              ...(normalQty > 0 ? { receivedQty: { increment: normalQty } } : {}),
              overReceivedQty: { increment: overQty },
            },
          });
        } else {
          const itemClaimed = await tx.receivingItem.updateMany({
            where: { id: item.id, receivedQty: { lte: item.expectedQty - qty } },
            data: { receivedQty: { increment: qty } },
          });
          if (itemClaimed.count === 0) {
            const refreshed = (await tx.receivingItem.findUnique({ where: { id: item.id } })) ?? item;
            const rem = Math.max(0, refreshed.expectedQty - refreshed.receivedQty);
            normalQty = Math.min(qty, rem);
            overQty = qty - normalQty;
            await tx.receivingItem.update({
              where: { id: item.id },
              data: {
                ...(normalQty > 0 ? { receivedQty: { increment: normalQty } } : {}),
                ...(overQty > 0 ? { overReceivedQty: { increment: overQty } } : {}),
              },
            });
          }
        }
      } else {
        // Atomic bounded increment prevents concurrent over-receipt under READ COMMITTED.
        const itemClaimed = await tx.receivingItem.updateMany({
          where: { id: item.id, receivedQty: { lte: item.expectedQty - qty } },
          data: { receivedQty: { increment: qty } },
        });
        if (itemClaimed.count === 0) {
          const latestItem = await tx.receivingItem.findUnique({ where: { id: item.id } });
          const curReceived = latestItem?.receivedQty ?? item.receivedQty;
          throw new BadRequestException(
            `收货数量超出预期：已收 ${curReceived}，本次 ${qty}，预期 ${item.expectedQty}`,
          );
        }
      }

      // Conditional status claim guarantees we never advance a receipt that was already completed concurrently.
      const orderClaimed = await tx.receivingOrder.updateMany({
        where: { id, status: { in: ['CHECKING', 'RECEIVING'] } },
        data: {
          actualQuantity: { increment: qty },
          status: 'RECEIVING',
        },
      });
      if (orderClaimed.count === 0) {
        const latestOrder = await tx.receivingOrder.findUnique({ where: { id } });
        throw new StaleStateException(
          `收货单当前状态为「${statusLabel(RECEIVING_TRANSITIONS, latestOrder?.status ?? order.status)}」，无法扫码收货。请刷新页面。`,
        );
      }

      const [updatedItem, updatedOrder] = await Promise.all([
        tx.receivingItem.findUniqueOrThrow({ where: { id: item.id } }),
        tx.receivingOrder.findUniqueOrThrow({ where: { id } }),
      ]);
      const prevActualQty = updatedOrder.actualQuantity - qty;

      // Audit log
      await this.opLog.log({
        entityType: 'RECEIVING_ORDER', entityId: id, action: 'RECEIVE',
        beforeData: { actualQuantity: prevActualQty, status: order.status },
        afterData: {
          actualQuantity: updatedOrder.actualQuantity,
          status: 'RECEIVING',
          ...(overQty > 0 ? { overScannedQty: overQty, overReceivedQty: updatedItem.overReceivedQty ?? 0 } : {}),
        },
        description:
          overQty > 0
            ? `收货单 ${order.receivingNo} 柔性超收扫码 SKU:${body.sku} x${qty}（正常 ${normalQty}，超收暂存 ${overQty}）`
            : `收货单 ${order.receivingNo} 扫码收货 SKU:${body.sku} x${qty}`,
      }, tx);

      return {
        receivingNo: order.receivingNo,
        scannedSku: body.sku,
        scannedQty: qty,
        newReceivedQty: updatedItem.receivedQty,
        overReceivedQty: updatedItem.overReceivedQty ?? 0,
        overScannedQty: overQty,
        orderActualQty: updatedOrder.actualQuantity,
        locationId: body.locationId,
      };
    });
  }

  // ─── Action: Complete (完成收货) ────────────────────────────────────

  async complete(id: string) {
    // taskNo is generated inside the transaction, so a unique-constraint clash can
    // only be recovered by re-running the whole transaction — a retry *inside* it
    // would hit an already-aborted transaction. Same shape as BoxesService.create.
    const MAX_TRIES = 5;

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const order = await tx.receivingOrder.findUnique({
            where: { id },
            select: {
              id: true,
              receivingNo: true,
              warehouseId: true,
              customerId: true,
              storageType: true,
              status: true,
            },
          });
          if (!order) throw new NotFoundException('收货单不存在');
          assertWarehouseAccess(order.warehouseId);
          assertTransition(order.status, 'COMPLETED', RECEIVING_TRANSITIONS, '收货单');

          // Conditional status claim acquires the row lock before generating putaway tasks.
          const claimed = await tx.receivingOrder.updateMany({
            where: { id, status: 'RECEIVING' },
            data: { status: 'COMPLETED' },
          });
          if (claimed.count === 0) {
            const latest = await tx.receivingOrder.findUnique({ where: { id }, select: { status: true } });
            throw new StaleStateException(
              `收货单当前状态为「${statusLabel(RECEIVING_TRANSITIONS, latest?.status ?? order.status)}」，无法执行此操作。请刷新页面。`,
            );
          }

          // Re-read items AFTER acquiring the order row lock so no concurrent receive() is missed.
          const items = await tx.receivingItem.findMany({
            where: { receivingOrderId: id },
            include: { product: true },
          });

          // Per-day sequential taskNo from the highest existing number for today's
          // prefix (delete-safe), read once and then advanced per task.
          const prefix = dailyPrefix('PT');
          const lastTask = await tx.putawayTask.findFirst({
            where: { taskNo: { startsWith: prefix } },
            orderBy: { taskNo: 'desc' },
            select: { taskNo: true },
          });
          let lastNo = lastTask?.taskNo ?? null;

          // Auto-generate putaway tasks for each received item (and quarantine tasks for flexible over-receipts)
          const putawayTasks: any[] = [];
          const createdExceptionCases: Array<{
            id: string;
            caseNo: string;
            type: string;
            severity: string;
            title: string;
          }> = [];
          const now = new Date();
          const hasExceptionDelegate = typeof (tx as any).exceptionCase?.create === 'function';
          let excPrefix: string | null = null;
          let lastExcNo: string | null = null;

          const createExceptionInTx = async (payload: {
            type: string;
            severity: string;
            title: string;
            description: string;
            productId: string;
          }) => {
            if (!hasExceptionDelegate) return;
            if (excPrefix === null) {
              if (typeof (tx as any).$executeRaw === 'function') {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('exception_case_no'))`;
              }
              excPrefix = dailyPrefix('EXC', now);
              const latestExc =
                typeof (tx as any).exceptionCase?.findFirst === 'function'
                  ? await tx.exceptionCase.findFirst({
                      where: { caseNo: { startsWith: excPrefix } },
                      orderBy: { caseNo: 'desc' },
                      select: { caseNo: true },
                    })
                  : null;
              lastExcNo = latestExc?.caseNo ?? null;
            }
            const caseNo = nextDocNo(excPrefix, lastExcNo);
            lastExcNo = caseNo;
            const created = await tx.exceptionCase.create({
              data: {
                caseNo,
                entityType: 'RECEIVING_ORDER',
                entityId: order.id,
                entityNo: order.receivingNo,
                type: payload.type,
                severity: payload.severity,
                title: payload.title,
                description: payload.description,
                status: ExceptionStatus.OPEN,
                warehouseId: order.warehouseId,
                customerId: order.customerId,
                productId: payload.productId,
              },
            });
            createdExceptionCases.push({
              id: created.id,
              caseNo: created.caseNo,
              type: created.type,
              severity: created.severity,
              title: created.title,
            });
          };

          for (const item of items) {
            if (item.receivedQty > 0) {
              const taskNo = nextDocNo(prefix, lastNo, 3);
              lastNo = taskNo;

              const task = await tx.putawayTask.create({
                data: {
                  taskNo,
                  receivingOrderId: order.id,
                  sourceType: 'RECEIVING',
                  storageType: order.storageType ?? 'DROPSHIP',
                  productId: item.productId,
                  warehouseId: order.warehouseId,
                  qty: item.receivedQty,
                  status: 'PENDING',
                },
              });
              putawayTasks.push(task);
            }

            const overQty = Number((item as any).overReceivedQty ?? 0);
            if (overQty > 0) {
              const taskNo = nextDocNo(prefix, lastNo, 3);
              lastNo = taskNo;

              const quarantineTask = await tx.putawayTask.create({
                data: {
                  taskNo,
                  receivingOrderId: order.id,
                  sourceType: 'OVER_RECEIPT_QUARANTINE',
                  storageType: order.storageType ?? 'DROPSHIP',
                  productId: item.productId,
                  warehouseId: order.warehouseId,
                  qty: overQty,
                  status: 'PENDING',
                },
              });
              putawayTasks.push(quarantineTask);

              await createExceptionInTx({
                type: 'QUANTITY_MISMATCH',
                severity: 'MEDIUM',
                title: `收货柔性超收暂存 ${order.receivingNo}（${item.product?.sku ?? item.productId} +${overQty}）`,
                description: `收货单 ${order.receivingNo} 预报 ${item.expectedQty}，正常实收 ${item.receivedQty}，柔性超收暂存 ${overQty} 件（已生成待检暂存上架任务 ${taskNo}），请通知货主确认补单或退运。`,
                productId: item.productId,
              });
            }

            if (item.receivedQty < item.expectedQty) {
              const shortQty = item.expectedQty - item.receivedQty;
              await createExceptionInTx({
                type: 'MISSING_ITEM',
                severity: 'HIGH',
                title: `收货少收索赔 ${order.receivingNo}（${item.product?.sku ?? item.productId} -${shortQty}）`,
                description: `收货单 ${order.receivingNo} 预报 ${item.expectedQty}，实收 ${item.receivedQty}，短缺 ${shortQty} 件。已自动立案供客服/货主向头程物流或供应商核查索赔。`,
                productId: item.productId,
              });
            }
          }

          // Move to PUTAWAY_PENDING and stamp immutable completedAt for billing
          const updatedOrder = await tx.receivingOrder.update({
            where: { id },
            data: { status: 'PUTAWAY_PENDING', completedAt: now },
          });

          // Audit log
          await this.opLog.log({
            entityType: 'RECEIVING_ORDER', entityId: id, action: 'COMPLETE',
            beforeData: { status: order.status },
            afterData: {
              status: 'PUTAWAY_PENDING',
              putawayTaskCount: putawayTasks.length,
              exceptionCaseCount: createdExceptionCases.length,
            },
            description:
              createdExceptionCases.length > 0
                ? `收货单 ${order.receivingNo} 完成收货，生成 ${putawayTasks.length} 个上架任务，并自动立案 ${createdExceptionCases.length} 个差异异常工单`
                : `收货单 ${order.receivingNo} 完成收货，生成 ${putawayTasks.length} 个上架任务`,
          }, tx);

          return {
            receivingOrder: updatedOrder,
            createdPutawayTasks: putawayTasks,
            createdExceptionCases,
          };
        });
      } catch (e) {
        if (isUniqueViolation(e) && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    throw new BadRequestException('生成上架任务号冲突，请重试');
  }

  // ─── Action: Mark Exception (异常) ─────────────────────────────────

  async markException(id: string, body: { reason: string }) {
    const order = await this.findOrThrow(id);
    assertTransition(order.status, 'EXCEPTION', RECEIVING_TRANSITIONS, '收货单');

    const updated = await this.prisma.receivingOrder.update({
      where: { id },
      data: { status: 'EXCEPTION', remark: body.reason },
    });

    await this.opLog.log({
      entityType: 'RECEIVING_ORDER', entityId: id, action: 'EXCEPTION',
      beforeData: { status: order.status },
      afterData: { status: 'EXCEPTION', reason: body.reason },
      description: `收货单 ${order.receivingNo} 标记异常：${body.reason}`,
    });

    return updated;
  }

  // ─── Action: Close Exception (关闭异常) ─────────────────────────────

  async closeException(id: string) {
    const order = await this.findOrThrow(id);
    assertTransition(order.status, 'EXCEPTION_CLOSED', RECEIVING_TRANSITIONS, '收货单');

    const updated = await this.prisma.receivingOrder.update({
      where: { id },
      data: { status: 'EXCEPTION_CLOSED' },
    });

    await this.opLog.log({
      entityType: 'RECEIVING_ORDER', entityId: id, action: 'CLOSE_EXCEPTION',
      beforeData: { status: order.status },
      afterData: { status: 'EXCEPTION_CLOSED' },
      description: `收货单 ${order.receivingNo} 关闭异常`,
    });

    return updated;
  }

  // ─── Helper ─────────────────────────────────────────────────────────

  private async findOrThrow(id: string) {
    const order = await this.prisma.receivingOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('收货单不存在');
    assertWarehouseAccess(order.warehouseId);
    return order;
  }
}