import {
  assertSafeExternalUrl,
  buildMinimalPdfBase64,
  deterministicToken,
  fetchJsonWithTimeout,
  isSandboxMode,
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

const TIKTOK_ALLOWED_HOSTS = ['tiktokglobalshop.com', 'open-api.tiktokglobalshop.com', 'open-api-sandbox.tiktokglobalshop.com'];

export class TikTokShopConnector implements ChannelConnector {
  readonly manifest: ConnectorManifest = {
    id: 'TIKTOK_SHOP',
    kind: 'CHANNEL',
    name: 'TikTok Shop (Semi-Managed & Local)',
    nameZh: 'TikTok Shop（半托管 / 本土店）',
    region: 'US / UK / SEA',
    capabilities: ['PULL_ORDERS', 'PUSH_FULFILLMENT', 'PUSH_INVENTORY', 'PLATFORM_LABEL_SYNC', 'WEBHOOK_HMAC'],
    authFields: [
      { key: 'shopDomainOrAppId', label: 'Shop Cipher / App Key', labelZh: '店铺 Cipher / App Key', required: true, placeholder: 'TTS_US_SHOP_001' },
      { key: 'accessToken', label: 'Access Token (or sandbox:demo)', labelZh: '访问令牌（沙箱填 sandbox:demo）', required: true, secret: true },
      { key: 'webhookSecret', label: 'App Secret (Webhook HMAC)', labelZh: 'App Secret（Webhook 验签）', required: false, secret: true },
    ],
    sandboxHint: 'Use accessToken "sandbox:tts-demo" to pull sample 48h SLA semi-managed orders with PDF labels.',
  };

  private resolveBaseUrl(config: ChannelAuthConfig): string {
    const url = (config.baseUrl || 'https://open-api.tiktokglobalshop.com').replace(/\/+$/, '');
    assertSafeExternalUrl(url, TIKTOK_ALLOWED_HOSTS);
    return url;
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
    await fetchJsonWithTimeout(
      `${base}/authorization/202309/shops`,
      {
        method: 'GET',
        headers: { 'x-tts-access-token': config.accessToken, Accept: 'application/json' },
      },
      12_000,
      TIKTOK_ALLOWED_HOSTS,
    );
    return { ok: true, mode: 'LIVE', latencyMs: Date.now() - t0, message: 'Connected to TikTok Shop Open API' };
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
    const { data } = await fetchJsonWithTimeout(
      `${base}/order/202309/orders/search?page_size=${Math.min(options?.limit ?? 50, 100)}`,
      {
        method: 'POST',
        headers: {
          'x-tts-access-token': config.accessToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ order_status: 'AWAITING_SHIPMENT' }),
      },
      12_000,
      TIKTOK_ALLOWED_HOSTS,
    );
    const orders: any[] = Array.isArray(data?.data?.orders) ? data.data.orders : [];
    return orders.map((o) => ({
      externalOrderId: String(o.id),
      orderRef: String(o.id),
      platformChannel: 'TIKTOK_SEMI',
      currency: String(o.payment?.currency ?? 'USD'),
      shipByDeadlineAt: o.rts_sla_time ? new Date(Number(o.rts_sla_time) * 1000).toISOString() : null,
      carrier: o.shipping_provider ?? null,
      trackingNo: o.tracking_number ?? null,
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
    }));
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
    await fetchJsonWithTimeout(
      `${base}/fulfillment/202309/orders/${encodeURIComponent(payload.externalOrderId)}/packages`,
      {
        method: 'POST',
        headers: { 'x-tts-access-token': config.accessToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tracking_number: payload.trackingNo, shipping_provider_name: payload.carrier }),
      },
      12_000,
      TIKTOK_ALLOWED_HOSTS,
    );
    return { accepted: true, mode: 'LIVE' as const, externalRef: payload.externalOrderId };
  }

  async pushInventory(config: ChannelAuthConfig, updates: ChannelInventoryUpdate[]) {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return { updated: updates.length, mode: 'SANDBOX' as const, message: `Simulated TikTok stock sync (${updates.length} SKUs)` };
    }
    const base = this.resolveBaseUrl(config);
    await fetchJsonWithTimeout(
      `${base}/product/202309/products/inventory/update`,
      {
        method: 'POST',
        headers: { 'x-tts-access-token': config.accessToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skus: updates.map((u) => ({
            seller_sku: u.channelSku,
            inventory: [{ quantity: Math.max(0, Math.floor(u.availableQty)), warehouse_id: u.warehouseCode }],
          })),
        }),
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
