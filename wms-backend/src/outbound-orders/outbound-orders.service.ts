import { Injectable, NotFoundException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OutboundOrderStatus } from '@prisma/client';
import { assertTransition, OUTBOUND_TRANSITIONS, statusLabel } from '../common/state-machine';
import { StaleStateException } from '../common/stale-state.exception';
import { OperationLogService } from '../common/operation-log.service';
import { SystemModulesService } from '../common/system-modules.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { dailyPrefix, nextDocNo, isUniqueViolation } from '../common/doc-no';
import { scopedWarehouseId, assertWarehouseAccess, resolveScopedWarehouseForWrite } from '../common/warehouse-scope';
import { releaseLocationIfEmpty } from '../common/location-status.util';
import { releaseOrderFundsHoldInTx } from '../common/wallet-hold.util';
import { SerialsService } from '../serials/serials.service';
import { WarehouseConfigService } from '../warehouse-config/warehouse-config.service';
import { LogisticsRulesService } from '../logistics/logistics-rules.service';
import { RateCardsService } from '../rate-cards/rate-cards.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { ShopifyFulfillmentService } from '../erp-connectors/shopify-fulfillment.service';
import { CreateOutboundOrderDto } from './dto/create-outbound-order.dto';
import { PickOutboundItemDto } from './dto/pick-outbound-item.dto';
import { PackOutboundItemDto } from './dto/pack-outbound-item.dto';
import { CompletePackingDto } from './dto/complete-packing.dto';
import { ShipOutboundDto } from './dto/ship-outbound.dto';
import { ResolveExceptionDto } from './dto/resolve-exception.dto';
import {
  AssignPlatformBatchDto,
  BatchSignoutDto,
  BatchUpdateWeightDto,
  PackBySkuScanDto,
  UpdateOrderWeightDto,
  UploadOrderLabelDto,
} from './dto/phase1-outbound.dto';
import type { Actor } from '../users/users.service';
import { OutboundPricingService } from './outbound-pricing.service';
import { OutboundPackingService } from './outbound-packing.service';
import { OutboundLabelsBatchesService } from './outbound-labels-batches.service';
import { OutboundExceptionsService } from './outbound-exceptions.service';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const ACTIVE_INTERCEPT_STATUSES = ['REQUESTED', 'LOGISTICS_NOTIFIED', 'WAREHOUSE_HOLDING'];

@Injectable()
export class OutboundOrdersService {
  private readonly pricingSvc: OutboundPricingService;
  private readonly packingSvc: OutboundPackingService;
  private readonly labelsBatchesSvc: OutboundLabelsBatchesService;
  private readonly exceptionsSvc: OutboundExceptionsService;

  constructor(
    private prisma: PrismaService,
    private opLog: OperationLogService,
    private invTx: InventoryTransactionService,
    @Optional() private readonly serials?: SerialsService,
    @Optional() private readonly warehouseConfig?: WarehouseConfigService,
    @Optional() private readonly logisticsRules?: LogisticsRulesService,
    @Optional() private readonly rateCards?: RateCardsService,
    @Optional() private readonly integrations?: IntegrationsService,
    @Optional() private readonly shopifyFulfillment?: ShopifyFulfillmentService,
    @Optional() pricingSvc?: OutboundPricingService,
    @Optional() packingSvc?: OutboundPackingService,
    @Optional() labelsBatchesSvc?: OutboundLabelsBatchesService,
    @Optional() exceptionsSvc?: OutboundExceptionsService,
    @Optional() private readonly systemModules?: SystemModulesService,
  ) {
    this.pricingSvc = pricingSvc ?? new OutboundPricingService(rateCards);
    this.packingSvc = packingSvc ?? new OutboundPackingService(prisma, opLog, serials, warehouseConfig);
    this.labelsBatchesSvc = labelsBatchesSvc ?? new OutboundLabelsBatchesService(prisma, opLog);
    this.exceptionsSvc = exceptionsSvc ?? new OutboundExceptionsService(prisma, opLog, invTx, serials, integrations);
  }

  // ─── List ───────────────────────────────────────────────────────────

  async list(query: {
    page?: number;
    pageSize?: number;
    status?: string;
    channel?: string;
    trackingNo?: string;
    platformChannel?: string;
    slaUrgentHours?: number;
  }) {
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 20);

    const wh = scopedWarehouseId();
    const where: any = {};
    if (wh) where.warehouseId = wh;
    if (query.status) {
      where.status = query.status as OutboundOrderStatus;
    }
    if (query.trackingNo?.trim()) {
      where.trackingNo = { contains: query.trackingNo.trim(), mode: 'insensitive' };
    }
    if (query.platformChannel?.trim()) {
      where.platformChannel = query.platformChannel.trim().toUpperCase();
    }
    if (query.slaUrgentHours !== undefined && Number(query.slaUrgentHours) > 0) {
      const horizon = new Date(Date.now() + Number(query.slaUrgentHours) * 3_600_000);
      where.shipByDeadlineAt = { not: null, lte: horizon };
      if (!query.status) {
        where.status = { notIn: ['SHIPPED', 'SIGNED', 'CANCELLED'] };
      }
    }

    const [rows, total] = await Promise.all([
      this.prisma.outboundOrder.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          customer: true,
          items: { include: { product: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.outboundOrder.count({ where }),
    ]);

    const data = rows.map((order) => {
      const totalItems = order.items.reduce((s, i) => s + i.requiredQty, 0);
      const { items, customer, ...rest } = order;
      return {
        ...rest,
        customerName: customer?.name || 'Unknown',
        totalItems,
        items: items.map((item) => ({
          sku: item.product?.sku,
          externalSkuId: item.product?.externalSkuId ?? null,
          productName: item.product?.name,
          requiredQty: item.requiredQty,
          pickedQty: item.pickedQty,
          packedQty: item.packedQty,
          shippedQty: item.shippedQty,
        })),
      };
    });

    return { data, pagination: { page, pageSize, total } };
  }

  // ─── Create (建单) ──────────────────────────────────────────────────

  private async validateCreateInputs(body: CreateOutboundOrderDto) {
    const { items, ...rawFields } = body;
    const customerId = this.systemModules
      ? await this.systemModules.resolveEffectiveCustomerId(rawFields.customerId)
      : String(rawFields.customerId ?? '').trim();
    if (!customerId) {
      throw new BadRequestException('请选择归属货主（customerId 不能为空）');
    }
    const fields = { ...rawFields, customerId };
    const warehouseId = resolveScopedWarehouseForWrite(fields.warehouseId) ?? fields.warehouseId;

    const [customer, warehouse] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: fields.customerId } }),
      this.prisma.warehouse.findUnique({ where: { id: warehouseId } }),
    ]);
    if (!customer) throw new NotFoundException('客户不存在');
    if (!warehouse) throw new NotFoundException('仓库不存在');

    const productIds = [...new Set(items.map((i) => i.productId))];
    if (productIds.length !== items.length) {
      throw new BadRequestException('出库明细包含重复商品');
    }
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds } },
      select: {
        id: true,
        customerId: true,
        declaredValue: true,
        currency: true,
        batteryConfig: true,
        isHazardous: true,
        weight: true,
        length: true,
        width: true,
        height: true,
      },
    });
    if (products.length !== productIds.length) {
      const found = new Set(products.map((p) => p.id));
      const missing = productIds.filter((id) => !found.has(id));
      throw new BadRequestException(`商品不存在: ${missing.join(', ')}`);
    }
    const foreign = products.find((p) => p.customerId !== fields.customerId);
    if (foreign) {
      throw new BadRequestException(`商品 ${foreign.id} 不属于该客户`);
    }

    const productMap = new Map(products.map((p) => [p.id, p]));
    const resolvedItems = items.map((i) => {
      const prod = productMap.get(i.productId);
      const declaredValue =
        i.declaredValue ?? (prod?.declaredValue != null ? Number(prod.declaredValue) : null);
      const currency = (i.currency?.trim() || prod?.currency?.trim() || 'USD').toUpperCase();
      return {
        productId: i.productId,
        requiredQty: i.requiredQty,
        declaredValue,
        currency,
      };
    });

    // Phase 2: Auto-normalize province alias, detect ODA remote area, evaluate routing/blocking rules
    const enrichedFields: Record<string, unknown> = { ...fields };
    if (this.logisticsRules) {
      const hasBattery = products.some(
        (p) => Boolean(p.batteryConfig) && !['不含电池', 'NONE'].includes(String(p.batteryConfig).trim()),
      );
      const isHazardous = products.some((p) => Boolean(p.isHazardous));
      const estimatedWeight =
        fields.totalWeightKg ??
        items.reduce((s, i) => s + Number(productMap.get(i.productId)?.weight ?? 0) * i.requiredQty, 0);
      const maxLengthCm = Math.max(
        0,
        Number(fields.packageLength ?? 0),
        Number(fields.packageWidth ?? 0),
        Number(fields.packageHeight ?? 0),
        ...products.map((p) => Math.max(Number(p.length ?? 0), Number(p.width ?? 0), Number(p.height ?? 0))),
      );

      const evalRes = await this.logisticsRules.evaluate({
        country: fields.recipientCountry,
        province: fields.recipientProvince,
        city: fields.recipientCity,
        postalCode: fields.recipientZip,
        address1: fields.recipientAddress1,
        carrier: fields.carrier,
        weightKg: estimatedWeight > 0 ? estimatedWeight : undefined,
        maxLengthCm: maxLengthCm > 0 ? maxLengthCm : undefined,
        hasBattery,
        isHazardous,
      });

      if (evalRes.blocked) {
        throw new BadRequestException(evalRes.blockReason || '命中物流拦截规则，禁止创建该出库单');
      }
      if (evalRes.normalizedProvince && fields.recipientProvince) {
        enrichedFields.recipientProvince = evalRes.normalizedProvince;
      }
      if (!fields.carrier && evalRes.recommendedCarrier) {
        enrichedFields.carrier = evalRes.recommendedCarrier;
      }
      if (!fields.serviceName && evalRes.recommendedServiceName) {
        enrichedFields.serviceName = evalRes.recommendedServiceName;
      }
      enrichedFields.isOdaRemote = evalRes.isOdaRemote;
      enrichedFields.addressCheckStatus = evalRes.addressCheckStatus;
      enrichedFields.addressCheckNotes = evalRes.addressIssues.length
        ? evalRes.addressIssues.join('; ')
        : null;
    }

    return { items: resolvedItems, fields: enrichedFields as typeof fields, warehouseId };
  }

  async create(body: CreateOutboundOrderDto) {
    const { items, fields, warehouseId } = await this.validateCreateInputs(body);

    const datePart = new Date().toISOString().slice(2, 10).replace(/-/g, '');
    const prefix = `OB-${datePart}-`;
    const MAX_TRIES = 5;

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      const last = await this.prisma.outboundOrder.findFirst({
        where: { orderNo: { startsWith: prefix } },
        orderBy: { orderNo: 'desc' },
        select: { orderNo: true },
      });
      const nextSeq = last ? Number(last.orderNo.slice(prefix.length)) + 1 : 1;
      const orderNo = `${prefix}${String(nextSeq).padStart(4, '0')}`;

      try {
        const order = await this.prisma.outboundOrder.create({
          data: {
            orderNo,
            ...fields, // customerId, warehouseId + whitelisted fulfillment scalars
            ...(fields.platformChannel ? { platformChannel: fields.platformChannel.trim().toUpperCase() } : {}),
            ...(fields.shipByDeadlineAt ? { shipByDeadlineAt: new Date(fields.shipByDeadlineAt) } : {}),
            warehouseId,
            submittedAt: new Date(),
            status: 'PENDING',
            items: {
              create: items.map((i) => ({
                productId: i.productId,
                requiredQty: i.requiredQty,
                declaredValue: i.declaredValue,
                currency: i.currency,
              })),
            },
          },
          include: { items: { include: { product: true } } },
        });

        await this.opLog.log({
          entityType: 'OUTBOUND_ORDER', entityId: order.id, action: 'CREATE',
          beforeData: {}, afterData: { orderNo, status: 'PENDING', itemCount: items.length },
          description: `出库单 ${orderNo} 创建`,
        });

        if (this.integrations) {
          await this.integrations.enqueueEvent({
            eventType: 'ORDER_CREATED',
            entityType: 'OUTBOUND_ORDER',
            entityId: order.id,
            warehouseId: order.warehouseId,
            customerId: order.customerId,
            payload: {
              orderNo: order.orderNo,
              customerRef: order.customerRef ?? null,
              status: order.status,
              itemCount: items.length,
            },
          });
        }

        return order;
      } catch (e) {
        if ((e as { code?: string }).code === 'P2002' && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    throw new BadRequestException('生成出库单号冲突，请重试');
  }

  private async createIdempotent(body: CreateOutboundOrderDto): Promise<{
    duplicate: boolean;
    order: { id: string; orderNo: string };
    foreignWarehouse?: boolean;
  }> {
    const trimmedRef = body.customerRef?.trim() || '';
    if (!trimmedRef) {
      const order = await this.create(body);
      return { duplicate: false, order: { id: order.id, orderNo: order.orderNo } };
    }

    const { items, fields, warehouseId } = await this.validateCreateInputs(body);
    const datePart = new Date().toISOString().slice(2, 10).replace(/-/g, '');
    const prefix = `OB-${datePart}-`;
    const MAX_TRIES = 5;

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          // Serialize duplicate-customerRef checks per (customerId, customerRef) across concurrent bulk imports.
          const lockKey = `ob_ref:${fields.customerId}:${trimmedRef}`;
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

          const existing = await tx.outboundOrder.findFirst({
            where: {
              customerId: fields.customerId,
              customerRef: trimmedRef,
              status: { not: 'CANCELLED' },
            },
            select: { id: true, orderNo: true, warehouseId: true },
            orderBy: { createdAt: 'asc' },
          });
          if (existing) {
            const scopeWh = scopedWarehouseId();
            const foreignWarehouse = Boolean(scopeWh && existing.warehouseId !== scopeWh);
            return { duplicate: true, order: existing, foreignWarehouse };
          }

          const last = await tx.outboundOrder.findFirst({
            where: { orderNo: { startsWith: prefix } },
            orderBy: { orderNo: 'desc' },
            select: { orderNo: true },
          });
          const nextSeq = last ? Number(last.orderNo.slice(prefix.length)) + 1 : 1;
          const orderNo = `${prefix}${String(nextSeq).padStart(4, '0')}`;

          const order = await tx.outboundOrder.create({
            data: {
              orderNo,
              ...fields,
              customerRef: trimmedRef,
              warehouseId,
              submittedAt: new Date(),
              status: 'PENDING',
              items: {
                create: items.map((i) => ({
                  productId: i.productId,
                  requiredQty: i.requiredQty,
                  declaredValue: i.declaredValue,
                  currency: i.currency,
                })),
              },
            },
            select: { id: true, orderNo: true },
          });

          await this.opLog.log(
            {
              entityType: 'OUTBOUND_ORDER',
              entityId: order.id,
              action: 'CREATE',
              beforeData: {},
              afterData: { orderNo, customerRef: trimmedRef, status: 'PENDING', itemCount: items.length },
              description: `出库单 ${orderNo} 批量导入创建（客户单号 ${trimmedRef}）`,
            },
            tx,
          );

          return { duplicate: false, order };
        });
      } catch (e) {
        if ((e as { code?: string }).code === 'P2002' && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    throw new BadRequestException('生成出库单号冲突，请重试');
  }

  // ─── Bulk create (JSON 批量导入 · 按 customerRef 幂等) ──────────────

  async bulkCreate(orders: CreateOutboundOrderDto[]) {
    let created = 0;
    let skipped = 0;
    let failed = 0;
    const orderNos: string[] = [];
    const errors: string[] = [];
    const results: Array<{
      index: number;
      customerRef: string | null;
      status: 'CREATED' | 'DUPLICATE' | 'ERROR';
      orderId?: string;
      orderNo?: string;
      message?: string;
    }> = [];

    for (let i = 0; i < orders.length; i++) {
      const ref = orders[i].customerRef?.trim() || null;
      try {
        const res = await this.createIdempotent(orders[i]);
        if (res.duplicate) {
          skipped++;
          results.push({
            index: i,
            customerRef: ref,
            status: 'DUPLICATE',
            ...(res.foreignWarehouse
              ? {}
              : { orderId: res.order.id, orderNo: res.order.orderNo }),
            message: res.foreignWarehouse
              ? `重复客户单号 ${ref}，已幂等跳过（该单号已存在于其他仓库）`
              : `重复客户单号 ${ref}，已幂等跳过（原单 ${res.order.orderNo}）`,
          });
        } else {
          created++;
          orderNos.push(res.order.orderNo);
          results.push({
            index: i,
            customerRef: ref,
            status: 'CREATED',
            orderId: res.order.id,
            orderNo: res.order.orderNo,
          });
        }
      } catch (err: any) {
        failed++;
        const label = orders[i].customerRef ?? orders[i].recipientName ?? `#${i + 1}`;
        const msg = `第 ${i + 1} 单 [${label}]: ${err.message}`;
        errors.push(msg);
        results.push({
          index: i,
          customerRef: ref,
          status: 'ERROR',
          message: err.message,
        });
      }
    }

    return { created, skipped, failed, total: orders.length, orderNos, errors, results };
  }

  // ─── Detail ─────────────────────────────────────────────────────────

  async detail(id: string) {
    const order = await this.prisma.outboundOrder.findUnique({
      where: { id },
      include: {
        customer: true,
        warehouse: true,
        items: {
          include: {
            product: true,
            // Where to pick: each reservation's bin and batch.
            allocations: { include: { inventory: { include: { location: true } } } },
          },
        },
        exceptions: true,
        boxes: { orderBy: { createdAt: 'asc' } },
        serials: {
          select: { id: true, serialNo: true, productId: true, status: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!order) throw new NotFoundException('出库单不存在');
    assertWarehouseAccess(order.warehouseId);

    const { customer, warehouse, items, exceptions, boxes, serials, ...fields } = order;
    return {
      ...fields, // all scalar columns, incl. the fulfillment fields
      customerName: customer?.name || 'Unknown',
      warehouseCode: warehouse?.code ?? null, // 海外仓代码 (derived, not stored)
      warehouseAddress: warehouse?.address ?? null, // 仓库地址 (derived)
      totalProductCount: items.reduce((s, i) => s + i.requiredQty, 0), // 产品总数 (derived)
      items: items.map((item) => ({
        productId: item.productId,
        sku: item.product?.sku,
        externalSkuId: item.product?.externalSkuId ?? null,
        productName: item.product?.name,
        nameZh: item.product?.nameZh ?? null,
        nameEn: item.product?.nameEn ?? null,
        barcode: item.product?.barcode ?? null,
        hasSerialNumber: item.product?.hasSerialNumber ?? false,
        boundSerialNos: serials
          .filter((s) => s.productId === item.productId)
          .map((s) => s.serialNo),
        requiredQty: item.requiredQty,
        pickedQty: item.pickedQty,
        packedQty: item.packedQty,
        shippedQty: item.shippedQty,
        declaredValue:
          item.declaredValue != null
            ? Number(item.declaredValue)
            : item.product?.declaredValue != null
              ? Number(item.product.declaredValue)
              : null,
        currency: item.currency ?? item.product?.currency ?? 'USD',
        hasShippingBag: item.product?.hasShippingBag ?? false,
        productWeight: item.product?.weight != null ? Number(item.product.weight) : null,
        weightUnit: item.product?.weightUnit ?? 'kg',
        allocations: item.allocations.map((a) => ({
          locationCode: a.inventory?.location?.code ?? null,
          batchNo: a.inventory?.batchNo ?? null,
          qty: a.qty,
        })),
      })),
      exceptions,
      boxes,
    };
  }

  // ─── Action: Allocate (库存分配, FIFO + P0-1 预付费资金冻结闸门) ────
  private async estimateOrderFreeze(tx: any, order: any, customer: any) {
    return this.pricingSvc.estimateOrderFreeze(tx, order, customer);
  }

  async allocate(
    id: string,
    manualOverride?: { manualFreezeAmount: number; reason: string; actor?: Actor },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({
        where: { id },
        include: {
          items: { include: { product: true } },
          warehouse: { select: { code: true, address: true } },
          labels: {
            select: {
              source: true,
              status: true,
              carrierAccount: { select: { ownerType: true } },
            },
          },
        },
      });
      if (!order) throw new NotFoundException('出库单不存在');
      assertWarehouseAccess(order.warehouseId);
      assertTransition(order.status, 'ALLOCATED', OUTBOUND_TRANSITIONS, '出库单');

      // PRD-301 / P0-1: Prepaid / Credit Wallet Hold Gate (Fail-Closed on Pricing Errors) before locking inventory.
      // When the 3PL billing module is explicitly turned OFF (1PL mode), skip prepaid pricing & wallet holds cleanly.
      const billingModuleEnabled = this.systemModules
        ? await this.systemModules.isModuleEnabled('billing')
        : true;
      let freezeAmount = 0;
      let freezeCurrency: string | null = null;
      let pricingStatus: string | null = null;
      let pricingSnapshot: Record<string, unknown> | null = null;
      if (billingModuleEnabled && tx.customer?.findUnique) {
        if (typeof tx.$executeRaw === 'function') {
          await tx.$executeRaw`SELECT id FROM "Customer" WHERE id = ${order.customerId} FOR UPDATE`;
        }
        const customer = await tx.customer.findUnique({
          where: { id: order.customerId },
          select: {
            id: true,
            code: true,
            name: true,
            balance: true,
            frozenBalance: true,
            creditLimit: true,
            billingCurrency: true,
            customDimDivisor: true,
            enforcePrepaidHold: true,
          },
        });
        if (customer && customer.enforcePrepaidHold !== false) {
          const billCurrency = (customer.billingCurrency || 'CAD').trim().toUpperCase();
          const est = manualOverride
            ? {
                pricingStatus: 'MANUAL_OVERRIDE' as const,
                estimatedAmount: round2(manualOverride.manualFreezeAmount),
                currency: billCurrency,
                reason: manualOverride.reason,
                snapshot: {
                  manualOverride: true,
                  manualFreezeAmount: round2(manualOverride.manualFreezeAmount),
                  reason: manualOverride.reason,
                  operatorId: manualOverride.actor?.sub ?? null,
                  at: new Date().toISOString(),
                },
              }
            : await this.estimateOrderFreeze(tx, order as any, customer);

          pricingStatus = est.pricingStatus;
          pricingSnapshot = est.snapshot;

          if (est.pricingStatus !== 'PRICED' && est.pricingStatus !== 'MANUAL_OVERRIDE') {
            const reason =
              est.reason || `预估报价失败（${est.pricingStatus}），已挂起待财务核价（禁止 0 元放行）`;
            if (order.status !== 'ON_HOLD_PRICING') {
              assertTransition(order.status, 'ON_HOLD_PRICING', OUTBOUND_TRANSITIONS, '出库单');
            }
            const held = await tx.outboundOrder.update({
              where: { id },
              data: {
                status: 'ON_HOLD_PRICING',
                exceptionReason: reason,
                pricingStatus: est.pricingStatus,
                pricingSnapshot: est.snapshot as any,
              },
            });
            await this.opLog.log(
              {
                entityType: 'OUTBOUND_ORDER',
                entityId: id,
                action: 'HOLD_PRICING',
                beforeData: { status: order.status },
                afterData: {
                  status: 'ON_HOLD_PRICING',
                  pricingStatus: est.pricingStatus,
                  reason,
                  currency: est.currency,
                },
                description: `出库单 ${order.orderNo} 触发预付费核价风控闸门进入待核价挂起（${reason}）`,
              },
              tx,
            );
            return {
              ...held,
              heldForPricing: true,
              pricingStatus: est.pricingStatus,
              reason,
              currency: est.currency,
            };
          }

          const requiredAmount = est.estimatedAmount ?? 0;
          const balance = round2(Number(customer.balance ?? 0));
          const frozenBalance = round2(Number(customer.frozenBalance ?? 0));
          const creditLimit = round2(Number(customer.creditLimit ?? 0));
          const availableFunds = round2(balance - frozenBalance + creditLimit);

          const insufficient =
            availableFunds < 0 || (requiredAmount > 0 && availableFunds < requiredAmount);
          if (insufficient) {
            const reason =
              `可用资金不足（余额 ${balance} - 已冻结 ${frozenBalance} + 授信 ${creditLimit} = ${availableFunds} ${est.currency}，` +
              `本单预估费用 ${requiredAmount} ${est.currency}），已挂起等待充值或调额`;
            if (order.status !== 'ON_HOLD_FUNDS') {
              assertTransition(order.status, 'ON_HOLD_FUNDS', OUTBOUND_TRANSITIONS, '出库单');
            }
            const held = await tx.outboundOrder.update({
              where: { id },
              data: {
                status: 'ON_HOLD_FUNDS',
                exceptionReason: reason,
                pricingStatus: est.pricingStatus,
                pricingSnapshot: est.snapshot as any,
              },
            });
            await this.opLog.log(
              {
                entityType: 'OUTBOUND_ORDER',
                entityId: id,
                action: 'HOLD_FUNDS',
                beforeData: { status: order.status },
                afterData: {
                  status: 'ON_HOLD_FUNDS',
                  availableFunds,
                  requiredAmount,
                  currency: est.currency,
                },
                description: `出库单 ${order.orderNo} 触发资金风控闸门进入欠费挂起（${reason}）`,
              },
              tx,
            );
            return {
              ...held,
              heldForFunds: true,
              availableFunds,
              requiredAmount,
              currency: est.currency,
            };
          }

          if (requiredAmount > 0) {
            freezeAmount = requiredAmount;
            freezeCurrency = est.currency;
          }
        }
      }

      // Claim PENDING / ON_HOLD_FUNDS / ON_HOLD_PRICING -> ALLOCATED first to hold the order row lock against concurrent calls.
      const wasOnHold = order.status === 'ON_HOLD_FUNDS' || order.status === 'ON_HOLD_PRICING';
      const claimed = await tx.outboundOrder.updateMany({
        where: { id, status: { in: ['PENDING', 'ON_HOLD_FUNDS', 'ON_HOLD_PRICING'] } },
        data: {
          status: 'ALLOCATED',
          allocatedAt: new Date(),
          exceptionReason: wasOnHold ? null : order.exceptionReason,
          ...(pricingStatus ? { pricingStatus } : {}),
          ...(pricingSnapshot ? { pricingSnapshot: pricingSnapshot as any } : {}),
          ...(freezeAmount > 0
            ? {
                estimatedFreezeAmount: freezeAmount,
                freezeCurrency,
                freezeReleasedAt: null,
              }
            : {}),
        },
      });
      if (claimed.count === 0) {
        const latest = await tx.outboundOrder.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? order.status, 'ALLOCATED', OUTBOUND_TRANSITIONS, '出库单');
      }

      if (freezeAmount > 0 && tx.customer?.update) {
        await tx.customer.update({
          where: { id: order.customerId },
          data: { frozenBalance: { increment: freezeAmount } },
        });
      }

      // Reserve stock for each line item using FEFO (earliest non-expired expiryDate first),
      // falling back to FIFO (oldest inboundDate, createdAt) for non-expiring stock.
      const allocNow = new Date();
      const todayStartUtc = new Date(Date.UTC(allocNow.getUTCFullYear(), allocNow.getUTCMonth(), allocNow.getUTCDate()));
      for (const item of order.items) {
        let remaining = item.requiredQty;
        const minShelfLifeDays = Math.max(
          0,
          Number((item.product as { minShelfLifeDays?: number | null })?.minShelfLifeDays ?? 0),
        );
        const minExpiryUtc = new Date(todayStartUtc.getTime() + minShelfLifeDays * 86_400_000);

        const candidates = await tx.inventory.findMany({
          where: {
            warehouseId: order.warehouseId,
            customerId: order.customerId,
            productId: item.productId,
            inventoryStatus: 'QUALIFIED',
            availableQty: { gt: 0 },
            OR: [{ expiryDate: null }, { expiryDate: { gte: minExpiryUtc } }],
          },
          include: {
            location: { select: { locationType: true } },
          },
          orderBy: [
            { expiryDate: { sort: 'asc', nulls: 'last' } },
            { inboundDate: 'asc' },
            { createdAt: 'asc' },
          ],
        });

        // PRD-402: Strict FEFO (expiryDate) first for expiry-tracked lots; for non-expiring
        // or equal-expiry lots, prioritize PICK faces ahead of high-bay STORAGE racks.
        candidates.sort((a, b) => {
          const aExp = a.expiryDate ? new Date(a.expiryDate).getTime() : Number.POSITIVE_INFINITY;
          const bExp = b.expiryDate ? new Date(b.expiryDate).getTime() : Number.POSITIVE_INFINITY;
          if (aExp !== bExp) return aExp - bExp;
          const aLocRank = a.location?.locationType === 'PICK' ? 0 : 1;
          const bLocRank = b.location?.locationType === 'PICK' ? 0 : 1;
          if (aLocRank !== bLocRank) return aLocRank - bLocRank;
          const aIn = a.inboundDate ? new Date(a.inboundDate).getTime() : Number.POSITIVE_INFINITY;
          const bIn = b.inboundDate ? new Date(b.inboundDate).getTime() : Number.POSITIVE_INFINITY;
          if (aIn !== bIn) return aIn - bIn;
          const aCr = a.createdAt ? new Date(a.createdAt).getTime() : 0;
          const bCr = b.createdAt ? new Date(b.createdAt).getTime() : 0;
          return aCr - bCr;
        });

        const MAX_LOT_RETRIES = 3;
        for (const inv of candidates) {
          if (remaining <= 0) break;

          // Retry partial-take on the same lot if a concurrent allocation shrunk
          // availableQty between read and CAS (prevents spurious out-of-stock errors
          // when remaining lot stock + later lots still satisfy requiredQty).
          let attemptAvailable = inv.availableQty;
          for (let attempt = 0; attempt < MAX_LOT_RETRIES && remaining > 0 && attemptAvailable > 0; attempt++) {
            const take = Math.min(remaining, attemptAvailable);

            // Atomic guarded decrement ensures concurrent allocations never over-reserve a lot.
            const reserved = await tx.inventory.updateMany({
              where: { id: inv.id, availableQty: { gte: take } },
              data: {
                availableQty: { decrement: take },
                frozenQty: { increment: take },
              },
            });
            if (reserved.count === 0) {
              const fresh = await tx.inventory.findUnique({
                where: { id: inv.id },
                select: { availableQty: true },
              });
              attemptAvailable = fresh?.availableQty ?? 0;
              continue;
            }

            const postInv = await tx.inventory.findUniqueOrThrow({ where: { id: inv.id } });

            await tx.outboundAllocation.create({
              data: { outboundItemId: item.id, inventoryId: inv.id, qty: take },
            });

            await this.invTx.record(
              {
                warehouseId: order.warehouseId,
                customerId: order.customerId,
                inventoryId: inv.id,
                productId: item.productId,
                locationId: inv.locationId,
                batchNo: inv.batchNo ?? undefined,
                type: 'FREEZE',
                qtyBefore: postInv.availableQty + take,
                qtyChange: -take,
                qtyAfter: postInv.availableQty,
                refType: 'OUTBOUND_ORDER',
                refId: order.id,
                refNo: order.orderNo,
                reason: `预留(available) 出库单 ${order.orderNo}`,
              },
              tx,
            );

            remaining -= take;
            break;
          }
        }

        // Fail-fast: cannot fully reserve → roll back the whole transaction.
        if (remaining > 0) {
          const liveAgg = await tx.inventory.aggregate({
            where: {
              warehouseId: order.warehouseId,
              customerId: order.customerId,
              productId: item.productId,
              inventoryStatus: 'QUALIFIED',
              availableQty: { gt: 0 },
              OR: [{ expiryDate: null }, { expiryDate: { gte: minExpiryUtc } }],
            },
            _sum: { availableQty: true },
          });
          const allocatedSoFar = item.requiredQty - remaining;
          const totalAvailable = allocatedSoFar + (liveAgg._sum.availableQty ?? 0);
          const shelfLifeHint =
            minShelfLifeDays > 0 ? `（含最小剩余效期 ≥ ${minShelfLifeDays} 天约束）` : '';
          throw new BadRequestException(
            `SKU ${item.product.sku} 可用库存不足${shelfLifeHint}：需 ${item.requiredQty}，可用 ${totalAvailable}`,
          );
        }
      }

      const updated = await tx.outboundOrder.findUniqueOrThrow({ where: { id } });

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'ALLOCATE',
          beforeData: { status: order.status }, afterData: { status: 'ALLOCATED' },
          description: `出库单 ${order.orderNo} 库存分配完成 (FIFO)`,
        },
        tx,
      );

      return updated;
    });
  }

  /**
   * P0-1 / PRD-301: Re-check pricing & customer funds for an ON_HOLD_FUNDS / ON_HOLD_PRICING order
   * and allocate immediately if pricing succeeds and balance + creditLimit covers estimated charges.
   */
  async releaseFundsHold(id: string) {
    const existing = await this.findOrThrow(id);
    if (existing.status !== 'ON_HOLD_FUNDS' && existing.status !== 'ON_HOLD_PRICING') {
      assertTransition(existing.status, 'ALLOCATED', OUTBOUND_TRANSITIONS, '出库单');
    }
    const res: any = await this.allocate(id);
    if (res?.heldForPricing) {
      throw new BadRequestException(
        `仍无法完成核价，无法释放挂起（${res.pricingStatus}）：${res.reason}`,
      );
    }
    if (res?.heldForFunds) {
      throw new BadRequestException(
        `资金仍不足，无法释放挂起：可用 ${res.availableFunds} ${res.currency}，需 ${res.requiredAmount} ${res.currency}，请先充值或调整授信额度`,
      );
    }
    return res;
  }

  /**
   * PRD-301: Finance / SuperAdmin manual override for ON_HOLD_PRICING orders.
   * Accepts an explicitly authorized manual freeze amount + audit reason, checks available funds,
   * and proceeds to inventory allocation atomically.
   */
  async overridePricingHold(
    id: string,
    dto: { manualFreezeAmount: number; reason: string },
    actor?: Actor,
  ) {
    const existing = await this.findOrThrow(id);
    if (existing.status !== 'ON_HOLD_PRICING' && existing.status !== 'PENDING') {
      throw new BadRequestException(
        `仅待核价挂起（ON_HOLD_PRICING）或待分配（PENDING）出库单允许特批核价放行（当前：${existing.status}）`,
      );
    }
    const reason = dto.reason?.trim();
    if (!reason) throw new BadRequestException('请填写特批核价放行原因');
    const res: any = await this.allocate(id, {
      manualFreezeAmount: Number(dto.manualFreezeAmount),
      reason,
      actor,
    });
    if (res?.heldForFunds) {
      throw new BadRequestException(
        `特批冻结金额 ${dto.manualFreezeAmount} ${res.currency} 超过客户可用资金（可用 ${res.availableFunds} ${res.currency}），订单已转入欠费挂起`,
      );
    }
    await this.opLog.log({
      entityType: 'OUTBOUND_ORDER',
      entityId: id,
      action: 'OVERRIDE_PRICING_HOLD',
      beforeData: { status: existing.status },
      afterData: {
        status: res.status,
        manualFreezeAmount: round2(Number(dto.manualFreezeAmount)),
        reason,
      },
      description: `财务/超管人工核定预冻结金额 ${round2(Number(dto.manualFreezeAmount))} 特批放行出库单 ${existing.orderNo}（原因：${reason}）`,
      operatorId: actor?.sub,
    });
    return res;
  }

  private async assertNoActiveIntercept(db: any, outboundOrderId: string) {
    if (typeof db?.orderIntercept?.findFirst !== 'function') return;
    const active = await db.orderIntercept.findFirst({
      where: {
        outboundOrderId,
        status: { in: ACTIVE_INTERCEPT_STATUSES },
      },
      select: { id: true, interceptNo: true, status: true },
    });
    if (active) {
      throw new BadRequestException(
        `出库单存在进行中的拦截单 ${active.interceptNo}（${active.status}），禁止继续作业或发货`,
      );
    }
  }

  // ─── Action: Start Picking (开始拣货) ───────────────────────────────

  async startPicking(id: string) {
    const order = await this.findOrThrow(id);
    await this.assertNoActiveIntercept(this.prisma, id);
    assertTransition(order.status, 'PICKING', OUTBOUND_TRANSITIONS, '出库单');

    const updated = await this.prisma.outboundOrder.update({
      where: { id },
      data: { status: 'PICKING', pickingStartedAt: order.pickingStartedAt ?? new Date() },
    });

    await this.opLog.log({
      entityType: 'OUTBOUND_ORDER', entityId: id, action: 'START_PICKING',
      beforeData: { status: order.status }, afterData: { status: 'PICKING' },
      description: `出库单 ${order.orderNo} 开始拣货`,
    });

    return updated;
  }

  // ─── Action: Pick (拣货登记) ────────────────────────────────────────

  /**
   * Record a physical pick against one SKU on the order.
   *
   * This closes the PICKING → PICKED gap: `completePicking` requires every item to
   * satisfy `pickedQty >= requiredQty`, but before this endpoint existed NOTHING in
   * the codebase ever wrote `pickedQty` (it was read in three places and written in
   * none), so no order could progress past PICKING except by editing the database
   * directly — which is exactly what the E2E seeds did.
   *
   * Shaped after the two existing scan contracts, ReceivingOrdersService.receive and
   * OutboundOrdersService.pack: match by SKU, accumulate server-side, refuse to
   * exceed the required quantity.
   */
  async pick(idOrNo: string, body: PickOutboundItemDto) {
    const ref = idOrNo.trim();
    return this.prisma.$transaction(async (tx) => {
      const pickInclude = {
        items: {
          include: {
            product: true,
            allocations: { include: { inventory: { include: { location: { select: { code: true } } } } } },
          },
        },
      };
      let order = await tx.outboundOrder.findUnique({
        where: { id: ref },
        include: pickInclude,
      });
      if (!order && typeof tx.outboundOrder.findFirst === 'function') {
        order = await tx.outboundOrder.findFirst({
          where: { orderNo: ref },
          include: pickInclude,
        });
      }
      if (!order) throw new NotFoundException('出库单不存在');
      const id = order.id;
      assertWarehouseAccess(order.warehouseId);
      await this.assertNoActiveIntercept(tx, id);

      // Picking is only meaningful once the order is actually being picked; any other
      // status means the picker's screen is out of date.
      if (order.status !== 'PICKING') {
        throw new StaleStateException(
          `出库单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, order.status)}」，无法拣货登记。请刷新页面。`,
        );
      }

      const item = order.items.find((i) => i.product.sku === body.sku);
      if (!item) throw new NotFoundException(`订单中不存在 SKU: ${body.sku}`);

      // P2-04: Bin barcode verification when PDA / scan workbench supplies locationCode.
      const scannedLoc = (body.locationCode ?? '').trim();
      if (scannedLoc) {
        const allocatedCodes = [
          ...new Set(
            item.allocations
              .map((a) => a.inventory?.location?.code)
              .filter((c): c is string => Boolean(c)),
          ),
        ];
        if (
          allocatedCodes.length > 0 &&
          !allocatedCodes.some((c) => c.toUpperCase() === scannedLoc.toUpperCase())
        ) {
          throw new BadRequestException(
            `扫描库位 ${scannedLoc} 与分配库位不符（应拣库位：${allocatedCodes.join(' / ')}）`,
          );
        }
      }

      const pickDelta = Number(body.qty);
      const newPickedQty = item.pickedQty + pickDelta;
      if (newPickedQty > item.requiredQty) {
        throw new BadRequestException(
          `拣货数量超出需求：已拣 ${item.pickedQty}，本次 ${body.qty}，需求 ${item.requiredQty}`,
        );
      }

      // PRD-402: Atomic CAS increment prevents lost-update races under concurrent pick scans.
      let updatedPickedQty = newPickedQty;
      if (typeof tx.outboundItem.updateMany === 'function') {
        const cas = await tx.outboundItem.updateMany({
          where: { id: item.id, pickedQty: { lte: item.requiredQty - pickDelta } },
          data: { pickedQty: { increment: pickDelta } },
        });
        if (cas.count === 0) {
          throw new StaleStateException('该 SKU 拣货数量已被并发更新或超出需求，请刷新页面重试。');
        }
        const refreshed = await tx.outboundItem.findUnique?.({
          where: { id: item.id },
          select: { pickedQty: true },
        });
        if (refreshed && typeof refreshed.pickedQty === 'number') {
          updatedPickedQty = refreshed.pickedQty;
        }
      } else {
        const updated = await tx.outboundItem.update({
          where: { id: item.id },
          data: { pickedQty: newPickedQty },
        });
        updatedPickedQty = updated.pickedQty;
      }

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'PICK',
          beforeData: { sku: body.sku, pickedQty: item.pickedQty },
          afterData: { sku: body.sku, qty: pickDelta, pickedQty: updatedPickedQty, requiredQty: item.requiredQty },
          description: `出库单 ${order.orderNo} 拣货 ${body.sku} × ${body.qty}（${updatedPickedQty}/${item.requiredQty}）`,
        },
        tx,
      );

      // Recomputed over the freshly written row so the caller can tell, in one
      // round trip, whether completePicking will now be accepted.
      const allPicked = order.items.every((i) =>
        i.id === item.id ? updatedPickedQty >= i.requiredQty : i.pickedQty >= i.requiredQty,
      );

      return {
        orderId: order.id,
        orderNo: order.orderNo,
        sku: body.sku,
        pickedQty: updatedPickedQty,
        requiredQty: item.requiredQty,
        allPicked,
        status: order.status,
      };
    });
  }

  // ─── Action: Complete Picking (拣货完成) ────────────────────────────

  async completePicking(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({
        where: { id },
        include: { items: true },
      });
      if (!order) throw new NotFoundException('出库单不存在');
      assertWarehouseAccess(order.warehouseId);
      await this.assertNoActiveIntercept(tx, id);
      assertTransition(order.status, 'PICKED', OUTBOUND_TRANSITIONS, '出库单');

      // Verify all items have been picked
      const allPicked = order.items.every((i) => i.pickedQty >= i.requiredQty);
      if (!allPicked) {
        throw new BadRequestException('尚有未拣完的 SKU，无法完成拣货');
      }

      const updated = await tx.outboundOrder.update({
        where: { id },
        data: { status: 'PICKED', pickedAt: new Date() },
      });

      await this.opLog.log({
        entityType: 'OUTBOUND_ORDER', entityId: id, action: 'COMPLETE_PICKING',
        beforeData: { status: order.status }, afterData: { status: 'PICKED' },
        description: `出库单 ${order.orderNo} 拣货完成`,
      }, tx);

      return updated;
    });
  }

  // ─── Packing & Weight Delegates (OutboundPackingService) ────────────

  async startPacking(id: string) {
    return this.packingSvc.startPacking(id);
  }

  async pack(id: string, body: PackOutboundItemDto) {
    return this.packingSvc.pack(id, body);
  }

  async completePacking(id: string, body: CompletePackingDto) {
    return this.packingSvc.completePacking(id, body);
  }

  async updateWeight(id: string, dto: UpdateOrderWeightDto, actor?: Actor) {
    return this.packingSvc.updateWeight(id, dto, actor);
  }

  async batchUpdateWeight(dto: BatchUpdateWeightDto, actor?: Actor) {
    return this.packingSvc.batchUpdateWeight(dto, actor);
  }

  async packBySkuQueue(sku?: string) {
    return this.packingSvc.packBySkuQueue(sku);
  }

  async packBySkuScan(dto: PackBySkuScanDto, actor?: Actor) {
    return this.packingSvc.packBySkuScan(dto, actor);
  }

  // ─── Action: Ship (签出发货) ────────────────────────────────────────

  async ship(id: string, body: ShipOutboundDto) {
    // Empty or whitespace-only means "not supplied", so the stored value still counts.
    const bodyCarrier = body?.carrier?.trim() || null;
    const bodyTracking = body?.trackingNo?.trim() || null;

    const shippedOrder = await this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({
        where: { id },
        include: { items: { include: { allocations: true } } },
      });
      if (!order) throw new NotFoundException('出库单不存在');
      assertWarehouseAccess(order.warehouseId);
      await this.assertNoActiveIntercept(tx, id);
      assertTransition(order.status, 'SHIPPED', OUTBOUND_TRANSITIONS, '出库单');

      const carrier = bodyCarrier ?? order.carrier;
      const trackingNo = bodyTracking ?? order.trackingNo;
      if (!carrier) throw new BadRequestException('缺少承运商：请选择承运商后再发货');
      if (!trackingNo) throw new BadRequestException('缺少跟踪号：请填写跟踪号后再发货');

      // PRD-306: Enforce strict trackingNo match when a Semi-Managed PLATFORM_PROVIDED label is bound
      // to prevent mislabeling penalties on Temu / TikTok Shop / SHEIN.
      if (tx.orderLabel?.findFirst) {
        const platformLabel = await tx.orderLabel.findFirst({
          where: {
            outboundOrderId: id,
            source: 'PLATFORM_PROVIDED',
            status: 'ACTIVE',
            trackingNo: { not: null },
          },
          select: { trackingNo: true, fileName: true },
        });
        if (
          platformLabel?.trackingNo &&
          platformLabel.trackingNo.trim().toUpperCase() !== trackingNo.trim().toUpperCase()
        ) {
          throw new BadRequestException(
            `半托管平台面单防错校验失败：扫描跟踪号「${trackingNo}」与订单绑定的平台官方单号「${platformLabel.trackingNo}」不一致，禁止发运`,
          );
        }
      }
      // Only a carrier chosen at ship time is checked: billing finds the freight card by
      // exact carrier name, so an off-list name would ship an order that can never be
      // priced. Stored carriers came from imports and may be legitimate legacy values.
      if (bodyCarrier && !(await this.listCarriers(tx)).includes(bodyCarrier)) {
        throw new BadRequestException(`承运商「${bodyCarrier}」不在可选列表中，请从下拉列表选择`);
      }

      // PRD-301: If carrier was deferred at allocation time (no carrier yet when allocated),
      // verify freight pricing & incremental prepaid funds before releasing physical stock.
      const prevSnap =
        order.pricingSnapshot && typeof order.pricingSnapshot === 'object' && !Array.isArray(order.pricingSnapshot)
          ? (order.pricingSnapshot as Record<string, unknown>)
          : null;
      if (
        prevSnap?.shippingDeferred === true &&
        order.pricingStatus !== 'MANUAL_OVERRIDE' &&
        tx.customer?.findUnique &&
        this.rateCards
      ) {
        if (typeof tx.$executeRaw === 'function') {
          await tx.$executeRaw`SELECT id FROM "Customer" WHERE id = ${order.customerId} FOR UPDATE`;
        }
        const customer = await tx.customer.findUnique({
          where: { id: order.customerId },
          select: {
            id: true,
            balance: true,
            frozenBalance: true,
            creditLimit: true,
            billingCurrency: true,
            customDimDivisor: true,
            enforcePrepaidHold: true,
          },
        });
        if (customer && customer.enforcePrepaidHold !== false) {
          const fullOrder = await tx.outboundOrder.findUnique({
            where: { id },
            include: {
              items: { include: { product: true } },
              warehouse: { select: { code: true, address: true } },
              labels: {
                select: {
                  status: true,
                  carrierAccount: { select: { ownerType: true } },
                },
              },
            },
          });
          if (fullOrder) {
            const reEst = await this.estimateOrderFreeze(
              tx,
              { ...(fullOrder as any), carrier },
              customer,
            );
            if (reEst.pricingStatus !== 'PRICED') {
              throw new BadRequestException(
                `发运前尾程核价失败（${reEst.pricingStatus}）：${reEst.reason ?? '请补全运费价卡或汇率后再发运'}`,
              );
            }
            const alreadyFrozen = round2(Number(order.estimatedFreezeAmount ?? 0));
            const newTotal = reEst.estimatedAmount ?? 0;
            const deltaFreeze = round2(Math.max(0, newTotal - alreadyFrozen));
            if (deltaFreeze > 0) {
              const availableFunds = round2(
                Number(customer.balance ?? 0) -
                  Number(customer.frozenBalance ?? 0) +
                  Number(customer.creditLimit ?? 0),
              );
              if (availableFunds < deltaFreeze) {
                throw new BadRequestException(
                  `发运前补冻尾程运费失败：需补冻 ${deltaFreeze} ${reEst.currency}，可用资金仅 ${availableFunds} ${reEst.currency}`,
                );
              }
              await tx.customer.update({
                where: { id: order.customerId },
                data: { frozenBalance: { increment: deltaFreeze } },
              });
              await tx.outboundOrder.update({
                where: { id },
                data: {
                  estimatedFreezeAmount: newTotal,
                  freezeCurrency: reEst.currency,
                  pricingStatus: reEst.pricingStatus,
                  pricingSnapshot: reEst.snapshot as any,
                },
              });
            }
          }
        }
      }

      // Claim PACKED -> SHIPPED first so concurrent ship() calls cannot double-deduct stock.
      const shippedAt = new Date();
      const claimed = await tx.outboundOrder.updateMany({
        where: { id, status: 'PACKED' },
        data: { status: 'SHIPPED', shippedAt, carrier, trackingNo },
      });
      if (claimed.count === 0) {
        const latest = await tx.outboundOrder.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? order.status, 'SHIPPED', OUTBOUND_TRANSITIONS, '出库单');
      }

      // Reserved stock physically leaves: frozen → gone (frozenQty & totalQty both decrease).
      for (const item of order.items) {
        for (const alloc of item.allocations) {
          const deducted = await tx.inventory.updateMany({
            where: {
              id: alloc.inventoryId,
              frozenQty: { gte: alloc.qty },
              totalQty: { gte: alloc.qty },
            },
            data: {
              frozenQty: { decrement: alloc.qty },
              totalQty: { decrement: alloc.qty },
            },
          });
          if (deducted.count === 0) {
            throw new BadRequestException(`库存扣减失败（allocation ${alloc.id} 冻结数量不足）`);
          }
          const postInv = await tx.inventory.findUniqueOrThrow({ where: { id: alloc.inventoryId } });

          await this.invTx.record(
            {
              warehouseId: postInv.warehouseId,
              customerId: postInv.customerId,
              productId: postInv.productId,
              locationId: postInv.locationId,
              batchNo: postInv.batchNo ?? undefined,
              type: 'OUTBOUND',
              qtyBefore: postInv.totalQty + alloc.qty,
              qtyChange: -alloc.qty,
              qtyAfter: postInv.totalQty,
              refType: 'OUTBOUND_ORDER',
              refId: order.id,
              refNo: order.orderNo,
              sourceKey: `SHIP:${alloc.id}`,
              reason: `出库发货(total) 出库单 ${order.orderNo}`,
            },
            tx,
          );
          await releaseLocationIfEmpty(tx, postInv.locationId);
        }
        const shippedQty = item.packedQty > 0 ? item.packedQty : item.requiredQty;
        await tx.outboundItem.update({
          where: { id: item.id },
          data: { shippedQty },
        });
      }

      const updated = await tx.outboundOrder.findUniqueOrThrow({ where: { id } });

      // Phase 2: Advance bound serial numbers to SHIPPED
      if (this.serials) {
        await this.serials.markOrderSerialsShippedInTx(tx, id, shippedAt);
      }

      // PRD-406: Preserve per-box tracking numbers on multi-parcel orders instead of overwriting
      // every box with the single order-level tracking number.
      const boxes = await tx.box.findMany({ where: { outboundOrderId: id, status: 'MEASURED' } });
      for (const b of boxes) {
        const boxTracking = b.trackingNo?.trim() || trackingNo;
        const boxCourier = b.courier?.trim() || carrier;
        await tx.box.update({
          where: { id: b.id },
          data: { status: 'SIGNED_OUT', signedOutAt: new Date(), courier: boxCourier, trackingNo: boxTracking },
        });
        await this.opLog.log(
          {
            entityType: 'BOX', entityId: b.id, action: 'SIGN_OUT',
            beforeData: { status: b.status },
            afterData: { status: 'SIGNED_OUT', trackingNo: boxTracking, courier: boxCourier },
            description: `箱子 ${b.boxNo} 随出库单 ${order.orderNo} 发货签出`,
          },
          tx,
        );
      }

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'SHIP',
          beforeData: { status: order.status, carrier: order.carrier, trackingNo: order.trackingNo },
          afterData: { status: 'SHIPPED', carrier, trackingNo },
          description: `出库单 ${order.orderNo} 签出发货（${carrier} ${trackingNo}）`,
        },
        tx,
      );

      if (this.integrations) {
        await this.integrations.enqueueEvent(
          {
            eventType: 'ORDER_SHIPPED',
            entityType: 'OUTBOUND_ORDER',
            entityId: id,
            warehouseId: order.warehouseId,
            customerId: order.customerId,
            payload: {
              orderNo: order.orderNo,
              customerRef: order.customerRef ?? null,
              carrier,
              trackingNo,
              boxTrackings: boxes.map((b) => ({
                boxNo: b.boxNo,
                trackingNo: b.trackingNo?.trim() || trackingNo,
                courier: b.courier?.trim() || carrier,
              })),
              ...(Array.isArray(order.sourceChannelOrderIds) && order.sourceChannelOrderIds.length > 0
                ? { sourceChannelOrderIds: order.sourceChannelOrderIds }
                : {}),
              shippedAt: shippedAt.toISOString(),
            },
          },
          tx,
        );
      }

      return updated;
    });

    // P0-3: Best-effort automatic Shopify fulfillment push outside DB transaction.
    if (
      this.shopifyFulfillment &&
      (shippedOrder.platformCode || '').toUpperCase() === 'SHOPIFY' &&
      shippedOrder.platformRef
    ) {
      await this.shopifyFulfillment.pushOrderFulfillment(shippedOrder.id);
    }

    return shippedOrder;
  }

  // ─── Action: Sign (物流确认) ────────────────────────────────────────

  async sign(id: string) {
    const order = await this.findOrThrow(id);
    assertTransition(order.status, 'SIGNED', OUTBOUND_TRANSITIONS, '出库单');

    const updated = await this.prisma.outboundOrder.update({
      where: { id },
      data: { status: 'SIGNED', signedAt: new Date() },
    });

    await this.opLog.log({
      entityType: 'OUTBOUND_ORDER', entityId: id, action: 'SIGN',
      beforeData: { status: order.status }, afterData: { status: 'SIGNED' },
      description: `出库单 ${order.orderNo} 物流确认`,
    });

    return updated;
  }

  // ─── Exceptions & Cancellation Delegates (OutboundExceptionsService) ─

  async markException(
    id: string,
    body: { type: string; reason?: string; locationCode?: string; inventoryId?: string },
  ) {
    return this.exceptionsSvc.markException(id, body);
  }

  async cancel(id: string) {
    return this.exceptionsSvc.cancel(id);
  }

  async pickingLists() {
    return this.exceptionsSvc.pickingLists();
  }

  async exceptions() {
    return this.exceptionsSvc.exceptions();
  }

  async resolveException(
    exceptionId: string,
    body: ResolveExceptionDto,
    actor: { role: string; sub?: string; email?: string },
  ) {
    return this.exceptionsSvc.resolveException(exceptionId, body, actor);
  }

  // ─── Labels & Platform Batch Delegates (OutboundLabelsBatchesService)

  async listCarriers(db: any = this.prisma): Promise<string[]> {
    return this.labelsBatchesSvc.listCarriers(db);
  }

  async listLabels(orderId: string) {
    return this.labelsBatchesSvc.listLabels(orderId);
  }

  async uploadLabel(orderId: string, dto: UploadOrderLabelDto, actor?: Actor) {
    return this.labelsBatchesSvc.uploadLabel(orderId, dto, actor);
  }

  async batchSignout(dto: BatchSignoutDto, actor?: Actor) {
    return this.labelsBatchesSvc.batchSignout(dto, actor, {
      ship: (id, body) => this.ship(id, body),
      sign: (id) => this.sign(id),
    });
  }

  async listPlatformBatches() {
    return this.labelsBatchesSvc.listPlatformBatches();
  }

  async assignPlatformBatch(dto: AssignPlatformBatchDto, actor?: Actor) {
    return this.labelsBatchesSvc.assignPlatformBatch(dto, actor);
  }

  private async findOrThrow(id: string) {
    const order = await this.prisma.outboundOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('出库单不存在');
    assertWarehouseAccess(order.warehouseId);
    return order;
  }
}