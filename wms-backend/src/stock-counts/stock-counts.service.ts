import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { assertTransition, STOCK_COUNT_TRANSITIONS } from '../common/state-machine';
import { dailyPrefix, nextDocNo, isUniqueViolation } from '../common/doc-no';
import { currentActor } from '../common/actor-context';
import {
  assertWarehouseAccess,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import { releaseLocationIfEmpty } from '../common/location-status.util';
import {
  ApproveStockCountDto,
  CreateStockCountDto,
  PdaBlindCountDto,
  RequestRecountDto,
  SubmitCountBatchDto,
} from './dto/stock-count.dto';

type CountActor = { sub?: string; email?: string; role?: string };

const MOVEMENT_TYPES = ['INBOUND', 'PUTAWAY', 'OUTBOUND', 'RETURN_IN', 'ADJUST', 'TRANSFER', 'COUNT'] as const;

function computeAccuracy(
  lines: Array<{
    stockCountId?: string;
    locationId: string;
    snapshotQty: number;
    movementSinceStart: number;
    varianceQty: number | null;
  }>,
) {
  const totalLines = lines.length;
  const matchedLines = lines.filter((l) => (l.varianceQty ?? 0) === 0).length;

  const byLoc = new Map<string, boolean>();
  for (const l of lines) {
    const locKey = l.stockCountId ? `${l.stockCountId}:${l.locationId}` : l.locationId;
    const prev = byLoc.get(locKey) ?? true;
    byLoc.set(locKey, prev && (l.varianceQty ?? 0) === 0);
  }
  const totalLocations = byLoc.size;
  const matchedLocations = [...byLoc.values()].filter(Boolean).length;
  const locationIraPct =
    totalLocations > 0 ? Math.round((matchedLocations / totalLocations) * 10000) / 100 : 100;

  let totalExpectedQty = 0;
  let totalAbsVariance = 0;
  for (const l of lines) {
    totalExpectedQty += l.snapshotQty + l.movementSinceStart;
    totalAbsVariance += Math.abs(l.varianceQty ?? 0);
  }
  const skuAccuracyPct =
    totalExpectedQty === 0
      ? totalAbsVariance === 0
        ? 100
        : 0
      : Math.max(0, Math.round((1 - totalAbsVariance / totalExpectedQty) * 10000) / 100);

  return {
    totalLines,
    matchedLines,
    totalLocations,
    matchedLocations,
    locationIraPct,
    totalExpectedQty,
    totalAbsVariance,
    skuAccuracyPct,
  };
}

@Injectable()
export class StockCountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly invTx: InventoryTransactionService,
  ) {}

  private actorOf(actor?: CountActor): CountActor {
    const reqActor = currentActor();
    return {
      sub: actor?.sub ?? reqActor?.sub,
      email: actor?.email ?? reqActor?.email,
      role: actor?.role ?? reqActor?.role,
    };
  }

  async list(query: { page?: number; pageSize?: number; status?: string; type?: string; warehouseId?: string }) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);
    const wh = scopedWarehouseId();
    if (query.warehouseId && wh && query.warehouseId !== wh) {
      assertWarehouseAccess(query.warehouseId);
    }

    const where: any = {};
    if (wh) where.warehouseId = wh;
    else if (query.warehouseId) where.warehouseId = query.warehouseId;
    if (query.status) where.status = query.status;
    if (query.type) where.type = query.type;

    const [rows, total] = await Promise.all([
      this.prisma.stockCount.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          warehouse: { select: { code: true, name: true } },
          lines: {
            select: {
              locationId: true,
              status: true,
              snapshotQty: true,
              movementSinceStart: true,
              varianceQty: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.stockCount.count({ where }),
    ]);

    const resolved = this.actorOf();
    const data = rows.map(({ lines, warehouse, ...rest }) => {
      const countedLines = lines.filter((l) => l.status !== 'PENDING' && l.status !== 'RECOUNT_REQUIRED').length;
      const maskBlind = rest.blind && resolved.role === 'OPERATOR' && rest.status !== 'APPROVED';
      const varianceLines = maskBlind ? null : lines.filter((l) => (l.varianceQty ?? 0) !== 0).length;
      const acc = rest.status === 'APPROVED' ? computeAccuracy(lines) : null;
      return {
        ...rest,
        warehouseCode: warehouse.code,
        warehouseName: warehouse.name,
        lineCount: lines.length,
        countedLines,
        varianceLines,
        locationIraPct: acc?.locationIraPct ?? null,
        skuAccuracyPct: acc?.skuAccuracyPct ?? null,
      };
    });

    return { data, pagination: { page, pageSize, total } };
  }

  async iraSummary(warehouseIdParam?: string) {
    const wh = scopedWarehouseId();
    if (warehouseIdParam && wh && warehouseIdParam !== wh) {
      assertWarehouseAccess(warehouseIdParam);
    }
    const whFilter = wh ? { warehouseId: wh } : warehouseIdParam ? { warehouseId: warehouseIdParam } : {};

    const [approvedCounts, inProgressCount, reviewCount] = await Promise.all([
      this.prisma.stockCount.findMany({
        where: { ...whFilter, status: 'APPROVED' },
        include: {
          lines: {
            select: {
              locationId: true,
              snapshotQty: true,
              movementSinceStart: true,
              varianceQty: true,
            },
          },
        },
        orderBy: { approvedAt: 'desc' },
        take: 20,
      }),
      this.prisma.stockCount.count({ where: { ...whFilter, status: { in: ['DRAFT', 'COUNTING'] } } }),
      this.prisma.stockCount.count({ where: { ...whFilter, status: 'REVIEW' } }),
    ]);

    const allLines = approvedCounts.flatMap((c) =>
      c.lines.map((l) => ({ ...l, stockCountId: c.id })),
    );
    const agg = allLines.length > 0 ? computeAccuracy(allLines) : null;

    return {
      approvedCount: approvedCounts.length,
      inProgressCount,
      reviewCount,
      locationIraPct: agg?.locationIraPct ?? null,
      skuAccuracyPct: agg?.skuAccuracyPct ?? null,
    };
  }

  async detail(id: string, actor?: CountActor) {
    const resolved = this.actorOf(actor);
    const count = await this.prisma.stockCount.findUnique({
      where: { id },
      include: {
        warehouse: { select: { id: true, code: true, name: true } },
        lines: {
          include: {
            location: { select: { id: true, code: true, zone: true, pickSeq: true } },
            product: { select: { id: true, sku: true, name: true, barcode: true } },
            customer: { select: { id: true, code: true, name: true } },
          },
          orderBy: [
            { location: { pickSeq: 'asc' } },
            { location: { code: 'asc' } },
            { product: { sku: 'asc' } },
          ],
        },
      },
    });
    if (!count) throw new NotFoundException('盘点单不存在');
    assertWarehouseAccess(count.warehouseId);

    const maskBlind =
      count.blind && resolved.role === 'OPERATOR' && count.status !== 'APPROVED';

    const { warehouse, lines, ...rest } = count;
    const mappedLines = lines.map(({ location, product, customer, ...l }) => ({
      ...l,
      snapshotQty: maskBlind ? null : l.snapshotQty,
      movementSinceStart: maskBlind ? null : l.movementSinceStart,
      varianceQty: maskBlind ? null : l.varianceQty,
      locationCode: location.code,
      zone: location.zone,
      sku: product.sku,
      productName: product.name,
      barcode: product.barcode,
      customerCode: customer.code,
      customerName: customer.name,
    }));

    return {
      ...rest,
      warehouseCode: warehouse.code,
      warehouseName: warehouse.name,
      accuracy: count.status === 'APPROVED' ? computeAccuracy(lines) : null,
      lines: mappedLines,
    };
  }

  async accuracy(id: string, actor?: CountActor) {
    const resolved = this.actorOf(actor);
    const count = await this.prisma.stockCount.findUnique({
      where: { id },
      include: {
        lines: {
          select: {
            locationId: true,
            snapshotQty: true,
            movementSinceStart: true,
            varianceQty: true,
          },
        },
      },
    });
    if (!count) throw new NotFoundException('盘点单不存在');
    assertWarehouseAccess(count.warehouseId);
    if (count.blind && resolved.role === 'OPERATOR' && count.status !== 'APPROVED') {
      throw new ForbiddenException('盲盘单据审批前不向操作员公开系统数量与准确率');
    }
    return {
      id: count.id,
      countNo: count.countNo,
      status: count.status,
      ...computeAccuracy(count.lines),
    };
  }

  async create(dto: CreateStockCountDto, actor?: CountActor) {
    const resolved = this.actorOf(actor);
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId?.trim());
    if (!warehouseId) throw new BadRequestException('仓库不能为空（warehouseId）');

    const wh = await this.prisma.warehouse.findUnique({ where: { id: warehouseId } });
    if (!wh || !wh.isActive) throw new NotFoundException('仓库不存在或已停用');

    const isOpening = dto.isOpening ?? false;
    const invWhere: any = {
      warehouseId,
      ...(isOpening ? { totalQty: { gte: 0 } } : { totalQty: { gt: 0 } }),
    };
    if (dto.zone?.trim()) {
      invWhere.location = { zone: dto.zone.trim() };
    }
    if (dto.locationIds?.length) {
      invWhere.locationId = { in: dto.locationIds };
    }
    if (dto.productIds?.length) {
      invWhere.productId = { in: dto.productIds };
    }

    const candidates = await this.prisma.inventory.findMany({
      where: invWhere,
      include: { location: { select: { pickSeq: true, code: true } } },
      orderBy: [{ location: { pickSeq: 'asc' } }, { location: { code: 'asc' } }, { productId: 'asc' }],
    });
    if (candidates.length === 0) {
      throw new BadRequestException('所选范围内没有可盘点库存记录');
    }

    const prefix = dailyPrefix('SC');
    const MAX_TRIES = 5;
    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const last = await tx.stockCount.findFirst({
            where: { countNo: { startsWith: prefix } },
            orderBy: { countNo: 'desc' },
            select: { countNo: true },
          });
          const countNo = nextDocNo(prefix, last?.countNo ?? null);

          const created = await tx.stockCount.create({
            data: {
              countNo,
              warehouseId,
              type: dto.type,
              blind: dto.blind ?? true,
              isOpening,
              status: 'DRAFT',
              thresholdPct: dto.thresholdPct ?? 5,
              scopeNote: dto.scopeNote?.trim() || (dto.zone?.trim() ? `库区 ${dto.zone.trim()}` : null),
              createdBy: resolved.email ?? null,
              remark: dto.remark?.trim() || null,
              lines: {
                create: candidates.map((inv) => ({
                  inventoryId: inv.id,
                  locationId: inv.locationId,
                  productId: inv.productId,
                  customerId: inv.customerId,
                  batchNo: inv.batchNo,
                  snapshotQty: inv.totalQty,
                  status: 'PENDING',
                })),
              },
            },
            include: { lines: true },
          });

          await this.opLog.log(
            {
              entityType: 'STOCK_COUNT',
              entityId: created.id,
              action: 'CREATE',
              afterData: {
                countNo: created.countNo,
                warehouseId,
                type: created.type,
                blind: created.blind,
                isOpening: created.isOpening,
                lineCount: created.lines.length,
              },
              description: `创建${created.isOpening ? '期初' : ''}盘点单 ${created.countNo}（${created.type}，${created.lines.length} 行）`,
            },
            tx,
          );

          return created;
        });
      } catch (e) {
        if (isUniqueViolation(e) && attempt < MAX_TRIES) continue;
        throw e;
      }
    }
    throw new BadRequestException('生成盘点单号冲突，请重试');
  }

  async start(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.stockCount.findUnique({
        where: { id },
        include: { lines: true },
      });
      if (!existing) throw new NotFoundException('盘点单不存在');
      assertWarehouseAccess(existing.warehouseId);
      assertTransition(existing.status, 'COUNTING', STOCK_COUNT_TRANSITIONS, '盘点单');

      const startedAt = new Date();
      const claimed = await tx.stockCount.updateMany({
        where: { id, status: 'DRAFT' },
        data: { status: 'COUNTING', startedAt },
      });
      if (claimed.count === 0) {
        const latest = await tx.stockCount.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? existing.status, 'COUNTING', STOCK_COUNT_TRANSITIONS, '盘点单');
      }

      // Refresh system snapshot qty at actual start time so in-flight movements are tracked from startedAt.
      const invIds = existing.lines.map((l) => l.inventoryId).filter((x): x is string => !!x);
      const invRows = invIds.length
        ? await tx.inventory.findMany({ where: { id: { in: invIds } }, select: { id: true, totalQty: true } })
        : [];
      const qtyByInvId = new Map(invRows.map((i) => [i.id, i.totalQty]));

      for (const line of existing.lines) {
        if (!line.inventoryId) continue;
        const freshQty = qtyByInvId.get(line.inventoryId) ?? line.snapshotQty;
        if (freshQty !== line.snapshotQty) {
          await tx.stockCountLine.update({
            where: { id: line.id },
            data: { snapshotQty: freshQty },
          });
        }
      }

      await this.opLog.log(
        {
          entityType: 'STOCK_COUNT',
          entityId: id,
          action: 'START',
          beforeData: { status: 'DRAFT' },
          afterData: { status: 'COUNTING', startedAt: startedAt.toISOString() },
          description: `开始盘点单 ${existing.countNo}`,
        },
        tx,
      );

      return tx.stockCount.findUniqueOrThrow({ where: { id } });
    });
  }

  async submitCounts(id: string, dto: SubmitCountBatchDto, actor?: CountActor) {
    const resolved = this.actorOf(actor);
    if (!dto?.items?.length) {
      throw new BadRequestException('请至少提交 1 条盘点结果');
    }

    return this.prisma.$transaction(async (tx) => {
      const lockKey = `stock_count:${id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      const count = await tx.stockCount.findUnique({
        where: { id },
        include: { lines: true },
      });
      if (!count) throw new NotFoundException('盘点单不存在');
      assertWarehouseAccess(count.warehouseId);
      if (count.status !== 'COUNTING') {
        assertTransition(count.status, 'REVIEW', STOCK_COUNT_TRANSITIONS, '盘点单');
      }

      const lineMap = new Map(count.lines.map((l) => [l.id, l]));
      const now = new Date();
      let updatedCount = 0;

      for (const item of dto.items) {
        const line = lineMap.get(item.lineId);
        if (!line) {
          throw new BadRequestException(`盘点明细不存在：${item.lineId}`);
        }
        const qty = Number(item.countedQty);
        if (!Number.isInteger(qty) || qty < 0) {
          throw new BadRequestException('实盘数量必须为非负整数');
        }
        const isRecount = line.status === 'RECOUNT_REQUIRED' || line.countedQty !== null;
        await tx.stockCountLine.update({
          where: { id: line.id },
          data: {
            ...(line.countedQty === null
              ? { countedQty: qty, countedBy: resolved.email ?? null, countedAt: now }
              : {}),
            ...(isRecount
              ? { recountQty: qty, recountedBy: resolved.email ?? null, recountedAt: now }
              : {}),
            finalQty: qty,
            varianceQty: qty - line.snapshotQty,
            status: isRecount && line.countedQty !== null ? 'RECOUNTED' : 'COUNTED',
            ...(item.note !== undefined ? { note: item.note?.trim() || null } : {}),
          },
        });
        updatedCount++;
      }

      await this.opLog.log(
        {
          entityType: 'STOCK_COUNT',
          entityId: id,
          action: 'COUNT',
          afterData: { updatedLines: updatedCount },
          description: `盘点单 ${count.countNo} 录入 ${updatedCount} 条实盘数量`,
        },
        tx,
      );

      return { id: count.id, countNo: count.countNo, updatedLines: updatedCount };
    });
  }

  /**
   * PRD-309: Offline-safe PDA blind stock-count scan endpoint.
   * Resolves StockCount by ID or countNo, finds the matching line by (locationCode, sku),
   * records countedQty without ever leaking snapshotQty / variance back to the floor PDA.
   */
  async submitPdaBlindCount(idOrNo: string, dto: PdaBlindCountDto, actor?: CountActor) {
    const resolved = this.actorOf(actor);
    const ref = idOrNo.trim();
    const locCode = dto.locationCode.trim().toUpperCase();
    const skuCode = dto.sku.trim().toUpperCase();
    const qty = Number(dto.countedQty);
    if (!Number.isInteger(qty) || qty < 0) {
      throw new BadRequestException('实盘数量必须为非负整数');
    }

    return this.prisma.$transaction(async (tx) => {
      let count = await tx.stockCount.findUnique({
        where: { id: ref },
        include: {
          lines: {
            include: {
              location: { select: { code: true } },
              product: { select: { sku: true, barcode: true } },
            },
          },
        },
      });
      if (!count && typeof tx.stockCount.findFirst === 'function') {
        count = await tx.stockCount.findFirst({
          where: { countNo: ref },
          include: {
            lines: {
              include: {
                location: { select: { code: true } },
                product: { select: { sku: true, barcode: true } },
              },
            },
          },
        });
      }
      if (!count) throw new NotFoundException(`盘点单不存在：${ref}`);
      assertWarehouseAccess(count.warehouseId);
      if (count.status !== 'COUNTING') {
        assertTransition(count.status, 'REVIEW', STOCK_COUNT_TRANSITIONS, '盘点单');
      }

      const lockKey = `stock_count:${count.id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

      let matches = count.lines.filter(
        (l) =>
          (l.location?.code ?? '').trim().toUpperCase() === locCode &&
          ((l.product?.sku ?? '').trim().toUpperCase() === skuCode ||
            (l.product?.barcode ?? '').trim().toUpperCase() === skuCode),
      );
      if (matches.length === 0) {
        throw new BadRequestException(`盘点单 ${count.countNo} 中未找到库位 ${dto.locationCode} 下的商品 ${dto.sku}`);
      }
      if (matches.length > 1 && dto.batchNo?.trim()) {
        const wantBatch = dto.batchNo.trim().toUpperCase();
        matches = matches.filter((l) => (l.batchNo ?? '').trim().toUpperCase() === wantBatch);
      }
      if (matches.length === 0) {
        throw new BadRequestException(
          `盘点单 ${count.countNo} 中未找到库位 ${dto.locationCode}、商品 ${dto.sku}、批次 ${dto.batchNo} 对应的明细`,
        );
      }
      if (matches.length > 1) {
        throw new BadRequestException(
          `库位 ${dto.locationCode} 下商品 ${dto.sku} 存在 ${matches.length} 条多批次或跨货主盘点明细，请指定批次号（batchNo）或在 PC 端按明细行录入，避免错行覆盖`,
        );
      }
      const line = matches[0];

      const now = new Date();
      const isRecount = line.status === 'RECOUNT_REQUIRED' || line.countedQty !== null;
      await tx.stockCountLine.update({
        where: { id: line.id },
        data: {
          ...(line.countedQty === null
            ? { countedQty: qty, countedBy: resolved.email ?? null, countedAt: now }
            : {}),
          ...(isRecount
            ? { recountQty: qty, recountedBy: resolved.email ?? null, recountedAt: now }
            : {}),
          finalQty: qty,
          varianceQty: qty - line.snapshotQty,
          status: isRecount && line.countedQty !== null ? 'RECOUNTED' : 'COUNTED',
          ...(dto.note !== undefined ? { note: dto.note?.trim() || null } : {}),
        },
      });

      await this.opLog.log(
        {
          entityType: 'STOCK_COUNT',
          entityId: count.id,
          action: 'COUNT',
          afterData: { lineId: line.id, locationCode: locCode, sku: line.product.sku, countedQty: qty, pdaBlind: true },
          description: `PDA 盲盘 ${count.countNo}：${locCode} / ${line.product.sku} 实盘 ${qty}`,
        },
        tx,
      );

      // Strictly omit snapshotQty / varianceQty for blind-count integrity
      return {
        stockCountId: count.id,
        countNo: count.countNo,
        lineId: line.id,
        locationCode: line.location.code,
        sku: line.product.sku,
        recordedQty: qty,
        blind: true,
      };
    });
  }

  async submitForReview(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockKey = `stock_count:${id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      const count = await tx.stockCount.findUnique({
        where: { id },
        include: { lines: true },
      });
      if (!count) throw new NotFoundException('盘点单不存在');
      assertWarehouseAccess(count.warehouseId);
      assertTransition(count.status, 'REVIEW', STOCK_COUNT_TRANSITIONS, '盘点单');

      const pending = count.lines.filter(
        (l) => l.status === 'PENDING' || l.status === 'RECOUNT_REQUIRED' || l.finalQty === null,
      );
      if (pending.length > 0) {
        throw new BadRequestException(`尚有 ${pending.length} 条明细未完成实盘或复盘录入`);
      }

      const submittedAt = new Date();
      const claimed = await tx.stockCount.updateMany({
        where: { id, status: 'COUNTING' },
        data: { status: 'REVIEW', submittedAt },
      });
      if (claimed.count === 0) {
        const latest = await tx.stockCount.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? count.status, 'REVIEW', STOCK_COUNT_TRANSITIONS, '盘点单');
      }

      await this.opLog.log(
        {
          entityType: 'STOCK_COUNT',
          entityId: id,
          action: 'SUBMIT_REVIEW',
          beforeData: { status: 'COUNTING' },
          afterData: { status: 'REVIEW', submittedAt: submittedAt.toISOString() },
          description: `盘点单 ${count.countNo} 提交审批`,
        },
        tx,
      );

      return tx.stockCount.findUniqueOrThrow({ where: { id } });
    });
  }

  async requestRecount(id: string, dto: RequestRecountDto) {
    if (!dto?.lineIds?.length) {
      throw new BadRequestException('请选择至少 1 条需复盘的明细');
    }
    return this.prisma.$transaction(async (tx) => {
      const lockKey = `stock_count:${id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      const count = await tx.stockCount.findUnique({
        where: { id },
        include: { lines: { select: { id: true } } },
      });
      if (!count) throw new NotFoundException('盘点单不存在');
      assertWarehouseAccess(count.warehouseId);
      assertTransition(count.status, 'COUNTING', STOCK_COUNT_TRANSITIONS, '盘点单');

      const ownedIds = new Set(count.lines.map((l) => l.id));
      for (const lid of dto.lineIds) {
        if (!ownedIds.has(lid)) {
          throw new BadRequestException(`盘点明细不属于当前盘点单：${lid}`);
        }
      }

      const claimed = await tx.stockCount.updateMany({
        where: { id, status: 'REVIEW' },
        data: { status: 'COUNTING' },
      });
      if (claimed.count === 0) {
        const latest = await tx.stockCount.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? count.status, 'COUNTING', STOCK_COUNT_TRANSITIONS, '盘点单');
      }

      await tx.stockCountLine.updateMany({
        where: { stockCountId: id, id: { in: dto.lineIds } },
        data: {
          status: 'RECOUNT_REQUIRED',
          ...(dto.reason?.trim() ? { note: dto.reason.trim() } : {}),
        },
      });

      await this.opLog.log(
        {
          entityType: 'STOCK_COUNT',
          entityId: id,
          action: 'REQUEST_RECOUNT',
          beforeData: { status: 'REVIEW' },
          afterData: { status: 'COUNTING', recountLineCount: dto.lineIds.length, reason: dto.reason?.trim() ?? null },
          description: `盘点单 ${count.countNo} 退回 ${dto.lineIds.length} 条明细复盘${dto.reason?.trim() ? `（${dto.reason.trim()}）` : ''}`,
        },
        tx,
      );

      return tx.stockCount.findUniqueOrThrow({ where: { id } });
    });
  }

  async approve(id: string, dto: ApproveStockCountDto, actor?: CountActor) {
    const resolved = this.actorOf(actor);

    return this.prisma.$transaction(async (tx) => {
      const lockKey = `stock_count:${id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      const count = await tx.stockCount.findUnique({
        where: { id },
        include: {
          lines: {
            include: {
              location: { select: { code: true } },
              product: { select: { sku: true } },
            },
          },
        },
      });
      if (!count) throw new NotFoundException('盘点单不存在');
      assertWarehouseAccess(count.warehouseId);
      assertTransition(count.status, 'APPROVED', STOCK_COUNT_TRANSITIONS, '盘点单');

      // Claim REVIEW -> APPROVED first to lock the StockCount row against concurrent approvals.
      const approvedAt = new Date();
      const claimed = await tx.stockCount.updateMany({
        where: { id, status: 'REVIEW' },
        data: {
          status: 'APPROVED',
          approvedAt,
          approvedBy: resolved.email ?? null,
          ...(dto?.remark?.trim() ? { remark: dto.remark.trim() } : {}),
        },
      });
      if (claimed.count === 0) {
        const latest = await tx.stockCount.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? count.status, 'APPROVED', STOCK_COUNT_TRANSITIONS, '盘点单');
      }

      const since = count.startedAt ?? count.createdAt;

      // PRD-309: Practical Segregation of Duties (SoD) — non-SUPER_ADMIN counters cannot self-approve.
      const selfCounted = Boolean(
        resolved.email &&
          count.lines.some((l) => l.countedBy && l.countedBy.toLowerCase() === resolved.email!.toLowerCase()),
      );
      if (selfCounted && resolved.role !== 'SUPER_ADMIN') {
        throw new ForbiddenException(
          '职责分离（SoD）：盘点录入人与审批人不可为同一账号，请交由其他管理员或超级管理员复核审批',
        );
      }
      const sodOverride = selfCounted && resolved.role === 'SUPER_ADMIN';

      // PRD-309 / PRD-402: Single batched GROUP BY including inventoryId prevents N+1 queries
      // AND eliminates cross-expiry/cross-status double counting, while falling back to
      // (productId, locationId, batchNo) for legacy rows where inventoryId IS NULL.
      const movementByInvId = new Map<string, number>();
      const legacyMovementMap = new Map<string, number>();
      const movKey = (productId: string, locationId: string, batchNo: string | null) =>
        `${productId}@@${locationId}@@${batchNo ?? ''}`;
      if (typeof (tx.inventoryTransaction as any).groupBy === 'function' && count.lines.length > 0) {
        const productIds = [...new Set(count.lines.map((l) => l.productId))];
        const locationIds = [...new Set(count.lines.map((l) => l.locationId))];
        const grouped = await (tx.inventoryTransaction as any).groupBy({
          by: ['inventoryId', 'productId', 'locationId', 'batchNo'],
          _sum: { qtyChange: true },
          where: {
            warehouseId: count.warehouseId,
            productId: { in: productIds },
            locationId: { in: locationIds },
            createdAt: { gte: since },
            type: { in: [...MOVEMENT_TYPES] },
          },
        });
        for (const g of grouped as Array<{
          inventoryId?: string | null;
          productId: string;
          locationId: string;
          batchNo: string | null;
          _sum: { qtyChange: number | null };
        }>) {
          const delta = Number(g._sum.qtyChange ?? 0);
          if (g.inventoryId) {
            movementByInvId.set(g.inventoryId, (movementByInvId.get(g.inventoryId) ?? 0) + delta);
          } else {
            const k = movKey(g.productId, g.locationId, g.batchNo ?? null);
            legacyMovementMap.set(k, (legacyMovementMap.get(k) ?? 0) + delta);
          }
        }
      }

      const evaluated: Array<{
        line: (typeof count.lines)[number];
        movementSinceStart: number;
        expectedQty: number;
        finalQty: number;
        varianceQty: number;
        variancePct: number;
      }> = [];

      for (const line of count.lines) {
        const finalQty = line.finalQty ?? line.recountQty ?? line.countedQty ?? 0;
        let movementSinceStart = 0;
        if (typeof (tx.inventoryTransaction as any).groupBy === 'function') {
          const exactMove = line.inventoryId ? (movementByInvId.get(line.inventoryId) ?? 0) : 0;
          const legacyMove = legacyMovementMap.get(movKey(line.productId, line.locationId, line.batchNo ?? null)) ?? 0;
          movementSinceStart = exactMove + legacyMove;
        } else {
          const txAgg = await tx.inventoryTransaction.aggregate({
            _sum: { qtyChange: true },
            where: {
              warehouseId: count.warehouseId,
              ...(line.inventoryId
                ? {
                    OR: [
                      { inventoryId: line.inventoryId },
                      {
                        inventoryId: null,
                        productId: line.productId,
                        locationId: line.locationId,
                        batchNo: line.batchNo ?? null,
                      },
                    ],
                  }
                : {
                    productId: line.productId,
                    locationId: line.locationId,
                    batchNo: line.batchNo ?? null,
                  }),
              createdAt: { gte: since },
              type: { in: [...MOVEMENT_TYPES] },
            },
          });
          movementSinceStart = Number(txAgg._sum.qtyChange ?? 0);
        }
        const expectedQty = line.snapshotQty + movementSinceStart;
        const varianceQty = finalQty - expectedQty;
        const variancePct =
          expectedQty === 0
            ? varianceQty === 0
              ? 0
              : 100
            : (Math.abs(varianceQty) / Math.abs(expectedQty)) * 100;

        evaluated.push({ line, movementSinceStart, expectedQty, finalQty, varianceQty, variancePct });
      }

      const overThreshold = evaluated.filter(
        (e) => e.varianceQty !== 0 && e.variancePct > count.thresholdPct,
      );
      if (overThreshold.length > 0 && resolved.role !== 'SUPER_ADMIN') {
        throw new ForbiddenException(
          `存在 ${overThreshold.length} 条超阈值（>${count.thresholdPct}%）差异明细，须由超级管理员审批`,
        );
      }

      // PRD-309: Batch-approve zero-variance, zero-movement non-opening lines in 1 SQL round-trip.
      const zeroFastPathIds: string[] = [];
      const toProcess: typeof evaluated = [];
      for (const item of evaluated) {
        if (
          item.varianceQty === 0 &&
          item.movementSinceStart === 0 &&
          !(count.isOpening && item.finalQty > 0) &&
          item.line.finalQty === item.finalQty
        ) {
          zeroFastPathIds.push(item.line.id);
        } else {
          toProcess.push(item);
        }
      }
      if (zeroFastPathIds.length > 0 && typeof tx.stockCountLine?.updateMany === 'function') {
        await tx.stockCountLine.updateMany({
          where: { id: { in: zeroFastPathIds } },
          data: { status: 'APPROVED', varianceQty: 0, movementSinceStart: 0 },
        });
      }

      let adjustedLines = 0;
      let openingLines = 0;

      for (const item of toProcess) {
        const { line, movementSinceStart, finalQty, varianceQty } = item;

        await tx.stockCountLine.update({
          where: { id: line.id },
          data: {
            movementSinceStart,
            finalQty,
            varianceQty,
            status: 'APPROVED',
          },
        });

        if (!line.inventoryId) continue;

        if (varianceQty !== 0) {
          let qtyAfter: number;
          if (varianceQty < 0) {
            const need = -varianceQty;
            const upd = await tx.inventory.updateMany({
              where: { id: line.inventoryId, availableQty: { gte: need }, totalQty: { gte: need } },
              data: { availableQty: { increment: varianceQty }, totalQty: { increment: varianceQty } },
            });
            if (upd.count === 0) {
              const inv = await tx.inventory.findUnique({ where: { id: line.inventoryId } });
              if (!inv) {
                throw new BadRequestException(`库存记录已不存在（${line.inventoryId}）`);
              }
              throw new BadRequestException(
                `库位 ${line.location.code} SKU ${line.product.sku} 可用或总库存不足，无法冲减 ${varianceQty}`,
              );
            }
            const postInv = await tx.inventory.findUniqueOrThrow({
              where: { id: line.inventoryId },
              select: { availableQty: true },
            });
            qtyAfter = postInv.availableQty;
          } else {
            const inv = await tx.inventory.findUnique({ where: { id: line.inventoryId }, select: { id: true } });
            if (!inv) {
              throw new BadRequestException(`库存记录已不存在（${line.inventoryId}）`);
            }
            const postInv = await tx.inventory.update({
              where: { id: line.inventoryId },
              data: { availableQty: { increment: varianceQty }, totalQty: { increment: varianceQty } },
              select: { availableQty: true },
            });
            qtyAfter = postInv.availableQty;
          }
          const qtyBefore = qtyAfter - varianceQty;

          await this.invTx.record(
            {
              warehouseId: count.warehouseId,
              customerId: line.customerId,
              productId: line.productId,
              locationId: line.locationId,
              batchNo: line.batchNo ?? undefined,
              type: 'COUNT',
              qtyBefore,
              qtyChange: varianceQty,
              qtyAfter,
              refType: 'STOCK_COUNT',
              refId: count.id,
              refNo: count.countNo,
              sourceKey: `STOCK_COUNT:${line.id}`,
              reason: `${count.isOpening ? 'OPENING' : 'CYCLE_COUNT'}: 盘点单 ${count.countNo}`,
            },
            tx,
          );
          adjustedLines++;
          if (varianceQty < 0) {
            await releaseLocationIfEmpty(tx, line.locationId);
          }
        } else if (count.isOpening && finalQty > 0) {
          const priorTxCount = await tx.inventoryTransaction.count({
            where: {
              warehouseId: count.warehouseId,
              productId: line.productId,
              locationId: line.locationId,
              batchNo: line.batchNo ?? null,
            },
          });
          if (priorTxCount === 0) {
            await this.invTx.record(
              {
                warehouseId: count.warehouseId,
                customerId: line.customerId,
                productId: line.productId,
                locationId: line.locationId,
                batchNo: line.batchNo ?? undefined,
                type: 'COUNT',
                qtyBefore: 0,
                qtyChange: finalQty,
                qtyAfter: finalQty,
                refType: 'STOCK_COUNT',
                refId: count.id,
                refNo: count.countNo,
                sourceKey: `STOCK_COUNT:${line.id}`,
                reason: `OPENING: 期初全盘建账 ${count.countNo}`,
              },
              tx,
            );
            openingLines++;
          }
        }
      }

      // PRD-402: Only auto-unfreeze inventory rows tagged with freezeReason='SHORT_PICK'
      // (plus legacy untagged rows ONLY on SPOT short-pick counts), never releasing
      // QUALITY_HOLD / RECALL / DAMAGED_RETURN holds during full or zone cycle counts.
      const allCountedInvIds = [
        ...new Set(evaluated.map((e) => e.line.inventoryId).filter((invId): invId is string => Boolean(invId))),
      ];
      if (allCountedInvIds.length > 0 && typeof tx.inventory?.updateMany === 'function') {
        const unfreezeFilter: Record<string, unknown> =
          count.type === 'SPOT'
            ? {
                id: { in: allCountedInvIds },
                inventoryStatus: 'FROZEN',
                OR: [{ freezeReason: 'SHORT_PICK' }, { freezeReason: null }],
              }
            : {
                id: { in: allCountedInvIds },
                inventoryStatus: 'FROZEN',
                freezeReason: 'SHORT_PICK',
              };
        await tx.inventory.updateMany({
          where: unfreezeFilter,
          data: { inventoryStatus: 'QUALIFIED', freezeReason: null },
        });
      }

      const acc = computeAccuracy(
        evaluated.map((e) => ({
          locationId: e.line.locationId,
          snapshotQty: e.line.snapshotQty,
          movementSinceStart: e.movementSinceStart,
          varianceQty: e.varianceQty,
        })),
      );

      await this.opLog.log(
        {
          entityType: 'STOCK_COUNT',
          entityId: id,
          action: 'APPROVE',
          beforeData: { status: 'REVIEW' },
          afterData: {
            status: 'APPROVED',
            adjustedLines,
            openingLines,
            locationIraPct: acc.locationIraPct,
            skuAccuracyPct: acc.skuAccuracyPct,
            ...(sodOverride ? { sodOverride: true } : {}),
          },
          description: `审批通过盘点单 ${count.countNo}（调账 ${adjustedLines} 行，期初建账 ${openingLines} 行，库位 IRA ${acc.locationIraPct}%）${sodOverride ? ' [SoD_OVERRIDE]' : ''}`,
        },
        tx,
      );

      return tx.stockCount.findUniqueOrThrow({ where: { id } });
    }, { timeout: 60000 });
  }

  async cancel(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockKey = `stock_count:${id}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      const existing = await tx.stockCount.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('盘点单不存在');
      assertWarehouseAccess(existing.warehouseId);
      assertTransition(existing.status, 'CANCELLED', STOCK_COUNT_TRANSITIONS, '盘点单');

      const claimed = await tx.stockCount.updateMany({
        where: { id, status: { in: ['DRAFT', 'COUNTING', 'REVIEW'] } },
        data: { status: 'CANCELLED' },
      });
      if (claimed.count === 0) {
        const latest = await tx.stockCount.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? existing.status, 'CANCELLED', STOCK_COUNT_TRANSITIONS, '盘点单');
      }

      await this.opLog.log(
        {
          entityType: 'STOCK_COUNT',
          entityId: id,
          action: 'CANCEL',
          beforeData: { status: existing.status },
          afterData: { status: 'CANCELLED' },
          description: `取消盘点单 ${existing.countNo}`,
        },
        tx,
      );

      return tx.stockCount.findUniqueOrThrow({ where: { id } });
    });
  }
}
