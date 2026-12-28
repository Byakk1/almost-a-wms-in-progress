import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { assertTransition, OUTBOUND_TRANSITIONS } from '../common/state-machine';
import { StaleStateException } from '../common/stale-state.exception';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import { releaseOrderAllocations } from '../common/return-to-stock.util';
import { releaseOrderFundsHoldInTx } from '../common/wallet-hold.util';
import type { Actor } from '../users/users.service';
import type { MergeOutboundOrdersDto, SplitOutboundOrderDto } from './dto/split-merge-cartonization.dto';

/**
 * PRD-406 Guardrail #1: Split & Merge are STRICTLY limited to pre-pick states.
 * Orders in WAVE_ASSIGNED / PICKING / PICKED / PACKING / PACKED / SHIPPED / SIGNED
 * are forbidden from splitting or merging so OutboundAllocation & frozenQty never drift.
 */
export const SAFE_SPLIT_MERGE_STATUSES = new Set([
  'PENDING',
  'ON_HOLD_FUNDS',
  'ON_HOLD_PRICING',
  'ALLOCATED',
]);

const ACTIVE_INTERCEPT_STATUSES = ['REQUESTED', 'LOGISTICS_NOTIFIED', 'WAREHOUSE_HOLDING'];

function normalizeText(v?: string | null): string {
  return String(v ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function buildMergeAddressKey(order: {
  customerId: string;
  warehouseId: string;
  recipientName?: string | null;
  recipientAddress1?: string | null;
  recipientZip?: string | null;
  recipientCountry?: string | null;
  carrier?: string | null;
}): string {
  return [
    order.customerId,
    order.warehouseId,
    normalizeText(order.recipientName),
    normalizeText(order.recipientAddress1),
    normalizeText(order.recipientZip),
    normalizeText(order.recipientCountry),
    normalizeText(order.carrier),
  ].join('|');
}

@Injectable()
export class OutboundSplitMergeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly invTx: InventoryTransactionService,
  ) {}

  private async assertNoActiveIntercept(tx: any, outboundOrderId: string) {
    if (typeof tx?.orderIntercept?.findFirst !== 'function') return;
    const active = await tx.orderIntercept.findFirst({
      where: { outboundOrderId, status: { in: ACTIVE_INTERCEPT_STATUSES } },
      select: { interceptNo: true, status: true },
    });
    if (active) {
      throw new BadRequestException(
        `出库单存在进行中的拦截单 ${active.interceptNo}（${active.status}），禁止拆合单`,
      );
    }
  }

  /**
   * PRD-406: Split an outbound order into 2+ child orders in a single locked transaction.
   * - `PARTIAL_STOCK`: Splits in-stock items (Child -S1) vs backorder items (Child -S2) using live QUALIFIED stock.
   * - `MANUAL`: Splits per caller-supplied groups (including cross-warehouse splits) with exact SKU qty conservation.
   * - If source order is `ALLOCATED`, releases its `OutboundAllocation` / `frozenQty` & prepaid funds hold first.
   */
  async splitOrder(orderId: string, dto: SplitOutboundOrderDto, actor?: Actor) {
    return this.prisma.$transaction(async (tx) => {
      if (typeof tx.$executeRaw === 'function') {
        await tx.$executeRaw`SELECT "id" FROM "OutboundOrder" WHERE "id" = ${orderId} FOR UPDATE`;
      }

      const order = await tx.outboundOrder.findUnique({
        where: { id: orderId },
        include: { items: { include: { product: { select: { id: true, sku: true, name: true } } } } },
      });
      if (!order) throw new NotFoundException('出库单不存在');
      assertWarehouseAccess(order.warehouseId);
      await this.assertNoActiveIntercept(tx, order.id);

      if (!SAFE_SPLIT_MERGE_STATUSES.has(order.status)) {
        throw new StaleStateException(
          `出库单当前状态为「${order.status}」，仅待处理/待扣款/已分配（未入波次/未拣货）订单允许拆单`,
        );
      }
      assertTransition(order.status, 'CANCELLED', OUTBOUND_TRANSITIONS, '出库单');

      if (!order.items || order.items.length === 0) {
        throw new BadRequestException('出库单无商品明细，无法拆单');
      }

      // Guardrail #1: Release allocations & prepaid funds hold atomically BEFORE checking stock or splitting.
      let releasedSummary: { unfrozenQty: number; releasedFunds: number } = {
        unfrozenQty: 0,
        releasedFunds: 0,
      };
      if (order.status === 'ALLOCATED') {
        const rel = await releaseOrderAllocations(tx, this.invTx, this.opLog, {
          order: {
            id: order.id,
            orderNo: order.orderNo,
            warehouseId: order.warehouseId,
            status: order.status,
          },
          refType: 'OUTBOUND_ORDER',
          refId: order.id,
          refNo: order.orderNo,
          unfreezeReason: `拆单释放原预占 (${order.orderNo})`,
          returnReason: `拆单退回原预占 (${order.orderNo})`,
          operatorId: actor?.sub,
        });
        const fundRel = await releaseOrderFundsHoldInTx(tx, this.opLog, {
          orderId: order.id,
          orderNo: order.orderNo,
          customerId: order.customerId,
          reason: `拆单释放原预冻结 (${order.orderNo})`,
          operatorId: actor?.sub,
        });
        releasedSummary = {
          unfrozenQty: rel.unfrozenQty,
          releasedFunds: fundRel,
        };
      }

      // Build target child groups
      const sourceQtyByProduct = new Map<string, number>();
      const sourceItemMeta = new Map<string, { declaredValue: any; currency: string | null }>();
      for (const it of order.items) {
        sourceQtyByProduct.set(it.productId, (sourceQtyByProduct.get(it.productId) ?? 0) + it.requiredQty);
        if (!sourceItemMeta.has(it.productId)) {
          sourceItemMeta.set(it.productId, {
            declaredValue: it.declaredValue ?? null,
            currency: it.currency ?? null,
          });
        }
      }

      let resolvedGroups: Array<{
        warehouseId: string;
        remark: string | null;
        items: Array<{ productId: string; qty: number }>;
      }> = [];

      if (dto.mode === 'PARTIAL_STOCK') {
        const productIds = [...sourceQtyByProduct.keys()];
        const invRows = await tx.inventory.findMany({
          where: {
            warehouseId: order.warehouseId,
            customerId: order.customerId,
            productId: { in: productIds },
            inventoryStatus: 'QUALIFIED',
            availableQty: { gt: 0 },
          },
          select: { productId: true, availableQty: true },
        });
        const availByProduct = new Map<string, number>();
        for (const r of invRows) {
          availByProduct.set(r.productId, (availByProduct.get(r.productId) ?? 0) + r.availableQty);
        }

        const inStockItems: Array<{ productId: string; qty: number }> = [];
        const backorderItems: Array<{ productId: string; qty: number }> = [];
        for (const [productId, reqQty] of sourceQtyByProduct.entries()) {
          const avail = availByProduct.get(productId) ?? 0;
          const fulfillable = Math.min(reqQty, avail);
          const shortage = reqQty - fulfillable;
          if (fulfillable > 0) inStockItems.push({ productId, qty: fulfillable });
          if (shortage > 0) backorderItems.push({ productId, qty: shortage });
        }

        if (inStockItems.length === 0) {
          throw new BadRequestException('当前仓库所有 SKU 均无可用库存，无法按现货拆分');
        }
        if (backorderItems.length === 0) {
          throw new BadRequestException('当前订单全部 SKU 库存充足，无需拆分缺货子单');
        }

        resolvedGroups = [
          {
            warehouseId: order.warehouseId,
            remark: `[现货子单] 拆自 ${order.orderNo}${dto.reason ? ` · ${dto.reason}` : ''}`,
            items: inStockItems,
          },
          {
            warehouseId: order.warehouseId,
            remark: `[缺货待补子单 BACKORDER] 拆自 ${order.orderNo}${dto.reason ? ` · ${dto.reason}` : ''}`,
            items: backorderItems,
          },
        ];
      } else {
        if (!dto.groups || dto.groups.length < 2) {
          throw new BadRequestException('手动拆单至少需要提供 2 个有效子单分组');
        }
        const sumByProduct = new Map<string, number>();
        for (const g of dto.groups) {
          const targetWh = g.warehouseId?.trim() || order.warehouseId;
          assertWarehouseAccess(targetWh);
          if (!g.items || g.items.length === 0) {
            throw new BadRequestException('拆单分组不能为空');
          }
          const mergedGroupItems = new Map<string, number>();
          for (const gi of g.items) {
            if (!sourceQtyByProduct.has(gi.productId)) {
              throw new BadRequestException(`商品 ${gi.productId} 不属于原出库单 ${order.orderNo}`);
            }
            if (!Number.isInteger(gi.qty) || gi.qty <= 0) {
              throw new BadRequestException('拆单数量必须为正整数');
            }
            mergedGroupItems.set(gi.productId, (mergedGroupItems.get(gi.productId) ?? 0) + gi.qty);
            sumByProduct.set(gi.productId, (sumByProduct.get(gi.productId) ?? 0) + gi.qty);
          }
          resolvedGroups.push({
            warehouseId: targetWh,
            remark: g.remark?.trim() || `拆自 ${order.orderNo}${dto.reason ? ` · ${dto.reason}` : ''}`,
            items: [...mergedGroupItems.entries()].map(([productId, qty]) => ({ productId, qty })),
          });
        }

        // Strict conservation check: every SKU in source must equal exact sum across children
        for (const [productId, expectedQty] of sourceQtyByProduct.entries()) {
          const actualQty = sumByProduct.get(productId) ?? 0;
          if (actualQty !== expectedQty) {
            throw new BadRequestException(
              `拆单数量不守恒：商品 ${productId} 原单需求 ${expectedQty} 件，子单合计 ${actualQty} 件`,
            );
          }
        }
      }

      // Atomically claim parent order -> CANCELLED
      const now = new Date();
      const claimed = await tx.outboundOrder.updateMany({
        where: { id: order.id, status: order.status },
        data: {
          status: 'CANCELLED',
          cancelledAt: now,
          cancelResult: `SPLIT_INTO_${resolvedGroups.length}_CHILDREN`,
        },
      });
      if (claimed.count === 0) {
        throw new StaleStateException('出库单状态已被并发变更，拆单失败，请刷新重试');
      }

      // Create child orders in PENDING status.
      // Always preserve/seed sourceChannelOrderIds with the same shape as mergeOrders()
      // so PRD-405 partial/multi-order shipment pushback can resolve the original channel order.
      const inheritedSourceChannelOrderIds =
        Array.isArray(order.sourceChannelOrderIds) && order.sourceChannelOrderIds.length > 0
          ? order.sourceChannelOrderIds
          : [
              {
                orderId: order.id,
                orderNo: order.orderNo,
                customerRef: order.customerRef ?? null,
                platformRef: order.platformRef ?? null,
                platformChannel: order.platformChannel ?? null,
              },
            ];

      const children: any[] = [];
      for (let idx = 0; idx < resolvedGroups.length; idx++) {
        const g = resolvedGroups[idx];
        const splitIndex = idx + 1;
        const childOrderNo = `${order.orderNo}-S${splitIndex}`;
        const child = await tx.outboundOrder.create({
          data: {
            orderNo: childOrderNo,
            customerRef: order.customerRef ? `${order.customerRef}-S${splitIndex}` : null,
            customerId: order.customerId,
            warehouseId: g.warehouseId,
            status: 'PENDING',
            carrier: order.carrier,
            serviceName: order.serviceName,
            platformCode: order.platformCode,
            platformRef: order.platformRef,
            orderSource: order.orderSource,
            platformChannel: order.platformChannel,
            shipperId: order.shipperId,
            shipperNameZh: order.shipperNameZh,
            shipperNameEn: order.shipperNameEn,
            shipByDeadlineAt: order.shipByDeadlineAt,
            recipientName: order.recipientName,
            recipientCompany: order.recipientCompany,
            recipientPhone: order.recipientPhone,
            recipientEmail: order.recipientEmail,
            recipientZip: order.recipientZip,
            recipientCountry: order.recipientCountry,
            recipientProvince: order.recipientProvince,
            recipientCity: order.recipientCity,
            recipientDistrict: order.recipientDistrict,
            recipientAddress1: order.recipientAddress1,
            recipientAddress2: order.recipientAddress2,
            recipientAddress3: order.recipientAddress3,
            shipToCode: order.shipToCode,
            addressType: order.addressType,
            remark: g.remark,
            parentOrderId: order.id,
            splitIndex,
            sourceChannelOrderIds: inheritedSourceChannelOrderIds as any,
            items: {
              create: g.items.map((gi) => {
                const meta = sourceItemMeta.get(gi.productId);
                return {
                  productId: gi.productId,
                  requiredQty: gi.qty,
                  declaredValue: meta?.declaredValue ?? null,
                  currency: meta?.currency ?? null,
                };
              }),
            },
          },
          include: { items: true },
        });
        children.push(child);
      }

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER',
          entityId: order.id,
          action: 'SPLIT_ORDER',
          beforeData: { status: order.status, orderNo: order.orderNo },
          afterData: {
            status: 'CANCELLED',
            mode: dto.mode,
            childOrderIds: children.map((c) => c.id),
            childOrderNos: children.map((c) => c.orderNo),
            ...releasedSummary,
          },
          description: `出库单 ${order.orderNo} 拆分为 ${children.length} 个子单（${children.map((c) => c.orderNo).join(', ')}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return {
        parentOrderId: order.id,
        parentOrderNo: order.orderNo,
        mode: dto.mode,
        released: releasedSummary,
        children,
      };
    });
  }

  /**
   * Auto-detect mergeable PENDING orders matching (customerId, warehouseId, recipientName,
   * recipientAddress1, recipientZip, recipientCountry, carrier).
   */
  async findMergeCandidates(requestedWarehouseId?: string) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const targetWh = scope ?? requestedWarehouseId?.trim() ?? undefined;

    const orders = await this.prisma.outboundOrder.findMany({
      where: {
        ...(targetWh ? { warehouseId: targetWh } : {}),
        status: 'PENDING',
        recipientAddress1: { not: null },
        recipientName: { not: null },
      },
      include: {
        customer: { select: { id: true, code: true, name: true } },
        warehouse: { select: { id: true, code: true, name: true } },
        items: { select: { productId: true, requiredQty: true } },
      },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });

    const groups = new Map<string, typeof orders>();
    for (const o of orders) {
      if (!normalizeText(o.recipientName) || !normalizeText(o.recipientAddress1)) continue;
      const key = buildMergeAddressKey(o);
      const list = groups.get(key) ?? [];
      list.push(o);
      groups.set(key, list);
    }

    return [...groups.entries()]
      .filter(([, list]) => list.length >= 2)
      .map(([mergeKey, list]) => {
        const first = list[0];
        return {
          mergeKey,
          customerId: first.customerId,
          customerCode: first.customer?.code ?? '',
          customerName: first.customer?.name ?? '',
          warehouseId: first.warehouseId,
          warehouseCode: first.warehouse?.code ?? '',
          recipientName: first.recipientName,
          recipientAddress1: first.recipientAddress1,
          recipientCity: first.recipientCity,
          recipientProvince: first.recipientProvince,
          recipientZip: first.recipientZip,
          recipientCountry: first.recipientCountry,
          carrier: first.carrier,
          orderCount: list.length,
          totalPieces: list.reduce(
            (s, o) => s + o.items.reduce((is, it) => is + it.requiredQty, 0),
            0,
          ),
          orders: list.map((o) => ({
            id: o.id,
            orderNo: o.orderNo,
            customerRef: o.customerRef,
            status: o.status,
            itemCount: o.items.length,
            totalQty: o.items.reduce((s, it) => s + it.requiredQty, 0),
            createdAt: o.createdAt,
          })),
        };
      });
  }

  /**
   * PRD-406: Merge 2+ pre-pick outbound orders into a single consolidated order inside one locked TX.
   * Preserves `sourceChannelOrderIds[]` so tracking pushes back to every original storefront order.
   */
  async mergeOrders(dto: MergeOutboundOrdersDto, actor?: Actor) {
    const uniqueIds = [...new Set(dto.orderIds.map((s) => s.trim()).filter(Boolean))].sort();
    if (uniqueIds.length < 2) {
      throw new BadRequestException('合单至少需要 2 张不同的出库单');
    }

    return this.prisma.$transaction(async (tx) => {
      // Deterministic lock ordering (ORDER BY id ASC) eliminates deadlock across concurrent merges
      if (typeof tx.$executeRaw === 'function') {
        for (const oid of uniqueIds) {
          await tx.$executeRaw`SELECT "id" FROM "OutboundOrder" WHERE "id" = ${oid} FOR UPDATE`;
        }
      }

      const orders = await tx.outboundOrder.findMany({
        where: { id: { in: uniqueIds } },
        include: { items: true },
        orderBy: { createdAt: 'asc' },
      });
      if (orders.length !== uniqueIds.length) {
        throw new NotFoundException('部分待合单的出库单不存在');
      }

      const primary = orders[0];
      assertWarehouseAccess(primary.warehouseId);

      for (const o of orders) {
        assertWarehouseAccess(o.warehouseId);
        await this.assertNoActiveIntercept(tx, o.id);
        if (!SAFE_SPLIT_MERGE_STATUSES.has(o.status)) {
          throw new StaleStateException(
            `出库单 ${o.orderNo} 当前状态为「${o.status}」，仅待处理/已分配（未入波次/未拣货）订单允许合单`,
          );
        }
        assertTransition(o.status, 'CANCELLED', OUTBOUND_TRANSITIONS, '出库单');
        if (o.customerId !== primary.customerId) {
          throw new BadRequestException('不同客户的出库单禁止合并');
        }
        if (o.warehouseId !== primary.warehouseId) {
          throw new BadRequestException('不同仓库的出库单禁止合并');
        }
        if (!dto.allowDifferentAddress) {
          const sameRecipient =
            normalizeText(o.recipientName) === normalizeText(primary.recipientName) &&
            normalizeText(o.recipientAddress1) === normalizeText(primary.recipientAddress1) &&
            normalizeText(o.recipientZip) === normalizeText(primary.recipientZip);
          if (!sameRecipient) {
            throw new BadRequestException(
              `出库单 ${o.orderNo} 与 ${primary.orderNo} 收件人/地址/邮编不一致，禁止自动合单`,
            );
          }
        }
      }

      // Guardrail #1: Release allocations & prepaid holds on any ALLOCATED source orders
      let totalUnfrozen = 0;
      let totalReleasedFunds = 0;
      for (const o of orders) {
        if (o.status === 'ALLOCATED') {
          const rel = await releaseOrderAllocations(tx, this.invTx, this.opLog, {
            order: { id: o.id, orderNo: o.orderNo, warehouseId: o.warehouseId, status: o.status },
            refType: 'OUTBOUND_ORDER',
            refId: o.id,
            refNo: o.orderNo,
            unfreezeReason: `合单释放原预占 (${o.orderNo})`,
            returnReason: `合单退回原预占 (${o.orderNo})`,
            operatorId: actor?.sub,
          });
          const fundRel = await releaseOrderFundsHoldInTx(tx, this.opLog, {
            orderId: o.id,
            orderNo: o.orderNo,
            customerId: o.customerId,
            reason: `合单释放原预冻结 (${o.orderNo})`,
            operatorId: actor?.sub,
          });
          totalUnfrozen += rel.unfrozenQty;
          totalReleasedFunds += fundRel;
        }
      }

      // Combine items with exact SKU quantity conservation
      const combinedByProduct = new Map<
        string,
        { qty: number; declaredValue: any; currency: string | null }
      >();
      const sourceChannelRefs: Array<{
        orderId: string;
        orderNo: string;
        customerRef: string | null;
        platformRef: string | null;
        platformChannel: string | null;
      }> = [];

      for (const o of orders) {
        if (Array.isArray(o.sourceChannelOrderIds) && o.sourceChannelOrderIds.length > 0) {
          sourceChannelRefs.push(...(o.sourceChannelOrderIds as any[]));
        } else {
          sourceChannelRefs.push({
            orderId: o.id,
            orderNo: o.orderNo,
            customerRef: o.customerRef ?? null,
            platformRef: o.platformRef ?? null,
            platformChannel: o.platformChannel ?? null,
          });
        }
        for (const it of o.items) {
          const prev = combinedByProduct.get(it.productId);
          if (prev) {
            prev.qty += it.requiredQty;
          } else {
            combinedByProduct.set(it.productId, {
              qty: it.requiredQty,
              declaredValue: it.declaredValue ?? null,
              currency: it.currency ?? null,
            });
          }
        }
      }

      // Generate merged order number under a transaction-scoped advisory lock
      // so concurrent merges on the same day never collide on OutboundOrder_orderNo_key.
      const prefix = dailyPrefix('OBM');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'docno:' + prefix}))`;
      const last = await tx.outboundOrder.findFirst({
        where: { orderNo: { startsWith: prefix } },
        orderBy: { orderNo: 'desc' },
        select: { orderNo: true },
      });
      const mergedOrderNo = nextDocNo(prefix, last?.orderNo ?? null);

      const mergedRefs = orders.map((o) => o.customerRef).filter(Boolean).join('+').slice(0, 120) || null;
      const earliestDeadline = orders
        .map((o) => o.shipByDeadlineAt)
        .filter((d): d is Date => d instanceof Date)
        .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;

      const mergedOrder = await tx.outboundOrder.create({
        data: {
          orderNo: mergedOrderNo,
          customerRef: mergedRefs,
          customerId: primary.customerId,
          warehouseId: primary.warehouseId,
          status: 'PENDING',
          carrier: dto.carrier?.trim() || primary.carrier,
          serviceName: primary.serviceName,
          platformCode: primary.platformCode,
          platformRef: primary.platformRef,
          orderSource: primary.orderSource,
          platformChannel: primary.platformChannel,
          shipperId: primary.shipperId,
          shipperNameZh: primary.shipperNameZh,
          shipperNameEn: primary.shipperNameEn,
          shipByDeadlineAt: earliestDeadline,
          recipientName: primary.recipientName,
          recipientCompany: primary.recipientCompany,
          recipientPhone: primary.recipientPhone,
          recipientEmail: primary.recipientEmail,
          recipientZip: primary.recipientZip,
          recipientCountry: primary.recipientCountry,
          recipientProvince: primary.recipientProvince,
          recipientCity: primary.recipientCity,
          recipientDistrict: primary.recipientDistrict,
          recipientAddress1: primary.recipientAddress1,
          recipientAddress2: primary.recipientAddress2,
          recipientAddress3: primary.recipientAddress3,
          shipToCode: primary.shipToCode,
          addressType: primary.addressType,
          remark: `[合单] 合并自 ${orders.map((o) => o.orderNo).join(', ')}${dto.reason ? ` · ${dto.reason}` : ''}`,
          sourceChannelOrderIds: sourceChannelRefs as any,
          items: {
            create: [...combinedByProduct.entries()].map(([productId, v]) => ({
              productId,
              requiredQty: v.qty,
              declaredValue: v.declaredValue,
              currency: v.currency,
            })),
          },
        },
        include: { items: true },
      });

      const now = new Date();
      for (const o of orders) {
        const claimed = await tx.outboundOrder.updateMany({
          where: { id: o.id, status: o.status },
          data: {
            status: 'CANCELLED',
            cancelledAt: now,
            mergedIntoOrderId: mergedOrder.id,
            cancelResult: `MERGED_INTO:${mergedOrder.orderNo}`,
          },
        });
        if (claimed.count === 0) {
          throw new StaleStateException(`出库单 ${o.orderNo} 状态已被并发变更，合单中止，请刷新重试`);
        }
      }

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER',
          entityId: mergedOrder.id,
          action: 'MERGE_ORDERS',
          beforeData: { sourceOrderNos: orders.map((o) => o.orderNo) },
          afterData: {
            mergedOrderNo: mergedOrder.orderNo,
            sourceOrderIds: orders.map((o) => o.id),
            sourceChannelOrderIds: sourceChannelRefs,
            unfrozenQty: totalUnfrozen,
            releasedFunds: totalReleasedFunds,
          },
          description: `合并 ${orders.length} 张出库单（${orders.map((o) => o.orderNo).join(', ')}）为 ${mergedOrder.orderNo}`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return {
        mergedOrder,
        sourceOrderIds: orders.map((o) => o.id),
        sourceOrderNos: orders.map((o) => o.orderNo),
        released: { unfrozenQty: totalUnfrozen, releasedFunds: totalReleasedFunds },
      };
    });
  }
}
