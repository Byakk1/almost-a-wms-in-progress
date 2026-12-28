import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { assertTransition, OUTBOUND_TRANSITIONS } from '../common/state-machine';
import { IntegrationsService } from '../integrations/integrations.service';
import { BillsService } from '../bills/bills.service';
import { EvidenceStorageService } from '../evidence/evidence-storage.service';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import { decryptSecret, encryptSecret, maskSecretHint } from '../common/crypto-box';
import { assertSafeExternalUrlSync } from '../common/safe-http.util';
import { parseWarehouseAddress } from '../common/destination';
import {
  type CarrierAdapterType,
  type CarrierAdapterV2,
  type CarrierAddress,
  type CarrierCustomsItem,
  type CarrierLabelFormat,
  type CarrierParcel,
  type RateShopRequest,
  SandboxCarrierAdapter,
  createCarrierAdapter,
} from './carrier-adapter';
import {
  AutoRateShopDto,
  BuyLabelDto,
  CreateCarrierAccountDto,
  GenerateLabelDto,
  ImportFuelActualsDto,
  RateShopDto,
  TrackingWebhookDto,
  UpdateCarrierAccountDto,
  VoidLabelDto,
} from './dto/carriers.dto';
import { computeChargeableWeight, kgToLb, kgToOz } from '../billing-charges/dim-weight';
import { compileZoneIndex, resolveZoneIndexed } from '../rate-cards/rate-card-index';
import { createDefaultConnectorRegistry } from '../connector-sdk';
import type { ConfirmationCode } from '../bills/dto/bill.dto';

const ACCOUNT_SAFE_SELECT = {
  id: true,
  code: true,
  name: true,
  adapterType: true,
  ownerType: true,
  warehouseId: true,
  warehouse: { select: { id: true, code: true, name: true } },
  customerId: true,
  customer: { select: { id: true, code: true, name: true } },
  carrierCode: true,
  tokenHint: true,
  externalAccountId: true,
  apiBaseUrl: true,
  labelFormat: true,
  isDefault: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * P2-03 + P0-2: Carrier Integration Service — multi-tenant CarrierAccount pool
 * (WAREHOUSE + CUSTOMER BYOA), pluggable CarrierAdapter v2 (Sandbox / Shippo / EasyPost)
 * for rate shopping, multi-parcel + customs label purchase, OrderLabel persistence,
 * label void/refund, tracking event ingestion, and structured fuel-surcharge import.
 */
@Injectable()
export class CarriersService {
  private readonly fallbackAdapter: CarrierAdapterV2 = new SandboxCarrierAdapter();
  private readonly sdkRegistry = createDefaultConnectorRegistry();

  listSdkCarrierCatalog() {
    return {
      sdkVersion: '0.1.0',
      carriers: this.sdkRegistry.listCarrierManifests(),
    };
  }

  async testAccountConnection(id: string) {
    const account = await this.prisma.carrierAccount.findUnique({ where: { id } });
    if (!account) throw new NotFoundException('承运商账号不存在');
    if (account.warehouseId) assertWarehouseAccess(account.warehouseId);

    const type = String(account.adapterType || 'SANDBOX').toUpperCase();
    const token = account.encryptedApiToken ? decryptSecret(account.encryptedApiToken) : '';
    const sdkCarrier = this.sdkRegistry.getCarrier(type);
    if (sdkCarrier) {
      return sdkCarrier.testConnection({
        accountCode: account.externalAccountId || account.code,
        apiKey: token,
        baseUrl: account.apiBaseUrl ?? undefined,
      });
    }
    return {
      ok: true,
      mode: type === 'SANDBOX' ? 'SANDBOX' : 'LIVE',
      latencyMs: 0,
      message: `${type} carrier account ${account.code} configured`,
      details: { carrierCode: account.carrierCode, ownerType: account.ownerType },
    };
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly integrations: IntegrationsService,
    private readonly billsService: BillsService,
    @Optional() private readonly evidenceStorage?: EvidenceStorageService,
  ) {}

  // ─── P0-2: CarrierAccount Pool CRUD ───────────────────────────────────

  private formatAccount(row: any) {
    return {
      ...row,
      warehouseCode: row.warehouse?.code ?? null,
      warehouseName: row.warehouse?.name ?? null,
      warehouse: undefined,
      customerCode: row.customer?.code ?? null,
      customerName: row.customer?.name ?? null,
      customer: undefined,
    };
  }

  async listAccounts(query?: {
    adapterType?: string;
    ownerType?: string;
    customerId?: string;
    includeInactive?: boolean;
  }) {
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) return [];
    const where: Record<string, unknown> = {};
    if (!query?.includeInactive) where.isActive = true;
    if (query?.adapterType?.trim()) where.adapterType = query.adapterType.trim().toUpperCase();
    if (query?.ownerType?.trim()) where.ownerType = query.ownerType.trim().toUpperCase();
    if (query?.customerId?.trim()) where.customerId = query.customerId.trim();
    if (wh) where.OR = [{ warehouseId: wh }, { warehouseId: null }];

    const rows = await this.prisma.carrierAccount.findMany({
      where,
      select: ACCOUNT_SAFE_SELECT,
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    return rows.map((r) => this.formatAccount(r));
  }

  async createAccount(dto: CreateCarrierAccountDto, actor?: { sub?: string }) {
    const code = dto.code.trim().toUpperCase();
    const adapterType = dto.adapterType.toUpperCase() as CarrierAdapterType;
    const ownerType = (dto.ownerType ?? 'WAREHOUSE').toUpperCase();
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId) ?? null;
    const customerId = dto.customerId?.trim() || null;

    if (ownerType === 'CUSTOMER') {
      if (!customerId) {
        throw new BadRequestException('货主自有账号（CUSTOMER）必须绑定 customerId');
      }
      const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
      if (!customer) throw new NotFoundException('绑定货主不存在');
    } else if (customerId) {
      throw new BadRequestException('仅货主自有账号（CUSTOMER）允许绑定 customerId');
    }

    const normalizedApiBaseUrl = dto.apiBaseUrl?.trim() || null;
    if (normalizedApiBaseUrl) {
      assertSafeExternalUrlSync(normalizedApiBaseUrl, { allowHttp: false });
    }

    let encryptedApiToken: string | null = null;
    let tokenHint: string | null = null;
    if (adapterType !== 'SANDBOX') {
      if (!dto.apiToken?.trim()) {
        throw new BadRequestException(`${adapterType} 实时打单账号必须填写 apiToken`);
      }
      encryptedApiToken = encryptSecret(dto.apiToken.trim());
      tokenHint = maskSecretHint(dto.apiToken.trim());
    } else if (dto.apiToken?.trim()) {
      encryptedApiToken = encryptSecret(dto.apiToken.trim());
      tokenHint = maskSecretHint(dto.apiToken.trim());
    }

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        if (dto.isDefault) {
          await tx.carrierAccount.updateMany({
            where: { ownerType, warehouseId, customerId, isDefault: true },
            data: { isDefault: false },
          });
        }
        const row = await tx.carrierAccount.create({
          data: {
            code,
            name: dto.name.trim(),
            adapterType,
            ownerType,
            warehouseId,
            customerId,
            carrierCode: (dto.carrierCode?.trim() || 'ALL').toUpperCase(),
            encryptedApiToken,
            tokenHint,
            externalAccountId: dto.externalAccountId?.trim() || null,
            apiBaseUrl: normalizedApiBaseUrl,
            labelFormat: (dto.labelFormat ?? 'ZPL').toUpperCase(),
            isDefault: Boolean(dto.isDefault),
            isActive: true,
          },
          select: ACCOUNT_SAFE_SELECT,
        });
        await this.opLog.log(
          {
            entityType: 'CARRIER_ACCOUNT',
            entityId: row.id,
            action: 'CREATE',
            afterData: {
              code: row.code,
              name: row.name,
              adapterType: row.adapterType,
              ownerType: row.ownerType,
              warehouseId: row.warehouseId,
              customerId: row.customerId,
            },
            description: `新增打单账号 ${row.code}（${row.adapterType} / ${row.ownerType}）`,
            operatorId: actor?.sub,
          },
          tx,
        );
        return row;
      });
      return this.formatAccount(created);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`打单账号编码 ${code} 已存在`);
      }
      throw err;
    }
  }

  async updateAccount(id: string, dto: UpdateCarrierAccountDto, actor?: { sub?: string }) {
    const existing = await this.prisma.carrierAccount.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('打单账号不存在');
    assertWarehouseAccess(existing.warehouseId);

    const nextAdapter = (dto.adapterType ?? existing.adapterType).toUpperCase() as CarrierAdapterType;
    const nextOwner = (dto.ownerType ?? existing.ownerType).toUpperCase();
    const nextCustomerId =
      dto.customerId !== undefined ? dto.customerId?.trim() || null : existing.customerId;
    const nextWarehouseId =
      dto.warehouseId !== undefined
        ? (dto.warehouseId ? resolveScopedWarehouseForWrite(dto.warehouseId) : null)
        : existing.warehouseId;

    if (nextOwner === 'CUSTOMER' && !nextCustomerId) {
      throw new BadRequestException('货主自有账号（CUSTOMER）必须绑定 customerId');
    }
    if (nextOwner === 'WAREHOUSE' && nextCustomerId) {
      throw new BadRequestException('仓主账号（WAREHOUSE）不可绑定 customerId');
    }

    if (dto.apiBaseUrl !== undefined && dto.apiBaseUrl?.trim()) {
      assertSafeExternalUrlSync(dto.apiBaseUrl.trim(), { allowHttp: false });
    }

    let tokenPatch: { encryptedApiToken?: string | null; tokenHint?: string | null } = {};
    if (dto.apiToken?.trim()) {
      tokenPatch = {
        encryptedApiToken: encryptSecret(dto.apiToken.trim()),
        tokenHint: maskSecretHint(dto.apiToken.trim()),
      };
    } else if (nextAdapter !== 'SANDBOX' && !existing.encryptedApiToken) {
      throw new BadRequestException(`切换为 ${nextAdapter} 时必须提供 apiToken`);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.carrierAccount.updateMany({
          where: {
            id: { not: id },
            ownerType: nextOwner,
            warehouseId: nextWarehouseId,
            customerId: nextCustomerId,
            isDefault: true,
          },
          data: { isDefault: false },
        });
      }
      const row = await tx.carrierAccount.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          adapterType: nextAdapter,
          ownerType: nextOwner,
          warehouseId: nextWarehouseId,
          customerId: nextCustomerId,
          ...(dto.carrierCode !== undefined
            ? { carrierCode: (dto.carrierCode.trim() || 'ALL').toUpperCase() }
            : {}),
          ...(dto.externalAccountId !== undefined
            ? { externalAccountId: dto.externalAccountId?.trim() || null }
            : {}),
          ...(dto.apiBaseUrl !== undefined ? { apiBaseUrl: dto.apiBaseUrl?.trim() || null } : {}),
          ...(dto.labelFormat !== undefined ? { labelFormat: dto.labelFormat.toUpperCase() } : {}),
          ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          ...tokenPatch,
        },
        select: ACCOUNT_SAFE_SELECT,
      });
      await this.opLog.log(
        {
          entityType: 'CARRIER_ACCOUNT',
          entityId: id,
          action: 'UPDATE',
          afterData: {
            code: row.code,
            adapterType: row.adapterType,
            ownerType: row.ownerType,
            isActive: row.isActive,
          },
          description: `更新打单账号 ${row.code}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return row;
    });
    return this.formatAccount(updated);
  }

  async deleteAccount(id: string, actor?: { sub?: string }) {
    const existing = await this.prisma.carrierAccount.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('打单账号不存在');
    assertWarehouseAccess(existing.warehouseId);
    await this.prisma.carrierAccount.delete({ where: { id } });
    await this.opLog.log({
      entityType: 'CARRIER_ACCOUNT',
      entityId: id,
      action: 'DELETE',
      beforeData: { code: existing.code, adapterType: existing.adapterType },
      description: `删除打单账号 ${existing.code}`,
      operatorId: actor?.sub,
    });
    return { deleted: true, id };
  }

  // ─── P0-2: Adapter Resolution & Shipment Request Builder ──────────────

  private buildAdapterForAccount(account: {
    adapterType: string;
    encryptedApiToken?: string | null;
    apiBaseUrl?: string | null;
    externalAccountId?: string | null;
    labelFormat?: string | null;
  } | null): CarrierAdapterV2 {
    if (!account) return this.fallbackAdapter;
    const type = (account.adapterType || 'SANDBOX').toUpperCase() as CarrierAdapterType;
    const apiToken = account.encryptedApiToken ? decryptSecret(account.encryptedApiToken) : null;
    return createCarrierAdapter({
      adapterType: type,
      apiToken,
      apiBaseUrl: account.apiBaseUrl,
      externalAccountId: account.externalAccountId,
      labelFormat: (account.labelFormat === 'PDF' ? 'PDF' : 'ZPL') as CarrierLabelFormat,
    });
  }

  private async resolveAccountForOrder(
    order: { warehouseId: string; customerId: string; carrier?: string | null },
    explicitAccountId?: string,
    carrierHint?: string,
  ) {
    if (!this.prisma.carrierAccount?.findUnique) return null;

    if (explicitAccountId?.trim()) {
      const acc = await this.prisma.carrierAccount.findUnique({
        where: { id: explicitAccountId.trim() },
      });
      if (!acc || !acc.isActive) {
        throw new NotFoundException('指定的打单账号不存在或已停用');
      }
      if (acc.warehouseId && acc.warehouseId !== order.warehouseId) {
        throw new BadRequestException('该打单账号不适用于当前出库单所属仓库');
      }
      if (acc.ownerType === 'CUSTOMER' && acc.customerId !== order.customerId) {
        throw new BadRequestException('不可使用其他货主的自有打单账号（BYOA）');
      }
      return acc;
    }

    const candidates = await this.prisma.carrierAccount.findMany({
      where: {
        isActive: true,
        OR: [{ warehouseId: order.warehouseId }, { warehouseId: null }],
        AND: [
          {
            OR: [
              { ownerType: 'WAREHOUSE' },
              { ownerType: 'CUSTOMER', customerId: order.customerId },
            ],
          },
        ],
      },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    if (candidates.length === 0) return null;

    const carrierUpper = (carrierHint || order.carrier || '').trim().toUpperCase();
    const score = (a: (typeof candidates)[number]) => {
      let s = 0;
      if (a.ownerType === 'CUSTOMER' && a.customerId === order.customerId) s += 100;
      if (a.warehouseId === order.warehouseId) s += 40;
      if (carrierUpper && a.carrierCode.toUpperCase() === carrierUpper) s += 30;
      else if (a.carrierCode.toUpperCase() === 'ALL') s += 10;
      if (a.isDefault) s += 20;
      return s;
    };

    return [...candidates].sort((a, b) => score(b) - score(a))[0];
  }

  private buildWarehouseFromAddress(wh?: {
    name?: string | null;
    code?: string | null;
    address?: string | null;
    pickupAddress?: string | null;
  } | null): CarrierAddress {
    const raw = (wh?.pickupAddress || wh?.address || '').trim();
    const parsed = parseWarehouseAddress(raw);
    const parts = raw.split('/').map((s) => s.trim());
    // Common structured format in Cherry WMS: Country/Province/City//Street1///Zip
    return {
      name: wh?.name || wh?.code || 'Cherry Warehouse',
      street1: parts[4] || raw || '1 Warehouse Way',
      city: parts[2] || 'Toronto',
      state: parsed.jurisdiction || parts[1] || 'ON',
      zip: parts[7] || 'M5V1E3',
      country: parsed.countryCode || parts[0] || 'CA',
    };
  }

  private buildRateShopRequest(
    order: any,
    carrierFilter?: string,
    externalAccountId?: string | null,
  ): RateShopRequest {
    const from = this.buildWarehouseFromAddress(order.warehouse);
    const to: CarrierAddress = {
      name: order.recipientName || 'Recipient',
      company: order.recipientCompany || undefined,
      street1: order.recipientAddress1 || 'N/A',
      street2: order.recipientAddress2 || undefined,
      city: order.recipientCity || '',
      state: order.recipientProvince || '',
      zip: order.recipientZip || '',
      country: (order.recipientCountry || from.country || 'CA').toUpperCase(),
      phone: order.recipientPhone || undefined,
      email: order.recipientEmail || undefined,
    };

    const boxes: Array<any> = Array.isArray(order.boxes) ? order.boxes : [];
    let parcels: CarrierParcel[];
    if (boxes.length > 0) {
      parcels = boxes.map((b, idx) => ({
        weightKg: Math.max(0.05, Number(b.weightKg ?? b.actualWeightKg ?? 1)),
        lengthCm: Math.max(1, Number(b.lengthCm ?? 20)),
        widthCm: Math.max(1, Number(b.widthCm ?? 15)),
        heightCm: Math.max(1, Number(b.heightCm ?? 10)),
        reference: b.boxNo || `BOX-${idx + 1}`,
      }));
    } else {
      const weightKg = Number(
        order.packageBillingWeight ?? order.packageActualWeight ?? order.totalWeightKg ?? 1,
      );
      parcels = [
        {
          weightKg: Number.isFinite(weightKg) && weightKg > 0 ? weightKg : 1,
          lengthCm: Math.max(1, Number(order.packageLength ?? 20)),
          widthCm: Math.max(1, Number(order.packageWidth ?? 15)),
          heightCm: Math.max(1, Number(order.packageHeight ?? 10)),
          reference: order.orderNo,
        },
      ];
    }

    const items: Array<any> = Array.isArray(order.items) ? order.items : [];
    const customsItems: CarrierCustomsItem[] = items
      .filter((it) => it.product)
      .map((it) => {
        const qty = Math.max(1, Number(it.shippedQty || it.packedQty || it.requiredQty || 1));
        return {
          description: it.product.nameEn || it.product.name || it.product.sku || 'Merchandise',
          quantity: qty,
          unitWeightKg: Math.max(0.01, Number(it.product.weight ?? 0.5)),
          unitValue: Math.max(0.01, Number(it.product.declaredValue ?? it.product.actualValue ?? 10)),
          currency: (it.product.currency || 'USD').toUpperCase(),
          hsCode: it.product.hsCode || undefined,
          originCountry: (it.product.originCountry || 'CN').toUpperCase(),
          sku: it.product.sku || undefined,
        };
      });

    return {
      orderNo: order.orderNo,
      from,
      to,
      parcels,
      customsItems,
      carrierFilter: carrierFilter?.trim() || undefined,
      externalAccountId: externalAccountId || undefined,
    };
  }

  private async loadOrderForCarrier(orderId: string) {
    const order = await this.prisma.outboundOrder.findUnique({
      where: { id: orderId },
      include: {
        warehouse: true,
        boxes: true,
        items: { include: { product: true } },
      },
    });
    if (!order) throw new NotFoundException('出库单不存在');
    assertWarehouseAccess(order.warehouseId);
    return order;
  }

  // ─── P0-2: Rate-Shop, BuyLabel & VoidLabel ────────────────────────────

  async rateShop(orderId: string, dto: RateShopDto = {}) {
    const order = await this.loadOrderForCarrier(orderId);
    if (order.status === 'CANCELLED') {
      throw new BadRequestException('已取消的出库单不可询价');
    }

    const account = await this.resolveAccountForOrder(order, dto.carrierAccountId, dto.carrier);
    const adapter = this.buildAdapterForAccount(account);
    const req = this.buildRateShopRequest(
      order,
      dto.carrier || (account?.carrierCode && account.carrierCode !== 'ALL' ? account.carrierCode : undefined),
      account?.externalAccountId,
    );
    const quotes = await adapter.rateShop(req);

    return {
      orderId: order.id,
      orderNo: order.orderNo,
      carrierAccountId: account?.id ?? null,
      carrierAccountCode: account?.code ?? 'BUILTIN_SANDBOX',
      ownerType: account?.ownerType ?? 'WAREHOUSE',
      adapter: adapter.name,
      parcelCount: req.parcels.length,
      customsItemCount: req.customsItems?.length ?? 0,
      quotes,
    };
  }

  /**
   * PRD-310: Multi-Account & Local COST Card Auto Rate-Shopping Engine.
   * Concurrently queries all active eligible CarrierAccounts (customer BYOA + warehouse accounts)
   * plus active local COST SHIPPING RateCards, filters out battery/hazmat air-prohibited and
   * SLA-violating services, ranks by true landed cost, and optionally auto-buys the winning label.
   */
  async autoRateShop(orderId: string, dto: AutoRateShopDto = {}, actor?: { sub?: string }) {
    const order = await this.loadOrderForCarrier(orderId);
    if (order.status === 'CANCELLED') {
      throw new BadRequestException('已取消的出库单不可自动比价');
    }

    const AIR_SERVICE_RE = /\b(AIR|EXPRESS|NEXT[_\s-]?DAY|OVERNIGHT|2[_\s-]?DAY|PRIORITY[_\s-]?MAIL[_\s-]?EXPRESS|EXPEDITED)\b/i;
    const BATTERY_CONFIGS = new Set(['纯电池', '内置电池', '配套电池', 'PURE_BATTERY', 'BUILT_IN_BATTERY', 'PACKED_WITH_BATTERY']);
    const HAZMAT_TYPE_RE = /HAZMAT|BATTERY|LIQUID|POWDER|DANGEROUS|锂电|危险品|纯电/i;

    const hasBatteryOrHazmat = (order.items ?? []).some((it) => {
      const bc = String(it.product?.batteryConfig ?? '').trim();
      const itemType = String(it.product?.itemType ?? '').trim();
      return (bc && BATTERY_CONFIGS.has(bc)) || (itemType && HAZMAT_TYPE_RE.test(itemType));
    });

    const markupPct = Number.isFinite(Number(dto.markupPct)) ? Number(dto.markupPct) : 15;
    let effectiveMaxTransitDays: number | null = dto.maxTransitDays ?? null;
    if (effectiveMaxTransitDays == null && (order as any).shipByDeadlineAt) {
      const hrsLeft = (new Date((order as any).shipByDeadlineAt).getTime() - Date.now()) / 3_600_000;
      if (hrsLeft > 0 && hrsLeft <= 72) {
        effectiveMaxTransitDays = Math.max(1, Math.ceil(hrsLeft / 24) + 2);
      }
    }

    // Load active FX rates & customer billing currency for accurate cross-currency ranking
    const [currencyRows, customerMeta] = await Promise.all([
      typeof (this.prisma as any).currency?.findMany === 'function'
        ? this.prisma.currency.findMany({
            where: { isActive: true },
            select: { code: true, exchangeRateToBase: true, isBase: true },
          })
        : Promise.resolve([]),
      typeof (this.prisma as any).customer?.findUnique === 'function'
        ? this.prisma.customer.findUnique({
            where: { id: order.customerId },
            select: { billingCurrency: true },
          })
        : Promise.resolve(null),
    ]);
    const fxRateByCode = new Map<string, number>();
    let baseCurrency = 'USD';
    for (const c of currencyRows as Array<{ code: string; exchangeRateToBase: unknown; isBase?: boolean }>) {
      const code = c.code.trim().toUpperCase();
      const rate = Number(c.exchangeRateToBase);
      if (Number.isFinite(rate) && rate > 0) fxRateByCode.set(code, rate);
      if (c.isBase) baseCurrency = code;
    }
    const comparisonCurrency = (customerMeta?.billingCurrency || baseCurrency || 'USD').trim().toUpperCase();
    const fxWarnings = new Set<string>();
    const normalizeCost = (amount: number, sourceCurrency?: string | null): { normalizedCost: number; fxMissing: boolean } => {
      const src = (sourceCurrency || comparisonCurrency).trim().toUpperCase();
      if (src === comparisonCurrency) {
        return { normalizedCost: Math.round((amount + Number.EPSILON) * 100) / 100, fxMissing: false };
      }
      const fromRate = fxRateByCode.get(src);
      const toRate = fxRateByCode.get(comparisonCurrency);
      if (!fromRate || !toRate) {
        fxWarnings.add(`FX_MISSING (${src} -> ${comparisonCurrency})`);
        return { normalizedCost: Math.round((amount + Number.EPSILON) * 100) / 100, fxMissing: true };
      }
      return {
        normalizedCost: Math.round((amount * (fromRate / toRate) + Number.EPSILON) * 100) / 100,
        fxMissing: false,
      };
    };

    // 1. Discover all active eligible CarrierAccounts for this warehouse & customer
    const accounts = await this.prisma.carrierAccount.findMany({
      where: {
        isActive: true,
        OR: [
          { warehouseId: order.warehouseId, customerId: order.customerId },
          { warehouseId: null, customerId: order.customerId },
          { warehouseId: order.warehouseId, customerId: null },
          { warehouseId: null, customerId: null },
        ],
      },
      orderBy: [{ ownerType: 'asc' }, { isDefault: 'desc' }, { updatedAt: 'desc' }],
    });

    const accountTargets = accounts.length > 0 ? accounts : [null];
    const rawQuotes: Array<{
      source: 'CARRIER_API' | 'LOCAL_COST_CARD';
      carrierAccountId: string | null;
      carrierAccountCode: string;
      ownerType: string;
      adapter: string;
      carrier: string;
      serviceLevel: string;
      serviceName: string;
      rateId: string;
      shipmentId: string | null;
      landedCost: number;
      currency: string;
      normalizedCost: number;
      comparisonCurrency: string;
      fxMissing: boolean;
      estimatedDays: number | null;
      estimatedSellPrice: number;
      estimatedMargin: number;
      isRecommended?: boolean;
    }> = [];
    const errors: Array<{ accountCode: string; error: string }> = [];

    // 2. Concurrent live API rate-shopping across all active accounts
    const settled = await Promise.allSettled(
      accountTargets.map(async (acc) => {
        const adapter = this.buildAdapterForAccount(acc);
        const req = this.buildRateShopRequest(
          order,
          acc?.carrierCode && acc.carrierCode !== 'ALL' ? acc.carrierCode : undefined,
          acc?.externalAccountId,
        );
        const quotes = await adapter.rateShop(req);
        return { acc, adapterName: adapter.name, quotes };
      }),
    );

    for (let i = 0; i < settled.length; i += 1) {
      const item = settled[i];
      const acc = accountTargets[i];
      if (item.status === 'rejected') {
        errors.push({
          accountCode: acc?.code ?? 'BUILTIN_SANDBOX',
          error: item.reason instanceof Error ? item.reason.message : String(item.reason),
        });
        continue;
      }
      for (const q of item.value.quotes) {
        const cost = Math.round((Number(q.amount) + Number.EPSILON) * 100) / 100;
        const ownerType = acc?.ownerType ?? 'WAREHOUSE';
        const sell =
          ownerType === 'CUSTOMER'
            ? 0
            : Math.round((cost * (1 + markupPct / 100) + Number.EPSILON) * 100) / 100;
        const fx = normalizeCost(cost, q.currency);
        rawQuotes.push({
          source: 'CARRIER_API',
          carrierAccountId: acc?.id ?? null,
          carrierAccountCode: acc?.code ?? 'BUILTIN_SANDBOX',
          ownerType,
          adapter: item.value.adapterName,
          carrier: q.carrier,
          serviceLevel: q.serviceLevel,
          serviceName: q.serviceName,
          rateId: q.rateId,
          shipmentId: q.shipmentId ?? null,
          landedCost: cost,
          currency: q.currency,
          normalizedCost: fx.normalizedCost,
          comparisonCurrency,
          fxMissing: fx.fxMissing,
          estimatedDays: q.estimatedDays ?? null,
          estimatedSellPrice: sell,
          estimatedMargin: ownerType === 'CUSTOMER' ? 0 : Math.round((sell - cost + Number.EPSILON) * 100) / 100,
        });
      }
    }

    // 3. Optional local COST SHIPPING RateCards comparison (with ShippingZone & half-open [start, end) tier bounds)
    if (dto.includeLocalCostCards !== false && typeof this.prisma.rateCard?.findMany === 'function') {
      const reqSample = this.buildRateShopRequest(order);
      const totalActualKg = reqSample.parcels.reduce((s, p) => s + p.weightKg, 0);
      const totalVolCm3 = reqSample.parcels.reduce((s, p) => s + p.lengthCm * p.widthCm * p.heightCm, 0);
      const destLookup =
        (order.recipientZip || order.recipientProvince || order.recipientCountry || '').trim();
      const originCode = (order.warehouse?.code || '').trim();

      const costCards = await this.prisma.rateCard.findMany({
        where: {
          type: 'SHIPPING',
          cardRole: 'COST',
          status: 'ACTIVE',
          OR: [
            { customers: { some: { customerId: order.customerId } } },
            { isDefault: true },
          ],
        },
        include: { items: true, zones: true },
      });

      for (const card of costCards) {
        const unitSystem = (card as any).unitSystem === 'IMPERIAL' ? 'IMPERIAL' : 'METRIC';
        const dim = computeChargeableWeight({
          actualWeightKg: totalActualKg,
          volumeCm3: totalVolCm3,
          unitSystem,
          dimDivisor: card.dimDivisor ? Number(card.dimDivisor) : null,
        });

        const cardZones = (card as any).zones ?? [];
        const matchedZone =
          cardZones.length > 0 && destLookup
            ? resolveZoneIndexed(compileZoneIndex(cardZones), destLookup, originCode)
            : null;

        const shippingItems = (card.items ?? []).filter((it) => {
          if (it.quoteOnRequest) return false;
          if (it.itemCode !== 'SHIPPING' && it.itemCode !== 'FREIGHT_FEE') return false;
          const itemZone = (it as any).zone?.trim() || null;
          if (cardZones.length > 0) {
            if (matchedZone) return itemZone === matchedZone || itemZone === null;
            return itemZone === null;
          }
          return itemZone === null;
        });

        for (const it of shippingItems) {
          const basisVal =
            it.tierBasis === 'WEIGHT_LB'
              ? kgToLb(dim.chargeableWeightKg)
              : it.tierBasis === 'WEIGHT_OZ'
                ? kgToOz(dim.chargeableWeightKg)
                : dim.chargeableWeightKg;
          const start = it.rangeStart !== null && it.rangeStart !== undefined ? Number(it.rangeStart) : 0;
          const end = it.rangeEnd !== null && it.rangeEnd !== undefined ? Number(it.rangeEnd) : Infinity;
          // Strict left-closed, right-open [rangeStart, rangeEnd) matching schema.prisma & rate-card-index.ts
          if (it.tierBasis !== 'NONE' && (basisVal < start || basisVal >= end)) continue;

          const unitPrice = Number(it.unitPrice ?? 0);
          const qtyScale =
            it.chargeUnit === 'PER_KG'
              ? dim.chargeableWeightKg
              : it.chargeUnit === 'PER_LB'
                ? kgToLb(dim.chargeableWeightKg)
                : it.chargeUnit === 'PER_OZ'
                  ? kgToOz(dim.chargeableWeightKg)
                  : 1;
          const rawCost = Math.max(Number(it.minFee ?? 0), unitPrice * qtyScale);
          const cost = Math.round((rawCost + Number.EPSILON) * 100) / 100;
          const sell = Math.round((cost * (1 + markupPct / 100) + Number.EPSILON) * 100) / 100;
          const cardCurrency = card.currency || 'USD';
          const fx = normalizeCost(cost, cardCurrency);
          rawQuotes.push({
            source: 'LOCAL_COST_CARD',
            carrierAccountId: null,
            carrierAccountCode: card.name,
            ownerType: 'WAREHOUSE',
            adapter: 'LOCAL_COST_CARD',
            carrier: card.name,
            serviceLevel: it.itemCode ?? 'SHIPPING',
            serviceName:
              (it.itemName || `${card.name} (${it.chargeUnit})`) +
              (matchedZone ? ` [Zone ${matchedZone}]` : ''),
            rateId: `card:${card.id}:${it.id}`,
            shipmentId: null,
            landedCost: cost,
            currency: cardCurrency,
            normalizedCost: fx.normalizedCost,
            comparisonCurrency,
            fxMissing: fx.fxMissing,
            estimatedDays: 4,
            estimatedSellPrice: sell,
            estimatedMargin: Math.round((sell - cost + Number.EPSILON) * 100) / 100,
          });
        }
      }
    }

    // 4. Compliance & SLA filtering
    const eligibleQuotes: typeof rawQuotes = [];
    const excludedQuotes: Array<(typeof rawQuotes)[number] & { excludeReason: string }> = [];

    for (const q of rawQuotes) {
      if (hasBatteryOrHazmat && !dto.allowAir && AIR_SERVICE_RE.test(`${q.serviceLevel} ${q.serviceName}`)) {
        excludedQuotes.push({ ...q, excludeReason: 'AIR_PROHIBITED_BATTERY_OR_HAZMAT' });
        continue;
      }
      if (effectiveMaxTransitDays != null && q.estimatedDays != null && q.estimatedDays > effectiveMaxTransitDays) {
        excludedQuotes.push({ ...q, excludeReason: `EXCEEDS_SLA_TRANSIT_DAYS (${q.estimatedDays}d > ${effectiveMaxTransitDays}d)` });
        continue;
      }
      eligibleQuotes.push(q);
    }

    // Rank by FX-normalized cost in comparisonCurrency so CAD vs USD quotes compare apples-to-apples
    eligibleQuotes.sort((a, b) => {
      if (a.normalizedCost !== b.normalizedCost) return a.normalizedCost - b.normalizedCost;
      const dA = a.estimatedDays ?? 99;
      const dB = b.estimatedDays ?? 99;
      if (dA !== dB) return dA - dB;
      return a.ownerType === 'CUSTOMER' ? -1 : b.ownerType === 'CUSTOMER' ? 1 : 0;
    });

    const recommended = eligibleQuotes[0] ?? null;
    if (recommended) {
      recommended.isRecommended = true;
    }

    let purchasedLabel: Awaited<ReturnType<CarriersService['buyLabel']>> | null = null;
    if (dto.autoBuy && recommended && recommended.source === 'CARRIER_API') {
      purchasedLabel = await this.buyLabel(
        order.id,
        {
          carrierAccountId: recommended.carrierAccountId ?? undefined,
          carrier: recommended.carrier,
          serviceLevel: recommended.serviceLevel,
          rateId: recommended.rateId,
          shipmentId: recommended.shipmentId ?? undefined,
          labelFormat: dto.labelFormat,
          forceRegenerate: dto.forceRegenerate,
        },
        actor,
      );
    }

    const addressValidation = this.evaluateRecipientRdi(order);

    return {
      orderId: order.id,
      orderNo: order.orderNo,
      comparisonCurrency,
      fxWarnings: [...fxWarnings],
      addressValidation,
      hasBatteryOrHazmat,
      effectiveMaxTransitDays,
      markupPct,
      accountsQueried: accountTargets.length,
      recommended,
      purchasedLabel,
      eligibleQuotes,
      excludedQuotes,
      errors,
    };
  }

  async buyLabel(orderId: string, dto: BuyLabelDto = {}, actor?: { sub?: string }) {
    const order = await this.loadOrderForCarrier(orderId);
    if (order.status === 'CANCELLED') {
      throw new BadRequestException('已取消的出库单不可生成面单');
    }
    if (order.trackingNo && !dto.forceRegenerate) {
      throw new BadRequestException(
        `出库单 ${order.orderNo} 已有跟踪号 ${order.trackingNo}，如需重打请传 forceRegenerate=true`,
      );
    }

    const account = await this.resolveAccountForOrder(order, dto.carrierAccountId, dto.carrier);
    const adapter = this.buildAdapterForAccount(account);
    const baseReq = this.buildRateShopRequest(order, dto.carrier, account?.externalAccountId);
    const format: CarrierLabelFormat =
      dto.labelFormat ?? (account?.labelFormat === 'PDF' ? 'PDF' : 'ZPL');

    const purchased = await adapter.buyLabel({
      ...baseReq,
      carrier: dto.carrier?.trim() || order.carrier || undefined,
      serviceLevel: dto.serviceLevel?.trim() || undefined,
      rateId: dto.rateId?.trim() || undefined,
      shipmentId: dto.shipmentId?.trim() || undefined,
      labelFormat: format,
    });

    const ext = purchased.labelFormat === 'PDF' ? 'pdf' : 'zpl';
    const fileName = `${order.orderNo}-${purchased.trackingNo}.${ext}`;

    // Sprint 2 (S2-T1): Offload label binary to Object Storage when LABEL_STORAGE=s3
    let labelObjectKey: string | null = null;
    let labelContentBase64: string | null = purchased.labelPayloadBase64;
    if (
      (process.env.LABEL_STORAGE ?? '').trim().toLowerCase() === 's3' &&
      this.evidenceStorage
    ) {
      const safeOrder = order.orderNo.replace(/[^a-zA-Z0-9._-]/g, '_');
      const safeTrk = purchased.trackingNo.replace(/[^a-zA-Z0-9._-]/g, '_');
      const key = `labels/${order.warehouseId}/${safeOrder}/${safeTrk}-${Date.now()}.${ext}`;
      const mime = purchased.labelFormat === 'PDF' ? 'application/pdf' : 'text/plain';
      const rawBuf = Buffer.from(purchased.labelPayloadBase64, 'base64');
      await this.evidenceStorage.putBuffer(key, rawBuf, mime);
      labelObjectKey = key;
      labelContentBase64 = null;
    }

    const createdLabel = await this.prisma.$transaction(async (tx) => {
      await tx.outboundOrder.update({
        where: { id: orderId },
        data: {
          carrier: purchased.carrier,
          trackingNo: purchased.trackingNo,
          ...(purchased.serviceLevel ? { serviceName: purchased.serviceLevel } : {}),
        },
      });

      let savedLabel: any = null;
      if (tx.orderLabel?.create) {
        savedLabel = await tx.orderLabel.create({
          data: {
            outboundOrderId: orderId,
            warehouseId: order.warehouseId,
            carrierAccountId: account?.id ?? null,
            source: 'CARRIER_API',
            format: purchased.labelFormat,
            fileName,
            contentBase64: labelContentBase64,
            objectKey: labelObjectKey,
            carrier: purchased.carrier,
            serviceLevel: purchased.serviceLevel ?? null,
            trackingNo: purchased.trackingNo,
            externalShipmentId: purchased.externalShipmentId,
            externalRateId: purchased.externalRateId ?? null,
            carrierQuotedCost: purchased.carrierQuotedCost,
            costCurrency: purchased.costCurrency,
            status: 'ACTIVE',
            uploadedBy: actor?.sub ?? null,
          },
        });
      }

      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER',
          entityId: orderId,
          action: 'GENERATE_LABEL',
          beforeData: { carrier: order.carrier, trackingNo: order.trackingNo },
          afterData: {
            carrier: purchased.carrier,
            serviceLevel: purchased.serviceLevel ?? null,
            trackingNo: purchased.trackingNo,
            adapter: purchased.adapter,
            carrierAccountId: account?.id ?? null,
            ownerType: account?.ownerType ?? 'WAREHOUSE',
            externalShipmentId: purchased.externalShipmentId,
            carrierQuotedCost: purchased.carrierQuotedCost,
            costCurrency: purchased.costCurrency,
            labelId: savedLabel?.id ?? null,
          },
          description: `生成面单并回填跟踪号 ${purchased.trackingNo}（${purchased.carrier} / ${purchased.adapter}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      await this.integrations.enqueueEvent(
        {
          eventType: 'ORDER_LABEL_GENERATED',
          entityType: 'OUTBOUND_ORDER',
          entityId: orderId,
          warehouseId: order.warehouseId,
          customerId: order.customerId,
          payload: {
            orderNo: order.orderNo,
            carrier: purchased.carrier,
            serviceLevel: purchased.serviceLevel ?? null,
            trackingNo: purchased.trackingNo,
            labelId: savedLabel?.id ?? null,
            ownerType: account?.ownerType ?? 'WAREHOUSE',
          },
        },
        tx,
      );

      return savedLabel;
    });

    return {
      orderId,
      orderNo: order.orderNo,
      labelId: createdLabel?.id ?? null,
      carrierAccountId: account?.id ?? null,
      ownerType: account?.ownerType ?? 'WAREHOUSE',
      carrier: purchased.carrier,
      serviceLevel: purchased.serviceLevel ?? null,
      trackingNo: purchased.trackingNo,
      externalShipmentId: purchased.externalShipmentId,
      carrierQuotedCost: purchased.carrierQuotedCost,
      costCurrency: purchased.costCurrency,
      labelFormat: purchased.labelFormat,
      labelPayload: purchased.labelPayloadText ?? purchased.labelPayloadBase64,
      labelPayloadBase64: purchased.labelPayloadBase64,
      adapter: purchased.adapter,
    };
  }

  /** Legacy v1 alias: routes to v2 buyLabel(). */
  async generateLabel(orderId: string, dto: GenerateLabelDto, actor?: { sub?: string }) {
    return this.buyLabel(orderId, dto, actor);
  }

  async voidLabel(labelId: string, dto: VoidLabelDto = {}, actor?: { sub?: string }) {
    const label = await this.prisma.orderLabel.findUnique({
      where: { id: labelId },
      include: {
        carrierAccount: true,
        outboundOrder: { select: { id: true, orderNo: true, customerId: true, warehouseId: true } },
      },
    });
    if (!label) throw new NotFoundException('面单记录不存在');
    assertWarehouseAccess(label.warehouseId);

    if (label.source !== 'CARRIER_API' || !label.externalShipmentId) {
      throw new BadRequestException('仅通过承运商 API 购买且带外部单号的面单支持在线作废退款');
    }
    if (label.status === 'VOIDED' || label.status === 'REFUNDED') {
      return {
        labelId: label.id,
        status: label.status,
        refunded: label.status === 'REFUNDED',
        alreadyVoided: true,
      };
    }

    const adapter = this.buildAdapterForAccount(label.carrierAccount ?? null);
    try {
      const res = await adapter.voidLabel({
        externalShipmentId: label.externalShipmentId,
        trackingNo: label.trackingNo ?? undefined,
        reason: dto.reason,
      });
      const finalStatus = res.status === 'REFUNDED' ? 'REFUNDED' : 'VOIDED';
      const now = new Date();

      await this.prisma.$transaction(async (tx) => {
        await tx.orderLabel.update({
          where: { id: label.id },
          data: { status: finalStatus, voidedAt: now, voidError: null },
        });
        await this.opLog.log(
          {
            entityType: 'ORDER_LABEL',
            entityId: label.id,
            action: 'VOID_LABEL',
            beforeData: { status: label.status },
            afterData: { status: finalStatus, externalRefundId: res.externalRefundId ?? null },
            description: `作废面单 ${label.trackingNo ?? label.id}（${finalStatus}）${dto.reason ? `：${dto.reason}` : ''}`,
            operatorId: actor?.sub,
          },
          tx,
        );
        await this.integrations.enqueueEvent(
          {
            eventType: 'ORDER_LABEL_VOIDED',
            entityType: 'OUTBOUND_ORDER',
            entityId: label.outboundOrderId,
            warehouseId: label.warehouseId,
            customerId: label.outboundOrder?.customerId ?? undefined,
            payload: {
              orderNo: label.outboundOrder?.orderNo ?? null,
              labelId: label.id,
              trackingNo: label.trackingNo,
              status: finalStatus,
              refunded: res.refunded,
              reason: dto.reason ?? null,
            },
          },
          tx,
        );
      });

      return {
        labelId: label.id,
        trackingNo: label.trackingNo,
        status: finalStatus,
        refunded: res.refunded,
        externalRefundId: res.externalRefundId ?? null,
        message: res.message ?? null,
      };
    } catch (err) {
      const errMsg = (err instanceof Error ? err.message : String(err)).slice(0, 400);
      await this.prisma.orderLabel.update({
        where: { id: label.id },
        data: { status: 'VOID_FAILED', voidError: errMsg },
      });
      await this.opLog.log({
        entityType: 'ORDER_LABEL',
        entityId: label.id,
        action: 'VOID_LABEL_FAILED',
        beforeData: { status: label.status },
        afterData: { status: 'VOID_FAILED', voidError: errMsg },
        description: `面单作废失败 ${label.trackingNo ?? label.id}：${errMsg}`,
        operatorId: actor?.sub,
      });
      throw new BadRequestException(`面单作废失败：${errMsg}`);
    }
  }

  /**
   * P0-2: Best-effort post-commit label void helper invoked by InterceptsService.complete().
   * Never throws: failures are persisted as VOID_FAILED so warehouse restocking is never rolled back.
   */
  async voidOrderLabels(orderId: string, reason: string, actor?: { sub?: string }) {
    if (!this.prisma.orderLabel?.findMany) return [];
    const labels = await this.prisma.orderLabel.findMany({
      where: {
        outboundOrderId: orderId,
        source: 'CARRIER_API',
        externalShipmentId: { not: null },
        status: { in: ['ACTIVE', 'VOID_REQUESTED'] },
      },
      select: { id: true, trackingNo: true },
    });

    const summary: Array<{ labelId: string; trackingNo: string | null; status: string; error?: string }> = [];
    for (const lb of labels) {
      try {
        const res = await this.voidLabel(lb.id, { reason }, actor);
        summary.push({ labelId: lb.id, trackingNo: lb.trackingNo, status: res.status });
      } catch (err) {
        summary.push({
          labelId: lb.id,
          trackingNo: lb.trackingNo,
          status: 'VOID_FAILED',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return summary;
  }

  // ─── Tracking Webhook, Fuel Import & Issue Sync ───────────────────────

  async ingestTrackingEvent(dto: TrackingWebhookDto, actor?: { sub?: string }) {
    const order = await this.prisma.outboundOrder.findFirst({
      where: { trackingNo: dto.trackingNo.trim() },
    });
    if (!order) throw new NotFoundException(`未找到跟踪号为 ${dto.trackingNo} 的出库单`);
    assertWarehouseAccess(order.warehouseId);

    const traceText = `[${new Date().toISOString()}] ${dto.status}${dto.detail ? ` — ${dto.detail}` : ''}`;
    await this.prisma.$transaction(async (tx) => {
      await tx.outboundOrder.update({
        where: { id: order.id },
        data: { trackingTrace: traceText },
      });
      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER',
          entityId: order.id,
          action: 'TRACKING_UPDATE',
          afterData: { trackingNo: dto.trackingNo, status: dto.status, detail: dto.detail },
          description: `承运商轨迹更新 ${order.orderNo}：${dto.status}`,
          operatorId: actor?.sub,
        },
        tx,
      );
    });

    return { orderId: order.id, orderNo: order.orderNo, trackingNo: order.trackingNo, trackingTrace: traceText };
  }

  /**
   * P2-03 + Phase 0: Match carrier pass-through fuel surcharge rows against provisional
   * CustomerBills. Supports dryRun preview (default true), staged logging, or live
   * finalization via BillsService.finalize() when `dryRun=false` & `applyFinalize=true`.
   */
  async importFuelActuals(dto: ImportFuelActualsDto, actor?: { sub?: string }) {
    const dryRun = dto.dryRun !== false;
    const applyFinalize = !dryRun && dto.applyFinalize === true;
    const surchargeCode = (dto.surchargeCode?.trim() || 'FUEL').toUpperCase();
    const confirmations: ConfirmationCode[] = dto.confirmations ?? [];

    const surchargeDef = await this.prisma.surcharge.findUnique({
      where: { code_customerScope: { code: surchargeCode, customerScope: '' } },
      select: { code: true, calcType: true },
    });
    if (surchargeDef && surchargeDef.calcType !== 'PASS_THROUGH') {
      throw new BadRequestException(
        `附加费 ${surchargeCode} 的计算方式为 ${surchargeDef.calcType}，仅 PASS_THROUGH（实报实销）支持实报导入`,
      );
    }

    const results: Array<{
      billNo: string;
      matched: boolean;
      billId?: string;
      surchargeCode: string;
      fuelAmount: number;
      status: string;
      finalizedAmount?: number;
      pendingCodes?: string[];
      pendingConfirmations?: ConfirmationCode[];
      blockers?: string[];
      error?: string;
    }> = [];

    for (const row of dto.rows ?? []) {
      const billNo = row.billNo.trim();
      const bill = await this.prisma.customerBill.findUnique({
        where: { billNo },
        include: { items: true },
      });
      if (!bill) {
        results.push({
          billNo,
          matched: false,
          surchargeCode,
          fuelAmount: row.fuelAmount,
          status: 'NOT_FOUND',
        });
        continue;
      }

      const fuelItem = bill.items.find(
        (it) =>
          it.feeType === surchargeCode &&
          it.isProvisional &&
          (it.kind === 'SURCHARGE' || it.kind === null),
      );
      if (!bill.isProvisional || !fuelItem) {
        results.push({
          billNo,
          matched: true,
          billId: bill.id,
          surchargeCode,
          fuelAmount: row.fuelAmount,
          status: 'NOT_PROVISIONAL_FUEL',
        });
        continue;
      }

      const actuals = [{ code: surchargeCode, amount: row.fuelAmount }];

      if (dryRun) {
        const preview = await this.billsService.previewFinalize(bill.id, actuals, confirmations);
        results.push({
          billNo,
          matched: true,
          billId: bill.id,
          surchargeCode,
          fuelAmount: row.fuelAmount,
          status: preview.isProvisional ? 'STILL_PROVISIONAL' : 'READY_TO_FINALIZE',
          pendingCodes: preview.pendingCodes,
          pendingConfirmations: preview.pendingConfirmations,
          blockers: preview.blockers,
        });
        continue;
      }

      if (!applyFinalize) {
        await this.opLog.log({
          entityType: 'CUSTOMER_BILL',
          entityId: bill.id,
          action: 'FUEL_ACTUAL_IMPORTED',
          afterData: { billNo: bill.billNo, surchargeCode, fuelAmount: row.fuelAmount },
          description: `导入承运商实报金额 ${bill.billNo}（${surchargeCode}）：${row.fuelAmount}`,
          operatorId: actor?.sub,
        });
        results.push({
          billNo,
          matched: true,
          billId: bill.id,
          surchargeCode,
          fuelAmount: row.fuelAmount,
          status: 'STAGED_FOR_FINALIZE',
        });
        continue;
      }

      try {
        const preview = await this.billsService.previewFinalize(bill.id, actuals, confirmations);
        if (preview.isProvisional) {
          results.push({
            billNo,
            matched: true,
            billId: bill.id,
            surchargeCode,
            fuelAmount: row.fuelAmount,
            status: 'STILL_PROVISIONAL',
            pendingCodes: preview.pendingCodes,
            pendingConfirmations: preview.pendingConfirmations,
            blockers: preview.blockers,
          });
          continue;
        }

        const finalized = await this.billsService.finalize(bill.id, actuals, confirmations);
        results.push({
          billNo,
          matched: true,
          billId: bill.id,
          surchargeCode,
          fuelAmount: row.fuelAmount,
          status: 'FINALIZED',
          finalizedAmount: Number(finalized.amount),
        });
      } catch (err) {
        results.push({
          billNo,
          matched: true,
          billId: bill.id,
          surchargeCode,
          fuelAmount: row.fuelAmount,
          status: 'FAILED',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      dryRun,
      applyFinalize,
      surchargeCode,
      totalRows: results.length,
      matchedCount: results.filter((r) =>
        ['READY_TO_FINALIZE', 'STAGED_FOR_FINALIZE', 'FINALIZED', 'STILL_PROVISIONAL'].includes(
          r.status,
        ),
      ).length,
      finalizedCount: results.filter((r) => r.status === 'FINALIZED').length,
      stillProvisionalCount: results.filter((r) => r.status === 'STILL_PROVISIONAL').length,
      results,
    };
  }

  /**
   * Phase 1: Scan shipped orders whose carrier trackingTrace indicates an exception
   * and idempotently create POST_SHIP OutboundException records.
   */
  async syncCarrierIssues(actor?: { sub?: string }) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) {
      return { scannedCount: 0, createdCount: 0, createdOrderNos: [] as string[] };
    }

    const candidates = await this.prisma.outboundOrder.findMany({
      where: {
        status: 'SHIPPED',
        trackingTrace: { not: null },
        ...(scope ? { warehouseId: scope } : {}),
      },
      include: {
        exceptions: { where: { status: 'OPEN' }, select: { id: true } },
      },
      take: 300,
    });

    const issuePattern = /\b(EXCEPTION|UNDELIVERABLE|LOST|DAMAGED|HELD|RETURN_TO_SENDER)\b/i;
    const createdOrderNos: string[] = [];

    for (const order of candidates) {
      if (!order.trackingTrace || !issuePattern.test(order.trackingTrace)) continue;
      if (order.exceptions.length > 0) continue;

      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('outbound_exception_no'))`;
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
            outboundOrderId: order.id,
            type: 'OTHER',
            stage: 'POST_SHIP',
            reason: `承运商轨迹异常同步：${order.trackingTrace}`,
            status: 'OPEN',
          },
        });

        await this.opLog.log(
          {
            entityType: 'OUTBOUND_ORDER',
            entityId: order.id,
            action: 'CARRIER_ISSUE_SYNC',
            afterData: { exceptionNo, trackingTrace: order.trackingTrace },
            description: `同步服务商问题件 ${order.orderNo} -> ${exceptionNo}`,
            operatorId: actor?.sub,
          },
          tx,
        );
      });
      createdOrderNos.push(order.orderNo);
    }

    return {
      scannedCount: candidates.length,
      createdCount: createdOrderNos.length,
      createdOrderNos,
    };
  }

  // ─── Milestone B: EasyPost Signed Webhook, Replay Guard & Status Writeback ─

  verifyEasyPostHmac(
    rawBody: Buffer | string,
    signatureHeader: string | undefined,
    secret: string,
  ): boolean {
    const rawSig = String(signatureHeader ?? '').trim();
    const cleanSecret = String(secret ?? '').trim();
    if (!rawSig || !cleanSecret) return false;
    const providedHex = rawSig.replace(/^hmac-sha256-hex=/i, '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(providedHex)) return false;

    const expectedHex = createHmac('sha256', cleanSecret)
      .update(typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody)
      .digest('hex')
      .toLowerCase();
    const a = Buffer.from(expectedHex, 'utf8');
    const b = Buffer.from(providedHex, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  private async resolveEasyPostWebhookSecrets(): Promise<string[]> {
    const secrets = new Set<string>();
    const envRaw = process.env.EASYPOST_WEBHOOK_SECRET?.trim();
    if (envRaw) {
      for (const part of envRaw.split(',')) {
        const t = part.trim();
        if (t) secrets.add(t);
      }
    }

    if ((this.prisma as any)?.erpIntegrationApp?.findMany) {
      const apps = await this.prisma.erpIntegrationApp.findMany({
        where: { platform: 'EASYPOST', status: 'ACTIVE', webhookSecretEncrypted: { not: null } },
        select: { webhookSecretEncrypted: true },
      });
      for (const app of apps) {
        if (app.webhookSecretEncrypted) {
          try {
            const dec = decryptSecret(app.webhookSecretEncrypted);
            if (dec) secrets.add(dec);
          } catch {
            // ignore corrupted secret
          }
        }
      }
    }
    return [...secrets];
  }

  async handleEasyPostTrackingWebhook(params: {
    rawBody: Buffer | string;
    signatureHeader?: string;
    payload: {
      id?: string;
      description?: string;
      created_at?: string;
      result?: {
        id?: string;
        tracking_code?: string;
        status?: string;
        status_detail?: string;
        carrier?: string;
        tracking_details?: Array<{
          message?: string;
          status?: string;
          datetime?: string;
          tracking_location?: { city?: string; state?: string; country?: string };
        }>;
      };
    };
    skipSignatureAndWindow?: boolean;
    enforceWarehouseScope?: boolean;
    actor?: { sub?: string };
  }) {
    const payload = params.payload ?? {};
    const rawBuf = Buffer.isBuffer(params.rawBody)
      ? params.rawBody
      : Buffer.from(String(params.rawBody ?? ''), 'utf8');
    const bodyHash16 = createHash('sha256').update(rawBuf).digest('hex').slice(0, 16);
    const eventId = String(payload.id ?? '').trim() || `ep-sha256-${bodyHash16}`;

    if (!params.skipSignatureAndWindow) {
      const secrets = await this.resolveEasyPostWebhookSecrets();
      if (secrets.length === 0) {
        throw new UnauthorizedException('尚未配置 EasyPost Webhook 密钥，拒绝未验签回调');
      }
      const valid = secrets.some((s) =>
        this.verifyEasyPostHmac(params.rawBody, params.signatureHeader, s),
      );
      if (!valid) {
        throw new UnauthorizedException('EasyPost Webhook HMAC-SHA256 验签失败');
      }

      // Replay window guard: require created_at and reject stale/future events outside ±15 minutes
      const createdAtRaw = String(payload.created_at ?? '').trim();
      if (!createdAtRaw) {
        throw new UnauthorizedException('EasyPost Webhook 缺少 created_at 时间戳，拒绝未受防重放保护的回调');
      }
      const eventMs = Date.parse(createdAtRaw);
      const MAX_DRIFT_MS = 15 * 60 * 1000;
      if (!Number.isFinite(eventMs) || Math.abs(Date.now() - eventMs) > MAX_DRIFT_MS) {
        throw new UnauthorizedException('EasyPost Webhook 时间戳已过期（超过 15 分钟重放窗口）');
      }
    }

    const description = String(payload.description ?? '').toLowerCase();
    const result = payload.result;
    if (description && !description.startsWith('tracker.')) {
      return { accepted: true, ignored: true, eventId, description };
    }

    const trackingCode = String(result?.tracking_code ?? '').trim();
    if (!trackingCode) {
      return { accepted: true, ignored: true, eventId, reason: 'missing_tracking_code' };
    }

    // Event-ID replay deduplication for public webhook deliveries
    if (!params.skipSignatureAndWindow && this.prisma.operationLog?.findFirst) {
      const prior = await this.prisma.operationLog.findFirst({
        where: {
          entityType: 'EASYPOST_WEBHOOK_EVENT',
          entityId: eventId,
          action: 'WEBHOOK_INGESTED',
        },
        select: { id: true },
      });
      if (prior) {
        return { accepted: true, duplicate: true, eventId, trackingCode };
      }
    }

    let order = await this.prisma.outboundOrder.findFirst({
      where: { trackingNo: trackingCode },
      select: { id: true, orderNo: true, warehouseId: true, customerId: true, status: true, trackingNo: true },
    });
    if (!order && this.prisma.orderLabel?.findFirst) {
      const lb = await this.prisma.orderLabel.findFirst({
        where: { trackingNo: trackingCode },
        select: { outboundOrderId: true },
      });
      if (lb?.outboundOrderId) {
        order = await this.prisma.outboundOrder.findUnique({
          where: { id: lb.outboundOrderId },
          select: { id: true, orderNo: true, warehouseId: true, customerId: true, status: true, trackingNo: true },
        });
      }
    }

    if (!order) {
      return { accepted: true, matched: false, eventId, trackingCode };
    }

    if (params.enforceWarehouseScope) {
      assertWarehouseAccess(order.warehouseId);
    }

    const epStatus = String(result?.status ?? 'unknown').trim().toLowerCase();
    const details = Array.isArray(result?.tracking_details) ? result.tracking_details : [];
    const latest = details.length > 0 ? details[details.length - 1] : null;
    const locStr = [
      latest?.tracking_location?.city,
      latest?.tracking_location?.state,
      latest?.tracking_location?.country,
    ]
      .filter(Boolean)
      .join(', ');

    const normalizedTag =
      epStatus === 'return_to_sender'
        ? 'RETURN_TO_SENDER'
        : epStatus === 'failure' || epStatus === 'error'
          ? 'UNDELIVERABLE'
          : epStatus.toUpperCase();
    const traceParts = [
      `[${latest?.datetime || payload.created_at || new Date().toISOString()}]`,
      `EasyPost:${normalizedTag}`,
      latest?.message || result?.status_detail || '',
      locStr ? `(${locStr})` : '',
    ].filter(Boolean);
    const traceText = traceParts.join(' ');

    const isAlertStatus = epStatus === 'return_to_sender' || epStatus === 'failure' || epStatus === 'error';
    let transitionedToSigned = false;

    const txOutcome = await this.prisma.$transaction(async (tx) => {
      if (!params.skipSignatureAndWindow && (tx as any)?.operationLog?.findFirst) {
        const dup = await tx.operationLog.findFirst({
          where: {
            entityType: 'EASYPOST_WEBHOOK_EVENT',
            entityId: eventId,
            action: 'WEBHOOK_INGESTED',
          },
          select: { id: true },
        });
        if (dup) {
          return { duplicate: true };
        }
      }

      const freshOrder = await tx.outboundOrder.findUnique({
        where: { id: order!.id },
        select: { id: true, orderNo: true, status: true, warehouseId: true, customerId: true },
      });
      if (!freshOrder) return { duplicate: false, ignored: false };

      // Terminal-state guard: never overwrite trackingTrace or emit alerts for SIGNED/CANCELLED orders.
      if (freshOrder.status === 'SIGNED' || freshOrder.status === 'CANCELLED') {
        await this.opLog.log(
          {
            entityType: 'EASYPOST_WEBHOOK_EVENT',
            entityId: eventId,
            action: params.skipSignatureAndWindow ? 'WEBHOOK_REPLAYED' : 'WEBHOOK_INGESTED',
            afterData: {
              orderId: freshOrder.id,
              orderNo: freshOrder.orderNo,
              orderStatus: freshOrder.status,
              trackingCode,
              epStatus,
              ignored: true,
              reason: 'terminal_order_status',
            },
            description: `${params.skipSignatureAndWindow ? '[重放] ' : ''}忽略终态订单 ${freshOrder.orderNo}（${freshOrder.status}）的 EasyPost 回调：${normalizedTag}`,
            operatorId: params.actor?.sub,
          },
          tx,
        );
        return { duplicate: false, ignored: true, reason: 'terminal_order_status' as const };
      }

      if (epStatus === 'delivered' && freshOrder.status === 'SHIPPED') {
        assertTransition(freshOrder.status, 'SIGNED', OUTBOUND_TRANSITIONS, '出库单');
        const updated = await tx.outboundOrder.updateMany({
          where: { id: freshOrder.id, status: 'SHIPPED' },
          data: { status: 'SIGNED', trackingTrace: traceText },
        });
        transitionedToSigned = updated.count > 0;
      } else {
        await tx.outboundOrder.update({
          where: { id: freshOrder.id },
          data: { trackingTrace: traceText },
        });
      }

      await this.opLog.log(
        {
          entityType: 'EASYPOST_WEBHOOK_EVENT',
          entityId: eventId,
          action: params.skipSignatureAndWindow ? 'WEBHOOK_REPLAYED' : 'WEBHOOK_INGESTED',
          afterData: {
            orderId: freshOrder.id,
            orderNo: freshOrder.orderNo,
            trackingCode,
            epStatus,
            transitionedToSigned,
            isAlertStatus,
          },
          description: `${params.skipSignatureAndWindow ? '[重放] ' : ''}EasyPost 轨迹回调 ${freshOrder.orderNo}：${normalizedTag}${transitionedToSigned ? '（已自动签收 SIGNED）' : ''}`,
          operatorId: params.actor?.sub,
        },
        tx,
      );

      if (transitionedToSigned) {
        await this.integrations.enqueueEvent(
          {
            eventType: 'ORDER_DELIVERED',
            entityType: 'OUTBOUND_ORDER',
            entityId: freshOrder.id,
            warehouseId: freshOrder.warehouseId,
            customerId: freshOrder.customerId,
            payload: {
              orderNo: freshOrder.orderNo,
              trackingNo: trackingCode,
              carrier: result?.carrier ?? null,
              eventId,
              deliveredAt: latest?.datetime || payload.created_at || new Date().toISOString(),
            },
          },
          tx,
        );
      } else if (isAlertStatus) {
        await this.integrations.enqueueEvent(
          {
            eventType: 'CARRIER_TRACKING_ALERT',
            entityType: 'OUTBOUND_ORDER',
            entityId: freshOrder.id,
            warehouseId: freshOrder.warehouseId,
            customerId: freshOrder.customerId,
            payload: {
              orderNo: freshOrder.orderNo,
              trackingNo: trackingCode,
              status: normalizedTag,
              detail: traceText,
              eventId,
            },
          },
          tx,
        );
      }

      return { duplicate: false, ignored: false };
    });

    if (txOutcome.duplicate) {
      return { accepted: true, duplicate: true, eventId, trackingCode };
    }
    if (txOutcome.ignored) {
      return {
        accepted: true,
        matched: true,
        ignored: true,
        reason: txOutcome.reason,
        replayed: Boolean(params.skipSignatureAndWindow),
        eventId,
        orderId: order.id,
        orderNo: order.orderNo,
        trackingCode,
        epStatus,
        transitionedToSigned: false,
        isAlertStatus: false,
      };
    }

    return {
      accepted: true,
      matched: true,
      duplicate: false,
      replayed: Boolean(params.skipSignatureAndWindow),
      eventId,
      orderId: order.id,
      orderNo: order.orderNo,
      trackingCode,
      epStatus,
      transitionedToSigned,
      isAlertStatus,
      trackingTrace: traceText,
    };
  }

  async replayEasyPostTrackingWebhook(
    payload: {
      id?: string;
      description?: string;
      created_at?: string;
      result?: {
        id?: string;
        tracking_code?: string;
        status?: string;
        status_detail?: string;
        carrier?: string;
        tracking_details?: Array<{
          message?: string;
          status?: string;
          datetime?: string;
          tracking_location?: { city?: string; state?: string; country?: string };
        }>;
      };
    },
    actor?: { sub?: string },
  ) {
    return this.handleEasyPostTrackingWebhook({
      rawBody: Buffer.from(JSON.stringify(payload ?? {}), 'utf8'),
      payload,
      skipSignatureAndWindow: true,
      enforceWarehouseScope: true,
      actor,
    });
  }

  /**
   * PRD-405: Lightweight Residential Delivery Indicator (RDI) & address completeness check
   * surfaced in autoRateShop() so dispatchers see commercial vs residential surcharge signals.
   */
  private evaluateRecipientRdi(order: {
    recipientCompany?: string | null;
    recipientAddress1?: string | null;
    recipientZip?: string | null;
    recipientCountry?: string | null;
    addressType?: string | null;
  }): { rdi: 'RESIDENTIAL' | 'COMMERCIAL' | 'UNKNOWN'; warnings: string[] } {
    const warnings: string[] = [];
    const addr1 = String(order.recipientAddress1 ?? '').trim();
    const zip = String(order.recipientZip ?? '').trim();
    const country = String(order.recipientCountry ?? '').trim().toUpperCase();
    if (!addr1 || addr1.length < 4) warnings.push('收件地址第一行不完整');
    if (!zip) warnings.push('缺少邮编 (ZIP/Postal Code)');
    if (country === 'US' && zip && !/^\d{5}(-\d{4})?$/.test(zip)) {
      warnings.push(`美国邮编格式疑似异常: ${zip}`);
    }
    if (/\b(p\.?\s*o\.?\s*box|post\s+office\s+box)\b/i.test(addr1)) {
      warnings.push('检测到 PO Box 地址，UPS/FedEx 商业件可能拒收');
    }

    const explicitType = String(order.addressType ?? '').trim().toUpperCase();
    if (explicitType === 'COMMERCIAL' || explicitType === 'BUSINESS') {
      return { rdi: 'COMMERCIAL', warnings };
    }
    if (explicitType === 'RESIDENTIAL') {
      return { rdi: 'RESIDENTIAL', warnings };
    }
    const company = String(order.recipientCompany ?? '').trim();
    if (company.length >= 2 || /\b(suite|ste|warehouse|dock|bldg|llc|inc|corp|ltd)\b/i.test(addr1)) {
      return { rdi: 'COMMERCIAL', warnings };
    }
    return { rdi: addr1 ? 'RESIDENTIAL' : 'UNKNOWN', warnings };
  }

  /**
   * PRD-405: Public inbound Shippo Tracking Webhook receiver (`track_updated`).
   * Verifies HMAC-SHA256 or secret token against SHIPPO_WEBHOOK_SECRET, deduplicates by event ID,
   * updates OutboundOrder.trackingTrace, auto-transitions SHIPPED -> SIGNED on DELIVERED,
   * and records delivery status in InboundWebhookLog when available.
   */
  async handleShippoTrackingWebhook(params: {
    rawBody: Buffer | string;
    signatureHeader?: string;
    tokenHeaderOrQuery?: string;
    payload: {
      event?: string;
      test?: boolean;
      data?: {
        tracking_number?: string;
        carrier?: string;
        tracking_status?: {
          object_id?: string;
          status?: string;
          status_details?: string;
          status_date?: string;
          location?: { city?: string; state?: string; country?: string };
        };
      };
    };
  }) {
    const secret = String(process.env.SHIPPO_WEBHOOK_SECRET ?? '').trim();
    if (!secret) {
      throw new UnauthorizedException('尚未配置 SHIPPO_WEBHOOK_SECRET，拒绝未验签的 Shippo 回调');
    }

    const rawBuf = Buffer.isBuffer(params.rawBody)
      ? params.rawBody
      : Buffer.from(String(params.rawBody ?? ''), 'utf8');

    const sigRaw = String(params.signatureHeader ?? '').trim().replace(/^sha256=/i, '');
    const tokenRaw = String(params.tokenHeaderOrQuery ?? '').trim();
    let verified = false;
    if (sigRaw) {
      const expected = createHmac('sha256', secret).update(rawBuf).digest('hex');
      const a = Buffer.from(expected, 'utf8');
      const b = Buffer.from(sigRaw, 'utf8');
      verified = a.length === b.length && timingSafeEqual(a, b);
    } else if (tokenRaw) {
      const a = Buffer.from(secret, 'utf8');
      const b = Buffer.from(tokenRaw, 'utf8');
      verified = a.length === b.length && timingSafeEqual(a, b);
    }

    const payload = params.payload ?? {};
    const bodyHash16 = createHash('sha256').update(rawBuf).digest('hex').slice(0, 16);
    const trackingStatus = payload.data?.tracking_status;
    const eventId = String(trackingStatus?.object_id ?? '').trim() || `shippo-sha256-${bodyHash16}`;

    if (!verified) {
      if ((this.prisma as any).inboundWebhookLog?.create) {
        await (this.prisma as any).inboundWebhookLog
          .create({
            data: {
              provider: 'SHIPPO',
              eventType: String(payload.event ?? 'track_updated'),
              externalEventId: eventId,
              signatureValid: false,
              status: 'FAILED',
              payloadJson: payload as any,
              errorMessage: 'Shippo webhook signature/token mismatch',
            },
          })
          .catch(() => undefined);
      }
      throw new UnauthorizedException('Shippo Webhook 验签失败');
    }

    if (payload.event && payload.event !== 'track_updated') {
      return { accepted: true, ignored: true, eventId, event: payload.event };
    }
    const trackingCode = String(payload.data?.tracking_number ?? '').trim();
    if (!trackingCode) {
      return { accepted: true, ignored: true, eventId, reason: 'missing_tracking_number' };
    }

    if (this.prisma.operationLog?.findFirst) {
      const dup = await this.prisma.operationLog.findFirst({
        where: { entityType: 'SHIPPO_WEBHOOK_EVENT', entityId: eventId, action: 'WEBHOOK_INGESTED' },
        select: { id: true },
      });
      if (dup) return { accepted: true, duplicate: true, eventId, trackingCode };
    }

    let order = await this.prisma.outboundOrder.findFirst({
      where: { trackingNo: trackingCode },
      select: { id: true, orderNo: true, warehouseId: true, customerId: true, status: true, trackingNo: true },
    });
    if (!order && this.prisma.orderLabel?.findFirst) {
      const lb = await this.prisma.orderLabel.findFirst({
        where: { trackingNo: trackingCode },
        select: { outboundOrderId: true },
      });
      if (lb?.outboundOrderId) {
        order = await this.prisma.outboundOrder.findUnique({
          where: { id: lb.outboundOrderId },
          select: { id: true, orderNo: true, warehouseId: true, customerId: true, status: true, trackingNo: true },
        });
      }
    }
    if (!order) {
      return { accepted: true, matched: false, eventId, trackingCode };
    }

    const shippoStatus = String(trackingStatus?.status ?? 'UNKNOWN').trim().toUpperCase();
    const loc = [
      trackingStatus?.location?.city,
      trackingStatus?.location?.state,
      trackingStatus?.location?.country,
    ]
      .filter(Boolean)
      .join(', ');
    const traceText = [
      `[${trackingStatus?.status_date || new Date().toISOString()}]`,
      `Shippo:${shippoStatus}`,
      trackingStatus?.status_details || '',
      loc ? `(${loc})` : '',
    ]
      .filter(Boolean)
      .join(' ');
    const isAlertStatus = shippoStatus === 'RETURNED' || shippoStatus === 'FAILURE';
    let transitionedToSigned = false;

    const txOutcome = await this.prisma.$transaction(async (tx) => {
      const freshOrder = await tx.outboundOrder.findUnique({
        where: { id: order!.id },
        select: { id: true, orderNo: true, status: true, warehouseId: true, customerId: true },
      });
      if (!freshOrder) return { ignored: false };
      if (freshOrder.status === 'SIGNED' || freshOrder.status === 'CANCELLED') {
        return { ignored: true };
      }

      if (shippoStatus === 'DELIVERED' && freshOrder.status === 'SHIPPED') {
        assertTransition(freshOrder.status, 'SIGNED', OUTBOUND_TRANSITIONS, '出库单');
        const updated = await tx.outboundOrder.updateMany({
          where: { id: freshOrder.id, status: 'SHIPPED' },
          data: { status: 'SIGNED', trackingTrace: traceText },
        });
        transitionedToSigned = updated.count > 0;
      } else {
        await tx.outboundOrder.update({
          where: { id: freshOrder.id },
          data: { trackingTrace: traceText },
        });
      }

      await this.opLog.log(
        {
          entityType: 'SHIPPO_WEBHOOK_EVENT',
          entityId: eventId,
          action: 'WEBHOOK_INGESTED',
          afterData: {
            orderId: freshOrder.id,
            orderNo: freshOrder.orderNo,
            trackingCode,
            shippoStatus,
            transitionedToSigned,
            isAlertStatus,
          },
          description: `Shippo 轨迹回调 ${freshOrder.orderNo}：${shippoStatus}${transitionedToSigned ? '（已自动签收 SIGNED）' : ''}`,
        },
        tx,
      );

      if (transitionedToSigned) {
        await this.integrations.enqueueEvent(
          {
            eventType: 'ORDER_DELIVERED',
            entityType: 'OUTBOUND_ORDER',
            entityId: freshOrder.id,
            warehouseId: freshOrder.warehouseId,
            customerId: freshOrder.customerId,
            payload: {
              orderNo: freshOrder.orderNo,
              trackingNo: trackingCode,
              carrier: payload.data?.carrier ?? null,
              eventId,
              deliveredAt: trackingStatus?.status_date || new Date().toISOString(),
            },
          },
          tx,
        );
      } else if (isAlertStatus) {
        await this.integrations.enqueueEvent(
          {
            eventType: 'CARRIER_TRACKING_ALERT',
            entityType: 'OUTBOUND_ORDER',
            entityId: freshOrder.id,
            warehouseId: freshOrder.warehouseId,
            customerId: freshOrder.customerId,
            payload: {
              orderNo: freshOrder.orderNo,
              trackingNo: trackingCode,
              status: shippoStatus,
              detail: traceText,
              eventId,
            },
          },
          tx,
        );
      }
      return { ignored: false };
    });

    if ((this.prisma as any).inboundWebhookLog?.create) {
      await (this.prisma as any).inboundWebhookLog
        .create({
          data: {
            provider: 'SHIPPO',
            eventType: String(payload.event ?? 'track_updated'),
            externalEventId: eventId,
            warehouseId: order.warehouseId,
            customerId: order.customerId,
            signatureValid: true,
            status: 'PROCESSED',
            payloadJson: payload as any,
          },
        })
        .catch(() => undefined);
    }

    return {
      accepted: true,
      matched: true,
      ignored: txOutcome.ignored,
      eventId,
      orderId: order.id,
      orderNo: order.orderNo,
      trackingCode,
      shippoStatus,
      transitionedToSigned,
      isAlertStatus,
      trackingTrace: traceText,
    };
  }

  /**
   * PRD-405: Generate a carrier batch handover SCAN Form (EasyPost live `/scan_forms`
   * or deterministic Sandbox manifest PDF).
   */
  async createScanForm(
    dto: { carrierAccountId?: string; orderIds?: string[]; trackingNos?: string[] },
    actor?: { sub?: string },
  ) {
    const orderIds = Array.isArray(dto?.orderIds) ? dto.orderIds.filter(Boolean) : [];
    const trackingNos = Array.isArray(dto?.trackingNos) ? dto.trackingNos.filter(Boolean) : [];
    if (orderIds.length === 0 && trackingNos.length === 0) {
      throw new BadRequestException('请至少提供 1 个出库单 ID 或跟踪号以生成 SCAN Form');
    }

    const whScope = scopedWarehouseId();
    const labels = await this.prisma.orderLabel.findMany({
      where: {
        status: 'ACTIVE',
        ...(whScope ? { warehouseId: whScope } : {}),
        ...(dto.carrierAccountId ? { carrierAccountId: dto.carrierAccountId } : {}),
        ...(orderIds.length > 0
          ? { outboundOrderId: { in: orderIds } }
          : { trackingNo: { in: trackingNos } }),
      },
      select: {
        id: true,
        outboundOrderId: true,
        warehouseId: true,
        carrierAccountId: true,
        carrier: true,
        trackingNo: true,
        externalShipmentId: true,
      },
    });
    if (labels.length === 0) {
      throw new NotFoundException('未找到匹配的有效面单记录');
    }
    for (const lb of labels) {
      assertWarehouseAccess(lb.warehouseId);
    }

    const accountId = dto.carrierAccountId || labels[0].carrierAccountId;
    const account = accountId
      ? await this.prisma.carrierAccount.findUnique({ where: { id: accountId } })
      : null;

    if (account && account.adapterType === 'EASYPOST' && account.encryptedApiToken) {
      const shipmentIds = labels
        .map((l) => l.externalShipmentId)
        .filter((s): s is string => Boolean(s));
      if (shipmentIds.length === 0) {
        throw new BadRequestException('所选面单缺少 EasyPost externalShipmentId');
      }
      const adapter = this.buildAdapterForAccount(account) as any;
      if (typeof adapter.createScanForm === 'function') {
        const form = await adapter.createScanForm(shipmentIds);
        await this.opLog.log({
          entityType: 'CARRIER_ACCOUNT',
          entityId: account.id,
          action: 'CREATE_SCAN_FORM',
          afterData: { scanFormId: form.scanFormId, labelCount: labels.length },
          description: `生成 EasyPost SCAN Form ${form.scanFormId}（含 ${labels.length} 票面单）`,
          operatorId: actor?.sub,
        });
        return { mode: 'LIVE', labelCount: labels.length, ...form };
      }
    }

    // Deterministic Sandbox SCAN Form summary
    const scanFormId = `SF-SB-${createHash('sha256')
      .update(labels.map((l) => l.trackingNo || l.id).sort().join('|'))
      .digest('hex')
      .slice(0, 10)
      .toUpperCase()}`;
    return {
      mode: 'SANDBOX',
      scanFormId,
      status: 'created',
      labelCount: labels.length,
      trackingCodes: labels.map((l) => l.trackingNo).filter(Boolean),
      formUrl: null,
      formBase64: null,
    };
  }
}
