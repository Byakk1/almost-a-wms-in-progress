import {
  assertSafeExternalUrl,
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

export class WooCommerceConnector implements ChannelConnector {
  readonly manifest: ConnectorManifest = {
    id: 'WOOCOMMERCE',
    kind: 'CHANNEL',
    name: 'WooCommerce REST API v3',
    nameZh: 'WooCommerce 独立站（REST v3）',
    region: 'Global',
    capabilities: ['PULL_ORDERS', 'PUSH_FULFILLMENT', 'PUSH_INVENTORY', 'WEBHOOK_HMAC'],
    authFields: [
      { key: 'shopDomainOrAppId', label: 'Store Domain (https://shop.example.com)', labelZh: '独立站域名（如 shop.example.com）', required: true, placeholder: 'shop.example.com' },
      { key: 'accessToken', label: 'Consumer Key:Secret (or sandbox:demo)', labelZh: 'ck_xxx:cs_xxx（沙箱填 sandbox:demo）', required: true, secret: true },
      { key: 'webhookSecret', label: 'Webhook Secret (X-WC-Webhook-Signature)', labelZh: 'Webhook 密钥', required: false, secret: true },
    ],
    sandboxHint: 'Use accessToken "sandbox:woo-demo" for deterministic WooCommerce v3 simulation.',
  };

  private resolveBaseUrl(config: ChannelAuthConfig): string {
    const raw = (config.baseUrl || config.shopDomainOrAppId || '').trim();
    const withProto = raw.startsWith('https://') || raw.startsWith('http://') ? raw : `https://${raw}`;
    const safe = assertSafeExternalUrl(withProto);
    return `${safe.origin}/wp-json/wc/v3`;
  }

  private authHeader(config: ChannelAuthConfig): string {
    const token = config.accessToken.includes(':')
      ? config.accessToken
      : `${config.accessToken}:${config.refreshToken ?? ''}`;
    return `Basic ${Buffer.from(token, 'utf8').toString('base64')}`;
  }

  async testConnection(config: ChannelAuthConfig): Promise<ConnectorTestResult> {
    const t0 = Date.now();
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return {
        ok: true,
        mode: 'SANDBOX',
        latencyMs: Date.now() - t0,
        message: `WooCommerce v3 sandbox ready for ${config.shopDomainOrAppId || 'demo.woo.store'}`,
      };
    }
    const base = this.resolveBaseUrl(config);
    await fetchJsonWithTimeout(`${base}/system_status`, {
      method: 'GET',
      headers: { Authorization: this.authHeader(config), Accept: 'application/json' },
    });
    return { ok: true, mode: 'LIVE', latencyMs: Date.now() - t0, message: 'Connected to WooCommerce REST v3' };
  }

  async pullOrders(config: ChannelAuthConfig, options?: ChannelPullOptions): Promise<CanonicalChannelOrder[]> {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      const seed = deterministicToken(`woo:${config.shopDomainOrAppId}:${options?.sinceIso ?? 'now'}`, 6);
      return [
        {
          externalOrderId: `WOO-${seed}`,
          orderRef: `WOO-${seed}`,
          platformChannel: 'WOOCOMMERCE',
          currency: 'USD',
          shipByDeadlineAt: new Date(Date.now() + 72 * 3600_000).toISOString(),
          recipient: {
            name: 'Elena Vance',
            email: 'elena@example.com',
            phone: '+1-512-555-0166',
            address1: '600 Congress Ave',
            city: 'Austin',
            province: 'TX',
            zip: '78701',
            country: 'US',
          },
          lines: [{ channelSku: 'WOO-SKU-100', title: 'DTC Ceramic Mug', quantity: 2, unitPrice: 18 }],
        },
      ];
    }

    const base = this.resolveBaseUrl(config);
    const params = new URLSearchParams({
      status: 'processing',
      per_page: String(Math.min(options?.limit ?? 50, 100)),
    });
    if (options?.sinceIso) params.set('after', options.sinceIso);
    const { data } = await fetchJsonWithTimeout(`${base}/orders?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: this.authHeader(config), Accept: 'application/json' },
    });
    const orders: any[] = Array.isArray(data) ? data : [];
    return orders.map((o) => ({
      externalOrderId: String(o.id),
      orderRef: `WOO-${o.number ?? o.id}`,
      platformChannel: 'WOOCOMMERCE',
      currency: String(o.currency ?? 'USD'),
      recipient: {
        name: `${o.shipping?.first_name ?? ''} ${o.shipping?.last_name ?? ''}`.trim() || 'Woo Buyer',
        email: o.billing?.email ?? undefined,
        phone: o.shipping?.phone ?? o.billing?.phone ?? undefined,
        address1: String(o.shipping?.address_1 ?? ''),
        address2: o.shipping?.address_2 ?? undefined,
        city: String(o.shipping?.city ?? ''),
        province: String(o.shipping?.state ?? ''),
        zip: String(o.shipping?.postcode ?? ''),
        country: String(o.shipping?.country ?? 'US'),
      },
      lines: Array.isArray(o.line_items)
        ? o.line_items.map((it: any) => ({
            channelSku: String(it.sku ?? it.product_id ?? ''),
            title: String(it.name ?? 'Item'),
            quantity: Number(it.quantity ?? 1),
            unitPrice: it.price != null ? Number(it.price) : undefined,
          }))
        : [],
    }));
  }

  async pushFulfillment(config: ChannelAuthConfig, payload: ChannelFulfillmentPush) {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return {
        accepted: true,
        mode: 'SANDBOX' as const,
        externalRef: `WOO-FUL-${deterministicToken(payload.externalOrderId + payload.trackingNo, 6)}`,
        message: 'WooCommerce order completion + tracking note simulated in sandbox mode',
      };
    }
    const base = this.resolveBaseUrl(config);
    await fetchJsonWithTimeout(`${base}/orders/${encodeURIComponent(payload.externalOrderId)}`, {
      method: 'PUT',
      headers: { Authorization: this.authHeader(config), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'completed',
        meta_data: [
          { key: '_cherry_wms_carrier', value: payload.carrier },
          { key: '_cherry_wms_tracking_no', value: payload.trackingNo },
        ],
      }),
    });
    return { accepted: true, mode: 'LIVE' as const, externalRef: payload.externalOrderId };
  }

  async pushInventory(config: ChannelAuthConfig, updates: ChannelInventoryUpdate[]) {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return { updated: updates.length, mode: 'SANDBOX' as const, message: `Simulated WooCommerce stock push (${updates.length} SKUs)` };
    }
    const base = this.resolveBaseUrl(config);
    let updated = 0;
    for (const u of updates) {
      const { data } = await fetchJsonWithTimeout(`${base}/products?sku=${encodeURIComponent(u.channelSku)}`, {
        method: 'GET',
        headers: { Authorization: this.authHeader(config), Accept: 'application/json' },
      });
      const product = Array.isArray(data) ? data[0] : null;
      if (product?.id) {
        await fetchJsonWithTimeout(`${base}/products/${product.id}`, {
          method: 'PUT',
          headers: { Authorization: this.authHeader(config), 'Content-Type': 'application/json' },
          body: JSON.stringify({ manage_stock: true, stock_quantity: Math.max(0, Math.floor(u.availableQty)) }),
        });
        updated += 1;
      }
    }
    return { updated, mode: 'LIVE' as const };
  }

  verifyWebhook(rawBody: string | Buffer, signature: string, secret: string): WebhookVerificationResult {
    const valid = verifyHmacSha256(rawBody, signature, secret, 'base64');
    return { valid, ...(valid ? {} : { reason: 'WooCommerce base64 HMAC-SHA256 mismatch' }) };
  }
}
