import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import { approxBase64Bytes, MAX_LABEL_BYTES, sanitizeBase64Payload } from '../common/base64.util';
import { assertWarehouseAccess, scopedWarehouseId } from '../common/warehouse-scope';
import { ShipOutboundDto } from './dto/ship-outbound.dto';
import { AssignPlatformBatchDto, BatchSignoutDto, UploadOrderLabelDto } from './dto/phase1-outbound.dto';
import type { Actor } from '../users/users.service';

@Injectable()
export class OutboundLabelsBatchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  private async findOrThrow(id: string) {
    const order = await this.prisma.outboundOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('出库单不存在');
    assertWarehouseAccess(order.warehouseId);
    return order;
  }

  async listCarriers(db: any = this.prisma): Promise<string[]> {
    const rows: Array<{ carrier: string | null }> = await db.rateCard.findMany({
      where: { type: 'SHIPPING', status: 'ACTIVE', carrier: { not: null } },
      select: { carrier: true },
      distinct: ['carrier'],
      orderBy: { carrier: 'asc' },
    });
    return rows.map((r) => r.carrier).filter((c): c is string => !!c);
  }

  async listLabels(orderId: string) {
    await this.findOrThrow(orderId);
    return this.prisma.orderLabel.findMany({
      where: { outboundOrderId: orderId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        carrierAccountId: true,
        source: true,
        format: true,
        fileName: true,
        carrier: true,
        serviceLevel: true,
        trackingNo: true,
        externalShipmentId: true,
        carrierQuotedCost: true,
        costCurrency: true,
        status: true,
        voidedAt: true,
        voidError: true,
        uploadedBy: true,
        createdAt: true,
      },
    });
  }

  async uploadLabel(orderId: string, dto: UploadOrderLabelDto, actor?: Actor) {
    const order = await this.findOrThrow(orderId);
    if (order.status === 'CANCELLED') {
      throw new BadRequestException('已取消订单不可上传面单');
    }
    const cleanBase64 = sanitizeBase64Payload(dto.contentBase64);
    if (!cleanBase64) {
      throw new BadRequestException('请提供有效的 Base64 面单内容');
    }
    const approxBytes = approxBase64Bytes(cleanBase64);
    if (approxBytes > MAX_LABEL_BYTES) {
      throw new BadRequestException('面单文件过大，单文件上限 2MB');
    }

    return this.prisma.$transaction(async (tx) => {
      const label = await tx.orderLabel.create({
        data: {
          outboundOrderId: orderId,
          warehouseId: order.warehouseId,
          source: 'UPLOADED',
          format: dto.format,
          fileName: dto.fileName.trim(),
          contentBase64: cleanBase64,
          carrier: dto.carrier?.trim() || order.carrier || null,
          trackingNo: dto.trackingNo?.trim() || order.trackingNo || null,
          uploadedBy: actor?.sub ?? null,
        },
      });

      if (dto.carrier?.trim() || dto.trackingNo?.trim()) {
        await tx.outboundOrder.update({
          where: { id: orderId },
          data: {
            ...(dto.carrier?.trim() ? { carrier: dto.carrier.trim() } : {}),
            ...(dto.trackingNo?.trim() ? { trackingNo: dto.trackingNo.trim() } : {}),
          },
        });
      }

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER',
          entityId: orderId,
          action: 'UPLOAD_LABEL',
          afterData: {
            labelId: label.id,
            format: label.format,
            fileName: label.fileName,
            trackingNo: label.trackingNo,
          },
          description: `上传订单面单 ${order.orderNo}（${label.fileName}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return label;
    });
  }

  async batchSignout(
    dto: BatchSignoutDto,
    actor: Actor | undefined,
    hooks: { ship: (id: string, body: ShipOutboundDto) => Promise<any>; sign: (id: string) => Promise<any> },
  ) {
    const results: Array<{
      ref: string;
      orderId?: string;
      orderNo?: string;
      status: 'SIGNED_OUT' | 'NOT_FOUND' | 'INVALID_STATE' | 'FAILED';
      error?: string;
    }> = [];

    for (const row of dto.rows) {
      const ref = row.orderNo?.trim() || row.trackingNo?.trim() || '';
      if (!ref) {
        results.push({ ref, status: 'NOT_FOUND', error: '缺少单号或跟踪号' });
        continue;
      }
      const order = row.orderNo?.trim()
        ? await this.prisma.outboundOrder.findUnique({ where: { orderNo: row.orderNo.trim() } })
        : await this.prisma.outboundOrder.findFirst({ where: { trackingNo: row.trackingNo!.trim() } });

      if (!order) {
        results.push({ ref, status: 'NOT_FOUND', error: '订单不存在' });
        continue;
      }

      try {
        assertWarehouseAccess(order.warehouseId);
        if (order.status === 'SHIPPED') {
          await hooks.sign(order.id);
          results.push({ ref, orderId: order.id, orderNo: order.orderNo, status: 'SIGNED_OUT' });
        } else if (order.status === 'PACKED') {
          await hooks.ship(order.id, {});
          if (actor?.role === 'SUPER_ADMIN' || actor?.role === 'WAREHOUSE_ADMIN') {
            await hooks.sign(order.id);
          }
          results.push({ ref, orderId: order.id, orderNo: order.orderNo, status: 'SIGNED_OUT' });
        } else {
          results.push({
            ref,
            orderId: order.id,
            orderNo: order.orderNo,
            status: 'INVALID_STATE',
            error: `当前状态 ${order.status} 不可批量签出`,
          });
        }
      } catch (err) {
        results.push({
          ref,
          orderId: order.id,
          orderNo: order.orderNo,
          status: 'FAILED',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      total: results.length,
      signedCount: results.filter((r) => r.status === 'SIGNED_OUT').length,
      results,
    };
  }

  async listPlatformBatches() {
    const wh = scopedWarehouseId();
    const rows = await this.prisma.outboundOrder.findMany({
      where: {
        platformBatchNo: { not: null },
        ...(wh ? { warehouseId: wh } : {}),
      },
      select: {
        id: true,
        orderNo: true,
        status: true,
        platformCode: true,
        platformBatchNo: true,
        carrier: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });

    const grouped = new Map<
      string,
      {
        platformBatchNo: string;
        platformCode: string;
        orderCount: number;
        shippedCount: number;
        statuses: Record<string, number>;
        latestAt: Date;
      }
    >();

    for (const r of rows) {
      const key = r.platformBatchNo!;
      const cur = grouped.get(key) ?? {
        platformBatchNo: key,
        platformCode: r.platformCode || 'GENERIC',
        orderCount: 0,
        shippedCount: 0,
        statuses: {},
        latestAt: r.createdAt,
      };
      cur.orderCount += 1;
      if (r.status === 'SHIPPED' || r.status === 'SIGNED') cur.shippedCount += 1;
      cur.statuses[r.status] = (cur.statuses[r.status] ?? 0) + 1;
      if (r.createdAt > cur.latestAt) cur.latestAt = r.createdAt;
      grouped.set(key, cur);
    }

    return [...grouped.values()].sort((a, b) => b.latestAt.getTime() - a.latestAt.getTime());
  }

  async assignPlatformBatch(dto: AssignPlatformBatchDto, actor?: Actor) {
    const orderIds = [...new Set(dto.orderIds)];
    const orders = await this.prisma.outboundOrder.findMany({
      where: { id: { in: orderIds } },
      select: { id: true, orderNo: true, warehouseId: true, status: true },
    });
    if (orders.length !== orderIds.length) {
      throw new NotFoundException('部分出库单不存在');
    }
    for (const o of orders) {
      assertWarehouseAccess(o.warehouseId);
      if (o.status === 'CANCELLED') {
        throw new BadRequestException(`已取消订单 ${o.orderNo} 不可加入平台发货批次`);
      }
    }

    const platform = (dto.platformCode?.trim() || 'PLATFORM').toUpperCase();
    const batchNo =
      dto.platformBatchNo?.trim() ||
      `${dailyPrefix(`PB-${platform.slice(0, 6)}`)}${String(Math.floor(Math.random() * 900) + 100)}`;

    await this.prisma.$transaction(async (tx) => {
      await tx.outboundOrder.updateMany({
        where: { id: { in: orderIds } },
        data: {
          platformBatchNo: batchNo,
          ...(dto.platformCode?.trim() ? { platformCode: platform } : {}),
        },
      });
      await this.opLog.log(
        {
          entityType: 'PLATFORM_BATCH',
          entityId: batchNo,
          action: 'ASSIGN',
          afterData: { platformBatchNo: batchNo, platformCode: platform, orderCount: orderIds.length },
          description: `创建/分配平台发货批次 ${batchNo}（${orderIds.length} 单）`,
          operatorId: actor?.sub,
        },
        tx,
      );
    });

    return { platformBatchNo: batchNo, platformCode: platform, orderCount: orderIds.length };
  }
}
