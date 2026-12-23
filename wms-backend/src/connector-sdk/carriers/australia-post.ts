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

const AUPOST_ALLOWED_HOSTS = ['auspost.com.au', 'digitalapi.auspost.com.au'];

export class AustraliaPostCarrierConnector implements CarrierConnector {
  readonly manifest: ConnectorManifest = {
    id: 'AUSTRALIA_POST',
    kind: 'CARRIER',
    name: 'Australia Post eParcel / StarTrack',
    nameZh: '澳大利亚邮政 eParcel / StarTrack',
    region: 'AU',
    capabilities: ['RATE_SHOP', 'BUY_LABEL', 'VOID_LABEL', 'PDF_LABEL'],
    authFields: [
      { key: 'accountCode', label: 'eParcel Account Number', labelZh: 'eParcel 账号', required: true, placeholder: '2000123456' },
      { key: 'apiKey', label: 'API Key:Password (or sandbox:aupost)', labelZh: 'API Key:Password（沙箱填 sandbox:aupost）', required: true, secret: true },
    ],
    sandboxHint: 'Use apiKey "sandbox:aupost" for deterministic AUD Parcel Post / Express Post quotes & labels.',
  };

  private resolveBaseUrl(config: CarrierAuthConfig): string {
    const url = (config.baseUrl || 'https://digitalapi.auspost.com.au/shipping/v1').replace(/\/+$/, '');
    assertSafeExternalUrl(url, AUPOST_ALLOWED_HOSTS);
    return url;
  }

  private authHeaders(config: CarrierAuthConfig): Record<string, string> {
    return {
      Authorization: `Basic ${Buffer.from(config.apiKey, 'utf8').toString('base64')}`,
      'Account-Number': config.accountCode,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  async testConnection(config: CarrierAuthConfig): Promise<ConnectorTestResult> {
    const t0 = Date.now();
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      return { ok: true, mode: 'SANDBOX', latencyMs: Date.now() - t0, message: 'Australia Post eParcel sandbox ready (AUD)' };
    }
    const base = this.resolveBaseUrl(config);
    await fetchJsonWithTimeout(`${base}/accounts/${encodeURIComponent(config.accountCode)}`, {
      method: 'GET',
      headers: this.authHeaders(config),
    }, 12_000, AUPOST_ALLOWED_HOSTS);
    return { ok: true, mode: 'LIVE', latencyMs: Date.now() - t0, message: 'Connected to Australia Post Shipping API' };
  }

  async rateShop(config: CarrierAuthConfig, req: SdkRateQuoteRequest): Promise<SdkRateQuote[]> {
    const kg = totalParcelWeightKg(req.parcels);
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      const seed = deterministicToken(`aupost:${req.orderNo}:${req.to.zip}`, 8);
      const parcelPost = roundMoney(8.95 + Math.max(0, kg - 0.5) * 2.1);
      const expressPost = roundMoney(parcelPost * 1.45);
      return [
        {
          rateId: `au_parcel_${seed}`,
          shipmentId: `au_shp_${seed}`,
          carrier: 'AUSTRALIA_POST',
          serviceLevel: 'AU_PARCEL_POST',
          serviceName: 'Australia Post Parcel Post (eParcel)',
          amount: parcelPost,
          currency: 'AUD',
          estimatedDays: 4,
          adapter: 'AUSTRALIA_POST',
        },
        {
          rateId: `au_express_${seed}`,
          shipmentId: `au_shp_${seed}`,
          carrier: 'AUSTRALIA_POST',
          serviceLevel: 'AU_EXPRESS_POST',
          serviceName: 'Australia Post Express Post',
          amount: expressPost,
          currency: 'AUD',
          estimatedDays: 2,
          adapter: 'AUSTRALIA_POST',
        },
      ];
    }

    const base = this.resolveBaseUrl(config);
    const { data } = await fetchJsonWithTimeout(
      `${base}/prices/items`,
      {
        method: 'POST',
        headers: this.authHeaders(config),
        body: JSON.stringify({
          from: { postcode: req.from.zip },
          to: { postcode: req.to.zip },
          items: req.parcels.map((p) => ({
            length: p.lengthCm,
            width: p.widthCm,
            height: p.heightCm,
            weight: p.weightKg,
          })),
        }),
      },
      12_000,
      AUPOST_ALLOWED_HOSTS,
    );
    const prices: any[] = Array.isArray(data?.items?.[0]?.prices) ? data.items[0].prices : [];
    return prices.map((p) => ({
      rateId: String(p.product_id),
      carrier: 'AUSTRALIA_POST',
      serviceLevel: String(p.product_id),
      serviceName: String(p.product_type ?? p.product_id),
      amount: roundMoney(Number(p.calculated_price ?? 0)),
      currency: 'AUD',
      estimatedDays: /express/i.test(String(p.product_type)) ? 2 : 4,
      adapter: 'AUSTRALIA_POST',
    }));
  }

  async buyLabel(config: CarrierAuthConfig, req: SdkBuyLabelRequest): Promise<SdkPurchasedLabel> {
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      const quotes = await this.rateShop(config, req);
      const chosen = quotes.find((q) => q.rateId === req.rateId || q.serviceLevel === req.serviceLevel) ?? quotes[0];
      const seed = deterministicToken(`aupost:lbl:${req.orderNo}:${chosen.rateId}`, 10);
      const trackingNo = `33X${seed}`;
      return {
        carrier: 'AUSTRALIA_POST',
        serviceLevel: chosen.serviceLevel,
        trackingNo,
        externalShipmentId: chosen.shipmentId ?? `au_shp_${seed}`,
        externalRateId: chosen.rateId,
        labelFormat: 'PDF',
        labelPayloadBase64: buildMinimalPdfBase64([
          `AUSTRALIA POST - ${chosen.serviceName}`,
          `ORDER: ${req.orderNo}`,
          `ARTICLE ID: ${trackingNo}`,
          `TO: ${req.to.name}, ${req.to.city} ${req.to.state} ${req.to.zip} AU`,
          `RATE: ${chosen.amount.toFixed(2)} AUD`,
        ]),
        carrierQuotedCost: chosen.amount,
        costCurrency: 'AUD',
        adapter: 'AUSTRALIA_POST',
      };
    }

    const base = this.resolveBaseUrl(config);
    const { data } = await fetchJsonWithTimeout(
      `${base}/shipments`,
      {
        method: 'POST',
        headers: this.authHeaders(config),
        body: JSON.stringify({
          shipments: [
            {
              shipment_reference: req.orderNo,
              from: { name: req.from.name, lines: [req.from.street1], suburb: req.from.city, state: req.from.state, postcode: req.from.zip },
              to: { name: req.to.name, lines: [req.to.street1], suburb: req.to.city, state: req.to.state, postcode: req.to.zip },
              items: req.parcels.map((p) => ({
                product_id: req.serviceLevel || '7E55',
                length: p.lengthCm,
                width: p.widthCm,
                height: p.heightCm,
                weight: p.weightKg,
              })),
            },
          ],
        }),
      },
      12_000,
      AUPOST_ALLOWED_HOSTS,
    );
    const shp = data?.shipments?.[0] ?? {};
    return {
      carrier: 'AUSTRALIA_POST',
      serviceLevel: req.serviceLevel ?? 'AU_PARCEL_POST',
      trackingNo: String(shp.items?.[0]?.tracking_details?.article_id ?? shp.shipment_id),
      externalShipmentId: String(shp.shipment_id ?? ''),
      externalRateId: req.rateId,
      labelFormat: 'PDF',
      labelPayloadBase64: String(shp.label_base64 ?? ''),
      carrierQuotedCost: shp.shipment_summary?.total_cost != null ? roundMoney(Number(shp.shipment_summary.total_cost)) : null,
      costCurrency: 'AUD',
      adapter: 'AUSTRALIA_POST',
    };
  }

  async voidLabel(config: CarrierAuthConfig, req: SdkVoidLabelRequest): Promise<SdkVoidLabelResult> {
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      return { status: 'VOIDED', refunded: true, externalRefundId: `au_void_${deterministicToken(req.externalShipmentId, 8)}` };
    }
    const base = this.resolveBaseUrl(config);
    await fetchJsonWithTimeout(
      `${base}/shipments/${encodeURIComponent(req.externalShipmentId)}`,
      { method: 'DELETE', headers: this.authHeaders(config) },
      12_000,
      AUPOST_ALLOWED_HOSTS,
    );
    return { status: 'VOIDED', refunded: true };
  }
}
