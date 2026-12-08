import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * P2-01: Multi-tenant Customer Portal service.
 * Every single query unconditionally scopes to `customerId` derived from the live
 * authenticated User row (never from query/path parameters).
 */
@Injectable()
export class PortalService {
  constructor(private readonly prisma: PrismaService) {}

  async summary(customerId: string) {
    const [customer, invAgg, skuGroups, pendingOrders, shippedOrders, unpaidBills, openReturns] =
      await Promise.all([
        this.prisma.customer.findUnique({
          where: { id: customerId },
          select: { id: true, code: true, name: true, balance: true, settlementType: true, creditLimit: true },
        }),
        this.prisma.inventory.aggregate({
          where: { customerId, totalQty: { gt: 0 } },
          _sum: { totalQty: true, availableQty: true, frozenQty: true },
        }),
        this.prisma.inventory.findMany({
          where: { customerId, totalQty: { gt: 0 } },
          distinct: ['productId'],
          select: { productId: true },
        }),
        this.prisma.outboundOrder.count({
          where: { customerId, status: { in: ['PENDING', 'ALLOCATED', 'WAVE_ASSIGNED', 'PICKING', 'PICKED', 'PACKING', 'PACKED'] } },
        }),
        this.prisma.outboundOrder.count({
          where: { customerId, status: { in: ['SHIPPED', 'SIGNED'] } },
        }),
        this.prisma.customerBill.count({
          where: { customerId, status: { not: 'paid' } },
        }),
        this.prisma.returnOrder.count({
          where: { customerId, status: { in: ['EXPECTED', 'RECEIVED', 'INSPECTING'] } },
        }),
      ]);

    if (!customer) throw new NotFoundException('关联客户档案不存在');

    return {
      customer: {
        ...customer,
        balance: Number(customer.balance),
        creditLimit: Number(customer.creditLimit),
      },
      inventory: {
        totalSkus: skuGroups.length,
        totalQty: invAgg._sum.totalQty ?? 0,
        availableQty: invAgg._sum.availableQty ?? 0,
        frozenQty: invAgg._sum.frozenQty ?? 0,
      },
      orders: {
        inProgress: pendingOrders,
        shipped: shippedOrders,
      },
      unpaidBills,
      openReturns,
    };
  }

  async listInventory(customerId: string, query: { page?: number; pageSize?: number; sku?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const where: any = { customerId, totalQty: { gt: 0 } };
    if (query.sku?.trim()) {
      where.product = { sku: { contains: query.sku.trim(), mode: 'insensitive' } };
    }
    const [rows, total] = await Promise.all([
      this.prisma.inventory.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { inboundDate: 'asc' }],
        include: {
          warehouse: { select: { code: true, name: true } },
          product: { select: { sku: true, name: true, safetyStock: true } },
          location: { select: { code: true } },
        },
      }),
      this.prisma.inventory.count({ where }),
    ]);
    return {
      data: rows.map((r) => ({
        id: r.id,
        warehouseCode: r.warehouse.code,
        warehouseName: r.warehouse.name,
        sku: r.product.sku,
        productName: r.product.name,
        locationCode: r.location.code,
        batchNo: r.batchNo,
        expiryDate: r.expiryDate,
        inventoryStatus: r.inventoryStatus,
        availableQty: r.availableQty,
        frozenQty: r.frozenQty,
        totalQty: r.totalQty,
        inboundDate: r.inboundDate,
      })),
      pagination: { page, pageSize, total },
    };
  }

  async listOrders(customerId: string, query: { page?: number; pageSize?: number; status?: string; keyword?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const where: any = { customerId };
    if (query.status?.trim()) where.status = query.status.trim();
    if (query.keyword?.trim()) {
      const kw = query.keyword.trim();
      where.OR = [
        { orderNo: { contains: kw, mode: 'insensitive' } },
        { customerRef: { contains: kw, mode: 'insensitive' } },
        { trackingNo: { contains: kw, mode: 'insensitive' } },
      ];
    }
    const [rows, total] = await Promise.all([
      this.prisma.outboundOrder.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          orderNo: true,
          customerRef: true,
          status: true,
          carrier: true,
          trackingNo: true,
          recipientName: true,
          recipientProvince: true,
          recipientCountry: true,
          shippedAt: true,
          createdAt: true,
          warehouse: { select: { code: true, name: true } },
        },
      }),
      this.prisma.outboundOrder.count({ where }),
    ]);
    return { data: rows, pagination: { page, pageSize, total } };
  }

  async getOrder(customerId: string, orderId: string) {
    const order = await this.prisma.outboundOrder.findFirst({
      where: { id: orderId, customerId },
      include: {
        warehouse: { select: { code: true, name: true } },
        items: { include: { product: { select: { sku: true, name: true } } } },
      },
    });
    if (!order) throw new NotFoundException('订单不存在或无权访问');
    return order;
  }

  async listBills(customerId: string, query: { page?: number; pageSize?: number; period?: string; status?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const where: any = { customerId };
    if (query.period?.trim()) where.period = query.period.trim();
    if (query.status?.trim()) where.status = query.status.trim();
    const [rows, total] = await Promise.all([
      this.prisma.customerBill.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.customerBill.count({ where }),
    ]);
    return {
      data: rows.map((b) => ({ ...b, amount: Number(b.amount) })),
      pagination: { page, pageSize, total },
    };
  }

  async getBill(customerId: string, billId: string) {
    const bill = await this.prisma.customerBill.findFirst({
      where: { id: billId, customerId },
      include: { items: true },
    });
    if (!bill) throw new NotFoundException('账单不存在或无权访问');
    return {
      ...bill,
      amount: Number(bill.amount),
      items: bill.items.map((it) => ({
        ...it,
        unitPrice: Number(it.unitPrice),
        totalAmount: Number(it.totalAmount),
      })),
    };
  }

  async listReturns(customerId: string, query: { page?: number; pageSize?: number; status?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const where: any = { customerId };
    if (query.status?.trim()) where.status = query.status.trim();
    const [rows, total] = await Promise.all([
      this.prisma.returnOrder.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: {
          warehouse: { select: { code: true, name: true } },
          items: { include: { product: { select: { sku: true, name: true } } } },
        },
      }),
      this.prisma.returnOrder.count({ where }),
    ]);
    return { data: rows, pagination: { page, pageSize, total } };
  }
}
