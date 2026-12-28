import { Injectable, NotFoundException, BadRequestException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertTransition,
  OUTBOUND_TRANSITIONS,
  SECONDARY_SORT_TRANSITIONS,
  WAVE_TRANSITIONS,
} from '../common/state-machine';
import { OperationLogService } from '../common/operation-log.service';
import { StaleStateException } from '../common/stale-state.exception';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import { CreateWaveDto } from './dto/create-wave.dto';
import { AutoWaveDto } from './dto/auto-wave.dto';
import { CreateWaveTemplateDto, UpdateWaveTemplateDto } from './dto/wave-template.dto';
import { isValidCronExpression, isWaveTemplateDue } from './cron-schedule';
import { InitSortWallDto, ScanSortWallDto } from '../outbound-orders/dto/phase1-outbound.dto';
import type { Actor } from '../users/users.service';
import { assertWarehouseAccess, resolveScopedWarehouseForWrite, scopedWarehouseId } from '../common/warehouse-scope';
import { ReplenishmentService } from '../replenishment/replenishment.service';

const ACTIVE_WAVE_STATUSES = ['PENDING', 'RELEASED'];
const PICKED_OR_BEYOND = ['PICKED', 'PACKING', 'PACKED', 'SHIPPED', 'SIGNED'];

@Injectable()
export class WavesService {
  constructor(
    private prisma: PrismaService,
    private opLog: OperationLogService,
    @Optional() private replenishment?: ReplenishmentService,
  ) {}

  // ─── List ───────────────────────────────────────────────────────────

  async list(query: {
    page?: number;
    pageSize?: number;
    status?: string;
    waveNo?: string;
    strategy?: string;
  }) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);
    const wh = scopedWarehouseId();

    const where: any = {};
    if (wh) where.warehouseId = wh;
    if (query.status) where.status = query.status;
    if (query.waveNo?.trim()) {
      where.waveNo = { contains: query.waveNo.trim(), mode: 'insensitive' };
    }
    if (query.strategy?.trim()) {
      where.strategy = query.strategy.trim();
    }

    const [rows, total] = await Promise.all([
      this.prisma.wave.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.wave.count({ where }),
    ]);

    return { data: rows, pagination: { page, pageSize, total } };
  }

  // ─── Create (建波次：手动选 ALLOCATED 单) ──────────────────────────

  async create(dto: CreateWaveDto) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId)!;
    const orderIds = [...new Set(dto.orderIds)];
    const MAX_TRIES = 5;

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const warehouse = await tx.warehouse.findUnique({ where: { id: warehouseId } });
          if (!warehouse) throw new NotFoundException('仓库不存在');

          const orders = await tx.outboundOrder.findMany({
            where: { id: { in: orderIds } },
            include: { waveOrders: { include: { wave: true } } },
          });
          if (orders.length !== orderIds.length) {
            const found = new Set(orders.map((o) => o.id));
            const missing = orderIds.filter((id) => !found.has(id));
            throw new BadRequestException(`出库单不存在: ${missing.join(', ')}`);
          }

          // Pre-validate every order: same warehouse, ALLOCATED, not already in an active wave.
          for (const o of orders) {
            if (o.warehouseId !== warehouseId) {
              throw new BadRequestException(`出库单 ${o.orderNo} 不属于该仓库`);
            }
            if (o.status !== 'ALLOCATED') {
              throw new BadRequestException(`出库单 ${o.orderNo} 状态为 ${o.status}，仅 ALLOCATED 可加入波次`);
            }
            const active = o.waveOrders.find((wo) => ACTIVE_WAVE_STATUSES.includes(wo.wave.status));
            if (active) {
              throw new BadRequestException(`出库单 ${o.orderNo} 已在波次 ${active.wave.waveNo} 中`);
            }
          }

          const prefix = dailyPrefix('WV');
          const last = await tx.wave.findFirst({
            where: { waveNo: { startsWith: prefix } },
            orderBy: { waveNo: 'desc' },
            select: { waveNo: true },
          });
          const waveNo = nextDocNo(prefix, last?.waveNo ?? null, 4);

          const wave = await tx.wave.create({
            data: {
              waveNo,
              warehouseId,
              strategy: dto.strategy ?? 'PICK_AND_PASS',
              status: 'PENDING',
              orderCount: orders.length,
              waveOrders: { create: orders.map((o) => ({ outboundOrderId: o.id })) },
            },
          });

          for (const o of orders) {
            assertTransition(o.status, 'WAVE_ASSIGNED', OUTBOUND_TRANSITIONS, '出库单');
            const claimedOrder = await tx.outboundOrder.updateMany({
              where: { id: o.id, status: 'ALLOCATED' },
              data: { status: 'WAVE_ASSIGNED' },
            });
            if (claimedOrder.count === 0) {
              const latest = await tx.outboundOrder.findUnique({ where: { id: o.id }, select: { status: true } });
              assertTransition(latest?.status ?? o.status, 'WAVE_ASSIGNED', OUTBOUND_TRANSITIONS, '出库单');
            }
            await this.opLog.log(
              {
                entityType: 'OUTBOUND_ORDER', entityId: o.id, action: 'WAVE_ASSIGN',
                beforeData: { status: o.status }, afterData: { status: 'WAVE_ASSIGNED', waveNo },
                description: `出库单 ${o.orderNo} 加入波次 ${waveNo}`,
              },
              tx,
            );
          }

          await this.opLog.log(
            {
              entityType: 'WAVE', entityId: wave.id, action: 'CREATE',
              beforeData: {}, afterData: { waveNo, strategy: wave.strategy, orderCount: orders.length },
              description: `波次 ${waveNo} 创建 (${orders.length} 单, ${wave.strategy})`,
            },
            tx,
          );

          return wave;
        });
      } catch (e) {
        if (isUniqueViolation(e) && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    throw new BadRequestException('生成波次号冲突，请重试');
  }

  // ─── Release (发放拣货：WAVE_ASSIGNED → PICKING) ────────────────────

  async release(id: string) {
    const { updated, waveNo, warehouseId, demandItems } = await this.prisma.$transaction(async (tx) => {
      const wave = await tx.wave.findUnique({
        where: { id },
        include: {
          waveOrders: {
            include: {
              outboundOrder: {
                include: { items: { select: { productId: true, requiredQty: true } } },
              },
            },
          },
        },
      });
      if (!wave) throw new NotFoundException('波次不存在');
      assertWarehouseAccess(wave.warehouseId);
      assertTransition(wave.status, 'RELEASED', WAVE_TRANSITIONS, '波次');

      const claimedWave = await tx.wave.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'RELEASED' },
      });
      if (claimedWave.count === 0) {
        const latest = await tx.wave.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? wave.status, 'RELEASED', WAVE_TRANSITIONS, '波次');
      }

      const itemsToCheck: Array<{ customerId: string; productId: string; requiredQty: number }> = [];
      for (const wo of wave.waveOrders) {
        const o = wo.outboundOrder;
        assertTransition(o.status, 'PICKING', OUTBOUND_TRANSITIONS, '出库单');
        const claimedOrder = await tx.outboundOrder.updateMany({
          where: { id: o.id, status: 'WAVE_ASSIGNED' },
          data: { status: 'PICKING', pickingStartedAt: o.pickingStartedAt ?? new Date() },
        });
        if (claimedOrder.count === 0) {
          const latest = await tx.outboundOrder.findUnique({ where: { id: o.id }, select: { status: true } });
          assertTransition(latest?.status ?? o.status, 'PICKING', OUTBOUND_TRANSITIONS, '出库单');
        }
        for (const it of (o as any).items ?? []) {
          itemsToCheck.push({
            customerId: o.customerId,
            productId: it.productId,
            requiredQty: Number(it.requiredQty ?? 0),
          });
        }
        await this.opLog.log(
          {
            entityType: 'OUTBOUND_ORDER', entityId: o.id, action: 'START_PICKING',
            beforeData: { status: o.status }, afterData: { status: 'PICKING' },
            description: `出库单 ${o.orderNo} 随波次 ${wave.waveNo} 发放拣货`,
          },
          tx,
        );
      }

      const releasedWave = await tx.wave.findUniqueOrThrow({ where: { id } });
      await this.opLog.log(
        {
          entityType: 'WAVE', entityId: id, action: 'RELEASE',
          beforeData: { status: wave.status }, afterData: { status: 'RELEASED' },
          description: `波次 ${wave.waveNo} 发放拣货 (${wave.waveOrders.length} 单)`,
        },
        tx,
      );
      return {
        updated: releasedWave,
        waveNo: wave.waveNo,
        warehouseId: wave.warehouseId,
        demandItems: itemsToCheck,
      };
    });

    // PRD-307: Wave-Triggered Emergency Replenishment (best-effort post-release check)
    let triggeredReplenishments: Array<{ id: string; taskNo: string; productId: string; toLocationId: string; requestedQty: number }> = [];
    if (this.replenishment && demandItems.length > 0) {
      try {
        triggeredReplenishments = await this.replenishment.triggerWaveShortfallReplenishments({
          warehouseId,
          waveNo,
          items: demandItems,
        });
      } catch {
        // Never fail wave release if emergency replenishment scan encounters a transient issue
      }
    }

    return {
      ...updated,
      triggeredReplenishments,
    };
  }

  // ─── Complete (波次完成：守卫所有成员单已拣货) ─────────────────────

  async complete(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const wave = await tx.wave.findUnique({
        where: { id },
        include: { waveOrders: { include: { outboundOrder: true } } },
      });
      if (!wave) throw new NotFoundException('波次不存在');
      assertWarehouseAccess(wave.warehouseId);
      assertTransition(wave.status, 'COMPLETED', WAVE_TRANSITIONS, '波次');

      const notPicked = wave.waveOrders.filter(
        (wo) => !PICKED_OR_BEYOND.includes(wo.outboundOrder.status),
      );
      if (notPicked.length > 0) {
        throw new BadRequestException(`尚有 ${notPicked.length} 个出库单未完成拣货，无法完成波次`);
      }

      const claimedWave = await tx.wave.updateMany({
        where: { id, status: 'RELEASED' },
        data: { status: 'COMPLETED' },
      });
      if (claimedWave.count === 0) {
        const latest = await tx.wave.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? wave.status, 'COMPLETED', WAVE_TRANSITIONS, '波次');
      }

      const updated = await tx.wave.findUniqueOrThrow({ where: { id } });
      await this.opLog.log(
        {
          entityType: 'WAVE', entityId: id, action: 'COMPLETE',
          beforeData: { status: wave.status }, afterData: { status: 'COMPLETED' },
          description: `波次 ${wave.waveNo} 完成`,
        },
        tx,
      );
      return updated;
    });
  }

  // ─── Cancel (仅 PENDING：成员单 WAVE_ASSIGNED → ALLOCATED 退回分配池) ─

  async cancel(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const wave = await tx.wave.findUnique({
        where: { id },
        include: { waveOrders: { include: { outboundOrder: true } } },
      });
      if (!wave) throw new NotFoundException('波次不存在');
      assertWarehouseAccess(wave.warehouseId);
      assertTransition(wave.status, 'CANCELLED', WAVE_TRANSITIONS, '波次');

      const claimedWave = await tx.wave.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });
      if (claimedWave.count === 0) {
        const latest = await tx.wave.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? wave.status, 'CANCELLED', WAVE_TRANSITIONS, '波次');
      }

      for (const wo of wave.waveOrders) {
        const o = wo.outboundOrder;
        // Un-assign: WAVE_ASSIGNED → ALLOCATED. Inventory-neutral — allocations were made
        // before the wave (allocate()) and are never touched by wave operations.
        assertTransition(o.status, 'ALLOCATED', OUTBOUND_TRANSITIONS, '出库单');
        const claimedOrder = await tx.outboundOrder.updateMany({
          where: { id: o.id, status: 'WAVE_ASSIGNED' },
          data: { status: 'ALLOCATED' },
        });
        if (claimedOrder.count === 0) {
          const latest = await tx.outboundOrder.findUnique({ where: { id: o.id }, select: { status: true } });
          assertTransition(latest?.status ?? o.status, 'ALLOCATED', OUTBOUND_TRANSITIONS, '出库单');
        }
        await this.opLog.log(
          {
            entityType: 'OUTBOUND_ORDER', entityId: o.id, action: 'WAVE_UNASSIGN',
            beforeData: { status: o.status }, afterData: { status: 'ALLOCATED' },
            description: `出库单 ${o.orderNo} 移出已取消波次 ${wave.waveNo}`,
          },
          tx,
        );
      }

      const updated = await tx.wave.findUniqueOrThrow({ where: { id } });
      await this.opLog.log(
        {
          entityType: 'WAVE', entityId: id, action: 'CANCEL',
          beforeData: { status: wave.status }, afterData: { status: 'CANCELLED' },
          description: `波次 ${wave.waveNo} 已取消`,
        },
        tx,
      );
      return updated;
    });
  }

  // ─── Detail ─────────────────────────────────────────────────────────

  async detail(id: string) {
    const wave = await this.prisma.wave.findUnique({
      where: { id },
      include: {
        waveOrders: { include: { outboundOrder: { include: { customer: true, items: true } } } },
      },
    });
    if (!wave) throw new NotFoundException('波次不存在');
    assertWarehouseAccess(wave.warehouseId);

    const { waveOrders, ...fields } = wave;
    return {
      ...fields,
      orders: waveOrders.map((wo) => {
        const o = wo.outboundOrder;
        return {
          id: o.id,
          orderNo: o.orderNo,
          customerName: o.customer?.name ?? 'Unknown',
          status: o.status,
          totalItems: o.items.reduce((s, i) => s + i.requiredQty, 0),
        };
      }),
    };
  }

  // ─── Pick list (strategy-shaped, derived from the FIFO allocation ledger) ─

  async pickList(id: string, routingInput?: 'PICK_SEQ' | 'S_SHAPE' | 'NEAREST') {
    const routing: 'PICK_SEQ' | 'S_SHAPE' | 'NEAREST' =
      routingInput === 'S_SHAPE' || routingInput === 'NEAREST' ? routingInput : 'PICK_SEQ';
    const wave = await this.prisma.wave.findUnique({
      where: { id },
      include: {
        waveOrders: {
          include: {
            outboundOrder: {
              include: {
                items: {
                  include: {
                    product: true,
                    allocations: { include: { inventory: { include: { location: true } } } },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!wave) throw new NotFoundException('波次不存在');
    assertWarehouseAccess(wave.warehouseId);

    // Flatten member orders to location-enriched tuples from OutboundAllocation.
    type Tuple = {
      orderNo: string;
      productId: string;
      sku: string;
      productName: string;
      locationCode: string;
      zone: string | null;
      row: string | null;
      col: number | null;
      floor: number | null;
      pickSeq: number | null;
      qty: number;
    };
    const tuples: Tuple[] = [];
    for (const wo of wave.waveOrders) {
      const o = wo.outboundOrder;
      for (const item of o.items) {
        for (const alloc of item.allocations) {
          const loc = alloc.inventory?.location;
          tuples.push({
            orderNo: o.orderNo,
            productId: item.productId,
            sku: item.product?.sku ?? '',
            productName: item.product?.name ?? '',
            locationCode: loc?.code ?? '',
            zone: loc?.zone ?? null,
            row: loc?.row ?? null,
            col: loc?.col ?? null,
            floor: loc?.floor ?? null,
            pickSeq: loc?.pickSeq ?? null,
            qty: alloc.qty,
          });
        }
      }
    }

    type Routable = {
      pickSeq: number | null;
      locationCode: string;
      sku: string;
      zone?: string | null;
      row?: string | null;
      col?: number | null;
      floor?: number | null;
    };

    const parseAisle = (row?: string | null): number => {
      if (!row) return 0;
      const digits = Number(String(row).replace(/[^0-9]/g, ''));
      return Number.isFinite(digits) ? digits : row.charCodeAt(0);
    };

    const coords = (item: Routable) => ({
      z: (item.zone ?? '').charCodeAt(0) || 0,
      aisle: parseAisle(item.row),
      col: item.col ?? 0,
      floor: item.floor ?? 1,
    });

    const dist = (a: { z: number; aisle: number; col: number; floor: number }, b: { z: number; aisle: number; col: number; floor: number }) =>
      Math.abs(a.z - b.z) * 20 + Math.abs(a.aisle - b.aisle) * 6 + Math.abs(a.col - b.col) * 2 + Math.abs(a.floor - b.floor);

    const calcWalkDistance = (arr: Routable[]): number => {
      if (arr.length === 0) return 0;
      const origin = { z: coords(arr[0]).z, aisle: 0, col: 0, floor: 1 };
      let total = dist(origin, coords(arr[0]));
      for (let i = 1; i < arr.length; i += 1) {
        total += dist(coords(arr[i - 1]), coords(arr[i]));
      }
      return total;
    };

    const routeItems = <T extends Routable>(arr: T[]): T[] => {
      if (routing === 'S_SHAPE') {
        const aisles = [...new Set(arr.map((x) => `${x.zone ?? ''}@@${parseAisle(x.row)}`))].sort();
        const aisleOrder = new Map(aisles.map((k, idx) => [k, idx]));
        return [...arr].sort((a, b) => {
          const zCmp = (a.zone ?? '').localeCompare(b.zone ?? '');
          if (zCmp !== 0) return zCmp;
          const aNum = parseAisle(a.row);
          const bNum = parseAisle(b.row);
          if (aNum !== bNum) return aNum - bNum;
          const idx = aisleOrder.get(`${a.zone ?? ''}@@${aNum}`) ?? 0;
          const cA = a.col ?? 0;
          const cB = b.col ?? 0;
          if (cA !== cB) return idx % 2 === 0 ? cA - cB : cB - cA; // Serpentine S-shape
          return a.locationCode.localeCompare(b.locationCode) || a.sku.localeCompare(b.sku);
        });
      }
      if (routing === 'NEAREST' && arr.length > 1) {
        const remaining = [...arr];
        const ordered: T[] = [];
        let cur = { z: coords(remaining[0]).z, aisle: 0, col: 0, floor: 1 };
        while (remaining.length > 0) {
          let bestIdx = 0;
          let bestD = Infinity;
          for (let i = 0; i < remaining.length; i += 1) {
            const d = dist(cur, coords(remaining[i]));
            if (d < bestD) {
              bestD = d;
              bestIdx = i;
            }
          }
          const picked = remaining.splice(bestIdx, 1)[0];
          ordered.push(picked);
          cur = coords(picked);
        }
        return ordered;
      }
      // Default: PICK_SEQ ascending (100% compatible with existing P1-08 tests)
      return [...arr].sort((a, b) => {
        const seqA = a.pickSeq ?? Number.MAX_SAFE_INTEGER;
        const seqB = b.pickSeq ?? Number.MAX_SAFE_INTEGER;
        if (seqA !== seqB) return seqA - seqB;
        const locCmp = a.locationCode.localeCompare(b.locationCode);
        if (locCmp !== 0) return locCmp;
        return a.sku.localeCompare(b.sku);
      });
    };

    if (wave.strategy === 'BATCH_SOW') {
      const byKey = new Map<
        string,
        {
          productId: string;
          sku: string;
          productName: string;
          locationCode: string;
          zone: string | null;
          row: string | null;
          col: number | null;
          floor: number | null;
          pickSeq: number | null;
          totalQty: number;
          sow: { orderNo: string; qty: number }[];
        }
      >();
      for (const t of tuples) {
        // Key by productId (not bare SKU) so two shippers sharing a SKU code in one wave never merge.
        const key = `${t.productId}@@${t.locationCode}`;
        let g = byKey.get(key);
        if (!g) {
          g = {
            productId: t.productId,
            sku: t.sku,
            productName: t.productName,
            locationCode: t.locationCode,
            zone: t.zone,
            row: t.row,
            col: t.col,
            floor: t.floor,
            pickSeq: t.pickSeq,
            totalQty: 0,
            sow: [],
          };
          byKey.set(key, g);
        }
        g.totalQty += t.qty;
        const ex = g.sow.find((s) => s.orderNo === t.orderNo);
        if (ex) ex.qty += t.qty;
        else g.sow.push({ orderNo: t.orderNo, qty: t.qty });
      }
      const raw = [...byKey.values()];
      const routed = routeItems(raw);
      const naiveWalkUnits = calcWalkDistance(raw);
      const estimatedWalkUnits = calcWalkDistance(routed);
      const savedPct = naiveWalkUnits > 0 ? Math.max(0, Math.round(((naiveWalkUnits - estimatedWalkUnits) / naiveWalkUnits) * 1000) / 10) : 0;
      return {
        waveNo: wave.waveNo,
        strategy: wave.strategy,
        routing,
        estimatedWalkUnits,
        naiveWalkUnits,
        savedPct,
        lines: routed,
      };
    }

    const byOrder = new Map<
      string,
      {
        orderNo: string;
        lines: {
          sku: string;
          productName: string;
          locationCode: string;
          zone: string | null;
          row: string | null;
          col: number | null;
          floor: number | null;
          pickSeq: number | null;
          qty: number;
        }[];
      }
    >();
    for (const t of tuples) {
      let g = byOrder.get(t.orderNo);
      if (!g) {
        g = { orderNo: t.orderNo, lines: [] };
        byOrder.set(t.orderNo, g);
      }
      g.lines.push({
        sku: t.sku,
        productName: t.productName,
        locationCode: t.locationCode,
        zone: t.zone,
        row: t.row,
        col: t.col,
        floor: t.floor,
        pickSeq: t.pickSeq,
        qty: t.qty,
      });
    }
    const orders = [...byOrder.values()].map((o) => ({ ...o, lines: routeItems(o.lines) }));
    const allRouted = orders.flatMap((o) => o.lines);
    const allRaw = [...byOrder.values()].flatMap((o) => o.lines);
    const naiveWalkUnits = calcWalkDistance(allRaw);
    const estimatedWalkUnits = calcWalkDistance(allRouted);
    const savedPct = naiveWalkUnits > 0 ? Math.max(0, Math.round(((naiveWalkUnits - estimatedWalkUnits) / naiveWalkUnits) * 1000) / 10) : 0;
    return { waveNo: wave.waveNo, strategy: wave.strategy, routing, estimatedWalkUnits, naiveWalkUnits, savedPct, orders };
  }

  /**
   * P0-4: Offline-ready PDA Wave Bundle for IndexedDB pre-caching.
   * Returns S-shape / pickSeq routed pick steps with cart slot assignments,
   * remaining pick quantities, healthy alternate bin suggestions, and a
   * local multi-code barcode dictionary (sku / barcode / externalSkuId).
   */
  async getPdaBundle(
    id: string,
    routingInput?: 'PICK_SEQ' | 'S_SHAPE' | 'NEAREST',
    pickCartId?: string,
  ) {
    const routing: 'PICK_SEQ' | 'S_SHAPE' | 'NEAREST' =
      routingInput === 'PICK_SEQ' || routingInput === 'NEAREST' ? routingInput : 'S_SHAPE';

    const wave = await this.prisma.wave.findUnique({
      where: { id },
      include: {
        warehouse: { select: { id: true, code: true, name: true } },
        waveOrders: {
          orderBy: { id: 'asc' },
          include: {
            outboundOrder: {
              include: {
                items: {
                  include: {
                    product: true,
                    allocations: { include: { inventory: { include: { location: true } } } },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!wave) throw new NotFoundException('波次不存在');
    assertWarehouseAccess(wave.warehouseId);

    let pickCart: { id: string; code: string; name: string; slotCount: number } | null = null;
    if (pickCartId?.trim() && this.prisma.pickCart?.findUnique) {
      const found = await this.prisma.pickCart.findUnique({
        where: { id: pickCartId.trim() },
        select: { id: true, code: true, name: true, slotCount: true, warehouseId: true },
      });
      if (!found) throw new NotFoundException('拣货车不存在');
      if (found.warehouseId !== wave.warehouseId) {
        throw new BadRequestException('所选拣货车不属于当前波次所在仓库');
      }
      pickCart = { id: found.id, code: found.code, name: found.name, slotCount: found.slotCount };
    }

    // Assign deterministic cart slots (#1, #2, ...) to orders in this wave
    const orderSlots: Array<{ outboundOrderId: string; orderNo: string; status: string; cartSlotNo: number; cartSlotLabel: string }> = [];
    const slotByOrderId = new Map<string, { cartSlotNo: number; cartSlotLabel: string }>();
    wave.waveOrders.forEach((wo, idx) => {
      const slotNo = idx + 1;
      const slotLabel = `#${slotNo}`;
      slotByOrderId.set(wo.outboundOrder.id, { cartSlotNo: slotNo, cartSlotLabel: slotLabel });
      orderSlots.push({
        outboundOrderId: wo.outboundOrder.id,
        orderNo: wo.outboundOrder.orderNo,
        status: wo.outboundOrder.status,
        cartSlotNo: slotNo,
        cartSlotLabel: slotLabel,
      });
    });

    // Collect productIds to query healthy alternate locations in a single DB round-trip
    const productIds = new Set<string>();
    const barcodeDict: Record<string, { sku: string; productName: string; productId: string }> = {};
    for (const wo of wave.waveOrders) {
      for (const item of wo.outboundOrder.items) {
        if (!item.product) continue;
        productIds.add(item.product.id);
        const entry = {
          sku: item.product.sku,
          productName: item.product.name,
          productId: item.product.id,
        };
        barcodeDict[item.product.sku.trim().toUpperCase()] = entry;
        if (item.product.barcode?.trim()) {
          barcodeDict[item.product.barcode.trim().toUpperCase()] = entry;
        }
        if (item.product.externalSkuId?.trim()) {
          barcodeDict[item.product.externalSkuId.trim().toUpperCase()] = entry;
        }
      }
    }

    const altBinsByProduct = new Map<string, string[]>();
    if (productIds.size > 0 && this.prisma.inventory?.findMany) {
      const altRows = await this.prisma.inventory.findMany({
        where: {
          warehouseId: wave.warehouseId,
          productId: { in: [...productIds] },
          inventoryStatus: 'QUALIFIED',
          availableQty: { gt: 0 },
        },
        include: { location: { select: { code: true } } },
        take: 500,
      });
      for (const r of altRows) {
        const code = r.location?.code;
        if (!code) continue;
        const list = altBinsByProduct.get(r.productId) ?? [];
        if (!list.includes(code)) list.push(code);
        altBinsByProduct.set(r.productId, list);
      }
    }

    type PdaStep = {
      stepId: string;
      outboundOrderId: string;
      orderNo: string;
      cartSlotNo: number;
      cartSlotLabel: string;
      locationCode: string;
      zone: string | null;
      row: string | null;
      col: number | null;
      floor: number | null;
      pickSeq: number | null;
      productId: string;
      sku: string;
      productName: string;
      barcode: string | null;
      externalSkuId: string | null;
      requiredQty: number;
      pickedQty: number;
      remainingQty: number;
      alternateLocationCodes: string[];
    };

    const rawSteps: PdaStep[] = [];
    for (const wo of wave.waveOrders) {
      const o = wo.outboundOrder;
      if (['CANCELLED', 'SHIPPED', 'SIGNED'].includes(o.status)) continue;
      const slot = slotByOrderId.get(o.id) ?? { cartSlotNo: 1, cartSlotLabel: '#1' };

      for (const item of o.items) {
        const totalRemaining = Math.max(0, Number(item.requiredQty) - Number(item.pickedQty ?? 0));
        if (totalRemaining <= 0) continue;

        let unallocatedRem = totalRemaining;
        for (const alloc of item.allocations) {
          if (unallocatedRem <= 0) break;
          const loc = alloc.inventory?.location;
          const locCode = loc?.code ?? '';
          const stepQty = Math.min(unallocatedRem, Number(alloc.qty));
          if (stepQty <= 0) continue;
          unallocatedRem -= stepQty;

          const alts = (altBinsByProduct.get(item.productId) ?? []).filter((c) => c !== locCode);
          rawSteps.push({
            stepId: `${o.id}:${item.id}:${locCode || 'UNASSIGNED'}`,
            outboundOrderId: o.id,
            orderNo: o.orderNo,
            cartSlotNo: slot.cartSlotNo,
            cartSlotLabel: slot.cartSlotLabel,
            locationCode: locCode,
            zone: loc?.zone ?? null,
            row: loc?.row ?? null,
            col: loc?.col ?? null,
            floor: loc?.floor ?? null,
            pickSeq: loc?.pickSeq ?? null,
            productId: item.productId,
            sku: item.product?.sku ?? '',
            productName: item.product?.name ?? '',
            barcode: item.product?.barcode ?? null,
            externalSkuId: item.product?.externalSkuId ?? null,
            requiredQty: Number(item.requiredQty),
            pickedQty: Number(item.pickedQty ?? 0),
            remainingQty: stepQty,
            alternateLocationCodes: alts.slice(0, 5),
          });
        }
      }
    }

    const parseAisle = (row?: string | null): number => {
      if (!row) return 0;
      const digits = Number(String(row).replace(/[^0-9]/g, ''));
      return Number.isFinite(digits) ? digits : row.charCodeAt(0);
    };

    const sortedSteps = [...rawSteps].sort((a, b) => {
      if (routing === 'S_SHAPE') {
        const zCmp = (a.zone ?? '').localeCompare(b.zone ?? '');
        if (zCmp !== 0) return zCmp;
        const aNum = parseAisle(a.row);
        const bNum = parseAisle(b.row);
        if (aNum !== bNum) return aNum - bNum;
        const cA = a.col ?? 0;
        const cB = b.col ?? 0;
        if (cA !== cB) return aNum % 2 === 0 ? cB - cA : cA - cB;
        return a.locationCode.localeCompare(b.locationCode) || a.sku.localeCompare(b.sku);
      }
      const seqA = a.pickSeq ?? Number.MAX_SAFE_INTEGER;
      const seqB = b.pickSeq ?? Number.MAX_SAFE_INTEGER;
      if (seqA !== seqB) return seqA - seqB;
      return a.locationCode.localeCompare(b.locationCode) || a.sku.localeCompare(b.sku);
    });

    return {
      waveId: wave.id,
      waveNo: wave.waveNo,
      status: wave.status,
      strategy: wave.strategy,
      routing,
      warehouse: wave.warehouse,
      pickCart,
      cachedAt: new Date().toISOString(),
      orderSlots,
      totalRemainingUnits: sortedSteps.reduce((s, st) => s + st.remainingQty, 0),
      steps: sortedSteps,
      barcodeDict,
    };
  }

  /** P2-05: Picker UPH (Units Per Hour) & OPH productivity report derived from PICK OperationLogs. */
  async uphReport(days = 30) {
    const windowDays = Math.min(365, Math.max(1, Math.trunc(days) || 30));
    const since = new Date(Date.now() - windowDays * 86_400_000);
    const wh = scopedWarehouseId();

    const scopedOrderIds = wh
      ? new Set(
          (
            await this.prisma.outboundOrder.findMany({
              where: { warehouseId: wh },
              select: { id: true },
            })
          ).map((o) => o.id),
        )
      : null;

    const logs = await this.prisma.operationLog.findMany({
      where: {
        entityType: 'OUTBOUND_ORDER',
        action: 'PICK',
        createdAt: { gte: since },
      },
      select: {
        entityId: true,
        operatorId: true,
        operatorName: true,
        beforeData: true,
        afterData: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    const byOp = new Map<
      string,
      {
        operatorId: string;
        operatorName: string;
        pickedUnits: number;
        pickEvents: number;
        orderIds: Set<string>;
        firstAt: number;
        lastAt: number;
      }
    >();

    for (const log of logs) {
      if (scopedOrderIds && !scopedOrderIds.has(log.entityId)) continue;
      const opKey = log.operatorId ?? log.operatorName ?? 'SYSTEM';
      const opName = log.operatorName ?? log.operatorId ?? 'SYSTEM';
      let delta = 1;
      try {
        const before = log.beforeData ? JSON.parse(log.beforeData) : {};
        const after = log.afterData ? JSON.parse(log.afterData) : {};
        const diff = Number(after.pickedQty ?? 0) - Number(before.pickedQty ?? 0);
        if (Number.isFinite(diff) && diff > 0) delta = diff;
      } catch {
        // fallback 1 unit
      }
      const ts = log.createdAt.getTime();
      let bucket = byOp.get(opKey);
      if (!bucket) {
        bucket = {
          operatorId: opKey,
          operatorName: opName,
          pickedUnits: 0,
          pickEvents: 0,
          orderIds: new Set(),
          firstAt: ts,
          lastAt: ts,
        };
        byOp.set(opKey, bucket);
      }
      bucket.pickedUnits += delta;
      bucket.pickEvents += 1;
      bucket.orderIds.add(log.entityId);
      if (ts < bucket.firstAt) bucket.firstAt = ts;
      if (ts > bucket.lastAt) bucket.lastAt = ts;
    }

    const operators = [...byOp.values()]
      .map((b) => {
        const spanHours = Math.max(0.25, (b.lastAt - b.firstAt) / 3_600_000);
        return {
          operatorId: b.operatorId,
          operatorName: b.operatorName,
          pickedUnits: b.pickedUnits,
          pickEvents: b.pickEvents,
          distinctOrders: b.orderIds.size,
          activeHours: Math.round(spanHours * 100) / 100,
          uph: Math.round((b.pickedUnits / spanHours) * 10) / 10,
          oph: Math.round((b.orderIds.size / spanHours) * 10) / 10,
        };
      })
      .sort((a, b) => b.uph - a.uph);

    return { windowDays, operatorCount: operators.length, operators };
  }

  // ─── Auto-Create by Rules (P1-08 规则组波) ──────────────────────────

  async autoCreate(dto: AutoWaveDto) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId) ?? dto.warehouseId;
    const warehouse = await this.prisma.warehouse.findUnique({ where: { id: warehouseId } });
    if (!warehouse) throw new NotFoundException('仓库不存在');

    const strategy = dto.strategy ?? 'PICK_AND_PASS';
    const orderShape = dto.orderShape ?? 'ALL';
    const maxOrders = Math.min(200, Math.max(1, Number(dto.maxOrdersPerWave ?? 20)));
    const cutoffDate = dto.cutoffBefore ? new Date(dto.cutoffBefore) : null;
    if (cutoffDate && Number.isNaN(cutoffDate.getTime())) {
      throw new BadRequestException('截单时间格式无效');
    }

    const candidates = await this.prisma.outboundOrder.findMany({
      where: {
        warehouseId,
        status: 'ALLOCATED',
        ...(dto.carrier?.trim() ? { carrier: dto.carrier.trim() } : {}),
        waveOrders: { none: { wave: { status: { in: ACTIVE_WAVE_STATUSES } } } },
      },
      include: {
        customer: { select: { name: true } },
        items: { select: { requiredQty: true } },
      },
      orderBy: [{ submittedAt: 'asc' }, { createdAt: 'asc' }],
      take: 1000,
    });

    const matched = candidates.filter((o) => {
      if (cutoffDate) {
        const anchor = o.submittedAt ?? o.createdAt;
        if (anchor > cutoffDate) return false;
      }
      const isSingleItem = o.items.length === 1 && o.items[0].requiredQty === 1;
      if (orderShape === 'SINGLE_ITEM') return isSingleItem;
      if (orderShape === 'MULTI_ITEM') return !isSingleItem;
      return true;
    });

    const chunks: typeof matched[] = [];
    for (let i = 0; i < matched.length; i += maxOrders) {
      chunks.push(matched.slice(i, i + maxOrders));
    }

    if (dto.dryRun) {
      return {
        dryRun: true,
        matchedCount: matched.length,
        waveCount: chunks.length,
        chunks: chunks.map((chunk, idx) => ({
          batchIndex: idx + 1,
          orderCount: chunk.length,
          orders: chunk.map((o) => ({
            id: o.id,
            orderNo: o.orderNo,
            customerName: o.customer?.name ?? 'Unknown',
            carrier: o.carrier,
            totalItems: o.items.reduce((s, it) => s + it.requiredQty, 0),
          })),
        })),
      };
    }

    if (matched.length === 0) {
      throw new BadRequestException('没有符合条件的待组波（已分配）出库单');
    }

    const createdWaves: any[] = [];
    for (const chunk of chunks) {
      const wave = await this.create({
        warehouseId,
        strategy,
        orderIds: chunk.map((o) => o.id),
      });
      createdWaves.push(wave);
    }

    return {
      dryRun: false,
      matchedCount: matched.length,
      waveCount: createdWaves.length,
      waves: createdWaves,
    };
  }

  // ─── Phase 1: Secondary Sort Wall (二次分拣播种墙 · S8) ─────────────

  async initSortWall(waveId: string, dto: InitSortWallDto, actor?: Actor) {
    const wave = await this.prisma.wave.findUnique({
      where: { id: waveId },
      include: {
        waveOrders: {
          orderBy: { createdAt: 'asc' },
          include: {
            outboundOrder: {
              include: { items: { select: { productId: true, requiredQty: true } } },
            },
          },
        },
      },
    });
    if (!wave) throw new NotFoundException('波次不存在');
    assertWarehouseAccess(wave.warehouseId);
    if (wave.status === 'CANCELLED') {
      throw new BadRequestException('已取消波次不可创建播种墙');
    }
    if (wave.waveOrders.length === 0) {
      throw new BadRequestException('波次内无出库单');
    }

    const existing = await this.prisma.secondarySortBatch.findFirst({
      where: { waveId, status: { in: ['OPEN', 'COMPLETED'] } },
      include: { slots: { orderBy: { slotNo: 'asc' } } },
    });
    if (existing) return existing;

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('secondary_sort_batch_no'))`;
      const prefix = dailyPrefix('SW');
      const last = await tx.secondarySortBatch.findFirst({
        where: { batchNo: { startsWith: prefix } },
        orderBy: { batchNo: 'desc' },
        select: { batchNo: true },
      });
      const batchNo = nextDocNo(prefix, last?.batchNo ?? null);

      const batch = await tx.secondarySortBatch.create({
        data: {
          batchNo,
          waveId,
          warehouseId: wave.warehouseId,
          wallCode: dto.wallCode?.trim() || 'WALL-01',
          status: 'OPEN',
          createdBy: actor?.sub ?? null,
          slots: {
            create: wave.waveOrders.map((wo, idx) => {
              // PRD-402: Aggregate per-SKU required quantities so scanning SKU-A twice
              // can never mark a {1×A, 1×B} slot READY_TO_PACK.
              const qtyByProduct = new Map<string, number>();
              for (const it of wo.outboundOrder.items) {
                qtyByProduct.set(it.productId, (qtyByProduct.get(it.productId) ?? 0) + it.requiredQty);
              }
              return {
                slotNo: idx + 1,
                outboundOrderId: wo.outboundOrderId,
                orderNo: wo.outboundOrder.orderNo,
                requiredQty: wo.outboundOrder.items.reduce((sum, it) => sum + it.requiredQty, 0),
                sortedQty: 0,
                status: 'PENDING',
                items: {
                  create: [...qtyByProduct.entries()].map(([productId, requiredQty]) => ({
                    productId,
                    requiredQty,
                    sortedQty: 0,
                  })),
                },
              };
            }),
          },
        },
        include: { slots: { orderBy: { slotNo: 'asc' }, include: { items: true } } },
      });

      await this.opLog.log(
        {
          entityType: 'SECONDARY_SORT_BATCH',
          entityId: batch.id,
          action: 'CREATE',
          afterData: { batchNo, waveNo: wave.waveNo, wallCode: batch.wallCode, slotCount: batch.slots.length },
          description: `初始化二次分拣播种墙 ${batchNo}（波次 ${wave.waveNo}，${batch.slots.length} 格口）`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return batch;
    });
  }

  async getSortWall(waveId: string) {
    const wave = await this.prisma.wave.findUnique({ where: { id: waveId }, select: { id: true, warehouseId: true } });
    if (!wave) throw new NotFoundException('波次不存在');
    assertWarehouseAccess(wave.warehouseId);

    const batch = await this.prisma.secondarySortBatch.findFirst({
      where: { waveId },
      orderBy: { createdAt: 'desc' },
      include: {
        wave: { select: { id: true, waveNo: true, status: true } },
        slots: {
          orderBy: { slotNo: 'asc' },
          include: {
            items: true,
            outboundOrder: {
              select: {
                id: true,
                orderNo: true,
                status: true,
                items: {
                  include: { product: { select: { id: true, sku: true, barcode: true, name: true } } },
                },
              },
            },
          },
        },
      },
    });
    if (!batch) return null;
    return batch;
  }

  async scanSortWall(waveId: string, dto: ScanSortWallDto, actor?: Actor) {
    const wave = await this.prisma.wave.findUnique({ where: { id: waveId }, select: { id: true, warehouseId: true } });
    if (!wave) throw new NotFoundException('波次不存在');
    assertWarehouseAccess(wave.warehouseId);

    const code = dto.skuOrBarcode.trim().toLowerCase();

    // PRD-402: Lock batch row inside $transaction to eliminate lost-update races and
    // enforce per-SKU SecondarySortSlotItem tracking.
    return this.prisma.$transaction(async (tx) => {
      const latestBatch = await tx.secondarySortBatch.findFirst({
        where: { waveId },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (!latestBatch) {
        throw new BadRequestException('该波次尚未初始化播种墙，请先开启播种墙');
      }

      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT "id" FROM "SecondarySortBatch" WHERE "id" = ${latestBatch.id} FOR UPDATE`;
      }

      const batch = await tx.secondarySortBatch.findUnique({
        where: { id: latestBatch.id },
        include: {
          slots: {
            orderBy: { slotNo: 'asc' },
            include: {
              items: true,
              outboundOrder: {
                select: {
                  id: true,
                  orderNo: true,
                  status: true,
                  items: {
                    include: { product: { select: { id: true, sku: true, barcode: true, name: true } } },
                  },
                },
              },
            },
          },
        },
      });
      if (!batch) {
        throw new BadRequestException('该波次尚未初始化播种墙，请先开启播种墙');
      }
      if (batch.status !== 'OPEN') {
        assertTransition(batch.status, 'COMPLETED', SECONDARY_SORT_TRANSITIONS, '播种墙');
      }

      let targetSlot: (typeof batch.slots)[number] | undefined;
      let targetSlotItem: { id: string; productId: string; requiredQty: number; sortedQty: number } | undefined;

      for (const slot of batch.slots) {
        if (slot.sortedQty >= slot.requiredQty) continue;
        const matchingOrderItems = slot.outboundOrder.items.filter(
          (it) =>
            it.product.sku.toLowerCase() === code ||
            (it.product.barcode && it.product.barcode.toLowerCase() === code),
        );
        if (matchingOrderItems.length === 0) continue;

        const slotItems = (slot as { items?: Array<{ id: string; productId: string; requiredQty: number; sortedQty: number }> }).items ?? [];
        if (slotItems.length > 0) {
          const matchingProductIds = new Set(matchingOrderItems.map((it) => it.productId));
          const pendingItem = slotItems.find(
            (si) => matchingProductIds.has(si.productId) && si.sortedQty < si.requiredQty,
          );
          if (!pendingItem) continue; // This SKU is already fully sorted for this slot
          targetSlot = slot;
          targetSlotItem = pendingItem;
          break;
        } else {
          // Legacy pre-PRD-402 batch without SecondarySortSlotItem rows
          targetSlot = slot;
          break;
        }
      }

      if (!targetSlot) {
        throw new NotFoundException(`播种墙中暂无需要商品「${dto.skuOrBarcode}」的未齐套格口`);
      }

      if (targetSlotItem && typeof (tx as any).secondarySortSlotItem?.updateMany === 'function') {
        const itemCas = await (tx as any).secondarySortSlotItem.updateMany({
          where: { id: targetSlotItem.id, sortedQty: { lt: targetSlotItem.requiredQty } },
          data: { sortedQty: { increment: 1 } },
        });
        if (itemCas.count === 0) {
          throw new StaleStateException('该格口此 SKU 已完成分拣，请刷新播种墙。');
        }
      }

      const nextSortedQty = targetSlot.sortedQty + 1;
      const slotReady = nextSortedQty >= targetSlot.requiredQty;
      const nextSlotStatus = slotReady ? 'READY_TO_PACK' : 'SORTING';

      const slotCas = await tx.secondarySortSlot.updateMany({
        where: { id: targetSlot.id, sortedQty: { lt: targetSlot.requiredQty } },
        data: { sortedQty: { increment: 1 }, status: nextSlotStatus },
      });
      if (slotCas.count === 0) {
        throw new StaleStateException('该格口分拣数量已被并发更新，请刷新播种墙。');
      }

      const allReady = batch.slots.every((s) =>
        s.id === targetSlot!.id ? slotReady : s.sortedQty >= s.requiredQty,
      );

      if (allReady) {
        assertTransition(batch.status, 'COMPLETED', SECONDARY_SORT_TRANSITIONS, '播种墙');
        await tx.secondarySortBatch.update({
          where: { id: batch.id },
          data: { status: 'COMPLETED' },
        });
      }

      await this.opLog.log(
        {
          entityType: 'SECONDARY_SORT_BATCH',
          entityId: batch.id,
          action: 'SORT_SCAN',
          afterData: {
            slotNo: targetSlot.slotNo,
            orderNo: targetSlot.orderNo,
            skuOrBarcode: dto.skuOrBarcode.trim(),
            qty: 1,
            sortedQty: nextSortedQty,
            requiredQty: targetSlot.requiredQty,
            batchCompleted: allReady,
          },
          description: `播种分拣 格口 #${targetSlot.slotNo}（${targetSlot.orderNo}）：${nextSortedQty}/${targetSlot.requiredQty}`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return {
        batchId: batch.id,
        wallCode: batch.wallCode,
        slotNo: targetSlot.slotNo,
        orderId: targetSlot.outboundOrderId,
        orderNo: targetSlot.orderNo,
        sortedQty: nextSortedQty,
        requiredQty: targetSlot.requiredQty,
        slotReady,
        batchCompleted: allReady,
      };
    });
  }

  // ─── PRD-307: Scheduled Automatic Wave Templates ─────────────────────

  async listTemplates(warehouseId?: string) {
    const wh = scopedWarehouseId() ?? warehouseId;
    return this.prisma.waveTemplate.findMany({
      where: wh ? { warehouseId: wh } : {},
      include: { warehouse: { select: { id: true, code: true, name: true } } },
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async createTemplate(dto: CreateWaveTemplateDto, actor?: Actor) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId);
    if (!warehouseId) throw new BadRequestException('必须指定所属仓库（warehouseId）');
    const scheduleCron = dto.scheduleCron?.trim() || '0 10,14 * * *';
    if (!isValidCronExpression(scheduleCron)) {
      throw new BadRequestException(`无效的 Cron 调度表达式：${scheduleCron}（需为标准 5 段格式，如 "0 10,14 * * *"）`);
    }
    const created = await this.prisma.waveTemplate.create({
      data: {
        warehouseId,
        name: dto.name.trim(),
        strategy: dto.strategy ?? 'PICK_AND_PASS',
        carrier: dto.carrier?.trim() || null,
        orderShape: dto.orderShape ?? 'ALL',
        platformChannel: dto.platformChannel?.trim().toUpperCase() || null,
        maxOrders: dto.maxOrders ?? 50,
        cutoffHoursAhead: dto.cutoffHoursAhead ?? null,
        scheduleCron,
        isActive: dto.isActive ?? true,
      },
      include: { warehouse: { select: { id: true, code: true, name: true } } },
    });
    await this.opLog.log({
      entityType: 'WAVE_TEMPLATE',
      entityId: created.id,
      action: 'CREATE',
      afterData: { name: created.name, strategy: created.strategy, carrier: created.carrier },
      description: `新建自动组波模板 ${created.name}`,
      operatorId: actor?.sub,
    });
    return created;
  }

  async updateTemplate(id: string, dto: UpdateWaveTemplateDto, actor?: Actor) {
    const existing = await this.prisma.waveTemplate.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('自动组波模板不存在');
    assertWarehouseAccess(existing.warehouseId);
    if (dto.scheduleCron !== undefined && !isValidCronExpression(dto.scheduleCron.trim())) {
      throw new BadRequestException(
        `无效的 Cron 调度表达式：${dto.scheduleCron}（需为标准 5 段格式，如 "0 10,14 * * *"）`,
      );
    }
    const updated = await this.prisma.waveTemplate.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.strategy !== undefined ? { strategy: dto.strategy } : {}),
        ...(dto.carrier !== undefined ? { carrier: dto.carrier?.trim() || null } : {}),
        ...(dto.orderShape !== undefined ? { orderShape: dto.orderShape || 'ALL' } : {}),
        ...(dto.platformChannel !== undefined
          ? { platformChannel: dto.platformChannel?.trim().toUpperCase() || null }
          : {}),
        ...(dto.maxOrders !== undefined ? { maxOrders: dto.maxOrders } : {}),
        ...(dto.cutoffHoursAhead !== undefined ? { cutoffHoursAhead: dto.cutoffHoursAhead } : {}),
        ...(dto.scheduleCron !== undefined ? { scheduleCron: dto.scheduleCron.trim() } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
      include: { warehouse: { select: { id: true, code: true, name: true } } },
    });
    await this.opLog.log({
      entityType: 'WAVE_TEMPLATE',
      entityId: id,
      action: 'UPDATE',
      beforeData: { name: existing.name, isActive: existing.isActive },
      afterData: { name: updated.name, isActive: updated.isActive },
      description: `更新自动组波模板 ${updated.name}`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async deleteTemplate(id: string, actor?: Actor) {
    const existing = await this.prisma.waveTemplate.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('自动组波模板不存在');
    assertWarehouseAccess(existing.warehouseId);
    await this.prisma.waveTemplate.delete({ where: { id } });
    await this.opLog.log({
      entityType: 'WAVE_TEMPLATE',
      entityId: id,
      action: 'DELETE',
      beforeData: { name: existing.name },
      description: `删除自动组波模板 ${existing.name}`,
      operatorId: actor?.sub,
    });
    return { deleted: true, id };
  }

  async runTemplate(id: string) {
    const tpl = await this.prisma.waveTemplate.findUnique({ where: { id } });
    if (!tpl) throw new NotFoundException('自动组波模板不存在');
    assertWarehouseAccess(tpl.warehouseId);
    return this.executeTemplateInternal(tpl);
  }

  private async executeTemplateInternal(tpl: {
    id: string;
    warehouseId: string;
    name: string;
    strategy: string;
    carrier: string | null;
    orderShape: string | null;
    platformChannel: string | null;
    maxOrders: number;
    cutoffHoursAhead: number | null;
  }) {
    const now = new Date();
    const cutoffBefore =
      tpl.cutoffHoursAhead && tpl.cutoffHoursAhead > 0
        ? new Date(now.getTime() + tpl.cutoffHoursAhead * 3_600_000).toISOString()
        : undefined;

    // Select eligible ALLOCATED orders matching platformChannel/cutoff if specified
    const candidates = await this.prisma.outboundOrder.findMany({
      where: {
        warehouseId: tpl.warehouseId,
        status: 'ALLOCATED',
        ...(tpl.carrier ? { carrier: tpl.carrier } : {}),
        ...(tpl.platformChannel ? { platformChannel: tpl.platformChannel } : {}),
        ...(cutoffBefore ? { shipByDeadlineAt: { not: null, lte: new Date(cutoffBefore) } } : {}),
        waveOrders: { none: { wave: { status: { in: ACTIVE_WAVE_STATUSES } } } },
      },
      include: { items: { select: { requiredQty: true } } },
      orderBy: [{ shipByDeadlineAt: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      take: Math.max(1, tpl.maxOrders) * 2,
    });

    const filtered = candidates
      .filter((o) => {
        if (!tpl.orderShape || tpl.orderShape === 'ALL') return true;
        const isSingle = o.items.length === 1 && o.items[0].requiredQty === 1;
        return tpl.orderShape === 'SINGLE_ITEM' ? isSingle : !isSingle;
      })
      .slice(0, Math.max(1, tpl.maxOrders));

    await this.prisma.waveTemplate.update({
      where: { id: tpl.id },
      data: { lastRunAt: now },
    });

    if (filtered.length === 0) {
      return { templateId: tpl.id, templateName: tpl.name, createdWave: null, matchedOrders: 0 };
    }

    const wave = await this.create({
      warehouseId: tpl.warehouseId,
      orderIds: filtered.map((o) => o.id),
      strategy: (tpl.strategy as 'PICK_AND_PASS' | 'BATCH_SOW') || 'PICK_AND_PASS',
    });
    return {
      templateId: tpl.id,
      templateName: tpl.name,
      createdWave: { id: wave.id, waveNo: wave.waveNo, orderCount: wave.orderCount },
      matchedOrders: filtered.length,
    };
  }

  /**
   * Called by ScheduledJobsService (`wave.auto_dispatch`, every 10 minutes) to evaluate active templates.
   * Only triggers templates whose `scheduleCron` matches within the trailing 10-minute window in the
   * warehouse's IANA timezone AND whose `lastRunAt` has not already covered that trigger minute.
   */
  async runDueTemplates(now: Date = new Date()) {
    const templates = await this.prisma.waveTemplate.findMany({
      where: { isActive: true },
      include: { warehouse: { select: { timezone: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const results: Array<{
      templateId: string;
      templateName: string;
      matchedOrders: number;
      waveNo: string | null;
      skippedReason?: string;
    }> = [];
    let dueTemplates = 0;
    for (const tpl of templates) {
      const tz = (tpl as { warehouse?: { timezone?: string | null } }).warehouse?.timezone ?? 'UTC';
      const due = isWaveTemplateDue({
        scheduleCron: tpl.scheduleCron,
        lastRunAt: tpl.lastRunAt,
        timezone: tz,
        now,
        windowMinutes: 10,
      });
      if (!due) {
        results.push({
          templateId: tpl.id,
          templateName: tpl.name,
          matchedOrders: 0,
          waveNo: null,
          skippedReason: 'NOT_DUE',
        });
        continue;
      }
      dueTemplates += 1;
      const res = await this.executeTemplateInternal(tpl);
      results.push({
        templateId: res.templateId,
        templateName: res.templateName,
        matchedOrders: res.matchedOrders,
        waveNo: res.createdWave?.waveNo ?? null,
      });
    }
    return {
      evaluatedTemplates: templates.length,
      dueTemplates,
      skippedTemplates: templates.length - dueTemplates,
      wavesCreated: results.filter((r) => r.waveNo).length,
      results,
    };
  }
}
