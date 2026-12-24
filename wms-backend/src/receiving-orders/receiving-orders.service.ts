import { Injectable, NotFoundException, BadRequestException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ExceptionStatus, ReceivingOrderStatus } from '@prisma/client';
import { assertTransition, RECEIVING_TRANSITIONS, statusLabel } from '../common/state-machine';
import { StaleStateException } from '../common/stale-state.exception';
import { OperationLogService } from '../common/operation-log.service';
import { SystemModulesService } from '../common/system-modules.service';
import { dailyPrefix, nextDocNo, isUniqueViolation } from '../common/doc-no';
import { STORAGE_TYPES } from '../storage/storage-types';
import { assertWarehouseAccess, resolveScopedWarehouseForWrite, scopedWarehouseId } from '../common/warehouse-scope';
import { currentActor } from '../common/actor-context';
import { SerialsService } from '../serials/serials.service';
import { IntegrationsService } from '../integrations/integrations.service';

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
    @Optional() private readonly integrations?: IntegrationsService,
    @Optional() private readonly systemModules?: SystemModulesService,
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
        include: {
          customer: true,
          warehouse: { select: { id: true, code: true, name: true } },
          items: { include: { product: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.receivingOrder.count({ where }),
    ]);

    const isOperator = currentActor()?.role === 'OPERATOR';
    const data = rows.map((r) => ({
      id: r.id,
      receivingNo: r.receivingNo,
      warehouseId: r.warehouseId,
      warehouseCode: r.warehouse?.code ?? null,
      warehouseName: r.warehouse?.name ?? null,
      customerName: r.customer?.name ?? 'Unknown',
      trackingNo: r.trackingNo,
      expectedQuantity: r.blindReceipt && isOperator ? null : r.expectedQuantity,
      actualQuantity: r.actualQuantity,
      status: r.status,
      operatorId: r.operatorId,
      remark: r.remark,
      storageType: r.storageType,
      blindReceipt: r.blindReceipt,
      containerNo: r.containerNo,
      sealNo: r.sealNo,
      externalAsnNo: r.externalAsnNo,
      discrepancyStatus: r.discrepancyStatus,
      createdAt: r.createdAt,
      itemCount: r.items.length,
    }));

    return { data, pagination: { page, pageSize, total } };
  }

  // ─── Create ─────────────────────────────────────────────────────────

  async create(body: {
    customerId?: string;
    warehouseId: string;
    trackingNo?: string;
    expectedQuantity: number;
    storageType?: string;
    blindReceipt?: boolean;
    containerNo?: string;
    sealNo?: string;
    externalAsnNo?: string;
    arrivalType?: string;
    palletCount?: number;
    cartonCount?: number;
    items?: Array<{ productId: string; expectedQty: number }>;
  }) {
    // The service line decides which storage rate the stock is billed at.
    const warehouseId = resolveScopedWarehouseForWrite(body.warehouseId)!;
    const customerId = this.systemModules
      ? await this.systemModules.resolveEffectiveCustomerId(body.customerId)
      : String(body.customerId ?? '').trim();
    if (!customerId) {
      throw new BadRequestException('请选择归属货主（customerId 不能为空）');
    }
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
        products.some((p) => p.customerId !== customerId)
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
            customerId,
            warehouseId,
            trackingNo: body.trackingNo,
            expectedQuantity: body.expectedQuantity,
            storageType,
            blindReceipt: Boolean(body.blindReceipt),
            containerNo: body.containerNo?.trim() || null,
            sealNo: body.sealNo?.trim() || null,
            externalAsnNo: body.externalAsnNo?.trim() || null,
            arrivalType: body.arrivalType?.trim() || 'PARCEL',
            palletCount: body.palletCount ?? null,
            cartonCount: body.cartonCount ?? null,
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
        warehouse: { select: { id: true, code: true, name: true } },
        items: { include: { product: true, lots: { orderBy: [{ expiryKey: 'asc' }, { lotNo: 'asc' }] } } },
        putawayTasks: true,
        discrepancies: {
          orderBy: { createdAt: 'desc' },
          include: { product: { select: { id: true, sku: true, name: true } } },
        },
      },
    });
    if (!order) throw new NotFoundException('收货单不存在');
    assertWarehouseAccess(order.warehouseId);

    // S2-T2: True blind receiving — mask expected counts for dock OPERATORs until completed
    if (order.blindReceipt && currentActor()?.role === 'OPERATOR') {
      return {
        ...order,
        expectedQuantity: null,
        items: order.items.map((it) => ({
          ...it,
          expectedQty: null,
        })),
      };
    }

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
    body: {
      sku: string;
      qty: number;
      locationId?: string;
      serialNos?: string[];
      allowOverReceipt?: boolean;
      lotNo?: string;
      expiryDate?: string;
      condition?: 'GOOD' | 'DAMAGED';
      allowUnplanned?: boolean;
    },
  ) {
    const qty = Number(body.qty);
    if (!Number.isInteger(qty) || qty < 1) {
      throw new BadRequestException('收货数量必须为正整数');
    }

    const condition: 'GOOD' | 'DAMAGED' = body.condition === 'DAMAGED' ? 'DAMAGED' : 'GOOD';
    const normalizedLotNo = (body.lotNo ?? '').trim();
    let parsedExpiryDate: Date | null = null;
    if (body.expiryDate !== undefined && body.expiryDate !== null && String(body.expiryDate).trim() !== '') {
      const d = new Date(body.expiryDate);
      if (Number.isNaN(d.getTime())) {
        throw new BadRequestException(`效期格式无效：${body.expiryDate}`);
      }
      // Normalize to UTC start-of-day so expiryDate and expiryKey always align cleanly.
      parsedExpiryDate = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    }
    const expiryKey = parsedExpiryDate ? parsedExpiryDate.toISOString().slice(0, 10) : '';

    return this.prisma.$transaction(async (tx) => {
      const ref = id.trim();
      let order = await tx.receivingOrder.findUnique({
        where: { id: ref },
        include: { items: { include: { product: true } } },
      });
      if (!order && typeof tx.receivingOrder.findFirst === 'function') {
        order = await tx.receivingOrder.findFirst({
          where: { receivingNo: ref },
          include: { items: { include: { product: true } } },
        });
      }
      if (!order) throw new NotFoundException('收货单不存在');
      assertWarehouseAccess(order.warehouseId);

      // Must be in CHECKING or RECEIVING to scan
      if (order.status !== 'CHECKING' && order.status !== 'RECEIVING') {
        throw new StaleStateException(
          `收货单当前状态为「${statusLabel(RECEIVING_TRANSITIONS, order.status)}」，无法扫码收货。请刷新页面。`,
        );
      }

      // Find matching item by SKU, or optionally accept an unplanned SKU belonging to the same shipper
      let item = order.items.find((i) => i.product.sku === body.sku);
      if (!item) {
        if (!body.allowUnplanned) {
          throw new NotFoundException(`订单中不存在 SKU: ${body.sku}`);
        }
        const product = await tx.product.findUnique({
          where: { customerId_sku: { customerId: order.customerId, sku: body.sku } },
        });
        if (!product) {
          throw new NotFoundException(
            `货主商品库中不存在 SKU: ${body.sku}，无法按未预报商品收货`,
          );
        }
        const createdItem = await tx.receivingItem.create({
          data: {
            receivingOrderId: order.id,
            productId: product.id,
            expectedQty: 0,
            isUnplanned: true,
          },
          include: { product: true },
        });
        item = createdItem;
      }

      // S1-T2: Enforce mandatory lot / expiry capture when configured on Product master
      if (item.product.isLotControlled && !normalizedLotNo) {
        throw new BadRequestException(`商品 ${item.product.sku} 开启了批次管理，请录入批次号（lotNo）`);
      }
      if ((item.product as { isExpiryControlled?: boolean }).isExpiryControlled && !parsedExpiryDate) {
        throw new BadRequestException(`商品 ${item.product.sku} 开启了效期管理，请录入效期（expiryDate）`);
      }

      // Flexible quarantine check: expired or below minShelfLifeDays does NOT block dock intake,
      // but marks the lot as isExpired so complete() routes it to EXPIRED_QUARANTINE + files EXPIRED case.
      const scanNow = new Date();
      const todayStartUtc = new Date(
        Date.UTC(scanNow.getUTCFullYear(), scanNow.getUTCMonth(), scanNow.getUTCDate()),
      );
      const minShelfLifeDays = Math.max(
        0,
        Number((item.product as { minShelfLifeDays?: number | null }).minShelfLifeDays ?? 0),
      );
      const minAcceptableExpiryUtc = new Date(todayStartUtc.getTime() + minShelfLifeDays * 86_400_000);
      const isExpiredLot = Boolean(parsedExpiryDate && parsedExpiryDate < minAcceptableExpiryUtc);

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

      let normalQty = 0;
      let overQty = 0;
      let damagedQty = 0;

      if (condition === 'DAMAGED') {
        // S2-T2: Damaged intake never mixes into sellable receivedQty; routed to DAMAGED_QUARANTINE.
        damagedQty = qty;
        await tx.receivingItem.update({
          where: { id: item.id },
          data: { damagedQty: { increment: qty } },
        });
      } else if ((item as { isUnplanned?: boolean }).isUnplanned) {
        // S2-T2: Unplanned SKUs are quarantined in overReceivedQty until customer confirms disposition.
        overQty = qty;
        await tx.receivingItem.update({
          where: { id: item.id },
          data: { overReceivedQty: { increment: qty } },
        });
      } else if (body.allowOverReceipt) {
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
        normalQty = qty;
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
        where: { id: order.id, status: { in: ['CHECKING', 'RECEIVING'] } },
        data: {
          actualQuantity: { increment: qty },
          status: 'RECEIVING',
        },
      });
      if (orderClaimed.count === 0) {
        const latestOrder = await tx.receivingOrder.findUnique({ where: { id: order.id } });
        throw new StaleStateException(
          `收货单当前状态为「${statusLabel(RECEIVING_TRANSITIONS, latestOrder?.status ?? order.status)}」，无法扫码收货。请刷新页面。`,
        );
      }

      // S1-T2: Record latest lot/expiry snapshot on ReceivingItem and upsert per-lot breakdown.
      if (normalizedLotNo || parsedExpiryDate) {
        await tx.receivingItem.update({
          where: { id: item.id },
          data: {
            ...(normalizedLotNo ? { lotNo: normalizedLotNo } : {}),
            ...(parsedExpiryDate ? { expiryDate: parsedExpiryDate } : {}),
          },
        });
      }
      const receivingLotDelegate = (tx as any).receivingLot;
      if (typeof receivingLotDelegate?.upsert === 'function') {
        await receivingLotDelegate.upsert({
          where: {
            receivingItemId_lotNo_expiryKey: {
              receivingItemId: item.id,
              lotNo: normalizedLotNo,
              expiryKey,
            },
          },
          update: {
            ...(normalQty > 0 ? { qty: { increment: normalQty } } : {}),
            ...(overQty > 0 ? { overQty: { increment: overQty } } : {}),
            ...(damagedQty > 0 ? { damagedQty: { increment: damagedQty } } : {}),
            ...(isExpiredLot ? { isExpired: true } : {}),
          },
          create: {
            receivingItemId: item.id,
            lotNo: normalizedLotNo,
            expiryKey,
            expiryDate: parsedExpiryDate,
            qty: normalQty,
            overQty,
            damagedQty,
            isExpired: isExpiredLot,
          },
        });
      }

      const [updatedItem, updatedOrder] = await Promise.all([
        tx.receivingItem.findUniqueOrThrow({ where: { id: item.id } }),
        tx.receivingOrder.findUniqueOrThrow({ where: { id: order.id } }),
      ]);
      const prevActualQty = updatedOrder.actualQuantity - qty;

      // Audit log
      await this.opLog.log({
        entityType: 'RECEIVING_ORDER', entityId: order.id, action: 'RECEIVE',
        beforeData: { actualQuantity: prevActualQty, status: order.status },
        afterData: {
          actualQuantity: updatedOrder.actualQuantity,
          status: 'RECEIVING',
          ...(normalizedLotNo ? { lotNo: normalizedLotNo } : {}),
          ...(expiryKey ? { expiryDate: expiryKey } : {}),
          ...(isExpiredLot ? { isExpired: true } : {}),
          ...(overQty > 0 ? { overScannedQty: overQty, overReceivedQty: updatedItem.overReceivedQty ?? 0 } : {}),
        },
        description:
          overQty > 0
            ? `收货单 ${order.receivingNo} 柔性超收扫码 SKU:${body.sku} x${qty}（正常 ${normalQty}，超收暂存 ${overQty}${normalizedLotNo ? `，批次 ${normalizedLotNo}` : ''}${expiryKey ? `，效期 ${expiryKey}` : ''}）`
            : `收货单 ${order.receivingNo} 扫码收货 SKU:${body.sku} x${qty}${normalizedLotNo ? `（批次 ${normalizedLotNo}${expiryKey ? ` / 效期 ${expiryKey}` : ''}）` : expiryKey ? `（效期 ${expiryKey}）` : ''}${isExpiredLot ? ' [临期/过期隔离]' : ''}`,
      }, tx);

      return {
        receivingNo: order.receivingNo,
        scannedSku: body.sku,
        scannedQty: qty,
        condition,
        isUnplanned: Boolean((item as { isUnplanned?: boolean }).isUnplanned),
        newReceivedQty: updatedItem.receivedQty,
        overReceivedQty: updatedItem.overReceivedQty ?? 0,
        damagedQty: (updatedItem as { damagedQty?: number }).damagedQty ?? 0,
        overScannedQty: overQty,
        lotNo: normalizedLotNo || null,
        expiryDate: expiryKey || null,
        isExpired: isExpiredLot,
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
            include: {
              product: true,
              lots: { orderBy: [{ expiryKey: 'asc' }, { lotNo: 'asc' }] },
            },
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
          const createdDiscrepancies: Array<{
            id: string;
            discrepancyNo: string;
            type: string;
            productId: string | null;
            expectedQty: number;
            actualQty: number;
            affectedQty: number;
            status: string;
          }> = [];
          const now = new Date();
          const hasExceptionDelegate = typeof (tx as any).exceptionCase?.create === 'function';
          const hasDiscrepancyDelegate = typeof (tx as any).receivingDiscrepancy?.create === 'function';
          let excPrefix: string | null = null;
          let lastExcNo: string | null = null;
          let discPrefix: string | null = null;
          let lastDiscNo: string | null = null;

          const createExceptionInTx = async (payload: {
            type: string;
            severity: string;
            title: string;
            description: string;
            productId: string;
          }): Promise<{ id: string; caseNo: string } | null> => {
            if (!hasExceptionDelegate) return null;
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
            return { id: created.id, caseNo: created.caseNo };
          };

          const createDiscrepancyInTx = async (payload: {
            receivingItemId: string;
            productId: string;
            exceptionCaseId: string | null;
            type: string;
            expectedQty: number;
            actualQty: number;
            affectedQty: number;
          }) => {
            if (!hasDiscrepancyDelegate || payload.affectedQty <= 0) return null;
            if (discPrefix === null) {
              if (typeof (tx as any).$executeRaw === 'function') {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('receiving_discrepancy_no'))`;
              }
              discPrefix = dailyPrefix('DISC', now);
              const latestDisc =
                typeof (tx as any).receivingDiscrepancy?.findFirst === 'function'
                  ? await tx.receivingDiscrepancy.findFirst({
                      where: { discrepancyNo: { startsWith: discPrefix } },
                      orderBy: { discrepancyNo: 'desc' },
                      select: { discrepancyNo: true },
                    })
                  : null;
              lastDiscNo = latestDisc?.discrepancyNo ?? null;
            }
            const discrepancyNo = nextDocNo(discPrefix, lastDiscNo);
            lastDiscNo = discrepancyNo;
            const created = await tx.receivingDiscrepancy.create({
              data: {
                discrepancyNo,
                receivingOrderId: order.id,
                receivingItemId: payload.receivingItemId,
                warehouseId: order.warehouseId,
                customerId: order.customerId,
                productId: payload.productId,
                exceptionCaseId: payload.exceptionCaseId,
                type: payload.type,
                expectedQty: payload.expectedQty,
                actualQty: payload.actualQty,
                affectedQty: payload.affectedQty,
                status: 'OPEN',
              },
            });
            createdDiscrepancies.push({
              id: created.id,
              discrepancyNo: created.discrepancyNo,
              type: created.type,
              productId: created.productId,
              expectedQty: created.expectedQty,
              actualQty: created.actualQty,
              affectedQty: created.affectedQty,
              status: created.status,
            });
            return created;
          };

          for (const item of items) {
            const lots = Array.isArray((item as any).lots) ? (item as any).lots : [];
            const isUnplanned = Boolean((item as { isUnplanned?: boolean }).isUnplanned);
            const itemDamagedTotal = Number((item as { damagedQty?: number }).damagedQty ?? 0);
            const itemOverTotal = Number((item as { overReceivedQty?: number }).overReceivedQty ?? 0);
            const totalActualForItem = item.receivedQty + itemOverTotal + itemDamagedTotal;

            if (lots.length > 0) {
              // S1-T2 + S2-T2: Generate one putaway task per (lotNo, expiryKey) bucket, routing expired/short-shelf-life
              // lots into EXPIRED_QUARANTINE, excess/unplanned units into OVER_RECEIPT_QUARANTINE,
              // and damaged units into DAMAGED_QUARANTINE.
              for (const lot of lots) {
                const lotBatchNo = lot.lotNo ? String(lot.lotNo) : null;
                const lotExpiryDate = lot.expiryDate ?? null;
                const lotQty = Number(lot.qty ?? 0);
                const lotOverQty = Number(lot.overQty ?? 0);
                const lotDamagedQty = Number(lot.damagedQty ?? 0);

                if (lotQty > 0) {
                  const taskNo = nextDocNo(prefix, lastNo, 3);
                  lastNo = taskNo;
                  const sourceType = lot.isExpired ? 'EXPIRED_QUARANTINE' : 'RECEIVING';

                  const task = await tx.putawayTask.create({
                    data: {
                      taskNo,
                      receivingOrderId: order.id,
                      sourceType,
                      storageType: order.storageType ?? 'DROPSHIP',
                      originBatchNo: lotBatchNo,
                      expiryDate: lotExpiryDate,
                      productId: item.productId,
                      warehouseId: order.warehouseId,
                      qty: lotQty,
                      status: 'PENDING',
                    },
                  });
                  putawayTasks.push(task);

                  if (lot.isExpired) {
                    const exc = await createExceptionInTx({
                      type: 'EXPIRED',
                      severity: 'HIGH',
                      title: `收货效期不足/过期隔离 ${order.receivingNo}（${item.product?.sku ?? item.productId} x${lotQty}）`,
                      description: `收货单 ${order.receivingNo} 批次 ${lotBatchNo ?? '-'} 效期 ${lot.expiryKey || '-'} 已过期或低于最小剩余效期要求，${lotQty} 件已转入隔离上架任务 ${taskNo}（不参与可售分配），请通知货主确认处置。`,
                      productId: item.productId,
                    });
                    await createDiscrepancyInTx({
                      receivingItemId: item.id,
                      productId: item.productId,
                      exceptionCaseId: exc?.id ?? null,
                      type: 'EXPIRED',
                      expectedQty: item.expectedQty,
                      actualQty: totalActualForItem,
                      affectedQty: lotQty,
                    });
                  }
                }

                if (lotOverQty > 0) {
                  const taskNo = nextDocNo(prefix, lastNo, 3);
                  lastNo = taskNo;

                  const quarantineTask = await tx.putawayTask.create({
                    data: {
                      taskNo,
                      receivingOrderId: order.id,
                      sourceType: 'OVER_RECEIPT_QUARANTINE',
                      storageType: order.storageType ?? 'DROPSHIP',
                      originBatchNo: lotBatchNo,
                      expiryDate: lotExpiryDate,
                      productId: item.productId,
                      warehouseId: order.warehouseId,
                      qty: lotOverQty,
                      status: 'PENDING',
                    },
                  });
                  putawayTasks.push(quarantineTask);

                  const exc = await createExceptionInTx({
                    type: isUnplanned ? 'UNEXPECTED_SKU' : 'QUANTITY_MISMATCH',
                    severity: 'MEDIUM',
                    title: isUnplanned
                      ? `收货未预报商品暂存 ${order.receivingNo}（${item.product?.sku ?? item.productId} x${lotOverQty}）`
                      : `收货柔性超收暂存 ${order.receivingNo}（${item.product?.sku ?? item.productId} +${lotOverQty}）`,
                    description: isUnplanned
                      ? `收货单 ${order.receivingNo} 扫入未预报 SKU ${item.product?.sku ?? item.productId} 共 ${lotOverQty} 件（已生成隔离暂存上架任务 ${taskNo}），请通知货主确认转良品入库或退运。`
                      : `收货单 ${order.receivingNo} 预报 ${item.expectedQty}，正常实收 ${item.receivedQty}，柔性超收暂存 ${lotOverQty} 件（批次 ${lotBatchNo ?? '-'}，已生成待检暂存上架任务 ${taskNo}），请通知货主确认补单或退运。`,
                    productId: item.productId,
                  });
                  await createDiscrepancyInTx({
                    receivingItemId: item.id,
                    productId: item.productId,
                    exceptionCaseId: exc?.id ?? null,
                    type: isUnplanned ? 'UNEXPECTED_SKU' : 'OVERAGE',
                    expectedQty: item.expectedQty,
                    actualQty: totalActualForItem,
                    affectedQty: lotOverQty,
                  });
                }

                if (lotDamagedQty > 0) {
                  const taskNo = nextDocNo(prefix, lastNo, 3);
                  lastNo = taskNo;

                  const damagedTask = await tx.putawayTask.create({
                    data: {
                      taskNo,
                      receivingOrderId: order.id,
                      sourceType: 'DAMAGED_QUARANTINE',
                      storageType: order.storageType ?? 'DROPSHIP',
                      originBatchNo: lotBatchNo,
                      expiryDate: lotExpiryDate,
                      productId: item.productId,
                      warehouseId: order.warehouseId,
                      qty: lotDamagedQty,
                      status: 'PENDING',
                    },
                  });
                  putawayTasks.push(damagedTask);

                  const exc = await createExceptionInTx({
                    type: 'DAMAGED',
                    severity: 'HIGH',
                    title: `收货到仓破损隔离 ${order.receivingNo}（${item.product?.sku ?? item.productId} x${lotDamagedQty}）`,
                    description: `收货单 ${order.receivingNo} 验收发现破损 ${lotDamagedQty} 件（已生成残品隔离上架任务 ${taskNo}，不计入可售库存），请留证并通知货主确认处置。`,
                    productId: item.productId,
                  });
                  await createDiscrepancyInTx({
                    receivingItemId: item.id,
                    productId: item.productId,
                    exceptionCaseId: exc?.id ?? null,
                    type: 'DAMAGED',
                    expectedQty: item.expectedQty,
                    actualQty: totalActualForItem,
                    affectedQty: lotDamagedQty,
                  });
                }
              }
            } else {
              if (item.receivedQty > 0) {
                const taskNo = nextDocNo(prefix, lastNo, 3);
                lastNo = taskNo;

                const task = await tx.putawayTask.create({
                  data: {
                    taskNo,
                    receivingOrderId: order.id,
                    sourceType: 'RECEIVING',
                    storageType: order.storageType ?? 'DROPSHIP',
                    originBatchNo: (item as any).lotNo ?? null,
                    expiryDate: (item as any).expiryDate ?? null,
                    productId: item.productId,
                    warehouseId: order.warehouseId,
                    qty: item.receivedQty,
                    status: 'PENDING',
                  },
                });
                putawayTasks.push(task);
              }

              if (itemOverTotal > 0) {
                const taskNo = nextDocNo(prefix, lastNo, 3);
                lastNo = taskNo;

                const quarantineTask = await tx.putawayTask.create({
                  data: {
                    taskNo,
                    receivingOrderId: order.id,
                    sourceType: 'OVER_RECEIPT_QUARANTINE',
                    storageType: order.storageType ?? 'DROPSHIP',
                    originBatchNo: (item as any).lotNo ?? null,
                    expiryDate: (item as any).expiryDate ?? null,
                    productId: item.productId,
                    warehouseId: order.warehouseId,
                    qty: itemOverTotal,
                    status: 'PENDING',
                  },
                });
                putawayTasks.push(quarantineTask);

                const exc = await createExceptionInTx({
                  type: isUnplanned ? 'UNEXPECTED_SKU' : 'QUANTITY_MISMATCH',
                  severity: 'MEDIUM',
                  title: isUnplanned
                    ? `收货未预报商品暂存 ${order.receivingNo}（${item.product?.sku ?? item.productId} x${itemOverTotal}）`
                    : `收货柔性超收暂存 ${order.receivingNo}（${item.product?.sku ?? item.productId} +${itemOverTotal}）`,
                  description: isUnplanned
                    ? `收货单 ${order.receivingNo} 扫入未预报 SKU ${item.product?.sku ?? item.productId} 共 ${itemOverTotal} 件（已生成隔离暂存上架任务 ${taskNo}），请通知货主确认转良品入库或退运。`
                    : `收货单 ${order.receivingNo} 预报 ${item.expectedQty}，正常实收 ${item.receivedQty}，柔性超收暂存 ${itemOverTotal} 件（已生成待检暂存上架任务 ${taskNo}），请通知货主确认补单或退运。`,
                  productId: item.productId,
                });
                await createDiscrepancyInTx({
                  receivingItemId: item.id,
                  productId: item.productId,
                  exceptionCaseId: exc?.id ?? null,
                  type: isUnplanned ? 'UNEXPECTED_SKU' : 'OVERAGE',
                  expectedQty: item.expectedQty,
                  actualQty: totalActualForItem,
                  affectedQty: itemOverTotal,
                });
              }

              if (itemDamagedTotal > 0) {
                const taskNo = nextDocNo(prefix, lastNo, 3);
                lastNo = taskNo;

                const damagedTask = await tx.putawayTask.create({
                  data: {
                    taskNo,
                    receivingOrderId: order.id,
                    sourceType: 'DAMAGED_QUARANTINE',
                    storageType: order.storageType ?? 'DROPSHIP',
                    originBatchNo: (item as any).lotNo ?? null,
                    expiryDate: (item as any).expiryDate ?? null,
                    productId: item.productId,
                    warehouseId: order.warehouseId,
                    qty: itemDamagedTotal,
                    status: 'PENDING',
                  },
                });
                putawayTasks.push(damagedTask);

                const exc = await createExceptionInTx({
                  type: 'DAMAGED',
                  severity: 'HIGH',
                  title: `收货到仓破损隔离 ${order.receivingNo}（${item.product?.sku ?? item.productId} x${itemDamagedTotal}）`,
                  description: `收货单 ${order.receivingNo} 验收发现破损 ${itemDamagedTotal} 件（已生成残品隔离上架任务 ${taskNo}，不计入可售库存），请留证并通知货主确认处置。`,
                  productId: item.productId,
                });
                await createDiscrepancyInTx({
                  receivingItemId: item.id,
                  productId: item.productId,
                  exceptionCaseId: exc?.id ?? null,
                  type: 'DAMAGED',
                  expectedQty: item.expectedQty,
                  actualQty: totalActualForItem,
                  affectedQty: itemDamagedTotal,
                });
              }
            }

            // Shortage = expected minus physically counted units (good + damaged) for planned lines
            const physicallyCounted = item.receivedQty + itemDamagedTotal;
            if (!isUnplanned && physicallyCounted < item.expectedQty) {
              const shortQty = item.expectedQty - physicallyCounted;
              const exc = await createExceptionInTx({
                type: 'MISSING_ITEM',
                severity: 'HIGH',
                title: `收货少收索赔 ${order.receivingNo}（${item.product?.sku ?? item.productId} -${shortQty}）`,
                description: `收货单 ${order.receivingNo} 预报 ${item.expectedQty}，实收良品 ${item.receivedQty}、破损 ${itemDamagedTotal}，短缺 ${shortQty} 件。已自动立案供客服/货主向头程物流或供应商核查索赔。`,
                productId: item.productId,
              });
              await createDiscrepancyInTx({
                receivingItemId: item.id,
                productId: item.productId,
                exceptionCaseId: exc?.id ?? null,
                type: 'SHORTAGE',
                expectedQty: item.expectedQty,
                actualQty: physicallyCounted,
                affectedQty: shortQty,
              });
            }
          }

          // Move to PUTAWAY_PENDING and stamp immutable completedAt for billing (never block good units or billing).
          const discrepancyStatus = createdDiscrepancies.length > 0 ? 'OPEN' : 'NONE';
          const updatedOrder = await tx.receivingOrder.update({
            where: { id },
            data: { status: 'PUTAWAY_PENDING', completedAt: now, discrepancyStatus },
          });

          if (createdDiscrepancies.length > 0 && this.integrations) {
            await this.integrations.enqueueEvent(
              {
                eventType: 'receiving.discrepancy.opened',
                entityType: 'RECEIVING_ORDER',
                entityId: order.id,
                warehouseId: order.warehouseId,
                customerId: order.customerId,
                payload: {
                  receivingOrderId: order.id,
                  receivingNo: order.receivingNo,
                  discrepancies: createdDiscrepancies,
                },
              },
              tx,
            );
          }

          // Audit log
          await this.opLog.log({
            entityType: 'RECEIVING_ORDER', entityId: id, action: 'COMPLETE',
            beforeData: { status: order.status },
            afterData: {
              status: 'PUTAWAY_PENDING',
              discrepancyStatus,
              putawayTaskCount: putawayTasks.length,
              exceptionCaseCount: createdExceptionCases.length,
              discrepancyCount: createdDiscrepancies.length,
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
            createdDiscrepancies,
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