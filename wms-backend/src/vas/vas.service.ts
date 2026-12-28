import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { assertTransition, VAS_WORK_ORDER_TRANSITIONS } from '../common/state-machine';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import { releaseLocationIfEmpty } from '../common/location-status.util';
import { StaleStateException } from '../common/stale-state.exception';
import {
  CancelVasDto,
  CreateVasFeeItemDto,
  CreateVasWorkOrderDto,
  QuoteVasDto,
  RejectVasQcDto,
  SubmitVasQcDto,
} from './dto/vas.dto';
import type { Actor } from '../users/users.service';

interface LockedBatchSlice {
  inventoryId: string;
  locationId: string;
  batchNo: string | null;
  qty: number;
  inboundDate: string | null;
  expiryDate?: string | null;
  storageType: string | null;
  inventoryStatus: string;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

@Injectable()
export class VasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly invTx: InventoryTransactionService,
    @Optional() private readonly integrations?: IntegrationsService,
  ) {}

  private parseLockedSlices(raw?: string | null): LockedBatchSlice[] {
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? (arr as LockedBatchSlice[]) : [];
    } catch {
      return [];
    }
  }

  private parsePhotos(raw?: string | null): string[] {
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.map(String) : [];
    } catch {
      return [];
    }
  }

  private formatOrder(row: any) {
    return {
      ...row,
      quotedAmount: row.quotedAmount != null ? Number(row.quotedAmount) : null,
      actualFeeAmount: Number(row.actualFeeAmount ?? 0),
      evidencePhotos: this.parsePhotos(row.evidencePhotosJson),
      lines: Array.isArray(row.lines)
        ? row.lines.map((l: any) => ({
            ...l,
            lockedAllocations: this.parseLockedSlices(l.lockedAllocationsJson),
          }))
        : undefined,
      feeItems: Array.isArray(row.feeItems)
        ? row.feeItems.map((f: any) => ({
            ...f,
            qty: Number(f.qty),
            unitPrice: Number(f.unitPrice),
            amount: Number(f.amount),
          }))
        : undefined,
    };
  }

  // ─── Queries ──────────────────────────────────────────────────────────

  async list(
    query: {
      status?: string;
      vasType?: string;
      customerId?: string;
      q?: string;
      page?: number;
      pageSize?: number;
    },
    options?: { portalCustomerId?: string },
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const wh = options?.portalCustomerId ? null : scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) {
      return { data: [], pagination: { page, pageSize, total: 0 } };
    }

    const where: Record<string, unknown> = {};
    if (wh) where.warehouseId = wh;
    if (options?.portalCustomerId) {
      where.customerId = options.portalCustomerId;
    } else if (query.customerId?.trim()) {
      where.customerId = query.customerId.trim();
    }
    if (query.status?.trim()) where.status = query.status.trim();
    if (query.vasType?.trim()) where.vasType = query.vasType.trim();
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { vasNo: { contains: q, mode: 'insensitive' } },
        { remark: { contains: q, mode: 'insensitive' } },
        { customer: { name: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [rows, total] = await Promise.all([
      this.prisma.vasWorkOrder.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: {
          warehouse: { select: { id: true, code: true, name: true } },
          customer: { select: { id: true, code: true, name: true, billingCurrency: true } },
          lines: {
            include: {
              product: { select: { id: true, sku: true, name: true, externalSkuId: true } },
              targetLocation: { select: { id: true, code: true } },
            },
          },
          feeItems: true,
        },
      }),
      this.prisma.vasWorkOrder.count({ where }),
    ]);

    return {
      data: rows.map((r) => this.formatOrder(r)),
      pagination: { page, pageSize, total },
    };
  }

  async detail(id: string, scopedCustomerId?: string) {
    const row = await this.prisma.vasWorkOrder.findUnique({
      where: { id },
      include: {
        warehouse: { select: { id: true, code: true, name: true } },
        customer: { select: { id: true, code: true, name: true, billingCurrency: true } },
        lines: {
          include: {
            product: { select: { id: true, sku: true, name: true, externalSkuId: true } },
            targetLocation: { select: { id: true, code: true } },
          },
        },
        feeItems: true,
      },
    });
    if (!row) throw new NotFoundException('VAS 增值服务工单不存在');
    if (scopedCustomerId) {
      if (row.customerId !== scopedCustomerId) {
        throw new NotFoundException('VAS 增值服务工单不存在');
      }
    } else {
      assertWarehouseAccess(row.warehouseId);
    }
    return this.formatOrder(row);
  }

  // ─── Create (DRAFT) ───────────────────────────────────────────────────

  async create(dto: CreateVasWorkOrderDto, actor?: Partial<Actor>, forcedCustomerId?: string) {
    const customerId = forcedCustomerId?.trim() || dto.customerId?.trim();
    if (!customerId) throw new BadRequestException('必须指定归属货主 customerId');

    const warehouseId = forcedCustomerId
      ? dto.warehouseId.trim()
      : (resolveScopedWarehouseForWrite(dto.warehouseId) ?? dto.warehouseId.trim());

    const [customer, warehouse] = await Promise.all([
      this.prisma.customer.findUnique({
        where: { id: customerId },
        select: { id: true, billingCurrency: true },
      }),
      this.prisma.warehouse.findUnique({ where: { id: warehouseId }, select: { id: true } }),
    ]);
    if (!customer) throw new NotFoundException('货主不存在');
    if (!warehouse) throw new NotFoundException('仓库不存在');

    // Validate all products belong to customerId & target locations belong to warehouseId
    const prodIds = [...new Set(dto.lines.map((l) => l.productId))];
    const products = await this.prisma.product.findMany({
      where: { id: { in: prodIds } },
      select: { id: true, sku: true, customerId: true },
    });
    const prodMap = new Map(products.map((p) => [p.id, p]));
    for (const l of dto.lines) {
      const p = prodMap.get(l.productId);
      if (!p) throw new NotFoundException(`商品 ${l.productId} 不存在`);
      if (p.customerId !== customerId) {
        throw new BadRequestException(`商品 ${p.sku} 不属于当前货主，禁止跨货主作业`);
      }
    }

    const locIds = [...new Set(dto.lines.map((l) => l.targetLocationId).filter(Boolean) as string[])];
    if (locIds.length > 0) {
      const locs = await this.prisma.location.findMany({
        where: { id: { in: locIds } },
        select: { id: true, code: true, warehouseId: true },
      });
      const locMap = new Map(locs.map((loc) => [loc.id, loc]));
      for (const lid of locIds) {
        const loc = locMap.get(lid);
        if (!loc) throw new NotFoundException(`目标库位 ${lid} 不存在`);
        if (loc.warehouseId !== warehouseId) {
          throw new BadRequestException(`目标库位 ${loc.code} 不属于当前仓库`);
        }
      }
    }

    const feeDrafts = (dto.feeItems ?? []).map((f) => ({
      itemCode: f.itemCode.trim().toUpperCase(),
      feeName: f.feeName.trim(),
      qty: round2(Number(f.qty)),
      unitPrice: Number(f.unitPrice),
      amount: round2(Number(f.qty) * Number(f.unitPrice)),
      billable: f.billable !== false,
    }));
    const actualFeeAmount = round2(
      feeDrafts.filter((f) => f.billable).reduce((s, f) => s + f.amount, 0),
    );
    const currency = (dto.currency?.trim() || customer.billingCurrency || 'CAD').toUpperCase();

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const created = await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('vas_work_order_no'))`;
          const prefix = dailyPrefix('VAS');
          const last = await tx.vasWorkOrder.findFirst({
            where: { vasNo: { startsWith: prefix } },
            orderBy: { vasNo: 'desc' },
            select: { vasNo: true },
          });
          const vasNo = nextDocNo(prefix, last?.vasNo ?? null);

          const order = await tx.vasWorkOrder.create({
            data: {
              vasNo,
              warehouseId,
              customerId,
              vasType: dto.vasType,
              sourceRefType: dto.sourceRefType?.trim() || null,
              sourceRefId: dto.sourceRefId?.trim() || null,
              status: 'DRAFT',
              actualFeeAmount,
              currency,
              remark: dto.remark?.trim() || null,
              lines: {
                create: dto.lines.map((l) => ({
                  direction: l.direction,
                  productId: l.productId,
                  inventoryId: l.inventoryId?.trim() || null,
                  fromInventoryStatus: l.fromInventoryStatus ?? 'QUALIFIED',
                  targetLocationId: l.targetLocationId?.trim() || null,
                  newFnsku: l.newFnsku?.trim() || null,
                  plannedQty: l.plannedQty,
                })),
              },
              ...(feeDrafts.length > 0 ? { feeItems: { create: feeDrafts } } : {}),
            },
            include: {
              warehouse: { select: { id: true, code: true, name: true } },
              customer: { select: { id: true, code: true, name: true } },
              lines: { include: { product: { select: { id: true, sku: true, name: true } } } },
              feeItems: true,
            },
          });

          await this.opLog.log(
            {
              entityType: 'VAS_WORK_ORDER',
              entityId: order.id,
              action: 'CREATE',
              afterData: { vasNo, vasType: order.vasType, status: 'DRAFT', lineCount: dto.lines.length },
              description: `创建 VAS 增值工单 ${vasNo}（${order.vasType}）`,
              operatorId: actor?.sub,
            },
            tx,
          );

          return order;
        });
        return this.formatOrder(created);
      } catch (err) {
        if (isUniqueViolation(err) && attempt < 4) continue;
        throw err;
      }
    }
    throw new ConflictException('生成 VAS 工单号冲突，请重试');
  }

  // ─── Quote (DRAFT -> QUOTED_PENDING_CONFIRM) ──────────────────────────

  async quote(id: string, dto: QuoteVasDto, actor?: Partial<Actor>) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.vasWorkOrder.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('VAS 工单不存在');
      assertWarehouseAccess(existing.warehouseId);
      assertTransition(existing.status, 'QUOTED_PENDING_CONFIRM', VAS_WORK_ORDER_TRANSITIONS, 'VAS 工单');

      if (dto.feeItems && dto.feeItems.length > 0) {
        await tx.vasWorkOrderFee.deleteMany({ where: { vasWorkOrderId: id } });
        await tx.vasWorkOrderFee.createMany({
          data: dto.feeItems.map((f) => ({
            vasWorkOrderId: id,
            itemCode: f.itemCode.trim().toUpperCase(),
            feeName: f.feeName.trim(),
            qty: round2(Number(f.qty)),
            unitPrice: Number(f.unitPrice),
            amount: round2(Number(f.qty) * Number(f.unitPrice)),
            billable: f.billable !== false,
          })),
        });
      }

      const nextFees = await tx.vasWorkOrderFee.findMany({ where: { vasWorkOrderId: id } });
      const actualFeeAmount = round2(
        nextFees.filter((f) => f.billable).reduce((s, f) => s + Number(f.amount), 0),
      );

      const claimed = await tx.vasWorkOrder.updateMany({
        where: { id, status: 'DRAFT' },
        data: {
          status: 'QUOTED_PENDING_CONFIRM',
          quotedAmount: round2(Number(dto.quotedAmount)),
          actualFeeAmount: actualFeeAmount > 0 ? actualFeeAmount : round2(Number(dto.quotedAmount)),
          ...(dto.currency ? { currency: dto.currency.trim().toUpperCase() } : {}),
          ...(dto.remark ? { remark: dto.remark.trim() } : {}),
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException('VAS 工单状态已变更，请刷新页面');
      }

      const fresh = await tx.vasWorkOrder.findUniqueOrThrow({
        where: { id },
        include: { lines: true, feeItems: true },
      });

      await this.opLog.log(
        {
          entityType: 'VAS_WORK_ORDER',
          entityId: id,
          action: 'QUOTE',
          beforeData: { status: existing.status },
          afterData: { status: 'QUOTED_PENDING_CONFIRM', quotedAmount: dto.quotedAmount },
          description: `VAS 工单 ${existing.vasNo} 提交报价 ${round2(dto.quotedAmount)} ${fresh.currency}，待货主确认`,
          operatorId: actor?.sub,
        },
        tx,
      );

      if (this.integrations) {
        await this.integrations.enqueueEvent(
          {
            eventType: 'VAS_QUOTED',
            entityType: 'VAS_WORK_ORDER',
            entityId: id,
            warehouseId: existing.warehouseId,
            customerId: existing.customerId,
            payload: {
              vasNo: existing.vasNo,
              vasType: existing.vasType,
              quotedAmount: round2(Number(dto.quotedAmount)),
              currency: fresh.currency,
            },
          },
          tx,
        );
      }

      return fresh;
    });
    return this.formatOrder(updated);
  }

  // ─── Internal Helper: Atomic FIFO Source Material Freeze ──────────────

  private async freezeMaterialsInTx(
    tx: any,
    vas: {
      id: string;
      vasNo: string;
      warehouseId: string;
      customerId: string;
      status: string;
      lines: Array<{
        id: string;
        direction: string;
        productId: string;
        inventoryId: string | null;
        fromInventoryStatus: string;
        plannedQty: number;
      }>;
    },
    actorId?: string,
  ) {
    const consumeLines = vas.lines.filter((l) => l.direction === 'CONSUME_SOURCE');

    for (const line of consumeLines) {
      let remaining = Number(line.plannedQty);
      const lockedSlices: LockedBatchSlice[] = [];

      const candidates = line.inventoryId
        ? await tx.inventory.findMany({
            where: {
              id: line.inventoryId,
              warehouseId: vas.warehouseId,
              customerId: vas.customerId,
              productId: line.productId,
              availableQty: { gt: 0 },
            },
          })
        : await tx.inventory.findMany({
            where: {
              warehouseId: vas.warehouseId,
              customerId: vas.customerId,
              productId: line.productId,
              inventoryStatus: line.fromInventoryStatus,
              availableQty: { gt: 0 },
            },
            orderBy: [{ inboundDate: 'asc' }, { createdAt: 'asc' }],
          });

      for (const inv of candidates) {
        if (remaining <= 0) break;
        const take = Math.min(remaining, Number(inv.availableQty));
        if (take <= 0) continue;

        const locked = await tx.inventory.updateMany({
          where: { id: inv.id, availableQty: { gte: take } },
          data: {
            availableQty: { decrement: take },
            frozenQty: { increment: take },
          },
        });
        if (locked.count === 0) continue;

        lockedSlices.push({
          inventoryId: inv.id,
          locationId: inv.locationId,
          batchNo: inv.batchNo ?? null,
          qty: take,
          inboundDate: inv.inboundDate ? new Date(inv.inboundDate).toISOString() : null,
          expiryDate: inv.expiryDate ? new Date(inv.expiryDate).toISOString() : null,
          storageType: inv.storageType ?? null,
          inventoryStatus: inv.inventoryStatus,
        });

        await this.invTx.record(
          {
            warehouseId: vas.warehouseId,
            customerId: vas.customerId,
            inventoryId: inv.id,
            productId: line.productId,
            locationId: inv.locationId,
            batchNo: inv.batchNo ?? undefined,
            type: 'FREEZE',
            qtyBefore: Number(inv.availableQty),
            qtyChange: -take,
            qtyAfter: Number(inv.availableQty) - take,
            refType: 'VAS_WORK_ORDER',
            refId: vas.id,
            refNo: vas.vasNo,
            reason: `VAS 工单 ${vas.vasNo} 锁库备料（${line.fromInventoryStatus}）`,
            operatorId: actorId,
          },
          tx,
        );

        remaining -= take;
      }

      if (remaining > 0) {
        throw new BadRequestException(
          `源库存不足：工单 ${vas.vasNo} 需锁定 ${line.plannedQty} 件（状态 ${line.fromInventoryStatus}），尚缺 ${remaining} 件`,
        );
      }

      await tx.vasWorkOrderLine.update({
        where: { id: line.id },
        data: {
          inventoryId: lockedSlices[0]?.inventoryId ?? line.inventoryId,
          lockedAllocationsJson: JSON.stringify(lockedSlices),
        },
      });
    }
  }

  // ─── Freeze Materials (DRAFT or QUOTED_PENDING_CONFIRM -> MATERIAL_FROZEN)

  async freezeMaterials(id: string, actor?: Partial<Actor>, scopedCustomerId?: string) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.vasWorkOrder.findUnique({
        where: { id },
        include: { lines: true, feeItems: true },
      });
      if (!existing) throw new NotFoundException('VAS 工单不存在');
      if (scopedCustomerId) {
        if (existing.customerId !== scopedCustomerId) {
          throw new NotFoundException('VAS 工单不存在');
        }
        if (existing.status !== 'QUOTED_PENDING_CONFIRM') {
          throw new BadRequestException('货主仅可确认处于「已报价待货主确认」状态的工单');
        }
      } else {
        assertWarehouseAccess(existing.warehouseId);
      }

      assertTransition(existing.status, 'MATERIAL_FROZEN', VAS_WORK_ORDER_TRANSITIONS, 'VAS 工单');

      const claimed = await tx.vasWorkOrder.updateMany({
        where: { id, status: existing.status },
        data: { status: 'MATERIAL_FROZEN' },
      });
      if (claimed.count === 0) {
        throw new ConflictException('VAS 工单状态已变更，请刷新页面');
      }

      await this.freezeMaterialsInTx(tx, existing, actor?.sub);

      await this.opLog.log(
        {
          entityType: 'VAS_WORK_ORDER',
          entityId: id,
          action: scopedCustomerId ? 'CUSTOMER_CONFIRM_QUOTE' : 'FREEZE_MATERIALS',
          beforeData: { status: existing.status },
          afterData: { status: 'MATERIAL_FROZEN' },
          description: `VAS 工单 ${existing.vasNo} ${scopedCustomerId ? '货主确认报价并' : '审核通过并'}完成源库存锁库`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return tx.vasWorkOrder.findUniqueOrThrow({
        where: { id },
        include: { lines: true, feeItems: true },
      });
    });

    return this.formatOrder(updated);
  }

  // ─── Start Work (MATERIAL_FROZEN -> IN_PROGRESS) ──────────────────────

  async startWork(id: string, actor?: Partial<Actor>) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.vasWorkOrder.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('VAS 工单不存在');
      assertWarehouseAccess(existing.warehouseId);
      assertTransition(existing.status, 'IN_PROGRESS', VAS_WORK_ORDER_TRANSITIONS, 'VAS 工单');

      const claimed = await tx.vasWorkOrder.updateMany({
        where: { id, status: 'MATERIAL_FROZEN' },
        data: { status: 'IN_PROGRESS', operatorId: actor?.sub ?? existing.operatorId, qcRejectReason: null },
      });
      if (claimed.count === 0) {
        throw new ConflictException('VAS 工单状态已变更，请刷新页面');
      }

      await this.opLog.log(
        {
          entityType: 'VAS_WORK_ORDER',
          entityId: id,
          action: 'START_WORK',
          beforeData: { status: existing.status },
          afterData: { status: 'IN_PROGRESS', operatorId: actor?.sub ?? null },
          description: `VAS 工单 ${existing.vasNo} 车间领单开始作业`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return tx.vasWorkOrder.findUniqueOrThrow({ where: { id }, include: { lines: true, feeItems: true } });
    });
    return this.formatOrder(updated);
  }

  // ─── Submit For QC (IN_PROGRESS -> QC_REVIEW) ─────────────────────────

  async submitForQc(id: string, dto: SubmitVasQcDto, actor?: Partial<Actor>) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.vasWorkOrder.findUnique({
        where: { id },
        include: { lines: true, feeItems: true },
      });
      if (!existing) throw new NotFoundException('VAS 工单不存在');
      assertWarehouseAccess(existing.warehouseId);
      assertTransition(existing.status, 'QC_REVIEW', VAS_WORK_ORDER_TRANSITIONS, 'VAS 工单');

      const lineMap = new Map(existing.lines.map((l) => [l.id, l]));
      for (const lp of dto.lineProgress ?? []) {
        const line = lineMap.get(lp.lineId);
        if (!line) throw new NotFoundException(`明细行 ${lp.lineId} 不存在`);
        const scrapQty = Math.max(0, Number(lp.scrapQty ?? 0));
        if (line.direction === 'CONSUME_SOURCE' && lp.completedQty + scrapQty > line.plannedQty) {
          throw new BadRequestException(
            `源消耗行完工数 (${lp.completedQty}) + 损耗报废数 (${scrapQty}) 不可超过计划锁库数 (${line.plannedQty})`,
          );
        }
        await tx.vasWorkOrderLine.update({
          where: { id: lp.lineId },
          data: {
            completedQty: lp.completedQty,
            scrapQty,
            ...(lp.targetLocationId !== undefined ? { targetLocationId: lp.targetLocationId || null } : {}),
            ...(lp.newFnsku !== undefined ? { newFnsku: lp.newFnsku?.trim() || null } : {}),
          },
        });
      }

      // Default completedQty to plannedQty for untouched lines so QC sees accurate totals
      const touchedIds = new Set((dto.lineProgress ?? []).map((p) => p.lineId));
      for (const line of existing.lines) {
        if (!touchedIds.has(line.id) && line.completedQty === 0 && line.scrapQty === 0) {
          await tx.vasWorkOrderLine.update({
            where: { id: line.id },
            data: { completedQty: line.plannedQty },
          });
        }
      }

      if (dto.extraFees && dto.extraFees.length > 0) {
        await tx.vasWorkOrderFee.createMany({
          data: dto.extraFees.map((f) => ({
            vasWorkOrderId: id,
            itemCode: f.itemCode.trim().toUpperCase(),
            feeName: f.feeName.trim(),
            qty: round2(Number(f.qty)),
            unitPrice: Number(f.unitPrice),
            amount: round2(Number(f.qty) * Number(f.unitPrice)),
            billable: f.billable !== false,
          })),
        });
      }

      const allFees = await tx.vasWorkOrderFee.findMany({ where: { vasWorkOrderId: id } });
      const actualFeeAmount = round2(
        allFees.filter((f) => f.billable).reduce((s, f) => s + Number(f.amount), 0),
      );

      const mergedPhotos = dto.evidencePhotos
        ? [...new Set([...this.parsePhotos(existing.evidencePhotosJson), ...dto.evidencePhotos.filter(Boolean)])]
        : this.parsePhotos(existing.evidencePhotosJson);

      const claimed = await tx.vasWorkOrder.updateMany({
        where: { id, status: 'IN_PROGRESS' },
        data: {
          status: 'QC_REVIEW',
          laborMinutes: dto.laborMinutes ?? existing.laborMinutes,
          actualFeeAmount,
          evidencePhotosJson: mergedPhotos.length > 0 ? JSON.stringify(mergedPhotos) : existing.evidencePhotosJson,
          ...(dto.remark ? { remark: dto.remark.trim() } : {}),
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException('VAS 工单状态已变更，请刷新页面');
      }

      await this.opLog.log(
        {
          entityType: 'VAS_WORK_ORDER',
          entityId: id,
          action: 'SUBMIT_QC',
          beforeData: { status: existing.status },
          afterData: { status: 'QC_REVIEW', laborMinutes: dto.laborMinutes ?? existing.laborMinutes, photoCount: mergedPhotos.length },
          description: `VAS 工单 ${existing.vasNo} 完工提报质检（实耗工时 ${dto.laborMinutes ?? existing.laborMinutes} 分钟）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return tx.vasWorkOrder.findUniqueOrThrow({ where: { id }, include: { lines: true, feeItems: true } });
    });
    return this.formatOrder(updated);
  }

  // ─── Reject QC (QC_REVIEW -> IN_PROGRESS) ─────────────────────────────

  async rejectQc(id: string, dto: RejectVasQcDto, actor?: Partial<Actor>) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.vasWorkOrder.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('VAS 工单不存在');
      assertWarehouseAccess(existing.warehouseId);
      assertTransition(existing.status, 'IN_PROGRESS', VAS_WORK_ORDER_TRANSITIONS, 'VAS 工单');

      const claimed = await tx.vasWorkOrder.updateMany({
        where: { id, status: 'QC_REVIEW' },
        data: { status: 'IN_PROGRESS', qcRejectReason: dto.reason.trim(), qcBy: actor?.sub ?? null },
      });
      if (claimed.count === 0) {
        throw new ConflictException('VAS 工单状态已变更，请刷新页面');
      }

      await this.opLog.log(
        {
          entityType: 'VAS_WORK_ORDER',
          entityId: id,
          action: 'QC_REJECT',
          beforeData: { status: 'QC_REVIEW' },
          afterData: { status: 'IN_PROGRESS', reason: dto.reason.trim() },
          description: `VAS 工单 ${existing.vasNo} 质检驳回返工：${dto.reason.trim()}`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return tx.vasWorkOrder.findUniqueOrThrow({ where: { id }, include: { lines: true, feeItems: true } });
    });
    return this.formatOrder(updated);
  }

  // ─── Approve QC & Atomic Inventory Conversion (QC_REVIEW -> COMPLETED) ─

  async approveQcAndComplete(id: string, actor?: Partial<Actor>) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.vasWorkOrder.findUnique({
        where: { id },
        include: { lines: true, feeItems: true },
      });
      if (!existing) throw new NotFoundException('VAS 工单不存在');
      assertWarehouseAccess(existing.warehouseId);
      assertTransition(existing.status, 'COMPLETED', VAS_WORK_ORDER_TRANSITIONS, 'VAS 工单');

      const completedAt = new Date();
      const actualFeeAmount = round2(
        existing.feeItems.filter((f) => f.billable).reduce((s, f) => s + Number(f.amount), 0),
      );

      // Atomically claim QC_REVIEW -> COMPLETED so concurrent clicks cannot double-convert stock
      const claimed = await tx.vasWorkOrder.updateMany({
        where: { id, status: 'QC_REVIEW' },
        data: {
          status: 'COMPLETED',
          qcBy: actor?.sub ?? null,
          qcRejectReason: null,
          actualFeeAmount,
          completedAt,
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException('VAS 工单状态已变更或已完工，请刷新页面');
      }

      // 1. Consume frozen source inventory & preserve earliest inboundDate, expiryDate + storageType
      let earliestInboundDate: Date | null = null;
      let earliestExpiryDate: Date | null = null;
      let inheritedStorageType: string | null = null;
      let fallbackLocationId: string | null = null;
      const touchedSourceLocations = new Set<string>();

      const consumeLines = existing.lines.filter((l) => l.direction === 'CONSUME_SOURCE');
      for (const line of consumeLines) {
        const slices = this.parseLockedSlices(line.lockedAllocationsJson);
        const lockedTotal = slices.reduce((s, sl) => s + sl.qty, 0);
        const usedQty = Math.min(
          lockedTotal,
          line.completedQty + line.scrapQty > 0 ? line.completedQty + line.scrapQty : lockedTotal,
        );
        let toConsume = usedQty;

        for (let slIdx = 0; slIdx < slices.length; slIdx += 1) {
          const sl = slices[slIdx];
          if (!fallbackLocationId) fallbackLocationId = sl.locationId;
          touchedSourceLocations.add(sl.locationId);
          if (sl.inboundDate) {
            const d = new Date(sl.inboundDate);
            if (!Number.isNaN(d.getTime()) && (!earliestInboundDate || d < earliestInboundDate)) {
              earliestInboundDate = d;
            }
          }
          if (sl.expiryDate) {
            const exp = new Date(sl.expiryDate);
            if (!Number.isNaN(exp.getTime()) && (!earliestExpiryDate || exp < earliestExpiryDate)) {
              earliestExpiryDate = exp;
            }
          }
          if (!inheritedStorageType && sl.storageType) {
            inheritedStorageType = sl.storageType;
          }

          const consumeTake = Math.min(toConsume, sl.qty);
          const unfreezeTake = sl.qty - consumeTake;
          toConsume -= consumeTake;

          const invRow = await tx.inventory.findUnique({ where: { id: sl.inventoryId } });
          if (!invRow) continue;

          if (consumeTake > 0) {
            const beforeTotal = Number(invRow.totalQty);
            if (typeof tx.inventory.updateMany === 'function') {
              const dec = await tx.inventory.updateMany({
                where: {
                  id: sl.inventoryId,
                  frozenQty: { gte: consumeTake },
                  totalQty: { gte: consumeTake },
                },
                data: {
                  frozenQty: { decrement: consumeTake },
                  totalQty: { decrement: consumeTake },
                },
              });
              if (dec.count === 0) {
                throw new StaleStateException('VAS 完工扣减源库存时冻结量不足，请刷新重试。');
              }
            } else {
              await tx.inventory.update({
                where: { id: sl.inventoryId },
                data: {
                  frozenQty: { decrement: consumeTake },
                  totalQty: { decrement: consumeTake },
                },
              });
            }
            await this.invTx.record(
              {
                warehouseId: existing.warehouseId,
                customerId: existing.customerId,
                inventoryId: sl.inventoryId,
                productId: line.productId,
                locationId: sl.locationId,
                batchNo: sl.batchNo ?? undefined,
                type: 'ADJUST',
                qtyBefore: beforeTotal,
                qtyChange: -consumeTake,
                qtyAfter: beforeTotal - consumeTake,
                refType: 'VAS_WORK_ORDER',
                refId: existing.id,
                refNo: existing.vasNo,
                sourceKey: `VAS_CONSUME:${existing.id}:${line.id}:${slIdx}`,
                reason: `VAS 工单 ${existing.vasNo} 完工扣减源库存（${existing.vasType}）`,
                operatorId: actor?.sub,
              },
              tx,
            );
          }

          if (unfreezeTake > 0) {
            const beforeAvail = Number(invRow.availableQty);
            if (typeof tx.inventory.updateMany === 'function') {
              const unf = await tx.inventory.updateMany({
                where: { id: sl.inventoryId, frozenQty: { gte: unfreezeTake } },
                data: {
                  frozenQty: { decrement: unfreezeTake },
                  availableQty: { increment: unfreezeTake },
                },
              });
              if (unf.count === 0) {
                throw new StaleStateException('VAS 退回未消耗冻结余量时库存并发变更，请刷新重试。');
              }
            } else {
              await tx.inventory.update({
                where: { id: sl.inventoryId },
                data: {
                  frozenQty: { decrement: unfreezeTake },
                  availableQty: { increment: unfreezeTake },
                },
              });
            }
            await this.invTx.record(
              {
                warehouseId: existing.warehouseId,
                customerId: existing.customerId,
                inventoryId: sl.inventoryId,
                productId: line.productId,
                locationId: sl.locationId,
                batchNo: sl.batchNo ?? undefined,
                type: 'UNFREEZE',
                qtyBefore: beforeAvail,
                qtyChange: unfreezeTake,
                qtyAfter: beforeAvail + unfreezeTake,
                refType: 'VAS_WORK_ORDER',
                refId: existing.id,
                refNo: existing.vasNo,
                sourceKey: `VAS_UNFREEZE:${existing.id}:${line.id}:${slIdx}`,
                reason: `VAS 工单 ${existing.vasNo} 退回未消耗锁库余量`,
                operatorId: actor?.sub,
              },
              tx,
            );
          }
        }
      }

      // 2. Produce target inventory (inheriting earliestInboundDate, earliestExpiryDate & storageType)
      const produceLines = existing.lines.filter((l) => l.direction === 'PRODUCE_TARGET');
      for (const line of produceLines) {
        const produceQty = line.completedQty > 0 ? line.completedQty : line.plannedQty;
        if (produceQty <= 0) continue;

        const targetLocId = line.targetLocationId || fallbackLocationId;
        if (!targetLocId) {
          throw new BadRequestException('产出目标商品缺少上架库位（targetLocationId），请先指定库位');
        }

        const existingTarget = await tx.inventory.findFirst({
          where: {
            warehouseId: existing.warehouseId,
            customerId: existing.customerId,
            productId: line.productId,
            locationId: targetLocId,
            inventoryStatus: 'QUALIFIED',
            batchNo: existing.vasNo,
            expiryDate: earliestExpiryDate,
          },
        });

        let qtyBefore = 0;
        let targetInvId: string | undefined;
        if (existingTarget) {
          qtyBefore = Number(existingTarget.totalQty);
          targetInvId = existingTarget.id;
          await tx.inventory.update({
            where: { id: existingTarget.id },
            data: {
              availableQty: { increment: produceQty },
              totalQty: { increment: produceQty },
            },
          });
        } else {
          const createdTarget = await tx.inventory.create({
            data: {
              warehouseId: existing.warehouseId,
              customerId: existing.customerId,
              productId: line.productId,
              locationId: targetLocId,
              batchNo: existing.vasNo,
              expiryDate: earliestExpiryDate,
              availableQty: produceQty,
              frozenQty: 0,
              totalQty: produceQty,
              inventoryStatus: 'QUALIFIED',
              inboundDate: earliestInboundDate ?? completedAt,
              storageType: inheritedStorageType ?? 'DROPSHIP',
            },
          });
          targetInvId = createdTarget?.id;
        }

        if (typeof tx.location?.updateMany === 'function') {
          await tx.location.updateMany({
            where: { id: targetLocId, status: 'EMPTY' },
            data: { status: 'OCCUPIED' },
          });
        }

        await this.invTx.record(
          {
            warehouseId: existing.warehouseId,
            customerId: existing.customerId,
            inventoryId: targetInvId,
            productId: line.productId,
            locationId: targetLocId,
            batchNo: existing.vasNo,
            type: 'ADJUST',
            qtyBefore,
            qtyChange: produceQty,
            qtyAfter: qtyBefore + produceQty,
            refType: 'VAS_WORK_ORDER',
            refId: existing.id,
            refNo: existing.vasNo,
            sourceKey: `VAS_PRODUCE:${existing.id}:${line.id}`,
            reason: `VAS 工单 ${existing.vasNo} 完工产出合格库存${line.newFnsku ? `（新 FNSKU: ${line.newFnsku}）` : ''}`,
            operatorId: actor?.sub,
          },
          tx,
        );
      }

      for (const srcLocId of touchedSourceLocations) {
        await releaseLocationIfEmpty(tx, srcLocId);
      }

      await this.opLog.log(
        {
          entityType: 'VAS_WORK_ORDER',
          entityId: id,
          action: 'COMPLETE',
          beforeData: { status: 'QC_REVIEW' },
          afterData: {
            status: 'COMPLETED',
            actualFeeAmount,
            currency: existing.currency,
            inheritedInboundDate: earliestInboundDate?.toISOString() ?? null,
            inheritedStorageType,
          },
          description: `VAS 工单 ${existing.vasNo} 质检通过并完成原子库存转换，计费入账 ${actualFeeAmount} ${existing.currency}`,
          operatorId: actor?.sub,
        },
        tx,
      );

      if (this.integrations) {
        await this.integrations.enqueueEvent(
          {
            eventType: 'VAS_WORK_ORDER_COMPLETED',
            entityType: 'VAS_WORK_ORDER',
            entityId: id,
            warehouseId: existing.warehouseId,
            customerId: existing.customerId,
            payload: {
              vasNo: existing.vasNo,
              vasType: existing.vasType,
              actualFeeAmount,
              currency: existing.currency,
              completedAt: completedAt.toISOString(),
            },
          },
          tx,
        );
      }

      return tx.vasWorkOrder.findUniqueOrThrow({
        where: { id },
        include: { lines: true, feeItems: true },
      });
    });

    return this.formatOrder(updated);
  }

  // ─── Cancel (Unfreezes Any Locked Source Inventory) ───────────────────

  async cancel(id: string, dto: CancelVasDto = {}, actor?: Partial<Actor>, scopedCustomerId?: string) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.vasWorkOrder.findUnique({
        where: { id },
        include: { lines: true, feeItems: true },
      });
      if (!existing) throw new NotFoundException('VAS 工单不存在');
      if (scopedCustomerId) {
        if (existing.customerId !== scopedCustomerId) {
          throw new NotFoundException('VAS 工单不存在');
        }
        if (!['DRAFT', 'QUOTED_PENDING_CONFIRM'].includes(existing.status)) {
          throw new BadRequestException('工单已锁库进入车间作业，请联系仓库客服取消');
        }
      } else {
        assertWarehouseAccess(existing.warehouseId);
      }

      assertTransition(existing.status, 'CANCELLED', VAS_WORK_ORDER_TRANSITIONS, 'VAS 工单');

      const claimed = await tx.vasWorkOrder.updateMany({
        where: { id, status: existing.status },
        data: {
          status: 'CANCELLED',
          remark: dto.reason?.trim()
            ? `${existing.remark ? `${existing.remark} | ` : ''}取消原因: ${dto.reason.trim()}`
            : existing.remark,
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException('VAS 工单状态已变更，请刷新页面');
      }

      // Unfreeze any previously locked source inventory batches
      for (const line of existing.lines) {
        const slices = this.parseLockedSlices(line.lockedAllocationsJson);
        if (slices.length === 0) continue;
        for (const sl of slices) {
          const invRow = await tx.inventory.findUnique({ where: { id: sl.inventoryId } });
          if (!invRow) continue;
          const releaseQty = Math.min(sl.qty, Number(invRow.frozenQty));
          if (releaseQty <= 0) continue;
          const beforeAvail = Number(invRow.availableQty);
          await tx.inventory.update({
            where: { id: sl.inventoryId },
            data: {
              frozenQty: { decrement: releaseQty },
              availableQty: { increment: releaseQty },
            },
          });
          await this.invTx.record(
            {
              warehouseId: existing.warehouseId,
              customerId: existing.customerId,
              productId: line.productId,
              locationId: sl.locationId,
              batchNo: sl.batchNo ?? undefined,
              type: 'UNFREEZE',
              qtyBefore: beforeAvail,
              qtyChange: releaseQty,
              qtyAfter: beforeAvail + releaseQty,
              refType: 'VAS_WORK_ORDER',
              refId: existing.id,
              refNo: existing.vasNo,
              reason: `VAS 工单 ${existing.vasNo} 取消释放锁库库存`,
              operatorId: actor?.sub,
            },
            tx,
          );
        }
        await tx.vasWorkOrderLine.update({
          where: { id: line.id },
          data: { lockedAllocationsJson: null },
        });
      }

      await this.opLog.log(
        {
          entityType: 'VAS_WORK_ORDER',
          entityId: id,
          action: 'CANCEL',
          beforeData: { status: existing.status },
          afterData: { status: 'CANCELLED', reason: dto.reason?.trim() ?? null },
          description: `取消 VAS 工单 ${existing.vasNo}${dto.reason?.trim() ? `（${dto.reason.trim()}）` : ''}`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return tx.vasWorkOrder.findUniqueOrThrow({ where: { id }, include: { lines: true, feeItems: true } });
    });

    return this.formatOrder(updated);
  }

  // ─── Add Fee Line (Non-Terminal) ──────────────────────────────────────

  async addFeeItem(id: string, dto: CreateVasFeeItemDto, actor?: Partial<Actor>) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.vasWorkOrder.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('VAS 工单不存在');
      assertWarehouseAccess(existing.warehouseId);
      if (['COMPLETED', 'CANCELLED'].includes(existing.status)) {
        throw new BadRequestException('已完工或已取消的 VAS 工单不可追加费用项');
      }

      const amount = round2(Number(dto.qty) * Number(dto.unitPrice));
      await tx.vasWorkOrderFee.create({
        data: {
          vasWorkOrderId: id,
          itemCode: dto.itemCode.trim().toUpperCase(),
          feeName: dto.feeName.trim(),
          qty: round2(Number(dto.qty)),
          unitPrice: Number(dto.unitPrice),
          amount,
          billable: dto.billable !== false,
        },
      });

      const allFees = await tx.vasWorkOrderFee.findMany({ where: { vasWorkOrderId: id } });
      const actualFeeAmount = round2(
        allFees.filter((f) => f.billable).reduce((s, f) => s + Number(f.amount), 0),
      );
      await tx.vasWorkOrder.update({
        where: { id },
        data: { actualFeeAmount },
      });

      await this.opLog.log(
        {
          entityType: 'VAS_WORK_ORDER',
          entityId: id,
          action: 'ADD_FEE',
          afterData: { itemCode: dto.itemCode, feeName: dto.feeName, amount },
          description: `VAS 工单 ${existing.vasNo} 追加费用 ${dto.feeName}（${amount}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return tx.vasWorkOrder.findUniqueOrThrow({ where: { id }, include: { lines: true, feeItems: true } });
    });

    return this.formatOrder(updated);
  }
}
