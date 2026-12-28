import {
  assertSafeExternalUrl,
  deterministicToken,
  fetchJsonWithTimeout,
  isSandboxMode,
  tryParseJsonRecord,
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

const SP_API_ALLOWED_HOSTS = [
  'amazon.com',
  'api.amazon.com',
  'sellingpartnerapi-na.amazon.com',
  'sellingpartnerapi-eu.amazon.com',
  'sellingpartnerapi-fe.amazon.com',
];

const LWA_TOKEN_URL = 'https://api.amazon.com/auth/o2/token';
const LWA_CACHE_TTL_MS = 50 * 60 * 1000; // 50 minutes (Amazon LWA tokens expire in 60m)

interface LwaTokenCacheEntry {
  accessToken: string;
  expiresAtMs: number;
}

const lwaTokenCache = new Map<string, LwaTokenCacheEntry>();

export function clearAmazonLwaTokenCache(): void {
  lwaTokenCache.clear();
}

export class AmazonSpApiConnector implements ChannelConnector {
  readonly manifest: ConnectorManifest = {
    id: 'AMAZON_SP_API',
    kind: 'CHANNEL',
    name: 'Amazon SP-API (FBM + FBA)',
    nameZh: '亚马逊 SP-API（FBM 自发货 + FBA 头程）',
    region: 'NA / EU / FE',
    capabilities: [
      'PULL_ORDERS',
      'LWA_OAUTH_REFRESH',
      'RDT_SHIPPING_ADDRESS',
      'PUSH_FULFILLMENT',
      'PUSH_INVENTORY',
      'PULL_FBA_INBOUND',
    ],
    capabilityMatrix: {
      protocolVersion: 'SP-API v0 / Listings 2021-08-01 / Tokens 2021-03-01',
      authType: 'OAUTH_LWA',
      liveProtocolImplemented: true,
      liveCredentialVerified: false,
      sandboxSupported: true,
      webhooksSupported: false,
      multiParcelSupported: true,
      platformLabelSupported: false,
    },
    authFields: [
      { key: 'shopDomainOrAppId', label: 'Seller ID / Marketplace ID', labelZh: '卖家 ID / 站点 ID', required: true, placeholder: 'ATVPDKIKX0DER' },
      { key: 'accessToken', label: 'LWA Access Token or JSON {refreshToken,clientId,clientSecret}', labelZh: 'LWA 令牌或 JSON 凭证（沙箱填 sandbox:demo）', required: true, secret: true },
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

  private extractLwaCredentials(config: ChannelAuthConfig): {
    directAccessToken: string;
    refreshToken?: string;
    clientId?: string;
    clientSecret?: string;
    marketplaceId: string;
  } {
    const parsed = tryParseJsonRecord(config.accessToken);
    if (parsed) {
      return {
        directAccessToken: String(parsed.accessToken ?? parsed.access_token ?? ''),
        refreshToken: String(parsed.refreshToken ?? parsed.refresh_token ?? config.refreshToken ?? '') || undefined,
        clientId: String(parsed.clientId ?? parsed.client_id ?? config.clientId ?? '') || undefined,
        clientSecret: String(parsed.clientSecret ?? parsed.client_secret ?? config.clientSecret ?? '') || undefined,
        marketplaceId: String(parsed.marketplaceId ?? config.shopDomainOrAppId ?? 'ATVPDKIKX0DER'),
      };
    }
    return {
      directAccessToken: config.accessToken,
      refreshToken: config.refreshToken || undefined,
      clientId: config.clientId || undefined,
      clientSecret: config.clientSecret || undefined,
      marketplaceId: config.shopDomainOrAppId || 'ATVPDKIKX0DER',
    };
  }

  /**
   * PRD-405: Exchange LWA OAuth refresh_token -> access_token with 50m in-memory cache.
   */
  async resolveLwaAccessToken(config: ChannelAuthConfig): Promise<string> {
    const creds = this.extractLwaCredentials(config);
    if (creds.refreshToken && creds.clientId && creds.clientSecret) {
      const cacheKey = deterministicToken(`lwa:${creds.clientId}:${creds.refreshToken}`, 24);
      const cached = lwaTokenCache.get(cacheKey);
      if (cached && cached.expiresAtMs > Date.now()) {
        return cached.accessToken;
      }
      const formBody = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: creds.refreshToken,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
      }).toString();
      const { data } = await fetchJsonWithTimeout(
        LWA_TOKEN_URL,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: formBody,
        },
        12_000,
        SP_API_ALLOWED_HOSTS,
      );
      const token = String(data?.access_token ?? '').trim();
      if (!token) {
        throw new Error('Amazon LWA OAuth token exchange returned empty access_token');
      }
      const expiresSec = Number(data?.expires_in ?? 3600);
      const ttlMs = Math.min(LWA_CACHE_TTL_MS, Math.max(60_000, (expiresSec - 300) * 1000));
      lwaTokenCache.set(cacheKey, { accessToken: token, expiresAtMs: Date.now() + ttlMs });
      return token;
    }
    return creds.directAccessToken;
  }

  private async requestOrderRdt(
    base: string,
    lwaToken: string,
    amazonOrderId: string,
  ): Promise<string | null> {
    try {
      const { data } = await fetchJsonWithTimeout(
        `${base}/tokens/2021-03-01/restrictedDataToken`,
        {
          method: 'POST',
          headers: {
            'x-amz-access-token': lwaToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            restrictedResources: [
              {
                method: 'GET',
                path: `/orders/v0/orders/${encodeURIComponent(amazonOrderId)}/address`,
                dataElements: ['shippingAddress'],
              },
            ],
          }),
        },
        10_000,
        SP_API_ALLOWED_HOSTS,
      );
      return data?.restrictedDataToken ? String(data.restrictedDataToken) : null;
    } catch {
      return null;
    }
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
    const lwaToken = await this.resolveLwaAccessToken(config);
    const { data } = await fetchJsonWithTimeout(
      `${base}/sellers/v1/marketplaceParticipations`,
      {
        method: 'GET',
        headers: {
          'x-amz-access-token': lwaToken,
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
    const lwaToken = await this.resolveLwaAccessToken(config);
    const creds = this.extractLwaCredentials(config);
    const marketplaceId = creds.marketplaceId;
    const createdAfter = options?.sinceIso || new Date(Date.now() - 24 * 3600_000).toISOString();
    const limit = Math.min(options?.limit ?? 50, 100);

    const rawOrders: any[] = [];
    let nextToken: string | null = null;
    for (let page = 0; page < 5 && rawOrders.length < limit; page++) {
      const url: string = nextToken
        ? `${base}/orders/v0/orders?NextToken=${encodeURIComponent(nextToken)}`
        : `${base}/orders/v0/orders?MarketplaceIds=${encodeURIComponent(marketplaceId)}&CreatedAfter=${encodeURIComponent(createdAfter)}&OrderStatuses=Unshipped`;
      const { data }: { data: any } = await fetchJsonWithTimeout(
        url,
        {
          method: 'GET',
          headers: { 'x-amz-access-token': lwaToken, Accept: 'application/json' },
        },
        12_000,
        SP_API_ALLOWED_HOSTS,
      );
      const batch: any[] = Array.isArray(data?.payload?.Orders) ? data.payload.Orders : [];
      rawOrders.push(...batch);
      nextToken = data?.payload?.NextToken ? String(data.payload.NextToken) : null;
      if (!nextToken) break;
    }

    const results: CanonicalChannelOrder[] = [];
    for (const o of rawOrders.slice(0, limit)) {
      const amazonOrderId = String(o.AmazonOrderId);

      // Step 2: Fetch OrderItems via /orders/v0/orders/{orderId}/orderItems when omitted by list endpoint
      let rawItems: any[] = Array.isArray(o.OrderItems) ? o.OrderItems : [];
      if (rawItems.length === 0) {
        const itemsRes = await fetchJsonWithTimeout(
          `${base}/orders/v0/orders/${encodeURIComponent(amazonOrderId)}/orderItems`,
          {
            method: 'GET',
            headers: { 'x-amz-access-token': lwaToken, Accept: 'application/json' },
          },
          12_000,
          SP_API_ALLOWED_HOSTS,
        );
        rawItems = Array.isArray(itemsRes.data?.payload?.OrderItems)
          ? itemsRes.data.payload.OrderItems
          : [];
      }

      // Step 3: Resolve PII-redacted shipping address via RDT when missing Name/AddressLine1
      let shippingAddr = o.ShippingAddress ?? {};
      if (!shippingAddr?.AddressLine1 || !shippingAddr?.Name) {
        const rdt = await this.requestOrderRdt(base, lwaToken, amazonOrderId);
        if (rdt) {
          try {
            const addrRes = await fetchJsonWithTimeout(
              `${base}/orders/v0/orders/${encodeURIComponent(amazonOrderId)}/address`,
              {
                method: 'GET',
                headers: { 'x-amz-access-token': rdt, Accept: 'application/json' },
              },
              10_000,
              SP_API_ALLOWED_HOSTS,
            );
            if (addrRes.data?.payload?.ShippingAddress) {
              shippingAddr = addrRes.data.payload.ShippingAddress;
            }
          } catch {
            // Keep partial non-PII address if RDT address call fails
          }
        }
      }

      results.push({
        externalOrderId: amazonOrderId,
        orderRef: amazonOrderId,
        platformChannel: 'AMAZON_FBM',
        currency: String(o.OrderTotal?.CurrencyCode ?? 'USD'),
        shipByDeadlineAt: o.LatestShipDate ?? null,
        recipient: {
          name: String(shippingAddr?.Name ?? 'Amazon Buyer'),
          phone: shippingAddr?.Phone ?? undefined,
          address1: String(shippingAddr?.AddressLine1 ?? ''),
          address2: shippingAddr?.AddressLine2 ?? undefined,
          city: String(shippingAddr?.City ?? ''),
          province: String(shippingAddr?.StateOrRegion ?? ''),
          zip: String(shippingAddr?.PostalCode ?? ''),
          country: String(shippingAddr?.CountryCode ?? 'US'),
        },
        lines: rawItems.map((it: any) => ({
          channelSku: String(it.SellerSKU ?? ''),
          title: String(it.Title ?? it.SellerSKU ?? 'Item'),
          quantity: Number(it.QuantityOrdered ?? 1),
          unitPrice: it.ItemPrice?.Amount != null ? Number(it.ItemPrice.Amount) : undefined,
        })),
      });
    }
    return results;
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
    const lwaToken = await this.resolveLwaAccessToken(config);
    const creds = this.extractLwaCredentials(config);
    const packages =
      Array.isArray(payload.packages) && payload.packages.length > 0
        ? payload.packages
        : [{ trackingNo: payload.trackingNo, carrier: payload.carrier, packageReferenceId: '1' }];

    let lastRef = payload.externalOrderId;
    for (let idx = 0; idx < packages.length; idx++) {
      const pkg = packages[idx];
      const { data } = await fetchJsonWithTimeout(
        `${base}/orders/v0/orders/${encodeURIComponent(payload.externalOrderId)}/shipmentConfirmation`,
        {
          method: 'POST',
          headers: {
            'x-amz-access-token': lwaToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            marketplaceId: creds.marketplaceId,
            packageDetail: {
              packageReferenceId: pkg.packageReferenceId || String(idx + 1),
              carrierCode: pkg.carrier || payload.carrier,
              trackingNumber: pkg.trackingNo,
              shipDate: payload.shippedAtIso ?? new Date().toISOString(),
            },
          }),
        },
        12_000,
        SP_API_ALLOWED_HOSTS,
      );
      if (data?.payload) lastRef = String(data.payload);
    }
    return { accepted: true, mode: 'LIVE' as const, externalRef: lastRef };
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
    const lwaToken = await this.resolveLwaAccessToken(config);
    let updated = 0;
    for (const u of updates) {
      await fetchJsonWithTimeout(
        `${base}/listings/2021-08-01/items/${encodeURIComponent(config.shopDomainOrAppId)}/${encodeURIComponent(u.channelSku)}`,
        {
          method: 'PATCH',
          headers: {
            'x-amz-access-token': lwaToken,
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
    const lwaToken = await this.resolveLwaAccessToken(config);
    const { data } = await fetchJsonWithTimeout(
      `${base}/fba/inbound/v0/shipments?QueryType=SHIPMENT&ShipmentStatusList=WORKING,READY_TO_SHIP`,
      {
        method: 'GET',
        headers: { 'x-amz-access-token': lwaToken, Accept: 'application/json' },
      },
      12_000,
      SP_API_ALLOWED_HOSTS,
    );
    const list: any[] = Array.isArray(data?.payload?.ShipmentData) ? data.payload.ShipmentData : [];
    const plans: CanonicalFbaInboundPlan[] = [];
    for (const s of list) {
      const shipmentId = String(s.ShipmentId);
      let rawItems: any[] = Array.isArray(s.Items) ? s.Items : [];
      if (rawItems.length === 0) {
        try {
          const itemRes = await fetchJsonWithTimeout(
            `${base}/fba/inbound/v0/shipments/${encodeURIComponent(shipmentId)}/items`,
            {
              method: 'GET',
              headers: { 'x-amz-access-token': lwaToken, Accept: 'application/json' },
            },
            10_000,
            SP_API_ALLOWED_HOSTS,
          );
          rawItems = Array.isArray(itemRes.data?.payload?.ItemData)
            ? itemRes.data.payload.ItemData
            : [];
        } catch {
          rawItems = [];
        }
      }
      plans.push({
        shipmentId,
        shipmentName: String(s.ShipmentName ?? shipmentId),
        destinationFulfillmentCenterId: String(s.DestinationFulfillmentCenterId ?? ''),
        labelPrepType: String(s.LabelPrepType ?? 'SELLER_LABEL'),
        status: String(s.ShipmentStatus ?? 'WORKING'),
        items: rawItems.map((it: any) => ({
          sellerSku: String(it.SellerSKU ?? ''),
          fnsku: it.FulfillmentNetworkSKU ? String(it.FulfillmentNetworkSKU) : undefined,
          quantityShipped: Number(it.QuantityShipped ?? 0),
        })),
      });
    }
    return plans;
  }

  verifyWebhook(rawBody: string | Buffer, signature: string, secret: string): WebhookVerificationResult {
    const valid = verifyHmacSha256(rawBody, signature, secret, 'base64');
    return { valid, ...(valid ? {} : { reason: 'Amazon SNS/webhook HMAC mismatch' }) };
  }
}
