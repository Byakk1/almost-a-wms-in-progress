import {
  assertSafeExternalUrl,
  buildMinimalPdfBase64,
  deterministicToken,
  fetchBinaryWithTimeout,
  fetchJsonWithTimeout,
  isSandboxMode,
  signTemuRequest,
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

const TEMU_ALLOWED_HOSTS = [
  'kuajingmaihuo.com',
  'openapi-b-us.temu.com',
  'openapi-b-eu.temu.com',
  'openapi-b-global.temu.com',
  'kwcdn.com',
];

export class TemuConnector implements ChannelConnector {
  readonly manifest: ConnectorManifest = {
    id: 'TEMU',
    kind: 'CHANNEL',
    name: 'Temu Semi-Managed Open API',
    nameZh: 'Temu 半托管开放平台',
    region: 'US / EU / Global',
    capabilities: [
      'PULL_ORDERS',
      'PUSH_FULFILLMENT',
      'PUSH_INVENTORY',
      'PLATFORM_LABEL_SYNC',
      'WEBHOOK_HMAC',
      'MD5_CANONICAL_SIGN',
    ],
    capabilityMatrix: {
      protocolVersion: 'Temu Open Router v2 (MD5 Upper-Hex Signed)',
      authType: 'MD5_SIGN',
      liveProtocolImplemented: true,
      liveCredentialVerified: false,
      sandboxSupported: true,
      webhooksSupported: true,
      multiParcelSupported: true,
      platformLabelSupported: true,
    },
    authFields: [
      { key: 'shopDomainOrAppId', label: 'App Key / Mall ID', labelZh: 'App Key / 店铺 ID', required: true, placeholder: 'TEMU_US_MALL_01' },
      { key: 'accessToken', label: 'Access Token or JSON {accessToken,appKey,appSecret}', labelZh: '访问令牌或 JSON 凭证（沙箱填 sandbox:demo）', required: true, secret: true },
      { key: 'webhookSecret', label: 'App Secret (MD5 Request Sign & Webhook Secret)', labelZh: 'App Secret（MD5 请求签名与回调验签）', required: true, secret: true },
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

  private resolveAuth(config: ChannelAuthConfig): {
    appKey: string;
    accessToken: string;
    appSecret: string;
  } {
    const parsed = tryParseJsonRecord(config.accessToken);
    return {
      appKey: String(parsed?.appKey ?? parsed?.app_key ?? config.appKey ?? config.shopDomainOrAppId ?? ''),
      accessToken: String(parsed?.accessToken ?? parsed?.access_token ?? config.accessToken ?? ''),
      appSecret: String(parsed?.appSecret ?? parsed?.app_secret ?? config.appSecret ?? config.webhookSecret ?? ''),
    };
  }

  /**
   * Builds a Temu Open API router payload signed with mandatory MD5 upper-hex `sign` + `timestamp`.
   */
  private buildSignedPayload(
    config: ChannelAuthConfig,
    type: string,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    const auth = this.resolveAuth(config);
    const payload: Record<string, unknown> = {
      type,
      app_key: auth.appKey,
      access_token: auth.accessToken,
      timestamp: Math.floor(Date.now() / 1000),
      data_type: 'JSON',
      ...extra,
    };
    payload.sign = signTemuRequest({ appSecret: auth.appSecret, payload });
    return payload;
  }

  async fetchShippingLabelPdf(config: ChannelAuthConfig, packageSn: string): Promise<string | null> {
    if (isSandboxMode(config.accessToken, config.sandbox)) {
      return buildMinimalPdfBase64(['TEMU SEMI-MANAGED LABEL', `PACKAGE: ${packageSn}`]);
    }
    const endpoint = this.resolveEndpoint(config);
    const body = this.buildSignedPayload(config, 'bg.logistics.shipment.document.get', {
      documentType: 'SHIPPING_LABEL',
      packageSnList: [packageSn],
    });
    const { data } = await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      12_000,
      TEMU_ALLOWED_HOSTS,
    );
    const docUrl = String(data?.result?.shippingLabelUrl ?? data?.result?.url ?? '').trim();
    if (!docUrl) return null;
    const pdfBuf = await fetchBinaryWithTimeout(docUrl, { method: 'GET' }, 15_000, TEMU_ALLOWED_HOSTS);
    return pdfBuf.toString('base64');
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
    const body = this.buildSignedPayload(config, 'bg.open.accesstoken.info.get');
    await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      12_000,
      TEMU_ALLOWED_HOSTS,
    );
    return { ok: true, mode: 'LIVE', latencyMs: Date.now() - t0, message: 'Connected to Temu Open API router (MD5 signed)' };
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
    const body = this.buildSignedPayload(config, 'bg.order.list.v2.get', {
      pageNumber: 1,
      pageSize: Math.min(options?.limit ?? 50, 100),
      parentOrderStatus: 2, // UNSHIPPED
      ...(options?.sinceIso
        ? { updateAtStart: Math.floor(new Date(options.sinceIso).getTime() / 1000) }
        : {}),
    });
    const { data } = await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      12_000,
      TEMU_ALLOWED_HOSTS,
    );
    const list: any[] = Array.isArray(data?.result?.pageItems) ? data.result.pageItems : [];
    const results: CanonicalChannelOrder[] = [];
    for (const item of list) {
      const po = item.parentOrderMap ?? item;
      let platformLabelPdfBase64: string | null = null;
      if (po.packageSn) {
        try {
          platformLabelPdfBase64 = await this.fetchShippingLabelPdf(config, String(po.packageSn));
        } catch {
          platformLabelPdfBase64 = null;
        }
      }
      results.push({
        externalOrderId: String(po.parentOrderSn),
        orderRef: String(po.parentOrderSn),
        platformChannel: 'TEMU_SEMI',
        currency: 'USD',
        shipByDeadlineAt: po.expectShipLatestTime
          ? new Date(Number(po.expectShipLatestTime) * 1000).toISOString()
          : null,
        carrier: po.carrierName ?? null,
        trackingNo: po.trackingNumber ?? null,
        platformLabelPdfBase64,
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
      });
    }
    return results;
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
    const packages =
      Array.isArray(payload.packages) && payload.packages.length > 0
        ? payload.packages
        : [{ trackingNo: payload.trackingNo, carrier: payload.carrier }];
    const body = this.buildSignedPayload(config, 'bg.logistics.shipment.v2.confirm', {
      sendRequestList: packages.map((pkg) => ({
        carrierName: pkg.carrier || payload.carrier,
        trackingNumber: pkg.trackingNo,
        orderSendInfoList: [{ parentOrderSn: payload.externalOrderId }],
      })),
    });
    await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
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
    const body = this.buildSignedPayload(config, 'bg.local.goods.stock.edit', {
      skuStockChangeList: updates.map((u) => ({
        extCode: u.channelSku,
        stockTarget: Math.max(0, Math.floor(u.availableQty)),
      })),
    });
    await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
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
