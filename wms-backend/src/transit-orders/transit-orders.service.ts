import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { assertTransition, TRANSIT_TRANSITIONS } from '../common/state-machine';
import { StaleStateException } from '../common/stale-state.exception';
import { dailyPrefix, nextDocNo, isUniqueViolation } from '../common/doc-no';
import { scopedWarehouseId, assertWarehouseAccess, resolveScopedWarehouseForWrite } from '../common/warehouse-scope';
import { CreateTransitOrderDto, ReceiveTransitItemDto } from './dto/transit-order.dto';

@Injectable()
export class TransitOrdersService {
  constructor(
    private prisma: PrismaService,
    private opLog: OperationLogService,
  ) {}

  async list(query: { page?: number; pageSize?: number; status?: string }) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);

    const wh = scopedWarehouseId();
    const where: any = {};
    if (query.status) where.status = query.status;
    if (wh) where.warehouseId = wh;

    const [data, total] = await Promise.all([
      this.prisma.transitOrder.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          customer: true,
          items: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.transitOrder.count({ where }),
    ]);

    return {
      data: data.map((order) => ({
        ...order,
        customerName: order.customer?.name,
        totalItems: order.items.reduce((acc, item) => acc + item.expectedQty, 0),
      })),
      pagination: { page, pageSize, total },
    };
  }

  async create(dto: CreateTransitOrderDto) {
    const customerId = dto?.customerId?.trim();
    const warehouseId = resolveScopedWarehouseForWrite(dto?.warehouseId?.trim());
    if (!customerId) throw new BadRequestException('客户不能为空（customerId）');
    if (!warehouseId) throw new BadRequestException('仓库不能为空（warehouseId）');
    if (!Array.isArray(dto?.items) || dto.items.length === 0) {
      throw new BadRequestException('中转单至少包含 1 个明细行');
    }

    const seenProducts = new Set<string>();
    const normalizedItems: Array<{ productId: string; expectedQty: number }> = [];
    for (const item of dto.items) {
      const productId = item?.productId?.trim();
      if (!productId) throw new BadRequestException('商品不能为空（productId）');
      if (seenProducts.has(productId)) {
        throw new BadRequestException(`存在重复商品行: ${productId}`);
      }
      seenProducts.add(productId);
      const expectedQty = Number(item?.expectedQty);
      if (!Number.isInteger(expectedQty) || expectedQty < 1) {
        throw new BadRequestException('预期数量必须为正整数');
      }
      normalizedItems.push({ productId, expectedQty });
    }

    const [customer, warehouse] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } }),
      this.prisma.warehouse.findUnique({ where: { id: warehouseId }, select: { id: true } }),
    ]);
    if (!customer) throw new NotFoundException('客户不存在');
    if (!warehouse) throw new NotFoundException('仓库不存在');

    const productIds = normalizedItems.map((i) => i.productId);
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds } },
      select: { id: true, sku: true, customerId: true },
    });
    if (products.length !== productIds.length) {
      const found = new Set(products.map((p) => p.id));
      const missing = productIds.filter((id) => !found.has(id));
      throw new BadRequestException(`商品不存在: ${missing.join(', ')}`);
    }
    const wrongOwner = products.filter((p) => p.customerId !== customerId);
    if (wrongOwner.length > 0) {
      throw new BadRequestException(
        `商品不属于所选客户: ${wrongOwner.map((p) => p.sku).join(', ')}`,
      );
    }

    const prefix = dailyPrefix('TR');
    const trackingNo = dto.trackingNo?.trim() || null;
    const MAX_TRIES = 5;

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const last = await tx.transitOrder.findFirst({
            where: { orderNo: { startsWith: prefix } },
            orderBy: { orderNo: 'desc' },
            select: { orderNo: true },
          });
          const orderNo = nextDocNo(prefix, last?.orderNo ?? null);

          const order = await tx.transitOrder.create({
            data: {
              orderNo,
              customerId,
              warehouseId,
              trackingNo,
              status: 'PENDING',
              items: { create: normalizedItems },
            },
            include: { items: true },
          });

          await this.opLog.log(
            {
              entityType: 'TRANSIT_ORDER',
              entityId: order.id,
              action: 'CREATE',
              beforeData: {},
              afterData: {
                orderNo,
                status: 'PENDING',
                itemCount: order.items.length,
              },
              description: `中转单 ${orderNo} 创建`,
            },
            tx,
          );

          return order;
        });
      } catch (e) {
        if (isUniqueViolation(e) && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    throw new BadRequestException('生成中转单号冲突，请重试');
  }

  async detail(id: string) {
    const order = await this.prisma.transitOrder.findUnique({
      where: { id },
      include: {
        customer: true,
        items: {
          include: { product: true },
        },
        boxes: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!order) throw new NotFoundException('Transit order not found');
    assertWarehouseAccess(order.warehouseId);
    return order;
  }

  async receive(id: string, items: ReceiveTransitItemDto[]) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new BadRequestException('收货明细不能为空');
    }
    const seenProducts = new Set<string>();
    const normalizedItems: Array<{ productId: string; qty: number }> = [];
    for (const inputItem of items) {
      const productId = inputItem?.productId?.trim();
      if (!productId) throw new BadRequestException('商品不能为空（productId）');
      if (seenProducts.has(productId)) {
        throw new BadRequestException(`存在重复收货商品行: ${productId}`);
      }
      seenProducts.add(productId);
      const qty = Number(inputItem?.qty);
      if (!Number.isInteger(qty) || qty < 1) {
        throw new BadRequestException('收货数量必须为正整数');
      }
      normalizedItems.push({ productId, qty });
    }

    return this.prisma.$transaction(async (tx) => {
      // Claim PENDING → RECEIVED first to acquire the row lock and avoid torn
      // READ COMMITTED reads between TransitOrder and TransitItem. If validation
      // below fails, throwing rolls the status update back cleanly.
      const claimed = await tx.transitOrder.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'RECEIVED' },
      });
      if (claimed.count === 0) {
        const existing = await tx.transitOrder.findUnique({
          where: { id },
          select: { status: true },
        });
        if (!existing) throw new NotFoundException('Transit order not found');
        assertTransition(existing.status, 'RECEIVED', TRANSIT_TRANSITIONS, '中转单');
        throw new StaleStateException('中转单当前状态已变更，无法重复收货。请刷新页面。');
      }

      const order = await tx.transitOrder.findUniqueOrThrow({
        where: { id },
        include: { items: { include: { product: { select: { sku: true } } } } },
      });
      assertWarehouseAccess(order.warehouseId);

      // Pre-validate every row before mutating item quantities.
      const matched: Array<{
        itemId: string;
        sku: string;
        qty: number;
        expectedQty: number;
      }> = [];
      for (const inputItem of normalizedItems) {
        const item = order.items.find((i) => i.productId === inputItem.productId);
        if (!item) {
          throw new BadRequestException(`Product ${inputItem.productId} not found in order`);
        }
        const newActualQty = item.actualQty + inputItem.qty;
        if (newActualQty > item.expectedQty) {
          throw new BadRequestException(
            `收货数量超出预期：${item.product.sku} 已收 ${item.actualQty}，本次 ${inputItem.qty}，预期 ${item.expectedQty}`,
          );
        }
        matched.push({
          itemId: item.id,
          sku: item.product.sku,
          qty: inputItem.qty,
          expectedQty: item.expectedQty,
        });
      }

      const counted: Array<{ sku: string; qty: number; actualQty: number; expectedQty: number }> = [];
      for (const m of matched) {
        const updated = await tx.transitItem.update({
          where: { id: m.itemId },
          data: { actualQty: { increment: m.qty } },
        });
        counted.push({
          sku: m.sku,
          qty: m.qty,
          actualQty: updated.actualQty,
          expectedQty: m.expectedQty,
        });
      }

      // Same transaction as the change, so the two cannot disagree. The operator
      // is filled in by OperationLogService from the current request.
      await this.opLog.log(
        {
          entityType: 'TRANSIT_ORDER',
          entityId: id,
          action: 'RECEIVE',
          beforeData: { status: 'PENDING' },
          afterData: { status: 'RECEIVED', items: counted },
          description: `中转单 ${order.orderNo} 收货：${counted.map((c) => `${c.sku} × ${c.qty}`).join('，')}`,
        },
        tx,
      );

      return tx.transitOrder.findUniqueOrThrow({
        where: { id },
        include: { items: true },
      });
    });
  }

  async ship(id: string, trackingNo: string) {
    const trimmed = typeof trackingNo === 'string' ? trackingNo.trim() : '';
    if (!trimmed) {
      throw new BadRequestException('物流单号不能为空');
    }

    return this.prisma.$transaction(async (tx) => {
      const order = await tx.transitOrder.findUnique({ where: { id } });
      if (!order) throw new NotFoundException('Transit order not found');
      assertWarehouseAccess(order.warehouseId);
      assertTransition(order.status, 'SHIPPED', TRANSIT_TRANSITIONS, '中转单');

      const claimed = await tx.transitOrder.updateMany({
        where: { id, status: 'RECEIVED' },
        data: { status: 'SHIPPED', trackingNo: trimmed },
      });
      if (claimed.count === 0) {
        throw new StaleStateException('中转单当前状态已变更，无法重复发货。请刷新页面。');
      }

      await this.opLog.log(
        {
          entityType: 'TRANSIT_ORDER',
          entityId: id,
          action: 'SHIP',
          beforeData: { status: order.status, trackingNo: order.trackingNo },
          afterData: { status: 'SHIPPED', trackingNo: trimmed },
          description: `中转单 ${order.orderNo} 发货（${trimmed}）`,
        },
        tx,
      );

      return tx.transitOrder.findUniqueOrThrow({ where: { id } });
    });
  }
}
