import { Injectable, NotFoundException, BadRequestException, ForbiddenException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OutboundOrderStatus } from '@prisma/client';
import { assertTransition, OUTBOUND_TRANSITIONS, statusLabel } from '../common/state-machine';
import { StaleStateException } from '../common/stale-state.exception';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { dailyPrefix, nextDocNo, isUniqueViolation } from '../common/doc-no';
import { approxBase64Bytes, MAX_LABEL_BYTES, sanitizeBase64Payload } from '../common/base64.util';
import { scopedWarehouseId, assertWarehouseAccess, resolveScopedWarehouseForWrite } from '../common/warehouse-scope';
import { releaseLocationIfEmpty } from '../common/location-status.util';
import { releaseOrderAllocations } from '../common/return-to-stock.util';
import { releaseOrderFundsHoldInTx } from '../common/wallet-hold.util';
import { computeChargeableWeight, DEFAULT_VOLUMETRIC_DIVISOR, kgToLb, kgToOz } from '../billing-charges/dim-weight';
import { normalizeDestination, parseWarehouseAddress } from '../common/destination';
import { SerialsService } from '../serials/serials.service';
import { WarehouseConfigService } from '../warehouse-config/warehouse-config.service';
import { LogisticsRulesService } from '../logistics/logistics-rules.service';
import { RateCardsService } from '../rate-cards/rate-cards.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { ShopifyFulfillmentService } from '../erp-connectors/shopify-fulfillment.service';
import { CreateOutboundOrderDto } from './dto/create-outbound-order.dto';
import { PickOutboundItemDto } from './dto/pick-outbound-item.dto';
import { PackOutboundItemDto } from './dto/pack-outbound-item.dto';
import { CompletePackingDto, PackagingConsumptionItemDto, PackingParcelDto } from './dto/complete-packing.dto';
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

// cm³ → volumetric kg; the divisor BoxesService.measure and billing use.
const BOX_VOL_DIVISOR = DEFAULT_VOLUMETRIC_DIVISOR;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;
const WEIGHT_SCALED_UNITS = new Set(['PER_KG', 'PER_LB', 'PER_OZ']);
const QTY_SCALED_UNITS = new Set(['PER_ITEM', 'PER_CARTON', 'PER_PALLET', 'PER_LABEL']);

/** Same roles as POST /outbound-orders/:id/cancel. */
const ORDER_CANCEL_ROLES = ['SUPER_ADMIN', 'WAREHOUSE_ADMIN'];
const ACTIVE_INTERCEPT_STATUSES = ['REQUESTED', 'LOGISTICS_NOTIFIED', 'WAREHOUSE_HOLDING'];

@Injectable()
export class OutboundOrdersService {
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
  ) {}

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
    const { items, ...fields } = body;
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

  private async estimateOrderFreeze(
    tx: any,
    order: {
      customerId: string;
      carrier?: string | null;
      recipientCountry?: string | null;
      recipientProvince?: string | null;
      recipientZip?: string | null;
      isOdaRemote?: boolean;
      totalWeightKg?: unknown;
      packageActualWeight?: unknown;
      packageLength?: unknown;
      packageWidth?: unknown;
      packageHeight?: unknown;
      warehouse?: { code?: string | null; address?: string | null } | null;
      labels?: Array<{ source?: string | null; status?: string | null; carrierAccount?: { ownerType?: string | null } | null }>;
      items: Array<{ requiredQty: number; product?: { weight?: unknown; length?: unknown; width?: unknown; height?: unknown } | null }>;
    },
    customer: { billingCurrency?: string | null; customDimDivisor?: number | null },
  ): Promise<{
    pricingStatus:
      | 'PRICED'
      | 'MISSING_WEIGHT'
      | 'RATE_CARD_MISSING'
      | 'QUOTE_ON_REQUEST'
      | 'FX_MISSING'
      | 'QUOTE_ERROR';
    estimatedAmount: number | null;
    currency: string;
    reason?: string;
    snapshot: Record<string, unknown>;
  }> {
    const billCurrency = (customer.billingCurrency || 'CAD').trim().toUpperCase();
    const now = new Date();
    const atIso = now.toISOString();

    if (!this.rateCards || typeof this.rateCards.quote !== 'function') {
      return {
        pricingStatus: 'QUOTE_ERROR',
        estimatedAmount: null,
        currency: billCurrency,
        reason: '价卡报价服务不可用，无法进行预付费冻结估算',
        snapshot: { at: atIso, currency: billCurrency, status: 'QUOTE_ERROR' },
      };
    }

    const dimPolicy =
      typeof this.rateCards.resolveDimPolicy === 'function'
        ? await this.rateCards.resolveDimPolicy({
            customerId: order.customerId,
            customDimDivisor: customer.customDimDivisor ?? null,
            type: 'SHIPPING',
            carrier: order.carrier ?? undefined,
            at: now,
          })
        : { dimDivisor: customer.customDimDivisor ?? BOX_VOL_DIVISOR, dimExemptionRatio: null };

    const itemActualWeight = order.items.reduce(
      (s, it) => s + Number(it.product?.weight ?? 0) * Number(it.requiredQty ?? 0),
      0,
    );
    const actualWeight =
      Number(order.packageActualWeight ?? 0) || Number(order.totalWeightKg ?? 0) || itemActualWeight;
    const itemVolCm3 = order.items.reduce((s, it) => {
      const l = Number(it.product?.length ?? 0);
      const w = Number(it.product?.width ?? 0);
      const h = Number(it.product?.height ?? 0);
      return s + (l > 0 && w > 0 && h > 0 ? l * w * h * Number(it.requiredQty ?? 0) : 0);
    }, 0);
    const hasPkgDims =
      Number(order.packageLength ?? 0) > 0 &&
      Number(order.packageWidth ?? 0) > 0 &&
      Number(order.packageHeight ?? 0) > 0;
    const weightKg = computeChargeableWeight({
      actualWeightKg: actualWeight,
      lengthCm: hasPkgDims ? Number(order.packageLength) : null,
      widthCm: hasPkgDims ? Number(order.packageWidth) : null,
      heightCm: hasPkgDims ? Number(order.packageHeight) : null,
      volumeCm3: hasPkgDims ? null : itemVolCm3 > 0 ? itemVolCm3 : null,
      dimDivisor: dimPolicy.dimDivisor,
      dimExemptionRatio: dimPolicy.dimExemptionRatio,
    }).chargeableWeightKg;

    if (weightKg <= 0) {
      return {
        pricingStatus: 'MISSING_WEIGHT',
        estimatedAmount: null,
        currency: billCurrency,
        reason: '订单与商品均缺少有效重量或尺寸，无法计算预冻结金额（禁止按 0 元放行）',
        snapshot: { at: atIso, currency: billCurrency, actualWeight, itemVolCm3, status: 'MISSING_WEIGHT' },
      };
    }

    const fxRows = tx?.currency?.findMany
      ? await tx.currency.findMany({ where: { isActive: true }, select: { code: true, exchangeRateToBase: true } })
      : [];
    const fxMap = new Map<string, number>();
    for (const r of fxRows as Array<{ code: string; exchangeRateToBase: unknown }>) {
      const rate = Number(r.exchangeRateToBase);
      if (Number.isFinite(rate) && rate > 0) fxMap.set(r.code.trim().toUpperCase(), rate);
    }

    const fxUsed: Array<{ from: string; to: string; rate: number; component: string }> = [];
    class FxMissingError extends Error {
      constructor(
        public readonly from: string,
        public readonly to: string,
        public readonly component: string,
      ) {
        super(`缺少有效汇率配置（${from} → ${to}，费项：${component}），禁止按 1:1 放行`);
      }
    }

    const toBillCurrency = (amt: number, src: string | null | undefined, component: string) => {
      const s = (src || billCurrency).trim().toUpperCase();
      if (s === billCurrency) return round2(amt);
      const fr = fxMap.get(s);
      const tr = fxMap.get(billCurrency);
      if (!fr || !tr) {
        throw new FxMissingError(s, billCurrency, component);
      }
      const rate = round4(fr / tr);
      fxUsed.push({ from: s, to: billCurrency, rate, component });
      return round2(amt * (fr / tr));
    };

    const quoteScaledStrict = async (
      dto: Record<string, unknown>,
      qtyScale: number,
      component: string,
      required: boolean,
    ): Promise<
      | { ok: true; amount: number; cardName?: string; sourceCurrency?: string }
      | {
          ok: false;
          status: 'RATE_CARD_MISSING' | 'QUOTE_ON_REQUEST' | 'FX_MISSING' | 'QUOTE_ERROR';
          reason: string;
        }
    > => {
      try {
        const probe = await this.rateCards!.quote({ ...(dto as any), quantity: 1 });
        if (probe.quoteOnRequest) {
          if (!required) return { ok: true, amount: 0 };
          return {
            ok: false,
            status: 'QUOTE_ON_REQUEST',
            reason: `${component}命中面议价（Quote on Request），需人工核价后放行`,
          };
        }
        if (probe.amount === null || probe.amount === undefined) {
          if (!required) return { ok: true, amount: 0 };
          return {
            ok: false,
            status: 'RATE_CARD_MISSING',
            reason: `${component}未匹配到有效价卡金额`,
          };
        }
        let q: Awaited<ReturnType<RateCardsService['quote']>> = probe;
        if (WEIGHT_SCALED_UNITS.has(probe.chargeUnit)) {
          const scaledWeight =
            probe.chargeUnit === 'PER_LB'
              ? kgToLb(weightKg)
              : probe.chargeUnit === 'PER_OZ'
                ? kgToOz(weightKg)
                : weightKg;
          if (scaledWeight > 0 && scaledWeight !== 1) {
            q = await this.rateCards!.quote({ ...(dto as any), quantity: scaledWeight });
          }
        } else if (QTY_SCALED_UNITS.has(probe.chargeUnit) && qtyScale > 0 && qtyScale !== 1) {
          q = await this.rateCards!.quote({ ...(dto as any), quantity: qtyScale });
        }
        if (q.quoteOnRequest) {
          if (!required) return { ok: true, amount: 0 };
          return {
            ok: false,
            status: 'QUOTE_ON_REQUEST',
            reason: `${component}按量缩放后为面议价，需人工核价后放行`,
          };
        }
        if (q.amount === null || q.amount === undefined) {
          if (!required) return { ok: true, amount: 0 };
          return {
            ok: false,
            status: 'RATE_CARD_MISSING',
            reason: `${component}按量缩放后未匹配到有效价卡金额`,
          };
        }
        return {
          ok: true,
          amount: toBillCurrency(q.amount, q.currency, component),
          cardName: q.rateCardName,
          sourceCurrency: q.currency,
        };
      } catch (err) {
        if (err instanceof FxMissingError) {
          return { ok: false, status: 'FX_MISSING', reason: err.message };
        }
        if (!required) return { ok: true, amount: 0 };
        const errMsg = err instanceof Error ? err.message : String(err);
        const isMissing = /未找到|不存在|未匹配|no active|not found/i.test(errMsg);
        return {
          ok: false,
          status: isMissing ? 'RATE_CARD_MISSING' : 'QUOTE_ERROR',
          reason: `${component}报价失败：${errMsg}`,
        };
      }
    };

    const totalPieces = order.items.reduce((s, it) => s + Number(it.requiredQty ?? 0), 0) || 1;
    let total = 0;

    // 1. Outbound handling (REQUIRED for prepaid hold) + optional extra pick
    const handlingRes = await quoteScaledStrict(
      {
        customerId: order.customerId,
        type: 'FULFILLMENT',
        itemCode: 'OUTBOUND_HANDLING',
        tierBasis: 'WEIGHT_KG',
        value: weightKg,
        at: atIso,
      },
      totalPieces,
      '出库操作费 (OUTBOUND_HANDLING)',
      true,
    );
    if (!handlingRes.ok) {
      return {
        pricingStatus: handlingRes.status,
        estimatedAmount: null,
        currency: billCurrency,
        reason: handlingRes.reason,
        snapshot: { at: atIso, currency: billCurrency, weightKg, failedComponent: 'OUTBOUND_HANDLING', status: handlingRes.status },
      };
    }
    total += handlingRes.amount;

    let extraPickAmount = 0;
    if (totalPieces > 1) {
      const extraQty = totalPieces - 1;
      const epRes = await quoteScaledStrict(
        {
          customerId: order.customerId,
          type: 'FULFILLMENT',
          itemCode: 'OUTBOUND_EXTRA_PICK',
          value: extraQty,
          quantity: extraQty,
          at: atIso,
        },
        extraQty,
        '出库续件费 (OUTBOUND_EXTRA_PICK)',
        false,
      );
      if (!epRes.ok) {
        return {
          pricingStatus: epRes.status,
          estimatedAmount: null,
          currency: billCurrency,
          reason: epRes.reason,
          snapshot: { at: atIso, currency: billCurrency, weightKg, failedComponent: 'OUTBOUND_EXTRA_PICK', status: epRes.status },
        };
      }
      extraPickAmount = epRes.amount;
      total += extraPickAmount;
    }

    // 2. Freight + live FuelSurchargeRate
    // Exempt warehouse freight if customer attached a BYOA label OR Semi-Managed PLATFORM_PROVIDED label.
    const isByoa = (order.labels ?? []).some(
      (l) =>
        l.status !== 'VOIDED' &&
        (l.source === 'PLATFORM_PROVIDED' || l.carrierAccount?.ownerType === 'CUSTOMER'),
    );
    const hasCarrier = Boolean(order.carrier?.trim());
    const hasZip = Boolean(order.recipientZip?.trim());
    const shippingDeferred = !isByoa && !hasCarrier;

    let freight = 0;
    let fuelAmount = 0;
    let freightCardName: string | undefined;
    if (!isByoa && hasCarrier && hasZip) {
      let origin: string | undefined;
      if (tx?.dictionary?.findMany && order.warehouse) {
        const rows = await tx.dictionary.findMany({
          where: { category: 'SHIPPING_ORIGIN_MAP', isActive: true },
          select: { code: true, label: true },
        });
        const map = new Map<string, string>(
          (rows as Array<{ code: string; label: string }>).map((r) => [r.code.trim().toUpperCase(), r.label.trim()]),
        );
        if (order.warehouse.code) {
          origin = map.get(order.warehouse.code.trim().toUpperCase());
        }
        if (!origin && order.warehouse.address) {
          const parsed = parseWarehouseAddress(order.warehouse.address);
          if (parsed.countryCode && parsed.jurisdiction) {
            origin = map.get(`${parsed.countryCode}/${parsed.jurisdiction}`.toUpperCase());
          }
        }
      }
      const freightRes = await quoteScaledStrict(
        {
          customerId: order.customerId,
          type: 'SHIPPING',
          carrier: order.carrier ?? undefined,
          origin,
          destination: order.recipientZip,
          tierBasis: 'WEIGHT_KG',
          value: weightKg,
          at: atIso,
        },
        1,
        `尾程运费 (${order.carrier})`,
        true,
      );
      if (!freightRes.ok) {
        return {
          pricingStatus: freightRes.status,
          estimatedAmount: null,
          currency: billCurrency,
          reason: freightRes.reason,
          snapshot: {
            at: atIso,
            currency: billCurrency,
            weightKg,
            carrier: order.carrier,
            destination: order.recipientZip,
            failedComponent: 'SHIPPING',
            status: freightRes.status,
          },
        };
      }
      freight = freightRes.amount;
      freightCardName = freightRes.cardName;
      total += freight;

      if (freight > 0 && order.carrier && tx?.fuelSurchargeRate?.findFirst) {
        const fuel = await tx.fuelSurchargeRate.findFirst({
          where: {
            carrier: { equals: order.carrier.trim(), mode: 'insensitive' },
            isActive: true,
            effectiveFrom: { lte: now },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
          },
          orderBy: { effectiveFrom: 'desc' },
        });
        if (fuel) {
          fuelAmount = round2((freight * Number(fuel.ratePct)) / 100);
          total += fuelAmount;
        }
      }
    }

    // 3. ODA Remote Area surcharge (strict FX check)
    let odaAmount = 0;
    if (!isByoa && order.isOdaRemote && order.recipientZip && tx?.odaRemoteArea?.findMany) {
      const dest = normalizeDestination(order.recipientCountry, order.recipientProvince);
      if (dest.countryCode) {
        const compactPostal = order.recipientZip.replace(/\s+/g, '').toUpperCase();
        const carrierKey = (order.carrier ?? '').trim().toUpperCase();
        const candidates = await tx.odaRemoteArea.findMany({
          where: {
            countryCode: dest.countryCode,
            isActive: true,
            carrierCode: { in: carrierKey ? [carrierKey, ''] : [''] },
          },
        });
        const matched = (candidates as Array<{
          postalPrefix: string;
          carrierCode: string;
          surchargeAmount: unknown;
          currency: string;
        }>)
          .filter((c) => compactPostal.startsWith(c.postalPrefix.replace(/\s+/g, '').toUpperCase()))
          .sort((a, b) => {
            const aSpec = a.carrierCode ? 1 : 0;
            const bSpec = b.carrierCode ? 1 : 0;
            if (bSpec !== aSpec) return bSpec - aSpec;
            return b.postalPrefix.length - a.postalPrefix.length;
          });
        if (matched[0]?.surchargeAmount != null) {
          try {
            odaAmount = toBillCurrency(Number(matched[0].surchargeAmount), matched[0].currency, 'ODA 偏远附加费');
            total += odaAmount;
          } catch (err) {
            if (err instanceof FxMissingError) {
              return {
                pricingStatus: 'FX_MISSING',
                estimatedAmount: null,
                currency: billCurrency,
                reason: err.message,
                snapshot: { at: atIso, currency: billCurrency, weightKg, failedComponent: 'ODA_REMOTE', status: 'FX_MISSING' },
              };
            }
            throw err;
          }
        }
      }
    }

    return {
      pricingStatus: 'PRICED',
      estimatedAmount: round2(total),
      currency: billCurrency,
      snapshot: {
        at: atIso,
        currency: billCurrency,
        weightKg,
        dimDivisor: dimPolicy.dimDivisor,
        handling: handlingRes.amount,
        handlingCard: handlingRes.cardName ?? null,
        extraPick: extraPickAmount,
        freight,
        freightCard: freightCardName ?? null,
        fuel: fuelAmount,
        oda: odaAmount,
        isByoa,
        shippingDeferred,
        fxUsed,
        estimatedTotal: round2(total),
      },
    };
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
      let freezeAmount = 0;
      let freezeCurrency: string | null = null;
      let pricingStatus: string | null = null;
      let pricingSnapshot: Record<string, unknown> | null = null;
      if (tx.customer?.findUnique) {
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
          orderBy: [
            { expiryDate: { sort: 'asc', nulls: 'last' } },
            { inboundDate: 'asc' },
            { createdAt: 'asc' },
          ],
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

      const newPickedQty = item.pickedQty + Number(body.qty);
      if (newPickedQty > item.requiredQty) {
        throw new BadRequestException(
          `拣货数量超出需求：已拣 ${item.pickedQty}，本次 ${body.qty}，需求 ${item.requiredQty}`,
        );
      }

      const updated = await tx.outboundItem.update({
        where: { id: item.id },
        data: { pickedQty: newPickedQty },
      });

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'PICK',
          beforeData: { sku: body.sku, pickedQty: item.pickedQty },
          afterData: { sku: body.sku, pickedQty: newPickedQty, requiredQty: item.requiredQty },
          description: `出库单 ${order.orderNo} 拣货 ${body.sku} × ${body.qty}（${newPickedQty}/${item.requiredQty}）`,
        },
        tx,
      );

      // Recomputed over the freshly written row so the caller can tell, in one
      // round trip, whether completePicking will now be accepted.
      const allPicked = order.items.every((i) =>
        i.id === item.id ? newPickedQty >= i.requiredQty : i.pickedQty >= i.requiredQty,
      );

      return {
        orderId: order.id,
        orderNo: order.orderNo,
        sku: body.sku,
        pickedQty: updated.pickedQty,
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

  // ─── Action: Start Packing (开始打包) ──────────────────────────────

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

      const updatedItem = await tx.outboundItem.update({
        where: { id: item.id },
        data: { packedQty: item.packedQty + qty },
      });

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'PACK',
          beforeData: { sku: body.sku, packedQty: item.packedQty },
          afterData: { sku: body.sku, packedQty: updatedItem.packedQty, requiredQty: item.requiredQty },
          description: `出库单 ${order.orderNo} 打包 ${body.sku} × ${qty}（${updatedItem.packedQty}/${item.requiredQty}）`,
        },
        tx,
      );

      return {
        orderId: order.id,
        orderNo: order.orderNo,
        sku: body.sku,
        packedQty: updatedItem.packedQty,
        requiredQty: item.requiredQty,
        boxNo: body.boxNo ?? null,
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
    return { weight, lengthCm, widthCm, heightCm, pieces };
  }

  async completePacking(id: string, body: CompletePackingDto) {
    let parcels: Array<{
      weight: number;
      lengthCm: number | null;
      widthCm: number | null;
      heightCm: number | null;
      pieces?: number;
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
    }>,
    packagingMaterials: PackagingConsumptionItemDto[] = [],
  ) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({
        where: { id },
        include: { items: { include: { product: true } } },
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

      const totalPackedPieces = order.items.reduce((s, i) => s + i.packedQty, 0);
      const isMulti = parcels.length > 1;
      const parcelCalcs = parcels.map((p) => {
        const volWeight = p.lengthCm !== null
          ? round3((p.lengthCm * p.widthCm! * p.heightCm!) / BOX_VOL_DIVISOR)
          : null;
        const chargeWeight = round3(Math.max(volWeight ?? 0, p.weight));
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
        const box = await tx.box.create({
          data: {
            boxNo,
            outboundOrderId: id,
            pieces: p.pieces ?? (isMulti ? 0 : totalPackedPieces),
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

      // The order's box leaves with it.
      const boxes = await tx.box.findMany({ where: { outboundOrderId: id, status: 'MEASURED' } });
      for (const b of boxes) {
        await tx.box.update({
          where: { id: b.id },
          data: { status: 'SIGNED_OUT', signedOutAt: new Date(), courier: carrier, trackingNo },
        });
        await this.opLog.log(
          {
            entityType: 'BOX', entityId: b.id, action: 'SIGN_OUT',
            beforeData: { status: b.status },
            afterData: { status: 'SIGNED_OUT', trackingNo, courier: carrier },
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

  // ─── Action: Mark Exception ─────────────────────────────────────────

  async markException(
    id: string,
    body: { type: string; reason?: string; locationCode?: string; inventoryId?: string },
  ) {
    // exceptionNo is generated inside the transaction, so a unique-constraint clash
    // is only recoverable by re-running the whole transaction.
    const MAX_TRIES = 5;

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const order = await tx.outboundOrder.findUnique({ where: { id } });
          if (!order) throw new NotFoundException('出库单不存在');
          assertWarehouseAccess(order.warehouseId);
          assertTransition(order.status, 'EXCEPTION', OUTBOUND_TRANSITIONS, '出库单');

          const stage = order.status === 'SHIPPED' ? 'POST_SHIP' : 'PRE_SHIP';
          const reasonText = body.reason?.trim() || body.type || null;

          const claimed = await tx.outboundOrder.updateMany({
            where: {
              id,
              status: { in: ['PENDING', 'ALLOCATED', 'WAVE_ASSIGNED', 'PICKING', 'PICKED', 'PACKING', 'PACKED', 'SHIPPED'] },
            },
            data: { status: 'EXCEPTION', exceptionReason: reasonText },
          });
          if (claimed.count === 0) {
            const latest = await tx.outboundOrder.findUnique({ where: { id }, select: { status: true } });
            if (!latest) throw new NotFoundException('出库单不存在');
            throw new StaleStateException(
              `出库单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, latest.status)}」，无法执行此操作。请刷新页面。`,
            );
          }

          // Collect allocated inventory rows BEFORE releasing allocations if this is a SHORT_PICK,
          // so we can freeze the suspect bin(s) and trigger a SPOT cycle count.
          const isShortPick = stage === 'PRE_SHIP' && body.type?.trim().toUpperCase() === 'SHORT_PICK';
          const shortPickInventoryIds = new Set<string>();
          if (isShortPick) {
            const itemsWithAllocs = await tx.outboundItem.findMany({
              where: { outboundOrderId: id },
              include: {
                allocations: {
                  include: {
                    inventory: { include: { location: { select: { code: true } } } },
                  },
                },
              },
            });
            const targetLoc = body.locationCode?.trim().toUpperCase();
            const targetInvId = body.inventoryId?.trim();
            for (const item of itemsWithAllocs) {
              const isUnpicked = (item.pickedQty ?? 0) < item.requiredQty;
              for (const alloc of item.allocations ?? []) {
                if (targetInvId) {
                  if (alloc.inventoryId === targetInvId) shortPickInventoryIds.add(alloc.inventoryId);
                } else if (targetLoc) {
                  const locCode = alloc.inventory?.location?.code?.toUpperCase();
                  if (locCode === targetLoc) shortPickInventoryIds.add(alloc.inventoryId);
                } else if (isUnpicked || item.pickedQty === 0) {
                  shortPickInventoryIds.add(alloc.inventoryId);
                }
              }
            }
          }

          let releaseRes = {
            unfrozenQty: 0,
            returnToStockQty: 0,
            createdPutawayTasks: [] as Array<{ id: string; taskNo: string; productId: string; qty: number }>,
            voidedBoxes: 0,
          };
          if (stage === 'PRE_SHIP') {
            // Remove any wave membership (updating orderCount) & release reservations
            // (unpicked unfreezes in place; picked/packed creates RETURN_TO_STOCK putaway tasks).
            const memberships = await tx.waveOrder.findMany({ where: { outboundOrderId: id } });
            if (memberships.length) {
              await tx.waveOrder.deleteMany({ where: { outboundOrderId: id } });
              await tx.wave.updateMany({
                where: { id: { in: memberships.map((m: { waveId: string }) => m.waveId) } },
                data: { orderCount: { decrement: 1 } },
              });
            }
            releaseRes = await this.releaseAllocations(tx, order);
            await releaseOrderFundsHoldInTx(tx, this.opLog, {
              orderId: order.id,
              orderNo: order.orderNo,
              customerId: order.customerId,
              reason: `发运前异常 ${body.type}`,
            });
          }

          // Per-day sequential exceptionNo from the highest existing number for
          // today's prefix — delete-safe, unlike the old count()+1.
          const prefix = dailyPrefix('EX');
          const last = await tx.outboundException.findFirst({
            where: { exceptionNo: { startsWith: prefix } },
            orderBy: { exceptionNo: 'desc' },
            select: { exceptionNo: true },
          });
          const exceptionNo = nextDocNo(prefix, last?.exceptionNo ?? null);

          await tx.outboundException.create({
            data: {
              exceptionNo,
              outboundOrderId: id,
              type: body.type,
              stage,
              reason: body.reason,
              status: 'OPEN',
            },
          });

          // P1 #2: On SHORT_PICK, freeze suspect bin inventory so retry allocates from another bin,
          // and auto-create a SPOT StockCount so the short bin is reconciled before unfreezing.
          const frozenInventoryIds = [...shortPickInventoryIds];
          let triggeredStockCountNo: string | null = null;
          if (isShortPick && frozenInventoryIds.length > 0) {
            await tx.inventory.updateMany({
              where: { id: { in: frozenInventoryIds } },
              data: { inventoryStatus: 'FROZEN' },
            });

            if (typeof tx.stockCount?.create === 'function') {
              const frozenRows = await tx.inventory.findMany({
                where: { id: { in: frozenInventoryIds } },
                select: {
                  id: true,
                  locationId: true,
                  productId: true,
                  customerId: true,
                  batchNo: true,
                  totalQty: true,
                },
              });
              if (frozenRows.length > 0) {
                if (typeof tx.$executeRaw === 'function') {
                  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('stock_count_no'))`;
                }
                const scPrefix = dailyPrefix('SC');
                const lastSc = await tx.stockCount.findFirst({
                  where: { countNo: { startsWith: scPrefix } },
                  orderBy: { countNo: 'desc' },
                  select: { countNo: true },
                });
                const countNo = nextDocNo(scPrefix, lastSc?.countNo ?? null);
                const createdSc = await tx.stockCount.create({
                  data: {
                    countNo,
                    warehouseId: order.warehouseId,
                    type: 'SPOT',
                    blind: true,
                    isOpening: false,
                    status: 'DRAFT',
                    scopeNote: `短拣异常自动触发：${order.orderNo} / ${exceptionNo}`,
                    remark: body.reason?.trim() || '短拣冻结库位抽盘',
                    lines: {
                      create: frozenRows.map((inv) => ({
                        inventoryId: inv.id,
                        locationId: inv.locationId,
                        productId: inv.productId,
                        customerId: inv.customerId,
                        batchNo: inv.batchNo ?? null,
                        snapshotQty: inv.totalQty,
                        status: 'PENDING',
                      })),
                    },
                  },
                });
                triggeredStockCountNo = createdSc.countNo;
                await this.opLog.log(
                  {
                    entityType: 'STOCK_COUNT',
                    entityId: createdSc.id,
                    action: 'CREATE',
                    afterData: {
                      countNo: createdSc.countNo,
                      type: 'SPOT',
                      triggerExceptionNo: exceptionNo,
                      orderNo: order.orderNo,
                      frozenInventoryIds,
                    },
                    description: `短拣异常 ${exceptionNo} 自动冻结库位库存并生成抽盘单 ${createdSc.countNo}`,
                  },
                  tx,
                );
              }
            }
          }

          const updated = await tx.outboundOrder.findUniqueOrThrow({ where: { id } });

          await this.opLog.log(
            {
              entityType: 'OUTBOUND_ORDER', entityId: id, action: 'EXCEPTION',
              beforeData: { status: order.status },
              afterData: {
                status: 'EXCEPTION',
                stage,
                exceptionNo,
                type: body.type,
                reason: body.reason ?? null,
                frozenInventoryIds,
                triggeredStockCountNo,
                returnToStockQty: releaseRes.returnToStockQty,
                createdPutawayTasks: releaseRes.createdPutawayTasks.map((t) => t.taskNo),
              },
              description: `出库单 ${order.orderNo} 标记${stage === 'POST_SHIP' ? '发运后' : ''}异常 ${exceptionNo}（${body.type}${body.reason ? `：${body.reason}` : ''}）`,
            },
            tx,
          );

          if (this.integrations) {
            await this.integrations.enqueueEvent(
              {
                eventType: 'ORDER_EXCEPTION',
                entityType: 'OUTBOUND_ORDER',
                entityId: id,
                warehouseId: order.warehouseId,
                customerId: order.customerId,
                payload: {
                  orderNo: order.orderNo,
                  exceptionNo,
                  stage,
                  type: body.type,
                  reason: body.reason ?? null,
                },
              },
              tx,
            );
          }

          return {
            ...updated,
            frozenInventoryIds,
            triggeredStockCountNo,
            createdPutawayTasks: releaseRes.createdPutawayTasks,
          };
        });
      } catch (e) {
        if (isUniqueViolation(e) && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    throw new BadRequestException('生成异常单号冲突，请重试');
  }

  // ─── Action: Cancel (取消) ──────────────────────────────────────────

  async cancel(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.outboundOrder.findUnique({ where: { id } });
      if (!order) throw new NotFoundException('出库单不存在');
      assertWarehouseAccess(order.warehouseId);
      if (order.shippedAt) {
        throw new BadRequestException('已发运出库单不可取消，请通过发运后异常处理（恢复在途/理赔结案/转退货）');
      }
      const postShipEx = await tx.outboundException.findFirst({
        where: { outboundOrderId: id, stage: 'POST_SHIP' },
        select: { id: true },
      });
      if (postShipEx) {
        throw new BadRequestException('存在发运后异常的出库单不可直接取消，请在异常管理中处理');
      }
      assertTransition(order.status, 'CANCELLED', OUTBOUND_TRANSITIONS, '出库单');

      const claimed = await tx.outboundOrder.updateMany({
        where: { id, shippedAt: null, status: { in: ['PENDING', 'ON_HOLD_FUNDS', 'ON_HOLD_PRICING', 'ALLOCATED', 'WAVE_ASSIGNED', 'EXCEPTION'] } },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      });
      if (claimed.count === 0) {
        const latest = await tx.outboundOrder.findUnique({ where: { id }, select: { status: true } });
        if (!latest) throw new NotFoundException('出库单不存在');
        throw new StaleStateException(
          `出库单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, latest.status)}」，无法执行此操作。请刷新页面。`,
        );
      }

      // Remove any wave link (updating orderCount) so wave release/cancel never deadlocks on a CANCELLED member.
      const memberships = await tx.waveOrder.findMany({ where: { outboundOrderId: id } });
      if (memberships.length) {
        await tx.waveOrder.deleteMany({ where: { outboundOrderId: id } });
        await tx.wave.updateMany({
          where: { id: { in: memberships.map((m: { waveId: string }) => m.waveId) } },
          data: { orderCount: { decrement: 1 } },
        });
      }

      // Release any reservations back to available stock and release wallet freeze.
      await this.releaseAllocations(tx, order);
      await releaseOrderFundsHoldInTx(tx, this.opLog, {
        orderId: order.id,
        orderNo: order.orderNo,
        customerId: order.customerId,
        reason: '出库单取消',
      });
      if (this.serials) {
        await this.serials.releaseOrderSerialsInTx(tx, id);
      }

      const updated = await tx.outboundOrder.findUniqueOrThrow({ where: { id } });

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER', entityId: id, action: 'CANCEL',
          beforeData: { status: order.status }, afterData: { status: 'CANCELLED' },
          description: `出库单 ${order.orderNo} 已取消`,
        },
        tx,
      );

      if (this.integrations) {
        await this.integrations.enqueueEvent(
          {
            eventType: 'ORDER_CANCELLED',
            entityType: 'OUTBOUND_ORDER',
            entityId: id,
            warehouseId: order.warehouseId,
            customerId: order.customerId,
            payload: {
              orderNo: order.orderNo,
              customerRef: order.customerRef ?? null,
              previousStatus: order.status,
            },
          },
          tx,
        );
      }

      return updated;
    });
  }

  // ─── Queries ────────────────────────────────────────────────────────

  /**
   * Carrier names an operator may choose at ship time: the carriers of ACTIVE
   * SHIPPING rate cards. Names only — prices, zones and customer assignments are
   * finance data and never leave this method. Billing matches OutboundOrder.carrier
   * to a card by exact name, so offering only these names keeps shipped orders
   * priceable. `db` lets ship() run the same lookup inside its transaction.
   */
  async listCarriers(db: any = this.prisma): Promise<string[]> {
    const rows: Array<{ carrier: string | null }> = await db.rateCard.findMany({
      where: { type: 'SHIPPING', status: 'ACTIVE', carrier: { not: null } },
      select: { carrier: true },
      distinct: ['carrier'],
      orderBy: { carrier: 'asc' },
    });
    return rows.map((r) => r.carrier).filter((c): c is string => !!c);
  }

  async pickingLists() {
    const wh = scopedWarehouseId();
    const orders = await this.prisma.outboundOrder.findMany({
      where: {
        status: { in: ['ALLOCATED', 'WAVE_ASSIGNED', 'PICKING'] },
        ...(wh ? { warehouseId: wh } : {}),
      },
      include: { customer: true, items: true },
      orderBy: { createdAt: 'desc' },
    });

    return orders.map((o) => ({
      id: `PL-${o.id}`,
      orderId: o.id,
      orderNo: o.orderNo,
      customerName: o.customer?.name || 'Unknown',
      status: o.status,
      lineCount: o.items.length,
      createdAt: o.createdAt,
    }));
  }

  async exceptions() {
    const wh = scopedWarehouseId();
    const exceptions = await this.prisma.outboundException.findMany({
      where: wh ? { outboundOrder: { warehouseId: wh } } : undefined,
      include: { outboundOrder: true },
      orderBy: { createdAt: 'desc' },
    });

    return exceptions.map((ex) => ({
      id: ex.id,
      exceptionNo: ex.exceptionNo,
      outboundOrderId: ex.outboundOrderId,
      orderNo: ex.outboundOrder?.orderNo ?? null,
      carrier: ex.outboundOrder?.carrier ?? null,
      trackingNo: ex.outboundOrder?.trackingNo ?? null,
      type: ex.type,
      stage: ex.stage,
      reason: ex.reason,
      status: ex.status,
      resolutionAction: ex.resolutionAction,
      resolution: ex.resolution,
      resolvedAt: ex.resolvedAt,
      resolvedBy: ex.resolvedBy,
      claimAmount: ex.claimAmount !== null && ex.claimAmount !== undefined ? Number(ex.claimAmount) : null,
      createdAt: ex.createdAt,
    }));
  }

  /**
   * Handle an outbound exception: close it AND decide the order's fate in one step.
   *
   * PRE_SHIP:
   *   RETRY  → order back to PENDING with pick/pack progress & measurements reset
   *   CANCEL → order CANCELLED (admins only)
   * POST_SHIP (P1-05):
   *   RESUME_SHIPPED → order back to SHIPPED
   *   CLAIM_CLOSED   → order SIGNED with optional claimAmount (admins only)
   *   CREATE_RETURN  → creates a linked ReturnOrder (EXPECTED) and marks order SIGNED
   */
  async resolveException(
    exceptionId: string,
    body: ResolveExceptionDto,
    actor: { role: string; sub?: string; email?: string },
  ) {
    const action = body?.action;
    if (!['RETRY', 'CANCEL', 'RESUME_SHIPPED', 'CLAIM_CLOSED', 'CREATE_RETURN'].includes(action)) {
      throw new BadRequestException('请选择有效的处理方式');
    }
    if (action === 'CANCEL' && !ORDER_CANCEL_ROLES.includes(actor.role)) {
      throw new ForbiddenException('只有仓库管理员可以取消订单，请选择重试或联系管理员');
    }
    if (action === 'CLAIM_CLOSED' && !ORDER_CANCEL_ROLES.includes(actor.role)) {
      throw new ForbiddenException('只有仓库管理员可以执行理赔结案');
    }
    const resolution = body.resolution?.trim() || null;
    const claimAmount =
      action === 'CLAIM_CLOSED' && body.claimAmount !== undefined && body.claimAmount !== null
        ? Number(body.claimAmount)
        : null;
    if (claimAmount !== null && (!Number.isFinite(claimAmount) || claimAmount < 0)) {
      throw new BadRequestException('理赔金额不能为负数');
    }

    const MAX_TRIES = 5;
    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const ex = await tx.outboundException.findUnique({
            where: { id: exceptionId },
            include: { outboundOrder: { include: { items: true } } },
          });
          if (!ex) throw new NotFoundException('异常记录不存在');
          assertWarehouseAccess(ex.outboundOrder.warehouseId);
          if (ex.status !== 'OPEN') throw new StaleStateException('该异常已被处理，请刷新页面。');

          const stage = ex.stage || 'PRE_SHIP';
          if (stage === 'PRE_SHIP' && action !== 'RETRY' && action !== 'CANCEL') {
            throw new BadRequestException('发运前异常仅支持重试（RETRY）或取消订单（CANCEL）');
          }
          if (
            stage === 'POST_SHIP' &&
            action !== 'RESUME_SHIPPED' &&
            action !== 'CLAIM_CLOSED' &&
            action !== 'CREATE_RETURN'
          ) {
            throw new BadRequestException(
              '发运后异常仅支持恢复在途（RESUME_SHIPPED）、理赔结案（CLAIM_CLOSED）或转退货单（CREATE_RETURN）',
            );
          }

          const order = ex.outboundOrder;
          let orderStatus = order.status;
          let returnOrder: { id: string; returnNo: string } | null = null;
          const now = new Date();

          // Atomically claim the OPEN exception row first so concurrent resolutions serialize
          // and at most one caller can mutate the order or create a ReturnOrder.
          const claimedEx = await tx.outboundException.updateMany({
            where: { id: exceptionId, status: 'OPEN' },
            data: {
              status: 'RESOLVED',
              resolutionAction: action,
              resolution,
              resolvedAt: now,
              resolvedBy: actor.email ?? actor.sub ?? null,
              claimAmount,
            },
          });
          if (claimedEx.count === 0) {
            throw new StaleStateException('该异常已被处理，请刷新页面。');
          }

          if (stage === 'PRE_SHIP') {
            if (order.status === 'CANCELLED') {
              if (action === 'RETRY') throw new StaleStateException('该订单已被取消，无法重试。请刷新页面。');
            } else if (order.status !== 'EXCEPTION') {
              throw new StaleStateException(
                `订单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, order.status)}」，不在异常中。请刷新页面。`,
              );
            } else {
              orderStatus = action === 'RETRY' ? 'PENDING' : 'CANCELLED';
              assertTransition(order.status, orderStatus, OUTBOUND_TRANSITIONS, '出库单');
              if (action === 'RETRY') {
                await tx.outboundItem.updateMany({
                  where: { outboundOrderId: order.id },
                  data: { pickedQty: 0, packedQty: 0 },
                });
              }
              const claimedOrd = await tx.outboundOrder.updateMany({
                where: { id: order.id, status: 'EXCEPTION' },
                data:
                  action === 'RETRY'
                    ? {
                        status: 'PENDING',
                        packageActualWeight: null,
                        packageLength: null,
                        packageWidth: null,
                        packageHeight: null,
                        packageBillingWeight: null,
                        allocatedAt: null,
                        pickingStartedAt: null,
                        pickedAt: null,
                        packingStartedAt: null,
                        packedAt: null,
                      }
                    : { status: 'CANCELLED', cancelledAt: now },
              });
              if (claimedOrd.count === 0) {
                const latestOrd = await tx.outboundOrder.findUnique({
                  where: { id: order.id },
                  select: { status: true },
                });
                throw new StaleStateException(
                  `订单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, latestOrd?.status ?? order.status)}」，不在异常中。请刷新页面。`,
                );
              }
            }

            const memberships = await tx.waveOrder.findMany({ where: { outboundOrderId: order.id } });
            if (memberships.length) {
              await tx.waveOrder.deleteMany({ where: { outboundOrderId: order.id } });
              await tx.wave.updateMany({
                where: { id: { in: memberships.map((m: { waveId: string }) => m.waveId) } },
                data: { orderCount: { decrement: 1 } },
              });
            }
          } else {
            // POST_SHIP
            if (order.status !== 'EXCEPTION') {
              throw new StaleStateException(
                `订单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, order.status)}」，不在异常中。请刷新页面。`,
              );
            }
            orderStatus = action === 'RESUME_SHIPPED' ? 'SHIPPED' : 'SIGNED';
            assertTransition(order.status, orderStatus, OUTBOUND_TRANSITIONS, '出库单');

            const claimedPostOrd = await tx.outboundOrder.updateMany({
              where: { id: order.id, status: 'EXCEPTION' },
              data:
                action === 'RESUME_SHIPPED'
                  ? { status: 'SHIPPED' }
                  : { status: 'SIGNED', signedAt: now },
            });
            if (claimedPostOrd.count === 0) {
              const latestOrd = await tx.outboundOrder.findUnique({
                where: { id: order.id },
                select: { status: true },
              });
              throw new StaleStateException(
                `订单当前状态为「${statusLabel(OUTBOUND_TRANSITIONS, latestOrd?.status ?? order.status)}」，不在异常中。请刷新页面。`,
              );
            }

            if (action === 'CREATE_RETURN') {
              const prefix = dailyPrefix('RTN');
              const lastRet = await tx.returnOrder.findFirst({
                where: { returnNo: { startsWith: prefix } },
                orderBy: { returnNo: 'desc' },
                select: { returnNo: true },
              });
              const returnNo = nextDocNo(prefix, lastRet?.returnNo ?? null);
              const expectedQty = order.items.reduce((s, i) => s + i.requiredQty, 0);
              const createdRet = await tx.returnOrder.create({
                data: {
                  returnNo,
                  warehouseId: order.warehouseId,
                  customerId: order.customerId,
                  outboundOrderId: order.id,
                  originalOrderNo: order.orderNo,
                  carrier: order.carrier,
                  trackingNo: order.trackingNo,
                  reason: resolution || ex.reason || ex.type,
                  status: 'EXPECTED',
                  expectedQty,
                  createdBy: actor.email ?? actor.sub ?? null,
                  items: {
                    create: order.items.map((i) => ({
                      productId: i.productId,
                      expectedQty: i.requiredQty,
                    })),
                  },
                },
              });
              returnOrder = { id: createdRet.id, returnNo: createdRet.returnNo };
              await this.opLog.log(
                {
                  entityType: 'RETURN_ORDER',
                  entityId: createdRet.id,
                  action: 'CREATE',
                  beforeData: {},
                  afterData: {
                    returnNo,
                    outboundOrderId: order.id,
                    originalOrderNo: order.orderNo,
                    status: 'EXPECTED',
                    expectedQty,
                  },
                  description: `发运后异常 ${ex.exceptionNo} 转生成退货单 ${returnNo}（原单 ${order.orderNo}）`,
                  operatorId: actor.sub,
                },
                tx,
              );
            }
          }

          const updated = await tx.outboundException.findUniqueOrThrow({
            where: { id: exceptionId },
          });

          const actionLabels: Record<string, string> = {
            RETRY: '重试',
            CANCEL: '取消订单',
            RESUME_SHIPPED: '恢复在途',
            CLAIM_CLOSED: '理赔结案',
            CREATE_RETURN: '转退货单',
          };
          const actionLabel = actionLabels[action] ?? action;

          await this.opLog.log(
            {
              entityType: 'OUTBOUND_EXCEPTION',
              entityId: exceptionId,
              action: 'RESOLVE',
              beforeData: { status: 'OPEN', stage },
              afterData: {
                status: 'RESOLVED',
                stage,
                action,
                resolution,
                claimAmount,
                returnNo: returnOrder?.returnNo ?? null,
              },
              description: `异常 ${ex.exceptionNo}（出库单 ${order.orderNo}）已处理：${actionLabel}${claimAmount !== null ? `，理赔 ${claimAmount}` : ''}${resolution ? `，${resolution}` : ''}`,
              operatorId: actor.sub,
            },
            tx,
          );
          if (orderStatus !== order.status) {
            await this.opLog.log(
              {
                entityType: 'OUTBOUND_ORDER',
                entityId: order.id,
                action: action === 'RETRY' ? 'EXCEPTION_RETRY' : action === 'CANCEL' ? 'CANCEL' : action,
                beforeData: { status: order.status },
                afterData: {
                  status: orderStatus,
                  stage,
                  action,
                  resolution,
                  claimAmount,
                  exceptionNo: ex.exceptionNo,
                  returnNo: returnOrder?.returnNo ?? null,
                },
                description: `出库单 ${order.orderNo} 异常处理：${actionLabel}`,
                operatorId: actor.sub,
              },
              tx,
            );
          }

          return {
            id: updated.id,
            exceptionNo: updated.exceptionNo,
            orderNo: order.orderNo,
            stage,
            type: updated.type,
            reason: updated.reason,
            status: updated.status,
            resolutionAction: updated.resolutionAction,
            resolution: updated.resolution,
            resolvedAt: updated.resolvedAt,
            resolvedBy: updated.resolvedBy,
            claimAmount: claimAmount,
            orderStatus,
            returnOrderId: returnOrder?.id ?? null,
            returnNo: returnOrder?.returnNo ?? null,
            createdAt: updated.createdAt,
          };
        });
      } catch (e) {
        if (isUniqueViolation(e) && attempt < MAX_TRIES) continue;
        throw e;
      }
    }

    throw new BadRequestException('生成退货单号冲突，请重试');
  }

  // ─── Helper ─────────────────────────────────────────────────────────

  /**
   * Return every reservation made for this order back to available stock and
   * delete its OutboundAllocation rows. Idempotent: orders with no allocations
   * (e.g. cancelled from PENDING, or already-released via EXCEPTION) are no-ops,
   * so EXCEPTION→PENDING re-allocation and EXCEPTION→CANCELLED never double-count.
   * Must run inside a transaction (tx).
   */
  private async releaseAllocations(
    tx: any,
    order: { id: string; orderNo: string; warehouseId: string; status: string },
  ) {
    return releaseOrderAllocations(tx, this.invTx, this.opLog, {
      order,
      refType: 'OUTBOUND_ORDER',
      refId: order.id,
      refNo: order.orderNo,
      unfreezeReason: `释放预留(available) 出库单 ${order.orderNo}`,
      returnReason: `已下架订单释放待回库上架 出库单 ${order.orderNo}`,
    });
  }

  // ─── Phase 1: Weight Update, Label Upload, Bulk Signout, Pack-by-SKU, Platform Batches ───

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

  async batchSignout(dto: BatchSignoutDto, actor?: Actor) {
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
          await this.sign(order.id);
          results.push({ ref, orderId: order.id, orderNo: order.orderNo, status: 'SIGNED_OUT' });
        } else if (order.status === 'PACKED') {
          await this.ship(order.id, {});
          if (actor?.role === 'SUPER_ADMIN' || actor?.role === 'WAREHOUSE_ADMIN') {
            await this.sign(order.id);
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

    const target = queue[0];

    // Never fabricate a fallback weight (0.5kg / 0.1kg) — billing depends on actual weight.
    const explicitWeight =
      dto.weightKg !== undefined && dto.weightKg !== null ? Number(dto.weightKg) : null;
    if (explicitWeight !== null && (!Number.isFinite(explicitWeight) || explicitWeight <= 0)) {
      throw new BadRequestException('包裹实重（weightKg）必须大于 0');
    }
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

    // Execute PICKED/PACKING -> PACKED + box creation atomically in one transaction so a failure
    // never leaves the order half-packed.
    let completed: any;
    for (let attempt = 1; ; attempt++) {
      try {
        completed = await this.prisma.$transaction(async (tx) => {
          const order = await tx.outboundOrder.findUnique({
            where: { id: target.orderId },
            include: { items: { include: { product: true } } },
          });
          if (!order) throw new NotFoundException('出库单不存在');
          assertWarehouseAccess(order.warehouseId);
          await this.assertNoActiveIntercept(tx, order.id);

          if (order.status === 'PICKED') {
            assertTransition(order.status, 'PACKING', OUTBOUND_TRANSITIONS, '出库单');
            assertTransition('PACKING', 'PACKED', OUTBOUND_TRANSITIONS, '出库单');
          } else {
            assertTransition(order.status, 'PACKED', OUTBOUND_TRANSITIONS, '出库单');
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
            throw new StaleStateException('出库单当前状态已变更，无法极速打包。请刷新页面。');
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
        break;
      } catch (e) {
        if (!isUniqueViolation(e) || attempt >= 5) throw e;
      }
    }

    return {
      orderId: target.orderId,
      orderNo: target.orderNo,
      warehouseId: completed?.warehouseId ?? target.warehouseId ?? null,
      sku: target.sku,
      packedQty: target.requiredQty,
      remainingInQueue: queue.length - 1,
      order: completed,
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

  private async findOrThrow(id: string) {
    const order = await this.prisma.outboundOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('出库单不存在');
    assertWarehouseAccess(order.warehouseId);
    return order;
  }
}