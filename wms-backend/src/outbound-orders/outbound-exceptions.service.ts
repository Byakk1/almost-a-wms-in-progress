import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OutboundOrderStatus } from '@prisma/client';
import { assertTransition, OUTBOUND_TRANSITIONS, statusLabel } from '../common/state-machine';
import { StaleStateException } from '../common/stale-state.exception';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import { assertWarehouseAccess, scopedWarehouseId } from '../common/warehouse-scope';
import { releaseLocationIfEmpty } from '../common/location-status.util';
import { releaseOrderAllocations } from '../common/return-to-stock.util';
import { releaseOrderFundsHoldInTx } from '../common/wallet-hold.util';
import { SerialsService } from '../serials/serials.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { ResolveExceptionDto } from './dto/resolve-exception.dto';
import type { Actor } from '../users/users.service';

const ORDER_CANCEL_ROLES = ['SUPER_ADMIN', 'WAREHOUSE_ADMIN'];

@Injectable()
export class OutboundExceptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly invTx: InventoryTransactionService,
    @Optional() private readonly serials?: SerialsService,
    @Optional() private readonly integrations?: IntegrationsService,
  ) {}

  async markException(
    id: string,
    body: { type: string; reason?: string; locationCode?: string; inventoryId?: string },
  ) {
    // exceptionNo is generated inside the transaction, so a unique-constraint clash
    // is only recoverable by re-running the whole transaction.
    const MAX_TRIES = 5;

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const order = await tx.outboundOrder.findUnique({ where: { id } });
          if (!order) throw new NotFoundException('出库单不存在');
          assertWarehouseAccess(order.warehouseId);
          assertTransition(order.status, 'EXCEPTION', OUTBOUND_TRANSITIONS, '出库单');

          const stage = order.status === 'SHIPPED' ? 'POST_SHIP' : 'PRE_SHIP';
          const reasonText = body.reason?.trim() || body.type || null;

          const claimed = await tx.outboundOrder.updateMany({
            where: {
              id,
              status: { in: ['PENDING', 'ALLOCATED', 'WAVE_ASSIGNED', 'PICKING', 'PICKED', 'PACKING', 'PACKED', 'SHIPPED'] },
            },
            data: { status: 'EXCEPTION', exceptionReason: reasonText },
          });
          if (claimed.count === 0) {
            const latest = await tx.outboundOrder.findUnique({ where: { id }, select: { status: true } });
            if (!latest) throw new NotFoundException('出库单不存在');
            throw new StaleStateException(
              `出库单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, latest.status)}」，无法执行此操作。请刷新页面。`,
            );
          }

          // Collect allocated inventory rows BEFORE releasing allocations if this is a SHORT_PICK,
          // so we can freeze the suspect bin(s) and trigger a SPOT cycle count.
          const isShortPick = stage === 'PRE_SHIP' && body.type?.trim().toUpperCase() === 'SHORT_PICK';
          const shortPickInventoryIds = new Set<string>();
          if (isShortPick) {
            const itemsWithAllocs = await tx.outboundItem.findMany({
              where: { outboundOrderId: id },
              include: {
                allocations: {
                  include: {
                    inventory: { include: { location: { select: { code: true } } } },
                  },
                },
              },
            });
            const targetLoc = body.locationCode?.trim().toUpperCase();
            const targetInvId = body.inventoryId?.trim();
            for (const item of itemsWithAllocs) {
              const isUnpicked = (item.pickedQty ?? 0) < item.requiredQty;
              for (const alloc of item.allocations ?? []) {
                if (targetInvId) {
                  if (alloc.inventoryId === targetInvId) shortPickInventoryIds.add(alloc.inventoryId);
                } else if (targetLoc) {
                  const locCode = alloc.inventory?.location?.code?.toUpperCase();
                  if (locCode === targetLoc) shortPickInventoryIds.add(alloc.inventoryId);
                } else if (isUnpicked || item.pickedQty === 0) {
                  shortPickInventoryIds.add(alloc.inventoryId);
                }
              }
            }
          }

          let releaseRes = {
            unfrozenQty: 0,
            returnToStockQty: 0,
            createdPutawayTasks: [] as Array<{ id: string; taskNo: string; productId: string; qty: number }>,
            voidedBoxes: 0,
          };
          if (stage === 'PRE_SHIP') {
            // Remove any wave membership (updating orderCount) & release reservations
            // (unpicked unfreezes in place; picked/packed creates RETURN_TO_STOCK putaway tasks).
            const memberships = await tx.waveOrder.findMany({ where: { outboundOrderId: id } });
            if (memberships.length) {
              await tx.waveOrder.deleteMany({ where: { outboundOrderId: id } });
              await tx.wave.updateMany({
                where: { id: { in: memberships.map((m: { waveId: string }) => m.waveId) } },
                data: { orderCount: { decrement: 1 } },
              });
            }
            releaseRes = await this.releaseAllocations(tx, order);
            await releaseOrderFundsHoldInTx(tx, this.opLog, {
              orderId: order.id,
              orderNo: order.orderNo,
              customerId: order.customerId,
              reason: `发运前异常 ${body.type}`,
            });
          }

          // Per-day sequential exceptionNo from the highest existing number for
          // today's prefix — delete-safe, unlike the old count()+1.
          const prefix = dailyPrefix('EX');
          const last = await tx.outboundException.findFirst({
            where: { exceptionNo: { startsWith: prefix } },
            orderBy: { exceptionNo: 'desc' },
            select: { exceptionNo: true },
          });
          const exceptionNo = nextDocNo(prefix, last?.exceptionNo ?? null);

          await tx.outboundException.create({
            data: {
              exceptionNo,
              outboundOrderId: id,
              type: body.type,
              stage,
              reason: body.reason,
              status: 'OPEN',
            },
          });

          // P1 #2: On SHORT_PICK, freeze suspect bin inventory so retry allocates from another bin,
          // and auto-create a SPOT StockCount so the short bin is reconciled before unfreezing.
          const frozenInventoryIds = [...shortPickInventoryIds];
          let triggeredStockCountNo: string | null = null;
          if (isShortPick && frozenInventoryIds.length > 0) {
            await tx.inventory.updateMany({
              where: { id: { in: frozenInventoryIds } },
              data: { inventoryStatus: 'FROZEN', freezeReason: 'SHORT_PICK' },
            });

            if (typeof tx.stockCount?.create === 'function') {
              const frozenRows = await tx.inventory.findMany({
                where: { id: { in: frozenInventoryIds } },
                select: {
                  id: true,
                  locationId: true,
                  productId: true,
                  customerId: true,
                  batchNo: true,
                  totalQty: true,
                },
              });
              if (frozenRows.length > 0) {
                if (typeof tx.$executeRaw === 'function') {
                  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('stock_count_no'))`;
                }
                const scPrefix = dailyPrefix('SC');
                const lastSc = await tx.stockCount.findFirst({
                  where: { countNo: { startsWith: scPrefix } },
                  orderBy: { countNo: 'desc' },
                  select: { countNo: true },
                });
                const countNo = nextDocNo(scPrefix, lastSc?.countNo ?? null);
                const createdSc = await tx.stockCount.create({
                  data: {
                    countNo,
                    warehouseId: order.warehouseId,
                    type: 'SPOT',
                    blind: true,
                    isOpening: false,
                    status: 'DRAFT',
                    scopeNote: `短拣异常自动触发：${order.orderNo} / ${exceptionNo}`,
                    remark: body.reason?.trim() || '短拣冻结库位抽盘',
                    lines: {
                      create: frozenRows.map((inv) => ({
                        inventoryId: inv.id,
                        locationId: inv.locationId,
                        productId: inv.productId,
                        customerId: inv.customerId,
                        batchNo: inv.batchNo ?? null,
                        snapshotQty: inv.totalQty,
                        status: 'PENDING',
                      })),
                    },
                  },
                });
                triggeredStockCountNo = createdSc.countNo;
                await this.opLog.log(
                  {
                    entityType: 'STOCK_COUNT',
                    entityId: createdSc.id,
                    action: 'CREATE',
                    afterData: {
                      countNo: createdSc.countNo,
                      type: 'SPOT',
                      triggerExceptionNo: exceptionNo,
                      orderNo: order.orderNo,
                      frozenInventoryIds,
                    },
                    description: `短拣异常 ${exceptionNo} 自动冻结库位库存并生成抽盘单 ${createdSc.countNo}`,
                  },
                  tx,
                );
              }
            }
          }

          const updated = await tx.outboundOrder.findUniqueOrThrow({ where: { id } });

          await this.opLog.log(
            {
              entityType: 'OUTBOUND_ORDER', entityId: id, action: 'EXCEPTION',
              beforeData: { status: order.status },
              afterData: {
                status: 'EXCEPTION',
                stage,
                exceptionNo,
                type: body.type,
                reason: body.reason ?? null,
                frozenInventoryIds,
                triggeredStockCountNo,
                returnToStockQty: releaseRes.returnToStockQty,
                createdPutawayTasks: releaseRes.createdPutawayTasks.map((t) => t.taskNo),
              },
              description: `出库单 ${order.orderNo} 标记${stage === 'POST_SHIP' ? '发运后' : ''}异常 ${exceptionNo}（${body.type}${body.reason ? `：${body.reason}` : ''}）`,
            },
            tx,
          );

          if (this.integrations) {
            await this.integrations.enqueueEvent(
              {
                eventType: 'ORDER_EXCEPTION',
                entityType: 'OUTBOUND_ORDER',
                entityId: id,
                warehouseId: order.warehouseId,
                customerId: order.customerId,
                payload: {
                  orderNo: order.orderNo,
                  exceptionNo,
                  stage,
                  type: body.type,
                  reason: body.reason ?? null,
                },
              },
              tx,
            );
          }

          return {
            ...updated,
            frozenInventoryIds,
            triggeredStockCountNo,
            createdPutawayTasks: releaseRes.createdPutawayTasks,
          };
        });
      } catch (e) {
        if (isUniqueViolation(e) && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    throw new BadRequestException('生成异常单号冲突，请重试');
  }

  // ─── Action: Cancel (取消) ──────────────────────────────────────────

  async cancel(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({ where: { id } });
      if (!order) throw new NotFoundException('出库单不存在');
      assertWarehouseAccess(order.warehouseId);
      if (order.shippedAt) {
        throw new BadRequestException('已发运出库单不可取消，请通过发运后异常处理（恢复在途/理赔结案/转退货）');
      }
      const postShipEx = await tx.outboundException.findFirst({
        where: { outboundOrderId: id, stage: 'POST_SHIP' },
        select: { id: true },
      });
      if (postShipEx) {
        throw new BadRequestException('存在发运后异常的出库单不可直接取消，请在异常管理中处理');
      }
      assertTransition(order.status, 'CANCELLED', OUTBOUND_TRANSITIONS, '出库单');

      const claimed = await tx.outboundOrder.updateMany({
        where: { id, shippedAt: null, status: { in: ['PENDING', 'ON_HOLD_FUNDS', 'ON_HOLD_PRICING', 'ALLOCATED', 'WAVE_ASSIGNED', 'EXCEPTION'] } },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      });
      if (claimed.count === 0) {
        const latest = await tx.outboundOrder.findUnique({ where: { id }, select: { status: true } });
        if (!latest) throw new NotFoundException('出库单不存在');
        throw new StaleStateException(
          `出库单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, latest.status)}」，无法执行此操作。请刷新页面。`,
        );
      }

      // Remove any wave link (updating orderCount) so wave release/cancel never deadlocks on a CANCELLED member.
      const memberships = await tx.waveOrder.findMany({ where: { outboundOrderId: id } });
      if (memberships.length) {
        await tx.waveOrder.deleteMany({ where: { outboundOrderId: id } });
        await tx.wave.updateMany({
          where: { id: { in: memberships.map((m: { waveId: string }) => m.waveId) } },
          data: { orderCount: { decrement: 1 } },
        });
      }

      // Release any reservations back to available stock and release wallet freeze.
      await this.releaseAllocations(tx, order);
      await releaseOrderFundsHoldInTx(tx, this.opLog, {
        orderId: order.id,
        orderNo: order.orderNo,
        customerId: order.customerId,
        reason: '出库单取消',
      });
      if (this.serials) {
        await this.serials.releaseOrderSerialsInTx(tx, id);
      }

      const updated = await tx.outboundOrder.findUniqueOrThrow({ where: { id } });

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'CANCEL',
          beforeData: { status: order.status }, afterData: { status: 'CANCELLED' },
          description: `出库单 ${order.orderNo} 已取消`,
        },
        tx,
      );

      if (this.integrations) {
        await this.integrations.enqueueEvent(
          {
            eventType: 'ORDER_CANCELLED',
            entityType: 'OUTBOUND_ORDER',
            entityId: id,
            warehouseId: order.warehouseId,
            customerId: order.customerId,
            payload: {
              orderNo: order.orderNo,
              customerRef: order.customerRef ?? null,
              previousStatus: order.status,
            },
          },
          tx,
        );
      }

      return updated;
    });
  }

  // ─── Queries ────────────────────────────────────────────────────────

  async pickingLists() {
    const wh = scopedWarehouseId();
    const orders = await this.prisma.outboundOrder.findMany({
      where: {
        status: { in: ['ALLOCATED', 'WAVE_ASSIGNED', 'PICKING'] },
        ...(wh ? { warehouseId: wh } : {}),
      },
      include: { customer: true, items: true },
      orderBy: { createdAt: 'desc' },
    });

    return orders.map((o) => ({
      id: `PL-${o.id}`,
      orderId: o.id,
      orderNo: o.orderNo,
      customerName: o.customer?.name || 'Unknown',
      status: o.status,
      lineCount: o.items.length,
      createdAt: o.createdAt,
    }));
  }

  async exceptions() {
    const wh = scopedWarehouseId();
    const exceptions = await this.prisma.outboundException.findMany({
      where: wh ? { outboundOrder: { warehouseId: wh } } : undefined,
      include: { outboundOrder: true },
      orderBy: { createdAt: 'desc' },
    });

    return exceptions.map((ex) => ({
      id: ex.id,
      exceptionNo: ex.exceptionNo,
      outboundOrderId: ex.outboundOrderId,
      orderNo: ex.outboundOrder?.orderNo ?? null,
      carrier: ex.outboundOrder?.carrier ?? null,
      trackingNo: ex.outboundOrder?.trackingNo ?? null,
      type: ex.type,
      stage: ex.stage,
      reason: ex.reason,
      status: ex.status,
      resolutionAction: ex.resolutionAction,
      resolution: ex.resolution,
      resolvedAt: ex.resolvedAt,
      resolvedBy: ex.resolvedBy,
      claimAmount: ex.claimAmount !== null && ex.claimAmount !== undefined ? Number(ex.claimAmount) : null,
      createdAt: ex.createdAt,
    }));
  }

  /**
   * Handle an outbound exception: close it AND decide the order's fate in one step.
   *
   * PRE_SHIP:
   *   RETRY  → order back to PENDING with pick/pack progress & measurements reset
   *   CANCEL → order CANCELLED (admins only)
   * POST_SHIP (P1-05):
   *   RESUME_SHIPPED → order back to SHIPPED
   *   CLAIM_CLOSED   → order SIGNED with optional claimAmount (admins only)
   *   CREATE_RETURN  → creates a linked ReturnOrder (EXPECTED) and marks order SIGNED
   */
  async resolveException(
    exceptionId: string,
    body: ResolveExceptionDto,
    actor: { role: string; sub?: string; email?: string },
  ) {
    const action = body?.action;
    if (!['RETRY', 'CANCEL', 'RESUME_SHIPPED', 'CLAIM_CLOSED', 'CREATE_RETURN'].includes(action)) {
      throw new BadRequestException('请选择有效的处理方式');
    }
    if (action === 'CANCEL' && !ORDER_CANCEL_ROLES.includes(actor.role)) {
      throw new ForbiddenException('只有仓库管理员可以取消订单，请选择重试或联系管理员');
    }
    if (action === 'CLAIM_CLOSED' && !ORDER_CANCEL_ROLES.includes(actor.role)) {
      throw new ForbiddenException('只有仓库管理员可以执行理赔结案');
    }
    const resolution = body.resolution?.trim() || null;
    const claimAmount =
      action === 'CLAIM_CLOSED' && body.claimAmount !== undefined && body.claimAmount !== null
        ? Number(body.claimAmount)
        : null;
    if (claimAmount !== null && (!Number.isFinite(claimAmount) || claimAmount < 0)) {
      throw new BadRequestException('理赔金额不能为负数');
    }

    const MAX_TRIES = 5;
    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const ex = await tx.outboundException.findUnique({
            where: { id: exceptionId },
            include: { outboundOrder: { include: { items: true } } },
          });
          if (!ex) throw new NotFoundException('异常记录不存在');
          assertWarehouseAccess(ex.outboundOrder.warehouseId);
          if (ex.status !== 'OPEN') throw new StaleStateException('该异常已被处理，请刷新页面。');

          const stage = ex.stage || 'PRE_SHIP';
          if (stage === 'PRE_SHIP' && action !== 'RETRY' && action !== 'CANCEL') {
            throw new BadRequestException('发运前异常仅支持重试（RETRY）或取消订单（CANCEL）');
          }
          if (
            stage === 'POST_SHIP' &&
            action !== 'RESUME_SHIPPED' &&
            action !== 'CLAIM_CLOSED' &&
            action !== 'CREATE_RETURN'
          ) {
            throw new BadRequestException(
              '发运后异常仅支持恢复在途（RESUME_SHIPPED）、理赔结案（CLAIM_CLOSED）或转退货单（CREATE_RETURN）',
            );
          }

          const order = ex.outboundOrder;
          let orderStatus = order.status;
          let returnOrder: { id: string; returnNo: string } | null = null;
          const now = new Date();

          // Atomically claim the OPEN exception row first so concurrent resolutions serialize
          // and at most one caller can mutate the order or create a ReturnOrder.
          const claimedEx = await tx.outboundException.updateMany({
            where: { id: exceptionId, status: 'OPEN' },
            data: {
              status: 'RESOLVED',
              resolutionAction: action,
              resolution,
              resolvedAt: now,
              resolvedBy: actor.email ?? actor.sub ?? null,
              claimAmount,
            },
          });
          if (claimedEx.count === 0) {
            throw new StaleStateException('该异常已被处理，请刷新页面。');
          }

          if (stage === 'PRE_SHIP') {
            if (order.status === 'CANCELLED') {
              if (action === 'RETRY') throw new StaleStateException('该订单已被取消，无法重试。请刷新页面。');
            } else if (order.status !== 'EXCEPTION') {
              throw new StaleStateException(
                `订单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, order.status)}」，不在异常中。请刷新页面。`,
              );
            } else {
              orderStatus = action === 'RETRY' ? 'PENDING' : 'CANCELLED';
              assertTransition(order.status, orderStatus, OUTBOUND_TRANSITIONS, '出库单');
              if (action === 'RETRY') {
                await tx.outboundItem.updateMany({
                  where: { outboundOrderId: order.id },
                  data: { pickedQty: 0, packedQty: 0 },
                });
              }
              const claimedOrd = await tx.outboundOrder.updateMany({
                where: { id: order.id, status: 'EXCEPTION' },
                data:
                  action === 'RETRY'
                    ? {
                        status: 'PENDING',
                        packageActualWeight: null,
                        packageLength: null,
                        packageWidth: null,
                        packageHeight: null,
                        packageBillingWeight: null,
                        allocatedAt: null,
                        pickingStartedAt: null,
                        pickedAt: null,
                        packingStartedAt: null,
                        packedAt: null,
                      }
                    : { status: 'CANCELLED', cancelledAt: now },
              });
              if (claimedOrd.count === 0) {
                const latestOrd = await tx.outboundOrder.findUnique({
                  where: { id: order.id },
                  select: { status: true },
                });
                throw new StaleStateException(
                  `订单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, latestOrd?.status ?? order.status)}」，不在异常中。请刷新页面。`,
                );
              }
            }

            const memberships = await tx.waveOrder.findMany({ where: { outboundOrderId: order.id } });
            if (memberships.length) {
              await tx.waveOrder.deleteMany({ where: { outboundOrderId: order.id } });
              await tx.wave.updateMany({
                where: { id: { in: memberships.map((m: { waveId: string }) => m.waveId) } },
                data: { orderCount: { decrement: 1 } },
              });
            }
          } else {
            // POST_SHIP
            if (order.status !== 'EXCEPTION') {
              throw new StaleStateException(
                `订单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, order.status)}」，不在异常中。请刷新页面。`,
              );
            }
            orderStatus = action === 'RESUME_SHIPPED' ? 'SHIPPED' : 'SIGNED';
            assertTransition(order.status, orderStatus, OUTBOUND_TRANSITIONS, '出库单');

            const claimedPostOrd = await tx.outboundOrder.updateMany({
              where: { id: order.id, status: 'EXCEPTION' },
              data:
                action === 'RESUME_SHIPPED'
                  ? { status: 'SHIPPED' }
                  : { status: 'SIGNED', signedAt: now },
            });
            if (claimedPostOrd.count === 0) {
              const latestOrd = await tx.outboundOrder.findUnique({
                where: { id: order.id },
                select: { status: true },
              });
              throw new StaleStateException(
                `订单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, latestOrd?.status ?? order.status)}」，不在异常中。请刷新页面。`,
              );
            }

            if (action === 'CREATE_RETURN') {
              const prefix = dailyPrefix('RTN');
              const lastRet = await tx.returnOrder.findFirst({
                where: { returnNo: { startsWith: prefix } },
                orderBy: { returnNo: 'desc' },
                select: { returnNo: true },
              });
              const returnNo = nextDocNo(prefix, lastRet?.returnNo ?? null);
              const expectedQty = order.items.reduce((s, i) => s + i.requiredQty, 0);
              const createdRet = await tx.returnOrder.create({
                data: {
                  returnNo,
                  warehouseId: order.warehouseId,
                  customerId: order.customerId,
                  outboundOrderId: order.id,
                  originalOrderNo: order.orderNo,
                  carrier: order.carrier,
                  trackingNo: order.trackingNo,
                  reason: resolution || ex.reason || ex.type,
                  status: 'EXPECTED',
                  expectedQty,
                  createdBy: actor.email ?? actor.sub ?? null,
                  items: {
                    create: order.items.map((i) => ({
                      productId: i.productId,
                      expectedQty: i.requiredQty,
                    })),
                  },
                },
              });
              returnOrder = { id: createdRet.id, returnNo: createdRet.returnNo };
              await this.opLog.log(
                {
                  entityType: 'RETURN_ORDER',
                  entityId: createdRet.id,
                  action: 'CREATE',
                  beforeData: {},
                  afterData: {
                    returnNo,
                    outboundOrderId: order.id,
                    originalOrderNo: order.orderNo,
                    status: 'EXPECTED',
                    expectedQty,
                  },
                  description: `发运后异常 ${ex.exceptionNo} 转生成退货单 ${returnNo}（原单 ${order.orderNo}）`,
                  operatorId: actor.sub,
                },
                tx,
              );
            }
          }

          const updated = await tx.outboundException.findUniqueOrThrow({
            where: { id: exceptionId },
          });

          const actionLabels: Record<string, string> = {
            RETRY: '重试',
            CANCEL: '取消订单',
            RESUME_SHIPPED: '恢复在途',
            CLAIM_CLOSED: '理赔结案',
            CREATE_RETURN: '转退货单',
          };
          const actionLabel = actionLabels[action] ?? action;

          await this.opLog.log(
            {
              entityType: 'OUTBOUND_EXCEPTION',
              entityId: exceptionId,
              action: 'RESOLVE',
              beforeData: { status: 'OPEN', stage },
              afterData: {
                status: 'RESOLVED',
                stage,
                action,
                resolution,
                claimAmount,
                returnNo: returnOrder?.returnNo ?? null,
              },
              description: `异常 ${ex.exceptionNo}（出库单 ${order.orderNo}）已处理：${actionLabel}${claimAmount !== null ? `，理赔 ${claimAmount}` : ''}${resolution ? `，${resolution}` : ''}`,
              operatorId: actor.sub,
            },
            tx,
          );
          if (orderStatus !== order.status) {
            await this.opLog.log(
              {
                entityType: 'OUTBOUND_ORDER',
                entityId: order.id,
                action: action === 'RETRY' ? 'EXCEPTION_RETRY' : action === 'CANCEL' ? 'CANCEL' : action,
                beforeData: { status: order.status },
                afterData: {
                  status: orderStatus,
                  stage,
                  action,
                  resolution,
                  claimAmount,
                  exceptionNo: ex.exceptionNo,
                  returnNo: returnOrder?.returnNo ?? null,
                },
                description: `出库单 ${order.orderNo} 异常处理：${actionLabel}`,
                operatorId: actor.sub,
              },
              tx,
            );
          }

          return {
            id: updated.id,
            exceptionNo: updated.exceptionNo,
            orderNo: order.orderNo,
            stage,
            type: updated.type,
            reason: updated.reason,
            status: updated.status,
            resolutionAction: updated.resolutionAction,
            resolution: updated.resolution,
            resolvedAt: updated.resolvedAt,
            resolvedBy: updated.resolvedBy,
            claimAmount: claimAmount,
            orderStatus,
            returnOrderId: returnOrder?.id ?? null,
            returnNo: returnOrder?.returnNo ?? null,
            createdAt: updated.createdAt,
          };
        });
      } catch (e) {
        if (isUniqueViolation(e) && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    throw new BadRequestException('生成退货单号冲突，请重试');
  }

  // ─── Helper ─────────────────────────────────────────────────────────

  /**
   * Return every reservation made for this order back to available stock and
   * delete its OutboundAllocation rows. Idempotent: orders with no allocations
   * (e.g. cancelled from PENDING, or already-released via EXCEPTION) are no-ops,
   * so EXCEPTION→PENDING re-allocation and EXCEPTION→CANCELLED never double-count.
   * Must run inside a transaction (tx).
   */
  private async releaseAllocations(
    tx: any,
    order: { id: string; orderNo: string; warehouseId: string; status: string },
  ) {
    return releaseOrderAllocations(tx, this.invTx, this.opLog, {
      order,
      refType: 'OUTBOUND_ORDER',
      refId: order.id,
      refNo: order.orderNo,
      unfreezeReason: `释放预留(available) 出库单 ${order.orderNo}`,
      returnReason: `已下架订单释放待回库上架 出库单 ${order.orderNo}`,
    });
  }

}
