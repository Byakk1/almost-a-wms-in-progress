import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OutboundOrdersService } from '../outbound-orders/outbound-orders.service';
import { ReceivingOrdersService } from '../receiving-orders/receiving-orders.service';
import { PrintingService } from '../printing/printing.service';
import { approxBase64Bytes, MAX_LABEL_BYTES, sanitizeBase64Payload } from '../common/base64.util';

/**
 * P2-01: Multi-tenant Customer Portal service.
 * Every single query unconditionally scopes to `customerId` derived from the live
 * authenticated User row (never from query/path parameters).
 */
@Injectable()
export class PortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outboundOrders: OutboundOrdersService,
    private readonly receivingOrders: ReceivingOrdersService,
    private readonly printing: PrintingService,
  ) {}

  async summary(customerId: string) {
    const [customer, invAgg, skuGroups, pendingOrders, shippedOrders, unpaidBills, openReturns] =
      await Promise.all([
        this.prisma.customer.findUnique({
          where: { id: customerId },
          select: {
            id: true,
            code: true,
            name: true,
            balance: true,
            frozenBalance: true,
            settlementType: true,
            creditLimit: true,
            billingCurrency: true,
          },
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
        frozenBalance: Number(customer.frozenBalance ?? 0),
        creditLimit: Number(customer.creditLimit),
        availableFunds:
          Math.round(
            (Number(customer.balance) - Number(customer.frozenBalance ?? 0) + Number(customer.creditLimit) + Number.EPSILON) * 100,
          ) / 100,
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

  // ─── Phase 4: Interactive Self-Service Portal Capabilities ───────────

  async listProducts(customerId: string) {
    return this.prisma.product.findMany({
      where: { customerId },
      select: { id: true, sku: true, name: true, nameZh: true, nameEn: true, barcode: true, weight: true, weightUnit: true },
      orderBy: { sku: 'asc' },
      take: 200,
    });
  }

  async listWarehouses() {
    return this.prisma.warehouse.findMany({
      where: { isActive: true },
      select: { id: true, code: true, name: true, address: true },
      orderBy: { code: 'asc' },
    });
  }

  async listTransactions(customerId: string) {
    const rows = await this.prisma.customerTransaction.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map((r) => ({
      ...r,
      amount: Number(r.amount),
      balanceBefore: r.balanceBefore !== null ? Number(r.balanceBefore) : null,
      balanceAfter: r.balanceAfter !== null ? Number(r.balanceAfter) : null,
    }));
  }

  async createReceivingOrder(
    customerId: string,
    body: {
      warehouseId: string;
      trackingNo?: string;
      storageType?: string;
      items: Array<{ productId: string; expectedQty: number }>;
    },
  ) {
    if (!body.warehouseId) throw new BadRequestException('请选择入库仓库');
    if (!body.items?.length) throw new BadRequestException('请至少添加一条商品明细');
    const expectedQuantity = body.items.reduce((s, i) => s + Math.max(0, Number(i.expectedQty || 0)), 0);
    if (expectedQuantity <= 0) throw new BadRequestException('预计入库数量必须大于 0');

    return this.receivingOrders.create({
      customerId,
      warehouseId: body.warehouseId,
      trackingNo: body.trackingNo,
      expectedQuantity,
      storageType: body.storageType || 'DROPSHIP',
      items: body.items.map((i) => ({ productId: i.productId, expectedQty: Number(i.expectedQty) })),
    });
  }

  async createOutboundOrder(
    customerId: string,
    body: {
      warehouseId: string;
      customerRef?: string;
      carrier?: string;
      trackingNo?: string;
      recipientName: string;
      recipientPhone?: string;
      recipientCountry?: string;
      recipientProvince?: string;
      recipientCity?: string;
      recipientZip?: string;
      recipientAddress1?: string;
      remark?: string;
      items: Array<{ productId: string; requiredQty: number }>;
    },
  ) {
    if (!body.warehouseId) throw new BadRequestException('请选择发货仓库');
    if (!body.items?.length) throw new BadRequestException('请至少添加一条商品明细');

    // Phase 4 + P0-1 Guardrail: Credit / Balance / FrozenBalance check before self-service outbound order creation
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, balance: true, frozenBalance: true, creditLimit: true, billingCurrency: true, enforcePrepaidHold: true },
    });
    if (!customer) throw new NotFoundException('关联客户档案不存在');
    const availableFunds =
      Math.round(
        (Number(customer.balance) - Number(customer.frozenBalance ?? 0) + Number(customer.creditLimit) + Number.EPSILON) * 100,
      ) / 100;
    const prepaidBlock =
      customer.enforcePrepaidHold === true ? availableFunds <= 0 : availableFunds < 0;
    if (customer.enforcePrepaidHold !== false && prepaidBlock) {
      throw new BadRequestException(
        `当前可用余额与信用额度不足（余额 ${Number(customer.balance)} - 已冻结 ${Number(customer.frozenBalance ?? 0)} + 额度 ${Number(customer.creditLimit)} = ${availableFunds} ${customer.billingCurrency}），请先提交付款水单充值或申请提升信用额度`,
      );
    }

    // Strict tenant ownership check on all SKUs before delegating to OutboundOrdersService
    const productIds = [...new Set(body.items.map((i) => i.productId))];
    const owned = await this.prisma.product.findMany({
      where: { id: { in: productIds }, customerId },
      select: { id: true },
    });
    if (owned.length !== productIds.length) {
      throw new BadRequestException('仅允许使用本客户名下的 SKU 创建出库订单');
    }

    return this.outboundOrders.create({
      customerId,
      warehouseId: body.warehouseId,
      orderSource: 'PORTAL',
      customerRef: body.customerRef,
      carrier: body.carrier,
      trackingNo: body.trackingNo,
      recipientName: body.recipientName,
      recipientPhone: body.recipientPhone,
      recipientCountry: body.recipientCountry || 'CA',
      recipientProvince: body.recipientProvince,
      recipientCity: body.recipientCity,
      recipientZip: body.recipientZip,
      recipientAddress1: body.recipientAddress1,
      remark: body.remark,
      items: body.items.map((i) => ({ productId: i.productId, requiredQty: Number(i.requiredQty) })),
    } as any);
  }

  async uploadOrderLabel(
    customerId: string,
    orderId: string,
    body: { fileName: string; format?: string; contentBase64: string; carrier?: string; trackingNo?: string },
    userId: string,
  ) {
    const order = await this.prisma.outboundOrder.findFirst({
      where: { id: orderId, customerId },
      select: { id: true, status: true, warehouseId: true, carrier: true, trackingNo: true },
    });
    if (!order) throw new NotFoundException('订单不存在或无权访问');
    if (order.status === 'CANCELLED') {
      throw new BadRequestException('已取消订单不可上传面单');
    }
    const cleanBase64 = sanitizeBase64Payload(body.contentBase64);
    if (!body.fileName?.trim() || !cleanBase64) {
      throw new BadRequestException('请提供面单文件名与 Base64 内容');
    }
    if (approxBase64Bytes(cleanBase64) > MAX_LABEL_BYTES) {
      throw new BadRequestException('面单文件过大，单文件上限 2MB');
    }
    const format = (body.format || 'PDF').toUpperCase();
    if (!['PDF', 'ZPL', 'PNG'].includes(format)) {
      throw new BadRequestException('仅支持 PDF / ZPL / PNG 面单格式');
    }

    const label = await this.prisma.orderLabel.create({
      data: {
        outboundOrderId: order.id,
        warehouseId: order.warehouseId,
        source: 'UPLOADED',
        format,
        fileName: body.fileName.trim(),
        contentBase64: cleanBase64,
        carrier: body.carrier?.trim() || order.carrier || null,
        trackingNo: body.trackingNo?.trim() || order.trackingNo || null,
        uploadedBy: userId,
      },
    });

    if (body.trackingNo?.trim() && !order.trackingNo) {
      await this.prisma.outboundOrder.update({
        where: { id: order.id },
        data: {
          trackingNo: body.trackingNo.trim(),
          ...(body.carrier?.trim() ? { carrier: body.carrier.trim() } : {}),
        },
      });
    }

    return label;
  }
}
