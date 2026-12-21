import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { assertTransition, SERIAL_TRANSITIONS } from '../common/state-machine';
import { isUniqueViolation } from '../common/doc-no';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import { BindSerialsToOrderDto, UpdateSerialStatusDto } from './dto/serial.dto';
import type { Actor } from '../users/users.service';

@Injectable()
export class SerialsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async list(query: {
    productId?: string;
    sku?: string;
    serialNo?: string;
    status?: string;
    outboundOrderId?: string;
    receivingOrderId?: string;
  }) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const where: Record<string, unknown> = {};
    if (scope) where.warehouseId = scope;
    if (query.productId) where.productId = query.productId;
    if (query.status) where.status = query.status;
    if (query.outboundOrderId) where.outboundOrderId = query.outboundOrderId;
    if (query.receivingOrderId) where.receivingOrderId = query.receivingOrderId;
    if (query.serialNo?.trim()) {
      where.serialNo = { contains: query.serialNo.trim(), mode: 'insensitive' };
    }
    if (query.sku?.trim()) {
      where.product = { sku: { contains: query.sku.trim(), mode: 'insensitive' } };
    }
    return this.prisma.productSerial.findMany({
      where,
      include: {
        product: { select: { sku: true, name: true, externalSkuId: true } },
        customer: { select: { code: true, name: true } },
        warehouse: { select: { code: true } },
        outboundOrder: { select: { orderNo: true, status: true } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
  }

  /**
   * Called inside ReceivingOrdersService.receive() transaction when product.hasSerialNumber === true.
   */
  async registerReceivedSerialsInTx(
    tx: Prisma.TransactionClient,
    params: {
      warehouseId: string;
      customerId: string;
      productId: string;
      receivingOrderId: string;
      locationId?: string;
      serialNos: string[];
    },
    actorId?: string,
  ) {
    const cleaned = params.serialNos.map((s) => s.trim()).filter(Boolean);
    const unique = new Set(cleaned);
    if (unique.size !== cleaned.length) {
      throw new BadRequestException('本次提交的序列号包含重复值，请去重后重新扫码');
    }
    // PRD-309: Scope serial uniqueness to (customerId, productId, serialNo) so different shippers never collide.
    const existing = await tx.productSerial.findMany({
      where: {
        customerId: params.customerId,
        productId: params.productId,
        serialNo: { in: cleaned },
      },
      select: { serialNo: true },
    });
    if (existing.length > 0) {
      throw new ConflictException(
        `序列号已存在，禁止重复收货：${existing.map((e) => e.serialNo).join(', ')}`,
      );
    }

    try {
      await tx.productSerial.createMany({
        data: cleaned.map((sn) => ({
          serialNo: sn,
          warehouseId: params.warehouseId,
          customerId: params.customerId,
          productId: params.productId,
          receivingOrderId: params.receivingOrderId,
          locationId: params.locationId ?? null,
          status: 'IN_STOCK',
        })),
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw new ConflictException('序列号并发冲突：存在已登记的序列号');
      }
      throw e;
    }

    await this.opLog.log(
      {
        entityType: 'PRODUCT_SERIAL',
        entityId: params.receivingOrderId,
        action: 'RECEIVE_SERIALS',
        afterData: { productId: params.productId, count: cleaned.length, serialNos: cleaned },
        description: `序列号收货登记 ${cleaned.length} 件`,
        operatorId: actorId,
      },
      tx,
    );
    return cleaned;
  }

  /**
   * Bind IN_STOCK serial numbers to an outbound order during packing.
   */
  async bindToOutboundOrderInTx(
    tx: Prisma.TransactionClient,
    outboundOrderId: string,
    serialNos: string[],
    expectedProductId?: string,
    actorId?: string,
  ) {
    const cleaned = [...new Set(serialNos.map((s) => s.trim()).filter(Boolean))];
    if (cleaned.length === 0) return [];

    const order = await tx.outboundOrder.findUnique({
      where: { id: outboundOrderId },
      include: { items: { include: { product: true } } },
    });
    if (!order) throw new NotFoundException('出库单不存在');
    assertWarehouseAccess(order.warehouseId);

    const rows = await tx.productSerial.findMany({
      where: {
        customerId: order.customerId,
        ...(expectedProductId ? { productId: expectedProductId } : {}),
        serialNo: { in: cleaned },
      },
    });
    if (rows.length !== cleaned.length) {
      const found = new Set(rows.map((r) => r.serialNo));
      const missing = cleaned.filter((sn) => !found.has(sn));
      throw new NotFoundException(`序列号不存在：${missing.join(', ')}`);
    }

    const orderItemsByProduct = new Map(order.items.map((i) => [i.productId, i]));
    for (const row of rows) {
      if (row.warehouseId !== order.warehouseId) {
        throw new BadRequestException(`序列号 ${row.serialNo} 所属仓库与出库单不一致`);
      }
      if (row.customerId !== order.customerId) {
        throw new BadRequestException(`序列号 ${row.serialNo} 所属客户与出库单不一致`);
      }
      if (expectedProductId && row.productId !== expectedProductId) {
        throw new BadRequestException(`序列号 ${row.serialNo} 与当前扫码 SKU 不匹配`);
      }
      if (!orderItemsByProduct.has(row.productId)) {
        throw new BadRequestException(`序列号 ${row.serialNo} 对应商品不在该出库单明细中`);
      }
      assertTransition(row.status, 'BOUND_OUTBOUND', SERIAL_TRANSITIONS, `序列号 ${row.serialNo}`);
    }

    // Check capacity per productId against requiredQty
    const byProduct = new Map<string, number>();
    for (const r of rows) byProduct.set(r.productId, (byProduct.get(r.productId) ?? 0) + 1);
    for (const [productId, adding] of byProduct.entries()) {
      const item = orderItemsByProduct.get(productId)!;
      const alreadyBound = await tx.productSerial.count({
        where: { outboundOrderId, productId, status: 'BOUND_OUTBOUND' },
      });
      if (alreadyBound + adding > item.requiredQty) {
        throw new BadRequestException(
          `SKU ${item.product.sku} 绑定序列号数量超限：已绑 ${alreadyBound} + 本次 ${adding} > 需求 ${item.requiredQty}`,
        );
      }
    }

    for (const row of rows) {
      await tx.productSerial.update({
        where: { id: row.id },
        data: { status: 'BOUND_OUTBOUND', outboundOrderId },
      });
    }

    await this.opLog.log(
      {
        entityType: 'PRODUCT_SERIAL',
        entityId: outboundOrderId,
        action: 'BIND_OUTBOUND',
        afterData: { orderNo: order.orderNo, serialNos: cleaned },
        description: `出库单 ${order.orderNo} 绑定序列号 ${cleaned.join(', ')}`,
        operatorId: actorId,
      },
      tx,
    );
    return cleaned;
  }

  async bindToOutboundOrder(dto: BindSerialsToOrderDto, actor?: Actor) {
    return this.prisma.$transaction((tx) =>
      this.bindToOutboundOrderInTx(tx, dto.outboundOrderId, dto.serialNos, undefined, actor?.sub),
    );
  }

  async releaseOrderSerialsInTx(
    tx: Prisma.TransactionClient,
    outboundOrderId: string,
    actorId?: string,
  ) {
    const bound = await tx.productSerial.findMany({
      where: { outboundOrderId, status: 'BOUND_OUTBOUND' },
    });
    if (bound.length === 0) return 0;
    for (const row of bound) {
      assertTransition(row.status, 'IN_STOCK', SERIAL_TRANSITIONS, `序列号 ${row.serialNo}`);
      await tx.productSerial.update({
        where: { id: row.id },
        data: { status: 'IN_STOCK', outboundOrderId: null },
      });
    }
    await this.opLog.log(
      {
        entityType: 'PRODUCT_SERIAL',
        entityId: outboundOrderId,
        action: 'RELEASE_OUTBOUND',
        afterData: { releasedCount: bound.length, serialNos: bound.map((b) => b.serialNo) },
        description: `解绑并释放 ${bound.length} 件已绑定序列号`,
        operatorId: actorId,
      },
      tx,
    );
    return bound.length;
  }

  async markOrderSerialsShippedInTx(
    tx: Prisma.TransactionClient,
    outboundOrderId: string,
    shippedAt: Date,
  ) {
    const bound = await tx.productSerial.findMany({
      where: { outboundOrderId, status: 'BOUND_OUTBOUND' },
    });
    for (const row of bound) {
      assertTransition(row.status, 'SHIPPED', SERIAL_TRANSITIONS, `序列号 ${row.serialNo}`);
      await tx.productSerial.update({
        where: { id: row.id },
        data: { status: 'SHIPPED', shippedAt },
      });
    }
    return bound.length;
  }

  async updateStatus(id: string, dto: UpdateSerialStatusDto, actor?: Actor) {
    const row = await this.prisma.productSerial.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('序列号记录不存在');
    assertWarehouseAccess(row.warehouseId);
    assertTransition(row.status, dto.status, SERIAL_TRANSITIONS, `序列号 ${row.serialNo}`);

    const updated = await this.prisma.productSerial.update({
      where: { id },
      data: {
        status: dto.status,
        ...(dto.status === 'IN_STOCK' ? { outboundOrderId: null } : {}),
        ...(dto.remark !== undefined ? { remark: dto.remark.trim() || null } : {}),
      },
    });

    await this.opLog.log({
      entityType: 'PRODUCT_SERIAL',
      entityId: id,
      action: 'STATUS_CHANGE',
      beforeData: { status: row.status },
      afterData: { status: updated.status, remark: updated.remark },
      description: `序列号 ${row.serialNo} 状态变更：${row.status} → ${updated.status}`,
      operatorId: actor?.sub,
    });
    return updated;
  }
}
