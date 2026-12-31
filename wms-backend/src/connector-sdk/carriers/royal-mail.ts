import {
  assertSafeExternalUrl,
  buildMinimalPdfBase64,
  deterministicToken,
  fetchJsonWithTimeout,
  isSandboxMode,
  roundMoney,
  totalParcelWeightKg,
} from '../http';
import type {
  CarrierAuthConfig,
  CarrierConnector,
  ConnectorManifest,
  ConnectorTestResult,
  SdkBuyLabelRequest,
  SdkPurchasedLabel,
  SdkRateQuote,
  SdkRateQuoteRequest,
  SdkVoidLabelRequest,
  SdkVoidLabelResult,
} from '../types';

const ROYAL_MAIL_ALLOWED_HOSTS = ['parcel.royalmail.com', 'api.parcel.royalmail.com'];

export class RoyalMailCarrierConnector implements CarrierConnector {
  readonly manifest: ConnectorManifest = {
    id: 'ROYAL_MAIL',
    kind: 'CARRIER',
    name: 'Royal Mail Click & Drop (UK)',
    nameZh: '英国皇家邮政 Royal Mail',
    region: 'UK',
    capabilities: ['RATE_SHOP_CONTRACT_ESTIMATE', 'BUY_LABEL', 'VOID_LABEL', 'PDF_LABEL'],
    capabilityMatrix: {
      protocolVersion: 'Click & Drop API v1 (Contract Service Codes)',
      authType: 'BEARER_API_KEY',
      liveProtocolImplemented: true,
      liveCredentialVerified: false,
      sandboxSupported: true,
      webhooksSupported: false,
      multiParcelSupported: true,
      platformLabelSupported: false,
      // Explicitly truthful: Click & Drop does not expose a public live rate-shopping endpoint;
      // rates are contract estimates (TPS48 / TPN24) until invoiced on OBA account.
      rateShopBasis: 'CONTRACT_RATE_CARD',
    },
    authFields: [
      { key: 'accountCode', label: 'Posting Location / Account', labelZh: '寄件账号 / 邮局代码', required: true, placeholder: 'RM-LDN-01' },
      { key: 'apiKey', label: 'Bearer API Key (or sandbox:rm)', labelZh: 'API Key（沙箱填 sandbox:rm）', required: true, secret: true },
    ],
    sandboxHint: 'Use apiKey "sandbox:rm" for deterministic UK Tracked 48 / Tracked 24 GBP simulation.',
  };

  private resolveBaseUrl(config: CarrierAuthConfig): string {
    const url = (config.baseUrl || 'https://api.parcel.royalmail.com/api/v1').replace(/\/+$/, '');
    assertSafeExternalUrl(url, ROYAL_MAIL_ALLOWED_HOSTS);
    return url;
  }

  async testConnection(config: CarrierAuthConfig): Promise<ConnectorTestResult> {
    const t0 = Date.now();
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      return { ok: true, mode: 'SANDBOX', latencyMs: Date.now() - t0, message: 'Royal Mail Click & Drop sandbox ready (GBP)' };
    }
    const base = this.resolveBaseUrl(config);
    await fetchJsonWithTimeout(`${base}/version`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${config.apiKey}`, Accept: 'application/json' },
    }, 12_000, ROYAL_MAIL_ALLOWED_HOSTS);
    return { ok: true, mode: 'LIVE', latencyMs: Date.now() - t0, message: 'Connected to Royal Mail Click & Drop API' };
  }

  rateShop(config: CarrierAuthConfig, req: SdkRateQuoteRequest): Promise<SdkRateQuote[]> {
    const kg = totalParcelWeightKg(req.parcels);
    const sandbox = isSandboxMode(config.apiKey, config.sandbox);
    const seed = deterministicToken(`rm:${sandbox ? 'sb' : 'live'}:${req.orderNo}:${req.to.zip}`, 8);
    const tracked48 = roundMoney(3.45 + Math.max(0, kg - 0.5) * 1.1);
    const tracked24 = roundMoney(tracked48 * 1.28);
    const rateSource = sandbox ? 'SANDBOX' : 'CONTRACT_ESTIMATE';

    return Promise.resolve([
      {
        rateId: `rm_t48_${seed}`,
        shipmentId: `rm_shp_${seed}`,
        carrier: 'ROYAL_MAIL',
        serviceLevel: 'TPS48',
        serviceName: sandbox ? 'Royal Mail Tracked 48' : 'Royal Mail Tracked 48 (Contract Estimate)',
        amount: tracked48,
        currency: 'GBP',
        estimatedDays: 3,
        adapter: 'ROYAL_MAIL',
        rateSource,
      },
      {
        rateId: `rm_t24_${seed}`,
        shipmentId: `rm_shp_${seed}`,
        carrier: 'ROYAL_MAIL',
        serviceLevel: 'TPN24',
        serviceName: sandbox ? 'Royal Mail Tracked 24' : 'Royal Mail Tracked 24 (Contract Estimate)',
        amount: tracked24,
        currency: 'GBP',
        estimatedDays: 1,
        adapter: 'ROYAL_MAIL',
        rateSource,
      },
    ]);
  }

  async buyLabel(config: CarrierAuthConfig, req: SdkBuyLabelRequest): Promise<SdkPurchasedLabel> {
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      const quotes = await this.rateShop(config, req);
      const chosen = quotes.find((q) => q.rateId === req.rateId || q.serviceLevel === req.serviceLevel) ?? quotes[0];
      const seed = deterministicToken(`rm:lbl:${req.orderNo}:${chosen.rateId}`, 9);
      const trackingNo = `GB${seed}RM`;
      return {
        carrier: 'ROYAL_MAIL',
        serviceLevel: chosen.serviceLevel,
        trackingNo,
        externalShipmentId: chosen.shipmentId ?? `rm_shp_${seed}`,
        externalRateId: chosen.rateId,
        labelFormat: 'PDF',
        labelPayloadBase64: buildMinimalPdfBase64([
          `ROYAL MAIL - ${chosen.serviceName}`,
          `ORDER: ${req.orderNo}`,
          `TRACKING: ${trackingNo}`,
          `TO: ${req.to.name}, ${req.to.city} ${req.to.zip} UK`,
          `RATE: ${chosen.amount.toFixed(2)} GBP`,
        ]),
        carrierQuotedCost: chosen.amount,
        costCurrency: 'GBP',
        adapter: 'ROYAL_MAIL',
      };
    }

    const base = this.resolveBaseUrl(config);
    const { data } = await fetchJsonWithTimeout(
      `${base}/orders`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [
            {
              orderReference: req.orderNo,
              recipient: {
                address: {
                  fullName: req.to.name,
                  addressLine1: req.to.street1,
                  city: req.to.city,
                  postcode: req.to.zip,
                  countryCode: req.to.country || 'GB',
                },
              },
              packages: req.parcels.map((p) => ({
                weightInGrams: Math.round(p.weightKg * 1000),
                packageFormatIdentifier: 'parcel',
              })),
              postageDetails: { serviceCode: req.serviceLevel || 'TPS48' },
              label: { includeLabelInResponse: true },
            },
          ],
        }),
      },
      12_000,
      ROYAL_MAIL_ALLOWED_HOSTS,
    );
    const created = data?.createdOrders?.[0] ?? {};
    return {
      carrier: 'ROYAL_MAIL',
      serviceLevel: req.serviceLevel ?? 'TPS48',
      trackingNo: String(created.trackingNumber ?? created.orderIdentifier),
      externalShipmentId: String(created.orderIdentifier ?? ''),
      externalRateId: req.rateId,
      labelFormat: 'PDF',
      labelPayloadBase64: String(created.label ?? ''),
      carrierQuotedCost: null,
      costCurrency: 'GBP',
      adapter: 'ROYAL_MAIL',
    };
  }

  async voidLabel(config: CarrierAuthConfig, req: SdkVoidLabelRequest): Promise<SdkVoidLabelResult> {
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      return { status: 'VOIDED', refunded: true, externalRefundId: `rm_void_${deterministicToken(req.externalShipmentId, 8)}` };
    }
    const base = this.resolveBaseUrl(config);
    await fetchJsonWithTimeout(
      `${base}/orders/${encodeURIComponent(req.externalShipmentId)}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${config.apiKey}` } },
      12_000,
      ROYAL_MAIL_ALLOWED_HOSTS,
    );
    return { status: 'VOIDED', refunded: true };
  }
}
