import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { assertTransition, OUTBOUND_TRANSITIONS, statusLabel } from '../common/state-machine';
import { StaleStateException } from '../common/stale-state.exception';
import { OperationLogService } from '../common/operation-log.service';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import { assertWarehouseAccess, scopedWarehouseId } from '../common/warehouse-scope';
import { computeChargeableWeight, type UnitSystem } from '../billing-charges/dim-weight';
import { SerialsService } from '../serials/serials.service';
import { WarehouseConfigService } from '../warehouse-config/warehouse-config.service';
import { PackOutboundItemDto } from './dto/pack-outbound-item.dto';
import {
  CompletePackingDto,
  PackagingConsumptionItemDto,
  PackingParcelDto,
  PackingParcelItemDto,
} from './dto/complete-packing.dto';
import { BatchUpdateWeightDto, PackBySkuScanDto, UpdateOrderWeightDto } from './dto/phase1-outbound.dto';
import type { Actor } from '../users/users.service';

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const ACTIVE_INTERCEPT_STATUSES = ['REQUESTED', 'LOGISTICS_NOTIFIED', 'WAREHOUSE_HOLDING'];

@Injectable()
export class OutboundPackingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    @Optional() private readonly serials?: SerialsService,
    @Optional() private readonly warehouseConfig?: WarehouseConfigService,
  ) {}

  private async findOrThrow(id: string) {
    const order = await this.prisma.outboundOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('出库单不存在');
    assertWarehouseAccess(order.warehouseId);
    return order;
  }

  private async assertNoActiveIntercept(db: any, outboundOrderId: string) {
    if (typeof db?.orderIntercept?.findFirst !== 'function') return;
    const active = await db.orderIntercept.findFirst({
      where: { outboundOrderId, status: { in: ACTIVE_INTERCEPT_STATUSES } },
      select: { id: true, interceptNo: true, status: true },
    });
    if (active) {
      throw new BadRequestException(
        `出库单存在进行中的拦截单 ${active.interceptNo}（${active.status}），禁止继续作业或发货`,
      );
    }
  }

  async startPacking(id: string) {
    const order = await this.findOrThrow(id);
    await this.assertNoActiveIntercept(this.prisma, id);
    assertTransition(order.status, 'PACKING', OUTBOUND_TRANSITIONS, '出库单');

    const updated = await this.prisma.outboundOrder.update({
      where: { id },
      data: { status: 'PACKING', packingStartedAt: order.packingStartedAt ?? new Date() },
    });

    await this.opLog.log({
      entityType: 'OUTBOUND_ORDER', entityId: id, action: 'START_PACKING',
      beforeData: { status: order.status }, afterData: { status: 'PACKING' },
      description: `出库单 ${order.orderNo} 开始打包`,
    });

    return updated;
  }

  // ─── Action: Pack item (打包扫码) ──────────────────────────────────

  async pack(id: string, body: PackOutboundItemDto) {
    const qty = Number(body?.qty);
    if (!Number.isInteger(qty) || qty < 1) {
      throw new BadRequestException('打包数量必须为正整数');
    }

    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({
        where: { id },
        include: { items: { include: { product: true } } },
      });

      if (!order) throw new NotFoundException('出库单不存在');
      assertWarehouseAccess(order.warehouseId);
      await this.assertNoActiveIntercept(tx, id);

      if (order.status !== 'PACKING') {
        throw new StaleStateException(
          `出库单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, order.status)}」，无法打包扫码。请刷新页面。`,
        );
      }

      const item = order.items.find((i) => i.product.sku === body.sku);
      if (!item) throw new NotFoundException('订单中不存在该 SKU');

      if (item.packedQty + qty > item.requiredQty) {
        throw new BadRequestException('打包数量超出需求数量');
      }

      if (body.serialNos?.length && this.serials) {
        await this.serials.bindToOutboundOrderInTx(tx, id, body.serialNos, item.productId);
      }

      // PRD-402: Atomic CAS increment prevents lost-update races under concurrent pack scans.
      let nextPackedQty = item.packedQty + qty;
      if (typeof tx.outboundItem.updateMany === 'function') {
        const cas = await tx.outboundItem.updateMany({
          where: { id: item.id, packedQty: { lte: item.requiredQty - qty } },
          data: { packedQty: { increment: qty } },
        });
        if (cas.count === 0) {
          throw new StaleStateException('该 SKU 打包数量已被并发更新或超出需求，请刷新页面重试。');
        }
        const refreshed = await tx.outboundItem.findUnique?.({
          where: { id: item.id },
          select: { packedQty: true },
        });
        if (refreshed && typeof refreshed.packedQty === 'number') {
          nextPackedQty = refreshed.packedQty;
        }
      } else {
        const updatedItem = await tx.outboundItem.update({
          where: { id: item.id },
          data: { packedQty: nextPackedQty },
        });
        nextPackedQty = updatedItem.packedQty;
      }

      const cleanBoxNo = body.boxNo?.trim() || null;
      if (cleanBoxNo && typeof tx.box?.findFirst === 'function' && typeof tx.box?.create === 'function') {
        // Serialize concurrent pack calls targeting the same new boxNo so PostgreSQL never hits a
        // P2002 inside the outer transaction (which would abort it with 25P02), while also guarding
        // globally unique Box.boxNo against cross-order hijacking.
        if (typeof tx.$executeRaw === 'function') {
          const boxLockKey = `pack_box:${cleanBoxNo}`;
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${boxLockKey}))`;
        }
        const existingBox = await tx.box.findFirst({
          where: { boxNo: cleanBoxNo },
          select: { id: true, outboundOrderId: true },
        });
        if (existingBox) {
          if (existingBox.outboundOrderId !== order.id) {
            throw new ConflictException(`箱号「${cleanBoxNo}」已被其他单据占用，请更换箱号。`);
          }
          if (typeof tx.box.update === 'function') {
            await tx.box.update({
              where: { id: existingBox.id },
              data: { pieces: { increment: qty } },
            });
          }
        } else {
          try {
            await tx.box.create({
              data: {
                boxNo: cleanBoxNo,
                outboundOrderId: order.id,
                pieces: qty,
                status: 'PENDING',
                courier: order.carrier,
              },
            });
          } catch (err) {
            if (isUniqueViolation(err) && typeof tx.box.updateMany === 'function') {
              const inc = await tx.box.updateMany({
                where: { boxNo: cleanBoxNo, outboundOrderId: order.id },
                data: { pieces: { increment: qty } },
              });
              if (inc.count === 0) {
                throw new ConflictException(`箱号「${cleanBoxNo}」已被其他单据占用，请更换箱号。`);
              }
            } else {
              throw err;
            }
          }
        }
      }

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'PACK',
          beforeData: { sku: body.sku, packedQty: item.packedQty },
          afterData: { sku: body.sku, qty, packedQty: nextPackedQty, requiredQty: item.requiredQty, boxNo: cleanBoxNo },
          description: `出库单 ${order.orderNo} 打包 ${body.sku} × ${qty}（${nextPackedQty}/${item.requiredQty}）`,
        },
        tx,
      );

      return {
        orderId: order.id,
        orderNo: order.orderNo,
        sku: body.sku,
        packedQty: nextPackedQty,
        requiredQty: item.requiredQty,
        boxNo: cleanBoxNo,
        status: order.status,
      };
    });
  }

  // ─── Action: Complete Packing (打包完成) ────────────────────────────

  private validateParcel(p: Partial<PackingParcelDto>) {
    const weight = Number(p?.actualWeightKg);
    if (!Number.isFinite(weight) || weight <= 0) {
      throw new BadRequestException('请填写包裹实际重量（kg，大于 0）');
    }
    const dims = [p?.lengthCm, p?.widthCm, p?.heightCm].map((v) =>
      v === undefined || v === null ? null : Number(v),
    );
    const given = dims.filter((v): v is number => v !== null);
    if (given.length !== 0 && given.length !== 3) {
      throw new BadRequestException('长、宽、高需同时填写或同时留空');
    }
    if (given.some((v) => !Number.isFinite(v) || v <= 0)) {
      throw new BadRequestException('长、宽、高必须大于 0（cm）');
    }
    let pieces: number | undefined;
    if (p?.pieces !== undefined && p?.pieces !== null) {
      const n = Number(p.pieces);
      if (!Number.isInteger(n) || n < 1) {
        throw new BadRequestException('包裹件数必须为正整数');
      }
      pieces = n;
    }
    const [lengthCm, widthCm, heightCm] = dims;
    const trackingNo = p?.trackingNo?.trim() || null;
    const orderLabelId = p?.orderLabelId?.trim() || null;
    const items = Array.isArray(p?.items)
      ? p.items.filter((i) => i?.productId && Number.isInteger(Number(i.qty)) && Number(i.qty) > 0)
      : [];
    return { weight, lengthCm, widthCm, heightCm, pieces, trackingNo, orderLabelId, items };
  }

  async completePacking(id: string, body: CompletePackingDto) {
    let parcels: Array<{
      weight: number;
      lengthCm: number | null;
      widthCm: number | null;
      heightCm: number | null;
      pieces?: number;
      trackingNo?: string | null;
      orderLabelId?: string | null;
      items?: PackingParcelItemDto[];
    }>;

    if (body?.packages !== undefined) {
      if (!Array.isArray(body.packages) || body.packages.length === 0) {
        throw new BadRequestException('请至少填写 1 个包裹');
      }
      parcels = body.packages.map((p) => this.validateParcel(p));
    } else {
      parcels = [
        this.validateParcel({
          actualWeightKg: body?.actualWeightKg,
          lengthCm: body?.lengthCm,
          widthCm: body?.widthCm,
          heightCm: body?.heightCm,
        }),
      ];
    }

    // PRD-403: Server-side USB scale anti-cheat — reject manual under-weighing below locked scale reading.
    if (body?.scaleWeightKg !== undefined && body.scaleWeightKg !== null) {
      const lockedScaleKg = Number(body.scaleWeightKg);
      if (!Number.isFinite(lockedScaleKg) || lockedScaleKg <= 0) {
        throw new BadRequestException('电子秤锁定重量无效');
      }
      const submittedTotalKg = parcels.reduce((sum, p) => sum + p.weight, 0);
      if (submittedTotalKg < lockedScaleKg - 0.005) {
        throw new BadRequestException(
          `提交包裹总重 ${round3(submittedTotalKg)} kg 低于电子秤锁定实重 ${round3(lockedScaleKg)} kg，禁止手工改小重量`,
        );
      }
    }

    // The box number is the one thing here that can collide with another request.
    // The whole transaction is retried: a retry inside it would run on an aborted one.
    const packagingMaterials = body?.packagingMaterials ?? [];
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.completePackingOnce(id, parcels, packagingMaterials);
      } catch (e) {
        if (!isUniqueViolation(e) || attempt >= 5) throw e;
      }
    }
  }

  private completePackingOnce(
    id: string,
    parcels: Array<{
      weight: number;
      lengthCm: number | null;
      widthCm: number | null;
      heightCm: number | null;
      pieces?: number;
      trackingNo?: string | null;
      orderLabelId?: string | null;
      items?: PackingParcelItemDto[];
    }>,
    packagingMaterials: PackagingConsumptionItemDto[] = [],
  ) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({
        where: { id },
        include: {
          items: { include: { product: true } },
          customer: { select: { customDimDivisor: true } },
          warehouse: { select: { unitSystem: true } },
        },
      });
      if (!order) throw new NotFoundException('出库单不存在');
      assertWarehouseAccess(order.warehouseId);
      await this.assertNoActiveIntercept(tx, id);
      assertTransition(order.status, 'PACKED', OUTBOUND_TRANSITIONS, '出库单');

      const allPacked = order.items.every((i) => i.packedQty >= i.requiredQty);
      if (!allPacked) {
        throw new BadRequestException('尚有未打包完成的 SKU');
      }

      // Phase 2: Enforce full SN binding on every serialized SKU before sealing
      for (const item of order.items) {
        if (item.product?.hasSerialNumber) {
          const boundCount = await tx.productSerial.count({
            where: {
              outboundOrderId: id,
              productId: item.productId,
              status: 'BOUND_OUTBOUND',
            },
          });
          if (boundCount !== item.requiredQty) {
            throw new BadRequestException(
              `商品 ${item.product.sku} 开启了序列号全链路强控，需绑定 ${item.requiredQty} 个序列号后方可完成打包（当前已绑 ${boundCount} 个）`,
            );
          }
        }
      }

      // Phase 2: Atomically deduct selected packaging materials & create billable consumptions
      if (packagingMaterials.length > 0 && this.warehouseConfig) {
        for (const pm of packagingMaterials) {
          await this.warehouseConfig.consumePackagingInTx(tx, {
            materialId: pm.materialId,
            customerId: order.customerId,
            outboundOrderId: order.id,
            orderNo: order.orderNo,
            qty: pm.qty,
            billable: true,
          });
        }
      }

      // PRD-406: Use dim-weight.ts (Warehouse.unitSystem + Customer.customDimDivisor) instead of hardcoded 5000.
      const unitSystem: UnitSystem =
        String(order.warehouse?.unitSystem ?? 'METRIC').toUpperCase() === 'IMPERIAL'
          ? 'IMPERIAL'
          : 'METRIC';
      const customDimDivisor =
        order.customer?.customDimDivisor != null ? Number(order.customer.customDimDivisor) : null;

      const totalPackedPieces = order.items.reduce((s, i) => s + i.packedQty, 0);
      const isMulti = parcels.length > 1;
      const parcelCalcs = parcels.map((p) => {
        const dimRes = computeChargeableWeight({
          actualWeightKg: p.weight,
          lengthCm: p.lengthCm,
          widthCm: p.widthCm,
          heightCm: p.heightCm,
          dimDivisor: customDimDivisor,
          unitSystem,
        });
        const volWeight = p.lengthCm !== null ? dimRes.volumetricWeightKg : null;
        const chargeWeight = dimRes.chargeableWeightKg;
        return { ...p, volWeight, chargeWeight };
      });
      const totalActualWeight = round3(parcelCalcs.reduce((s, p) => s + p.weight, 0));
      const totalChargeWeight = round3(parcelCalcs.reduce((s, p) => s + p.chargeWeight, 0));

      // Conditional claim guard prevents concurrent double completePacking calls.
      // Single box keeps packageBillingWeight NULL (billing applies its own rule);
      // multi-box sets packageBillingWeight = sum of all boxes' chargeable weights.
      const claimed = await tx.outboundOrder.updateMany({
        where: { id, status: 'PACKING' },
        data: {
          status: 'PACKED',
          packedAt: new Date(),
          multiPackage: isMulti,
          packageActualWeight: totalActualWeight,
          ...(isMulti
            ? {
                packageLength: null,
                packageWidth: null,
                packageHeight: null,
                packageBillingWeight: totalChargeWeight,
              }
            : {
                packageBillingWeight: null,
                ...(parcelCalcs[0].lengthCm !== null
                  ? {
                      packageLength: parcelCalcs[0].lengthCm,
                      packageWidth: parcelCalcs[0].widthCm,
                      packageHeight: parcelCalcs[0].heightCm,
                    }
                  : { packageLength: null, packageWidth: null, packageHeight: null }),
              }),
        },
      });
      if (claimed.count === 0) {
        throw new StaleStateException('出库单当前状态已变更，无法重复完成打包。请刷新页面。');
      }

      // An order packed again after an exception replaces its earlier unshipped boxes,
      // auditing each replaced box before deletion so no CREATE log becomes orphaned.
      const staleBoxes = await tx.box.findMany({
        where: { outboundOrderId: id, status: { not: 'SIGNED_OUT' } },
      });
      if (staleBoxes.length > 0) {
        for (const sb of staleBoxes) {
          await this.opLog.log(
            {
              entityType: 'BOX',
              entityId: sb.id,
              action: 'REPLACE_DELETE',
              beforeData: {
                boxNo: sb.boxNo,
                status: sb.status,
                actualWeight: sb.actualWeight,
                chargeWeight: sb.chargeWeight,
              },
              afterData: {},
              description: `箱子 ${sb.boxNo} 因出库单 ${order.orderNo} 重新打包被替换删除`,
            },
            tx,
          );
        }
        await tx.box.deleteMany({
          where: { id: { in: staleBoxes.map((b) => b.id) } },
        });
      }

      const prefix = dailyPrefix('BOX');
      const last = await tx.box.findFirst({
        where: { boxNo: { startsWith: prefix } },
        orderBy: { boxNo: 'desc' },
        select: { boxNo: true },
      });
      let lastNo = last?.boxNo ?? null;
      const destination = [order.recipientCountry, order.recipientProvince].filter(Boolean).join('/') || null;
      const measuredAt = new Date();
      const createdBoxes: any[] = [];

      for (const p of parcelCalcs) {
        const boxNo = nextDocNo(prefix, lastNo);
        lastNo = boxNo;
        const boxItemsList = p.items ?? [];
        const derivedPieces =
          p.pieces ??
          (boxItemsList.length > 0
            ? boxItemsList.reduce((s, bi) => s + Number(bi.qty), 0)
            : isMulti
              ? 0
              : totalPackedPieces);
        const box = await tx.box.create({
          data: {
            boxNo,
            outboundOrderId: id,
            pieces: derivedPieces,
            length: p.lengthCm,
            width: p.widthCm,
            height: p.heightCm,
            actualWeight: p.weight,
            volWeight: p.volWeight,
            chargeWeight: p.chargeWeight,
            // Weighed at the packing bench, so it skips the measuring station.
            status: 'MEASURED',
            measuredAt,
            destination,
            courier: order.carrier,
            ...(p.trackingNo ? { trackingNo: p.trackingNo } : {}),
            ...(p.orderLabelId ? { orderLabelId: p.orderLabelId } : {}),
          },
        });
        if (boxItemsList.length > 0 && typeof (tx as any).boxItem?.createMany === 'function') {
          await (tx as any).boxItem.createMany({
            data: boxItemsList.map((bi) => ({
              boxId: box.id,
              outboundItemId: bi.outboundItemId ?? null,
              productId: bi.productId,
              qty: Number(bi.qty),
            })),
          });
        }
        await this.opLog.log(
          {
            entityType: 'BOX',
            entityId: box.id,
            action: 'CREATE',
            beforeData: {},
            afterData: {
              boxNo: box.boxNo,
              status: 'MEASURED',
              actualWeight: p.weight,
              chargeWeight: box.chargeWeight,
            },
            description: `箱子 ${box.boxNo} 创建于出库单 ${order.orderNo} 打包完成`,
          },
          tx,
        );
        createdBoxes.push(box);
      }

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER',
          entityId: id,
          action: 'COMPLETE_PACKING',
          beforeData: { status: order.status },
          afterData: {
            status: 'PACKED',
            boxCount: createdBoxes.length,
            boxNos: createdBoxes.map((b) => b.boxNo),
            actualWeightKg: totalActualWeight,
            billingWeightKg: isMulti ? totalChargeWeight : null,
            lengthCm: isMulti ? null : parcelCalcs[0].lengthCm,
            widthCm: isMulti ? null : parcelCalcs[0].widthCm,
            heightCm: isMulti ? null : parcelCalcs[0].heightCm,
          },
          description: `出库单 ${order.orderNo} 打包完成，共 ${createdBoxes.length} 箱，总重 ${totalActualWeight} kg`,
        },
        tx,
      );

      const updated = await tx.outboundOrder.findUniqueOrThrow({ where: { id } });
      return {
        ...updated,
        boxNo: createdBoxes[0].boxNo,
        boxNos: createdBoxes.map((b) => b.boxNo),
        boxes: createdBoxes,
      };
    });
  }


  async updateWeight(id: string, dto: UpdateOrderWeightDto, actor?: Actor) {
    const order = await this.findOrThrow(id);
    if (order.status === 'CANCELLED') {
      throw new BadRequestException('已取消订单不可修改重量');
    }

    const actual = Number(dto.actualWeightKg);
    const volWeight =
      dto.lengthCm && dto.widthCm && dto.heightCm
        ? Number(((dto.lengthCm * dto.widthCm * dto.heightCm) / 5000).toFixed(3))
        : 0;
    const billing =
      dto.billingWeightKg !== undefined
        ? Number(dto.billingWeightKg)
        : Number(Math.max(actual, volWeight).toFixed(3));

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.outboundOrder.update({
        where: { id },
        data: {
          packageActualWeight: actual,
          packageBillingWeight: billing,
          ...(dto.lengthCm !== undefined ? { packageLength: dto.lengthCm } : {}),
          ...(dto.widthCm !== undefined ? { packageWidth: dto.widthCm } : {}),
          ...(dto.heightCm !== undefined ? { packageHeight: dto.heightCm } : {}),
        },
      });
      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER',
          entityId: id,
          action: 'UPDATE_WEIGHT',
          beforeData: {
            packageActualWeight: order.packageActualWeight,
            packageBillingWeight: order.packageBillingWeight,
          },
          afterData: {
            packageActualWeight: actual,
            packageBillingWeight: billing,
            reason: dto.reason ?? null,
          },
          description: `更改签出重 ${order.orderNo}：实重 ${actual}kg / 计费重 ${billing}kg`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }

  async batchUpdateWeight(dto: BatchUpdateWeightDto, actor?: Actor) {
    const results: Array<{
      ref: string;
      orderId?: string;
      orderNo?: string;
      status: 'UPDATED' | 'NOT_FOUND' | 'FAILED';
      error?: string;
    }> = [];

    for (const row of dto.rows) {
      const ref = row.orderNo || row.trackingNo || row.orderId || '';
      try {
        const order = row.orderId
          ? await this.prisma.outboundOrder.findUnique({ where: { id: row.orderId } })
          : row.orderNo
            ? await this.prisma.outboundOrder.findUnique({ where: { orderNo: row.orderNo.trim() } })
            : row.trackingNo
              ? await this.prisma.outboundOrder.findFirst({ where: { trackingNo: row.trackingNo.trim() } })
              : null;

        if (!order) {
          results.push({ ref, status: 'NOT_FOUND', error: '订单不存在' });
          continue;
        }
        await this.updateWeight(
          order.id,
          {
            actualWeightKg: row.actualWeightKg,
            billingWeightKg: row.billingWeightKg,
            reason: dto.reason,
          },
          actor,
        );
        results.push({ ref, orderId: order.id, orderNo: order.orderNo, status: 'UPDATED' });
      } catch (err) {
        results.push({
          ref,
          status: 'FAILED',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      total: results.length,
      updatedCount: results.filter((r) => r.status === 'UPDATED').length,
      results,
    };
  }

  async packBySkuQueue(sku?: string) {
    const wh = scopedWarehouseId();
    const orders = await this.prisma.outboundOrder.findMany({
      where: {
        status: { in: ['PICKED', 'PACKING'] },
        ...(wh ? { warehouseId: wh } : {}),
      },
      orderBy: { createdAt: 'asc' },
      take: 200,
      include: {
        customer: { select: { code: true, name: true } },
        items: { include: { product: { select: { id: true, sku: true, barcode: true, name: true, weight: true } } } },
      },
    });

    const q = sku?.trim().toLowerCase();
    const singleSkuOrders = orders.filter((o) => {
      if (o.items.length !== 1) return false;
      if (!q) return true;
      const p = o.items[0].product;
      return (
        p.sku.toLowerCase() === q ||
        (p.barcode && p.barcode.toLowerCase() === q)
      );
    });

    return singleSkuOrders.map((o) => {
      const rawWeight = o.items[0].product.weight;
      const parsedWeight =
        rawWeight !== null && rawWeight !== undefined ? Number(rawWeight) : null;
      const unitWeightKg =
        parsedWeight !== null && Number.isFinite(parsedWeight) && parsedWeight > 0
          ? parsedWeight
          : null;
      return {
        orderId: o.id,
        orderNo: o.orderNo,
        warehouseId: o.warehouseId,
        status: o.status,
        customerName: o.customer?.name ?? '',
        carrier: o.carrier,
        trackingNo: o.trackingNo,
        sku: o.items[0].product.sku,
        barcode: o.items[0].product.barcode,
        productName: o.items[0].product.name,
        requiredQty: o.items[0].requiredQty,
        packedQty: o.items[0].packedQty,
        unitWeightKg,
      };
    });
  }

  async packBySkuScan(dto: PackBySkuScanDto, actor?: Actor) {
    const code = dto.skuOrBarcode.trim();
    const queue = await this.packBySkuQueue(code);
    if (queue.length === 0) {
      throw new NotFoundException(`暂无匹配 SKU/条码「${code}」的待打包单品订单`);
    }

    // Never fabricate a fallback weight (0.5kg / 0.1kg) — billing depends on actual weight.
    const explicitWeight =
      dto.weightKg !== undefined && dto.weightKg !== null ? Number(dto.weightKg) : null;
    if (explicitWeight !== null && (!Number.isFinite(explicitWeight) || explicitWeight <= 0)) {
      throw new BadRequestException('包裹实重（weightKg）必须大于 0');
    }

    // PRD-403: Server-side USB scale anti-cheat — reject null bypass or manual under-weighing.
    if (dto.scaleWeightKg !== undefined && dto.scaleWeightKg !== null) {
      const lockedScaleKg = Number(dto.scaleWeightKg);
      if (!Number.isFinite(lockedScaleKg) || lockedScaleKg <= 0) {
        throw new BadRequestException('电子秤锁定重量无效');
      }
      if (explicitWeight === null || explicitWeight < lockedScaleKg - 0.005) {
        throw new BadRequestException(
          `电子秤已锁定实重 ${round3(lockedScaleKg)} kg，禁止清空或手工改小包裹重量`,
        );
      }
    }

    // PRD-402: Claim candidate orders with FOR UPDATE SKIP LOCKED / CAS so parallel
    // packing stations scanning the same SKU advance cleanly to distinct orders.
    let completed: any = null;
    let claimedTarget: (typeof queue)[number] | null = null;
    for (const target of queue) {
      const resolvedWeight =
        explicitWeight !== null
          ? round3(explicitWeight)
          : target.unitWeightKg !== null
            ? round3(target.unitWeightKg * target.requiredQty)
            : null;
      if (resolvedWeight === null || !Number.isFinite(resolvedWeight) || resolvedWeight <= 0) {
        throw new BadRequestException(
          `SKU ${target.sku} 未维护有效单件重量，请称重并录入实际重量（weightKg）后再打包`,
        );
      }

      for (let attempt = 1; ; attempt++) {
        try {
          completed = await this.prisma.$transaction(async (tx) => {
            if (typeof tx.$queryRaw === 'function') {
              const locked = await tx.$queryRaw<Array<{ id: string }>>`
                SELECT "id" FROM "OutboundOrder"
                WHERE "id" = ${target.orderId}
                  AND "status" IN ('PICKED', 'PACKING')
                FOR UPDATE SKIP LOCKED
              `;
              if (locked.length === 0) return null;
            }

            const order = await tx.outboundOrder.findUnique({
              where: { id: target.orderId },
              include: { items: { include: { product: true } } },
            });
            if (!order) return null;
            assertWarehouseAccess(order.warehouseId);
            await this.assertNoActiveIntercept(tx, order.id);

            if (order.status === 'PICKED') {
              assertTransition(order.status, 'PACKING', OUTBOUND_TRANSITIONS, '出库单');
              assertTransition('PACKING', 'PACKED', OUTBOUND_TRANSITIONS, '出库单');
            } else if (order.status === 'PACKING') {
              assertTransition(order.status, 'PACKED', OUTBOUND_TRANSITIONS, '出库单');
            } else {
              return null;
            }

            if (order.items.length !== 1) {
              throw new BadRequestException('按 SKU 极速打包仅支持单品订单');
            }
            const item = order.items[0];
            if (item.product?.hasSerialNumber) {
              throw new BadRequestException(
                `商品 ${item.product.sku} 开启了序列号强控，请使用标准打包台逐件扫码绑定序列号`,
              );
            }

            const now = new Date();
            const claimed = await tx.outboundOrder.updateMany({
              where: { id: order.id, status: { in: ['PICKED', 'PACKING'] } },
              data: {
                status: 'PACKED',
                packingStartedAt: order.packingStartedAt ?? now,
                packedAt: now,
                multiPackage: false,
                packageActualWeight: resolvedWeight,
                packageBillingWeight: null,
                packageLength: null,
                packageWidth: null,
                packageHeight: null,
              },
            });
            if (claimed.count === 0) {
              return null;
            }

            await tx.outboundItem.update({
              where: { id: item.id },
              data: { packedQty: item.requiredQty },
            });

            const staleBoxes = await tx.box.findMany({
              where: { outboundOrderId: order.id, status: { not: 'SIGNED_OUT' } },
            });
            if (staleBoxes.length > 0) {
              await tx.box.deleteMany({
                where: { id: { in: staleBoxes.map((b) => b.id) } },
              });
            }

            const prefix = dailyPrefix('BOX');
            const last = await tx.box.findFirst({
              where: { boxNo: { startsWith: prefix } },
              orderBy: { boxNo: 'desc' },
              select: { boxNo: true },
            });
            const boxNo = nextDocNo(prefix, last?.boxNo ?? null);
            const destination =
              [order.recipientCountry, order.recipientProvince].filter(Boolean).join('/') || null;
            const box = await tx.box.create({
              data: {
                boxNo,
                outboundOrderId: order.id,
                pieces: item.requiredQty,
                actualWeight: resolvedWeight,
                volWeight: null,
                chargeWeight: resolvedWeight,
                status: 'MEASURED',
                measuredAt: now,
                destination,
                courier: order.carrier,
              },
            });

            await this.opLog.log(
              {
                entityType: 'BOX',
                entityId: box.id,
                action: 'CREATE',
                beforeData: {},
                afterData: {
                  boxNo: box.boxNo,
                  status: 'MEASURED',
                  actualWeight: resolvedWeight,
                  chargeWeight: resolvedWeight,
                },
                description: `箱子 ${box.boxNo} 创建于出库单 ${order.orderNo} 极速打包完成`,
                operatorId: actor?.sub,
              },
              tx,
            );

            await this.opLog.log(
              {
                entityType: 'OUTBOUND_ORDER',
                entityId: order.id,
                action: 'PACK_BY_SKU',
                beforeData: { status: order.status },
                afterData: {
                  status: 'PACKED',
                  sku: target.sku,
                  qty: item.requiredQty,
                  actualWeight: resolvedWeight,
                  boxNo: box.boxNo,
                },
                description: `按SKU极速打包完成 ${order.orderNo}（${target.sku} × ${item.requiredQty}，实重 ${resolvedWeight} kg）`,
                operatorId: actor?.sub,
              },
              tx,
            );

            const updated = await tx.outboundOrder.findUniqueOrThrow({ where: { id: order.id } });
            return {
              ...updated,
              boxNo: box.boxNo,
              boxNos: [box.boxNo],
              boxes: [box],
            };
          });
          if (completed) claimedTarget = target;
          break;
        } catch (e) {
          if (!isUniqueViolation(e) || attempt >= 5) throw e;
        }
      }
      if (claimedTarget) break;
    }

    if (!completed || !claimedTarget) {
      throw new StaleStateException('该 SKU 队列中的待打包订单已被其他工位领走，请刷新队列。');
    }

    return {
      orderId: claimedTarget.orderId,
      orderNo: claimedTarget.orderNo,
      warehouseId: completed?.warehouseId ?? claimedTarget.warehouseId ?? null,
      sku: claimedTarget.sku,
      packedQty: claimedTarget.requiredQty,
      remainingInQueue: Math.max(0, queue.length - 1),
      order: completed,
    };
  }
}
