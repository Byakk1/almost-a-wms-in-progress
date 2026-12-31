import { createHash } from 'node:crypto';
import { safeDownloadBuffer, safeExternalFetch } from '../common/safe-http.util';
import { createDefaultConnectorRegistry, type CarrierConnector } from '../connector-sdk';

export type CarrierAdapterType =
  | 'SANDBOX'
  | 'SHIPPO'
  | 'EASYPOST'
  | 'UNIUNI'
  | 'GOFO'
  | 'AUSTRALIA_POST'
  | 'ROYAL_MAIL';
export type CarrierLabelFormat = 'ZPL' | 'PDF';

export interface CarrierAddress {
  name: string;
  company?: string;
  street1: string;
  street2?: string;
  city: string;
  state: string;
  zip: string;
  country: string; // ISO2 e.g. CA, US, AU
  phone?: string;
  email?: string;
}

export interface CarrierParcel {
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  reference?: string;
}

export interface CarrierCustomsItem {
  description: string;
  quantity: number;
  unitWeightKg: number;
  unitValue: number;
  currency: string;
  hsCode?: string;
  originCountry: string;
  sku?: string;
}

export interface RateShopRequest {
  orderNo: string;
  from: CarrierAddress;
  to: CarrierAddress;
  parcels: CarrierParcel[];
  customsItems?: CarrierCustomsItem[];
  carrierFilter?: string;
  externalAccountId?: string;
}

export interface CarrierRateQuote {
  rateId: string;
  shipmentId?: string;
  carrier: string;
  serviceLevel: string;
  serviceName: string;
  amount: number;
  currency: string;
  estimatedDays: number | null;
  adapter: string;
}

export interface BuyLabelRequest extends RateShopRequest {
  carrier?: string;
  serviceLevel?: string;
  rateId?: string;
  shipmentId?: string;
  labelFormat?: CarrierLabelFormat;
}

export interface PurchasedLabelResult {
  carrier: string;
  serviceLevel?: string;
  trackingNo: string;
  externalShipmentId: string;
  externalRateId?: string;
  labelFormat: CarrierLabelFormat;
  labelPayloadBase64: string;
  labelPayloadText?: string;
  carrierQuotedCost: number | null;
  costCurrency: string | null;
  adapter: string;
}

export interface VoidLabelRequest {
  externalShipmentId: string;
  trackingNo?: string;
  reason?: string;
}

export interface VoidLabelResult {
  status: 'VOIDED' | 'REFUNDED' | 'PENDING';
  refunded: boolean;
  externalRefundId?: string;
  message?: string;
}

/** Legacy v1 interface retained for backwards compatibility. */
export interface LabelRequest {
  orderNo: string;
  carrier: string;
  recipientName: string;
  recipientAddress: string;
  recipientProvince: string;
  recipientZip: string;
  recipientCountry: string;
  weightKg: number;
}

export interface LabelResult {
  carrier: string;
  trackingNo: string;
  labelFormat: 'ZPL' | 'HTML' | 'PDF';
  labelPayload: string;
  adapter: string;
}

export interface CarrierAdapterV2 {
  readonly name: string;
  readonly adapterType: CarrierAdapterType;
  rateShop(req: RateShopRequest): Promise<CarrierRateQuote[]>;
  buyLabel(req: BuyLabelRequest): Promise<PurchasedLabelResult>;
  voidLabel(req: VoidLabelRequest): Promise<VoidLabelResult>;
  createLabel?(req: LabelRequest): Promise<LabelResult>;
}

/** @deprecated Alias kept for callers importing CarrierAdapter */
export type CarrierAdapter = CarrierAdapterV2;

export interface CarrierAdapterConfig {
  adapterType: CarrierAdapterType;
  apiToken?: string | null;
  apiBaseUrl?: string | null;
  externalAccountId?: string | null;
  labelFormat?: CarrierLabelFormat;
}

const DEFAULT_TIMEOUT_MS = 15_000;

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Record<string, unknown>> {
  const resp = await safeExternalFetch(url, init, {
    timeoutMs,
    allowHttp: false,
  });
  const text = await resp.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { raw: text };
    }
  }
  if (!resp.ok) {
    const detail =
      typeof parsed.detail === 'string'
        ? parsed.detail
        : typeof parsed.message === 'string'
          ? parsed.message
          : typeof parsed.error === 'object' && parsed.error && 'message' in parsed.error
            ? String((parsed.error as Record<string, unknown>).message)
            : text.slice(0, 300);
    throw new Error(`Carrier API HTTP ${resp.status}: ${detail || 'request failed'}`);
  }
  return parsed;
}

async function downloadAsBase64(url: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string> {
  const buf = await safeDownloadBuffer(url, {
    timeoutMs,
    allowHttp: false,
    maxBytes: 5 * 1024 * 1024,
  });
  return buf.toString('base64');
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function sumParcelWeightKg(parcels: CarrierParcel[]): number {
  const total = parcels.reduce((s, p) => s + (Number.isFinite(p.weightKg) && p.weightKg > 0 ? p.weightKg : 0), 0);
  return total > 0 ? total : 1;
}

/**
 * Deterministic built-in Sandbox adapter supporting full v2 rateShop / buyLabel / voidLabel
 * so development, staging, and automated tests run end-to-end without live carrier keys.
 */
export class SandboxCarrierAdapter implements CarrierAdapterV2 {
  readonly name = 'SANDBOX_LOCAL';
  readonly adapterType: CarrierAdapterType = 'SANDBOX';

  rateShop(req: RateShopRequest): Promise<CarrierRateQuote[]> {
    const totalKg = sumParcelWeightKg(req.parcels);
    const isIntl =
      req.from.country.trim().toUpperCase() !== req.to.country.trim().toUpperCase();
    const intlFactor = isIntl ? 1.45 : 1;
    const currency = req.from.country.trim().toUpperCase() === 'US' ? 'USD' : 'CAD';
    const digest = createHash('sha256')
      .update(`${req.orderNo}|${req.to.zip}|${totalKg.toFixed(2)}`)
      .digest('hex')
      .slice(0, 8);

    const baseCandidates: Array<{
      carrier: string;
      serviceLevel: string;
      serviceName: string;
      base: number;
      perKg: number;
      days: number;
    }> = [
      { carrier: 'USPS', serviceLevel: 'GROUND_ADVANTAGE', serviceName: 'USPS Ground Advantage', base: 5.8, perKg: 1.35, days: 4 },
      { carrier: 'UPS', serviceLevel: 'UPS_GROUND', serviceName: 'UPS Ground Commercial', base: 7.4, perKg: 1.55, days: 3 },
      { carrier: 'FEDEX', serviceLevel: 'FEDEX_2DAY', serviceName: 'FedEx 2Day Air', base: 12.9, perKg: 2.4, days: 2 },
    ];

    const filter = req.carrierFilter?.trim().toUpperCase();
    const filtered =
      filter && filter !== 'ALL'
        ? baseCandidates.filter((c) => c.carrier === filter || c.serviceName.toUpperCase().includes(filter))
        : baseCandidates;
    const list = filtered.length > 0 ? filtered : baseCandidates;

    return Promise.resolve(
      list
        .map((c) => ({
          rateId: `sb_rate_${digest}_${c.serviceLevel.toLowerCase()}`,
          shipmentId: `sb_shp_${digest}`,
          carrier: c.carrier,
          serviceLevel: c.serviceLevel,
          serviceName: c.serviceName,
          amount: round2((c.base + c.perKg * totalKg) * intlFactor),
          currency,
          estimatedDays: isIntl ? c.days + 3 : c.days,
          adapter: this.name,
        }))
        .sort((a, b) => a.amount - b.amount),
    );
  }

  async buyLabel(req: BuyLabelRequest): Promise<PurchasedLabelResult> {
    const quotes = await this.rateShop(req);
    const chosen =
      (req.rateId ? quotes.find((q) => q.rateId === req.rateId) : undefined) ??
      (req.carrier
        ? quotes.find((q) => q.carrier.toUpperCase() === req.carrier!.trim().toUpperCase())
        : undefined) ??
      quotes[0];

    const carrier = (req.carrier?.trim() || chosen?.carrier || 'STANDARD').trim();
    const serviceLevel = req.serviceLevel?.trim() || chosen?.serviceLevel || 'STANDARD';
    const carrierCode = carrier.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 6) || 'GEN';
    const totalKg = sumParcelWeightKg(req.parcels);
    const digest = createHash('sha256')
      .update(`${req.orderNo}|${carrierCode}|${req.to.zip}|${serviceLevel}`)
      .digest('hex')
      .slice(0, 10)
      .toUpperCase();
    const trackingNo = `TRK-${carrierCode}-${digest}`;
    const externalShipmentId = `sb_tx_${digest.toLowerCase()}`;
    const format: CarrierLabelFormat = req.labelFormat === 'PDF' ? 'PDF' : 'ZPL';

    const zpl = [
      '^XA',
      `^FO40,30^A0N,36,36^FD${carrierCode} SHIPPING LABEL (${serviceLevel})^FS`,
      `^FO40,80^A0N,26,26^FDOrder: ${req.orderNo}^FS`,
      `^FO40,115^A0N,26,26^FDTo: ${req.to.name} (${req.to.state} ${req.to.zip} ${req.to.country})^FS`,
      `^FO40,150^A0N,24,24^FDAddr: ${req.to.street1}^FS`,
      `^FO40,185^A0N,24,24^FDWeight: ${totalKg.toFixed(3)} kg (${req.parcels.length} pkg)^FS`,
      `^FO40,230^BY2^BCN,80,Y,N,N^FD${trackingNo}^FS`,
      '^XZ',
    ].join('\n');

    return {
      carrier,
      serviceLevel,
      trackingNo,
      externalShipmentId,
      externalRateId: req.rateId ?? chosen?.rateId,
      labelFormat: format,
      labelPayloadBase64: Buffer.from(zpl, 'utf8').toString('base64'),
      labelPayloadText: zpl,
      carrierQuotedCost: chosen?.amount ?? null,
      costCurrency: chosen?.currency ?? 'CAD',
      adapter: this.name,
    };
  }

  voidLabel(req: VoidLabelRequest): Promise<VoidLabelResult> {
    if (!req.externalShipmentId?.trim()) {
      return Promise.reject(new Error('Missing externalShipmentId for sandbox void'));
    }
    return Promise.resolve({
      status: 'REFUNDED',
      refunded: true,
      externalRefundId: `sb_ref_${req.externalShipmentId.slice(-8)}`,
      message: 'Sandbox label voided and refunded',
    });
  }

  async createLabel(req: LabelRequest): Promise<LabelResult> {
    const purchased = await this.buyLabel({
      orderNo: req.orderNo,
      carrier: req.carrier,
      from: {
        name: 'Cherry Warehouse',
        street1: '1 Main St',
        city: 'Toronto',
        state: 'ON',
        zip: 'M5V1E3',
        country: 'CA',
      },
      to: {
        name: req.recipientName,
        street1: req.recipientAddress,
        city: '',
        state: req.recipientProvince,
        zip: req.recipientZip,
        country: req.recipientCountry,
      },
      parcels: [{ weightKg: req.weightKg, lengthCm: 20, widthCm: 15, heightCm: 10 }],
      labelFormat: 'ZPL',
    });
    return {
      carrier: purchased.carrier,
      trackingNo: purchased.trackingNo,
      labelFormat: 'ZPL',
      labelPayload: purchased.labelPayloadText ?? Buffer.from(purchased.labelPayloadBase64, 'base64').toString('utf8'),
      adapter: this.name,
    };
  }
}

/**
 * Shippo REST API v1 Adapter (https://api.goshippo.com).
 * Uses native fetch — zero external SDK dependencies.
 */
export class ShippoCarrierAdapter implements CarrierAdapterV2 {
  readonly name = 'SHIPPO';
  readonly adapterType: CarrierAdapterType = 'SHIPPO';
  private readonly baseUrl: string;

  constructor(
    private readonly apiToken: string,
    baseUrl?: string | null,
    private readonly defaultExternalAccountId?: string | null,
  ) {
    if (!apiToken.trim()) {
      throw new Error('Shippo API token is required');
    }
    this.baseUrl = (baseUrl?.trim() || 'https://api.goshippo.com').replace(/\/+$/, '');
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `ShippoToken ${this.apiToken}`,
      'Content-Type': 'application/json',
    };
  }

  private toShippoAddress(addr: CarrierAddress): Record<string, unknown> {
    return {
      name: addr.name || 'Recipient',
      company: addr.company || undefined,
      street1: addr.street1 || 'N/A',
      street2: addr.street2 || undefined,
      city: addr.city || 'Unknown',
      state: addr.state || '',
      zip: addr.zip || '',
      country: (addr.country || 'US').toUpperCase(),
      phone: addr.phone || undefined,
      email: addr.email || undefined,
    };
  }

  private async createCustomsDeclarationIfNeeded(
    req: RateShopRequest,
  ): Promise<string | undefined> {
    const isIntl =
      req.from.country.trim().toUpperCase() !== req.to.country.trim().toUpperCase();
    if (!isIntl || !req.customsItems || req.customsItems.length === 0) return undefined;

    const itemsPayload = req.customsItems.map((it) => ({
      description: it.description.slice(0, 100),
      quantity: Math.max(1, Math.round(it.quantity)),
      net_weight: String(Math.max(0.01, it.unitWeightKg).toFixed(3)),
      mass_unit: 'kg',
      value_amount: String(Math.max(0.01, it.unitValue).toFixed(2)),
      value_currency: (it.currency || 'USD').toUpperCase(),
      origin_country: (it.originCountry || 'CN').toUpperCase(),
      tariff_number: it.hsCode || undefined,
      sku_code: it.sku || undefined,
    }));

    const decl = await fetchJsonWithTimeout(`${this.baseUrl}/customs/declarations/`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        contents_type: 'MERCHANDISE',
        non_delivery_option: 'RETURN',
        certify: true,
        certify_signer: req.from.name || 'Warehouse Manager',
        items: itemsPayload,
      }),
    });
    return typeof decl.object_id === 'string' ? decl.object_id : undefined;
  }

  async rateShop(req: RateShopRequest): Promise<CarrierRateQuote[]> {
    const customsDeclaration = await this.createCustomsDeclarationIfNeeded(req);
    const externalAcc = req.externalAccountId || this.defaultExternalAccountId;

    const body: Record<string, unknown> = {
      address_from: this.toShippoAddress(req.from),
      address_to: this.toShippoAddress(req.to),
      parcels: req.parcels.map((p) => ({
        length: String(Math.max(1, p.lengthCm).toFixed(1)),
        width: String(Math.max(1, p.widthCm).toFixed(1)),
        height: String(Math.max(1, p.heightCm).toFixed(1)),
        distance_unit: 'cm',
        weight: String(Math.max(0.01, p.weightKg).toFixed(3)),
        mass_unit: 'kg',
      })),
      async: false,
      metadata: `order:${req.orderNo}`,
      ...(customsDeclaration ? { customs_declaration: customsDeclaration } : {}),
      ...(externalAcc ? { carrier_accounts: [externalAcc] } : {}),
    };

    const shipment = await fetchJsonWithTimeout(`${this.baseUrl}/shipments/`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
    });

    const shipmentId = typeof shipment.object_id === 'string' ? shipment.object_id : undefined;
    const rawRates = Array.isArray(shipment.rates)
      ? (shipment.rates as Array<Record<string, unknown>>)
      : [];

    const filter = req.carrierFilter?.trim().toUpperCase();
    return rawRates
      .map((r) => {
        const sl = (r.servicelevel ?? {}) as Record<string, unknown>;
        const carrier = String(r.provider ?? 'UNKNOWN');
        return {
          rateId: String(r.object_id ?? ''),
          shipmentId,
          carrier,
          serviceLevel: String(sl.token ?? r.servicelevel_token ?? ''),
          serviceName: String(sl.name ?? carrier),
          amount: round2(Number(r.amount ?? 0)),
          currency: String(r.currency ?? 'USD').toUpperCase(),
          estimatedDays: typeof r.estimated_days === 'number' ? r.estimated_days : null,
          adapter: this.name,
        };
      })
      .filter((r) => Boolean(r.rateId))
      .filter(
        (r) =>
          !filter ||
          filter === 'ALL' ||
          r.carrier.toUpperCase().includes(filter) ||
          r.serviceLevel.toUpperCase().includes(filter),
      )
      .sort((a, b) => a.amount - b.amount);
  }

  async buyLabel(req: BuyLabelRequest): Promise<PurchasedLabelResult> {
    let rateId = req.rateId?.trim();
    let chosenQuote: CarrierRateQuote | undefined;

    if (!rateId) {
      const quotes = await this.rateShop(req);
      if (quotes.length === 0) {
        throw new Error('Shippo 未返回可用渠道报价，请检查收发地址与包裹尺寸');
      }
      chosenQuote =
        (req.serviceLevel
          ? quotes.find((q) => q.serviceLevel.toUpperCase() === req.serviceLevel!.trim().toUpperCase())
          : undefined) ??
        (req.carrier
          ? quotes.find((q) => q.carrier.toUpperCase().includes(req.carrier!.trim().toUpperCase()))
          : undefined) ??
        quotes[0];
      rateId = chosenQuote.rateId;
    }

    const format: CarrierLabelFormat = req.labelFormat === 'PDF' ? 'PDF' : 'ZPL';
    const labelFileType = format === 'ZPL' ? 'ZPLII' : 'PDF_4x6';

    const tx = await fetchJsonWithTimeout(`${this.baseUrl}/transactions/`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        rate: rateId,
        label_file_type: labelFileType,
        async: false,
        metadata: `order:${req.orderNo}`,
      }),
    });

    if (String(tx.status ?? '').toUpperCase() !== 'SUCCESS') {
      const msgs = Array.isArray(tx.messages)
        ? (tx.messages as Array<Record<string, unknown>>).map((m) => String(m.text ?? '')).join('; ')
        : 'Transaction failed';
      throw new Error(`Shippo 打单失败: ${msgs}`);
    }

    const labelUrl = typeof tx.label_url === 'string' ? tx.label_url : '';
    if (!labelUrl) {
      throw new Error('Shippo 返回成功但缺少 label_url');
    }
    const labelPayloadBase64 = await downloadAsBase64(labelUrl);
    const trackingNo = String(tx.tracking_number ?? '').trim();
    const externalShipmentId = String(tx.object_id ?? '').trim();

    return {
      carrier: chosenQuote?.carrier ?? req.carrier ?? String(tx.rate ?? 'SHIPPO'),
      serviceLevel: chosenQuote?.serviceLevel ?? req.serviceLevel,
      trackingNo,
      externalShipmentId,
      externalRateId: rateId,
      labelFormat: format,
      labelPayloadBase64,
      carrierQuotedCost: chosenQuote?.amount ?? null,
      costCurrency: chosenQuote?.currency ?? null,
      adapter: this.name,
    };
  }

  async voidLabel(req: VoidLabelRequest): Promise<VoidLabelResult> {
    const resp = await fetchJsonWithTimeout(`${this.baseUrl}/refunds/`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        transaction: req.externalShipmentId,
        async: false,
      }),
    });
    const statusRaw = String(resp.status ?? '').toUpperCase();
    const refunded = statusRaw === 'SUCCESS';
    const pending = statusRaw === 'QUEUED' || statusRaw === 'PENDING';
    if (!refunded && !pending) {
      throw new Error(`Shippo 面单退款被拒: ${statusRaw || 'ERROR'}`);
    }
    return {
      status: refunded ? 'REFUNDED' : 'PENDING',
      refunded,
      externalRefundId: typeof resp.object_id === 'string' ? resp.object_id : undefined,
      message: `Shippo refund status: ${statusRaw}`,
    };
  }
}

/**
 * EasyPost REST API v2 Adapter (https://api.easypost.com/v2).
 * Uses native fetch — zero external SDK dependencies.
 */
export class EasyPostCarrierAdapter implements CarrierAdapterV2 {
  readonly name = 'EASYPOST';
  readonly adapterType: CarrierAdapterType = 'EASYPOST';
  private readonly baseUrl: string;

  constructor(
    private readonly apiToken: string,
    baseUrl?: string | null,
    private readonly defaultExternalAccountId?: string | null,
  ) {
    if (!apiToken.trim()) {
      throw new Error('EasyPost API token is required');
    }
    this.baseUrl = (baseUrl?.trim() || 'https://api.easypost.com/v2').replace(/\/+$/, '');
  }

  private headers(): Record<string, string> {
    const basic = Buffer.from(`${this.apiToken}:`, 'utf8').toString('base64');
    return {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/json',
    };
  }

  private toEasyPostAddress(addr: CarrierAddress): Record<string, unknown> {
    return {
      name: addr.name || 'Recipient',
      company: addr.company || undefined,
      street1: addr.street1 || 'N/A',
      street2: addr.street2 || undefined,
      city: addr.city || 'Unknown',
      state: addr.state || '',
      zip: addr.zip || '',
      country: (addr.country || 'US').toUpperCase(),
      phone: addr.phone || undefined,
      email: addr.email || undefined,
    };
  }

  private async createShipment(
    req: RateShopRequest,
    labelFormat?: CarrierLabelFormat,
  ): Promise<Record<string, unknown>> {
    const cmToIn = (cm: number) => round2(Math.max(1, cm) / 2.54);
    const isIntl =
      req.from.country.trim().toUpperCase() !== req.to.country.trim().toUpperCase();
    const externalAcc = req.externalAccountId || this.defaultExternalAccountId;

    const customsInfo =
      isIntl && req.customsItems && req.customsItems.length > 0
        ? {
            contents_type: 'merchandise',
            customs_certify: true,
            customs_signer: req.from.name || 'Warehouse Manager',
            non_delivery_option: 'return',
            customs_items: req.customsItems.map((it) => ({
              description: it.description.slice(0, 100),
              quantity: Math.max(1, Math.round(it.quantity)),
              weight: round2(Math.max(0.01, it.unitWeightKg) * 35.27396),
              value: round2(Math.max(0.01, it.unitValue) * Math.max(1, Math.round(it.quantity))),
              hs_tariff_number: it.hsCode || undefined,
              origin_country: (it.originCountry || 'CN').toUpperCase(),
              currency: (it.currency || 'USD').toUpperCase(),
            })),
          }
        : undefined;

    // PRD-405: Multi-Parcel Shipment (MPS) uses EasyPost Orders API (`POST /orders`)
    // instead of collapsing multiple boxes into parcels[0].
    if (req.parcels.length > 1) {
      const orderPayload: Record<string, unknown> = {
        from_address: this.toEasyPostAddress(req.from),
        to_address: this.toEasyPostAddress(req.to),
        reference: req.orderNo,
        shipments: req.parcels.map((p, idx) => ({
          parcel: {
            length: cmToIn(p.lengthCm),
            width: cmToIn(p.widthCm),
            height: cmToIn(p.heightCm),
            weight: Math.max(0.1, round2(Math.max(0.05, p.weightKg) * 35.27396)),
          },
          reference: p.reference || `${req.orderNo}-P${idx + 1}`,
          options: {
            label_format: labelFormat === 'PDF' ? 'PDF' : 'ZPL',
            label_size: '4x6',
          },
          ...(customsInfo ? { customs_info: customsInfo } : {}),
        })),
        ...(externalAcc ? { carrier_accounts: [{ id: externalAcc }] } : {}),
      };
      return fetchJsonWithTimeout(`${this.baseUrl}/orders`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ order: orderPayload }),
      });
    }

    const primary = req.parcels[0] ?? { weightKg: 1, lengthCm: 20, widthCm: 15, heightCm: 10 };
    const totalKg = sumParcelWeightKg(req.parcels);
    const weightOz = round2(totalKg * 35.27396);

    const shipmentPayload: Record<string, unknown> = {
      from_address: this.toEasyPostAddress(req.from),
      to_address: this.toEasyPostAddress(req.to),
      parcel: {
        length: cmToIn(primary.lengthCm),
        width: cmToIn(primary.widthCm),
        height: cmToIn(primary.heightCm),
        weight: Math.max(0.1, weightOz),
      },
      reference: req.orderNo,
      options: {
        label_format: labelFormat === 'PDF' ? 'PDF' : 'ZPL',
        label_size: '4x6',
      },
      ...(externalAcc ? { carrier_accounts: [{ id: externalAcc }] } : {}),
      ...(customsInfo ? { customs_info: customsInfo } : {}),
    };

    return fetchJsonWithTimeout(`${this.baseUrl}/shipments`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ shipment: shipmentPayload }),
    });
  }

  /**
   * PRD-405: Generate an EasyPost USPS/carrier SCAN Form batch manifest (`POST /scan_forms`).
   */
  async createScanForm(externalShipmentIds: string[]): Promise<{
    scanFormId: string;
    status: string;
    formUrl: string | null;
    formBase64: string | null;
    trackingCodes: string[];
  }> {
    const resp = await fetchJsonWithTimeout(`${this.baseUrl}/scan_forms`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        shipments: externalShipmentIds.map((id) => ({ id })),
      }),
    });
    const formUrl = typeof resp.form_url === 'string' && resp.form_url ? resp.form_url : null;
    const formBase64 = formUrl ? await downloadAsBase64(formUrl).catch(() => null) : null;
    return {
      scanFormId: String(resp.id ?? ''),
      status: String(resp.status ?? 'created'),
      formUrl,
      formBase64,
      trackingCodes: Array.isArray(resp.tracking_codes) ? resp.tracking_codes.map(String) : [],
    };
  }

  async rateShop(req: RateShopRequest): Promise<CarrierRateQuote[]> {
    const shipment = await this.createShipment(req);
    const shipmentId = String(shipment.id ?? '');
    const rawRates = Array.isArray(shipment.rates)
      ? (shipment.rates as Array<Record<string, unknown>>)
      : [];
    const filter = req.carrierFilter?.trim().toUpperCase();

    return rawRates
      .map((r) => ({
        rateId: String(r.id ?? ''),
        shipmentId,
        carrier: String(r.carrier ?? 'UNKNOWN'),
        serviceLevel: String(r.service ?? ''),
        serviceName: `${String(r.carrier ?? '')} ${String(r.service ?? '')}`.trim(),
        amount: round2(Number(r.rate ?? 0)),
        currency: String(r.currency ?? 'USD').toUpperCase(),
        estimatedDays: typeof r.delivery_days === 'number' ? r.delivery_days : null,
        adapter: this.name,
      }))
      .filter((r) => Boolean(r.rateId))
      .filter(
        (r) =>
          !filter ||
          filter === 'ALL' ||
          r.carrier.toUpperCase().includes(filter) ||
          r.serviceLevel.toUpperCase().includes(filter),
      )
      .sort((a, b) => a.amount - b.amount);
  }

  async buyLabel(req: BuyLabelRequest): Promise<PurchasedLabelResult> {
    const format: CarrierLabelFormat = req.labelFormat === 'PDF' ? 'PDF' : 'ZPL';
    let shipmentId = req.shipmentId?.trim();
    let rateId = req.rateId?.trim();
    let chosenQuote: CarrierRateQuote | undefined;

    if (!shipmentId || !rateId) {
      const quotes = await this.rateShop(req);
      if (quotes.length === 0) {
        throw new Error('EasyPost 未返回可用渠道报价，请检查地址与包裹重量尺寸');
      }
      chosenQuote =
        (req.serviceLevel
          ? quotes.find((q) => q.serviceLevel.toUpperCase() === req.serviceLevel!.trim().toUpperCase())
          : undefined) ??
        (req.carrier
          ? quotes.find((q) => q.carrier.toUpperCase().includes(req.carrier!.trim().toUpperCase()))
          : undefined) ??
        quotes[0];
      shipmentId = chosenQuote.shipmentId;
      rateId = chosenQuote.rateId;
    }

    if (!shipmentId || !rateId) {
      throw new Error('EasyPost 购单缺少 shipmentId 或 rateId');
    }

    const isMultiParcelOrder = req.parcels.length > 1 || shipmentId.startsWith('order_');
    const bought = isMultiParcelOrder
      ? await fetchJsonWithTimeout(`${this.baseUrl}/orders/${encodeURIComponent(shipmentId)}/buy`, {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({
            carrier: chosenQuote?.carrier ?? req.carrier ?? 'USPS',
            service: chosenQuote?.serviceLevel ?? req.serviceLevel ?? 'Ground',
          }),
        })
      : await fetchJsonWithTimeout(`${this.baseUrl}/shipments/${encodeURIComponent(shipmentId)}/buy`, {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify({ rate: { id: rateId } }),
        });

    const primaryBought = isMultiParcelOrder && Array.isArray(bought.shipments) && bought.shipments.length > 0
      ? (bought.shipments[0] as Record<string, unknown>)
      : bought;
    const postage = (primaryBought.postage_label ?? {}) as Record<string, unknown>;
    const selectedRate = (primaryBought.selected_rate ?? bought.selected_rate ?? {}) as Record<string, unknown>;
    const labelUrl = String(
      (format === 'ZPL' ? postage.label_zpl_url || postage.label_url : postage.label_pdf_url || postage.label_url) ?? '',
    );
    if (!labelUrl) {
      throw new Error('EasyPost 购单成功但缺少面单下载地址');
    }
    const labelPayloadBase64 = await downloadAsBase64(labelUrl);
    const trackingNo = String(primaryBought.tracking_code ?? '').trim();
    const quotedCost = Number(selectedRate.rate ?? chosenQuote?.amount);

    return {
      carrier: String(selectedRate.carrier ?? chosenQuote?.carrier ?? req.carrier ?? 'EASYPOST'),
      serviceLevel: String(selectedRate.service ?? chosenQuote?.serviceLevel ?? req.serviceLevel ?? ''),
      trackingNo,
      externalShipmentId: String(primaryBought.id ?? bought.id ?? shipmentId),
      externalRateId: rateId,
      labelFormat: format,
      labelPayloadBase64,
      carrierQuotedCost: Number.isFinite(quotedCost) ? round2(quotedCost) : null,
      costCurrency: String(selectedRate.currency ?? chosenQuote?.currency ?? 'USD').toUpperCase(),
      adapter: this.name,
    };
  }

  async voidLabel(req: VoidLabelRequest): Promise<VoidLabelResult> {
    const resp = await fetchJsonWithTimeout(
      `${this.baseUrl}/shipments/${encodeURIComponent(req.externalShipmentId)}/refund`,
      {
        method: 'POST',
        headers: this.headers(),
      },
    );
    const statusRaw = String(resp.refund_status ?? '').toLowerCase();
    if (statusRaw === 'rejected') {
      throw new Error('EasyPost 面单退款被承运商拒绝');
    }
    const refunded = statusRaw === 'refunded';
    return {
      status: refunded ? 'REFUNDED' : 'VOIDED',
      refunded,
      externalRefundId: typeof resp.id === 'string' ? resp.id : undefined,
      message: `EasyPost refund_status: ${statusRaw || 'submitted'}`,
    };
  }
}

const defaultSdkRegistry = createDefaultConnectorRegistry();

class SdkCarrierAdapterBridge implements CarrierAdapterV2 {
  readonly name: string;
  readonly adapterType: CarrierAdapterType;

  constructor(
    private readonly connector: CarrierConnector,
    private readonly cfg: CarrierAdapterConfig,
  ) {
    this.name = connector.manifest.id;
    this.adapterType = connector.manifest.id as CarrierAdapterType;
  }

  private authConfig() {
    return {
      accountCode: this.cfg.externalAccountId || this.connector.manifest.id,
      apiKey: this.cfg.apiToken ?? '',
      baseUrl: this.cfg.apiBaseUrl ?? undefined,
    };
  }

  async rateShop(req: RateShopRequest): Promise<CarrierRateQuote[]> {
    const quotes = await this.connector.rateShop(this.authConfig(), {
      orderNo: req.orderNo,
      from: req.from,
      to: req.to,
      parcels: req.parcels,
      carrierFilter: req.carrierFilter,
    });
    return quotes.map((q) => ({
      rateId: q.rateId,
      shipmentId: q.shipmentId,
      carrier: q.carrier,
      serviceLevel: q.serviceLevel,
      serviceName: q.serviceName,
      amount: q.amount,
      currency: q.currency,
      estimatedDays: q.estimatedDays,
      adapter: q.adapter,
    }));
  }

  async buyLabel(req: BuyLabelRequest): Promise<PurchasedLabelResult> {
    const purchased = await this.connector.buyLabel(this.authConfig(), {
      orderNo: req.orderNo,
      from: req.from,
      to: req.to,
      parcels: req.parcels,
      serviceLevel: req.serviceLevel,
      rateId: req.rateId,
      shipmentId: req.shipmentId,
      labelFormat: req.labelFormat,
    });
    return {
      carrier: purchased.carrier,
      serviceLevel: purchased.serviceLevel,
      trackingNo: purchased.trackingNo,
      externalShipmentId: purchased.externalShipmentId,
      externalRateId: purchased.externalRateId,
      labelFormat: purchased.labelFormat,
      labelPayloadBase64: purchased.labelPayloadBase64,
      labelPayloadText: purchased.labelPayloadText,
      carrierQuotedCost: purchased.carrierQuotedCost,
      costCurrency: purchased.costCurrency,
      adapter: purchased.adapter,
    };
  }

  async voidLabel(req: VoidLabelRequest): Promise<VoidLabelResult> {
    return this.connector.voidLabel(this.authConfig(), {
      externalShipmentId: req.externalShipmentId,
      trackingNo: req.trackingNo,
      reason: req.reason,
    });
  }
}

export function createCarrierAdapter(cfg: CarrierAdapterConfig): CarrierAdapterV2 {
  const type = (cfg.adapterType || 'SANDBOX').toUpperCase() as CarrierAdapterType;
  if (type === 'SHIPPO') {
    return new ShippoCarrierAdapter(cfg.apiToken ?? '', cfg.apiBaseUrl, cfg.externalAccountId);
  }
  if (type === 'EASYPOST') {
    return new EasyPostCarrierAdapter(cfg.apiToken ?? '', cfg.apiBaseUrl, cfg.externalAccountId);
  }
  const sdkCarrier = defaultSdkRegistry.getCarrier(type);
  if (sdkCarrier) {
    return new SdkCarrierAdapterBridge(sdkCarrier, cfg);
  }
  return new SandboxCarrierAdapter();
}
