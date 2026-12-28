import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { assertTransition, RETURN_ORDER_TRANSITIONS } from '../common/state-machine';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import {
  assertWarehouseAccess,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  CreateReturnOrderDto,
  InspectReturnDto,
  InspectReturnLineDto,
  ReceiveReturnDto,
} from './dto/return-order.dto';

export interface ReturnActor {
  sub?: string;
  email?: string;
}

@Injectable()
export class ReturnsService {
  constructor(
    private prisma: PrismaService,
    private opLog: OperationLogService,
    private invTx: InventoryTransactionService,
  ) {}

  async list(query: {
    page?: number;
    pageSize?: number;
    status?: string;
    keyword?: string;
    customerId?: string;
  }) {
    const page = Math.max(1, Number(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize ?? 20)));
    const wh = scopedWarehouseId();
    const where: any = {};
    if (wh) where.warehouseId = wh;
    if (query.status) where.status = query.status;
    if (query.customerId) where.customerId = query.customerId;
    if (query.keyword?.trim()) {
      const kw = query.keyword.trim();
      where.OR = [
        { returnNo: { contains: kw, mode: 'insensitive' } },
        { originalOrderNo: { contains: kw, mode: 'insensitive' } },
        { trackingNo: { contains: kw, mode: 'insensitive' } },
      ];
    }

    const [rows, total] = await Promise.all([
      this.prisma.returnOrder.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          customer: { select: { code: true, name: true } },
          warehouse: { select: { code: true, name: true } },
          items: { include: { product: { select: { sku: true, name: true, weight: true } } } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.returnOrder.count({ where }),
    ]);

    return {
      data: rows.map((r) => ({
        ...r,
        totalWeightKg: r.totalWeightKg !== null ? Number(r.totalWeightKg) : null,
        customerName: r.customer?.name ?? 'Unknown',
        customerCode: r.customer?.code ?? null,
        warehouseCode: r.warehouse?.code ?? null,
        warehouseName: r.warehouse?.name ?? null,
      })),
      pagination: { page, pageSize, total },
    };
  }

  async detail(id: string) {
    const ret = await this.prisma.returnOrder.findUnique({
      where: { id },
      include: {
        customer: { select: { id: true, code: true, name: true } },
        warehouse: { select: { id: true, code: true, name: true } },
        outboundOrder: { select: { id: true, orderNo: true, status: true, trackingNo: true } },
        items: {
          include: {
            product: { select: { id: true, sku: true, name: true, weight: true } },
            goodLocation: { select: { id: true, code: true } },
            damagedLocation: { select: { id: true, code: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!ret) throw new NotFoundException('退货单不存在');
    assertWarehouseAccess(ret.warehouseId);
    return {
      ...ret,
      totalWeightKg: ret.totalWeightKg !== null ? Number(ret.totalWeightKg) : null,
      customerName: ret.customer?.name ?? 'Unknown',
      warehouseCode: ret.warehouse?.code ?? null,
    };
  }

  async create(dto: CreateReturnOrderDto, actor?: ReturnActor) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId) ?? dto.warehouseId;
    if (!dto.items?.length) {
      throw new BadRequestException('请至少添加 1 条退货商品明细');
    }

    const [customer, warehouse] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: dto.customerId } }),
      this.prisma.warehouse.findUnique({ where: { id: warehouseId } }),
    ]);
    if (!customer) throw new NotFoundException('客户不存在');
    if (!warehouse) throw new NotFoundException('仓库不存在');

    let originalOrderNo = dto.originalOrderNo?.trim() || null;
    if (dto.outboundOrderId) {
      const ob = await this.prisma.outboundOrder.findUnique({
        where: { id: dto.outboundOrderId },
        select: { id: true, orderNo: true, customerId: true, warehouseId: true },
      });
      if (!ob) throw new NotFoundException('关联出库单不存在');
      if (ob.warehouseId !== warehouseId) {
        throw new BadRequestException('关联出库单与退货仓库不一致');
      }
      if (ob.customerId !== dto.customerId) {
        throw new BadRequestException('关联出库单与退货客户不一致');
      }
      originalOrderNo ??= ob.orderNo;
    }

    const productIds = dto.items.map((i) => i.productId);
    const uniqueProductIds = [...new Set(productIds)];
    if (uniqueProductIds.length !== productIds.length) {
      throw new BadRequestException('退货明细包含重复商品');
    }
    const products = await this.prisma.product.findMany({
      where: { id: { in: uniqueProductIds } },
      select: { id: true, customerId: true },
    });
    if (products.length !== uniqueProductIds.length) {
      throw new BadRequestException('退货明细包含不存在的商品');
    }
    const foreign = products.find((p) => p.customerId !== dto.customerId);
    if (foreign) {
      throw new BadRequestException(`商品 ${foreign.id} 不属于该客户`);
    }

    const expectedQty = dto.items.reduce((s, i) => s + Number(i.expectedQty), 0);
    const prefix = dailyPrefix('RTN');
    const MAX_TRIES = 5;

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      const last = await this.prisma.returnOrder.findFirst({
        where: { returnNo: { startsWith: prefix } },
        orderBy: { returnNo: 'desc' },
        select: { returnNo: true },
      });
      const returnNo = nextDocNo(prefix, last?.returnNo ?? null);

      try {
        const created = await this.prisma.$transaction(async (tx) => {
          const ret = await tx.returnOrder.create({
            data: {
              returnNo,
              warehouseId,
              customerId: dto.customerId,
              outboundOrderId: dto.outboundOrderId ?? null,
              originalOrderNo,
              carrier: dto.carrier?.trim() || null,
              trackingNo: dto.trackingNo?.trim() || null,
              reason: dto.reason?.trim() || null,
              remark: dto.remark?.trim() || null,
              status: 'EXPECTED',
              expectedQty,
              createdBy: actor?.email ?? actor?.sub ?? null,
              items: {
                create: dto.items.map((i) => ({
                  productId: i.productId,
                  expectedQty: Number(i.expectedQty),
                })),
              },
            },
            include: { items: true },
          });

          await this.opLog.log(
            {
              entityType: 'RETURN_ORDER',
              entityId: ret.id,
              action: 'CREATE',
              beforeData: {},
              afterData: { returnNo, status: 'EXPECTED', expectedQty, itemCount: ret.items.length },
              description: `退货单 ${returnNo} 创建（预报 ${expectedQty} 件）`,
              operatorId: actor?.sub,
            },
            tx,
          );

          return ret;
        });
        return created;
      } catch (e) {
        if (isUniqueViolation(e) && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    throw new BadRequestException('生成退货单号冲突，请重试');
  }

  async receive(id: string, dto: ReceiveReturnDto, actor?: ReturnActor) {
    if (!dto?.items?.length) {
      throw new BadRequestException('请填写实收明细');
    }

    return this.prisma.$transaction(async (tx) => {
      const ret = await tx.returnOrder.findUnique({
        where: { id },
        include: { items: { include: { product: true } } },
      });
      if (!ret) throw new NotFoundException('退货单不存在');
      assertWarehouseAccess(ret.warehouseId);
      assertTransition(ret.status, 'RECEIVED', RETURN_ORDER_TRANSITIONS, '退货单');

      const claimed = await tx.returnOrder.updateMany({
        where: { id, status: 'EXPECTED' },
        data: { status: 'RECEIVED' },
      });
      if (claimed.count === 0) {
        const latest = await tx.returnOrder.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? ret.status, 'RECEIVED', RETURN_ORDER_TRANSITIONS, '退货单');
      }

      const itemMap = new Map(ret.items.map((i) => [i.id, i]));
      const seenIds = new Set<string>();
      const qtyByItem = new Map<string, number>();

      for (const line of dto.items) {
        const item = itemMap.get(line.itemId);
        if (!item) throw new BadRequestException(`退货明细不存在：${line.itemId}`);
        if (seenIds.has(line.itemId)) throw new BadRequestException('实收明细存在重复项');
        seenIds.add(line.itemId);

        const qty = Number(line.receivedQty);
        if (!Number.isInteger(qty) || qty < 0) {
          throw new BadRequestException('实收数量必须为非负整数');
        }
        if (qty > item.expectedQty) {
          throw new BadRequestException(
            `实收数量不能超过预报数量（SKU ${item.product?.sku ?? item.productId}：实收 ${qty} > 预报 ${item.expectedQty}）`,
          );
        }
        qtyByItem.set(item.id, qty);
      }

      let totalReceived = 0;
      let computedWeightKg = 0;
      for (const item of ret.items) {
        const qty = qtyByItem.get(item.id) ?? 0;
        totalReceived += qty;
        computedWeightKg += Number(item.product?.weight ?? 0) * qty;
        await tx.returnOrderItem.update({
          where: { id: item.id },
          data: { receivedQty: qty },
        });
      }

      if (totalReceived <= 0) {
        throw new BadRequestException('退货实收总数量必须大于 0');
      }

      let weightKg: number | null = null;
      if (dto.totalWeightKg !== undefined && dto.totalWeightKg !== null) {
        const w = Number(dto.totalWeightKg);
        if (!Number.isFinite(w) || w <= 0) {
          throw new BadRequestException('退货包裹总重必须大于 0');
        }
        weightKg = Math.round(w * 1000) / 1000;
      } else if (computedWeightKg > 0) {
        weightKg = Math.round(computedWeightKg * 1000) / 1000;
      }

      const receivedAt = new Date();
      const updated = await tx.returnOrder.update({
        where: { id },
        data: {
          receivedQty: totalReceived,
          totalWeightKg: weightKg,
          receivedAt,
          ...(dto.remark !== undefined ? { remark: dto.remark?.trim() || null } : {}),
        },
        include: { items: true },
      });

      await this.opLog.log(
        {
          entityType: 'RETURN_ORDER',
          entityId: id,
          action: 'RECEIVE',
          beforeData: { status: ret.status, receivedQty: ret.receivedQty },
          afterData: { status: 'RECEIVED', receivedQty: totalReceived, totalWeightKg: weightKg },
          description: `退货单 ${ret.returnNo} 收货登记（实收 ${totalReceived}/${ret.expectedQty}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return { ...updated, totalWeightKg: weightKg };
    });
  }

  private async resolveGradeLocation(tx: any, warehouseId: string, locationId: string | undefined | null, label: string) {
    if (!locationId?.trim()) {
      throw new BadRequestException(`请选择${label}`);
    }
    // PRD-402: Scope Location.code lookup strictly by warehouseId so identical bin codes
    // across warehouses never resolve the wrong warehouse.
    const loc = await tx.location.findFirst({
      where: {
        warehouseId,
        OR: [{ id: locationId.trim() }, { code: locationId.trim() }],
      },
    });
    if (!loc) throw new NotFoundException(`${label}不存在或不属于当前仓库：${locationId}`);
    if (loc.status === 'DISABLED' || loc.status === 'RESERVED') {
      throw new BadRequestException(`${label}（${loc.code}）当前状态为 ${loc.status}，不可上架`);
    }
    return loc;
  }

  async inspect(id: string, dto: InspectReturnDto, actor?: ReturnActor) {
    const inspectItems = dto?.items ?? [];
    if (!inspectItems.length) {
      throw new BadRequestException('请提交质检分级明细');
    }

    return this.prisma.$transaction(async (tx) => {
      const ret = await tx.returnOrder.findUnique({
        where: { id },
        include: { items: { include: { product: true } } },
      });
      if (!ret) throw new NotFoundException('退货单不存在');
      assertWarehouseAccess(ret.warehouseId);
      if (ret.status !== 'INSPECTING') {
        assertTransition(ret.status, 'INSPECTING', RETURN_ORDER_TRANSITIONS, '退货单');
      }

      const claimed = await tx.returnOrder.updateMany({
        where: { id, status: { in: ['RECEIVED', 'INSPECTING'] } },
        data: {
          status: 'INSPECTING',
          inspectedAt: ret.inspectedAt ?? new Date(),
          ...(dto.remark !== undefined ? { remark: dto.remark?.trim() || null } : {}),
        },
      });
      if (claimed.count === 0) {
        const latest = await tx.returnOrder.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? ret.status, 'INSPECTING', RETURN_ORDER_TRANSITIONS, '退货单');
      }

      const itemMap = new Map(ret.items.map((i) => [i.id, i]));
      for (const line of inspectItems) {
        const item = itemMap.get(line.itemId);
        if (!item) throw new BadRequestException(`退货明细不存在：${line.itemId}`);

        const goodQty = Number(line.goodQty ?? 0);
        const damagedQty = Number(line.damagedQty ?? 0);
        const scrapQty = Number(line.scrapQty ?? 0);
        if (
          !Number.isInteger(goodQty) || goodQty < 0 ||
          !Number.isInteger(damagedQty) || damagedQty < 0 ||
          !Number.isInteger(scrapQty) || scrapQty < 0
        ) {
          throw new BadRequestException('良品/残品/报废数量必须为非负整数');
        }
        if (goodQty + damagedQty + scrapQty !== item.receivedQty) {
          throw new BadRequestException(
            `SKU ${item.product?.sku ?? item.productId} 分级之和（${goodQty + damagedQty + scrapQty}）必须等于实收数（${item.receivedQty}）`,
          );
        }

        const goodLoc = goodQty > 0
          ? await this.resolveGradeLocation(tx, ret.warehouseId, line.goodLocationId, '良品回库库位')
          : null;
        const damagedLoc = damagedQty > 0
          ? await this.resolveGradeLocation(tx, ret.warehouseId, line.damagedLocationId, '残品隔离库位')
          : null;

        const cleanPhotos = (line.photoUrls ?? []).map((u) => u.trim()).filter(Boolean);
        const existingPhotos: string[] = (() => {
          try {
            const p = (item as any).photoUrlsJson ? JSON.parse((item as any).photoUrlsJson) : [];
            return Array.isArray(p) ? p : [];
          } catch {
            return [];
          }
        })();
        const mergedPhotos = cleanPhotos.length > 0 ? [...new Set([...existingPhotos, ...cleanPhotos])] : existingPhotos;
        if (dto.requireDamagedPhoto && damagedQty > 0 && mergedPhotos.length === 0) {
          throw new BadRequestException(
            `SKU ${item.product?.sku ?? item.productId} 存在残品（${damagedQty} 件），必须上传至少 1 张现场留证照片`,
          );
        }

        await tx.returnOrderItem.update({
          where: { id: item.id },
          data: {
            goodQty,
            damagedQty,
            scrapQty,
            goodLocationId: goodLoc?.id ?? null,
            damagedLocationId: damagedLoc?.id ?? null,
            gradeNote: line.gradeNote?.trim() || null,
            ...(mergedPhotos.length > 0 ? { photoUrlsJson: JSON.stringify(mergedPhotos) } : {}),
          },
        });
      }

      const updated = await tx.returnOrder.findUniqueOrThrow({
        where: { id },
        include: { items: true },
      });

      await this.opLog.log(
        {
          entityType: 'RETURN_ORDER',
          entityId: id,
          action: 'INSPECT',
          beforeData: { status: ret.status },
          afterData: { status: 'INSPECTING', lineCount: inspectItems.length },
          description: `退货单 ${ret.returnNo} 完成质检分级保存`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return updated;
    });
  }

  private async resolveInheritedStorageType(
    tx: any,
    ret: { outboundOrderId?: string | null; warehouseId: string; customerId: string },
    productId: string,
  ): Promise<string> {
    // 1. Check original outbound order's allocations -> inventory.storageType
    if (ret.outboundOrderId && tx.outboundAllocation?.findFirst) {
      const alloc = await tx.outboundAllocation.findFirst({
        where: { outboundItem: { outboundOrderId: ret.outboundOrderId, productId } },
        include: { inventory: { select: { storageType: true } } },
      });
      if (alloc?.inventory?.storageType) return alloc.inventory.storageType;
    }
    // 2. Fallback: look up customer's existing stock for this product in the same warehouse
    if (tx.inventory?.findFirst) {
      const existingStock = await tx.inventory.findFirst({
        where: {
          warehouseId: ret.warehouseId,
          customerId: ret.customerId,
          productId,
          storageType: { not: null },
        },
        orderBy: { createdAt: 'desc' },
        select: { storageType: true },
      });
      if (existingStock?.storageType) return existingStock.storageType;
    }
    return 'DROPSHIP';
  }

  private async putReturnStock(
    tx: any,
    args: {
      warehouseId: string;
      customerId: string;
      productId: string;
      locationId: string;
      qty: number;
      inventoryStatus: 'QUALIFIED' | 'DAMAGED';
      storageType: string;
      returnOrder: { id: string; returnNo: string };
      reason: string;
      actor?: ReturnActor;
    },
  ) {
    const now = new Date();
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

    await tx.location.update({
      where: { id: args.locationId },
      data: { status: 'OCCUPIED' },
    });

    const existing = await tx.inventory.findFirst({
      where: {
        warehouseId: args.warehouseId,
        customerId: args.customerId,
        productId: args.productId,
        locationId: args.locationId,
        inventoryStatus: args.inventoryStatus,
        storageType: args.storageType,
        inboundDate: { gte: dayStart },
      },
    });

    // PRD-402: DAMAGED returns must be quarantined in frozenQty (availableQty=0, freezeReason='DAMAGED_RETURN')
    // consistent with PutawayTasksService, never inflating sellable availableQty.
    const isDamaged = args.inventoryStatus === 'DAMAGED';
    let stock: any;
    if (existing) {
      stock = await tx.inventory.update({
        where: { id: existing.id },
        data: isDamaged
          ? {
              frozenQty: { increment: args.qty },
              totalQty: { increment: args.qty },
              freezeReason: 'DAMAGED_RETURN',
            }
          : {
              availableQty: { increment: args.qty },
              totalQty: { increment: args.qty },
            },
      });
    } else {
      const batchNo = `RTN-${now.toISOString().slice(2, 10).replace(/-/g, '')}-${args.returnOrder.id.slice(-4)}`;
      stock = await tx.inventory.create({
        data: {
          warehouseId: args.warehouseId,
          customerId: args.customerId,
          productId: args.productId,
          locationId: args.locationId,
          batchNo,
          availableQty: isDamaged ? 0 : args.qty,
          frozenQty: isDamaged ? args.qty : 0,
          totalQty: args.qty,
          inboundDate: now,
          inventoryStatus: args.inventoryStatus,
          ...(isDamaged ? { freezeReason: 'DAMAGED_RETURN' } : {}),
          storageType: args.storageType,
        },
      });
    }

    const trackedAfter = isDamaged ? stock.frozenQty : stock.availableQty;
    await this.invTx.record(
      {
        warehouseId: stock.warehouseId,
        customerId: stock.customerId,
        inventoryId: stock.id,
        productId: stock.productId,
        locationId: stock.locationId,
        batchNo: stock.batchNo ?? undefined,
        type: 'RETURN_IN',
        qtyBefore: trackedAfter - args.qty,
        qtyChange: args.qty,
        qtyAfter: trackedAfter,
        refType: 'RETURN_ORDER',
        refId: args.returnOrder.id,
        refNo: args.returnOrder.returnNo,
        sourceKey: `RETURN_IN:${args.returnOrder.id}:${args.productId}:${args.locationId}:${args.inventoryStatus}`,
        reason: args.reason,
        operatorId: args.actor?.sub,
      },
      tx,
    );
  }

  async complete(id: string, dto?: InspectReturnDto, actor?: ReturnActor) {
    return this.prisma.$transaction(async (tx) => {
      const ret = await tx.returnOrder.findUnique({
        where: { id },
        include: { items: { include: { product: true } } },
      });
      if (!ret) throw new NotFoundException('退货单不存在');
      assertWarehouseAccess(ret.warehouseId);
      assertTransition(ret.status, 'COMPLETED', RETURN_ORDER_TRANSITIONS, '退货单');

      const claimed = await tx.returnOrder.updateMany({
        where: { id, status: { in: ['RECEIVED', 'INSPECTING'] } },
        data: { status: 'COMPLETED' },
      });
      if (claimed.count === 0) {
        const latest = await tx.returnOrder.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? ret.status, 'COMPLETED', RETURN_ORDER_TRANSITIONS, '退货单');
      }

      const overrideMap = new Map<string, InspectReturnLineDto>();
      if (dto?.items?.length) {
        for (const line of dto.items) {
          overrideMap.set(line.itemId, line);
        }
      }

      let totalGood = 0;
      let totalDamaged = 0;
      let totalScrap = 0;

      for (const item of ret.items) {
        if (item.receivedQty <= 0) continue;
        const ov = overrideMap.get(item.id);
        const goodQty = ov ? Number(ov.goodQty) : item.goodQty;
        const damagedQty = ov ? Number(ov.damagedQty) : item.damagedQty;
        const scrapQty = ov ? Number(ov.scrapQty) : item.scrapQty;

        if (
          !Number.isInteger(goodQty) || goodQty < 0 ||
          !Number.isInteger(damagedQty) || damagedQty < 0 ||
          !Number.isInteger(scrapQty) || scrapQty < 0
        ) {
          throw new BadRequestException('良品/残品/报废数量必须为非负整数');
        }
        if (goodQty + damagedQty + scrapQty !== item.receivedQty) {
          throw new BadRequestException(
            `SKU ${item.product?.sku ?? item.productId} 分级之和（${goodQty + damagedQty + scrapQty}）必须等于实收数（${item.receivedQty}）`,
          );
        }

        const goodLocId = ov?.goodLocationId ?? item.goodLocationId;
        const damagedLocId = ov?.damagedLocationId ?? item.damagedLocationId;

        const goodLoc = goodQty > 0
          ? await this.resolveGradeLocation(tx, ret.warehouseId, goodLocId, '良品回库库位')
          : null;
        const damagedLoc = damagedQty > 0
          ? await this.resolveGradeLocation(tx, ret.warehouseId, damagedLocId, '残品隔离库位')
          : null;

        const cleanPhotos = (ov?.photoUrls ?? []).map((u) => u.trim()).filter(Boolean);
        const existingPhotos: string[] = (() => {
          try {
            const p = (item as any).photoUrlsJson ? JSON.parse((item as any).photoUrlsJson) : [];
            return Array.isArray(p) ? p : [];
          } catch {
            return [];
          }
        })();
        const mergedPhotos = cleanPhotos.length > 0 ? [...new Set([...existingPhotos, ...cleanPhotos])] : existingPhotos;
        if (dto?.requireDamagedPhoto && damagedQty > 0 && mergedPhotos.length === 0) {
          throw new BadRequestException(
            `SKU ${item.product?.sku ?? item.productId} 存在残品（${damagedQty} 件），必须上传至少 1 张现场留证照片`,
          );
        }

        await tx.returnOrderItem.update({
          where: { id: item.id },
          data: {
            goodQty,
            damagedQty,
            scrapQty,
            goodLocationId: goodLoc?.id ?? null,
            damagedLocationId: damagedLoc?.id ?? null,
            ...(ov?.gradeNote !== undefined ? { gradeNote: ov.gradeNote?.trim() || null } : {}),
            ...(mergedPhotos.length > 0 ? { photoUrlsJson: JSON.stringify(mergedPhotos) } : {}),
          },
        });

        const inheritedStorageType = await this.resolveInheritedStorageType(tx, ret, item.productId);

        if (goodQty > 0 && goodLoc) {
          await this.putReturnStock(tx, {
            warehouseId: ret.warehouseId,
            customerId: ret.customerId,
            productId: item.productId,
            locationId: goodLoc.id,
            qty: goodQty,
            inventoryStatus: 'QUALIFIED',
            storageType: inheritedStorageType,
            returnOrder: { id: ret.id, returnNo: ret.returnNo },
            reason: `退货良品回库 退货单 ${ret.returnNo}`,
            actor,
          });
        }
        if (damagedQty > 0 && damagedLoc) {
          await this.putReturnStock(tx, {
            warehouseId: ret.warehouseId,
            customerId: ret.customerId,
            productId: item.productId,
            locationId: damagedLoc.id,
            qty: damagedQty,
            inventoryStatus: 'DAMAGED',
            storageType: inheritedStorageType,
            returnOrder: { id: ret.id, returnNo: ret.returnNo },
            reason: `退货残品入隔离库位 退货单 ${ret.returnNo}`,
            actor,
          });
        }

        totalGood += goodQty;
        totalDamaged += damagedQty;
        totalScrap += scrapQty;
      }

      const now = new Date();
      const updated = await tx.returnOrder.update({
        where: { id },
        data: {
          inspectedAt: ret.inspectedAt ?? now,
          completedAt: now,
          ...(dto?.remark !== undefined ? { remark: dto.remark?.trim() || null } : {}),
        },
        include: { items: true },
      });

      await this.opLog.log(
        {
          entityType: 'RETURN_ORDER',
          entityId: id,
          action: 'COMPLETE',
          beforeData: { status: ret.status },
          afterData: { status: 'COMPLETED', totalGood, totalDamaged, totalScrap },
          description: `退货单 ${ret.returnNo} 处理完成（良品 ${totalGood}，残品 ${totalDamaged}，报废 ${totalScrap}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return updated;
    });
  }

  async cancel(id: string, actor?: ReturnActor) {
    return this.prisma.$transaction(async (tx) => {
      const ret = await tx.returnOrder.findUnique({ where: { id } });
      if (!ret) throw new NotFoundException('退货单不存在');
      assertWarehouseAccess(ret.warehouseId);
      assertTransition(ret.status, 'CANCELLED', RETURN_ORDER_TRANSITIONS, '退货单');

      const claimed = await tx.returnOrder.updateMany({
        where: { id, status: { in: ['EXPECTED', 'RECEIVED', 'INSPECTING'] } },
        data: { status: 'CANCELLED' },
      });
      if (claimed.count === 0) {
        const latest = await tx.returnOrder.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? ret.status, 'CANCELLED', RETURN_ORDER_TRANSITIONS, '退货单');
      }

      const updated = await tx.returnOrder.findUniqueOrThrow({ where: { id } });

      await this.opLog.log(
        {
          entityType: 'RETURN_ORDER',
          entityId: id,
          action: 'CANCEL',
          beforeData: { status: ret.status },
          afterData: { status: 'CANCELLED' },
          description: `退货单 ${ret.returnNo} 已取消`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return updated;
    });
  }
}
