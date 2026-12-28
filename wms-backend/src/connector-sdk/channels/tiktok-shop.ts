import {
  assertSafeExternalUrl,
  buildMinimalPdfBase64,
  deterministicToken,
  fetchBinaryWithTimeout,
  fetchJsonWithTimeout,
  isSandboxMode,
  signTikTokShopRequest,
  tryParseJsonRecord,
  verifyHmacSha256,
} from '../http';
import type {
  CanonicalChannelOrder,
  ChannelAuthConfig,
  ChannelConnector,
  ChannelFulfillmentPush,
  ChannelInventoryUpdate,
  ChannelPullOptions,
  ConnectorManifest,
  ConnectorTestResult,
  WebhookVerificationResult,
} from '../types';

const TIKTOK_ALLOWED_HOSTS = [
  'tiktokglobalshop.com',
  'open-api.tiktokglobalshop.com',
  'open-api-sandbox.tiktokglobalshop.com',
  'auth.tiktok-shops.com',
  'tiktokcdn.com',
  'tiktokcdn-us.com',
];

export class TikTokShopConnector implements ChannelConnector {
  readonly manifest: ConnectorManifest = {
    id: 'TIKTOK_SHOP',
    kind: 'CHANNEL',
    name: 'TikTok Shop (Semi-Managed & Local)',
    nameZh: 'TikTok Shop（半托管 / 本土店）',
    region: 'US / UK / SEA',
    capabilities: [
      'PULL_ORDERS',
      'PUSH_FULFILLMENT',
      'PUSH_INVENTORY',
      'PLATFORM_LABEL_SYNC',
      'WEBHOOK_HMAC',
      'OAUTH_REFRESH',
    ],
    capabilityMatrix: {
      protocolVersion: 'Open API v202309 (HMAC-SHA256 Signed)',
      authType: 'HMAC_SHA256',
      liveProtocolImplemented: true,
      liveCredentialVerified: false,
      sandboxSupported: true,
      webhooksSupported: true,
      multiParcelSupported: true,
      platformLabelSupported: true,
    },
    authFields: [
      { key: 'shopDomainOrAppId', label: 'AppKey:ShopCipher (e.g. 6a1b2c:TTS_US_001)', labelZh: 'AppKey:ShopCipher（店铺密文）', required: true, placeholder: '6a1b2c:TTS_US_SHOP_001' },
      { key: 'accessToken', label: 'Access Token or JSON {accessToken,refreshToken,appKey,appSecret,shopCipher}', labelZh: '访问令牌或 JSON 凭证（沙箱填 sandbox:demo）', required: true, secret: true },
      { key: 'webhookSecret', label: 'App Secret (Request Signing & Webhook HMAC)', labelZh: 'App Secret（请求签名与 Webhook 验签）', required: true, secret: true },
    ],
    sandboxHint: 'Use accessToken "sandbox:tts-demo" to pull sample 48h SLA semi-managed orders with PDF labels.',
  };

  private resolveBaseUrl(config: ChannelAuthConfig): string {
    const url = (config.baseUrl || 'https://open-api.tiktokglobalshop.com').replace(/\/+$/, '');
    assertSafeExternalUrl(url, TIKTOK_ALLOWED_HOSTS);
    return url;
  }

  private resolveAuth(config: ChannelAuthConfig): {
    accessToken: string;
    refreshToken?: string;
    appKey: string;
    appSecret: string;
    shopCipher?: string;
  } {
    const parsed = tryParseJsonRecord(config.accessToken);
    const idParts = String(config.shopDomainOrAppId || '').split(':');
    const inferredAppKey = idParts.length >= 2 ? idParts[0].trim() : String(config.shopDomainOrAppId || '').trim();
    const inferredCipher = idParts.length >= 2 ? idParts.slice(1).join(':').trim() : undefined;

    return {
      accessToken: String(parsed?.accessToken ?? parsed?.access_token ?? config.accessToken ?? ''),
      refreshToken: String(parsed?.refreshToken ?? parsed?.refresh_token ?? config.refreshToken ?? '') || undefined,
      appKey: String(parsed?.appKey ?? parsed?.app_key ?? config.appKey ?? inferredAppKey),
      appSecret: String(parsed?.appSecret ?? parsed?.app_secret ?? config.appSecret ?? config.webhookSecret ?? ''),
      shopCipher: String(parsed?.shopCipher ?? parsed?.shop_cipher ?? config.shopCipher ?? inferredCipher ?? '') || undefined,
    };
  }

  private buildSignedUrl(
    base: string,
    path: string,
    auth: { appKey: string; appSecret: string; shopCipher?: string },
    extraQuery: Record<string, string | number | undefined> = {},
    rawBody = '',
  ): string {
    const timestamp = Math.floor(Date.now() / 1000);
    const queryParams: Record<string, string | number | undefined> = {
      app_key: auth.appKey,
      timestamp,
      ...(auth.shopCipher ? { shop_cipher: auth.shopCipher } : {}),
      ...extraQuery,
    };
    const sign = signTikTokShopRequest({
      appSecret: auth.appSecret,
      path,
      queryParams,
      body: rawBody,
    });
    const qs = new URLSearchParams();
    for (const k of Object.keys(queryParams).sort()) {
      const v = queryParams[k];
      if (v !== undefined) qs.set(k, String(v));
    }
    qs.set('sign', sign);
    return `${base}${path}?${qs.toString()}`;
  }

  async refreshAccessToken(config: ChannelAuthConfig): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number }> {
    const auth = this.resolveAuth(config);
    if (!auth.refreshToken || !auth.appKey || !auth.appSecret) {
      throw new Error('TikTok Shop OAuth refresh requires refreshToken, appKey, and appSecret');
    }
    const qs = new URLSearchParams({
      app_key: auth.appKey,
      app_secret: auth.appSecret,
      refresh_token: auth.refreshToken,
      grant_type: 'refresh_token',
    });
    const { data } = await fetchJsonWithTimeout(
      `https://auth.tiktok-shops.com/api/v2/token/refresh?${qs.toString()}`,
      { method: 'GET', headers: { Accept: 'application/json' } },
      12_000,
      TIKTOK_ALLOWED_HOSTS,
    );
    const nextToken = String(data?.data?.access_token ?? '').trim();
    if (!nextToken) {
      throw new Error('TikTok Shop token refresh returned empty access_token');
    }
    return {
      accessToken: nextToken,
      refreshToken: data?.data?.refresh_token ? String(data.data.refresh_token) : auth.refreshToken,
      expiresIn: data?.data?.access_token_expire_in ? Number(data.data.access_token_expire_in) : undefined,
    };
  }

  async getPackageShippingDocument(
    config: ChannelAuthConfig,
    packageId: string,
  ): Promise<string | null> {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return buildMinimalPdfBase64(['TIKTOK SHOP SHIPPING DOCUMENT', `PACKAGE: ${packageId}`]);
    }
    const base = this.resolveBaseUrl(config);
    const auth = this.resolveAuth(config);
    const path = `/fulfillment/202309/packages/${encodeURIComponent(packageId)}/shipping_documents`;
    const url = this.buildSignedUrl(base, path, auth, {
      document_type: 'SHIPPING_LABEL',
      document_size: 'A6',
    });
    const { data } = await fetchJsonWithTimeout(
      url,
      {
        method: 'GET',
        headers: { 'x-tts-access-token': auth.accessToken, Accept: 'application/json' },
      },
      12_000,
      TIKTOK_ALLOWED_HOSTS,
    );
    const docUrl = String(data?.data?.doc_url ?? '').trim();
    if (!docUrl) return null;
    const pdfBuf = await fetchBinaryWithTimeout(docUrl, { method: 'GET' }, 15_000, TIKTOK_ALLOWED_HOSTS);
    return pdfBuf.toString('base64');
  }

  async testConnection(config: ChannelAuthConfig): Promise<ConnectorTestResult> {
    const t0 = Date.now();
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return {
        ok: true,
        mode: 'SANDBOX',
        latencyMs: Date.now() - t0,
        message: `TikTok Shop sandbox ready for shop ${config.shopDomainOrAppId || 'TTS_SANDBOX'}`,
      };
    }
    const base = this.resolveBaseUrl(config);
    const auth = this.resolveAuth(config);
    const path = '/authorization/202309/shops';
    const url = this.buildSignedUrl(base, path, { appKey: auth.appKey, appSecret: auth.appSecret });
    await fetchJsonWithTimeout(
      url,
      {
        method: 'GET',
        headers: { 'x-tts-access-token': auth.accessToken, Accept: 'application/json' },
      },
      12_000,
      TIKTOK_ALLOWED_HOSTS,
    );
    return { ok: true, mode: 'LIVE', latencyMs: Date.now() - t0, message: 'Connected to TikTok Shop Open API (HMAC-SHA256 signed)' };
  }

  async pullOrders(config: ChannelAuthConfig, options?: ChannelPullOptions): Promise<CanonicalChannelOrder[]> {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      const seed = deterministicToken(`tts:${config.shopDomainOrAppId}:${options?.sinceIso ?? 'now'}`, 8);
      const tracking = `1Z999TT${seed}`;
      return [
        {
          externalOrderId: `TTS-${seed}`,
          orderRef: `TTS-${seed}`,
          platformChannel: 'TIKTOK_SEMI',
          currency: 'USD',
          shipByDeadlineAt: new Date(Date.now() + 36 * 3600_000).toISOString(),
          carrier: 'USPS',
          trackingNo: tracking,
          platformLabelPdfBase64: buildMinimalPdfBase64([
            'TIKTOK SHOP SEMI-MANAGED LABEL',
            `ORDER: TTS-${seed}`,
            `TRACKING: ${tracking}`,
            'SHIP TO: LOS ANGELES, CA 90001 US',
          ]),
          recipient: {
            name: 'Chloe Park',
            phone: '+1-310-555-0194',
            address1: '8800 Sunset Blvd',
            city: 'Los Angeles',
            province: 'CA',
            zip: '90069',
            country: 'US',
          },
          lines: [{ channelSku: 'TTS-SKU-001', title: 'TikTok Viral Gadget', quantity: 2, unitPrice: 24.5 }],
        },
      ];
    }

    const base = this.resolveBaseUrl(config);
    const auth = this.resolveAuth(config);
    const path = '/order/202309/orders/search';
    const rawBody = JSON.stringify({
      order_status: 'AWAITING_SHIPMENT',
      ...(options?.sinceIso
        ? { create_time_ge: Math.floor(new Date(options.sinceIso).getTime() / 1000) }
        : {}),
    });
    const url = this.buildSignedUrl(
      base,
      path,
      auth,
      { page_size: Math.min(options?.limit ?? 50, 100) },
      rawBody,
    );
    const { data } = await fetchJsonWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'x-tts-access-token': auth.accessToken,
          'Content-Type': 'application/json',
        },
        body: rawBody,
      },
      12_000,
      TIKTOK_ALLOWED_HOSTS,
    );
    const orders: any[] = Array.isArray(data?.data?.orders) ? data.data.orders : [];
    const mapped: CanonicalChannelOrder[] = [];
    for (const o of orders) {
      let platformLabelPdfBase64: string | null = null;
      const pkgId = o.packages?.[0]?.id ? String(o.packages[0].id) : null;
      if (pkgId && o.shipping_type === 'TIKTOK') {
        try {
          platformLabelPdfBase64 = await this.getPackageShippingDocument(config, pkgId);
        } catch {
          platformLabelPdfBase64 = null;
        }
      }
      mapped.push({
        externalOrderId: String(o.id),
        orderRef: String(o.id),
        platformChannel: 'TIKTOK_SEMI',
        currency: String(o.payment?.currency ?? 'USD'),
        shipByDeadlineAt: o.rts_sla_time ? new Date(Number(o.rts_sla_time) * 1000).toISOString() : null,
        carrier: o.shipping_provider ?? null,
        trackingNo: o.tracking_number ?? null,
        platformLabelPdfBase64,
        recipient: {
          name: String(o.recipient_address?.name ?? 'TikTok Buyer'),
          phone: o.recipient_address?.phone_number ?? undefined,
          address1: String(o.recipient_address?.address_line1 ?? ''),
          address2: o.recipient_address?.address_line2 ?? undefined,
          city: String(o.recipient_address?.district_info?.[2]?.address_name ?? ''),
          province: String(o.recipient_address?.district_info?.[1]?.address_name ?? ''),
          zip: String(o.recipient_address?.postal_code ?? ''),
          country: String(o.recipient_address?.region_code ?? 'US'),
        },
        lines: Array.isArray(o.line_items)
          ? o.line_items.map((it: any) => ({
              channelSku: String(it.seller_sku ?? it.sku_id ?? ''),
              title: String(it.product_name ?? 'Item'),
              quantity: Number(it.quantity ?? 1),
              unitPrice: it.sale_price != null ? Number(it.sale_price) : undefined,
            }))
          : [],
      });
    }
    return mapped;
  }

  async pushFulfillment(config: ChannelAuthConfig, payload: ChannelFulfillmentPush) {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return {
        accepted: true,
        mode: 'SANDBOX' as const,
        externalRef: `TTS-SHIP-${deterministicToken(payload.externalOrderId + payload.trackingNo, 8)}`,
        message: 'TikTok Shop shipPackage simulated in sandbox mode',
      };
    }
    const base = this.resolveBaseUrl(config);
    const auth = this.resolveAuth(config);
    const path = `/fulfillment/202309/orders/${encodeURIComponent(payload.externalOrderId)}/packages`;
    const packages =
      Array.isArray(payload.packages) && payload.packages.length > 0
        ? payload.packages
        : [{ trackingNo: payload.trackingNo, carrier: payload.carrier }];
    for (const pkg of packages) {
      const rawBody = JSON.stringify({
        tracking_number: pkg.trackingNo,
        shipping_provider_name: pkg.carrier || payload.carrier,
      });
      const url = this.buildSignedUrl(base, path, auth, {}, rawBody);
      await fetchJsonWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'x-tts-access-token': auth.accessToken, 'Content-Type': 'application/json' },
          body: rawBody,
        },
        12_000,
        TIKTOK_ALLOWED_HOSTS,
      );
    }
    return { accepted: true, mode: 'LIVE' as const, externalRef: payload.externalOrderId };
  }

  async pushInventory(config: ChannelAuthConfig, updates: ChannelInventoryUpdate[]) {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return { updated: updates.length, mode: 'SANDBOX' as const, message: `Simulated TikTok stock sync (${updates.length} SKUs)` };
    }
    const base = this.resolveBaseUrl(config);
    const auth = this.resolveAuth(config);
    const path = '/product/202309/products/inventory/update';
    const rawBody = JSON.stringify({
      skus: updates.map((u) => ({
        seller_sku: u.channelSku,
        inventory: [{ quantity: Math.max(0, Math.floor(u.availableQty)), warehouse_id: u.warehouseCode }],
      })),
    });
    const url = this.buildSignedUrl(base, path, auth, {}, rawBody);
    await fetchJsonWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'x-tts-access-token': auth.accessToken, 'Content-Type': 'application/json' },
        body: rawBody,
      },
      12_000,
      TIKTOK_ALLOWED_HOSTS,
    );
    return { updated: updates.length, mode: 'LIVE' as const };
  }

  verifyWebhook(rawBody: string | Buffer, signature: string, secret: string): WebhookVerificationResult {
    const valid = verifyHmacSha256(rawBody, signature, secret, 'hex');
    return { valid, ...(valid ? {} : { reason: 'TikTok HMAC-SHA256 mismatch' }) };
  }
}
