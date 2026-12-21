import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ExceptionStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { IntegrationsService } from '../integrations/integrations.service';
import {
  assertTransition,
  RECEIVING_DISCREPANCY_TRANSITIONS,
  statusLabel,
} from '../common/state-machine';
import { StaleStateException } from '../common/stale-state.exception';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import {
  DecideDiscrepancyDto,
  DiscrepancyDecision,
  ListDiscrepanciesQueryDto,
  RequestCustomerDiscrepancyDto,
  ResolveDiscrepancyDto,
} from './dto/receiving-discrepancy.dto';

interface ActorLike {
  sub?: string;
  email?: string;
  role?: string;
}

const DISCREPANCY_INCLUDE = {
  receivingOrder: {
    select: {
      id: true,
      receivingNo: true,
      status: true,
      discrepancyStatus: true,
      storageType: true,
      containerNo: true,
      externalAsnNo: true,
    },
  },
  receivingItem: {
    select: {
      id: true,
      expectedQty: true,
      receivedQty: true,
      overReceivedQty: true,
      damagedQty: true,
      isUnplanned: true,
      lotNo: true,
      expiryDate: true,
    },
  },
  warehouse: { select: { id: true, code: true, name: true } },
  customer: { select: { id: true, code: true, name: true, billingCurrency: true } },
  product: { select: { id: true, sku: true, name: true } },
} as const;

@Injectable()
export class ReceivingDiscrepanciesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly invTx: InventoryTransactionService,
    @Optional() private readonly integrations?: IntegrationsService,
  ) {}

  // ─── Staff Queries ──────────────────────────────────────────────────

  async list(query: ListDiscrepanciesQueryDto) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) {
      return { data: [], pagination: { page, pageSize, total: 0 } };
    }

    const where: Record<string, unknown> = {};
    if (wh) where.warehouseId = wh;
    if (query.status) where.status = query.status;
    if (query.type) where.type = query.type;
    if (query.receivingOrderId?.trim()) where.receivingOrderId = query.receivingOrderId.trim();
    if (query.customerId?.trim()) where.customerId = query.customerId.trim();

    const [rows, total] = await Promise.all([
      this.prisma.receivingDiscrepancy.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: DISCREPANCY_INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
      }),
      this.prisma.receivingDiscrepancy.count({ where }),
    ]);

    return {
      data: rows.map((r) => ({
        ...r,
        billableFee: r.billableFee !== null ? Number(r.billableFee) : null,
      })),
      pagination: { page, pageSize, total },
    };
  }

  async detail(id: string) {
    const disc = await this.prisma.receivingDiscrepancy.findUnique({
      where: { id },
      include: DISCREPANCY_INCLUDE,
    });
    if (!disc) throw new NotFoundException('收货差异工单不存在');
    assertWarehouseAccess(disc.warehouseId);

    const evidenceFiles =
      typeof (this.prisma as { evidenceFile?: { findMany?: unknown } }).evidenceFile?.findMany ===
      'function'
        ? await this.prisma.evidenceFile.findMany({
            where: {
              OR: [
                { entityType: 'RECEIVING_DISCREPANCY', entityId: disc.id },
                { entityType: 'RECEIVING_ORDER', entityId: disc.receivingOrderId },
              ],
            },
            orderBy: { capturedAt: 'desc' },
          })
        : [];

    return {
      ...disc,
      billableFee: disc.billableFee !== null ? Number(disc.billableFee) : null,
      evidenceFiles,
    };
  }

  // ─── Customer Portal Queries & Decision ─────────────────────────────

  async listForCustomer(customerId: string, query: ListDiscrepanciesQueryDto) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);
    const where: Record<string, unknown> = { customerId };
    if (query.status) where.status = query.status;
    if (query.type) where.type = query.type;
    if (query.receivingOrderId?.trim()) where.receivingOrderId = query.receivingOrderId.trim();

    const [rows, total] = await Promise.all([
      this.prisma.receivingDiscrepancy.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: DISCREPANCY_INCLUDE,
        orderBy: [{ createdAt: 'desc' }],
      }),
      this.prisma.receivingDiscrepancy.count({ where }),
    ]);

    return {
      data: rows.map((r) => ({
        ...r,
        billableFee: r.billableFee !== null ? Number(r.billableFee) : null,
      })),
      pagination: { page, pageSize, total },
    };
  }

  async decideForCustomer(
    customerId: string,
    id: string,
    dto: DecideDiscrepancyDto,
    actor?: ActorLike,
  ) {
    const existing = await this.prisma.receivingDiscrepancy.findUnique({
      where: { id },
      select: { id: true, customerId: true },
    });
    if (!existing || existing.customerId !== customerId) {
      throw new NotFoundException('收货差异工单不存在');
    }
    return this.decideInternal(id, dto, actor, false);
  }

  // ─── Staff Workflow Actions ─────────────────────────────────────────

  async requestCustomer(id: string, dto: RequestCustomerDiscrepancyDto, actor?: ActorLike) {
    return this.prisma.$transaction(async (tx) => {
      const disc = await tx.receivingDiscrepancy.findUnique({ where: { id } });
      if (!disc) throw new NotFoundException('收货差异工单不存在');
      assertWarehouseAccess(disc.warehouseId);
      assertTransition(disc.status, 'WAITING_CUSTOMER', RECEIVING_DISCREPANCY_TRANSITIONS, '收货差异工单');

      const claimed = await tx.receivingDiscrepancy.updateMany({
        where: { id, status: disc.status },
        data: {
          status: 'WAITING_CUSTOMER',
          ...(dto.note?.trim() ? { resolutionNote: dto.note.trim() } : {}),
          ...(dto.billableFee !== undefined ? { billableFee: dto.billableFee } : {}),
        },
      });
      if (claimed.count === 0) {
        const latest = await tx.receivingDiscrepancy.findUnique({ where: { id }, select: { status: true } });
        throw new StaleStateException(
          `差异工单当前状态为「${statusLabel(RECEIVING_DISCREPANCY_TRANSITIONS, latest?.status ?? disc.status)}」，请刷新页面。`,
        );
      }

      const updated = await tx.receivingDiscrepancy.findUniqueOrThrow({
        where: { id },
        include: DISCREPANCY_INCLUDE,
      });

      await this.opLog.log(
        {
          entityType: 'RECEIVING_DISCREPANCY',
          entityId: id,
          action: 'REQUEST_CUSTOMER',
          beforeData: { status: disc.status },
          afterData: {
            status: 'WAITING_CUSTOMER',
            billableFee: updated.billableFee !== null ? Number(updated.billableFee) : null,
            note: dto.note?.trim() || null,
          },
          description: `差异工单 ${disc.discrepancyNo} 已通知货主确认处置方案`,
          operatorId: actor?.sub,
        },
        tx,
      );

      if (this.integrations) {
        await this.integrations.enqueueEvent(
          {
            eventType: 'receiving.discrepancy.waiting_customer',
            entityType: 'RECEIVING_DISCREPANCY',
            entityId: id,
            warehouseId: disc.warehouseId,
            customerId: disc.customerId,
            payload: {
              discrepancyNo: disc.discrepancyNo,
              receivingOrderId: disc.receivingOrderId,
              type: disc.type,
              affectedQty: disc.affectedQty,
              billableFee: updated.billableFee !== null ? Number(updated.billableFee) : null,
            },
          },
          tx,
        );
      }

      return {
        ...updated,
        billableFee: updated.billableFee !== null ? Number(updated.billableFee) : null,
      };
    });
  }

  async decide(id: string, dto: DecideDiscrepancyDto, actor?: ActorLike) {
    return this.decideInternal(id, dto, actor, true);
  }

  private async decideInternal(
    id: string,
    dto: DecideDiscrepancyDto,
    actor: ActorLike | undefined,
    enforceWarehouseScope: boolean,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const disc = await tx.receivingDiscrepancy.findUnique({ where: { id } });
      if (!disc) throw new NotFoundException('收货差异工单不存在');
      if (enforceWarehouseScope) {
        assertWarehouseAccess(disc.warehouseId);
      }

      const nextStatus = dto.decision === 'HOLD' ? 'REJECTED' : 'APPROVED';
      assertTransition(disc.status, nextStatus, RECEIVING_DISCREPANCY_TRANSITIONS, '收货差异工单');

      const now = new Date();
      const claimed = await tx.receivingDiscrepancy.updateMany({
        where: { id, status: disc.status },
        data: {
          status: nextStatus,
          customerDecision: dto.decision,
          decidedBy: actor?.sub ?? actor?.email ?? null,
          decidedAt: now,
          ...(dto.note?.trim() ? { resolutionNote: dto.note.trim() } : {}),
        },
      });
      if (claimed.count === 0) {
        const latest = await tx.receivingDiscrepancy.findUnique({ where: { id }, select: { status: true } });
        throw new StaleStateException(
          `差异工单当前状态为「${statusLabel(RECEIVING_DISCREPANCY_TRANSITIONS, latest?.status ?? disc.status)}」，请刷新页面。`,
        );
      }

      const updated = await tx.receivingDiscrepancy.findUniqueOrThrow({
        where: { id },
        include: DISCREPANCY_INCLUDE,
      });

      await this.opLog.log(
        {
          entityType: 'RECEIVING_DISCREPANCY',
          entityId: id,
          action: 'DECIDE',
          beforeData: { status: disc.status, customerDecision: disc.customerDecision },
          afterData: {
            status: nextStatus,
            customerDecision: dto.decision,
            note: dto.note?.trim() || null,
          },
          description: `差异工单 ${disc.discrepancyNo} 确认处置方案：${dto.decision}`,
          operatorId: actor?.sub,
        },
        tx,
      );

      if (this.integrations) {
        await this.integrations.enqueueEvent(
          {
            eventType: 'receiving.discrepancy.decided',
            entityType: 'RECEIVING_DISCREPANCY',
            entityId: id,
            warehouseId: disc.warehouseId,
            customerId: disc.customerId,
            payload: {
              discrepancyNo: disc.discrepancyNo,
              receivingOrderId: disc.receivingOrderId,
              decision: dto.decision,
              status: nextStatus,
            },
          },
          tx,
        );
      }

      return {
        ...updated,
        billableFee: updated.billableFee !== null ? Number(updated.billableFee) : null,
      };
    });
  }

  /**
   * Execute physical inventory disposition + optional ManualCharge billing, then mark RESOLVED.
   * When 0 non-resolved discrepancies remain on the parent ReceivingOrder, flips
   * ReceivingOrder.discrepancyStatus from OPEN -> RESOLVED.
   */
  async resolve(id: string, dto: ResolveDiscrepancyDto, actor?: ActorLike) {
    return this.prisma.$transaction(async (tx) => {
      const disc = await tx.receivingDiscrepancy.findUnique({
        where: { id },
        include: {
          receivingOrder: {
            select: { id: true, receivingNo: true, storageType: true },
          },
          customer: { select: { id: true, billingCurrency: true } },
          product: { select: { id: true, sku: true, name: true } },
        },
      });
      if (!disc) throw new NotFoundException('收货差异工单不存在');
      assertWarehouseAccess(disc.warehouseId);
      assertTransition(disc.status, 'RESOLVED', RECEIVING_DISCREPANCY_TRANSITIONS, '收货差异工单');

      const effectiveDecision = (dto.decision ?? disc.customerDecision) as DiscrepancyDecision | null;
      if (!effectiveDecision) {
        throw new BadRequestException('执行差异处置前必须指定处置决策（decision）');
      }

      const now = new Date();
      const effectiveFee =
        dto.billableFee !== undefined
          ? Number(dto.billableFee)
          : disc.billableFee !== null
            ? Number(disc.billableFee)
            : 0;

      // Conditional status claim acquires the row lock before any inventory/billing mutation.
      const claimed = await tx.receivingDiscrepancy.updateMany({
        where: { id, status: disc.status },
        data: {
          status: 'RESOLVED',
          customerDecision: effectiveDecision,
          resolvedBy: actor?.sub ?? actor?.email ?? null,
          resolvedAt: now,
          ...(dto.resolutionNote?.trim() ? { resolutionNote: dto.resolutionNote.trim() } : {}),
          ...(dto.billableFee !== undefined ? { billableFee: effectiveFee } : {}),
        },
      });
      if (claimed.count === 0) {
        const latest = await tx.receivingDiscrepancy.findUnique({ where: { id }, select: { status: true } });
        throw new StaleStateException(
          `差异工单当前状态为「${statusLabel(RECEIVING_DISCREPANCY_TRANSITIONS, latest?.status ?? disc.status)}」，请刷新页面。`,
        );
      }

      // ─── 1. Physical Stock Disposition ──────────────────────────────
      let adjustedStockQty = 0;
      let updatedPendingTasks = 0;

      if (
        disc.productId &&
        disc.affectedQty > 0 &&
        (effectiveDecision === 'ACCEPT_TO_STOCK' ||
          effectiveDecision === 'SCRAP' ||
          effectiveDecision === 'RETURN_TO_SUPPLIER')
      ) {
        const targetStatuses =
          disc.type === 'DAMAGED' ? ['DAMAGED', 'PENDING_CHECK'] : ['PENDING_CHECK', 'DAMAGED'];
        const quarantineRows = await tx.inventory.findMany({
          where: {
            warehouseId: disc.warehouseId,
            customerId: disc.customerId,
            productId: disc.productId,
            inventoryStatus: { in: targetStatuses },
            frozenQty: { gt: 0 },
          },
          orderBy: [{ inboundDate: 'asc' }, { createdAt: 'asc' }],
        });

        let remaining = disc.affectedQty;
        let rowIdx = 0;

        if (quarantineRows.length > 0) {
          for (const qRow of quarantineRows) {
            if (remaining <= 0) break;
            const take = Math.min(remaining, qRow.frozenQty);
            if (take <= 0) continue;

            const srcKeyBase = `DISC:${disc.id}:${effectiveDecision}`;
            const sourceKey = rowIdx === 0 ? srcKeyBase : `${srcKeyBase}:${rowIdx}`;
            rowIdx += 1;

            if (effectiveDecision === 'ACCEPT_TO_STOCK') {
              const destLocationId = dto.targetLocationId?.trim() || qRow.locationId;
              // Deduct from quarantine row (atomic frozenQty >= take guard)
              const ded = await tx.inventory.updateMany({
                where: { id: qRow.id, frozenQty: { gte: take } },
                data: {
                  frozenQty: { decrement: take },
                  totalQty: { decrement: take },
                },
              });
              if (ded.count === 0) {
                throw new StaleStateException('隔离库存并发变更，请刷新后重试');
              }

              // Merge or create QUALIFIED sellable row preserving batchNo, expiryDate, inboundDate, storageType
              const existingQualified = await tx.inventory.findFirst({
                where: {
                  warehouseId: qRow.warehouseId,
                  customerId: qRow.customerId,
                  productId: qRow.productId,
                  locationId: destLocationId,
                  inventoryStatus: 'QUALIFIED',
                  batchNo: qRow.batchNo,
                  expiryDate: qRow.expiryDate,
                  storageType: qRow.storageType,
                },
              });

              let qualifiedRow;
              if (existingQualified) {
                qualifiedRow = await tx.inventory.update({
                  where: { id: existingQualified.id },
                  data: {
                    availableQty: { increment: take },
                    totalQty: { increment: take },
                  },
                });
              } else {
                qualifiedRow = await tx.inventory.create({
                  data: {
                    warehouseId: qRow.warehouseId,
                    customerId: qRow.customerId,
                    productId: qRow.productId,
                    locationId: destLocationId,
                    batchNo: qRow.batchNo,
                    expiryDate: qRow.expiryDate,
                    inventoryStatus: 'QUALIFIED',
                    availableQty: take,
                    frozenQty: 0,
                    totalQty: take,
                    inboundDate: qRow.inboundDate ?? now,
                    storageType: qRow.storageType ?? disc.receivingOrder.storageType ?? 'DROPSHIP',
                  },
                });
              }

              if (destLocationId === qRow.locationId) {
                // Same bin: totalQty at this (wh, product, bin) is unchanged -> record UNFREEZE for clean reconciliation.
                await this.invTx.record(
                  {
                    warehouseId: qRow.warehouseId,
                    customerId: qRow.customerId,
                    productId: qRow.productId,
                    locationId: destLocationId,
                    batchNo: qRow.batchNo ?? undefined,
                    type: 'UNFREEZE',
                    qtyBefore: qualifiedRow.availableQty - take,
                    qtyChange: take,
                    qtyAfter: qualifiedRow.availableQty,
                    refType: 'RECEIVING_DISCREPANCY',
                    refId: disc.id,
                    refNo: disc.discrepancyNo,
                    sourceKey,
                    reason: `差异工单 ${disc.discrepancyNo} 确认转良品可售（${disc.product?.sku ?? disc.productId} x${take}）`,
                    operatorId: actor?.sub,
                  },
                  tx,
                );
              } else {
                // Cross-bin move: balanced TRANSFER -take / +take keeps per-location reconcile zero-drift.
                await this.invTx.record(
                  {
                    warehouseId: qRow.warehouseId,
                    customerId: qRow.customerId,
                    productId: qRow.productId,
                    locationId: qRow.locationId,
                    batchNo: qRow.batchNo ?? undefined,
                    type: 'TRANSFER',
                    qtyBefore: qRow.frozenQty,
                    qtyChange: -take,
                    qtyAfter: qRow.frozenQty - take,
                    refType: 'RECEIVING_DISCREPANCY',
                    refId: disc.id,
                    refNo: disc.discrepancyNo,
                    sourceKey: `${sourceKey}:OUT`,
                    reason: `差异工单 ${disc.discrepancyNo} 隔离移出转良品`,
                    operatorId: actor?.sub,
                  },
                  tx,
                );
                await this.invTx.record(
                  {
                    warehouseId: qRow.warehouseId,
                    customerId: qRow.customerId,
                    productId: qRow.productId,
                    locationId: destLocationId,
                    batchNo: qRow.batchNo ?? undefined,
                    type: 'TRANSFER',
                    qtyBefore: qualifiedRow.availableQty - take,
                    qtyChange: take,
                    qtyAfter: qualifiedRow.availableQty,
                    refType: 'RECEIVING_DISCREPANCY',
                    refId: disc.id,
                    refNo: disc.discrepancyNo,
                    sourceKey: `${sourceKey}:IN`,
                    reason: `差异工单 ${disc.discrepancyNo} 转入良品库位`,
                    operatorId: actor?.sub,
                  },
                  tx,
                );
              }
            } else {
              // SCRAP or RETURN_TO_SUPPLIER: deduct permanently from quarantine frozenQty & totalQty
              const ded = await tx.inventory.updateMany({
                where: { id: qRow.id, frozenQty: { gte: take }, totalQty: { gte: take } },
                data: {
                  frozenQty: { decrement: take },
                  totalQty: { decrement: take },
                },
              });
              if (ded.count === 0) {
                throw new StaleStateException('隔离库存并发变更，请刷新后重试');
              }

              await this.invTx.record(
                {
                  warehouseId: qRow.warehouseId,
                  customerId: qRow.customerId,
                  productId: qRow.productId,
                  locationId: qRow.locationId,
                  batchNo: qRow.batchNo ?? undefined,
                  type: 'ADJUST',
                  qtyBefore: qRow.frozenQty,
                  qtyChange: -take,
                  qtyAfter: qRow.frozenQty - take,
                  refType: 'RECEIVING_DISCREPANCY',
                  refId: disc.id,
                  refNo: disc.discrepancyNo,
                  sourceKey,
                  reason:
                    effectiveDecision === 'SCRAP'
                      ? `差异工单 ${disc.discrepancyNo} 确认销毁出账（${disc.product?.sku ?? disc.productId} -${take}）`
                      : `差异工单 ${disc.discrepancyNo} 确认退回供应商出账（${disc.product?.sku ?? disc.productId} -${take}）`,
                  operatorId: actor?.sub,
                },
                tx,
              );
            }

            adjustedStockQty += take;
            remaining -= take;
          }
        } else if (typeof (tx as { putawayTask?: { findMany?: unknown } }).putawayTask?.findMany === 'function') {
          // Stock has not been put away from dock staging yet — adjust pending quarantine PutawayTask(s).
          const pendingQuarantineTasks = await tx.putawayTask.findMany({
            where: {
              receivingOrderId: disc.receivingOrderId,
              productId: disc.productId,
              status: { in: ['PENDING', 'IN_PROGRESS'] },
              sourceType: {
                in: ['OVER_RECEIPT_QUARANTINE', 'DAMAGED_QUARANTINE', 'EXPIRED_QUARANTINE'],
              },
            },
          });
          for (const pt of pendingQuarantineTasks) {
            if (effectiveDecision === 'ACCEPT_TO_STOCK') {
              await tx.putawayTask.update({
                where: { id: pt.id },
                data: { sourceType: 'RECEIVING' },
              });
            } else {
              await tx.putawayTask.update({
                where: { id: pt.id },
                data: { status: 'COMPLETED', completedAt: now },
              });
            }
            updatedPendingTasks += 1;
          }
        }
      }

      // ─── 2. Optional Billable Fee -> ManualCharge ───────────────────
      let manualChargeId: string | null = disc.manualChargeId ?? null;
      if (effectiveFee > 0 && !manualChargeId) {
        if (typeof (tx as { $executeRaw?: unknown }).$executeRaw === 'function') {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('manual_charge_no'))`;
        }
        const mcPrefix = dailyPrefix('MC', now);
        const lastMc = await tx.manualCharge.findFirst({
          where: { chargeNo: { startsWith: mcPrefix } },
          orderBy: { chargeNo: 'desc' },
          select: { chargeNo: true },
        });
        const chargeNo = nextDocNo(mcPrefix, lastMc?.chargeNo ?? null);
        const currency = (disc.customer?.billingCurrency || 'CAD').trim().toUpperCase();
        const mc = await tx.manualCharge.create({
          data: {
            chargeNo,
            customerId: disc.customerId,
            warehouseId: disc.warehouseId,
            chargeType: 'VAS',
            description: `入库差异处置费 ${disc.discrepancyNo}（${effectiveDecision} · ${disc.product?.sku ?? ''} ×${disc.affectedQty}）`,
            amount: Math.round(effectiveFee * 100) / 100,
            currency,
            taxable: true,
            chargeDate: now,
            status: 'PENDING',
            remark: `关联收货单 ${disc.receivingOrder.receivingNo}，差异工单 ${disc.discrepancyNo}`,
            createdBy: actor?.sub ?? null,
          },
        });
        manualChargeId = mc.id;
        await tx.receivingDiscrepancy.update({
          where: { id },
          data: { manualChargeId, billableFee: Math.round(effectiveFee * 100) / 100 },
        });
      }

      // ─── 3. Sync Linked ExceptionCase & Parent ReceivingOrder Rollup ─
      if (
        disc.exceptionCaseId &&
        typeof (tx as { exceptionCase?: { updateMany?: unknown } }).exceptionCase?.updateMany === 'function'
      ) {
        await tx.exceptionCase.updateMany({
          where: { id: disc.exceptionCaseId, status: { not: ExceptionStatus.RESOLVED } },
          data: {
            status: ExceptionStatus.RESOLVED,
            resolvedBy: actor?.email ?? actor?.sub ?? null,
            resolvedAt: now,
            resolution: `差异工单 ${disc.discrepancyNo} 已执行 ${effectiveDecision}${dto.resolutionNote?.trim() ? `：${dto.resolutionNote.trim()}` : ''}`,
          },
        });
      }

      const openRemaining = await tx.receivingDiscrepancy.count({
        where: {
          receivingOrderId: disc.receivingOrderId,
          status: { notIn: ['RESOLVED', 'CLOSED'] },
        },
      });
      if (openRemaining === 0) {
        await tx.receivingOrder.update({
          where: { id: disc.receivingOrderId },
          data: { discrepancyStatus: 'RESOLVED' },
        });
      }

      const updated = await tx.receivingDiscrepancy.findUniqueOrThrow({
        where: { id },
        include: DISCREPANCY_INCLUDE,
      });

      await this.opLog.log(
        {
          entityType: 'RECEIVING_DISCREPANCY',
          entityId: id,
          action: 'RESOLVE',
          beforeData: { status: disc.status },
          afterData: {
            status: 'RESOLVED',
            decision: effectiveDecision,
            adjustedStockQty,
            updatedPendingTasks,
            billableFee: effectiveFee > 0 ? effectiveFee : null,
            manualChargeId,
            parentDiscrepancyStatus: openRemaining === 0 ? 'RESOLVED' : 'OPEN',
          },
          description: `差异工单 ${disc.discrepancyNo} 执行处置完成（${effectiveDecision}，库存处理 ${adjustedStockQty} 件${effectiveFee > 0 ? `，计费 ${effectiveFee}` : ''}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      if (this.integrations) {
        await this.integrations.enqueueEvent(
          {
            eventType: 'receiving.discrepancy.resolved',
            entityType: 'RECEIVING_DISCREPANCY',
            entityId: id,
            warehouseId: disc.warehouseId,
            customerId: disc.customerId,
            payload: {
              discrepancyNo: disc.discrepancyNo,
              receivingOrderId: disc.receivingOrderId,
              decision: effectiveDecision,
              adjustedStockQty,
              billableFee: effectiveFee > 0 ? effectiveFee : null,
              manualChargeId,
            },
          },
          tx,
        );
      }

      return {
        ...updated,
        billableFee: updated.billableFee !== null ? Number(updated.billableFee) : null,
        adjustedStockQty,
        updatedPendingTasks,
        manualChargeId,
      };
    });
  }
}
