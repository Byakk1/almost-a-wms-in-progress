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

const UNIUNI_ALLOWED_HOSTS = ['uniuni.com', 'api.uniuni.com', 'sandbox-api.uniuni.com'];

export class UniUniCarrierConnector implements CarrierConnector {
  readonly manifest: ConnectorManifest = {
    id: 'UNIUNI',
    kind: 'CARRIER',
    name: 'UniUni Regional Last-Mile',
    nameZh: 'UniUni 北美区域尾程',
    region: 'US / CA',
    capabilities: ['RATE_SHOP', 'BUY_LABEL', 'VOID_LABEL', 'PDF_LABEL', 'ZPL_LABEL'],
    capabilityMatrix: {
      protocolVersion: 'UniUni Partner REST v1',
      authType: 'BEARER_API_KEY',
      liveProtocolImplemented: true,
      liveCredentialVerified: false,
      sandboxSupported: true,
      webhooksSupported: false,
      multiParcelSupported: true,
      platformLabelSupported: false,
      rateShopBasis: 'LIVE_API',
    },
    authFields: [
      { key: 'accountCode', label: 'Account Code', labelZh: '账号编码', required: true, placeholder: 'UNI-LAX-01' },
      { key: 'apiKey', label: 'API Key (or sandbox:uni)', labelZh: 'API Key（沙箱填 sandbox:uni）', required: true, secret: true },
    ],
    sandboxHint: 'Use apiKey "sandbox:uni" for deterministic US/CA UniUni last-mile rate & PDF label generation.',
  };

  private resolveBaseUrl(config: CarrierAuthConfig): string {
    const url = (config.baseUrl || 'https://api.uniuni.com/v1').replace(/\/+$/, '');
    assertSafeExternalUrl(url, UNIUNI_ALLOWED_HOSTS);
    return url;
  }

  async testConnection(config: CarrierAuthConfig): Promise<ConnectorTestResult> {
    const t0 = Date.now();
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      return { ok: true, mode: 'SANDBOX', latencyMs: Date.now() - t0, message: 'UniUni sandbox ready (US/CA)' };
    }
    const base = this.resolveBaseUrl(config);
    await fetchJsonWithTimeout(`${base}/health`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${config.apiKey}`, Accept: 'application/json' },
    }, 12_000, UNIUNI_ALLOWED_HOSTS);
    return { ok: true, mode: 'LIVE', latencyMs: Date.now() - t0, message: 'Connected to UniUni API' };
  }

  async rateShop(config: CarrierAuthConfig, req: SdkRateQuoteRequest): Promise<SdkRateQuote[]> {
    const kg = totalParcelWeightKg(req.parcels);
    const isCanada = req.to.country?.toUpperCase() === 'CA';
    const currency = isCanada ? 'CAD' : 'USD';

    if (isSandboxMode(config.apiKey, config.sandbox)) {
      const seed = deterministicToken(`uniuni:${req.orderNo}:${req.to.zip}`, 8);
      const baseStd = isCanada ? 6.4 : 4.85;
      const perKg = isCanada ? 1.65 : 1.25;
      const stdAmt = roundMoney(baseStd + Math.max(0, kg - 0.5) * perKg);
      const expAmt = roundMoney(stdAmt * 1.42);
      return [
        {
          rateId: `uni_std_${seed}`,
          shipmentId: `uni_shp_${seed}`,
          carrier: 'UNIUNI',
          serviceLevel: 'UNI_STANDARD',
          serviceName: 'UniUni Last-Mile Standard',
          amount: stdAmt,
          currency,
          estimatedDays: 4,
          adapter: 'UNIUNI',
        },
        {
          rateId: `uni_exp_${seed}`,
          shipmentId: `uni_shp_${seed}`,
          carrier: 'UNIUNI',
          serviceLevel: 'UNI_EXPRESS',
          serviceName: 'UniUni Priority Next/2-Day',
          amount: expAmt,
          currency,
          estimatedDays: 2,
          adapter: 'UNIUNI',
        },
      ];
    }

    const base = this.resolveBaseUrl(config);
    const { data } = await fetchJsonWithTimeout(
      `${base}/rates`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: req.from, to: req.to, parcels: req.parcels, reference: req.orderNo }),
      },
      12_000,
      UNIUNI_ALLOWED_HOSTS,
    );
    const list: any[] = Array.isArray(data?.rates) ? data.rates : [];
    return list.map((r) => ({
      rateId: String(r.rateId ?? r.id),
      shipmentId: r.shipmentId ? String(r.shipmentId) : undefined,
      carrier: 'UNIUNI',
      serviceLevel: String(r.serviceLevel ?? 'UNI_STANDARD'),
      serviceName: String(r.serviceName ?? 'UniUni Standard'),
      amount: roundMoney(Number(r.amount ?? 0)),
      currency: String(r.currency ?? currency),
      estimatedDays: r.estimatedDays != null ? Number(r.estimatedDays) : 4,
      adapter: 'UNIUNI',
    }));
  }

  async buyLabel(config: CarrierAuthConfig, req: SdkBuyLabelRequest): Promise<SdkPurchasedLabel> {
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      const quotes = await this.rateShop(config, req);
      const chosen = quotes.find((q) => q.rateId === req.rateId || q.serviceLevel === req.serviceLevel) ?? quotes[0];
      const seed = deterministicToken(`uniuni:lbl:${req.orderNo}:${chosen.rateId}`, 10);
      const trackingNo = `UU${seed}US`;
      const fmt = req.labelFormat ?? 'PDF';
      const zpl = `^XA^FO40,40^A0N,36,36^FDUNIUNI ${chosen.serviceLevel}^FS^FO40,100^BY2^BCN,90,Y,N,N^FD${trackingNo}^FS^FO40,220^A0N,26,26^FD${req.to.name} ${req.to.city} ${req.to.zip}^FS^XZ`;
      const payloadB64 =
        fmt === 'ZPL'
          ? Buffer.from(zpl, 'utf8').toString('base64')
          : buildMinimalPdfBase64([
              `UNIUNI - ${chosen.serviceName}`,
              `ORDER: ${req.orderNo}`,
              `TRACKING: ${trackingNo}`,
              `TO: ${req.to.name}, ${req.to.city} ${req.to.state} ${req.to.zip} ${req.to.country}`,
              `RATE: ${chosen.amount.toFixed(2)} ${chosen.currency}`,
            ]);
      return {
        carrier: 'UNIUNI',
        serviceLevel: chosen.serviceLevel,
        trackingNo,
        externalShipmentId: chosen.shipmentId ?? `uni_shp_${seed}`,
        externalRateId: chosen.rateId,
        labelFormat: fmt,
        labelPayloadBase64: payloadB64,
        ...(fmt === 'ZPL' ? { labelPayloadText: zpl } : {}),
        carrierQuotedCost: chosen.amount,
        costCurrency: chosen.currency,
        adapter: 'UNIUNI',
      };
    }

    const base = this.resolveBaseUrl(config);
    const { data } = await fetchJsonWithTimeout(
      `${base}/shipments`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderNo: req.orderNo,
          from: req.from,
          to: req.to,
          parcels: req.parcels,
          serviceLevel: req.serviceLevel ?? 'UNI_STANDARD',
          labelFormat: req.labelFormat ?? 'PDF',
        }),
      },
      12_000,
      UNIUNI_ALLOWED_HOSTS,
    );
    return {
      carrier: 'UNIUNI',
      serviceLevel: String(data?.serviceLevel ?? req.serviceLevel ?? 'UNI_STANDARD'),
      trackingNo: String(data?.trackingNo),
      externalShipmentId: String(data?.shipmentId ?? data?.id),
      externalRateId: data?.rateId ? String(data.rateId) : req.rateId,
      labelFormat: (data?.labelFormat === 'ZPL' ? 'ZPL' : 'PDF') as 'PDF' | 'ZPL',
      labelPayloadBase64: String(data?.labelBase64 ?? ''),
      carrierQuotedCost: data?.cost != null ? roundMoney(Number(data.cost)) : null,
      costCurrency: data?.currency ? String(data.currency) : 'USD',
      adapter: 'UNIUNI',
    };
  }

  async voidLabel(config: CarrierAuthConfig, req: SdkVoidLabelRequest): Promise<SdkVoidLabelResult> {
    if (isSandboxMode(config.apiKey, config.sandbox)) {
      return {
        status: 'VOIDED',
        refunded: true,
        externalRefundId: `uni_void_${deterministicToken(req.externalShipmentId, 8)}`,
        message: 'UniUni sandbox label voided',
      };
    }
    const base = this.resolveBaseUrl(config);
    await fetchJsonWithTimeout(
      `${base}/shipments/${encodeURIComponent(req.externalShipmentId)}/cancel`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: req.reason ?? 'Cancelled by WMS' }),
      },
      12_000,
      UNIUNI_ALLOWED_HOSTS,
    );
    return { status: 'VOIDED', refunded: true, message: 'Cancelled via UniUni API' };
  }
}
