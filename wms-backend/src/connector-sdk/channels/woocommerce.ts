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
    capabilities: [
      'PULL_ORDERS',
      'PAGINATED_SYNC',
      'PUSH_FULFILLMENT',
      'SHIPMENT_TRACKING_PLUGIN',
      'PUSH_INVENTORY',
      'VARIATION_SKU_SYNC',
      'WEBHOOK_HMAC',
    ],
    capabilityMatrix: {
      protocolVersion: 'WooCommerce REST v3 + Shipment Tracking',
      authType: 'BASIC_REST',
      liveProtocolImplemented: true,
      liveCredentialVerified: false,
      sandboxSupported: true,
      webhooksSupported: true,
      multiParcelSupported: true,
      platformLabelSupported: false,
    },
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
    const maxLimit = Math.max(1, Math.min(options?.limit ?? 200, 500));
    const perPage = Math.min(100, maxLimit);
    const allOrders: any[] = [];

    // PRD-405: Cursor/page pagination past WooCommerce's 100-item per_page ceiling
    for (let page = 1; page <= 10 && allOrders.length < maxLimit; page++) {
      const params = new URLSearchParams({
        status: 'processing',
        per_page: String(perPage),
        page: String(page),
      });
      if (options?.sinceIso) params.set('after', options.sinceIso);
      const { data, headers } = await fetchJsonWithTimeout(`${base}/orders?${params.toString()}`, {
        method: 'GET',
        headers: { Authorization: this.authHeader(config), Accept: 'application/json' },
      });
      const batch: any[] = Array.isArray(data) ? data : [];
      allOrders.push(...batch);
      const totalPages = Number(headers.get('x-wp-totalpages') ?? 0);
      if (batch.length === 0) break;
      if (totalPages > 0) {
        if (page >= totalPages) break;
      } else if (batch.length < perPage) {
        break;
      }
    }

    return allOrders.slice(0, maxLimit).map((o) => ({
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
            channelSku: String(it.sku ?? it.variation_id ?? it.product_id ?? ''),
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
        message: 'WooCommerce order completion + Shipment Tracking plugin metadata simulated in sandbox mode',
      };
    }
    const base = this.resolveBaseUrl(config);
    const packages =
      Array.isArray(payload.packages) && payload.packages.length > 0
        ? payload.packages
        : [{ trackingNo: payload.trackingNo, carrier: payload.carrier }];
    const dateShippedUnix = String(
      Math.floor(new Date(payload.shippedAtIso ?? Date.now()).getTime() / 1000),
    );
    // Standard WooCommerce Shipment Tracking plugin format (_wc_shipment_tracking_items)
    const shipmentTrackingItems = packages.map((pkg, idx) => ({
      tracking_provider: pkg.carrier || payload.carrier,
      custom_tracking_provider: '',
      custom_tracking_link: '',
      tracking_number: pkg.trackingNo,
      date_shipped: dateShippedUnix,
      tracking_id: deterministicToken(`${payload.externalOrderId}:${pkg.trackingNo}:${idx}`, 16).toLowerCase(),
    }));

    await fetchJsonWithTimeout(`${base}/orders/${encodeURIComponent(payload.externalOrderId)}`, {
      method: 'PUT',
      headers: { Authorization: this.authHeader(config), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: 'completed',
        meta_data: [
          { key: '_wc_shipment_tracking_items', value: shipmentTrackingItems },
          { key: '_cherry_wms_carrier', value: payload.carrier },
          { key: '_cherry_wms_tracking_no', value: packages.map((p) => p.trackingNo).join(',') },
        ],
      }),
    });
    return { accepted: true, mode: 'LIVE' as const, externalRef: payload.externalOrderId };
  }

  async pushInventory(config: ChannelAuthConfig, updates: ChannelInventoryUpdate[]) {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return { updated: updates.length, mode: 'SANDBOX' as const, message: `Simulated WooCommerce stock push (${updates.length} SKUs)` };
    }
    if (updates.length === 0) return { updated: 0, mode: 'LIVE' as const };
    const base = this.resolveBaseUrl(config);
    const headers = { Authorization: this.authHeader(config), Accept: 'application/json', 'Content-Type': 'application/json' };

    // PRD-405: Batch SKU lookup (eliminates N+1) + supports both simple & variation SKUs
    const qtyBySku = new Map<string, number>();
    for (const u of updates) {
      qtyBySku.set(u.channelSku.trim(), Math.max(0, Math.floor(u.availableQty)));
    }
    const allSkus = [...qtyBySku.keys()];
    const simpleBatchUpdates: Array<{ id: number; manage_stock: boolean; stock_quantity: number }> = [];
    const variationUpdates: Array<{ parentId: number; id: number; stock_quantity: number }> = [];

    for (let i = 0; i < allSkus.length; i += 50) {
      const chunk = allSkus.slice(i, i + 50);
      const { data } = await fetchJsonWithTimeout(
        `${base}/products?sku=${encodeURIComponent(chunk.join(','))}&per_page=100`,
        { method: 'GET', headers },
      );
      const products: any[] = Array.isArray(data) ? data : [];
      for (const prod of products) {
        const sku = String(prod?.sku ?? '').trim();
        if (!prod?.id || !qtyBySku.has(sku)) continue;
        const stock_quantity = qtyBySku.get(sku)!;
        if (prod.type === 'variation' && prod.parent_id) {
          variationUpdates.push({
            parentId: Number(prod.parent_id),
            id: Number(prod.id),
            stock_quantity,
          });
        } else {
          simpleBatchUpdates.push({
            id: Number(prod.id),
            manage_stock: true,
            stock_quantity,
          });
        }
      }
    }

    let updated = 0;
    for (let i = 0; i < simpleBatchUpdates.length; i += 50) {
      const slice = simpleBatchUpdates.slice(i, i + 50);
      await fetchJsonWithTimeout(`${base}/products/batch`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ update: slice }),
      });
      updated += slice.length;
    }

    for (const v of variationUpdates) {
      await fetchJsonWithTimeout(`${base}/products/${v.parentId}/variations/${v.id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ manage_stock: true, stock_quantity: v.stock_quantity }),
      });
      updated += 1;
    }

    return { updated, mode: 'LIVE' as const };
  }

  verifyWebhook(rawBody: string | Buffer, signature: string, secret: string): WebhookVerificationResult {
    const valid = verifyHmacSha256(rawBody, signature, secret, 'base64');
    return { valid, ...(valid ? {} : { reason: 'WooCommerce base64 HMAC-SHA256 mismatch' }) };
  }
}
