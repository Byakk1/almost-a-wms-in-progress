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

const GOFO_ALLOWED_HOSTS = ['gofoexpress.com', 'api.gofoexpress.com', 'sandbox.gofoexpress.com'];

export class GoFoCarrierConnector implements CarrierConnector {
  readonly manifest: ConnectorManifest = {
    id: 'GOFO',
    kind: 'CARRIER',
    name: 'GoFo Express (US Last-Mile)',
    nameZh: 'GoFo Express 美国区域尾程',
    region: 'US',
    capabilities: ['RATE_SHOP', 'BUY_LABEL', 'VOID_LABEL', 'PDF_LABEL', 'ZPL_LABEL'],
    capabilityMatrix: {
      protocolVersion: 'GoFo Express REST v1',
      authType: 'HEADER_API_KEY',
      liveProtocolImplemented: true,
      liveCredentialVerified: false,
      sandboxSupported: true,
      webhooksSupported: false,
      multiParcelSupported: true,
      platformLabelSupported: false,
      rateShopBasis: 'LIVE_API',
    },
    authFields: [
      { key: 'accountCode', label: 'Account Code', labelZh: '账号编码', required: true, placeholder: 'GOFO-US-01' },
      { key: 'apiKey', label: 'API Key (or sandbox:gofo)', labelZh: 'API Key（沙箱填 sandbox:gofo）', required: true, secret: true },
    ],
    sandboxHint: 'Use apiKey "sandbox:gofo" for deterministic GoFo Express US last-mile simulation.',
  };

  private resolveBaseUrl(config: CarrierAuthConfig): string {
    const url = (config.baseUrl || 'https://api.gofoexpress.com/v1').replace(/\/+$/, '');
    assertSafeExternalUrl(url, GOFO_ALLOWED_HOSTS);
    return url;
  }

  async testConnection(config: CarrierAuthConfig): Promise<ConnectorTestResult> {
    const t0 = Date.now();
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      return { ok: true, mode: 'SANDBOX', latencyMs: Date.now() - t0, message: 'GoFo Express sandbox ready (US)' };
    }
    const base = this.resolveBaseUrl(config);
    await fetchJsonWithTimeout(`${base}/ping`, {
      method: 'GET',
      headers: { 'X-API-Key': config.apiKey, Accept: 'application/json' },
    }, 12_000, GOFO_ALLOWED_HOSTS);
    return { ok: true, mode: 'LIVE', latencyMs: Date.now() - t0, message: 'Connected to GoFo Express API' };
  }

  async rateShop(config: CarrierAuthConfig, req: SdkRateQuoteRequest): Promise<SdkRateQuote[]> {
    const kg = totalParcelWeightKg(req.parcels);
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      const seed = deterministicToken(`gofo:${req.orderNo}:${req.to.zip}`, 8);
      const economy = roundMoney(4.45 + Math.max(0, kg - 0.45) * 1.15);
      const priority = roundMoney(economy * 1.38);
      return [
        {
          rateId: `gofo_eco_${seed}`,
          shipmentId: `gofo_shp_${seed}`,
          carrier: 'GOFO',
          serviceLevel: 'GOFO_ECONOMY',
          serviceName: 'GoFo US Economy Parcel',
          amount: economy,
          currency: 'USD',
          estimatedDays: 4,
          adapter: 'GOFO',
        },
        {
          rateId: `gofo_pri_${seed}`,
          shipmentId: `gofo_shp_${seed}`,
          carrier: 'GOFO',
          serviceLevel: 'GOFO_PRIORITY',
          serviceName: 'GoFo US Regional Priority',
          amount: priority,
          currency: 'USD',
          estimatedDays: 2,
          adapter: 'GOFO',
        },
      ];
    }

    const base = this.resolveBaseUrl(config);
    const { data } = await fetchJsonWithTimeout(
      `${base}/quotes`,
      {
        method: 'POST',
        headers: { 'X-API-Key': config.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: req.from, to: req.to, parcels: req.parcels, orderNo: req.orderNo }),
      },
      12_000,
      GOFO_ALLOWED_HOSTS,
    );
    const list: any[] = Array.isArray(data?.quotes) ? data.quotes : [];
    return list.map((r) => ({
      rateId: String(r.id ?? r.rateId),
      shipmentId: r.shipmentId ? String(r.shipmentId) : undefined,
      carrier: 'GOFO',
      serviceLevel: String(r.serviceLevel ?? 'GOFO_ECONOMY'),
      serviceName: String(r.serviceName ?? 'GoFo Economy'),
      amount: roundMoney(Number(r.amount ?? 0)),
      currency: String(r.currency ?? 'USD'),
      estimatedDays: r.estimatedDays != null ? Number(r.estimatedDays) : 4,
      adapter: 'GOFO',
    }));
  }

  async buyLabel(config: CarrierAuthConfig, req: SdkBuyLabelRequest): Promise<SdkPurchasedLabel> {
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      const quotes = await this.rateShop(config, req);
      const chosen = quotes.find((q) => q.rateId === req.rateId || q.serviceLevel === req.serviceLevel) ?? quotes[0];
      const seed = deterministicToken(`gofo:lbl:${req.orderNo}:${chosen.rateId}`, 10);
      const trackingNo = `GFUS${seed}`;
      const fmt = req.labelFormat ?? 'PDF';
      const zpl = `^XA^FO40,40^A0N,36,36^FDGOFO EXPRESS^FS^FO40,100^BY2^BCN,90,Y,N,N^FD${trackingNo}^FS^XZ`;
      return {
        carrier: 'GOFO',
        serviceLevel: chosen.serviceLevel,
        trackingNo,
        externalShipmentId: chosen.shipmentId ?? `gofo_shp_${seed}`,
        externalRateId: chosen.rateId,
        labelFormat: fmt,
        labelPayloadBase64:
          fmt === 'ZPL'
            ? Buffer.from(zpl, 'utf8').toString('base64')
            : buildMinimalPdfBase64([
                `GOFO EXPRESS - ${chosen.serviceName}`,
                `ORDER: ${req.orderNo}`,
                `TRACKING: ${trackingNo}`,
                `TO: ${req.to.name}, ${req.to.city} ${req.to.state} ${req.to.zip}`,
              ]),
        ...(fmt === 'ZPL' ? { labelPayloadText: zpl } : {}),
        carrierQuotedCost: chosen.amount,
        costCurrency: 'USD',
        adapter: 'GOFO',
      };
    }

    const base = this.resolveBaseUrl(config);
    const { data } = await fetchJsonWithTimeout(
      `${base}/labels`,
      {
        method: 'POST',
        headers: { 'X-API-Key': config.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderNo: req.orderNo, from: req.from, to: req.to, parcels: req.parcels, serviceLevel: req.serviceLevel }),
      },
      12_000,
      GOFO_ALLOWED_HOSTS,
    );
    return {
      carrier: 'GOFO',
      serviceLevel: String(data?.serviceLevel ?? req.serviceLevel ?? 'GOFO_ECONOMY'),
      trackingNo: String(data?.trackingNo),
      externalShipmentId: String(data?.shipmentId ?? data?.id),
      externalRateId: req.rateId,
      labelFormat: data?.labelFormat === 'ZPL' ? 'ZPL' : 'PDF',
      labelPayloadBase64: String(data?.labelBase64 ?? ''),
      carrierQuotedCost: data?.cost != null ? roundMoney(Number(data.cost)) : null,
      costCurrency: 'USD',
      adapter: 'GOFO',
    };
  }

  async voidLabel(config: CarrierAuthConfig, req: SdkVoidLabelRequest): Promise<SdkVoidLabelResult> {
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      return { status: 'VOIDED', refunded: true, externalRefundId: `gofo_void_${deterministicToken(req.externalShipmentId, 8)}` };
    }
    const base = this.resolveBaseUrl(config);
    await fetchJsonWithTimeout(
      `${base}/labels/${encodeURIComponent(req.externalShipmentId)}/void`,
      { method: 'POST', headers: { 'X-API-Key': config.apiKey } },
      12_000,
      GOFO_ALLOWED_HOSTS,
    );
    return { status: 'VOIDED', refunded: true };
  }
}
