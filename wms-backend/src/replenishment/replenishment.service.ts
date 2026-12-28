import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { OperationLogService } from '../common/operation-log.service';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import { assertTransition, REPLENISHMENT_TRANSITIONS } from '../common/state-machine';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import { ExecuteReplenishmentDto, ScanReplenishmentDto } from './dto/replenishment.dto';

/**
 * P2-06: Dynamic Pick/Storage Replenishment.
 * Scans PICK bins below `minQty`, pairs them with FEFO/FIFO STORAGE bins holding
 * the same SKU/customer, and executes atomic bin-to-bin inventory transfers with
 * paired REPLENISH_OUT / REPLENISH_IN ledger entries.
 */
@Injectable()
export class ReplenishmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invTx: InventoryTransactionService,
    private readonly opLog: OperationLogService,
  ) {}

  async list(query: { page?: number; pageSize?: number; status?: string }) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) {
      return { data: [], pagination: { page, pageSize, total: 0 } };
    }
    const where: any = {};
    if (wh) where.warehouseId = wh;
    if (query.status?.trim()) where.status = query.status.trim();

    const [rows, total] = await Promise.all([
      this.prisma.replenishmentTask.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: {
          warehouse: { select: { code: true, name: true } },
          product: { select: { sku: true, name: true } },
          customer: { select: { code: true, name: true } },
          fromLocation: { select: { code: true, zone: true, locationType: true } },
          toLocation: { select: { code: true, zone: true, locationType: true, minQty: true, maxQty: true } },
        },
      }),
      this.prisma.replenishmentTask.count({ where }),
    ]);

    return { data: rows, pagination: { page, pageSize, total } };
  }

  /** Scan PICK locations below minQty and create replenishment tasks from STORAGE bins. */
  async scanAndGenerate(dto: ScanReplenishmentDto, actor?: { sub?: string }) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId);
    const pickLocations = await this.prisma.location.findMany({
      where: {
        ...(warehouseId ? { warehouseId } : {}),
        locationType: 'PICK',
        status: { not: 'DISABLED' },
        minQty: { gt: 0 },
      },
      orderBy: [{ pickSeq: 'asc' }, { code: 'asc' }],
    });

    const created: any[] = [];
    for (const pickLoc of pickLocations) {
      const targetMax = Math.max(pickLoc.maxQty, pickLoc.minQty);
      const pickStock = await this.prisma.inventory.findMany({
        where: { locationId: pickLoc.id, inventoryStatus: 'QUALIFIED' },
      });

      // PRD-307: Group pick bin stock by (productId, customerId). If the PICK bin is completely
      // sold out (empty), fall back to its dedicated fixed pick-face SKU binding so empty pick
      // faces are never stranded in a replenishment dead zone.
      const bySku = new Map<string, { productId: string; customerId: string; qty: number }>();
      for (const s of pickStock) {
        const k = `${s.productId}@@${s.customerId}`;
        const cur = bySku.get(k) ?? { productId: s.productId, customerId: s.customerId, qty: 0 };
        cur.qty += s.availableQty;
        bySku.set(k, cur);
      }
      const dedCustId = (pickLoc as any).dedicatedCustomerId as string | null | undefined;
      const dedProdId = (pickLoc as any).dedicatedProductId as string | null | undefined;
      if (dedCustId && dedProdId) {
        const dk = `${dedProdId}@@${dedCustId}`;
        if (!bySku.has(dk)) {
          bySku.set(dk, { productId: dedProdId, customerId: dedCustId, qty: 0 });
        }
      }
      if (bySku.size === 0) continue;

      for (const item of bySku.values()) {
        if (item.qty >= pickLoc.minQty) continue;
        const needed = targetMax - item.qty;
        if (needed <= 0) continue;

        const existingOpen = await this.prisma.replenishmentTask.findFirst({
          where: {
            warehouseId: pickLoc.warehouseId,
            toLocationId: pickLoc.id,
            productId: item.productId,
            status: { in: ['PENDING', 'IN_PROGRESS'] },
          },
        });
        if (existingOpen) continue;

        // Find FEFO/FIFO STORAGE bin with available QUALIFIED stock for the same SKU & customer
        const storageInv = await this.prisma.inventory.findFirst({
          where: {
            warehouseId: pickLoc.warehouseId,
            productId: item.productId,
            customerId: item.customerId,
            inventoryStatus: 'QUALIFIED',
            availableQty: { gt: 0 },
            location: { locationType: 'STORAGE', status: { not: 'DISABLED' } },
          },
          orderBy: [
            { expiryDate: { sort: 'asc', nulls: 'last' } },
            { inboundDate: 'asc' },
            { createdAt: 'asc' },
          ],
          include: { location: true },
        });
        if (!storageInv) continue;

        const requestedQty = Math.min(needed, storageInv.availableQty);
        const task = await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('replenish_task_no'))`;

          // PRD-307: Atomically hard-reserve source STORAGE inventory so concurrent outbound
          // allocations or duplicate replenishment scans cannot steal this stock before transfer.
          const reserved = await tx.inventory.updateMany({
            where: { id: storageInv.id, availableQty: { gte: requestedQty } },
            data: {
              availableQty: { decrement: requestedQty },
              frozenQty: { increment: requestedQty },
            },
          });
          if (reserved.count === 0) return null;

          const postReserved = await tx.inventory.findUniqueOrThrow({ where: { id: storageInv.id } });
          const prefix = dailyPrefix('RP');
          const last = await tx.replenishmentTask.findFirst({
            where: { taskNo: { startsWith: prefix } },
            orderBy: { taskNo: 'desc' },
            select: { taskNo: true },
          });
          const taskNo = nextDocNo(prefix, last?.taskNo ?? null);
          const row = await tx.replenishmentTask.create({
            data: {
              taskNo,
              warehouseId: pickLoc.warehouseId,
              productId: item.productId,
              customerId: item.customerId,
              fromLocationId: storageInv.locationId,
              toLocationId: pickLoc.id,
              requestedQty,
              reservedInventoryId: storageInv.id,
              reservedQty: requestedQty,
              status: 'PENDING',
              triggerReason: `拣货位 ${pickLoc.code} 可用 ${item.qty} < 下限 ${pickLoc.minQty}（目标 ${targetMax}）`,
              operatorId: actor?.sub ?? null,
            },
          });
          await this.invTx.record(
            {
              warehouseId: pickLoc.warehouseId,
              customerId: item.customerId,
              productId: item.productId,
              locationId: storageInv.locationId,
              batchNo: storageInv.batchNo ?? undefined,
              type: 'FREEZE',
              qtyBefore: postReserved.availableQty + requestedQty,
              qtyChange: -requestedQty,
              qtyAfter: postReserved.availableQty,
              refType: 'REPLENISHMENT_TASK',
              refId: row.id,
              refNo: taskNo,
              reason: `补货预占源存储位 ${storageInv.location.code} → ${pickLoc.code}`,
              operatorId: actor?.sub,
            },
            tx,
          );
          await this.opLog.log(
            {
              entityType: 'REPLENISHMENT_TASK',
              entityId: row.id,
              action: 'CREATE',
              afterData: { taskNo, from: storageInv.location.code, to: pickLoc.code, requestedQty, reservedInventoryId: storageInv.id },
              description: `自动生成补货任务 ${taskNo}（已预占源库位）：${storageInv.location.code} → ${pickLoc.code} × ${requestedQty}`,
              operatorId: actor?.sub,
            },
            tx,
          );
          return row;
        });
        if (task) created.push(task);
      }
    }

    return { scannedPickLocations: pickLocations.length, createdCount: created.length, tasks: created };
  }

  /**
   * PRD-307: Wave-Triggered Emergency Replenishment.
   * When a wave is released, check each required (customerId, productId) against PICK-bin stock.
   * If PICK-bin available stock falls short of the wave's requirement (or minQty), atomically
   * hard-reserve FEFO/FIFO STORAGE stock and create an URGENT replenishment task.
   */
  async triggerWaveShortfallReplenishments(params: {
    warehouseId: string;
    waveNo: string;
    items: Array<{ customerId: string; productId: string; requiredQty: number }>;
    actor?: { sub?: string };
  }) {
    const demandBySku = new Map<string, { customerId: string; productId: string; requiredQty: number }>();
    for (const it of params.items) {
      if (!it.customerId || !it.productId || it.requiredQty <= 0) continue;
      const k = `${it.productId}@@${it.customerId}`;
      const cur = demandBySku.get(k) ?? {
        customerId: it.customerId,
        productId: it.productId,
        requiredQty: 0,
      };
      cur.requiredQty += it.requiredQty;
      demandBySku.set(k, cur);
    }

    const created: Array<{ id: string; taskNo: string; productId: string; toLocationId: string; requestedQty: number }> = [];
    for (const demand of demandBySku.values()) {
      // Resolve PICK bin: dedicated fixed pick-face first, otherwise any active PICK bin holding this SKU
      let pickLoc = await this.prisma.location.findFirst({
        where: {
          warehouseId: params.warehouseId,
          locationType: 'PICK',
          status: { not: 'DISABLED' },
          dedicatedCustomerId: demand.customerId,
          dedicatedProductId: demand.productId,
        },
        orderBy: [{ pickSeq: 'asc' }, { code: 'asc' }],
      });
      if (!pickLoc) {
        const pickInv = await this.prisma.inventory.findFirst({
          where: {
            warehouseId: params.warehouseId,
            customerId: demand.customerId,
            productId: demand.productId,
            inventoryStatus: 'QUALIFIED',
            location: { locationType: 'PICK', status: { not: 'DISABLED' } },
          },
          include: { location: true },
        });
        pickLoc = pickInv?.location ?? null;
      }
      if (!pickLoc) continue;

      const pickAgg = await this.prisma.inventory.aggregate({
        where: {
          warehouseId: params.warehouseId,
          locationId: pickLoc.id,
          customerId: demand.customerId,
          productId: demand.productId,
          inventoryStatus: 'QUALIFIED',
        },
        _sum: { availableQty: true },
      });
      const currentPickAvail = Number(pickAgg._sum.availableQty ?? 0);
      const targetQty = Math.max(demand.requiredQty, pickLoc.maxQty || 0);
      const shortfall = demand.requiredQty - currentPickAvail;
      if (shortfall <= 0 && currentPickAvail >= (pickLoc.minQty || 0)) continue;
      const needed = Math.max(shortfall, targetQty - currentPickAvail);
      if (needed <= 0) continue;

      const existingOpen = await this.prisma.replenishmentTask.findFirst({
        where: {
          warehouseId: params.warehouseId,
          toLocationId: pickLoc.id,
          productId: demand.productId,
          status: { in: ['PENDING', 'IN_PROGRESS'] },
        },
      });
      if (existingOpen) continue;

      const storageInv = await this.prisma.inventory.findFirst({
        where: {
          warehouseId: params.warehouseId,
          customerId: demand.customerId,
          productId: demand.productId,
          inventoryStatus: 'QUALIFIED',
          availableQty: { gt: 0 },
          location: { locationType: 'STORAGE', status: { not: 'DISABLED' } },
        },
        orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { inboundDate: 'asc' }, { createdAt: 'asc' }],
        include: { location: true },
      });
      if (!storageInv) continue;

      const requestedQty = Math.min(needed, storageInv.availableQty);
      const task = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('replenish_task_no'))`;
        const reserved = await tx.inventory.updateMany({
          where: { id: storageInv.id, availableQty: { gte: requestedQty } },
          data: {
            availableQty: { decrement: requestedQty },
            frozenQty: { increment: requestedQty },
          },
        });
        if (reserved.count === 0) return null;

        const postReserved = await tx.inventory.findUniqueOrThrow({ where: { id: storageInv.id } });
        const prefix = dailyPrefix('RP');
        const last = await tx.replenishmentTask.findFirst({
          where: { taskNo: { startsWith: prefix } },
          orderBy: { taskNo: 'desc' },
          select: { taskNo: true },
        });
        const taskNo = nextDocNo(prefix, last?.taskNo ?? null);
        const row = await tx.replenishmentTask.create({
          data: {
            taskNo,
            warehouseId: params.warehouseId,
            productId: demand.productId,
            customerId: demand.customerId,
            fromLocationId: storageInv.locationId,
            toLocationId: pickLoc!.id,
            requestedQty,
            reservedInventoryId: storageInv.id,
            reservedQty: requestedQty,
            status: 'PENDING',
            triggerReason: `URGENT_WAVE_SHORTFALL:${params.waveNo} (pickAvail=${currentPickAvail} < waveNeed=${demand.requiredQty})`,
          },
        });
        await this.invTx.record(
          {
            warehouseId: params.warehouseId,
            customerId: demand.customerId,
            productId: demand.productId,
            locationId: storageInv.locationId,
            batchNo: storageInv.batchNo ?? undefined,
            type: 'FREEZE',
            qtyBefore: postReserved.availableQty + requestedQty,
            qtyChange: -requestedQty,
            qtyAfter: postReserved.availableQty,
            refType: 'REPLENISHMENT_TASK',
            refId: row.id,
            refNo: taskNo,
            reason: `波次 ${params.waveNo} 紧急补货 ${taskNo} 预占源存储位库存`,
            operatorId: params.actor?.sub,
          },
          tx,
        );
        await this.opLog.log(
          {
            entityType: 'REPLENISHMENT',
            entityId: row.id,
            action: 'CREATE',
            afterData: {
              taskNo,
              waveNo: params.waveNo,
              priority: 'URGENT',
              from: storageInv.location.code,
              to: pickLoc!.code,
              requestedQty,
              reservedInventoryId: storageInv.id,
              reservedQty: requestedQty,
            },
            description: `波次 ${params.waveNo} 触发紧急补货 ${taskNo}（${storageInv.location.code} → ${pickLoc!.code}，预占 ${requestedQty} 件）`,
            operatorId: params.actor?.sub,
          },
          tx,
        );
        return row;
      });
      if (task) {
        created.push({
          id: task.id,
          taskNo: task.taskNo,
          productId: task.productId,
          toLocationId: task.toLocationId,
          requestedQty: task.requestedQty,
        });
      }
    }

    return created;
  }

  /** Atomically execute a replenishment transfer from STORAGE bin to PICK bin. */
  async execute(idOrNo: string, body: ExecuteReplenishmentDto, actor?: { sub?: string }) {
    const ref = idOrNo.trim();
    return this.prisma.$transaction(async (tx) => {
      const repInclude = { fromLocation: true, toLocation: true, product: true };
      let task = await tx.replenishmentTask.findUnique({
        where: { id: ref },
        include: repInclude,
      });
      if (!task && typeof tx.replenishmentTask.findFirst === 'function') {
        task = await tx.replenishmentTask.findFirst({
          where: { taskNo: ref },
          include: repInclude,
        });
      }
      if (!task) throw new NotFoundException('补货任务不存在');
      const id = task.id;
      assertWarehouseAccess(task.warehouseId);
      assertTransition(task.status, 'COMPLETED', REPLENISHMENT_TRANSITIONS, '补货任务');

      const qty = body.movedQty ?? task.requestedQty;
      if (!Number.isInteger(qty) || qty < 1 || qty > task.requestedQty) {
        throw new BadRequestException(`补货数量必须为 1–${task.requestedQty} 的整数`);
      }

      const claimed = await tx.replenishmentTask.updateMany({
        where: { id, status: { in: ['PENDING', 'IN_PROGRESS'] } },
        data: { status: 'COMPLETED', movedQty: qty, reservedQty: 0, completedAt: new Date(), operatorId: actor?.sub ?? null },
      });
      if (claimed.count === 0) {
        const latest = await tx.replenishmentTask.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? task.status, 'COMPLETED', REPLENISHMENT_TRANSITIONS, '补货任务');
      }

      const reservedInvId = (task as any).reservedInventoryId as string | null | undefined;
      const reservedQty = Number((task as any).reservedQty ?? 0);
      let source: any;
      let postSource: any;
      let ledgerSourceBefore: number;
      let ledgerSourceAfter: number;

      if (reservedInvId && reservedQty > 0) {
        source = await tx.inventory.findUnique({ where: { id: reservedInvId } });
        if (!source) {
          throw new BadRequestException(`预占的源存储位库存记录不存在（${reservedInvId}）`);
        }
        const decRes =
          qty <= reservedQty
            ? await tx.inventory.updateMany({
                where: { id: source.id, frozenQty: { gte: reservedQty }, totalQty: { gte: qty } },
                data: {
                  frozenQty: { decrement: reservedQty },
                  totalQty: { decrement: qty },
                  ...(reservedQty - qty > 0
                    ? { availableQty: { increment: reservedQty - qty } }
                    : {}),
                },
              })
            : await tx.inventory.updateMany({
                where: {
                  id: source.id,
                  frozenQty: { gte: reservedQty },
                  availableQty: { gte: qty - reservedQty },
                  totalQty: { gte: qty },
                },
                data: {
                  frozenQty: { decrement: reservedQty },
                  availableQty: { decrement: qty - reservedQty },
                  totalQty: { decrement: qty },
                },
              });
        if (decRes.count === 0) {
          throw new BadRequestException(
            qty > reservedQty
              ? `源存储位 ${task.fromLocation.code} 预占冻结库存或超量可用库存不足，无法完成补货`
              : `源存储位 ${task.fromLocation.code} 预占冻结库存不足，无法完成补货`,
          );
        }
        postSource = await tx.inventory.findUniqueOrThrow({ where: { id: source.id } });
        ledgerSourceBefore = postSource.totalQty + qty;
        ledgerSourceAfter = postSource.totalQty;
      } else {
        source = await tx.inventory.findFirst({
          where: {
            warehouseId: task.warehouseId,
            productId: task.productId,
            customerId: task.customerId,
            locationId: task.fromLocationId,
            inventoryStatus: 'QUALIFIED',
            availableQty: { gte: qty },
          },
          orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { inboundDate: 'asc' }],
        });
        if (!source) {
          throw new BadRequestException(`源存储位 ${task.fromLocation.code} 可用库存不足 ${qty}`);
        }

        const dec = await tx.inventory.updateMany({
          where: { id: source.id, availableQty: { gte: qty }, totalQty: { gte: qty } },
          data: { availableQty: { decrement: qty }, totalQty: { decrement: qty } },
        });
        if (dec.count === 0) {
          throw new BadRequestException(`源存储位 ${task.fromLocation.code} 可用库存并发变更，请重试`);
        }
        postSource = await tx.inventory.findUniqueOrThrow({ where: { id: source.id } });
        ledgerSourceBefore = postSource.availableQty + qty;
        ledgerSourceAfter = postSource.availableQty;
      }

      // PRD-402: Move into destination PICK bin strictly matching (storageType, inboundDate day, expiryDate, batchNo)
      // so distinct expiry/inbound-age lots NEVER merge and corrupt FEFO or storage-age billing.
      const srcInbound = source.inboundDate ?? new Date();
      const srcDayStart = new Date(
        Date.UTC(srcInbound.getUTCFullYear(), srcInbound.getUTCMonth(), srcInbound.getUTCDate()),
      );
      const srcDayEnd = new Date(srcDayStart.getTime() + 24 * 60 * 60 * 1000);
      const destExisting = await tx.inventory.findFirst({
        where: {
          warehouseId: task.warehouseId,
          productId: task.productId,
          customerId: task.customerId,
          locationId: task.toLocationId,
          inventoryStatus: 'QUALIFIED',
          storageType: source.storageType,
          batchNo: source.batchNo,
          expiryDate: source.expiryDate ?? null,
          inboundDate: { gte: srcDayStart, lt: srcDayEnd },
        },
      });
      let postDest;
      if (destExisting) {
        postDest = await tx.inventory.update({
          where: { id: destExisting.id },
          data: { availableQty: { increment: qty }, totalQty: { increment: qty } },
        });
      } else {
        postDest = await tx.inventory.create({
          data: {
            warehouseId: task.warehouseId,
            customerId: task.customerId,
            productId: task.productId,
            locationId: task.toLocationId,
            batchNo: source.batchNo,
            availableQty: qty,
            totalQty: qty,
            inboundDate: source.inboundDate ?? new Date(),
            expiryDate: source.expiryDate,
            storageType: source.storageType,
            inventoryStatus: 'QUALIFIED',
          },
        });
      }

      await tx.location.update({ where: { id: task.toLocationId }, data: { status: 'OCCUPIED' } });
      const remainingAtSource = await tx.inventory.aggregate({
        where: { locationId: task.fromLocationId },
        _sum: { totalQty: true },
      });
      if ((remainingAtSource._sum.totalQty ?? 0) === 0) {
        await tx.location.update({ where: { id: task.fromLocationId }, data: { status: 'EMPTY' } });
      }

      await this.invTx.record(
        {
          warehouseId: task.warehouseId,
          customerId: task.customerId,
          inventoryId: source.id,
          productId: task.productId,
          locationId: task.fromLocationId,
          batchNo: source.batchNo ?? undefined,
          type: 'TRANSFER',
          qtyBefore: ledgerSourceBefore,
          qtyChange: -qty,
          qtyAfter: ledgerSourceAfter,
          refType: 'REPLENISHMENT_TASK',
          refId: task.id,
          refNo: task.taskNo,
          sourceKey: `REPLENISH_OUT:${task.id}`,
          reason: `补货移出至 ${task.toLocation.code}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      await this.invTx.record(
        {
          warehouseId: task.warehouseId,
          customerId: task.customerId,
          productId: task.productId,
          locationId: task.toLocationId,
          batchNo: source.batchNo ?? undefined,
          type: 'TRANSFER',
          qtyBefore: postDest.availableQty - qty,
          qtyChange: qty,
          qtyAfter: postDest.availableQty,
          refType: 'REPLENISHMENT_TASK',
          refId: task.id,
          refNo: task.taskNo,
          reason: `补货移入自 ${task.fromLocation.code}`,
          operatorId: actor?.sub,
        },
        tx,
      );

      await this.opLog.log(
        {
          entityType: 'REPLENISHMENT_TASK',
          entityId: task.id,
          action: 'COMPLETE',
          afterData: { taskNo: task.taskNo, movedQty: qty, from: task.fromLocation.code, to: task.toLocation.code },
          description: `完成补货任务 ${task.taskNo}：${task.product.sku} × ${qty}（${task.fromLocation.code} → ${task.toLocation.code}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return tx.replenishmentTask.findUniqueOrThrow({ where: { id } });
    });
  }

  async cancel(id: string, actor?: { sub?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const task = await tx.replenishmentTask.findUnique({ where: { id } });
      if (!task) throw new NotFoundException('补货任务不存在');
      assertWarehouseAccess(task.warehouseId);
      assertTransition(task.status, 'CANCELLED', REPLENISHMENT_TRANSITIONS, '补货任务');
      const claimed = await tx.replenishmentTask.updateMany({
        where: { id, status: { in: ['PENDING', 'IN_PROGRESS'] } },
        data: { status: 'CANCELLED', reservedQty: 0 },
      });
      if (claimed.count === 0) {
        const latest = await tx.replenishmentTask.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? task.status, 'CANCELLED', REPLENISHMENT_TRANSITIONS, '补货任务');
      }
      const reservedInvId = (task as any).reservedInventoryId as string | null | undefined;
      const reservedQty = Number((task as any).reservedQty ?? 0);
      if (reservedInvId && reservedQty > 0) {
        const rel = await tx.inventory.updateMany({
          where: { id: reservedInvId, frozenQty: { gte: reservedQty } },
          data: {
            frozenQty: { decrement: reservedQty },
            availableQty: { increment: reservedQty },
          },
        });
        if (rel.count > 0) {
          const postRel = await tx.inventory.findUnique({ where: { id: reservedInvId } });
          if (postRel) {
            await this.invTx.record(
              {
                warehouseId: task.warehouseId,
                customerId: task.customerId,
                productId: task.productId,
                locationId: postRel.locationId,
                batchNo: postRel.batchNo ?? undefined,
                type: 'UNFREEZE',
                qtyBefore: postRel.availableQty - reservedQty,
                qtyChange: reservedQty,
                qtyAfter: postRel.availableQty,
                refType: 'REPLENISHMENT_TASK',
                refId: task.id,
                refNo: task.taskNo,
                reason: `取消补货任务 ${task.taskNo}，释放源库位预占库存`,
                operatorId: actor?.sub,
              },
              tx,
            );
          }
        }
      }
      await this.opLog.log(
        {
          entityType: 'REPLENISHMENT_TASK',
          entityId: id,
          action: 'CANCEL',
          description: `取消补货任务 ${task.taskNo}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return tx.replenishmentTask.findUniqueOrThrow({ where: { id } });
    });
  }
}
