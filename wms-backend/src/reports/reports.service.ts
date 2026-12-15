import { BadRequestException, forwardRef, Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NO_WAREHOUSE_SENTINEL, scopedWarehouseId } from '../common/warehouse-scope';
import { ExportsService } from '../exports/exports.service';
import { ExportReportDto } from './dto/reports.dto';
import type { Actor } from '../users/users.service';

export interface ReportFilter {
  startDate?: string;
  endDate?: string;
  customerId?: string;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => ExportsService))
    private readonly exportsService: ExportsService,
  ) {}

  /**
   * Resolve warehouse scope safely for both HTTP calls (`explicitWarehouseScope === undefined` -> ALS)
   * and background worker calls (`explicitWarehouseScope === string | null` -> never touch ALS).
   */
  private resolveScope(explicitWarehouseScope?: string | null): string | undefined {
    if (explicitWarehouseScope !== undefined) {
      return explicitWarehouseScope ?? undefined;
    }
    return scopedWarehouseId();
  }

  private resolveDateRange(filter: ReportFilter) {
    const end = filter.endDate ? new Date(`${filter.endDate.slice(0, 10)}T23:59:59.999Z`) : new Date();
    const start = filter.startDate
      ? new Date(`${filter.startDate.slice(0, 10)}T00:00:00.000Z`)
      : new Date(end.getTime() - 29 * 24 * 60 * 60 * 1000);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
      throw new BadRequestException('日期区间无效');
    }
    const daySpan = Math.max(1, Math.round((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)) + 1);
    return { start, end, daySpan };
  }

  // 1. 仓库日报表
  async dailySummary(filter: ReportFilter, explicitWarehouseScope?: string | null) {
    const scope = this.resolveScope(explicitWarehouseScope);
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const { start, end } = this.resolveDateRange(filter);

    const [receivings, outbounds, returns] = await Promise.all([
      this.prisma.receivingOrder.findMany({
        where: {
          ...(scope ? { warehouseId: scope } : {}),
          ...(filter.customerId ? { customerId: filter.customerId } : {}),
          createdAt: { gte: start, lte: end },
        },
        select: { createdAt: true, actualQuantity: true, expectedQuantity: true, status: true },
      }),
      this.prisma.outboundOrder.findMany({
        where: {
          ...(scope ? { warehouseId: scope } : {}),
          ...(filter.customerId ? { customerId: filter.customerId } : {}),
          createdAt: { gte: start, lte: end },
        },
        select: {
          createdAt: true,
          shippedAt: true,
          status: true,
          items: { select: { requiredQty: true, shippedQty: true } },
        },
      }),
      this.prisma.returnOrder.findMany({
        where: {
          ...(scope ? { warehouseId: scope } : {}),
          ...(filter.customerId ? { customerId: filter.customerId } : {}),
          createdAt: { gte: start, lte: end },
        },
        select: { createdAt: true, receivedQty: true },
      }),
    ]);

    const byDay = new Map<
      string,
      {
        date: string;
        inboundOrders: number;
        receivedUnits: number;
        outboundCreated: number;
        outboundShipped: number;
        shippedUnits: number;
        returnOrders: number;
        returnUnits: number;
      }
    >();
    const touch = (date: string) => {
      let row = byDay.get(date);
      if (!row) {
        row = {
          date,
          inboundOrders: 0,
          receivedUnits: 0,
          outboundCreated: 0,
          outboundShipped: 0,
          shippedUnits: 0,
          returnOrders: 0,
          returnUnits: 0,
        };
        byDay.set(date, row);
      }
      return row;
    };

    for (const r of receivings) {
      const d = touch(isoDay(r.createdAt));
      d.inboundOrders += 1;
      d.receivedUnits += r.actualQuantity ?? 0;
    }
    for (const o of outbounds) {
      const dc = touch(isoDay(o.createdAt));
      dc.outboundCreated += 1;
      if (o.shippedAt && (o.status === 'SHIPPED' || o.status === 'SIGNED')) {
        const ds = touch(isoDay(o.shippedAt));
        ds.outboundShipped += 1;
        ds.shippedUnits += o.items.reduce((s, it) => s + (it.shippedQty || it.requiredQty), 0);
      }
    }
    for (const ret of returns) {
      const dr = touch(isoDay(ret.createdAt));
      dr.returnOrders += 1;
      dr.returnUnits += ret.receivedQty ?? 0;
    }

    return [...byDay.values()].sort((a, b) => b.date.localeCompare(a.date));
  }

  // 2. 日发货量统计
  async dailyShipments(filter: ReportFilter, explicitWarehouseScope?: string | null) {
    const scope = this.resolveScope(explicitWarehouseScope);
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const { start, end } = this.resolveDateRange(filter);

    const orders = await this.prisma.outboundOrder.findMany({
      where: {
        ...(scope ? { warehouseId: scope } : {}),
        ...(filter.customerId ? { customerId: filter.customerId } : {}),
        status: { in: ['SHIPPED', 'SIGNED'] },
        shippedAt: { gte: start, lte: end },
      },
      select: {
        shippedAt: true,
        carrier: true,
        packageActualWeight: true,
        packageBillingWeight: true,
        items: { select: { requiredQty: true, shippedQty: true } },
      },
    });

    const grouped = new Map<
      string,
      {
        date: string;
        carrier: string;
        orderCount: number;
        totalUnits: number;
        totalActualWeightKg: number;
        totalBillingWeightKg: number;
      }
    >();

    for (const o of orders) {
      if (!o.shippedAt) continue;
      const date = isoDay(o.shippedAt);
      const carrier = o.carrier || 'UNASSIGNED';
      const key = `${date}|${carrier}`;
      const cur = grouped.get(key) ?? {
        date,
        carrier,
        orderCount: 0,
        totalUnits: 0,
        totalActualWeightKg: 0,
        totalBillingWeightKg: 0,
      };
      cur.orderCount += 1;
      cur.totalUnits += o.items.reduce((s, it) => s + (it.shippedQty || it.requiredQty), 0);
      cur.totalActualWeightKg = round2(cur.totalActualWeightKg + Number(o.packageActualWeight ?? 0));
      cur.totalBillingWeightKg = round2(
        cur.totalBillingWeightKg + Number(o.packageBillingWeight ?? o.packageActualWeight ?? 0),
      );
      grouped.set(key, cur);
    }

    return [...grouped.values()].sort(
      (a, b) => b.date.localeCompare(a.date) || b.orderCount - a.orderCount,
    );
  }

  // 3. 日发货费用统计
  async dailyShippingFees(filter: ReportFilter, explicitWarehouseScope?: string | null) {
    const scope = this.resolveScope(explicitWarehouseScope);
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const { start, end } = this.resolveDateRange(filter);

    const [orders, consumptions] = await Promise.all([
      this.prisma.outboundOrder.findMany({
        where: {
          ...(scope ? { warehouseId: scope } : {}),
          ...(filter.customerId ? { customerId: filter.customerId } : {}),
          status: { in: ['SHIPPED', 'SIGNED'] },
          shippedAt: { gte: start, lte: end },
        },
        select: {
          shippedAt: true,
          carrier: true,
          fee: true,
          customer: { select: { code: true, name: true } },
        },
      }),
      this.prisma.packagingConsumption.findMany({
        where: {
          ...(scope ? { warehouseId: scope } : {}),
          ...(filter.customerId ? { customerId: filter.customerId } : {}),
          consumedAt: { gte: start, lte: end },
        },
        select: {
          consumedAt: true,
          totalAmount: true,
          customer: { select: { code: true, name: true } },
        },
      }),
    ]);

    const grouped = new Map<
      string,
      {
        date: string;
        customerCode: string;
        customerName: string;
        shippedOrders: number;
        shippingFeeTotal: number;
        packagingFeeTotal: number;
        grandTotal: number;
      }
    >();

    const touch = (date: string, code: string, name: string) => {
      const key = `${date}|${code}`;
      let cur = grouped.get(key);
      if (!cur) {
        cur = {
          date,
          customerCode: code,
          customerName: name,
          shippedOrders: 0,
          shippingFeeTotal: 0,
          packagingFeeTotal: 0,
          grandTotal: 0,
        };
        grouped.set(key, cur);
      }
      return cur;
    };

    for (const o of orders) {
      if (!o.shippedAt) continue;
      const cur = touch(isoDay(o.shippedAt), o.customer.code, o.customer.name);
      cur.shippedOrders += 1;
      cur.shippingFeeTotal = round2(cur.shippingFeeTotal + Number(o.fee ?? 0));
      cur.grandTotal = round2(cur.shippingFeeTotal + cur.packagingFeeTotal);
    }
    for (const c of consumptions) {
      const cur = touch(isoDay(c.consumedAt), c.customer.code, c.customer.name);
      cur.packagingFeeTotal = round2(cur.packagingFeeTotal + Number(c.totalAmount ?? 0));
      cur.grandTotal = round2(cur.shippingFeeTotal + cur.packagingFeeTotal);
    }

    return [...grouped.values()].sort(
      (a, b) => b.date.localeCompare(a.date) || b.grandTotal - a.grandTotal,
    );
  }

  // 4. 入库明细报表
  async inboundDetails(filter: ReportFilter, explicitWarehouseScope?: string | null) {
    const scope = this.resolveScope(explicitWarehouseScope);
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const { start, end } = this.resolveDateRange(filter);

    const rows = await this.prisma.receivingItem.findMany({
      where: {
        receivingOrder: {
          ...(scope ? { warehouseId: scope } : {}),
          ...(filter.customerId ? { customerId: filter.customerId } : {}),
          createdAt: { gte: start, lte: end },
        },
      },
      include: {
        product: { select: { sku: true, externalSkuId: true, name: true } },
        receivingOrder: {
          select: {
            receivingNo: true,
            trackingNo: true,
            status: true,
            storageType: true,
            arrivedAt: true,
            completedAt: true,
            createdAt: true,
            customer: { select: { code: true, name: true } },
            warehouse: { select: { code: true } },
          },
        },
      },
      orderBy: { receivingOrder: { createdAt: 'desc' } },
      take: 1000,
    });

    return rows.map((r) => ({
      receivingNo: r.receivingOrder.receivingNo,
      warehouseCode: r.receivingOrder.warehouse.code,
      customerCode: r.receivingOrder.customer.code,
      customerName: r.receivingOrder.customer.name,
      storageType: r.receivingOrder.storageType,
      status: r.receivingOrder.status,
      trackingNo: r.receivingOrder.trackingNo ?? '',
      sku: r.product.sku,
      externalSkuId: r.product.externalSkuId ?? '',
      productName: r.product.name,
      expectedQty: r.expectedQty,
      receivedQty: r.receivedQty,
      varianceQty: r.receivedQty - r.expectedQty,
      createdAt: r.receivingOrder.createdAt.toISOString(),
      completedAt: r.receivingOrder.completedAt ? r.receivingOrder.completedAt.toISOString() : '',
    }));
  }

  // 5. SKU 动销率报表
  async skuTurnover(filter: ReportFilter, explicitWarehouseScope?: string | null) {
    const scope = this.resolveScope(explicitWarehouseScope);
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const { start, end, daySpan } = this.resolveDateRange(filter);

    const [inventories, shippedItems] = await Promise.all([
      this.prisma.inventory.findMany({
        where: {
          ...(scope ? { warehouseId: scope } : {}),
          ...(filter.customerId ? { customerId: filter.customerId } : {}),
        },
        select: {
          productId: true,
          availableQty: true,
          totalQty: true,
          product: {
            select: {
              sku: true,
              externalSkuId: true,
              name: true,
              customer: { select: { code: true, name: true } },
            },
          },
        },
      }),
      this.prisma.outboundItem.findMany({
        where: {
          outboundOrder: {
            ...(scope ? { warehouseId: scope } : {}),
            ...(filter.customerId ? { customerId: filter.customerId } : {}),
            status: { in: ['SHIPPED', 'SIGNED'] },
            shippedAt: { gte: start, lte: end },
          },
        },
        select: {
          productId: true,
          requiredQty: true,
          shippedQty: true,
          product: {
            select: {
              sku: true,
              externalSkuId: true,
              name: true,
              customer: { select: { code: true, name: true } },
            },
          },
        },
      }),
    ]);

    const byProd = new Map<
      string,
      {
        productId: string;
        sku: string;
        externalSkuId: string;
        productName: string;
        customerCode: string;
        customerName: string;
        onHandQty: number;
        availableQty: number;
        shippedUnits: number;
      }
    >();

    for (const inv of inventories) {
      const cur = byProd.get(inv.productId) ?? {
        productId: inv.productId,
        sku: inv.product.sku,
        externalSkuId: inv.product.externalSkuId ?? '',
        productName: inv.product.name,
        customerCode: inv.product.customer.code,
        customerName: inv.product.customer.name,
        onHandQty: 0,
        availableQty: 0,
        shippedUnits: 0,
      };
      cur.onHandQty += inv.totalQty;
      cur.availableQty += inv.availableQty;
      byProd.set(inv.productId, cur);
    }

    for (const it of shippedItems) {
      const cur = byProd.get(it.productId) ?? {
        productId: it.productId,
        sku: it.product.sku,
        externalSkuId: it.product.externalSkuId ?? '',
        productName: it.product.name,
        customerCode: it.product.customer.code,
        customerName: it.product.customer.name,
        onHandQty: 0,
        availableQty: 0,
        shippedUnits: 0,
      };
      cur.shippedUnits += it.shippedQty || it.requiredQty;
      byProd.set(it.productId, cur);
    }

    return [...byProd.values()]
      .map((r) => {
        const denom = r.onHandQty + r.shippedUnits;
        const turnoverRatePct = denom > 0 ? round2((r.shippedUnits / denom) * 100) : 0;
        const dailyVelocity = r.shippedUnits / daySpan;
        const daysOfSupply = dailyVelocity > 0 ? round2(r.onHandQty / dailyVelocity) : null;
        const movementClass =
          r.shippedUnits === 0 && r.onHandQty > 0
            ? 'DEAD_STOCK'
            : turnoverRatePct >= 50
              ? 'FAST'
              : turnoverRatePct >= 15
                ? 'MEDIUM'
                : 'SLOW';
        return {
          ...r,
          daySpan,
          turnoverRatePct,
          daysOfSupply,
          movementClass,
        };
      })
      .sort((a, b) => b.shippedUnits - a.shippedUnits || b.onHandQty - a.onHandQty);
  }

  // Export any of the 5 reports via the unified streaming Global Export Engine (REPORT handler).
  async exportReport(dto: ExportReportDto, actor?: Actor) {
    return this.exportsService.createJob(
      {
        entityType: 'REPORT',
        fileFormat: dto.fileFormat ?? 'CSV',
        filters: {
          startDate: dto.startDate,
          endDate: dto.endDate,
          customerId: dto.customerId,
        },
        options: {
          reportType: dto.reportType,
        },
      },
      actor,
    );
  }
}
