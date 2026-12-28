import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { OutboundOrdersService } from '../outbound-orders/outbound-orders.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { decryptSecret, encryptSecret, maskSecretHint } from '../common/crypto-box';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  assertSafeExternalUrlSync,
  assertValidShopifyDomain,
  safeExternalFetch,
} from '../common/safe-http.util';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import { approxBase64Bytes, MAX_LABEL_BYTES, sanitizeBase64Payload } from '../common/base64.util';
import {
  computeBundleAvailableQty,
  resolveChannelSkuLines,
  type IncomingChannelLine,
} from './sku-resolver';
import {
  CreateChannelSkuMappingDto,
  CreateErpAppDto,
  ErpCreateOrderDto,
  ErpCreateReceivingOrderDto,
  ErpCreateReturnOrderDto,
  ErpCreateSkuDto,
  ErpUploadPlatformLabelDto,
  ResolveSkuMappingsDto,
  UpdateErpAppDto,
} from './dto/erp-connectors.dto';
import { ShopifyFulfillmentService } from './shopify-fulfillment.service';
import { InboundWebhookLogService } from './inbound-webhook-log.service';
import { createDefaultConnectorRegistry } from '../connector-sdk';

const SHOPIFY_API_VERSION = '2025-01';
const DEFAULT_TIMEOUT_MS = 15_000;

const APP_SAFE_SELECT = {
  id: true,
  customerId: true,
  customer: { select: { id: true, code: true, name: true } },
  defaultWarehouseId: true,
  defaultWarehouse: { select: { id: true, code: true, name: true } },
  platform: true,
  shopDomainOrAppId: true,
  credentialHint: true,
  webhookSecretHint: true,
  shopifyLocationId: true,
  syncOrdersEnabled: true,
  syncStockEnabled: true,
  lastOrderSyncAt: true,
  lastStockSyncAt: true,
  lastError: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface ShopifyOrderPayload {
  id: number | string;
  name?: string;
  order_number?: number | string;
  financial_status?: string;
  currency?: string;
  total_price?: string | number;
  note?: string | null;
  email?: string | null;
  phone?: string | null;
  shipping_address?: {
    name?: string;
    first_name?: string;
    last_name?: string;
    company?: string;
    phone?: string;
    address1?: string;
    address2?: string;
    city?: string;
    province?: string;
    province_code?: string;
    zip?: string;
    country?: string;
    country_code?: string;
  } | null;
  shipping_lines?: Array<{ title?: string; code?: string }>;
  line_items?: Array<{
    sku?: string | null;
    name?: string;
    quantity?: number;
    price?: string | number;
    fulfillable_quantity?: number;
  }>;
}

@Injectable()
export class ErpConnectorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly outboundOrders: OutboundOrdersService,
    private readonly integrations: IntegrationsService,
    private readonly shopifyFulfillment: ShopifyFulfillmentService,
    @Optional() private readonly inboundWebhookLog?: InboundWebhookLogService,
  ) {}

  private formatApp(row: any) {
    return {
      ...row,
      customerCode: row.customer?.code ?? null,
      customerName: row.customer?.name ?? null,
      customer: undefined,
      warehouseCode: row.defaultWarehouse?.code ?? null,
      warehouseName: row.defaultWarehouse?.name ?? null,
      defaultWarehouse: undefined,
    };
  }

  private normalizeDomain(raw: string): string {
    return raw.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
  }

  // ─── 1. ErpIntegrationApp CRUD ────────────────────────────────────────

  async listApps(
    query?: { customerId?: string; platform?: string },
    options?: { portalCustomerId?: string },
  ) {
    const where: Record<string, unknown> = {};
    if (options?.portalCustomerId) {
      where.customerId = options.portalCustomerId;
    } else {
      const wh = scopedWarehouseId();
      if (wh === NO_WAREHOUSE_SENTINEL) return [];
      if (wh) where.defaultWarehouseId = wh;
      if (query?.customerId?.trim()) where.customerId = query.customerId.trim();
    }
    if (query?.platform?.trim()) where.platform = query.platform.trim().toUpperCase();

    const rows = await this.prisma.erpIntegrationApp.findMany({
      where,
      select: APP_SAFE_SELECT,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => this.formatApp(r));
  }

  async createApp(dto: CreateErpAppDto, actor?: { sub?: string }, forcedCustomerId?: string) {
    const customerId = forcedCustomerId?.trim() || dto.customerId?.trim();
    if (!customerId) throw new BadRequestException('必须指定归属货主 customerId');
    if (!forcedCustomerId) {
      assertWarehouseAccess(dto.defaultWarehouseId);
    }

    const [customer, warehouse] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } }),
      this.prisma.warehouse.findUnique({ where: { id: dto.defaultWarehouseId }, select: { id: true } }),
    ]);
    if (!customer) throw new NotFoundException('货主不存在');
    if (!warehouse) throw new NotFoundException('默认履约仓库不存在');

    const platform = dto.platform.toUpperCase();
    let shopDomainOrAppId: string;
    if (platform === 'SHOPIFY') {
      shopDomainOrAppId = assertValidShopifyDomain(dto.shopDomainOrAppId);
    } else if (platform === 'WOOCOMMERCE') {
      const normalized = this.normalizeDomain(dto.shopDomainOrAppId);
      assertSafeExternalUrlSync(`https://${normalized}`, { allowHttp: false });
      shopDomainOrAppId = normalized;
    } else {
      shopDomainOrAppId = dto.shopDomainOrAppId.trim();
    }

    const encryptedCredentials = dto.credentials?.trim() ? encryptSecret(dto.credentials.trim()) : null;
    const credentialHint = dto.credentials?.trim() ? maskSecretHint(dto.credentials.trim()) : null;
    const webhookSecretEncrypted = dto.webhookSecret?.trim()
      ? encryptSecret(dto.webhookSecret.trim())
      : null;
    const webhookSecretHint = dto.webhookSecret?.trim()
      ? maskSecretHint(dto.webhookSecret.trim())
      : null;

    try {
      const created = await this.prisma.erpIntegrationApp.create({
        data: {
          customerId,
          defaultWarehouseId: dto.defaultWarehouseId,
          platform,
          shopDomainOrAppId,
          encryptedCredentials,
          credentialHint,
          webhookSecretEncrypted,
          webhookSecretHint,
          shopifyLocationId: dto.shopifyLocationId?.trim() || null,
          syncOrdersEnabled: dto.syncOrdersEnabled ?? true,
          syncStockEnabled: dto.syncStockEnabled ?? true,
          status: 'ACTIVE',
        },
        select: APP_SAFE_SELECT,
      });

      await this.opLog.log({
        entityType: 'ERP_INTEGRATION_APP',
        entityId: created.id,
        action: 'CREATE',
        afterData: { customerId, platform, shopDomainOrAppId, defaultWarehouseId: dto.defaultWarehouseId },
        description: `新增外部连接器 ${platform}（${shopDomainOrAppId}）`,
        operatorId: actor?.sub,
      });

      return this.formatApp(created);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`该货主已绑定相同的 ${platform} 应用（${shopDomainOrAppId}）`);
      }
      throw err;
    }
  }

  async updateApp(
    id: string,
    dto: UpdateErpAppDto,
    actor?: { sub?: string },
    scopedCustomerId?: string,
  ) {
    const existing = await this.prisma.erpIntegrationApp.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('外部连接器不存在');
    if (scopedCustomerId && existing.customerId !== scopedCustomerId) {
      throw new NotFoundException('外部连接器不存在');
    }
    if (!scopedCustomerId) {
      assertWarehouseAccess(existing.defaultWarehouseId);
    }

    if (dto.defaultWarehouseId) {
      if (!scopedCustomerId) {
        assertWarehouseAccess(dto.defaultWarehouseId);
      }
      const wh = await this.prisma.warehouse.findUnique({
        where: { id: dto.defaultWarehouseId },
        select: { id: true },
      });
      if (!wh) throw new NotFoundException('默认履约仓库不存在');
    }

    const updated = await this.prisma.erpIntegrationApp.update({
      where: { id },
      data: {
        ...(dto.defaultWarehouseId !== undefined ? { defaultWarehouseId: dto.defaultWarehouseId } : {}),
        ...(dto.credentials?.trim()
          ? {
              encryptedCredentials: encryptSecret(dto.credentials.trim()),
              credentialHint: maskSecretHint(dto.credentials.trim()),
              status: dto.status ?? 'ACTIVE',
              lastError: null,
            }
          : {}),
        ...(dto.webhookSecret?.trim()
          ? {
              webhookSecretEncrypted: encryptSecret(dto.webhookSecret.trim()),
              webhookSecretHint: maskSecretHint(dto.webhookSecret.trim()),
            }
          : {}),
        ...(dto.shopifyLocationId !== undefined
          ? { shopifyLocationId: dto.shopifyLocationId?.trim() || null }
          : {}),
        ...(dto.syncOrdersEnabled !== undefined ? { syncOrdersEnabled: dto.syncOrdersEnabled } : {}),
        ...(dto.syncStockEnabled !== undefined ? { syncStockEnabled: dto.syncStockEnabled } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
      },
      select: APP_SAFE_SELECT,
    });

    await this.opLog.log({
      entityType: 'ERP_INTEGRATION_APP',
      entityId: id,
      action: 'UPDATE',
      afterData: { status: updated.status, syncOrdersEnabled: updated.syncOrdersEnabled },
      description: `更新外部连接器 ${updated.platform}（${updated.shopDomainOrAppId}）`,
      operatorId: actor?.sub,
    });
    return this.formatApp(updated);
  }

  async deleteApp(id: string, actor?: { sub?: string }, scopedCustomerId?: string) {
    const existing = await this.prisma.erpIntegrationApp.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('外部连接器不存在');
    if (scopedCustomerId && existing.customerId !== scopedCustomerId) {
      throw new NotFoundException('外部连接器不存在');
    }
    if (!scopedCustomerId) {
      assertWarehouseAccess(existing.defaultWarehouseId);
    }
    await this.prisma.erpIntegrationApp.delete({ where: { id } });
    await this.opLog.log({
      entityType: 'ERP_INTEGRATION_APP',
      entityId: id,
      action: 'DELETE',
      beforeData: { platform: existing.platform, shopDomainOrAppId: existing.shopDomainOrAppId },
      description: `删除外部连接器 ${existing.platform}（${existing.shopDomainOrAppId}）`,
      operatorId: actor?.sub,
    });
    return { deleted: true, id };
  }

  // ─── 2. ChannelSkuMapping CRUD & Bundle Resolver ──────────────────────

  async listSkuMappings(query?: { customerId?: string; platform?: string; externalSkuCode?: string }) {
    const where: Record<string, unknown> = {};
    if (query?.customerId?.trim()) where.customerId = query.customerId.trim();
    if (query?.platform?.trim()) where.platform = query.platform.trim().toUpperCase();
    if (query?.externalSkuCode?.trim()) {
      where.externalSkuCode = { contains: query.externalSkuCode.trim(), mode: 'insensitive' };
    }
    const rows = await this.prisma.channelSkuMapping.findMany({
      where,
      include: {
        customer: { select: { id: true, code: true, name: true } },
        product: { select: { id: true, sku: true, name: true, externalSkuId: true } },
      },
      orderBy: [{ externalSkuCode: 'asc' }, { createdAt: 'desc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      customerId: r.customerId,
      customerCode: r.customer?.code ?? null,
      customerName: r.customer?.name ?? null,
      platform: r.platform,
      externalSkuCode: r.externalSkuCode,
      productId: r.productId,
      productSku: r.product?.sku ?? null,
      productName: r.product?.name ?? null,
      bundleMultiplier: r.bundleMultiplier,
      externalInventoryItemId: (r as { externalInventoryItemId?: string | null }).externalInventoryItemId ?? null,
      createdAt: r.createdAt,
    }));
  }

  async createSkuMapping(
    dto: CreateChannelSkuMappingDto,
    actor?: { sub?: string },
    forcedCustomerId?: string,
  ) {
    const customerId = forcedCustomerId?.trim() || dto.customerId?.trim();
    if (!customerId) throw new BadRequestException('必须指定归属货主 customerId');

    const product = await this.prisma.product.findUnique({
      where: { id: dto.productId },
      select: { id: true, sku: true, customerId: true },
    });
    if (!product) throw new NotFoundException('仓内物理商品不存在');
    if (product.customerId !== customerId) {
      throw new BadRequestException('物理商品归属货主与映射货主不一致，禁止跨货主映射');
    }

    const platform = (dto.platform || 'ALL').toUpperCase();
    const externalSkuCode = dto.externalSkuCode.trim();
    const bundleMultiplier = Math.max(1, Number(dto.bundleMultiplier ?? 1));

    try {
      const created = await this.prisma.channelSkuMapping.create({
        data: {
          customerId,
          platform,
          externalSkuCode,
          productId: product.id,
          bundleMultiplier,
          externalInventoryItemId: dto.externalInventoryItemId?.trim() || null,
        },
        include: {
          product: { select: { id: true, sku: true, name: true } },
        },
      });
      await this.opLog.log({
        entityType: 'CHANNEL_SKU_MAPPING',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          customerId,
          platform,
          externalSkuCode,
          productSku: product.sku,
          bundleMultiplier,
        },
        description: `创建 SKU 映射 [${platform}] ${externalSkuCode} -> ${product.sku} × ${bundleMultiplier}`,
        operatorId: actor?.sub,
      });
      return {
        ...created,
        productSku: created.product?.sku ?? null,
        productName: created.product?.name ?? null,
        product: undefined,
      };
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`映射 [${platform}] ${externalSkuCode} -> ${product.sku} 已存在`);
      }
      throw err;
    }
  }

  async deleteSkuMapping(id: string, actor?: { sub?: string }, scopedCustomerId?: string) {
    const existing = await this.prisma.channelSkuMapping.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('SKU 映射记录不存在');
    if (scopedCustomerId && existing.customerId !== scopedCustomerId) {
      throw new NotFoundException('SKU 映射记录不存在');
    }
    await this.prisma.channelSkuMapping.delete({ where: { id } });
    await this.opLog.log({
      entityType: 'CHANNEL_SKU_MAPPING',
      entityId: id,
      action: 'DELETE',
      beforeData: {
        platform: existing.platform,
        externalSkuCode: existing.externalSkuCode,
        productId: existing.productId,
      },
      description: `删除 SKU 映射 ${existing.externalSkuCode}`,
      operatorId: actor?.sub,
    });
    return { deleted: true, id };
  }

  async resolveSkusForCustomer(
    customerId: string,
    platform: string,
    incoming: IncomingChannelLine[],
  ) {
    const plat = (platform || 'ALL').trim().toUpperCase();
    const [mappings, products] = await Promise.all([
      this.prisma.channelSkuMapping.findMany({
        where: {
          customerId,
          platform: plat === 'ALL' ? 'ALL' : { in: [plat, 'ALL'] },
        },
        include: { product: { select: { id: true, sku: true } } },
      }),
      this.prisma.product.findMany({
        where: { customerId },
        select: { id: true, sku: true, externalSkuId: true },
      }),
    ]);

    return resolveChannelSkuLines({
      platform: plat,
      incoming,
      mappings: mappings.map((m) => ({
        platform: m.platform,
        externalSkuCode: m.externalSkuCode,
        productId: m.productId,
        productSku: m.product.sku,
        bundleMultiplier: m.bundleMultiplier,
      })),
      directProducts: products,
    });
  }

  async previewResolve(dto: ResolveSkuMappingsDto, forcedCustomerId?: string) {
    const customerId = forcedCustomerId?.trim() || dto.customerId?.trim();
    if (!customerId) throw new BadRequestException('必须指定 customerId');
    return this.resolveSkusForCustomer(
      customerId,
      dto.platform || 'ALL',
      dto.items.map((i) => ({ skuCode: i.skuCode, qty: i.qty })),
    );
  }

  // ─── 3. Open ERP Compatibility Gateway (店小秘 / 领星 / 马帮 / 妙手) ──

  async erpGetShippingMethods(customerId: string) {
    const [warehouses, products] = await Promise.all([
      this.prisma.warehouse.findMany({
        where: { isActive: true },
        select: { id: true, code: true, name: true, timezone: true },
        orderBy: { code: 'asc' },
      }),
      this.prisma.logisticsProduct.findMany({
        where: { isActive: true },
        include: { provider: { select: { code: true, name: true } } },
        orderBy: { code: 'asc' },
      }),
    ]);

    return {
      customerId,
      warehouses,
      shippingMethods: products.map((p) => ({
        code: p.code,
        name: p.name,
        carrierCode: p.provider?.code ?? null,
        carrierName: p.provider?.name ?? null,
        countryScope: p.countryScope,
        maxWeightKg: p.maxWeightKg != null ? Number(p.maxWeightKg) : null,
        maxLengthCm: p.maxLengthCm != null ? Number(p.maxLengthCm) : null,
      })),
    };
  }

  async erpCreateSku(customerId: string, dto: ErpCreateSkuDto, actor?: { sub?: string }) {
    const sku = dto.sku.trim();
    const existing = await this.prisma.product.findUnique({
      where: { customerId_sku: { customerId, sku } },
    });

    const product = existing
      ? await this.prisma.product.update({
          where: { id: existing.id },
          data: {
            name: dto.name.trim(),
            nameEn: dto.nameEn?.trim() ?? existing.nameEn,
            barcode: dto.barcode?.trim() ?? existing.barcode,
            externalSkuId: dto.externalSkuCode?.trim() ?? existing.externalSkuId,
            ...(dto.weightKg !== undefined ? { weight: dto.weightKg } : {}),
            ...(dto.lengthCm !== undefined ? { length: dto.lengthCm } : {}),
            ...(dto.widthCm !== undefined ? { width: dto.widthCm } : {}),
            ...(dto.heightCm !== undefined ? { height: dto.heightCm } : {}),
            ...(dto.hsCode !== undefined ? { hsCode: dto.hsCode.trim() || null } : {}),
            ...(dto.originCountry !== undefined ? { originCountry: dto.originCountry.trim().toUpperCase() || null } : {}),
            ...(dto.declaredValue !== undefined ? { declaredValue: dto.declaredValue } : {}),
            ...(dto.currency !== undefined ? { currency: dto.currency.trim().toUpperCase() } : {}),
          },
        })
      : await this.prisma.product.create({
          data: {
            sku,
            name: dto.name.trim(),
            nameZh: dto.name.trim(),
            nameEn: dto.nameEn?.trim() || null,
            customerId,
            barcode: dto.barcode?.trim() || null,
            externalSkuId: dto.externalSkuCode?.trim() || null,
            weight: dto.weightKg ?? null,
            length: dto.lengthCm ?? null,
            width: dto.widthCm ?? null,
            height: dto.heightCm ?? null,
            hsCode: dto.hsCode?.trim() || null,
            originCountry: dto.originCountry?.trim().toUpperCase() || null,
            declaredValue: dto.declaredValue ?? null,
            currency: (dto.currency?.trim() || 'USD').toUpperCase(),
          },
        });

    // Optional auto-mapping when ERP externalSkuCode differs from physical SKU
    const extCode = dto.externalSkuCode?.trim();
    if (extCode && extCode.toUpperCase() !== sku.toUpperCase()) {
      const plat = (dto.platform?.trim() || 'ALL').toUpperCase();
      await this.prisma.channelSkuMapping.upsert({
        where: {
          customerId_platform_externalSkuCode_productId: {
            customerId,
            platform: plat,
            externalSkuCode: extCode,
            productId: product.id,
          },
        },
        update: {},
        create: {
          customerId,
          platform: plat,
          externalSkuCode: extCode,
          productId: product.id,
          bundleMultiplier: 1,
        },
      });
    }

    await this.opLog.log({
      entityType: 'PRODUCT',
      entityId: product.id,
      action: existing ? 'ERP_UPDATE_SKU' : 'ERP_CREATE_SKU',
      afterData: { sku: product.sku, customerId, externalSkuCode: extCode ?? null },
      description: `开放 ERP 网关${existing ? '更新' : '建档'} SKU ${product.sku}`,
      operatorId: actor?.sub,
    });

    return {
      created: !existing,
      productId: product.id,
      sku: product.sku,
      externalSkuId: product.externalSkuId,
      name: product.name,
    };
  }

  async erpGetInventory(
    customerId: string,
    query?: { warehouseCode?: string; sku?: string; platform?: string },
  ) {
    let warehouseIdFilter: string | undefined;
    if (query?.warehouseCode?.trim()) {
      const wh = await this.prisma.warehouse.findUnique({
        where: { code: query.warehouseCode.trim() },
        select: { id: true },
      });
      if (!wh) throw new NotFoundException(`仓库编码 ${query.warehouseCode} 不存在`);
      warehouseIdFilter = wh.id;
    }

    const invRows = await this.prisma.inventory.findMany({
      where: {
        customerId,
        ...(warehouseIdFilter ? { warehouseId: warehouseIdFilter } : {}),
      },
      include: {
        warehouse: { select: { id: true, code: true, name: true } },
        product: { select: { id: true, sku: true, name: true, externalSkuId: true } },
      },
    });

    // Aggregate physical inventory by (warehouseId, productId)
    type AggRow = {
      warehouseId: string;
      warehouseCode: string;
      productId: string;
      sku: string;
      externalSkuId: string | null;
      productName: string;
      availableQty: number;
      frozenQty: number;
      totalQty: number;
    };
    const aggMap = new Map<string, AggRow>();
    const availByWhProd = new Map<string, Map<string, number>>();

    for (const r of invRows) {
      const key = `${r.warehouseId}::${r.productId}`;
      const cur = aggMap.get(key) ?? {
        warehouseId: r.warehouseId,
        warehouseCode: r.warehouse.code,
        productId: r.productId,
        sku: r.product.sku,
        externalSkuId: r.product.externalSkuId,
        productName: r.product.name,
        availableQty: 0,
        frozenQty: 0,
        totalQty: 0,
      };
      cur.availableQty += Number(r.availableQty);
      cur.frozenQty += Number(r.frozenQty);
      cur.totalQty += Number(r.totalQty);
      aggMap.set(key, cur);

      let prodMap = availByWhProd.get(r.warehouse.code);
      if (!prodMap) {
        prodMap = new Map<string, number>();
        availByWhProd.set(r.warehouse.code, prodMap);
      }
      prodMap.set(r.productId, (prodMap.get(r.productId) ?? 0) + Number(r.availableQty));
    }

    const skuFilter = query?.sku?.trim().toUpperCase();
    const physicalStock = Array.from(aggMap.values()).filter(
      (r) =>
        !skuFilter ||
        r.sku.toUpperCase() === skuFilter ||
        (r.externalSkuId && r.externalSkuId.toUpperCase() === skuFilter),
    );

    // Compute fulfillable sets for mapped external / bundle SKUs
    const mappings = await this.prisma.channelSkuMapping.findMany({
      where: {
        customerId,
        ...(query?.platform?.trim()
          ? { platform: { in: [query.platform.trim().toUpperCase(), 'ALL'] } }
          : {}),
      },
      include: { product: { select: { sku: true } } },
    });

    const groupedBundles = new Map<string, typeof mappings>();
    for (const m of mappings) {
      const k = `${m.platform}::${m.externalSkuCode}`;
      const list = groupedBundles.get(k) ?? [];
      list.push(m);
      groupedBundles.set(k, list);
    }

    const mappedBundles: Array<{
      platform: string;
      externalSkuCode: string;
      warehouseCode: string;
      availableSets: number;
      components: Array<{ productSku: string; multiplier: number }>;
    }> = [];

    for (const [, rules] of groupedBundles.entries()) {
      const first = rules[0];
      if (skuFilter && first.externalSkuCode.toUpperCase() !== skuFilter) continue;
      for (const [whCode, prodAvailMap] of availByWhProd.entries()) {
        mappedBundles.push({
          platform: first.platform,
          externalSkuCode: first.externalSkuCode,
          warehouseCode: whCode,
          availableSets: computeBundleAvailableQty(rules, prodAvailMap),
          components: rules.map((r) => ({ productSku: r.product.sku, multiplier: r.bundleMultiplier })),
        });
      }
    }

    return {
      customerId,
      physicalStock,
      mappedBundles,
    };
  }

  private async resolveWarehouseForErp(
    customerId: string,
    warehouseId?: string,
    warehouseCode?: string,
    platform?: string,
  ): Promise<string> {
    if (warehouseId?.trim()) {
      const wh = await this.prisma.warehouse.findUnique({ where: { id: warehouseId.trim() }, select: { id: true } });
      if (!wh) throw new NotFoundException('指定仓库不存在');
      return wh.id;
    }
    if (warehouseCode?.trim()) {
      const wh = await this.prisma.warehouse.findUnique({ where: { code: warehouseCode.trim() }, select: { id: true } });
      if (!wh) throw new NotFoundException(`仓库编码 ${warehouseCode} 不存在`);
      return wh.id;
    }
    const app = await this.prisma.erpIntegrationApp.findFirst({
      where: {
        customerId,
        status: 'ACTIVE',
        ...(platform ? { platform: platform.toUpperCase() } : {}),
      },
      select: { defaultWarehouseId: true },
    });
    if (app?.defaultWarehouseId) return app.defaultWarehouseId;

    const firstWh = await this.prisma.warehouse.findFirst({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (!firstWh) throw new BadRequestException('未指定发货仓库且系统无可用活跃仓库');
    return firstWh.id;
  }

  async erpCreateOrder(customerId: string, dto: ErpCreateOrderDto, actor?: { sub?: string }) {
    const platform = (dto.platform?.trim() || 'CUSTOM_ERP').toUpperCase();
    const referenceNo = dto.referenceNo.trim();
    const platformRef = dto.platformOrderNo?.trim() || referenceNo;

    // Idempotency guard: prevent duplicate outbound orders on ERP retries
    const existing = await this.prisma.outboundOrder.findFirst({
      where: {
        customerId,
        OR: [{ customerRef: referenceNo }, { platformRef }],
        status: { not: 'CANCELLED' },
      },
      select: { id: true, orderNo: true, status: true, trackingNo: true, carrier: true },
    });
    if (existing) {
      return {
        duplicate: true,
        orderId: existing.id,
        orderNo: existing.orderNo,
        status: existing.status,
        carrier: existing.carrier,
        trackingNo: existing.trackingNo,
      };
    }

    const resolved = await this.resolveSkusForCustomer(
      customerId,
      platform,
      dto.items.map((it) => ({
        skuCode: it.skuCode,
        qty: it.qty,
        declaredValue: it.declaredValue,
        currency: it.currency,
      })),
    );
    if (resolved.unresolvedSkus.length > 0) {
      throw new BadRequestException(
        `以下外部 SKU 未找到对应仓内商品或 ChannelSkuMapping 映射：${resolved.unresolvedSkus.join(', ')}`,
      );
    }

    const warehouseId = await this.resolveWarehouseForErp(
      customerId,
      dto.warehouseId,
      dto.warehouseCode,
      platform,
    );

    const created = await this.outboundOrders.create({
      customerId,
      warehouseId,
      customerRef: referenceNo,
      platformRef,
      platformCode: platform,
      platformChannel: dto.platformChannel?.trim().toUpperCase() || platform,
      shipByDeadlineAt: dto.shipByDeadlineAt,
      orderSource: `ERP_${platform}`,
      carrier: dto.shippingMethod?.trim() || undefined,
      serviceName: dto.shippingMethod?.trim() || undefined,
      recipientName: dto.recipientName.trim(),
      recipientCompany: dto.recipientCompany?.trim() || undefined,
      recipientPhone: dto.recipientPhone?.trim() || undefined,
      recipientEmail: dto.recipientEmail?.trim() || undefined,
      recipientCountry: dto.recipientCountry.trim().toUpperCase(),
      recipientProvince: dto.recipientProvince?.trim() || undefined,
      recipientCity: dto.recipientCity?.trim() || undefined,
      recipientZip: dto.recipientZip?.trim() || undefined,
      recipientAddress1: dto.recipientAddress1.trim(),
      recipientAddress2: dto.recipientAddress2?.trim() || undefined,
      remark: dto.remark?.trim() || undefined,
      creator: actor?.sub || `erp:${platform}`,
      items: resolved.lines.map((l) => ({
        productId: l.productId,
        requiredQty: l.requiredQty,
        ...(l.declaredValue !== undefined ? { declaredValue: l.declaredValue } : {}),
        ...(l.currency ? { currency: l.currency } : {}),
      })),
    });

    return {
      duplicate: false,
      orderId: created.id,
      orderNo: created.orderNo,
      status: created.status,
      resolvedLines: resolved.lines,
    };
  }

  async erpCancelOrder(customerId: string, refOrId: string) {
    const key = refOrId.trim();
    const order = await this.prisma.outboundOrder.findFirst({
      where: {
        customerId,
        OR: [{ id: key }, { orderNo: key }, { customerRef: key }, { platformRef: key }],
      },
      select: { id: true, orderNo: true, status: true },
    });
    if (!order) {
      throw new NotFoundException(`未找到单号为 ${key} 的本货主出库单`);
    }
    if (order.status === 'CANCELLED') {
      return { orderId: order.id, orderNo: order.orderNo, status: 'CANCELLED', alreadyCancelled: true };
    }
    const cancelled = await this.outboundOrders.cancel(order.id);
    return { orderId: cancelled.id, orderNo: cancelled.orderNo, status: cancelled.status };
  }

  // PRD-306: OpenERP Order Status & Tracking Pull
  async erpGetOrder(customerId: string, refOrId: string) {
    const key = refOrId.trim();
    const order = await this.prisma.outboundOrder.findFirst({
      where: {
        customerId,
        OR: [{ id: key }, { orderNo: key }, { customerRef: key }, { platformRef: key }],
      },
      include: {
        warehouse: { select: { code: true, name: true } },
        items: { include: { product: { select: { sku: true, name: true } } } },
        boxes: {
          select: {
            boxNo: true,
            actualWeight: true,
            chargeWeight: true,
            length: true,
            width: true,
            height: true,
            status: true,
          },
        },
        labels: {
          where: { status: 'ACTIVE' },
          select: { id: true, source: true, format: true, carrier: true, trackingNo: true, fileName: true, createdAt: true },
        },
      },
    });
    if (!order) {
      throw new NotFoundException(`未找到单号为 ${key} 的本货主出库单`);
    }
    return {
      orderId: order.id,
      orderNo: order.orderNo,
      customerRef: order.customerRef,
      platformRef: order.platformRef,
      platformChannel: order.platformChannel,
      shipByDeadlineAt: order.shipByDeadlineAt,
      warehouseCode: order.warehouse?.code ?? null,
      status: order.status,
      carrier: order.carrier,
      trackingNo: order.trackingNo,
      packageActualWeightKg: order.packageActualWeight !== null ? Number(order.packageActualWeight) : null,
      allocatedAt: order.allocatedAt,
      packedAt: order.packedAt,
      shippedAt: order.shippedAt,
      cancelledAt: order.cancelledAt,
      exceptionReason: order.exceptionReason,
      items: order.items.map((it) => ({
        sku: it.product.sku,
        name: it.product.name,
        requiredQty: it.requiredQty,
        pickedQty: it.pickedQty,
        packedQty: it.packedQty,
        shippedQty: it.shippedQty,
      })),
      boxes: order.boxes,
      labels: order.labels,
    };
  }

  // PRD-306: Semi-Managed Platform Official Label Pass-Through (Temu / TikTok / SHEIN PDF/ZPL)
  async erpUploadPlatformLabel(
    customerId: string,
    refOrId: string,
    dto: ErpUploadPlatformLabelDto,
    actor?: { sub?: string },
  ) {
    const key = refOrId.trim();
    const order = await this.prisma.outboundOrder.findFirst({
      where: {
        customerId,
        OR: [{ id: key }, { orderNo: key }, { customerRef: key }, { platformRef: key }],
      },
      select: { id: true, orderNo: true, warehouseId: true, status: true, carrier: true },
    });
    if (!order) {
      throw new NotFoundException(`未找到单号为 ${key} 的本货主出库单`);
    }
    if (order.status === 'SHIPPED' || order.status === 'SIGNED' || order.status === 'CANCELLED') {
      throw new BadRequestException(`出库单 ${order.orderNo} 当前状态为 ${order.status}，不可再上传平台面单`);
    }

    const trackingNo = dto.trackingNo.trim();
    const format = dto.format ?? 'PDF';
    if (!dto.contentBase64?.trim()) {
      throw new BadRequestException(
        '半托管平台面单必须提供 Base64 编码的面单文件内容（contentBase64），禁止直接传入外部链接或内部对象路径',
      );
    }
    const cleanedBase64 = sanitizeBase64Payload(dto.contentBase64);
    if (approxBase64Bytes(cleanedBase64) > MAX_LABEL_BYTES) {
      throw new BadRequestException(`面单文件超过大小限制（最大 ${Math.round(MAX_LABEL_BYTES / 1024)} KB）`);
    }

    const carrier = dto.carrier?.trim() || order.carrier || 'PLATFORM_CARRIER';
    const fileName = dto.fileName?.trim() || `${order.orderNo}-${trackingNo}.${format.toLowerCase()}`;

    return this.prisma.$transaction(async (tx) => {
      // Void any previously active PLATFORM_PROVIDED label on this order to keep single active tracking
      await tx.orderLabel.updateMany({
        where: { outboundOrderId: order.id, source: 'PLATFORM_PROVIDED', status: 'ACTIVE' },
        data: { status: 'VOIDED', voidedAt: new Date() },
      });

      const label = await tx.orderLabel.create({
        data: {
          outboundOrderId: order.id,
          warehouseId: order.warehouseId,
          source: 'PLATFORM_PROVIDED',
          format,
          fileName,
          contentBase64: cleanedBase64,
          // Never allow client-controlled input to write OrderLabel.objectKey (cross-tenant storage read risk)
          objectKey: null,
          carrier,
          serviceLevel: dto.serviceLevel?.trim() || 'SEMI_MANAGED',
          trackingNo,
          status: 'ACTIVE',
          uploadedBy: actor?.sub ?? 'open-erp',
        },
      });

      await tx.outboundOrder.update({
        where: { id: order.id },
        data: {
          trackingNo,
          carrier,
        },
      });

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER',
          entityId: order.id,
          action: 'UPLOAD_PLATFORM_LABEL',
          afterData: { labelId: label.id, trackingNo, carrier, format, source: 'PLATFORM_PROVIDED' },
          description: `OpenERP 上传半托管平台面单（${order.orderNo} / ${trackingNo}），自动豁免尾程运费`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return {
        labelId: label.id,
        orderId: order.id,
        orderNo: order.orderNo,
        source: label.source,
        carrier,
        trackingNo,
        format,
        fileName,
      };
    });
  }

  // PRD-306: OpenERP Inbound ASN Creation
  async erpCreateReceivingOrder(
    customerId: string,
    dto: ErpCreateReceivingOrderDto,
    actor?: { sub?: string },
  ) {
    const platform = (dto.platform?.trim() || 'CUSTOM_ERP').toUpperCase();
    const externalAsnNo = dto.externalAsnNo.trim();

    const existing = await this.prisma.receivingOrder.findFirst({
      where: { customerId, externalAsnNo },
      select: { id: true, receivingNo: true, status: true },
    });
    if (existing) {
      return { duplicate: true, receivingOrderId: existing.id, receivingNo: existing.receivingNo, status: existing.status };
    }

    const resolved = await this.resolveSkusForCustomer(
      customerId,
      platform,
      dto.items.map((i) => ({ skuCode: i.skuCode, qty: i.expectedQty })),
    );
    if (resolved.unresolvedSkus.length > 0) {
      throw new BadRequestException(`以下 ASN 商品 SKU 未注册：${resolved.unresolvedSkus.join(', ')}`);
    }

    const warehouseId = await this.resolveWarehouseForErp(customerId, dto.warehouseId, dto.warehouseCode, platform);
    const totalExpected = resolved.lines.reduce((s, l) => s + l.requiredQty, 0);

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('receiving_order_no'))`;
      const prefix = dailyPrefix('IN');
      const last = await tx.receivingOrder.findFirst({
        where: { receivingNo: { startsWith: prefix } },
        orderBy: { receivingNo: 'desc' },
        select: { receivingNo: true },
      });
      const receivingNo = nextDocNo(prefix, last?.receivingNo ?? null);

      const created = await tx.receivingOrder.create({
        data: {
          receivingNo,
          customerId,
          warehouseId,
          externalAsnNo,
          trackingNo: dto.trackingNo?.trim() || null,
          storageType: dto.storageType?.trim().toUpperCase() === 'FBA' ? 'FBA' : 'DROPSHIP',
          containerNo: dto.containerNo?.trim() || null,
          sealNo: dto.sealNo?.trim() || null,
          arrivalType: dto.arrivalType?.trim().toUpperCase() || 'PARCEL',
          palletCount: dto.palletCount ?? null,
          cartonCount: dto.cartonCount ?? null,
          expectedQuantity: totalExpected,
          status: 'PENDING',
          items: {
            create: resolved.lines.map((l) => ({
              productId: l.productId,
              expectedQty: l.requiredQty,
            })),
          },
        },
        include: { items: true },
      });

      await this.opLog.log(
        {
          entityType: 'RECEIVING_ORDER',
          entityId: created.id,
          action: 'CREATE',
          afterData: { receivingNo, externalAsnNo, expectedQuantity: totalExpected, source: `ERP_${platform}` },
          description: `OpenERP 推送入库预报 ${receivingNo}（ASN: ${externalAsnNo}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return {
        duplicate: false,
        receivingOrderId: created.id,
        receivingNo: created.receivingNo,
        status: created.status,
        expectedQuantity: created.expectedQuantity,
      };
    });
  }

  // PRD-306: OpenERP Return Forecast (RMA) Creation
  async erpCreateReturnOrder(
    customerId: string,
    dto: ErpCreateReturnOrderDto,
    actor?: { sub?: string },
  ) {
    const platform = (dto.platform?.trim() || 'CUSTOM_ERP').toUpperCase();
    const resolved = await this.resolveSkusForCustomer(
      customerId,
      platform,
      dto.items.map((i) => ({ skuCode: i.skuCode, qty: i.expectedQty })),
    );
    if (resolved.unresolvedSkus.length > 0) {
      throw new BadRequestException(`以下退货商品 SKU 未注册：${resolved.unresolvedSkus.join(', ')}`);
    }

    let outboundOrderId: string | null = null;
    let resolvedWhId = dto.warehouseId;
    if (dto.outboundOrderRef?.trim()) {
      const ref = dto.outboundOrderRef.trim();
      const orig = await this.prisma.outboundOrder.findFirst({
        where: {
          customerId,
          OR: [{ id: ref }, { orderNo: ref }, { customerRef: ref }, { platformRef: ref }],
        },
        select: { id: true, warehouseId: true },
      });
      if (orig) {
        outboundOrderId = orig.id;
        resolvedWhId ??= orig.warehouseId;
      }
    }

    const warehouseId = await this.resolveWarehouseForErp(customerId, resolvedWhId, dto.warehouseCode, platform);

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('return_order_no'))`;
      const prefix = dailyPrefix('RMA');
      const last = await tx.returnOrder.findFirst({
        where: { returnNo: { startsWith: prefix } },
        orderBy: { returnNo: 'desc' },
        select: { returnNo: true },
      });
      const returnNo = nextDocNo(prefix, last?.returnNo ?? null);

      const created = await tx.returnOrder.create({
        data: {
          returnNo,
          warehouseId,
          customerId,
          outboundOrderId,
          trackingNo: dto.trackingNo?.trim() || null,
          carrier: dto.carrier?.trim() || null,
          reason: dto.reason?.trim() || null,
          status: 'EXPECTED',
          items: {
            create: resolved.lines.map((l) => ({
              productId: l.productId,
              expectedQty: l.requiredQty,
            })),
          },
        },
        include: { items: true },
      });

      await this.opLog.log(
        {
          entityType: 'RETURN_ORDER',
          entityId: created.id,
          action: 'CREATE',
          afterData: { returnNo, trackingNo: created.trackingNo, itemCount: created.items.length },
          description: `OpenERP 推送退货预报 ${returnNo}`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return {
        returnOrderId: created.id,
        returnNo: created.returnNo,
        status: created.status,
      };
    });
  }

  // ─── 4. Shopify Direct Connector (HMAC Webhook + Order Pull + Push) ───

  verifyShopifyHmac(rawBody: Buffer | string, hmacHeader: string | undefined, secret: string): boolean {
    if (!hmacHeader?.trim() || !secret.trim()) return false;
    const expected = createHmac('sha256', secret.trim())
      .update(typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody)
      .digest('base64');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(hmacHeader.trim(), 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  private async ingestShopifyOrder(
    app: { id: string; customerId: string; defaultWarehouseId: string; shopDomainOrAppId: string },
    order: ShopifyOrderPayload,
    sourceLabel: string,
  ) {
    const shopifyOrderId = String(order.id ?? '').trim();
    if (!shopifyOrderId) throw new BadRequestException('Shopify 订单缺少 id');

    const lineItems = (order.line_items ?? []).filter((li) => li.sku && Number(li.quantity ?? 0) > 0);
    if (lineItems.length === 0) {
      return { skipped: true, reason: 'Shopify 订单无有效带 SKU 的商品行', shopifyOrderId };
    }

    const addr = order.shipping_address ?? {};
    const recipientName =
      addr.name?.trim() ||
      [addr.first_name, addr.last_name].filter(Boolean).join(' ').trim() ||
      'Shopify Customer';

    const shippingMethod = order.shipping_lines?.[0]?.title || order.shipping_lines?.[0]?.code || undefined;

    const res = await this.erpCreateOrder(
      app.customerId,
      {
        referenceNo: (order.name || `SH-${shopifyOrderId}`).trim(),
        platform: 'SHOPIFY',
        platformOrderNo: shopifyOrderId,
        warehouseId: app.defaultWarehouseId,
        shippingMethod,
        recipientName,
        recipientCompany: addr.company || undefined,
        recipientPhone: addr.phone || order.phone || undefined,
        recipientEmail: order.email || undefined,
        recipientCountry: (addr.country_code || addr.country || 'US').slice(0, 2).toUpperCase(),
        recipientProvince: addr.province_code || addr.province || undefined,
        recipientCity: addr.city || undefined,
        recipientZip: addr.zip || undefined,
        recipientAddress1: addr.address1 || 'N/A',
        recipientAddress2: addr.address2 || undefined,
        remark: order.note || `Shopify ${app.shopDomainOrAppId} (${sourceLabel})`,
        items: lineItems.map((li) => ({
          skuCode: String(li.sku).trim(),
          qty: Math.max(1, Number(li.fulfillable_quantity ?? li.quantity ?? 1)),
          declaredValue: li.price != null ? Number(li.price) : undefined,
          currency: order.currency || 'USD',
        })),
      },
      { sub: `shopify:${app.shopDomainOrAppId}` },
    );

    return { skipped: false, shopifyOrderId, ...res };
  }

  async handleShopifyOrdersPaidWebhook(params: {
    shopDomain?: string;
    hmacHeader?: string;
    rawBody: Buffer | string;
    payload: ShopifyOrderPayload;
  }) {
    const domain = params.shopDomain ? this.normalizeDomain(params.shopDomain) : '';
    if (!domain) {
      throw new UnauthorizedException('缺少 X-Shopify-Shop-Domain 请求头');
    }

    const app = await this.prisma.erpIntegrationApp.findFirst({
      where: {
        platform: 'SHOPIFY',
        shopDomainOrAppId: domain,
        status: 'ACTIVE',
      },
    });
    if (!app) {
      throw new NotFoundException(`未找到已启用的 Shopify 店铺连接器：${domain}`);
    }
    if (!app.webhookSecretEncrypted) {
      throw new UnauthorizedException('该 Shopify 店铺尚未配置 webhookSecret，拒绝未经验签的回调');
    }

    const secret = decryptSecret(app.webhookSecretEncrypted);
    const valid = this.verifyShopifyHmac(params.rawBody, params.hmacHeader, secret);
    if (!valid) {
      throw new UnauthorizedException('Shopify Webhook HMAC-SHA256 验签失败');
    }

    if (!app.syncOrdersEnabled) {
      return { accepted: true, skipped: true, reason: 'syncOrdersEnabled=false' };
    }

    const ingested = await this.ingestShopifyOrder(app, params.payload, 'WEBHOOK');
    // Do NOT advance lastOrderSyncAt or clear lastError on single-order webhooks:
    // an asynchronous webhook arriving while a previous batch pull held its cursor
    // would skip failed orders from the polling window.
    await this.opLog.log({
      entityType: 'ERP_INTEGRATION_APP',
      entityId: app.id,
      action: 'SHOPIFY_WEBHOOK_ORDER',
      afterData: {
        shopDomain: domain,
        shopifyOrderId: (ingested as any).shopifyOrderId ?? null,
        duplicate: Boolean((ingested as any).duplicate),
        skipped: Boolean((ingested as any).skipped),
      },
      description: `接收 Shopify Webhook 订单回调（${domain}）`,
    });

    return { accepted: true, shopDomain: domain, ...ingested };
  }

  async pullShopifyOrders(appId: string, actor?: { sub?: string }) {
    const app = await this.prisma.erpIntegrationApp.findUnique({ where: { id: appId } });
    if (!app) throw new NotFoundException('外部连接器不存在');
    assertWarehouseAccess(app.defaultWarehouseId);
    if (app.platform !== 'SHOPIFY') {
      throw new BadRequestException('当前仅 SHOPIFY 连接器支持主动拉单，国内 ERP 请使用 /api/v1/open/erp/* 推送网关');
    }
    if (!app.encryptedCredentials) {
      throw new BadRequestException('该 Shopify 店铺未配置 Admin API Access Token');
    }

    const accessToken = decryptSecret(app.encryptedCredentials);
    const domain = assertValidShopifyDomain(app.shopDomainOrAppId);
    const url = `https://${domain}/admin/api/${SHOPIFY_API_VERSION}/orders.json?status=open&financial_status=paid&fulfillment_status=unfulfilled&limit=50`;

    const resp = await safeExternalFetch(
      url,
      {
        method: 'GET',
        headers: {
          'X-Shopify-Access-Token': accessToken,
          'Content-Type': 'application/json',
        },
      },
      { timeoutMs: DEFAULT_TIMEOUT_MS, allowedHostSuffixes: ['myshopify.com'] },
    );

    if (resp.status === 401 || resp.status === 403) {
      await this.prisma.erpIntegrationApp.update({
        where: { id: app.id },
        data: { status: 'AUTH_EXPIRED', lastError: `Shopify HTTP ${resp.status} during order pull` },
      });
      throw new BadRequestException(`Shopify 授权已失效 (HTTP ${resp.status})，请更新 Access Token`);
    }
    if (!resp.ok) {
      const errText = (await resp.text()).slice(0, 240);
      await this.prisma.erpIntegrationApp.update({
        where: { id: app.id },
        data: { lastError: `HTTP ${resp.status}: ${errText}` },
      });
      throw new BadRequestException(`拉取 Shopify 订单失败 (HTTP ${resp.status}): ${errText}`);
    }

    const json = (await resp.json()) as { orders?: ShopifyOrderPayload[] };
    const orders = json.orders ?? [];
    const results: Array<Record<string, unknown>> = [];
    let createdCount = 0;
    let duplicateCount = 0;
    let failedCount = 0;

    for (const o of orders) {
      try {
        const r = await this.ingestShopifyOrder(app, o, 'PULL');
        if ((r as any).duplicate) duplicateCount += 1;
        else if (!(r as any).skipped) createdCount += 1;
        results.push(r);
      } catch (err) {
        failedCount += 1;
        results.push({
          shopifyOrderId: String(o.id ?? ''),
          name: o.name ?? null,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    await this.prisma.erpIntegrationApp.update({
      where: { id: app.id },
      data: {
        ...(failedCount === 0 ? { lastOrderSyncAt: new Date() } : {}),
        lastError: failedCount > 0 ? `${failedCount} order(s) failed mapping` : null,
      },
    });

    await this.opLog.log({
      entityType: 'ERP_INTEGRATION_APP',
      entityId: app.id,
      action: 'SHOPIFY_PULL_ORDERS',
      afterData: { pulled: orders.length, createdCount, duplicateCount, failedCount },
      description: `拉取 Shopify 店铺 ${domain} 订单：共 ${orders.length} 单，新建 ${createdCount}，去重 ${duplicateCount}，失败 ${failedCount}`,
      operatorId: actor?.sub,
    });

    return {
      appId: app.id,
      shopDomain: domain,
      pulledCount: orders.length,
      createdCount,
      duplicateCount,
      failedCount,
      results,
    };
  }

  async pushShopifyFulfillment(orderId: string, actor?: { sub?: string }) {
    return this.shopifyFulfillment.pushOrderFulfillment(orderId, actor);
  }

  /**
   * S3-T1: Push available QUALIFIED inventory in `app.defaultWarehouseId` to Shopify
   * via `inventory_levels/set.json` using cached `ChannelSkuMapping.externalInventoryItemId`
   * (performing a one-time Shopify variant lookup only on cache miss).
   *
   * When `fullSync` is false and `app.lastStockSyncAt` exists, uses watermark delta
   * (`InventoryTransaction.createdAt > app.lastStockSyncAt`) to push only changed SKUs.
   */
  async pushShopifyInventory(
    appId: string,
    opts?: { fullSync?: boolean; actor?: { sub?: string } },
  ) {
    const app = await this.prisma.erpIntegrationApp.findUnique({ where: { id: appId } });
    if (!app) throw new NotFoundException('外部连接器不存在');
    assertWarehouseAccess(app.defaultWarehouseId);
    if (app.platform !== 'SHOPIFY') {
      throw new BadRequestException('当前仅 SHOPIFY 连接器支持库存主动回推');
    }
    if (!app.encryptedCredentials) {
      throw new BadRequestException('该 Shopify 店铺未配置 Admin API Access Token');
    }

    const accessToken = decryptSecret(app.encryptedCredentials);
    const domain = assertValidShopifyDomain(app.shopDomainOrAppId);
    const headers = {
      'X-Shopify-Access-Token': accessToken,
      'Content-Type': 'application/json',
    };

    // Resolve or cache shopifyLocationId
    let shopifyLocationId = app.shopifyLocationId?.trim() || null;
    if (!shopifyLocationId) {
      const locResp = await safeExternalFetch(
        `https://${domain}/admin/api/${SHOPIFY_API_VERSION}/locations.json`,
        { method: 'GET', headers },
        { timeoutMs: DEFAULT_TIMEOUT_MS, allowedHostSuffixes: ['myshopify.com'] },
      );
      if (locResp.status === 401 || locResp.status === 403) {
        await this.prisma.erpIntegrationApp.update({
          where: { id: app.id },
          data: { status: 'AUTH_EXPIRED', lastError: `Shopify HTTP ${locResp.status} resolving location` },
        });
        throw new BadRequestException(`Shopify 授权已失效 (HTTP ${locResp.status})`);
      }
      if (locResp.ok) {
        const locJson = (await locResp.json()) as {
          locations?: Array<{ id?: number | string; active?: boolean }>;
        };
        const activeLoc = (locJson.locations ?? []).find((l) => l.active !== false) ?? locJson.locations?.[0];
        if (activeLoc?.id) {
          shopifyLocationId = String(activeLoc.id);
          await this.prisma.erpIntegrationApp.update({
            where: { id: app.id },
            data: { shopifyLocationId },
          });
        }
      }
    }
    if (!shopifyLocationId) {
      throw new BadRequestException('未配置或无法获取 Shopify Location ID（shopifyLocationId）');
    }

    const allMappings = await this.prisma.channelSkuMapping.findMany({
      where: {
        customerId: app.customerId,
        platform: { in: ['SHOPIFY', 'ALL'] },
      },
      include: { product: { select: { id: true, sku: true } } },
    });
    if (allMappings.length === 0) {
      return { appId: app.id, shopDomain: domain, skipped: true, reason: 'no_mappings', pushed: 0 };
    }

    // Watermark incremental filter: only push external SKUs whose component products changed since lastStockSyncAt.
    let changedProductIds: Set<string> | null = null;
    if (!opts?.fullSync && app.lastStockSyncAt) {
      const recentTx = await this.prisma.inventoryTransaction.findMany({
        where: {
          warehouseId: app.defaultWarehouseId,
          customerId: app.customerId,
          createdAt: { gt: app.lastStockSyncAt },
        },
        select: { productId: true },
        distinct: ['productId'],
      });
      changedProductIds = new Set(recentTx.map((r) => r.productId));
      if (changedProductIds.size === 0) {
        return {
          appId: app.id,
          shopDomain: domain,
          skipped: true,
          reason: 'no_stock_changes',
          pushed: 0,
        };
      }
    }

    // Group mappings by externalSkuCode (preferring SHOPIFY over ALL if both exist)
    const byExternal = new Map<string, typeof allMappings>();
    for (const m of allMappings) {
      const list = byExternal.get(m.externalSkuCode) ?? [];
      list.push(m);
      byExternal.set(m.externalSkuCode, list);
    }

    const targetExternalEntries = [...byExternal.entries()].filter(([, rows]) =>
      changedProductIds === null
        ? true
        : rows.some((r) => changedProductIds!.has(r.productId)),
    );
    if (targetExternalEntries.length === 0) {
      return {
        appId: app.id,
        shopDomain: domain,
        skipped: true,
        reason: 'no_mapped_changes',
        pushed: 0,
      };
    }

    // Aggregate QUALIFIED availableQty in app.defaultWarehouseId ONLY (never mix other warehouses).
    const neededProductIds = Array.from(
      new Set(targetExternalEntries.flatMap(([, rows]) => rows.map((r) => r.productId))),
    );
    const stockAgg = await this.prisma.inventory.groupBy({
      by: ['productId'],
      where: {
        warehouseId: app.defaultWarehouseId,
        customerId: app.customerId,
        productId: { in: neededProductIds },
        inventoryStatus: 'QUALIFIED',
      },
      _sum: { availableQty: true },
    });
    const availByProduct = new Map<string, number>();
    for (const row of stockAgg) {
      availByProduct.set(row.productId, Number(row._sum.availableQty ?? 0));
    }

    // Lazy one-time catalog lookup cache when externalInventoryItemId is missing
    let shopifyVariantLookup: Map<string, string> | null = null;
    const ensureVariantLookup = async () => {
      if (shopifyVariantLookup) return shopifyVariantLookup;
      shopifyVariantLookup = new Map<string, string>();
      const prodResp = await safeExternalFetch(
        `https://${domain}/admin/api/${SHOPIFY_API_VERSION}/products.json?fields=id,variants&limit=250`,
        { method: 'GET', headers },
        { timeoutMs: DEFAULT_TIMEOUT_MS, allowedHostSuffixes: ['myshopify.com'] },
      );
      if (prodResp.ok) {
        const prodJson = (await prodResp.json()) as {
          products?: Array<{
            variants?: Array<{ sku?: string | null; inventory_item_id?: number | string | null }>;
          }>;
        };
        for (const p of prodJson.products ?? []) {
          for (const v of p.variants ?? []) {
            if (v.sku?.trim() && v.inventory_item_id != null) {
              shopifyVariantLookup.set(v.sku.trim(), String(v.inventory_item_id));
            }
          }
        }
      }
      return shopifyVariantLookup;
    };

    let pushed = 0;
    let skippedUnmapped = 0;
    let failed = 0;
    const warnings: string[] = [];

    for (const [externalSkuCode, rows] of targetExternalEntries) {
      const shopifySpecific = rows.filter((r) => r.platform === 'SHOPIFY');
      const effectiveRows = shopifySpecific.length > 0 ? shopifySpecific : rows;
      const available = computeBundleAvailableQty(
        effectiveRows.map((r) => ({ productId: r.productId, bundleMultiplier: r.bundleMultiplier })),
        availByProduct,
      );

      let inventoryItemId =
        effectiveRows.find((r) => r.externalInventoryItemId?.trim())?.externalInventoryItemId?.trim() ||
        null;

      if (!inventoryItemId) {
        const lookup = await ensureVariantLookup();
        const found = lookup.get(externalSkuCode) ?? null;
        if (found) {
          inventoryItemId = found;
          await this.prisma.channelSkuMapping.updateMany({
            where: {
              customerId: app.customerId,
              externalSkuCode,
              platform: { in: ['SHOPIFY', 'ALL'] },
            },
            data: { externalInventoryItemId: found },
          });
        }
      }

      if (!inventoryItemId || !/^\d+$/.test(inventoryItemId)) {
        skippedUnmapped += 1;
        warnings.push(`SKU ${externalSkuCode} 缺少有效的 Shopify inventory_item_id，已跳过`);
        continue;
      }

      const postSet = () =>
        safeExternalFetch(
          `https://${domain}/admin/api/${SHOPIFY_API_VERSION}/inventory_levels/set.json`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              location_id: Number(shopifyLocationId),
              inventory_item_id: Number(inventoryItemId),
              available,
            }),
          },
          { timeoutMs: DEFAULT_TIMEOUT_MS, allowedHostSuffixes: ['myshopify.com'] },
        );

      let resp = await postSet();
      if (resp.status === 429) {
        const retryAfterSec = Math.min(5, Math.max(1, Number(resp.headers.get('Retry-After') || 2)));
        await new Promise((r) => setTimeout(r, retryAfterSec * 1000));
        resp = await postSet();
      }
      if (resp.status === 401 || resp.status === 403) {
        await this.prisma.erpIntegrationApp.update({
          where: { id: app.id },
          data: { status: 'AUTH_EXPIRED', lastError: `Shopify HTTP ${resp.status} during inventory push` },
        });
        throw new BadRequestException(`Shopify 授权已失效 (HTTP ${resp.status})`);
      }
      if (!resp.ok) {
        failed += 1;
        warnings.push(`SKU ${externalSkuCode} 回推失败 (HTTP ${resp.status})`);
        continue;
      }
      pushed += 1;
    }

    await this.prisma.erpIntegrationApp.update({
      where: { id: app.id },
      data: {
        lastStockSyncAt: new Date(),
        lastError: failed > 0 ? `${failed} SKU(s) failed stock push` : null,
      },
    });

    await this.opLog.log({
      entityType: 'ERP_INTEGRATION_APP',
      entityId: app.id,
      action: 'SHOPIFY_PUSH_INVENTORY',
      afterData: { pushed, skippedUnmapped, failed, fullSync: Boolean(opts?.fullSync) },
      description: `回推 Shopify 店铺 ${domain} 库存：成功 ${pushed}，跳过未映射 ${skippedUnmapped}，失败 ${failed}`,
      operatorId: opts?.actor?.sub,
    });

    return {
      appId: app.id,
      shopDomain: domain,
      shopifyLocationId,
      pushed,
      skippedUnmapped,
      failed,
      warnings,
    };
  }

  private readonly sdkRegistry = createDefaultConnectorRegistry();

  private resolveSdkChannelId(platform: string): string {
    const p = String(platform || '').trim().toUpperCase();
    if (p === 'TEMU_SEMI') return 'TEMU';
    return p;
  }

  listSdkCatalog() {
    return {
      sdkVersion: '0.1.0',
      channels: this.sdkRegistry.listChannelManifests(),
      carriers: this.sdkRegistry.listCarrierManifests(),
    };
  }

  async testSdkAppConnection(appId: string) {
    const app = await this.prisma.erpIntegrationApp.findUnique({ where: { id: appId } });
    if (!app) throw new NotFoundException('ERP/电商应用配置不存在');
    assertWarehouseAccess(app.defaultWarehouseId);
    const channelId = this.resolveSdkChannelId(app.platform);
    const connector = this.sdkRegistry.getChannel(channelId);
    const token = app.encryptedCredentials ? decryptSecret(app.encryptedCredentials) : '';
    const webhookSecret = app.webhookSecretEncrypted ? decryptSecret(app.webhookSecretEncrypted) : undefined;
    if (connector) {
      return connector.testConnection({
        shopDomainOrAppId: app.shopDomainOrAppId,
        accessToken: token,
        webhookSecret,
      });
    }
    return {
      ok: true,
      mode: token ? 'LIVE' : 'SANDBOX',
      latencyMs: 0,
      message: `${app.platform} app ${app.shopDomainOrAppId} is registered`,
    };
  }

  private async ingestCanonicalChannelOrder(
    app: { id: string; customerId: string; defaultWarehouseId: string; shopDomainOrAppId: string; platform: string },
    channelId: string,
    order: {
      externalOrderId: string;
      orderRef: string;
      platformChannel?: string;
      currency?: string;
      shipByDeadlineAt?: string | null;
      carrier?: string | null;
      trackingNo?: string | null;
      platformLabelPdfBase64?: string | null;
      recipient: {
        name: string;
        phone?: string;
        email?: string;
        address1: string;
        address2?: string;
        city: string;
        province: string;
        zip: string;
        country: string;
      };
      lines: Array<{ channelSku: string; title?: string; quantity: number; unitPrice?: number }>;
    },
    sourceLabel: string,
  ) {
    const extId = String(order.externalOrderId ?? '').trim();
    if (!extId) throw new BadRequestException(`${channelId} 订单缺少 externalOrderId`);

    const validLines = (order.lines ?? []).filter(
      (li) => String(li.channelSku ?? '').trim() !== '' && Number(li.quantity ?? 0) > 0,
    );
    if (validLines.length === 0) {
      return { skipped: true, reason: `${channelId} 订单无有效带 SKU 的商品行`, externalOrderId: extId };
    }

    const r = order.recipient;
    const res = await this.erpCreateOrder(
      app.customerId,
      {
        referenceNo: (order.orderRef || `${channelId}-${extId}`).trim(),
        platform: channelId,
        platformOrderNo: extId,
        warehouseId: app.defaultWarehouseId,
        recipientName: (r?.name || `${channelId} Customer`).trim(),
        recipientPhone: r?.phone || undefined,
        recipientEmail: r?.email || undefined,
        recipientCountry: (r?.country || 'US').slice(0, 2).toUpperCase(),
        recipientProvince: r?.province || undefined,
        recipientCity: r?.city || undefined,
        recipientZip: r?.zip || undefined,
        recipientAddress1: r?.address1 || 'N/A',
        recipientAddress2: r?.address2 || undefined,
        remark: `${channelId} ${app.shopDomainOrAppId} (${sourceLabel})`,
        items: validLines.map((li) => ({
          skuCode: String(li.channelSku).trim(),
          qty: Math.max(1, Math.floor(Number(li.quantity ?? 1))),
          declaredValue: li.unitPrice != null ? Number(li.unitPrice) : undefined,
          currency: order.currency || 'USD',
        })),
      },
      { sub: `${channelId.toLowerCase()}:${app.shopDomainOrAppId}` },
    );

    // PRD-405: Persist platformChannel, shipByDeadlineAt, carrier/trackingNo & auto-attach PLATFORM_PROVIDED PDF label when present
    const createdOrderId = (res as any)?.orderId as string | undefined;
    if (createdOrderId && !(res as any)?.duplicate) {
      if (
        (order.platformChannel || order.shipByDeadlineAt || order.carrier || order.trackingNo) &&
        this.prisma.outboundOrder?.update
      ) {
        await this.prisma.outboundOrder
          .update({
            where: { id: createdOrderId },
            data: {
              ...(order.platformChannel ? { platformChannel: order.platformChannel } : {}),
              ...(order.shipByDeadlineAt ? { shipByDeadlineAt: new Date(order.shipByDeadlineAt) } : {}),
              ...(order.carrier ? { carrier: order.carrier } : {}),
              ...(order.trackingNo ? { trackingNo: order.trackingNo } : {}),
            },
          })
          .catch(() => undefined);
      }
      if (order.platformLabelPdfBase64 && this.prisma.orderLabel?.create) {
        const cleanB64 = sanitizeBase64Payload(order.platformLabelPdfBase64);
        if (cleanB64 && approxBase64Bytes(cleanB64) <= MAX_LABEL_BYTES) {
          await this.prisma.orderLabel
            .create({
              data: {
                outboundOrderId: createdOrderId,
                warehouseId: app.defaultWarehouseId,
                source: 'PLATFORM_PROVIDED',
                format: 'PDF',
                fileName: `${(res as any)?.orderNo ?? extId}-platform-label.pdf`,
                contentBase64: cleanB64,
                carrier: order.carrier ?? null,
                trackingNo: order.trackingNo ?? null,
                status: 'ACTIVE',
                uploadedBy: `${channelId.toLowerCase()}:auto-attach`,
              },
            })
            .catch(() => undefined);
        }
      }
    }

    return { skipped: false, externalOrderId: extId, ...res };
  }

  async syncSdkChannelOrders(
    appId: string,
    actor?: { sub?: string },
    opts?: { previewOnly?: boolean; persist?: boolean },
  ) {
    const app = await this.prisma.erpIntegrationApp.findUnique({ where: { id: appId } });
    if (!app) throw new NotFoundException('ERP/电商应用配置不存在');
    assertWarehouseAccess(app.defaultWarehouseId);
    const channelId = this.resolveSdkChannelId(app.platform);
    const connector = this.sdkRegistry.getChannel(channelId);
    if (!connector) {
      throw new BadRequestException(`平台 ${app.platform} 尚未接入 Connector SDK 通道`);
    }
    const token = app.encryptedCredentials ? decryptSecret(app.encryptedCredentials) : '';
    const webhookSecret = app.webhookSecretEncrypted ? decryptSecret(app.webhookSecretEncrypted) : undefined;
    const cfg = {
      shopDomainOrAppId: app.shopDomainOrAppId,
      accessToken: token,
      webhookSecret,
    };
    // WooCommerce persists pulled orders by default (Milestone B); other SDK channels
    // default to safe previewOnly unless explicitly requested with persist: true.
    const defaultPersist = channelId === 'WOOCOMMERCE';
    const previewOnly =
      opts?.previewOnly !== undefined
        ? Boolean(opts.previewOnly)
        : opts?.persist !== undefined
          ? !Boolean(opts.persist)
          : !defaultPersist;

    try {
      const orders = await connector.pullOrders(cfg, {
        sinceIso: app.lastOrderSyncAt?.toISOString(),
        limit: 50,
      });
      const fbaInboundPlans = connector.pullFbaInboundPlans
        ? await connector.pullFbaInboundPlans(cfg)
        : [];

      if (previewOnly) {
        await this.prisma.erpIntegrationApp.update({
          where: { id: app.id },
          data: { lastError: null },
        });
        await this.opLog.log({
          entityType: 'ERP_INTEGRATION_APP',
          entityId: app.id,
          action: 'SDK_CHANNEL_SYNC_PREVIEW',
          afterData: {
            platform: app.platform,
            channelId,
            pulledOrders: orders.length,
            fbaInboundPlans: fbaInboundPlans.length,
            previewOnly: true,
            cursorAdvanced: false,
          },
          description: `Connector SDK 预览拉取 ${app.platform}（${app.shopDomainOrAppId}）：拉取 ${orders.length} 单，FBA 头程计划 ${fbaInboundPlans.length} 份（预览模式，游标未推进）`,
          operatorId: actor?.sub,
        });
        return {
          appId: app.id,
          platform: app.platform,
          channelId,
          previewOnly: true,
          cursorAdvanced: false,
          pulledCount: orders.length,
          createdCount: 0,
          duplicateCount: 0,
          skippedCount: 0,
          failedCount: 0,
          orders,
          fbaInboundPlans,
        };
      }

      // True bi-directional persistence: idempotently ingest each pulled order into OutboundOrder
      const results: Array<Record<string, unknown>> = [];
      let createdCount = 0;
      let duplicateCount = 0;
      let skippedCount = 0;
      let failedCount = 0;

      for (const o of orders) {
        try {
          const r = await this.ingestCanonicalChannelOrder(app, channelId, o, 'SDK_PULL');
          if ((r as any).duplicate) duplicateCount += 1;
          else if ((r as any).skipped) skippedCount += 1;
          else createdCount += 1;
          results.push(r);
        } catch (err) {
          failedCount += 1;
          results.push({
            externalOrderId: o.externalOrderId,
            orderRef: o.orderRef,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // Cursor safety invariant: ONLY advance lastOrderSyncAt when zero orders failed persistence.
      const cursorAdvanced = failedCount === 0;
      await this.prisma.erpIntegrationApp.update({
        where: { id: app.id },
        data: {
          ...(cursorAdvanced ? { lastOrderSyncAt: new Date() } : {}),
          lastError:
            failedCount > 0
              ? `${failedCount} order(s) failed persistence (cursor held)`
              : null,
        },
      });

      await this.opLog.log({
        entityType: 'ERP_INTEGRATION_APP',
        entityId: app.id,
        action: 'SDK_CHANNEL_SYNC_PERSISTED',
        afterData: {
          platform: app.platform,
          channelId,
          pulledOrders: orders.length,
          createdCount,
          duplicateCount,
          skippedCount,
          failedCount,
          cursorAdvanced,
        },
        description: `拉取并落库 ${app.platform}（${app.shopDomainOrAppId}）订单：拉取 ${orders.length}，新建 ${createdCount}，去重 ${duplicateCount}，失败 ${failedCount}${cursorAdvanced ? '' : '（游标已保护未推进）'}`,
        operatorId: actor?.sub,
      });

      return {
        appId: app.id,
        platform: app.platform,
        channelId,
        previewOnly: false,
        cursorAdvanced,
        pulledCount: orders.length,
        createdCount,
        duplicateCount,
        skippedCount,
        failedCount,
        results,
        fbaInboundPlans,
      };
    } catch (err: any) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.prisma.erpIntegrationApp.update({
        where: { id: app.id },
        data: { lastError: msg.slice(0, 480) },
      });
      throw err;
    }
  }

  /**
   * Milestone B: Public inbound WooCommerce HMAC-SHA256 Webhook receiver.
   * Verifies X-WC-Webhook-Signature (base64 HMAC-SHA256) against encrypted webhookSecret,
   * handles WooCommerce ping handshake, and idempotently persists fulfillable orders.
   */
  async handleWooCommerceOrderWebhook(params: {
    sourceUrl?: string;
    signatureHeader?: string;
    deliveryId?: string;
    topic?: string;
    rawBody: Buffer | string;
    payload: any;
    skipSignature?: boolean;
    existingLogId?: string;
  }) {
    const rawSource = String(params.sourceUrl ?? '').trim();
    const domain = rawSource ? this.normalizeDomain(rawSource) : '';
    if (!domain) {
      throw new UnauthorizedException('缺少 X-WC-Webhook-Source 请求头');
    }

    const domainVariants = [
      domain,
      `https://${domain}`,
      `https://${domain}/`,
      `http://${domain}`,
      `http://${domain}/`,
    ];
    const app = await this.prisma.erpIntegrationApp.findFirst({
      where: {
        platform: 'WOOCOMMERCE',
        status: 'ACTIVE',
        OR: domainVariants.map((variant) => ({
          shopDomainOrAppId: { equals: variant, mode: 'insensitive' as const },
        })),
      },
    });
    if (!app) {
      throw new NotFoundException(`未找到已启用的 WooCommerce 店铺连接器：${domain}`);
    }
    if (!params.skipSignature) {
      if (!app.webhookSecretEncrypted) {
        throw new UnauthorizedException('该 WooCommerce 店铺尚未配置 webhookSecret，拒绝未经验签的回调');
      }

      const connector = this.sdkRegistry.getChannel('WOOCOMMERCE');
      const secret = decryptSecret(app.webhookSecretEncrypted);
      const sig = String(params.signatureHeader ?? '').trim();
      const verification = connector?.verifyWebhook
        ? connector.verifyWebhook(params.rawBody, sig, secret)
        : { valid: false, reason: 'WooCommerce connector unavailable' };

      if (!verification.valid) {
        await this.inboundWebhookLog?.recordReceived({
          provider: 'WOOCOMMERCE',
          eventType: params.topic || 'order.updated',
          externalEventId: params.deliveryId ?? null,
          appId: app.id,
          warehouseId: app.defaultWarehouseId,
          customerId: app.customerId,
          signatureValid: false,
          status: 'FAILED',
          payload: params.payload,
          headers: { 'x-wc-webhook-source': domain, 'x-wc-webhook-topic': params.topic },
          errorMessage: verification.reason ?? 'signature mismatch',
        });
        throw new UnauthorizedException(
          `WooCommerce Webhook HMAC-SHA256 验签失败：${verification.reason ?? 'signature mismatch'}`,
        );
      }
    }

    // Handle WooCommerce webhook activation ping (no order id / line_items)
    const p = params.payload ?? {};
    if (!p?.id && (p?.webhook_id !== undefined || String(params.topic ?? '').includes('ping'))) {
      return { accepted: true, ping: true, shopDomain: domain };
    }

    if (!app.syncOrdersEnabled) {
      return { accepted: true, skipped: true, reason: 'syncOrdersEnabled=false', shopDomain: domain };
    }

    const wooStatus = String(p.status ?? 'processing').toLowerCase();
    if (['cancelled', 'refunded', 'failed', 'trash', 'pending', 'on-hold'].includes(wooStatus)) {
      return {
        accepted: true,
        skipped: true,
        reason: `order_status_${wooStatus}`,
        externalOrderId: String(p.id ?? ''),
        shopDomain: domain,
      };
    }

    const logId =
      params.existingLogId ??
      (
        await this.inboundWebhookLog?.recordReceived({
          provider: 'WOOCOMMERCE',
          eventType: params.topic || 'order.updated',
          externalEventId: params.deliveryId || String(p.id ?? ''),
          appId: app.id,
          warehouseId: app.defaultWarehouseId,
          customerId: app.customerId,
          signatureValid: true,
          payload: p,
          headers: { 'x-wc-webhook-source': domain, 'x-wc-webhook-topic': params.topic },
        })
      )?.id ??
      null;

    const canonical = {
      externalOrderId: String(p.id ?? '').trim(),
      orderRef: `WOO-${p.number ?? p.id}`,
      platformChannel: 'WOOCOMMERCE',
      currency: String(p.currency ?? 'USD'),
      recipient: {
        name:
          `${p.shipping?.first_name ?? ''} ${p.shipping?.last_name ?? ''}`.trim() ||
          `${p.billing?.first_name ?? ''} ${p.billing?.last_name ?? ''}`.trim() ||
          'Woo Buyer',
        email: p.billing?.email ?? undefined,
        phone: p.shipping?.phone ?? p.billing?.phone ?? undefined,
        address1: String(p.shipping?.address_1 ?? p.billing?.address_1 ?? 'N/A'),
        address2: p.shipping?.address_2 ?? undefined,
        city: String(p.shipping?.city ?? p.billing?.city ?? ''),
        province: String(p.shipping?.state ?? p.billing?.state ?? ''),
        zip: String(p.shipping?.postcode ?? p.billing?.postcode ?? ''),
        country: String(p.shipping?.country ?? p.billing?.country ?? 'US'),
      },
      lines: Array.isArray(p.line_items)
        ? p.line_items.map((it: any) => ({
            channelSku: String(it.sku ?? it.product_id ?? '').trim(),
            title: String(it.name ?? 'Item'),
            quantity: Number(it.quantity ?? 1),
            unitPrice: it.price != null ? Number(it.price) : undefined,
          }))
        : [],
    };

    try {
      const ingested = await this.ingestCanonicalChannelOrder(
        app,
        'WOOCOMMERCE',
        canonical,
        params.deliveryId ? `WEBHOOK:${params.deliveryId}` : 'WEBHOOK',
      );
      await this.inboundWebhookLog?.markProcessed(logId, Boolean(params.existingLogId));
      // Do NOT advance lastOrderSyncAt or clear lastError on single-order webhooks:
      // keep the incremental polling cursor intact so failed batch orders are never skipped.
      await this.opLog.log({
        entityType: 'ERP_INTEGRATION_APP',
        entityId: app.id,
        action: 'WOOCOMMERCE_WEBHOOK_ORDER',
        afterData: {
          shopDomain: domain,
          deliveryId: params.deliveryId ?? null,
          externalOrderId: canonical.externalOrderId,
          duplicate: Boolean((ingested as any).duplicate),
          skipped: Boolean((ingested as any).skipped),
          dlqLogId: logId,
        },
        description: `接收 WooCommerce Webhook 订单回调（${domain}，单号 ${canonical.orderRef}）`,
      });

      return { accepted: true, shopDomain: domain, deliveryId: params.deliveryId ?? null, dlqLogId: logId, ...ingested };
    } catch (err) {
      await this.inboundWebhookLog?.markFailed(logId, err);
      throw err;
    }
  }

  /**
   * PRD-405: Public inbound TikTok Shop Webhook handler with HMAC-SHA256 verification & DLQ logging.
   */
  async handleTikTokShopWebhook(params: {
    shopIdOrCipher?: string;
    signatureHeader?: string;
    eventId?: string;
    rawBody: Buffer | string;
    payload: any;
    skipSignature?: boolean;
    existingLogId?: string;
  }) {
    const shopRef = String(params.shopIdOrCipher ?? '').trim();
    if (!shopRef) {
      throw new UnauthorizedException('缺少 TikTok Shop 店铺标识 (x-tts-shop-id / shop_id)');
    }

    const app = await this.prisma.erpIntegrationApp.findFirst({
      where: {
        platform: 'TIKTOK_SHOP',
        status: 'ACTIVE',
        OR: [
          { shopDomainOrAppId: { equals: shopRef, mode: 'insensitive' as const } },
          { shopDomainOrAppId: { endsWith: `:${shopRef}`, mode: 'insensitive' as const } },
        ],
      },
    });
    if (!app) {
      throw new NotFoundException(`未找到已启用的 TikTok Shop 连接器：${shopRef}`);
    }

    const eventType = String(params.payload?.type ?? params.payload?.event_type ?? 'ORDER_STATUS_CHANGE');
    if (!params.skipSignature) {
      if (!app.webhookSecretEncrypted) {
        throw new UnauthorizedException('该 TikTok Shop 店铺尚未配置 webhookSecret，拒绝未经验签的回调');
      }
      const connector = this.sdkRegistry.getChannel('TIKTOK_SHOP');
      const secret = decryptSecret(app.webhookSecretEncrypted);
      const verification = connector?.verifyWebhook
        ? connector.verifyWebhook(params.rawBody, String(params.signatureHeader ?? '').trim(), secret)
        : { valid: false, reason: 'TikTok connector unavailable' };
      if (!verification.valid) {
        await this.inboundWebhookLog?.recordReceived({
          provider: 'TIKTOK_SHOP',
          eventType,
          externalEventId: params.eventId ?? null,
          appId: app.id,
          warehouseId: app.defaultWarehouseId,
          customerId: app.customerId,
          signatureValid: false,
          status: 'FAILED',
          payload: params.payload,
          headers: { 'x-tts-shop-id': shopRef },
          errorMessage: verification.reason ?? 'HMAC mismatch',
        });
        throw new UnauthorizedException(
          `TikTok Shop Webhook HMAC-SHA256 验签失败：${verification.reason ?? 'signature mismatch'}`,
        );
      }
    }

    const d = params.payload?.data ?? params.payload ?? {};
    const extOrderId = String(d.order_id ?? d.id ?? '').trim();
    const logId =
      params.existingLogId ??
      (
        await this.inboundWebhookLog?.recordReceived({
          provider: 'TIKTOK_SHOP',
          eventType,
          externalEventId: params.eventId || extOrderId || null,
          appId: app.id,
          warehouseId: app.defaultWarehouseId,
          customerId: app.customerId,
          signatureValid: true,
          payload: params.payload,
          headers: { 'x-tts-shop-id': shopRef },
        })
      )?.id ??
      null;

    if (!extOrderId) {
      await this.inboundWebhookLog?.markProcessed(logId, Boolean(params.existingLogId));
      return { accepted: true, skipped: true, reason: 'no_order_id_event', dlqLogId: logId };
    }

    const canonical = {
      externalOrderId: extOrderId,
      orderRef: `TTS-${extOrderId}`,
      platformChannel: 'TIKTOK_SEMI',
      currency: String(d.payment?.currency ?? d.currency ?? 'USD'),
      shipByDeadlineAt: d.rts_sla_time ? new Date(Number(d.rts_sla_time) * 1000).toISOString() : null,
      carrier: d.shipping_provider ?? null,
      trackingNo: d.tracking_number ?? null,
      platformLabelPdfBase64: d.platform_label_pdf_base64 ?? null,
      recipient: {
        name: String(d.recipient_address?.name ?? 'TikTok Buyer'),
        phone: d.recipient_address?.phone_number ?? undefined,
        address1: String(d.recipient_address?.address_line1 ?? 'N/A'),
        address2: d.recipient_address?.address_line2 ?? undefined,
        city: String(d.recipient_address?.city ?? d.recipient_address?.district_info?.[2]?.address_name ?? ''),
        province: String(d.recipient_address?.state ?? d.recipient_address?.district_info?.[1]?.address_name ?? ''),
        zip: String(d.recipient_address?.postal_code ?? ''),
        country: String(d.recipient_address?.region_code ?? 'US'),
      },
      lines: Array.isArray(d.line_items)
        ? d.line_items.map((it: any) => ({
            channelSku: String(it.seller_sku ?? it.sku_id ?? '').trim(),
            title: String(it.product_name ?? 'Item'),
            quantity: Number(it.quantity ?? 1),
            unitPrice: it.sale_price != null ? Number(it.sale_price) : undefined,
          }))
        : [],
    };

    try {
      const ingested = await this.ingestCanonicalChannelOrder(
        app,
        'TIKTOK_SHOP',
        canonical,
        params.eventId ? `WEBHOOK:${params.eventId}` : 'WEBHOOK',
      );
      await this.inboundWebhookLog?.markProcessed(logId, Boolean(params.existingLogId));
      return { accepted: true, provider: 'TIKTOK_SHOP', dlqLogId: logId, ...ingested };
    } catch (err) {
      await this.inboundWebhookLog?.markFailed(logId, err);
      throw err;
    }
  }

  /**
   * PRD-405: Public inbound Temu Semi-Managed Webhook handler with HMAC verification & DLQ logging.
   */
  async handleTemuWebhook(params: {
    appKeyOrMallId?: string;
    signatureHeader?: string;
    eventId?: string;
    rawBody: Buffer | string;
    payload: any;
    skipSignature?: boolean;
    existingLogId?: string;
  }) {
    const appRef = String(params.appKeyOrMallId ?? '').trim();
    if (!appRef) {
      throw new UnauthorizedException('缺少 Temu 应用/店铺标识 (x-temu-app-key / mall_id)');
    }

    const app = await this.prisma.erpIntegrationApp.findFirst({
      where: {
        platform: { in: ['TEMU', 'TEMU_SEMI'] },
        status: 'ACTIVE',
        shopDomainOrAppId: { equals: appRef, mode: 'insensitive' as const },
      },
    });
    if (!app) {
      throw new NotFoundException(`未找到已启用的 Temu 连接器：${appRef}`);
    }

    const eventType = String(params.payload?.type ?? params.payload?.eventType ?? 'ORDER_PENDING_SHIPMENT');
    if (!params.skipSignature) {
      if (!app.webhookSecretEncrypted) {
        throw new UnauthorizedException('该 Temu 连接器尚未配置 webhookSecret，拒绝未经验签的回调');
      }
      const connector = this.sdkRegistry.getChannel('TEMU');
      const secret = decryptSecret(app.webhookSecretEncrypted);
      const verification = connector?.verifyWebhook
        ? connector.verifyWebhook(params.rawBody, String(params.signatureHeader ?? '').trim(), secret)
        : { valid: false, reason: 'Temu connector unavailable' };
      if (!verification.valid) {
        await this.inboundWebhookLog?.recordReceived({
          provider: 'TEMU',
          eventType,
          externalEventId: params.eventId ?? null,
          appId: app.id,
          warehouseId: app.defaultWarehouseId,
          customerId: app.customerId,
          signatureValid: false,
          status: 'FAILED',
          payload: params.payload,
          headers: { 'x-temu-app-key': appRef },
          errorMessage: verification.reason ?? 'HMAC mismatch',
        });
        throw new UnauthorizedException(
          `Temu Webhook 验签失败：${verification.reason ?? 'signature mismatch'}`,
        );
      }
    }

    const po = params.payload?.parentOrderMap ?? params.payload?.data ?? params.payload ?? {};
    const orderList = params.payload?.orderList ?? po?.orderList ?? [];
    const extOrderId = String(po.parentOrderSn ?? po.orderSn ?? '').trim();
    const logId =
      params.existingLogId ??
      (
        await this.inboundWebhookLog?.recordReceived({
          provider: 'TEMU',
          eventType,
          externalEventId: params.eventId || extOrderId || null,
          appId: app.id,
          warehouseId: app.defaultWarehouseId,
          customerId: app.customerId,
          signatureValid: true,
          payload: params.payload,
          headers: { 'x-temu-app-key': appRef },
        })
      )?.id ??
      null;

    if (!extOrderId) {
      await this.inboundWebhookLog?.markProcessed(logId, Boolean(params.existingLogId));
      return { accepted: true, skipped: true, reason: 'no_parent_order_sn', dlqLogId: logId };
    }

    const canonical = {
      externalOrderId: extOrderId,
      orderRef: extOrderId,
      platformChannel: 'TEMU_SEMI',
      currency: String(po.currency ?? 'USD'),
      shipByDeadlineAt: po.expectShipLatestTime
        ? new Date(Number(po.expectShipLatestTime) * 1000).toISOString()
        : null,
      carrier: po.carrierName ?? null,
      trackingNo: po.trackingNumber ?? null,
      platformLabelPdfBase64: po.platformLabelPdfBase64 ?? null,
      recipient: {
        name: String(po.receiptName ?? 'Temu Buyer'),
        phone: po.mobile ?? undefined,
        address1: String(po.addressLine1 ?? 'N/A'),
        address2: po.addressLine2 ?? undefined,
        city: String(po.regionName3 ?? ''),
        province: String(po.regionName2 ?? ''),
        zip: String(po.postCode ?? ''),
        country: String(po.regionCode1 ?? 'US'),
      },
      lines: Array.isArray(orderList)
        ? orderList.map((ol: any) => ({
            channelSku: String(ol.extCode ?? ol.skuId ?? '').trim(),
            title: String(ol.goodsName ?? 'Item'),
            quantity: Number(ol.quantity ?? 1),
          }))
        : [],
    };

    try {
      const ingested = await this.ingestCanonicalChannelOrder(
        app,
        'TEMU',
        canonical,
        params.eventId ? `WEBHOOK:${params.eventId}` : 'WEBHOOK',
      );
      await this.inboundWebhookLog?.markProcessed(logId, Boolean(params.existingLogId));
      return { accepted: true, provider: 'TEMU', dlqLogId: logId, ...ingested };
    } catch (err) {
      await this.inboundWebhookLog?.markFailed(logId, err);
      throw err;
    }
  }

  async listInboundWebhookLogs(query?: {
    provider?: string;
    status?: string;
    warehouseId?: string;
    page?: number;
    pageSize?: number;
  }) {
    if (!this.inboundWebhookLog) {
      return { data: [], pagination: { page: 1, pageSize: 50, total: 0 } };
    }
    return this.inboundWebhookLog.listLogs(query);
  }

  async replayInboundWebhookLog(id: string, actor?: { sub?: string }) {
    if (!this.inboundWebhookLog) {
      throw new BadRequestException('InboundWebhookLog DLQ 服务未启用');
    }
    const row = await this.inboundWebhookLog.findByIdScoped(id);
    if (!row.signatureValid) {
      throw new BadRequestException('该入站回调未通过原始 HMAC 验签，禁止重放以防伪造注入');
    }
    await this.inboundWebhookLog.incrementAttempt(row.id);
    const headers = (row.headersJson ?? {}) as Record<string, string>;
    const payload = (row.payloadJson ?? {}) as Record<string, any>;
    const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');

    let result: any;
    if (row.provider === 'WOOCOMMERCE') {
      result = await this.handleWooCommerceOrderWebhook({
        sourceUrl: headers['x-wc-webhook-source'] || (row.appId ? (await this.prisma.erpIntegrationApp.findUnique({ where: { id: row.appId }, select: { shopDomainOrAppId: true } }))?.shopDomainOrAppId : undefined),
        topic: row.eventType,
        deliveryId: row.externalEventId ?? undefined,
        rawBody,
        payload,
        skipSignature: true,
        existingLogId: row.id,
      });
    } else if (row.provider === 'TIKTOK_SHOP') {
      result = await this.handleTikTokShopWebhook({
        shopIdOrCipher: headers['x-tts-shop-id'] || (row.appId ? (await this.prisma.erpIntegrationApp.findUnique({ where: { id: row.appId }, select: { shopDomainOrAppId: true } }))?.shopDomainOrAppId : undefined),
        eventId: row.externalEventId ?? undefined,
        rawBody,
        payload,
        skipSignature: true,
        existingLogId: row.id,
      });
    } else if (row.provider === 'TEMU') {
      result = await this.handleTemuWebhook({
        appKeyOrMallId: headers['x-temu-app-key'] || (row.appId ? (await this.prisma.erpIntegrationApp.findUnique({ where: { id: row.appId }, select: { shopDomainOrAppId: true } }))?.shopDomainOrAppId : undefined),
        eventId: row.externalEventId ?? undefined,
        rawBody,
        payload,
        skipSignature: true,
        existingLogId: row.id,
      });
    } else {
      throw new BadRequestException(`暂不支持自动重放 ${row.provider} 入站回调`);
    }

    await this.opLog.log({
      entityType: 'INBOUND_WEBHOOK_LOG',
      entityId: row.id,
      action: 'INBOUND_WEBHOOK_REPLAYED',
      afterData: { provider: row.provider, eventType: row.eventType, result },
      description: `人工重放入站 Webhook 死信成功（${row.provider} / ${row.id}）`,
      operatorId: actor?.sub,
    });
    return { replayed: true, id: row.id, provider: row.provider, result };
  }

  /**
   * Milestone B: Platform-agnostic inventory push (routes SHOPIFY to native inventory_levels/set,
   * and WOOCOMMERCE / SDK channels to connector.pushInventory using warehouse-isolated QUALIFIED stock).
   */
  async pushInventoryForApp(
    appId: string,
    opts?: { fullSync?: boolean; actor?: { sub?: string } },
  ) {
    const app = await this.prisma.erpIntegrationApp.findUnique({ where: { id: appId } });
    if (!app) throw new NotFoundException('外部连接器不存在');
    assertWarehouseAccess(app.defaultWarehouseId);
    if (app.platform === 'SHOPIFY') {
      return this.pushShopifyInventory(appId, opts);
    }

    const channelId = this.resolveSdkChannelId(app.platform);
    const connector = this.sdkRegistry.getChannel(channelId);
    if (!connector || !connector.pushInventory) {
      throw new BadRequestException(`平台 ${app.platform} 暂不支持库存主动回推`);
    }

    const token = app.encryptedCredentials ? decryptSecret(app.encryptedCredentials) : '';
    const webhookSecret = app.webhookSecretEncrypted ? decryptSecret(app.webhookSecretEncrypted) : undefined;
    const cfg = {
      shopDomainOrAppId: app.shopDomainOrAppId,
      accessToken: token,
      webhookSecret,
    };

    const mappings = await this.prisma.channelSkuMapping.findMany({
      where: {
        customerId: app.customerId,
        platform: { in: [channelId, 'ALL'] },
      },
      include: { product: { select: { id: true, sku: true } } },
    });
    if (mappings.length === 0) {
      return { appId: app.id, platform: app.platform, skipped: true, reason: 'no_mappings', pushed: 0 };
    }

    const byExternal = new Map<string, typeof mappings>();
    for (const m of mappings) {
      const list = byExternal.get(m.externalSkuCode) ?? [];
      list.push(m);
      byExternal.set(m.externalSkuCode, list);
    }

    const productIds = Array.from(new Set(mappings.map((m) => m.productId)));
    const stockAgg = await this.prisma.inventory.groupBy({
      by: ['productId'],
      where: {
        warehouseId: app.defaultWarehouseId,
        customerId: app.customerId,
        productId: { in: productIds },
        inventoryStatus: 'QUALIFIED',
      },
      _sum: { availableQty: true },
    });
    const availByProduct = new Map<string, number>();
    for (const row of stockAgg) {
      availByProduct.set(row.productId, Number(row._sum.availableQty ?? 0));
    }

    const updates = [...byExternal.entries()].map(([externalSkuCode, rows]) => {
      const platformSpecific = rows.filter((r) => r.platform === channelId);
      const effectiveRows = platformSpecific.length > 0 ? platformSpecific : rows;
      const availableQty = computeBundleAvailableQty(
        effectiveRows.map((r) => ({ productId: r.productId, bundleMultiplier: r.bundleMultiplier })),
        availByProduct,
      );
      return {
        channelSku: externalSkuCode,
        availableQty,
      };
    });

    const pushRes = await connector.pushInventory(cfg, updates);
    await this.prisma.erpIntegrationApp.update({
      where: { id: app.id },
      data: { lastStockSyncAt: new Date(), lastError: null },
    });
    await this.opLog.log({
      entityType: 'ERP_INTEGRATION_APP',
      entityId: app.id,
      action: 'SDK_PUSH_INVENTORY',
      afterData: { platform: app.platform, channelId, requested: updates.length, ...pushRes },
      description: `回推 ${app.platform}（${app.shopDomainOrAppId}）库存：更新 ${pushRes.updated} 个 SKU`,
      operatorId: opts?.actor?.sub,
    });

    return {
      appId: app.id,
      platform: app.platform,
      channelId,
      pushed: pushRes.updated,
      mode: pushRes.mode,
    };
  }

  async pullOrdersForApp(appId: string, actor?: { sub?: string }) {
    const app = await this.prisma.erpIntegrationApp.findUnique({
      where: { id: appId },
      select: { id: true, platform: true },
    });
    if (!app) throw new NotFoundException('ERP/电商应用配置不存在');
    if (app.platform === 'SHOPIFY') {
      return this.pullShopifyOrders(appId, actor);
    }
    const channelId = this.resolveSdkChannelId(app.platform);
    if (this.sdkRegistry.hasChannel(channelId)) {
      return this.syncSdkChannelOrders(appId, actor);
    }
    throw new BadRequestException(`平台 ${app.platform} 暂不支持主动拉单，请通过 OpenERP 推送`);
  }

  async pullAllActiveShopifyApps() {
    const apps = await this.prisma.erpIntegrationApp.findMany({
      where: {
        platform: 'SHOPIFY',
        status: 'ACTIVE',
        syncOrdersEnabled: true,
        encryptedCredentials: { not: null },
      },
      select: { id: true, shopDomainOrAppId: true },
    });
    let succeeded = 0;
    let failed = 0;
    for (const app of apps) {
      try {
        await this.pullShopifyOrders(app.id, { sub: 'cron:shopify.pull' });
        succeeded += 1;
      } catch {
        failed += 1;
      }
    }
    return { totalApps: apps.length, succeeded, failed };
  }

  async pushAllActiveShopifyInventory(fullSync = false) {
    const apps = await this.prisma.erpIntegrationApp.findMany({
      where: {
        platform: 'SHOPIFY',
        status: 'ACTIVE',
        syncStockEnabled: true,
        encryptedCredentials: { not: null },
      },
      select: { id: true, shopDomainOrAppId: true },
    });
    let succeeded = 0;
    let skipped = 0;
    let failed = 0;
    for (const app of apps) {
      try {
        const res = await this.pushShopifyInventory(app.id, {
          fullSync,
          actor: { sub: 'cron:shopify.inventory.push' },
        });
        if ((res as { skipped?: boolean }).skipped) skipped += 1;
        else succeeded += 1;
      } catch {
        failed += 1;
      }
    }
    return { totalApps: apps.length, fullSync, succeeded, skipped, failed };
  }

  /**
   * PRD-405: Generalized scheduled channel order pull across all active channel connectors
   * (SHOPIFY, WOOCOMMERCE, AMAZON_SP_API, TIKTOK_SHOP, TEMU, TEMU_SEMI).
   */
  async pullAllActiveChannelApps() {
    const supportedPlatforms = ['SHOPIFY', 'WOOCOMMERCE', 'AMAZON_SP_API', 'TIKTOK_SHOP', 'TEMU', 'TEMU_SEMI'];
    const apps = await this.prisma.erpIntegrationApp.findMany({
      where: {
        platform: { in: supportedPlatforms },
        status: 'ACTIVE',
        syncOrdersEnabled: true,
        encryptedCredentials: { not: null },
      },
      select: { id: true, platform: true, shopDomainOrAppId: true },
    });
    let succeeded = 0;
    let failed = 0;
    const perPlatform: Record<string, { succeeded: number; failed: number }> = {};
    for (const app of apps) {
      const bucket = perPlatform[app.platform] ?? { succeeded: 0, failed: 0 };
      try {
        if (app.platform === 'SHOPIFY') {
          await this.pullShopifyOrders(app.id, { sub: 'cron:channel.pull' });
        } else {
          await this.syncSdkChannelOrders(app.id, { sub: 'cron:channel.pull' }, { persist: true });
        }
        succeeded += 1;
        bucket.succeeded += 1;
      } catch {
        failed += 1;
        bucket.failed += 1;
      }
      perPlatform[app.platform] = bucket;
    }
    return { totalApps: apps.length, succeeded, failed, perPlatform };
  }

  /**
   * PRD-405: Generalized scheduled channel inventory push across all active channel connectors.
   */
  async pushAllActiveChannelInventory(fullSync = false) {
    const supportedPlatforms = ['SHOPIFY', 'WOOCOMMERCE', 'AMAZON_SP_API', 'TIKTOK_SHOP', 'TEMU', 'TEMU_SEMI'];
    const apps = await this.prisma.erpIntegrationApp.findMany({
      where: {
        platform: { in: supportedPlatforms },
        status: 'ACTIVE',
        syncStockEnabled: true,
        encryptedCredentials: { not: null },
      },
      select: { id: true, platform: true, shopDomainOrAppId: true },
    });
    let succeeded = 0;
    let skipped = 0;
    let failed = 0;
    for (const app of apps) {
      try {
        const res = await this.pushInventoryForApp(app.id, {
          fullSync,
          actor: { sub: 'cron:channel.inventory.push' },
        });
        if ((res as { skipped?: boolean }).skipped) skipped += 1;
        else succeeded += 1;
      } catch {
        failed += 1;
      }
    }
    return { totalApps: apps.length, fullSync, succeeded, skipped, failed };
  }
}
