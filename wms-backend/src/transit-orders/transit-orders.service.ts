import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';

@Injectable()
export class TransitOrdersService {
  constructor(
    private prisma: PrismaService,
    private opLog: OperationLogService,
  ) {}

  async list(query: { page?: number; pageSize?: number; status?: string }) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);

    const where = query.status ? { status: query.status } : {};

    const [data, total] = await Promise.all([
      this.prisma.transitOrder.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          customer: true,
          items: true
        },
        orderBy: { createdAt: 'desc' }
      }),
      this.prisma.transitOrder.count({ where })
    ]);

    return {
      data: data.map(order => ({
        ...order,
        customerName: order.customer?.name,
        totalItems: order.items.reduce((acc, item) => acc + item.expectedQty, 0)
      })),
      pagination: { page, pageSize, total }
    };
  }

  async detail(id: string) {
    const order = await this.prisma.transitOrder.findUnique({
      where: { id },
      include: {
        customer: true,
        items: {
          include: { product: true }
        }
      }
    });

    if (!order) throw new NotFoundException('Transit order not found');
    return order;
  }

  async receive(id: string, items: Array<{ productId: string; qty: number }>) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.transitOrder.findUnique({
        where: { id },
        include: { items: { include: { product: { select: { sku: true } } } } }
      });

      if (!order) throw new NotFoundException('Transit order not found');
      if (order.status !== 'PENDING') throw new BadRequestException(`Cannot receive in status ${order.status}`);

      const counted: Array<{ sku: string; qty: number; actualQty: number; expectedQty: number }> = [];
      for (const inputItem of items) {
        const item = order.items.find(i => i.productId === inputItem.productId);
        if (!item) throw new BadRequestException(`Product ${inputItem.productId} not found in order`);
        
        const updated = await tx.transitItem.update({
          where: { id: item.id },
          data: { actualQty: item.actualQty + inputItem.qty }
        });
        counted.push({
          sku: item.product.sku, qty: inputItem.qty,
          actualQty: updated.actualQty, expectedQty: item.expectedQty,
        });
      }

      const updatedOrder = await tx.transitOrder.update({
        where: { id },
        data: { status: 'RECEIVED' },
        include: { items: true }
      });

      // Same transaction as the change, so the two cannot disagree. The operator
      // is filled in by OperationLogService from the current request.
      await this.opLog.log(
        {
          entityType: 'TRANSIT_ORDER', entityId: id, action: 'RECEIVE',
          beforeData: { status: order.status },
          afterData: { status: 'RECEIVED', items: counted },
          description: `中转单 ${order.orderNo} 收货：${counted.map((c) => `${c.sku} × ${c.qty}`).join('，')}`,
        },
        tx,
      );

      return updatedOrder;
    });
  }

  async ship(id: string, trackingNo: string) {
    const order = await this.prisma.transitOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Transit order not found');
    if (order.status !== 'RECEIVED') throw new BadRequestException('Order must be received before it can be shipped');

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.transitOrder.update({
        where: { id },
        data: {
          status: 'SHIPPED',
          trackingNo
        }
      });

      await this.opLog.log(
        {
          entityType: 'TRANSIT_ORDER', entityId: id, action: 'SHIP',
          beforeData: { status: order.status, trackingNo: order.trackingNo },
          afterData: { status: 'SHIPPED', trackingNo },
          description: `中转单 ${order.orderNo} 发货（${trackingNo}）`,
        },
        tx,
      );

      return updated;
    });
  }
}
