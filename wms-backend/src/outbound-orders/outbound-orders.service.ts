import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OutboundOrderStatus } from '@prisma/client';
import { assertTransition, OUTBOUND_TRANSITIONS, statusLabel } from '../common/state-machine';
import { StaleStateException } from '../common/stale-state.exception';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { dailyPrefix, nextDocNo, isUniqueViolation } from '../common/doc-no';
import { CreateOutboundOrderDto } from './dto/create-outbound-order.dto';
import { PickOutboundItemDto } from './dto/pick-outbound-item.dto';
import { CompletePackingDto } from './dto/complete-packing.dto';
import { ShipOutboundDto } from './dto/ship-outbound.dto';
import { ResolveExceptionDto } from './dto/resolve-exception.dto';

/** Same roles as POST /outbound-orders/:id/cancel. */
const ORDER_CANCEL_ROLES = ['SUPER_ADMIN', 'WAREHOUSE_ADMIN'];

@Injectable()
export class OutboundOrdersService {
  constructor(
    private prisma: PrismaService,
    private opLog: OperationLogService,
    private invTx: InventoryTransactionService,
  ) {}

  // ─── List ───────────────────────────────────────────────────────────

  async list(query: { page?: number; pageSize?: number; status?: string; channel?: string }) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);

    const where: any = {};
    if (query.status) {
      where.status = query.status as OutboundOrderStatus;
    }

    const [rows, total] = await Promise.all([
      this.prisma.outboundOrder.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          customer: true,
          items: { include: { product: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.outboundOrder.count({ where }),
    ]);

    const data = rows.map((order) => {
      const totalItems = order.items.reduce((s, i) => s + i.requiredQty, 0);
      const { items, customer, ...rest } = order;
      return {
        ...rest,
        customerName: customer?.name || 'Unknown',
        totalItems,
        items: items.map((item) => ({
          sku: item.product?.sku,
          productName: item.product?.name,
          requiredQty: item.requiredQty,
          pickedQty: item.pickedQty,
          packedQty: item.packedQty,
        })),
      };
    });

    return { data, pagination: { page, pageSize, total } };
  }

  // ─── Create (建单) ──────────────────────────────────────────────────

  async create(body: CreateOutboundOrderDto) {
    const { items, ...fields } = body;

    // Validate relations up front → clean 4xx instead of a raw Prisma FK violation.
    const [customer, warehouse] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: fields.customerId } }),
      this.prisma.warehouse.findUnique({ where: { id: fields.warehouseId } }),
    ]);
    if (!customer) throw new NotFoundException('客户不存在');
    if (!warehouse) throw new NotFoundException('仓库不存在');

    const productIds = [...new Set(items.map((i) => i.productId))];
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds } },
      select: { id: true },
    });
    if (products.length !== productIds.length) {
      const found = new Set(products.map((p) => p.id));
      const missing = productIds.filter((id) => !found.has(id));
      throw new BadRequestException(`商品不存在: ${missing.join(', ')}`);
    }

    // Per-day sequential orderNo (OB-YYMMDD-NNNN) derived from the highest existing
    // number for today's prefix — delete-safe, unlike the old count()+1. The bounded
    // retry covers the rare concurrent clash on the orderNo unique constraint.
    const datePart = new Date().toISOString().slice(2, 10).replace(/-/g, '');
    const prefix = `OB-${datePart}-`;
    const MAX_TRIES = 5;

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      const last = await this.prisma.outboundOrder.findFirst({
        where: { orderNo: { startsWith: prefix } },
        orderBy: { orderNo: 'desc' },
        select: { orderNo: true },
      });
      const nextSeq = last ? Number(last.orderNo.slice(prefix.length)) + 1 : 1;
      const orderNo = `${prefix}${String(nextSeq).padStart(4, '0')}`;

      try {
        const order = await this.prisma.outboundOrder.create({
          data: {
            orderNo,
            ...fields, // customerId, warehouseId + whitelisted fulfillment scalars
            status: 'PENDING',
            items: {
              create: items.map((i) => ({ productId: i.productId, requiredQty: i.requiredQty })),
            },
          },
          include: { items: { include: { product: true } } },
        });

        await this.opLog.log({
          entityType: 'OUTBOUND_ORDER', entityId: order.id, action: 'CREATE',
          beforeData: {}, afterData: { orderNo, status: 'PENDING', itemCount: items.length },
          description: `出库单 ${orderNo} 创建`,
        });

        return order;
      } catch (e) {
        // Concurrent insert grabbed this number first → recompute and retry.
        if ((e as { code?: string }).code === 'P2002' && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    // All retries collided on the unique constraint (extremely unlikely).
    throw new BadRequestException('生成出库单号冲突，请重试');
  }

  // ─── Bulk create (JSON 批量导入) ────────────────────────────────────

  async bulkCreate(orders: CreateOutboundOrderDto[]) {
    let created = 0;
    const orderNos: string[] = [];
    const errors: string[] = [];

    // Sequential (not Promise.all): orderNo uses count()+1, which must see prior inserts.
    for (let i = 0; i < orders.length; i++) {
      try {
        const o = await this.create(orders[i]);
        created++;
        orderNos.push(o.orderNo);
      } catch (err: any) {
        const label = orders[i].customerRef ?? orders[i].recipientName ?? `#${i + 1}`;
        errors.push(`第 ${i + 1} 单 [${label}]: ${err.message}`);
      }
    }

    return { created, total: orders.length, orderNos, errors };
  }

  // ─── Detail ─────────────────────────────────────────────────────────

  async detail(id: string) {
    const order = await this.prisma.outboundOrder.findUnique({
      where: { id },
      include: {
        customer: true,
        warehouse: true,
        items: {
          include: {
            product: true,
            // Where to pick: each reservation's bin and batch.
            allocations: { include: { inventory: { include: { location: true } } } },
          },
        },
        exceptions: true,
      },
    });

    if (!order) throw new NotFoundException('出库单不存在');

    const { customer, warehouse, items, exceptions, ...fields } = order;
    return {
      ...fields, // all scalar columns, incl. the fulfillment fields
      customerName: customer?.name || 'Unknown',
      warehouseCode: warehouse?.code ?? null, // 海外仓代码 (derived, not stored)
      warehouseAddress: warehouse?.address ?? null, // 仓库地址 (derived)
      totalProductCount: items.reduce((s, i) => s + i.requiredQty, 0), // 产品总数 (derived)
      items: items.map((item) => ({
        sku: item.product?.sku,
        productName: item.product?.name,
        barcode: item.product?.barcode ?? null,
        requiredQty: item.requiredQty,
        pickedQty: item.pickedQty,
        packedQty: item.packedQty,
        allocations: item.allocations.map((a) => ({
          locationCode: a.inventory?.location?.code ?? null,
          batchNo: a.inventory?.batchNo ?? null,
          qty: a.qty,
        })),
      })),
      exceptions,
    };
  }

  // ─── Action: Allocate (库存分配, FIFO) ──────────────────────────────

  async allocate(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({
        where: { id },
        include: { items: { include: { product: true } } },
      });
      if (!order) throw new NotFoundException('出库单不存在');
      assertTransition(order.status, 'ALLOCATED', OUTBOUND_TRANSITIONS, '出库单');

      // Reserve stock for each line item, drawing from oldest inbound first (FIFO).
      for (const item of order.items) {
        let remaining = item.requiredQty;

        const candidates = await tx.inventory.findMany({
          where: {
            warehouseId: order.warehouseId,
            customerId: order.customerId,
            productId: item.productId,
            inventoryStatus: 'QUALIFIED',
            availableQty: { gt: 0 },
          },
          orderBy: [{ inboundDate: 'asc' }, { createdAt: 'asc' }],
        });

        for (const inv of candidates) {
          if (remaining <= 0) break;
          const take = Math.min(remaining, inv.availableQty);

          // available → frozen (totalQty unchanged: stock is reserved, not gone)
          await tx.inventory.update({
            where: { id: inv.id },
            data: {
              availableQty: inv.availableQty - take,
              frozenQty: inv.frozenQty + take,
            },
          });

          await tx.outboundAllocation.create({
            data: { outboundItemId: item.id, inventoryId: inv.id, qty: take },
          });

          await this.invTx.record(
            {
              warehouseId: order.warehouseId,
              customerId: order.customerId,
              productId: item.productId,
              locationId: inv.locationId,
              batchNo: inv.batchNo ?? undefined,
              type: 'FREEZE',
              qtyBefore: inv.availableQty,
              qtyChange: -take,
              qtyAfter: inv.availableQty - take,
              refType: 'OUTBOUND_ORDER',
              refId: order.id,
              refNo: order.orderNo,
              reason: `预留(available) 出库单 ${order.orderNo}`,
            },
            tx,
          );

          remaining -= take;
        }

        // Fail-fast: cannot fully reserve → roll back the whole transaction.
        if (remaining > 0) {
          const totalAvailable = candidates.reduce((s, c) => s + c.availableQty, 0);
          throw new BadRequestException(
            `SKU ${item.product.sku} 可用库存不足：需 ${item.requiredQty}，可用 ${totalAvailable}`,
          );
        }
      }

      const updated = await tx.outboundOrder.update({
        where: { id },
        data: { status: 'ALLOCATED' },
      });

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'ALLOCATE',
          beforeData: { status: order.status }, afterData: { status: 'ALLOCATED' },
          description: `出库单 ${order.orderNo} 库存分配完成 (FIFO)`,
        },
        tx,
      );

      return updated;
    });
  }

  // ─── Action: Start Picking (开始拣货) ───────────────────────────────

  async startPicking(id: string) {
    const order = await this.findOrThrow(id);
    assertTransition(order.status, 'PICKING', OUTBOUND_TRANSITIONS, '出库单');

    const updated = await this.prisma.outboundOrder.update({
      where: { id },
      data: { status: 'PICKING' },
    });

    await this.opLog.log({
      entityType: 'OUTBOUND_ORDER', entityId: id, action: 'START_PICKING',
      beforeData: { status: order.status }, afterData: { status: 'PICKING' },
      description: `出库单 ${order.orderNo} 开始拣货`,
    });

    return updated;
  }

  // ─── Action: Pick (拣货登记) ────────────────────────────────────────

  /**
   * Record a physical pick against one SKU on the order.
   *
   * This closes the PICKING → PICKED gap: `completePicking` requires every item to
   * satisfy `pickedQty >= requiredQty`, but before this endpoint existed NOTHING in
   * the codebase ever wrote `pickedQty` (it was read in three places and written in
   * none), so no order could progress past PICKING except by editing the database
   * directly — which is exactly what the E2E seeds did.
   *
   * Shaped after the two existing scan contracts, ReceivingOrdersService.receive and
   * OutboundOrdersService.pack: match by SKU, accumulate server-side, refuse to
   * exceed the required quantity.
   */
  async pick(id: string, body: PickOutboundItemDto) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({
        where: { id },
        include: { items: { include: { product: true } } },
      });
      if (!order) throw new NotFoundException('出库单不存在');

      // Picking is only meaningful once the order is actually being picked; any other
      // status means the picker's screen is out of date.
      if (order.status !== 'PICKING') {
        throw new StaleStateException(
          `出库单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, order.status)}」，无法拣货登记。请刷新页面。`,
        );
      }

      const item = order.items.find((i) => i.product.sku === body.sku);
      if (!item) throw new NotFoundException(`订单中不存在 SKU: ${body.sku}`);

      const newPickedQty = item.pickedQty + Number(body.qty);
      if (newPickedQty > item.requiredQty) {
        throw new BadRequestException(
          `拣货数量超出需求：已拣 ${item.pickedQty}，本次 ${body.qty}，需求 ${item.requiredQty}`,
        );
      }

      const updated = await tx.outboundItem.update({
        where: { id: item.id },
        data: { pickedQty: newPickedQty },
      });

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'PICK',
          beforeData: { sku: body.sku, pickedQty: item.pickedQty },
          afterData: { sku: body.sku, pickedQty: newPickedQty, requiredQty: item.requiredQty },
          description: `出库单 ${order.orderNo} 拣货 ${body.sku} × ${body.qty}（${newPickedQty}/${item.requiredQty}）`,
        },
        tx,
      );

      // Recomputed over the freshly written row so the caller can tell, in one
      // round trip, whether completePicking will now be accepted.
      const allPicked = order.items.every((i) =>
        i.id === item.id ? newPickedQty >= i.requiredQty : i.pickedQty >= i.requiredQty,
      );

      return {
        orderId: order.id,
        orderNo: order.orderNo,
        sku: body.sku,
        pickedQty: updated.pickedQty,
        requiredQty: item.requiredQty,
        allPicked,
        status: order.status,
      };
    });
  }

  // ─── Action: Complete Picking (拣货完成) ────────────────────────────

  async completePicking(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({
        where: { id },
        include: { items: true },
      });
      if (!order) throw new NotFoundException('出库单不存在');
      assertTransition(order.status, 'PICKED', OUTBOUND_TRANSITIONS, '出库单');

      // Verify all items have been picked
      const allPicked = order.items.every((i) => i.pickedQty >= i.requiredQty);
      if (!allPicked) {
        throw new BadRequestException('尚有未拣完的 SKU，无法完成拣货');
      }

      const updated = await tx.outboundOrder.update({
        where: { id },
        data: { status: 'PICKED' },
      });

      await this.opLog.log({
        entityType: 'OUTBOUND_ORDER', entityId: id, action: 'COMPLETE_PICKING',
        beforeData: { status: order.status }, afterData: { status: 'PICKED' },
        description: `出库单 ${order.orderNo} 拣货完成`,
      }, tx);

      return updated;
    });
  }

  // ─── Action: Start Packing (开始打包) ──────────────────────────────

  async startPacking(id: string) {
    const order = await this.findOrThrow(id);
    assertTransition(order.status, 'PACKING', OUTBOUND_TRANSITIONS, '出库单');

    const updated = await this.prisma.outboundOrder.update({
      where: { id },
      data: { status: 'PACKING' },
    });

    await this.opLog.log({
      entityType: 'OUTBOUND_ORDER', entityId: id, action: 'START_PACKING',
      beforeData: { status: order.status }, afterData: { status: 'PACKING' },
      description: `出库单 ${order.orderNo} 开始打包`,
    });

    return updated;
  }

  // ─── Action: Pack item (打包扫码) ──────────────────────────────────

  async pack(id: string, body: { sku: string; qty: number; boxNo?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({
        where: { id },
        include: { items: { include: { product: true } } },
      });

      if (!order) throw new NotFoundException('出库单不存在');

      if (order.status !== 'PACKING') {
        throw new StaleStateException(
          `出库单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, order.status)}」，无法打包扫码。请刷新页面。`,
        );
      }

      const item = order.items.find((i) => i.product.sku === body.sku);
      if (!item) throw new NotFoundException('订单中不存在该 SKU');

      if (item.packedQty + Number(body.qty) > item.requiredQty) {
        throw new BadRequestException('打包数量超出需求数量');
      }

      const updatedItem = await tx.outboundItem.update({
        where: { id: item.id },
        data: { packedQty: item.packedQty + Number(body.qty) },
      });

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'PACK',
          beforeData: { sku: body.sku, packedQty: item.packedQty },
          afterData: { sku: body.sku, packedQty: updatedItem.packedQty, requiredQty: item.requiredQty },
          description: `出库单 ${order.orderNo} 打包 ${body.sku} × ${body.qty}（${updatedItem.packedQty}/${item.requiredQty}）`,
        },
        tx,
      );

      return {
        orderId: order.id,
        orderNo: order.orderNo,
        sku: body.sku,
        packedQty: updatedItem.packedQty,
        requiredQty: item.requiredQty,
        boxNo: body.boxNo ?? 'BOX-AUTO',
        status: order.status,
      };
    });
  }

  // ─── Action: Complete Packing (打包完成) ────────────────────────────

  async completePacking(id: string, body: CompletePackingDto) {
    const weight = Number(body?.actualWeightKg);
    if (!Number.isFinite(weight) || weight <= 0) {
      throw new BadRequestException('请填写包裹实际重量（kg，大于 0）');
    }
    const dims = [body.lengthCm, body.widthCm, body.heightCm].map((v) =>
      v === undefined || v === null ? null : Number(v),
    );
    const given = dims.filter((v): v is number => v !== null);
    if (given.length !== 0 && given.length !== 3) {
      throw new BadRequestException('长、宽、高需同时填写或同时留空');
    }
    if (given.some((v) => !Number.isFinite(v) || v <= 0)) {
      throw new BadRequestException('长、宽、高必须大于 0（cm）');
    }
    const [lengthCm, widthCm, heightCm] = dims;

    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({
        where: { id },
        include: { items: true },
      });
      if (!order) throw new NotFoundException('出库单不存在');
      assertTransition(order.status, 'PACKED', OUTBOUND_TRANSITIONS, '出库单');

      const allPacked = order.items.every((i) => i.packedQty >= i.requiredQty);
      if (!allPacked) {
        throw new BadRequestException('尚有未打包完成的 SKU');
      }

      // packageBillingWeight stays NULL on purpose: billing applies its own
      // max(actual, volumetric) rule to what was measured here.
      const updated = await tx.outboundOrder.update({
        where: { id },
        data: {
          status: 'PACKED',
          packageActualWeight: weight,
          ...(lengthCm !== null
            ? { packageLength: lengthCm, packageWidth: widthCm, packageHeight: heightCm }
            : {}),
        },
      });

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'COMPLETE_PACKING',
          beforeData: { status: order.status },
          afterData: { status: 'PACKED', actualWeightKg: weight, lengthCm, widthCm, heightCm },
          description: `出库单 ${order.orderNo} 打包完成，重量 ${weight} kg`,
        },
        tx,
      );

      return updated;
    });
  }

  // ─── Action: Ship (签出发货) ────────────────────────────────────────

  async ship(id: string, body: ShipOutboundDto) {
    // Empty or whitespace-only means "not supplied", so the stored value still counts.
    const bodyCarrier = body?.carrier?.trim() || null;
    const bodyTracking = body?.trackingNo?.trim() || null;

    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({
        where: { id },
        include: { items: { include: { allocations: true } } },
      });
      if (!order) throw new NotFoundException('出库单不存在');
      assertTransition(order.status, 'SHIPPED', OUTBOUND_TRANSITIONS, '出库单');

      const carrier = bodyCarrier ?? order.carrier;
      const trackingNo = bodyTracking ?? order.trackingNo;
      if (!carrier) throw new BadRequestException('缺少承运商：请选择承运商后再发货');
      if (!trackingNo) throw new BadRequestException('缺少跟踪号：请填写跟踪号后再发货');
      // Only a carrier chosen at ship time is checked: billing finds the freight card by
      // exact carrier name, so an off-list name would ship an order that can never be
      // priced. Stored carriers came from imports and may be legitimate legacy values.
      if (bodyCarrier && !(await this.listCarriers(tx)).includes(bodyCarrier)) {
        throw new BadRequestException(`承运商「${bodyCarrier}」不在可选列表中，请从下拉列表选择`);
      }

      // Reserved stock physically leaves: frozen → gone (frozenQty & totalQty both decrease).
      for (const item of order.items) {
        for (const alloc of item.allocations) {
          const inv = await tx.inventory.findUnique({ where: { id: alloc.inventoryId } });
          if (!inv) continue;

          await tx.inventory.update({
            where: { id: inv.id },
            data: {
              frozenQty: inv.frozenQty - alloc.qty,
              totalQty: inv.totalQty - alloc.qty,
            },
          });

          await this.invTx.record(
            {
              warehouseId: inv.warehouseId,
              customerId: inv.customerId,
              productId: inv.productId,
              locationId: inv.locationId,
              batchNo: inv.batchNo ?? undefined,
              type: 'OUTBOUND',
              qtyBefore: inv.totalQty,
              qtyChange: -alloc.qty,
              qtyAfter: inv.totalQty - alloc.qty,
              refType: 'OUTBOUND_ORDER',
              refId: order.id,
              refNo: order.orderNo,
              reason: `出库发货(total) 出库单 ${order.orderNo}`,
            },
            tx,
          );
        }
      }

      const updated = await tx.outboundOrder.update({
        where: { id },
        // shippedAt is stamped HERE because billing's window filter reads this
        // column (BillsService, E4): before this fix nothing in production code
        // ever wrote it, so every real month would have billed empty.
        data: { status: 'SHIPPED', shippedAt: new Date(), carrier, trackingNo },
      });

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'SHIP',
          beforeData: { status: order.status, carrier: order.carrier, trackingNo: order.trackingNo },
          afterData: { status: 'SHIPPED', carrier, trackingNo },
          description: `出库单 ${order.orderNo} 签出发货（${carrier} ${trackingNo}）`,
        },
        tx,
      );

      return updated;
    });
  }

  // ─── Action: Sign (物流确认) ────────────────────────────────────────

  async sign(id: string) {
    const order = await this.findOrThrow(id);
    assertTransition(order.status, 'SIGNED', OUTBOUND_TRANSITIONS, '出库单');

    const updated = await this.prisma.outboundOrder.update({
      where: { id },
      data: { status: 'SIGNED' },
    });

    await this.opLog.log({
      entityType: 'OUTBOUND_ORDER', entityId: id, action: 'SIGN',
      beforeData: { status: order.status }, afterData: { status: 'SIGNED' },
      description: `出库单 ${order.orderNo} 物流确认`,
    });

    return updated;
  }

  // ─── Action: Mark Exception ─────────────────────────────────────────

  async markException(id: string, body: { type: string; reason?: string }) {
    // exceptionNo is generated inside the transaction, so a unique-constraint clash
    // is only recoverable by re-running the whole transaction.
    const MAX_TRIES = 5;

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const order = await tx.outboundOrder.findUnique({ where: { id } });
          if (!order) throw new NotFoundException('出库单不存在');
          assertTransition(order.status, 'EXCEPTION', OUTBOUND_TRANSITIONS, '出库单');

          // Release any reservations back to available before parking the order.
          await this.releaseAllocations(tx, order);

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
              reason: body.reason,
              status: 'OPEN',
            },
          });

          const updated = await tx.outboundOrder.update({
            where: { id },
            data: { status: 'EXCEPTION' },
          });

          await this.opLog.log(
            {
              entityType: 'OUTBOUND_ORDER', entityId: id, action: 'EXCEPTION',
              beforeData: { status: order.status },
              afterData: { status: 'EXCEPTION', exceptionNo, type: body.type, reason: body.reason ?? null },
              description: `出库单 ${order.orderNo} 标记异常 ${exceptionNo}（${body.type}${body.reason ? `：${body.reason}` : ''}）`,
            },
            tx,
          );

          return updated;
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
      assertTransition(order.status, 'CANCELLED', OUTBOUND_TRANSITIONS, '出库单');

      // Release any reservations back to available stock.
      await this.releaseAllocations(tx, order);

      const updated = await tx.outboundOrder.update({
        where: { id },
        data: { status: 'CANCELLED' },
      });

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'CANCEL',
          beforeData: { status: order.status }, afterData: { status: 'CANCELLED' },
          description: `出库单 ${order.orderNo} 已取消`,
        },
        tx,
      );

      return updated;
    });
  }

  // ─── Queries ────────────────────────────────────────────────────────

  /**
   * Carrier names an operator may choose at ship time: the carriers of ACTIVE
   * SHIPPING rate cards. Names only — prices, zones and customer assignments are
   * finance data and never leave this method. Billing matches OutboundOrder.carrier
   * to a card by exact name, so offering only these names keeps shipped orders
   * priceable. `db` lets ship() run the same lookup inside its transaction.
   */
  async listCarriers(db: any = this.prisma): Promise<string[]> {
    const rows: Array<{ carrier: string | null }> = await db.rateCard.findMany({
      where: { type: 'SHIPPING', status: 'ACTIVE', carrier: { not: null } },
      select: { carrier: true },
      distinct: ['carrier'],
      orderBy: { carrier: 'asc' },
    });
    return rows.map((r) => r.carrier).filter((c): c is string => !!c);
  }

  async pickingLists() {
    const orders = await this.prisma.outboundOrder.findMany({
      where: { status: { in: ['ALLOCATED', 'WAVE_ASSIGNED', 'PICKING'] } },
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
    const exceptions = await this.prisma.outboundException.findMany({
      include: { outboundOrder: true },
      orderBy: { createdAt: 'desc' },
    });

    return exceptions.map((ex) => ({
      id: ex.id,
      exceptionNo: ex.exceptionNo,
      orderNo: ex.outboundOrder?.orderNo,
      type: ex.type,
      reason: ex.reason,
      status: ex.status,
      createdAt: ex.createdAt,
    }));
  }

  /**
   * Handle an outbound exception: close it AND decide the order's fate in one step.
   *
   * RETRY → order back to PENDING with pick/pack progress and package measurements
   * reset, so it re-runs the whole flow (carrier/tracking kept: they describe the
   * shipment, not the attempt). CANCEL → order CANCELLED. Stock is not touched by
   * either: markException already released the reservations.
   *
   * Either way the order leaves its wave — a member stuck in the wrong status would
   * make the wave's release/cancel fail.
   *
   * The note is recorded in the OperationLog (OutboundException has no resolution
   * column); the audit row carries the actor and timestamp.
   */
  async resolveException(
    exceptionId: string,
    body: ResolveExceptionDto,
    actor: { role: string; sub?: string },
  ) {
    const action = body?.action;
    if (action !== 'RETRY' && action !== 'CANCEL') {
      throw new BadRequestException('请选择处理方式：重试或取消订单');
    }
    if (action === 'CANCEL' && !ORDER_CANCEL_ROLES.includes(actor.role)) {
      throw new ForbiddenException('只有仓库管理员可以取消订单，请选择重试或联系管理员');
    }
    const resolution = body.resolution?.trim() || null;

    return this.prisma.$transaction(async (tx) => {
      const ex = await tx.outboundException.findUnique({
        where: { id: exceptionId },
        include: { outboundOrder: true },
      });
      if (!ex) throw new NotFoundException('异常记录不存在');
      if (ex.status !== 'OPEN') throw new StaleStateException('该异常已被处理，请刷新页面。');

      const order = ex.outboundOrder;
      let orderStatus = order.status;
      if (order.status === 'CANCELLED') {
        // Cancelled from the list while the exception stayed OPEN: CANCEL just closes it.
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
        await tx.outboundOrder.update({
          where: { id: order.id },
          data: action === 'RETRY'
            ? {
                status: 'PENDING',
                packageActualWeight: null, packageLength: null, packageWidth: null,
                packageHeight: null, packageBillingWeight: null,
              }
            : { status: 'CANCELLED' },
        });
      }

      const memberships = await tx.waveOrder.findMany({ where: { outboundOrderId: order.id } });
      if (memberships.length) {
        await tx.waveOrder.deleteMany({ where: { outboundOrderId: order.id } });
        await tx.wave.updateMany({
          where: { id: { in: memberships.map((m: { waveId: string }) => m.waveId) } },
          data: { orderCount: { decrement: 1 } },
        });
      }

      const updated = await tx.outboundException.update({
        where: { id: exceptionId },
        data: { status: 'RESOLVED' },
      });

      const actionLabel = action === 'RETRY' ? '重试' : '取消订单';
      await this.opLog.log(
        {
          entityType: 'OUTBOUND_EXCEPTION', entityId: exceptionId, action: 'RESOLVE',
          beforeData: { status: 'OPEN' },
          afterData: { status: 'RESOLVED', action, resolution },
          description: `异常 ${ex.exceptionNo}（出库单 ${order.orderNo}）已处理：${actionLabel}${resolution ? `，${resolution}` : ''}`,
          operatorId: actor.sub,
        },
        tx,
      );
      if (orderStatus !== order.status) {
        await this.opLog.log(
          {
            entityType: 'OUTBOUND_ORDER', entityId: order.id,
            action: action === 'RETRY' ? 'EXCEPTION_RETRY' : 'CANCEL',
            beforeData: { status: order.status },
            afterData: { status: orderStatus, action, resolution, exceptionNo: ex.exceptionNo },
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
        type: updated.type,
        reason: updated.reason,
        status: updated.status,
        orderStatus,
        createdAt: updated.createdAt,
      };
    });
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
    order: { id: string; orderNo: string },
  ) {
    const items = await tx.outboundItem.findMany({
      where: { outboundOrderId: order.id },
      include: { allocations: true },
    });

    for (const item of items) {
      for (const alloc of item.allocations) {
        const inv = await tx.inventory.findUnique({ where: { id: alloc.inventoryId } });
        if (inv) {
          // frozen → available (totalQty unchanged: stock never left the building)
          await tx.inventory.update({
            where: { id: inv.id },
            data: {
              frozenQty: inv.frozenQty - alloc.qty,
              availableQty: inv.availableQty + alloc.qty,
            },
          });

          await this.invTx.record(
            {
              warehouseId: inv.warehouseId,
              customerId: inv.customerId,
              productId: inv.productId,
              locationId: inv.locationId,
              batchNo: inv.batchNo ?? undefined,
              type: 'UNFREEZE',
              qtyBefore: inv.availableQty,
              qtyChange: alloc.qty,
              qtyAfter: inv.availableQty + alloc.qty,
              refType: 'OUTBOUND_ORDER',
              refId: order.id,
              refNo: order.orderNo,
              reason: `释放预留(available) 出库单 ${order.orderNo}`,
            },
            tx,
          );
        }

        await tx.outboundAllocation.delete({ where: { id: alloc.id } });
      }
    }
  }

  private async findOrThrow(id: string) {
    const order = await this.prisma.outboundOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('出库单不存在');
    return order;
  }
}