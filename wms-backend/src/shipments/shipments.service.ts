import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { assertTransition, SHIPMENT_MANIFEST_TRANSITIONS } from '../common/state-machine';
import { StaleStateException } from '../common/stale-state.exception';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import {
  assertWarehouseAccess,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  AddManifestOrdersDto,
  CreateShipmentManifestDto,
  HandoverManifestDto,
} from './dto/shipment-manifest.dto';

export interface ShipmentActor {
  sub?: string;
  email?: string;
}

const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;

@Injectable()
export class ShipmentsService {
  constructor(
    private prisma: PrismaService,
    private opLog: OperationLogService,
  ) {}

  private deriveOrderWeightKg(order: {
    packageBillingWeight?: any;
    packageActualWeight?: any;
    totalWeightKg?: any;
  }): number {
    const w =
      Number(order.packageBillingWeight ?? 0) ||
      Number(order.packageActualWeight ?? 0) ||
      Number(order.totalWeightKg ?? 0);
    return round3(Math.max(0, w));
  }

  async list(query: {
    page?: number;
    pageSize?: number;
    status?: string;
    carrier?: string;
    keyword?: string;
  }) {
    const page = Math.max(1, Number(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize ?? 20)));
    const wh = scopedWarehouseId();
    const whFilter = wh ? { warehouseId: wh } : {};
    const where: any = { ...whFilter };
    if (query.status) where.status = query.status;
    if (query.carrier?.trim()) where.carrier = query.carrier.trim();
    if (query.keyword?.trim()) {
      const kw = query.keyword.trim();
      where.OR = [
        { manifestNo: { contains: kw, mode: 'insensitive' } },
        { carrier: { contains: kw, mode: 'insensitive' } },
        { batchLabel: { contains: kw, mode: 'insensitive' } },
        { driverName: { contains: kw, mode: 'insensitive' } },
      ];
    }

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const [rows, total, pendingHandover, todayHandedOver, todayAgg] = await Promise.all([
      this.prisma.shipmentManifest.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          warehouse: { select: { code: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.shipmentManifest.count({ where }),
      this.prisma.shipmentManifest.count({
        where: { ...whFilter, status: { in: ['DRAFT', 'READY'] } },
      }),
      this.prisma.shipmentManifest.count({
        where: { ...whFilter, status: 'HANDED_OVER', handedOverAt: { gte: todayStart } },
      }),
      this.prisma.shipmentManifest.aggregate({
        where: { ...whFilter, status: { not: 'CANCELLED' }, createdAt: { gte: todayStart } },
        _sum: { orderCount: true, totalWeightKg: true },
      }),
    ]);

    return {
      data: rows.map((m) => ({
        ...m,
        totalWeightKg: Number(m.totalWeightKg),
        warehouseCode: m.warehouse?.code ?? null,
        warehouseName: m.warehouse?.name ?? null,
      })),
      pagination: { page, pageSize, total },
      summary: {
        pendingHandover,
        todayHandedOver,
        todayOrders: todayAgg._sum.orderCount ?? 0,
        todayWeightKg: round3(Number(todayAgg._sum.totalWeightKg ?? 0)),
      },
    };
  }

  async eligibleOrders(query: { carrier?: string; warehouseId?: string }) {
    const wh = resolveScopedWarehouseForWrite(query.warehouseId) ?? scopedWarehouseId();
    const orders = await this.prisma.outboundOrder.findMany({
      where: {
        ...(wh ? { warehouseId: wh } : {}),
        status: { in: ['SHIPPED', 'SIGNED'] },
        ...(query.carrier?.trim() ? { carrier: query.carrier.trim() } : {}),
        manifestItems: {
          none: {
            manifest: { status: { not: 'CANCELLED' } },
          },
        },
      },
      include: {
        customer: { select: { name: true } },
        boxes: { select: { id: true } },
      },
      orderBy: [{ shippedAt: 'desc' }, { createdAt: 'desc' }],
      take: 200,
    });

    return orders.map((o) => ({
      id: o.id,
      orderNo: o.orderNo,
      warehouseId: o.warehouseId,
      customerName: o.customer?.name ?? 'Unknown',
      carrier: o.carrier,
      trackingNo: o.trackingNo,
      status: o.status,
      boxCount: o.boxes.length > 0 ? o.boxes.length : 1,
      weightKg: this.deriveOrderWeightKg(o),
      shippedAt: o.shippedAt,
    }));
  }

  async detail(id: string) {
    const m = await this.prisma.shipmentManifest.findUnique({
      where: { id },
      include: {
        warehouse: { select: { id: true, code: true, name: true } },
        items: {
          include: {
            outboundOrder: {
              select: {
                id: true,
                orderNo: true,
                status: true,
                carrier: true,
                trackingNo: true,
                shippedAt: true,
                customer: { select: { name: true } },
              },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!m) throw new NotFoundException('交接单不存在');
    assertWarehouseAccess(m.warehouseId);
    return {
      ...m,
      totalWeightKg: Number(m.totalWeightKg),
      warehouseCode: m.warehouse?.code ?? null,
      warehouseName: m.warehouse?.name ?? null,
      items: m.items.map((it) => ({
        ...it,
        weightKg: Number(it.weightKg),
        customerName: it.outboundOrder?.customer?.name ?? 'Unknown',
        orderStatus: it.outboundOrder?.status ?? null,
        shippedAt: it.outboundOrder?.shippedAt ?? null,
      })),
    };
  }

  private async resolveCandidateOrders(
    tx: any,
    warehouseId: string,
    carrier: string,
    outboundOrderIds?: string[],
    trackingNos?: string[],
    currentManifestId?: string,
  ) {
    const ids = [...new Set((outboundOrderIds ?? []).map((x) => x.trim()).filter(Boolean))];
    const tracks = [...new Set((trackingNos ?? []).map((x) => x.trim()).filter(Boolean))];
    if (ids.length === 0 && tracks.length === 0) {
      return [];
    }

    const foundById = ids.length
      ? await tx.outboundOrder.findMany({
          where: { id: { in: ids } },
          include: {
            boxes: { select: { id: true } },
            manifestItems: { include: { manifest: { select: { id: true, manifestNo: true, status: true } } } },
          },
        })
      : [];
    if (foundById.length !== ids.length) {
      const seen = new Set(foundById.map((o: any) => o.id));
      const missing = ids.filter((x) => !seen.has(x));
      throw new NotFoundException(`出库单不存在：${missing.join(', ')}`);
    }

    const foundByTrack: any[] = [];
    for (const code of tracks) {
      const match = await tx.outboundOrder.findFirst({
        where: {
          warehouseId,
          OR: [{ trackingNo: code }, { trackingNo1: code }, { orderNo: code }],
        },
        include: {
          boxes: { select: { id: true } },
          manifestItems: { include: { manifest: { select: { id: true, manifestNo: true, status: true } } } },
        },
      });
      if (!match) {
        throw new NotFoundException(`未在本仓找到对应跟踪号或出库单：${code}`);
      }
      foundByTrack.push(match);
    }

    const mergedMap = new Map<string, any>();
    for (const o of [...foundById, ...foundByTrack]) {
      mergedMap.set(o.id, o);
    }
    const candidates = [...mergedMap.values()];
    const sortedCandidateIds = candidates.map((o) => String(o.id)).sort();
    for (const oid of sortedCandidateIds) {
      const lockKey = `ship_ob:${oid}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
    }

    const activeLinks = sortedCandidateIds.length
      ? await tx.shipmentManifestItem.findMany({
          where: {
            outboundOrderId: { in: sortedCandidateIds },
            ...(currentManifestId ? { manifestId: { not: currentManifestId } } : {}),
            manifest: { status: { not: 'CANCELLED' } },
          },
          include: { manifest: { select: { id: true, manifestNo: true } } },
        })
      : [];
    const activeByOrderId = new Map<string, any>(
      activeLinks.map((l: any) => [l.outboundOrderId, l]),
    );

    for (const o of candidates) {
      if (o.warehouseId !== warehouseId) {
        throw new BadRequestException(`出库单 ${o.orderNo} 不属于当前交接单仓库`);
      }
      if (o.status !== 'SHIPPED' && o.status !== 'SIGNED') {
        throw new BadRequestException(`出库单 ${o.orderNo} 当前状态为 ${o.status}，仅已发货/已签收订单可加入交接单`);
      }
      if ((o.carrier ?? '').trim() !== carrier.trim()) {
        throw new BadRequestException(
          `出库单 ${o.orderNo} 承运商为「${o.carrier ?? '空'}」，与交接单「${carrier}」不一致`,
        );
      }
      const activeLink = activeByOrderId.get(o.id);
      if (activeLink) {
        throw new BadRequestException(
          `出库单 ${o.orderNo} 已在有效交接单 ${activeLink.manifest?.manifestNo ?? activeLink.manifestId} 中`,
        );
      }
    }

    return candidates;
  }

  private async recalcManifestTotals(tx: any, manifestId: string) {
    const items = await tx.shipmentManifestItem.findMany({ where: { manifestId } });
    const orderCount = items.length;
    const boxCount = items.reduce((s: number, it: any) => s + Number(it.boxCount ?? 1), 0);
    const totalWeightKg = round3(items.reduce((s: number, it: any) => s + Number(it.weightKg ?? 0), 0));
    const upd = await tx.shipmentManifest.updateMany({
      where: { id: manifestId, status: 'DRAFT' },
      data: { orderCount, boxCount, totalWeightKg },
    });
    if (upd.count === 0) {
      throw new StaleStateException('交接单状态已变更，仅草稿状态允许增删出库单，请刷新页面。');
    }
    return tx.shipmentManifest.findUniqueOrThrow({ where: { id: manifestId } });
  }

  async create(dto: CreateShipmentManifestDto, actor?: ShipmentActor) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId) ?? dto.warehouseId;
    const carrier = dto.carrier?.trim();
    if (!carrier) throw new BadRequestException('请选择承运商');

    const wh = await this.prisma.warehouse.findUnique({ where: { id: warehouseId } });
    if (!wh) throw new NotFoundException('仓库不存在');

    const prefix = dailyPrefix('SH');
    const MAX_TRIES = 5;

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      const last = await this.prisma.shipmentManifest.findFirst({
        where: { manifestNo: { startsWith: prefix } },
        orderBy: { manifestNo: 'desc' },
        select: { manifestNo: true },
      });
      const manifestNo = nextDocNo(prefix, last?.manifestNo ?? null);

      try {
        return await this.prisma.$transaction(async (tx) => {
          const candidates = await this.resolveCandidateOrders(
            tx,
            warehouseId,
            carrier,
            dto.outboundOrderIds,
          );

          const itemRows = candidates.map((o) => ({
            outboundOrderId: o.id,
            orderNo: o.orderNo,
            trackingNo: o.trackingNo ?? null,
            boxCount: o.boxes?.length > 0 ? o.boxes.length : 1,
            weightKg: this.deriveOrderWeightKg(o),
          }));

          const boxCount = itemRows.reduce((s, r) => s + r.boxCount, 0);
          const totalWeightKg = round3(itemRows.reduce((s, r) => s + r.weightKg, 0));

          const manifest = await tx.shipmentManifest.create({
            data: {
              manifestNo,
              warehouseId,
              carrier,
              batchLabel: dto.batchLabel?.trim() || null,
              status: 'DRAFT',
              orderCount: itemRows.length,
              boxCount,
              totalWeightKg,
              remark: dto.remark?.trim() || null,
              createdBy: actor?.email ?? actor?.sub ?? null,
              ...(itemRows.length ? { items: { create: itemRows } } : {}),
            },
            include: { items: true },
          });

          await this.opLog.log(
            {
              entityType: 'SHIPMENT_MANIFEST',
              entityId: manifest.id,
              action: 'CREATE',
              beforeData: {},
              afterData: {
                manifestNo,
                carrier,
                status: 'DRAFT',
                orderCount: manifest.orderCount,
                boxCount,
                totalWeightKg,
              },
              description: `交接单 ${manifestNo}（${carrier}）创建，初始 ${manifest.orderCount} 单`,
              operatorId: actor?.sub,
            },
            tx,
          );

          return { ...manifest, totalWeightKg: Number(manifest.totalWeightKg) };
        });
      } catch (e) {
        if (isUniqueViolation(e) && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    throw new BadRequestException('生成交接单号冲突，请重试');
  }

  async addOrders(id: string, dto: AddManifestOrdersDto, actor?: ShipmentActor) {
    if (!dto?.outboundOrderIds?.length && !dto?.trackingNos?.length) {
      throw new BadRequestException('请提供要加入的出库单或跟踪号');
    }

    return this.prisma.$transaction(async (tx) => {
      const mLock = `ship_manifest:${id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${mLock}))`;
      const m = await tx.shipmentManifest.findUnique({
        where: { id },
        include: { items: true },
      });
      if (!m) throw new NotFoundException('交接单不存在');
      assertWarehouseAccess(m.warehouseId);
      if (m.status !== 'DRAFT') {
        throw new BadRequestException('仅草稿状态的交接单可增删出库单');
      }

      const candidates = await this.resolveCandidateOrders(
        tx,
        m.warehouseId,
        m.carrier,
        dto.outboundOrderIds,
        dto.trackingNos,
        id,
      );
      if (candidates.length === 0) {
        throw new BadRequestException('未指定有效出库单');
      }

      const existingIds = new Set(m.items.map((it) => it.outboundOrderId));
      const toInsert = candidates.filter((o) => !existingIds.has(o.id));
      if (toInsert.length > 0) {
        await tx.shipmentManifestItem.createMany({
          data: toInsert.map((o) => ({
            manifestId: id,
            outboundOrderId: o.id,
            orderNo: o.orderNo,
            trackingNo: o.trackingNo ?? null,
            boxCount: o.boxes?.length > 0 ? o.boxes.length : 1,
            weightKg: this.deriveOrderWeightKg(o),
          })),
        });
      }

      const updated = await this.recalcManifestTotals(tx, id);

      await this.opLog.log(
        {
          entityType: 'SHIPMENT_MANIFEST',
          entityId: id,
          action: 'ADD_ORDERS',
          beforeData: { orderCount: m.orderCount },
          afterData: {
            addedCount: toInsert.length,
            orderCount: updated.orderCount,
            boxCount: updated.boxCount,
            totalWeightKg: Number(updated.totalWeightKg),
          },
          description: `交接单 ${m.manifestNo} 加入 ${toInsert.length} 单（合计 ${updated.orderCount} 单）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return { ...updated, totalWeightKg: Number(updated.totalWeightKg) };
    });
  }

  async removeOrder(id: string, outboundOrderId: string, actor?: ShipmentActor) {
    return this.prisma.$transaction(async (tx) => {
      const mLock = `ship_manifest:${id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${mLock}))`;
      const m = await tx.shipmentManifest.findUnique({
        where: { id },
        include: { items: true },
      });
      if (!m) throw new NotFoundException('交接单不存在');
      assertWarehouseAccess(m.warehouseId);
      if (m.status !== 'DRAFT') {
        throw new BadRequestException('仅草稿状态的交接单可增删出库单');
      }

      const target = m.items.find((it) => it.outboundOrderId === outboundOrderId);
      if (!target) {
        throw new NotFoundException('交接单中不包含该出库单');
      }

      await tx.shipmentManifestItem.delete({ where: { id: target.id } });
      const updated = await this.recalcManifestTotals(tx, id);

      await this.opLog.log(
        {
          entityType: 'SHIPMENT_MANIFEST',
          entityId: id,
          action: 'REMOVE_ORDER',
          beforeData: { orderCount: m.orderCount, removedOrderNo: target.orderNo },
          afterData: { orderCount: updated.orderCount, totalWeightKg: Number(updated.totalWeightKg) },
          description: `交接单 ${m.manifestNo} 移除出库单 ${target.orderNo}`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return { ...updated, totalWeightKg: Number(updated.totalWeightKg) };
    });
  }

  async markReady(id: string, actor?: ShipmentActor) {
    return this.prisma.$transaction(async (tx) => {
      const mLock = `ship_manifest:${id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${mLock}))`;
      const m = await tx.shipmentManifest.findUnique({ where: { id } });
      if (!m) throw new NotFoundException('交接单不存在');
      assertWarehouseAccess(m.warehouseId);
      assertTransition(m.status, 'READY', SHIPMENT_MANIFEST_TRANSITIONS, '交接单');
      if (m.orderCount <= 0) {
        throw new BadRequestException('交接单为空，请至少加入 1 笔已发运出库单');
      }

      const claimed = await tx.shipmentManifest.updateMany({
        where: { id, status: 'DRAFT', orderCount: { gt: 0 } },
        data: { status: 'READY' },
      });
      if (claimed.count === 0) {
        const latest = await tx.shipmentManifest.findUnique({ where: { id }, select: { status: true, orderCount: true } });
        if (latest && latest.status === 'DRAFT' && latest.orderCount <= 0) {
          throw new BadRequestException('交接单为空，请至少加入 1 笔已发运出库单');
        }
        assertTransition(latest?.status ?? m.status, 'READY', SHIPMENT_MANIFEST_TRANSITIONS, '交接单');
      }

      const updated = await tx.shipmentManifest.findUniqueOrThrow({ where: { id } });

      await this.opLog.log(
        {
          entityType: 'SHIPMENT_MANIFEST',
          entityId: id,
          action: 'READY',
          beforeData: { status: m.status },
          afterData: { status: 'READY' },
          description: `交接单 ${m.manifestNo} 封批待交接（${updated.orderCount} 单）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return { ...updated, totalWeightKg: Number(updated.totalWeightKg) };
    });
  }

  async handover(id: string, dto: HandoverManifestDto, actor?: ShipmentActor) {
    const driverName = dto?.driverName?.trim();
    if (!driverName) {
      throw new BadRequestException('请填写承运商司机或签收人姓名');
    }

    return this.prisma.$transaction(async (tx) => {
      const mLock = `ship_manifest:${id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${mLock}))`;
      const m = await tx.shipmentManifest.findUnique({ where: { id } });
      if (!m) throw new NotFoundException('交接单不存在');
      assertWarehouseAccess(m.warehouseId);
      assertTransition(m.status, 'HANDED_OVER', SHIPMENT_MANIFEST_TRANSITIONS, '交接单');
      if (m.orderCount <= 0) {
        throw new BadRequestException('交接单为空，不能执行交接签收');
      }

      const handedOverAt = new Date();
      const claimed = await tx.shipmentManifest.updateMany({
        where: { id, status: { in: ['DRAFT', 'READY'] }, orderCount: { gt: 0 } },
        data: {
          status: 'HANDED_OVER',
          driverName,
          driverPhone: dto.driverPhone?.trim() || null,
          vehicleNo: dto.vehicleNo?.trim() || null,
          handedOverAt,
          handedOverBy: actor?.email ?? actor?.sub ?? null,
          ...(dto.remark !== undefined ? { remark: dto.remark?.trim() || null } : {}),
        },
      });
      if (claimed.count === 0) {
        const latest = await tx.shipmentManifest.findUnique({ where: { id }, select: { status: true, orderCount: true } });
        if (latest && (latest.status === 'DRAFT' || latest.status === 'READY') && latest.orderCount <= 0) {
          throw new BadRequestException('交接单为空，不能执行交接签收');
        }
        assertTransition(latest?.status ?? m.status, 'HANDED_OVER', SHIPMENT_MANIFEST_TRANSITIONS, '交接单');
      }

      const updated = await tx.shipmentManifest.findUniqueOrThrow({ where: { id } });

      await this.opLog.log(
        {
          entityType: 'SHIPMENT_MANIFEST',
          entityId: id,
          action: 'HANDOVER',
          beforeData: { status: m.status },
          afterData: {
            status: 'HANDED_OVER',
            driverName,
            vehicleNo: updated.vehicleNo,
            orderCount: updated.orderCount,
            totalWeightKg: Number(updated.totalWeightKg),
          },
          description: `交接单 ${m.manifestNo}（${m.carrier}）已由 ${driverName} 签收交接`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return { ...updated, totalWeightKg: Number(updated.totalWeightKg) };
    });
  }

  async cancel(id: string, actor?: ShipmentActor) {
    return this.prisma.$transaction(async (tx) => {
      const mLock = `ship_manifest:${id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${mLock}))`;
      const m = await tx.shipmentManifest.findUnique({ where: { id } });
      if (!m) throw new NotFoundException('交接单不存在');
      assertWarehouseAccess(m.warehouseId);
      assertTransition(m.status, 'CANCELLED', SHIPMENT_MANIFEST_TRANSITIONS, '交接单');

      const claimed = await tx.shipmentManifest.updateMany({
        where: { id, status: { in: ['DRAFT', 'READY'] } },
        data: { status: 'CANCELLED' },
      });
      if (claimed.count === 0) {
        const latest = await tx.shipmentManifest.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? m.status, 'CANCELLED', SHIPMENT_MANIFEST_TRANSITIONS, '交接单');
      }

      const updated = await tx.shipmentManifest.findUniqueOrThrow({ where: { id } });

      await this.opLog.log(
        {
          entityType: 'SHIPMENT_MANIFEST',
          entityId: id,
          action: 'CANCEL',
          beforeData: { status: m.status },
          afterData: { status: 'CANCELLED' },
          description: `交接单 ${m.manifestNo} 已取消`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return { ...updated, totalWeightKg: Number(updated.totalWeightKg) };
    });
  }
}
