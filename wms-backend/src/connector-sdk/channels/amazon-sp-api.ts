import {
  assertSafeExternalUrl,
  deterministicToken,
  fetchJsonWithTimeout,
  isSandboxMode,
  verifyHmacSha256,
} from '../http';
import type {
  CanonicalChannelOrder,
  CanonicalFbaInboundPlan,
  ChannelAuthConfig,
  ChannelConnector,
  ChannelFulfillmentPush,
  ChannelInventoryUpdate,
  ChannelPullOptions,
  ConnectorManifest,
  ConnectorTestResult,
  WebhookVerificationResult,
} from '../types';

const SP_API_REGIONS: Record<string, string> = {
  NA: 'https://sellingpartnerapi-na.amazon.com',
  EU: 'https://sellingpartnerapi-eu.amazon.com',
  FE: 'https://sellingpartnerapi-fe.amazon.com',
};

const SP_API_ALLOWED_HOSTS = ['amazon.com', 'sellingpartnerapi-na.amazon.com', 'sellingpartnerapi-eu.amazon.com', 'sellingpartnerapi-fe.amazon.com'];

export class AmazonSpApiConnector implements ChannelConnector {
  readonly manifest: ConnectorManifest = {
    id: 'AMAZON_SP_API',
    kind: 'CHANNEL',
    name: 'Amazon SP-API (FBM + FBA)',
    nameZh: '亚马逊 SP-API（FBM 自发货 + FBA 头程）',
    region: 'NA / EU / FE',
    capabilities: ['PULL_ORDERS', 'PUSH_FULFILLMENT', 'PUSH_INVENTORY', 'PULL_FBA_INBOUND'],
    authFields: [
      { key: 'shopDomainOrAppId', label: 'Seller ID / Marketplace ID', labelZh: '卖家 ID / 站点 ID', required: true, placeholder: 'ATVPDKIKX0DER' },
      { key: 'accessToken', label: 'LWA Access Token (or sandbox:demo)', labelZh: 'LWA 访问令牌（沙箱填 sandbox:demo）', required: true, secret: true },
      { key: 'region', label: 'Region (NA / EU / FE)', labelZh: '区域（NA / EU / FE）', required: false, placeholder: 'NA' },
    ],
    sandboxHint: 'Use accessToken "sandbox:amz-demo" for deterministic FBM + FBA Inbound simulation.',
  };

  private resolveEndpoint(config: ChannelAuthConfig): string {
    if (config.baseUrl) {
      assertSafeExternalUrl(config.baseUrl, SP_API_ALLOWED_HOSTS);
      return config.baseUrl.replace(/\/+$/, '');
    }
    const region = (config.region || 'NA').toUpperCase();
    return SP_API_REGIONS[region] ?? SP_API_REGIONS.NA;
  }

  async testConnection(config: ChannelAuthConfig): Promise<ConnectorTestResult> {
    const t0 = Date.now();
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return {
        ok: true,
        mode: 'SANDBOX',
        latencyMs: Date.now() - t0,
        message: `Amazon SP-API sandbox ready for marketplace ${config.shopDomainOrAppId || 'ATVPDKIKX0DER'}`,
        details: { marketplace: config.shopDomainOrAppId || 'ATVPDKIKX0DER', supportsFbaInbound: true },
      };
    }
    const base = this.resolveEndpoint(config);
    const { data } = await fetchJsonWithTimeout(
      `${base}/sellers/v1/marketplaceParticipations`,
      {
        method: 'GET',
        headers: {
          'x-amz-access-token': config.accessToken,
          Accept: 'application/json',
        },
      },
      12_000,
      SP_API_ALLOWED_HOSTS,
    );
    return {
      ok: true,
      mode: 'LIVE',
      latencyMs: Date.now() - t0,
      message: 'Connected to Amazon SP-API marketplaceParticipations',
      details: { participations: Array.isArray(data?.payload) ? data.payload.length : 0 },
    };
  }

  async pullOrders(config: ChannelAuthConfig, options?: ChannelPullOptions): Promise<CanonicalChannelOrder[]> {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      const seed = deterministicToken(`amz:${config.shopDomainOrAppId}:${options?.sinceIso ?? 'now'}`, 8);
      const deadline = new Date(Date.now() + 24 * 3600_000).toISOString();
      return [
        {
          externalOrderId: `AMZ-114-${seed}`,
          orderRef: `AMZ-114-${seed}`,
          platformChannel: 'AMAZON_FBM',
          currency: 'USD',
          shipByDeadlineAt: deadline,
          recipient: {
            name: 'Jordan Rivera',
            phone: '+1-206-555-0142',
            address1: '410 Terry Ave N',
            city: 'Seattle',
            province: 'WA',
            zip: '98109',
            country: 'US',
          },
          lines: [{ channelSku: 'AMZ-SKU-001', title: 'Amazon FBM Sample Item', quantity: 1, unitPrice: 39.99 }],
        },
      ];
    }

    const base = this.resolveEndpoint(config);
    const marketplaceId = config.shopDomainOrAppId || 'ATVPDKIKX0DER';
    const createdAfter = options?.sinceIso || new Date(Date.now() - 24 * 3600_000).toISOString();
    const url = `${base}/orders/v0/orders?MarketplaceIds=${encodeURIComponent(marketplaceId)}&CreatedAfter=${encodeURIComponent(createdAfter)}&OrderStatuses=Unshipped`;
    const { data } = await fetchJsonWithTimeout(
      url,
      {
        method: 'GET',
        headers: { 'x-amz-access-token': config.accessToken, Accept: 'application/json' },
      },
      12_000,
      SP_API_ALLOWED_HOSTS,
    );
    const orders: any[] = Array.isArray(data?.payload?.Orders) ? data.payload.Orders : [];
    const limit = Math.min(options?.limit ?? 50, 100);
    return orders.slice(0, limit).map((o) => ({
      externalOrderId: String(o.AmazonOrderId),
      orderRef: String(o.AmazonOrderId),
      platformChannel: 'AMAZON_FBM',
      currency: String(o.OrderTotal?.CurrencyCode ?? 'USD'),
      shipByDeadlineAt: o.LatestShipDate ?? null,
      recipient: {
        name: String(o.ShippingAddress?.Name ?? 'Amazon Buyer'),
        phone: o.ShippingAddress?.Phone ?? undefined,
        address1: String(o.ShippingAddress?.AddressLine1 ?? ''),
        address2: o.ShippingAddress?.AddressLine2 ?? undefined,
        city: String(o.ShippingAddress?.City ?? ''),
        province: String(o.ShippingAddress?.StateOrRegion ?? ''),
        zip: String(o.ShippingAddress?.PostalCode ?? ''),
        country: String(o.ShippingAddress?.CountryCode ?? 'US'),
      },
      lines: Array.isArray(o.OrderItems)
        ? o.OrderItems.map((it: any) => ({
            channelSku: String(it.SellerSKU ?? ''),
            title: String(it.Title ?? it.SellerSKU ?? 'Item'),
            quantity: Number(it.QuantityOrdered ?? 1),
            unitPrice: it.ItemPrice?.Amount != null ? Number(it.ItemPrice.Amount) : undefined,
          }))
        : [],
    }));
  }

  async pushFulfillment(config: ChannelAuthConfig, payload: ChannelFulfillmentPush) {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return {
        accepted: true,
        mode: 'SANDBOX' as const,
        externalRef: `AMZ-CONF-${deterministicToken(payload.externalOrderId + payload.trackingNo, 8)}`,
        message: 'Amazon SP-API confirmShipment simulated in sandbox mode',
      };
    }
    const base = this.resolveEndpoint(config);
    const { data } = await fetchJsonWithTimeout(
      `${base}/orders/v0/orders/${encodeURIComponent(payload.externalOrderId)}/shipmentConfirmation`,
      {
        method: 'POST',
        headers: {
          'x-amz-access-token': config.accessToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          marketplaceId: config.shopDomainOrAppId || 'ATVPDKIKX0DER',
          packageDetail: {
            packageReferenceId: '1',
            carrierCode: payload.carrier,
            trackingNumber: payload.trackingNo,
            shipDate: payload.shippedAtIso ?? new Date().toISOString(),
          },
        }),
      },
      12_000,
      SP_API_ALLOWED_HOSTS,
    );
    return { accepted: true, mode: 'LIVE' as const, externalRef: String(data?.payload ?? payload.externalOrderId) };
  }

  async pushInventory(config: ChannelAuthConfig, updates: ChannelInventoryUpdate[]) {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return {
        updated: updates.length,
        mode: 'SANDBOX' as const,
        message: `Simulated Amazon SP-API inventory sync for ${updates.length} SKU(s)`,
      };
    }
    const base = this.resolveEndpoint(config);
    let updated = 0;
    for (const u of updates) {
      await fetchJsonWithTimeout(
        `${base}/listings/2021-08-01/items/${encodeURIComponent(config.shopDomainOrAppId)}/${encodeURIComponent(u.channelSku)}`,
        {
          method: 'PATCH',
          headers: {
            'x-amz-access-token': config.accessToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            productType: 'PRODUCT',
            patches: [
              {
                op: 'replace',
                path: '/attributes/fulfillment_availability',
                value: [{ fulfillment_channel_code: 'DEFAULT', quantity: Math.max(0, Math.floor(u.availableQty)) }],
              },
            ],
          }),
        },
        12_000,
        SP_API_ALLOWED_HOSTS,
      );
      updated += 1;
    }
    return { updated, mode: 'LIVE' as const };
  }

  async pullFbaInboundPlans(config: ChannelAuthConfig): Promise<CanonicalFbaInboundPlan[]> {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      const seed = deterministicToken(`fba:${config.shopDomainOrAppId}`, 6);
      return [
        {
          shipmentId: `FBA17${seed}`,
          shipmentName: `FBA Inbound Plan ${seed}`,
          destinationFulfillmentCenterId: 'ONT8',
          labelPrepType: 'SELLER_LABEL',
          status: 'WORKING',
          items: [{ sellerSku: 'AMZ-FBA-SKU-1', fnsku: 'X001SAMPLE1', quantityShipped: 120 }],
        },
      ];
    }
    const base = this.resolveEndpoint(config);
    const { data } = await fetchJsonWithTimeout(
      `${base}/fba/inbound/v0/shipments?QueryType=SHIPMENT&ShipmentStatusList=WORKING,READY_TO_SHIP`,
      {
        method: 'GET',
        headers: { 'x-amz-access-token': config.accessToken, Accept: 'application/json' },
      },
      12_000,
      SP_API_ALLOWED_HOSTS,
    );
    const list: any[] = Array.isArray(data?.payload?.ShipmentData) ? data.payload.ShipmentData : [];
    return list.map((s) => ({
      shipmentId: String(s.ShipmentId),
      shipmentName: String(s.ShipmentName ?? s.ShipmentId),
      destinationFulfillmentCenterId: String(s.DestinationFulfillmentCenterId ?? ''),
      labelPrepType: String(s.LabelPrepType ?? 'SELLER_LABEL'),
      status: String(s.ShipmentStatus ?? 'WORKING'),
      items: [],
    }));
  }

  verifyWebhook(rawBody: string | Buffer, signature: string, secret: string): WebhookVerificationResult {
    const valid = verifyHmacSha256(rawBody, signature, secret, 'hex');
    return { valid, ...(valid ? {} : { reason: 'HMAC-SHA256 mismatch' }) };
  }
}
