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

const TEMU_ALLOWED_HOSTS = ['kuajingmaihuo.com', 'openapi-b-us.temu.com', 'openapi-b-eu.temu.com', 'openapi-b-global.temu.com'];

export class TemuConnector implements ChannelConnector {
  readonly manifest: ConnectorManifest = {
    id: 'TEMU',
    kind: 'CHANNEL',
    name: 'Temu Semi-Managed Open API',
    nameZh: 'Temu 半托管开放平台',
    region: 'US / EU / Global',
    capabilities: ['PULL_ORDERS', 'PUSH_FULFILLMENT', 'PUSH_INVENTORY', 'PLATFORM_LABEL_SYNC'],
    authFields: [
      { key: 'shopDomainOrAppId', label: 'App Key / Mall ID', labelZh: 'App Key / 店铺 ID', required: true, placeholder: 'TEMU_US_MALL_01' },
      { key: 'accessToken', label: 'Access Token (or sandbox:demo)', labelZh: '访问令牌（沙箱填 sandbox:demo）', required: true, secret: true },
      { key: 'region', label: 'Region (US / EU / GLOBAL)', labelZh: '站点（US / EU / GLOBAL）', required: false, placeholder: 'US' },
    ],
    sandboxHint: 'Use accessToken "sandbox:temu-demo" for deterministic Temu semi-managed order + label simulation.',
  };

  private resolveEndpoint(config: ChannelAuthConfig): string {
    if (config.baseUrl) {
      assertSafeExternalUrl(config.baseUrl, TEMU_ALLOWED_HOSTS);
      return config.baseUrl.replace(/\/+$/, '');
    }
    const r = (config.region || 'US').toUpperCase();
    if (r === 'EU') return 'https://openapi-b-eu.temu.com/openapi/router';
    if (r === 'GLOBAL') return 'https://openapi-b-global.temu.com/openapi/router';
    return 'https://openapi-b-us.temu.com/openapi/router';
  }

  async testConnection(config: ChannelAuthConfig): Promise<ConnectorTestResult> {
    const t0 = Date.now();
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return {
        ok: true,
        mode: 'SANDBOX',
        latencyMs: Date.now() - t0,
        message: `Temu semi-managed sandbox ready for mall ${config.shopDomainOrAppId || 'TEMU_SANDBOX'}`,
      };
    }
    const endpoint = this.resolveEndpoint(config);
    await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'bg.open.accesstoken.info.get',
          app_key: config.shopDomainOrAppId,
          access_token: config.accessToken,
          timestamp: Math.floor(Date.now() / 1000),
        }),
      },
      12_000,
      TEMU_ALLOWED_HOSTS,
    );
    return { ok: true, mode: 'LIVE', latencyMs: Date.now() - t0, message: 'Connected to Temu Open API router' };
  }

  async pullOrders(config: ChannelAuthConfig, options?: ChannelPullOptions): Promise<CanonicalChannelOrder[]> {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      const seed = deterministicToken(`temu:${config.shopDomainOrAppId}:${options?.sinceIso ?? 'now'}`, 8);
      const tracking = `GOFO${seed}99`;
      return [
        {
          externalOrderId: `PO-211-${seed}`,
          orderRef: `PO-211-${seed}`,
          platformChannel: 'TEMU_SEMI',
          currency: 'USD',
          shipByDeadlineAt: new Date(Date.now() + 48 * 3600_000).toISOString(),
          carrier: 'GOFO',
          trackingNo: tracking,
          platformLabelPdfBase64: buildMinimalPdfBase64([
            'TEMU SEMI-MANAGED SHIPPING LABEL',
            `PO: PO-211-${seed}`,
            `TRACKING: ${tracking}`,
            'DEST: CHICAGO, IL 60601 US',
          ]),
          recipient: {
            name: 'Marcus Chen',
            phone: '+1-312-555-0181',
            address1: '233 S Wacker Dr',
            city: 'Chicago',
            province: 'IL',
            zip: '60606',
            country: 'US',
          },
          lines: [{ channelSku: 'TEMU-SKU-001', title: 'Temu Home Organizer', quantity: 1, unitPrice: 19.9 }],
        },
      ];
    }

    const endpoint = this.resolveEndpoint(config);
    const { data } = await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'bg.order.list.v2.get',
          app_key: config.shopDomainOrAppId,
          access_token: config.accessToken,
          pageNumber: 1,
          pageSize: Math.min(options?.limit ?? 50, 100),
          parentOrderStatus: 2, // UNSHIPPED
        }),
      },
      12_000,
      TEMU_ALLOWED_HOSTS,
    );
    const list: any[] = Array.isArray(data?.result?.pageItems) ? data.result.pageItems : [];
    return list.map((item) => {
      const po = item.parentOrderMap ?? item;
      return {
        externalOrderId: String(po.parentOrderSn),
        orderRef: String(po.parentOrderSn),
        platformChannel: 'TEMU_SEMI',
        currency: 'USD',
        shipByDeadlineAt: po.expectShipLatestTime
          ? new Date(Number(po.expectShipLatestTime) * 1000).toISOString()
          : null,
        recipient: {
          name: String(po.receiptName ?? 'Temu Buyer'),
          phone: po.mobile ?? undefined,
          address1: String(po.addressLine1 ?? ''),
          address2: po.addressLine2 ?? undefined,
          city: String(po.regionName3 ?? ''),
          province: String(po.regionName2 ?? ''),
          zip: String(po.postCode ?? ''),
          country: String(po.regionCode1 ?? 'US'),
        },
        lines: Array.isArray(item.orderList)
          ? item.orderList.map((ol: any) => ({
              channelSku: String(ol.extCode ?? ol.skuId ?? ''),
              title: String(ol.goodsName ?? 'Item'),
              quantity: Number(ol.quantity ?? 1),
            }))
          : [],
      };
    });
  }

  async pushFulfillment(config: ChannelAuthConfig, payload: ChannelFulfillmentPush) {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return {
        accepted: true,
        mode: 'SANDBOX' as const,
        externalRef: `TEMU-SHIP-${deterministicToken(payload.externalOrderId + payload.trackingNo, 8)}`,
        message: 'Temu bg.logistics.shipment.v2.confirm simulated in sandbox mode',
      };
    }
    const endpoint = this.resolveEndpoint(config);
    await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'bg.logistics.shipment.v2.confirm',
          app_key: config.shopDomainOrAppId,
          access_token: config.accessToken,
          sendRequestList: [
            {
              carrierName: payload.carrier,
              trackingNumber: payload.trackingNo,
              orderSendInfoList: [{ parentOrderSn: payload.externalOrderId }],
            },
          ],
        }),
      },
      12_000,
      TEMU_ALLOWED_HOSTS,
    );
    return { accepted: true, mode: 'LIVE' as const, externalRef: payload.externalOrderId };
  }

  async pushInventory(config: ChannelAuthConfig, updates: ChannelInventoryUpdate[]) {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return { updated: updates.length, mode: 'SANDBOX' as const, message: `Simulated Temu stock update (${updates.length} SKUs)` };
    }
    const endpoint = this.resolveEndpoint(config);
    await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'bg.local.goods.stock.edit',
          app_key: config.shopDomainOrAppId,
          access_token: config.accessToken,
          skuStockChangeList: updates.map((u) => ({
            extCode: u.channelSku,
            stockTarget: Math.max(0, Math.floor(u.availableQty)),
          })),
        }),
      },
      12_000,
      TEMU_ALLOWED_HOSTS,
    );
    return { updated: updates.length, mode: 'LIVE' as const };
  }

  verifyWebhook(rawBody: string | Buffer, signature: string, secret: string): WebhookVerificationResult {
    const valid = verifyHmacSha256(rawBody, signature, secret, 'hex');
    return { valid, ...(valid ? {} : { reason: 'Temu HMAC-SHA256 mismatch' }) };
  }
}
