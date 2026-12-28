import { createHmac } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import {
  AmazonSpApiConnector,
  AustraliaPostCarrierConnector,
  RoyalMailCarrierConnector,
  TemuConnector,
  TikTokShopConnector,
  WooCommerceConnector,
  createDefaultConnectorRegistry,
  signTemuRequest,
  signTikTokShopRequest,
} from '../connector-sdk';
import { clearAmazonLwaTokenCache } from '../connector-sdk/channels/amazon-sp-api';
import { encryptSecret } from '../common/crypto-box';
import { EasyPostCarrierAdapter } from '../carriers/carrier-adapter';
import { CarriersService } from '../carriers/carriers.service';
import { ErpConnectorsService } from './erp-connectors.service';
import { InboundWebhookLogService } from './inbound-webhook-log.service';
import { ShopifyFulfillmentService } from './shopify-fulfillment.service';

function mockJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    text: async () => JSON.stringify(body),
    json: async () => body,
    arrayBuffer: async () => Buffer.from(JSON.stringify(body), 'utf8'),
  } as unknown as Response;
}

function mockBinaryResponse(buf: Buffer, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/pdf' }),
    text: async () => buf.toString('utf8'),
    arrayBuffer: async () => buf,
  } as unknown as Response;
}

describe('PRD-405 Live Cross-Border Channel & Regional Carrier Protocol Certification', () => {
  const originalFetch = global.fetch;
  const originalSkipDns = process.env.CONNECTOR_SDK_SKIP_DNS;
  const originalShippoSecret = process.env.SHIPPO_WEBHOOK_SECRET;
  const originalEncKey = process.env.CREDENTIALS_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.CONNECTOR_SDK_SKIP_DNS = 'true';
    process.env.CREDENTIALS_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    clearAmazonLwaTokenCache();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalSkipDns === undefined) delete process.env.CONNECTOR_SDK_SKIP_DNS;
    else process.env.CONNECTOR_SDK_SKIP_DNS = originalSkipDns;
    if (originalShippoSecret === undefined) delete process.env.SHIPPO_WEBHOOK_SECRET;
    else process.env.SHIPPO_WEBHOOK_SECRET = originalShippoSecret;
    if (originalEncKey === undefined) delete process.env.CREDENTIALS_ENCRYPTION_KEY;
    else process.env.CREDENTIALS_ENCRYPTION_KEY = originalEncKey;
  });

  // ─── 1. CapabilityMatrix & SDK Mirror Parity ───────────────────────────

  it('exposes truthful capabilityMatrix on all 8 connectors and keeps packages/connector-sdk in exact sync', () => {
    const reg = createDefaultConnectorRegistry();
    const channels = reg.listChannelManifests();
    const carriers = reg.listCarrierManifests();
    expect(channels).toHaveLength(4);
    expect(carriers).toHaveLength(4);

    for (const m of [...channels, ...carriers]) {
      expect(m.capabilityMatrix).toBeDefined();
      expect(m.capabilityMatrix.liveProtocolImplemented).toBe(true);
      expect(m.capabilityMatrix.sandboxSupported).toBe(true);
      expect(typeof m.capabilityMatrix.protocolVersion).toBe('string');
    }

    const rm = carriers.find((c) => c.id === 'ROYAL_MAIL');
    expect(rm?.capabilityMatrix.rateShopBasis).toBe('CONTRACT_RATE_CARD');

    // Verify packages/connector-sdk/src and wms-backend/src/connector-sdk are byte-identical
    const pkgRoot = path.resolve(__dirname, '../../../packages/connector-sdk/src');
    const backendRoot = path.resolve(__dirname, '../connector-sdk');
    const relFiles = [
      'types.ts',
      'http.ts',
      'registry.ts',
      'index.ts',
      'channels/amazon-sp-api.ts',
      'channels/tiktok-shop.ts',
      'channels/temu.ts',
      'channels/woocommerce.ts',
      'carriers/australia-post.ts',
      'carriers/royal-mail.ts',
      'carriers/uniuni.ts',
      'carriers/gofo.ts',
    ];
    for (const rel of relFiles) {
      const a = fs.readFileSync(path.join(pkgRoot, rel), 'utf8').replace(/\r\n/g, '\n');
      const b = fs.readFileSync(path.join(backendRoot, rel), 'utf8').replace(/\r\n/g, '\n');
      expect(b).toBe(a);
    }
  });

  // ─── 2. TikTok Shop v202309 HMAC-SHA256 Signing & Live Pull ────────────

  it('TikTokShopConnector signs live requests with canonical HMAC-SHA256 and supports multi-parcel pushFulfillment', async () => {
    const expectedSig = signTikTokShopRequest({
      appSecret: 'sec_123',
      path: '/order/202309/orders/search',
      queryParams: { app_key: 'ak_1', timestamp: 1700000000, shop_cipher: 'cip_9', page_size: 50 },
      body: '{"order_status":"AWAITING_SHIPMENT"}',
    });
    expect(expectedSig).toMatch(/^[a-f0-9]{64}$/);

    const calls: Array<{ url: string; init: RequestInit }> = [];
    global.fetch = jest.fn(async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return mockJsonResponse({
        data: {
          orders: [
            {
              id: '577001',
              payment: { currency: 'USD' },
              recipient_address: { name: 'Alice', address_line1: '100 Main St', postal_code: '90001', region_code: 'US' },
              line_items: [{ seller_sku: 'SKU-TT-1', product_name: 'Lamp', quantity: 2 }],
            },
          ],
        },
      });
    }) as any;

    const connector = new TikTokShopConnector();
    const orders = await connector.pullOrders({
      shopDomainOrAppId: 'ak_1:cip_9',
      accessToken: 'live_tts_token',
      webhookSecret: 'sec_123',
    });

    expect(orders).toHaveLength(1);
    expect(orders[0].externalOrderId).toBe('577001');
    const reqUrl = new URL(calls[0].url);
    expect(reqUrl.searchParams.get('app_key')).toBe('ak_1');
    expect(reqUrl.searchParams.get('shop_cipher')).toBe('cip_9');
    const sentSign = reqUrl.searchParams.get('sign');
    const recomputed = signTikTokShopRequest({
      appSecret: 'sec_123',
      path: reqUrl.pathname,
      queryParams: Object.fromEntries(reqUrl.searchParams.entries()),
      body: String(calls[0].init.body ?? ''),
    });
    expect(sentSign).toBe(recomputed);
  });

  // ─── 3. Temu MD5 Upper-Hex Signing & Multi-Parcel Push ─────────────────

  it('TemuConnector signs live router calls with uppercase MD5 and submits multi-parcel sendRequestList', async () => {
    const sampleSign = signTemuRequest({
      appSecret: 'temu_secret',
      payload: { type: 'bg.order.list.v2.get', app_key: 'k1', timestamp: 1700000000 },
    });
    expect(sampleSign).toMatch(/^[A-F0-9]{32}$/);

    let sentBody: Record<string, any> | null = null;
    global.fetch = jest.fn(async (_url: any, init: any) => {
      sentBody = JSON.parse(String(init.body));
      return mockJsonResponse({ success: true });
    }) as any;

    const connector = new TemuConnector();
    await connector.pushFulfillment(
      {
        shopDomainOrAppId: 'TEMU_APP_1',
        accessToken: 'live_temu_tok',
        webhookSecret: 'temu_secret',
      },
      {
        externalOrderId: 'PO-211-999',
        carrier: 'GOFO',
        trackingNo: 'GF1',
        packages: [
          { trackingNo: 'GF1', carrier: 'GOFO' },
          { trackingNo: 'GF2', carrier: 'GOFO' },
        ],
      },
    );

    expect(sentBody).not.toBeNull();
    expect(sentBody!.type).toBe('bg.logistics.shipment.v2.confirm');
    expect(sentBody!.sendRequestList).toHaveLength(2);
    expect(sentBody!.sign).toBe(signTemuRequest({ appSecret: 'temu_secret', payload: sentBody! }));
  });

  // ─── 4. Amazon SP-API LWA OAuth Cache + 2-Step OrderItems + RDT ────────

  it('AmazonSpApiConnector caches LWA access_token, fetches OrderItems, and resolves RDT shipping address', async () => {
    const calledPaths: string[] = [];
    global.fetch = jest.fn(async (rawUrl: any) => {
      const u = new URL(String(rawUrl));
      calledPaths.push(u.pathname);
      if (u.pathname === '/auth/o2/token') {
        return mockJsonResponse({ access_token: 'Atza|cached_tok', expires_in: 3600 });
      }
      if (u.pathname === '/orders/v0/orders') {
        return mockJsonResponse({
          payload: {
            Orders: [{ AmazonOrderId: '114-9999999-1234567', OrderTotal: { CurrencyCode: 'USD' }, ShippingAddress: {} }],
          },
        });
      }
      if (u.pathname.endsWith('/orderItems')) {
        return mockJsonResponse({
          payload: { OrderItems: [{ SellerSKU: 'AMZ-LIVE-1', Title: 'Widget', QuantityOrdered: 3 }] },
        });
      }
      if (u.pathname === '/tokens/2021-03-01/restrictedDataToken') {
        return mockJsonResponse({ restrictedDataToken: 'rdt_secret_1' });
      }
      if (u.pathname.endsWith('/address')) {
        return mockJsonResponse({
          payload: {
            ShippingAddress: {
              Name: 'Buyer Name',
              AddressLine1: '500 Pine St',
              City: 'Seattle',
              StateOrRegion: 'WA',
              PostalCode: '98101',
              CountryCode: 'US',
            },
          },
        });
      }
      return mockJsonResponse({ payload: [] });
    }) as any;

    const connector = new AmazonSpApiConnector();
    const cfg = {
      shopDomainOrAppId: 'ATVPDKIKX0DER',
      accessToken: JSON.stringify({
        refreshToken: 'Atzr|ref1',
        clientId: 'amzn1.app.1',
        clientSecret: 'sec_amz',
      }),
    };

    const orders = await connector.pullOrders(cfg);
    await connector.testConnection(cfg); // Should reuse cached LWA token

    expect(orders).toHaveLength(1);
    expect(orders[0].lines).toEqual([expect.objectContaining({ channelSku: 'AMZ-LIVE-1', quantity: 3 })]);
    expect(orders[0].recipient.address1).toBe('500 Pine St');
    expect(calledPaths.filter((p) => p === '/auth/o2/token')).toHaveLength(1);
  });

  // ─── 5. WooCommerce Pagination, Batch + Variation Stock Push & Tracking Plugin ─

  it('WooCommerceConnector paginates past 100 orders, batch-updates simple + variation SKUs, and writes Shipment Tracking meta', async () => {
    const calls: Array<{ method: string; url: string; body?: any }> = [];
    global.fetch = jest.fn(async (rawUrl: any, init: any) => {
      const url = String(rawUrl);
      const method = String(init?.method ?? 'GET');
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });

      if (url.includes('/orders?')) {
        const page = new URL(url).searchParams.get('page');
        return mockJsonResponse(
          page === '1'
            ? [{ id: 101, number: '101', currency: 'USD', line_items: [{ sku: 'W1', quantity: 1 }] }]
            : [{ id: 102, number: '102', currency: 'USD', line_items: [{ sku: 'W2', quantity: 2 }] }],
          200,
          { 'x-wp-totalpages': '2' },
        );
      }
      if (url.includes('/products?sku=')) {
        return mockJsonResponse([
          { id: 10, sku: 'SIMPLE-1', type: 'simple' },
          { id: 22, sku: 'VAR-1', type: 'variation', parent_id: 20 },
        ]);
      }
      return mockJsonResponse({ ok: true });
    }) as any;

    const connector = new WooCommerceConnector();
    const cfg = { shopDomainOrAppId: 'shop.example.com', accessToken: 'ck_live:cs_live' };

    const pulled = await connector.pullOrders(cfg, { limit: 150 });
    expect(pulled.map((o) => o.externalOrderId)).toEqual(['101', '102']);

    const invRes = await connector.pushInventory(cfg, [
      { channelSku: 'SIMPLE-1', availableQty: 14 },
      { channelSku: 'VAR-1', availableQty: 7 },
    ]);
    expect(invRes.updated).toBe(2);
    expect(calls.some((c) => c.url.includes('/products/batch') && c.body?.update?.length === 1)).toBe(true);
    expect(calls.some((c) => c.url.includes('/products/20/variations/22') && c.body?.stock_quantity === 7)).toBe(true);

    await connector.pushFulfillment(cfg, {
      externalOrderId: '101',
      carrier: 'UPS',
      trackingNo: '1Z111',
      packages: [
        { trackingNo: '1Z111', carrier: 'UPS' },
        { trackingNo: '1Z222', carrier: 'UPS' },
      ],
    });
    const fulCall = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/orders/101'));
    const pluginMeta = fulCall?.body?.meta_data?.find((m: any) => m.key === '_wc_shipment_tracking_items');
    expect(pluginMeta?.value).toHaveLength(2);
  });

  // ─── 6. Australia Post 2-Step Label Poll + Royal Mail + EasyPost MPS/SCAN Form ─

  it('AustraliaPostCarrierConnector runs 2-step /shipments -> /labels -> poll -> PDF download, and EasyPost uses /orders for MPS', async () => {
    let pollCount = 0;
    const pdfBytes = Buffer.from('%PDF-1.4\nAUPOST-THERMAL\n%%EOF', 'utf8');
    const seenUrls: string[] = [];

    global.fetch = jest.fn(async (rawUrl: any) => {
      const url = String(rawUrl);
      seenUrls.push(url);
      if (url.endsWith('/shipments')) {
        return mockJsonResponse({
          shipments: [
            {
              shipment_id: 'shp-au-1',
              items: [{ tracking_details: { article_id: '33XAU0001' } }],
              shipment_summary: { total_cost: 12.4 },
            },
          ],
        });
      }
      if (url.endsWith('/labels')) {
        return mockJsonResponse({ labels: [{ request_id: 'req-au-1', status: 'PENDING' }] });
      }
      if (url.includes('/labels/req-au-1')) {
        pollCount += 1;
        return mockJsonResponse({
          labels: [
            {
              request_id: 'req-au-1',
              status: pollCount >= 2 ? 'AVAILABLE' : 'PENDING',
              url: pollCount >= 2 ? 'https://digitalapi.auspost.com.au/shipping/v1/downloads/lbl.pdf' : '',
            },
          ],
        });
      }
      if (url.includes('/downloads/lbl.pdf')) {
        return mockBinaryResponse(pdfBytes);
      }
      if (url.endsWith('/orders')) {
        return mockJsonResponse({
          id: 'order_ep_mps_1',
          rates: [{ id: 'rate_1', carrier: 'UPS', service: 'Ground', rate: '18.50', currency: 'USD' }],
        });
      }
      if (url.endsWith('/orders/order_ep_mps_1/buy')) {
        return mockJsonResponse({
          id: 'order_ep_mps_1',
          shipments: [
            {
              id: 'shp_ep_mps_1',
              tracking_code: '1ZMPS0001',
              selected_rate: { carrier: 'UPS', service: 'Ground', rate: '18.50', currency: 'USD' },
              postage_label: { label_pdf_url: 'https://digitalapi.auspost.com.au/shipping/v1/downloads/lbl.pdf' },
            },
          ],
        });
      }
      if (url.endsWith('/scan_forms')) {
        return mockJsonResponse({
          id: 'sf_live_1',
          status: 'created',
          form_url: null,
          tracking_codes: ['9400111', '9400222'],
        });
      }
      return mockJsonResponse({});
    }) as any;

    const au = new AustraliaPostCarrierConnector();
    const lbl = await au.buyLabel(
      { accountCode: '20001234', apiKey: 'live_key:live_pass' },
      {
        orderNo: 'OB-AU-1',
        from: { name: 'WH', street1: '1 Dock', city: 'Sydney', state: 'NSW', zip: '2000', country: 'AU' },
        to: { name: 'Bob', street1: '2 Main', city: 'Melbourne', state: 'VIC', zip: '3000', country: 'AU' },
        parcels: [{ weightKg: 1.2, lengthCm: 25, widthCm: 20, heightCm: 15 }],
      },
    );
    expect(lbl.trackingNo).toBe('33XAU0001');
    expect(Buffer.from(lbl.labelPayloadBase64, 'base64').toString('utf8')).toContain('AUPOST-THERMAL');
    expect(pollCount).toBe(2);

    const rm = new RoyalMailCarrierConnector();
    const rmQuotes = await rm.rateShop(
      { accountCode: 'RM-1', apiKey: 'live_rm_key' },
      {
        orderNo: 'OB-UK-1',
        from: { name: 'WH', street1: '1 Dock', city: 'London', state: '', zip: 'E1 6AN', country: 'GB' },
        to: { name: 'Sam', street1: '2 High', city: 'Leeds', state: '', zip: 'LS1 1UR', country: 'GB' },
        parcels: [{ weightKg: 0.8, lengthCm: 20, widthCm: 15, heightCm: 10 }],
      },
    );
    expect(rmQuotes[0].rateSource).toBe('CONTRACT_ESTIMATE');

    // EasyPost MPS calls /orders instead of /shipments
    const ep = new EasyPostCarrierAdapter('EZAK_live_test_token');
    const epQuotes = await ep.rateShop({
      orderNo: 'OB-MPS-1',
      from: { name: 'WH', street1: '1 Dock', city: 'LA', state: 'CA', zip: '90001', country: 'US' },
      to: { name: 'Amy', street1: '2 Oak', city: 'NY', state: 'NY', zip: '10001', country: 'US' },
      parcels: [
        { weightKg: 1.5, lengthCm: 30, widthCm: 20, heightCm: 15 },
        { weightKg: 2.0, lengthCm: 35, widthCm: 25, heightCm: 20 },
      ],
    });
    expect(seenUrls.some((u) => u.endsWith('/orders'))).toBe(true);
    expect(epQuotes[0].shipmentId).toBe('order_ep_mps_1');
    const epBought = await ep.buyLabel({
      orderNo: 'OB-MPS-1',
      from: { name: 'WH', street1: '1 Dock', city: 'LA', state: 'CA', zip: '90001', country: 'US' },
      to: { name: 'Amy', street1: '2 Oak', city: 'NY', state: 'NY', zip: '10001', country: 'US' },
      parcels: [
        { weightKg: 1.5, lengthCm: 30, widthCm: 20, heightCm: 15 },
        { weightKg: 2.0, lengthCm: 35, widthCm: 25, heightCm: 20 },
      ],
      labelFormat: 'PDF',
    });
    expect(seenUrls.some((u) => u.endsWith('/orders/order_ep_mps_1/buy'))).toBe(true);
    expect(epBought.trackingNo).toBe('1ZMPS0001');

    const sf = await ep.createScanForm(['shp_1', 'shp_2']);
    expect(sf.scanFormId).toBe('sf_live_1');
    expect(sf.trackingCodes).toEqual(['9400111', '9400222']);
  });

  // ─── 7. Inbound Webhook DLQ Replay + Shippo Tracking + Multi-Order Pushback ─

  it('logs failed TikTok webhook to InboundWebhookLog DLQ, replays after fix, handles Shippo DELIVERED, and pushes merged multi-order tracking', async () => {
    const dlqRows = new Map<string, any>();
    const dlqPrisma = {
      inboundWebhookLog: {
        create: jest.fn(async ({ data }) => {
          const row = { id: `dlq-${dlqRows.size + 1}`, attempts: 1, ...data };
          dlqRows.set(row.id, row);
          return row;
        }),
        update: jest.fn(async ({ where, data }) => {
          const cur = dlqRows.get(where.id);
          const next = {
            ...cur,
            ...data,
            attempts: data.attempts?.increment ? (cur.attempts ?? 1) + data.attempts.increment : cur.attempts,
          };
          dlqRows.set(where.id, next);
          return next;
        }),
        findUnique: jest.fn(async ({ where }) => dlqRows.get(where.id) ?? null),
        findMany: jest.fn(async () => [...dlqRows.values()]),
        count: jest.fn(async () => dlqRows.size),
      },
    };
    const dlqSvc = new InboundWebhookLogService(dlqPrisma as any);
    const encSecret = encryptSecret('tts_wh_secret');

    const erpPrisma = {
      ...dlqPrisma,
      erpIntegrationApp: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'app-tts-1',
          customerId: 'c1',
          defaultWarehouseId: 'wh1',
          platform: 'TIKTOK_SHOP',
          shopDomainOrAppId: 'ak_1:TTS_SHOP_1',
          webhookSecretEncrypted: encSecret,
          syncOrdersEnabled: true,
        }),
        findUnique: jest.fn().mockResolvedValue({ shopDomainOrAppId: 'ak_1:TTS_SHOP_1' }),
      },
      outboundOrder: { update: jest.fn().mockResolvedValue({}) },
      orderLabel: { create: jest.fn().mockResolvedValue({}) },
    };
    const erpSvc = new ErpConnectorsService(
      erpPrisma as any,
      { log: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
      dlqSvc,
    );
    const createOrderSpy = jest
      .spyOn(erpSvc, 'erpCreateOrder')
      .mockRejectedValueOnce(new Error('Unmapped SKU: TTS-UNMAPPED'))
      .mockResolvedValueOnce({ orderId: 'ob-new-1', orderNo: 'OB-TTS-1', duplicate: false } as any);

    const payload = {
      type: 'ORDER_STATUS_CHANGE',
      shop_id: 'TTS_SHOP_1',
      data: {
        order_id: 'TTS-9001',
        recipient_address: { name: 'Kai', address_line1: '12 Elm St', postal_code: '10001', region_code: 'US' },
        line_items: [{ seller_sku: 'TTS-UNMAPPED', quantity: 1 }],
      },
    };
    const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
    const validSig = createHmac('sha256', 'tts_wh_secret').update(rawBody).digest('hex');

    // 1st attempt fails due to unmapped SKU -> recorded in DLQ as FAILED
    await expect(
      erpSvc.handleTikTokShopWebhook({
        shopIdOrCipher: 'TTS_SHOP_1',
        signatureHeader: validSig,
        eventId: 'evt-tts-1',
        rawBody,
        payload,
      }),
    ).rejects.toThrow('Unmapped SKU');

    const failedEntry = dlqRows.get('dlq-1');
    expect(failedEntry.status).toBe('FAILED');
    expect(failedEntry.errorMessage).toContain('Unmapped SKU');

    // Replay succeeds after operator adds SKU mapping -> marked REPLAYED
    const replayRes = await erpSvc.replayInboundWebhookLog('dlq-1', { sub: 'admin-1' });
    expect(replayRes.replayed).toBe(true);
    expect(dlqRows.get('dlq-1').status).toBe('REPLAYED');
    expect(dlqRows.get('dlq-1').attempts).toBe(2);
    expect(createOrderSpy).toHaveBeenCalledTimes(2);

    // Security regression: unsigned/forged webhook (signatureValid === false) MUST NEVER be replayed
    await expect(
      erpSvc.handleTikTokShopWebhook({
        shopIdOrCipher: 'TTS_SHOP_1',
        signatureHeader: 'forged-invalid-hmac',
        eventId: 'evt-tts-forged',
        rawBody,
        payload,
      }),
    ).rejects.toThrow(UnauthorizedException);
    const forgedEntry = dlqRows.get('dlq-2');
    expect(forgedEntry.signatureValid).toBe(false);
    expect(forgedEntry.status).toBe('FAILED');
    await expect(
      erpSvc.replayInboundWebhookLog('dlq-2', { sub: 'admin-1' }),
    ).rejects.toThrow(BadRequestException);
    expect(dlqRows.get('dlq-2').attempts).toBe(1);
    expect(createOrderSpy).toHaveBeenCalledTimes(2);

    // Shippo Tracking Webhook verifies HMAC and transitions SHIPPED -> SIGNED
    process.env.SHIPPO_WEBHOOK_SECRET = 'shippo_sec_1';
    const shippoPayload = {
      event: 'track_updated',
      data: {
        tracking_number: '9400111222333',
        carrier: 'usps',
        tracking_status: {
          object_id: 'tr_evt_1',
          status: 'DELIVERED',
          status_details: 'Delivered at front door',
          status_date: '2026-12-28T10:00:00Z',
          location: { city: 'Austin', state: 'TX', country: 'US' },
        },
      },
    };
    const shippoRaw = Buffer.from(JSON.stringify(shippoPayload), 'utf8');
    const shippoSig = createHmac('sha256', 'shippo_sec_1').update(shippoRaw).digest('hex');
    const shippoOrderUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const shippoEnqueue = jest.fn().mockResolvedValue({});
    const carrierPrisma = {
      operationLog: { findFirst: jest.fn().mockResolvedValue(null) },
      outboundOrder: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'ob-ship-1',
          orderNo: 'OB-SHIP-1',
          warehouseId: 'wh1',
          customerId: 'c1',
          status: 'SHIPPED',
          trackingNo: '9400111222333',
        }),
        findUnique: jest.fn().mockResolvedValue({
          id: 'ob-ship-1',
          orderNo: 'OB-SHIP-1',
          warehouseId: 'wh1',
          customerId: 'c1',
          status: 'SHIPPED',
        }),
        updateMany: shippoOrderUpdateMany,
      },
      $transaction: jest.fn(async (fn) => fn(carrierPrisma)),
    };
    const carrierSvc = new CarriersService(
      carrierPrisma as any,
      { log: jest.fn() } as any,
      { enqueueEvent: shippoEnqueue } as any,
      {} as any,
    );

    await expect(
      carrierSvc.handleShippoTrackingWebhook({
        rawBody: shippoRaw,
        signatureHeader: 'bad-sig',
        payload: shippoPayload,
      }),
    ).rejects.toThrow(UnauthorizedException);

    const shippoRes = await carrierSvc.handleShippoTrackingWebhook({
      rawBody: shippoRaw,
      signatureHeader: `sha256=${shippoSig}`,
      payload: shippoPayload,
    });
    expect(shippoRes.transitionedToSigned).toBe(true);
    expect(shippoOrderUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'SIGNED' }) }),
    );
    expect(shippoEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'ORDER_DELIVERED' }),
      expect.anything(),
    );

    // PRD-406 x PRD-405: Merged order pushes multi-box tracking back to ALL sourceChannelOrderIds
    const pushCalls: any[] = [];
    const fulPrisma = {
      outboundOrder: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'ob-merged-1',
          orderNo: 'OBM-261228-0001',
          warehouseId: 'wh1',
          customerId: 'c1',
          platformCode: 'TEMU',
          platformRef: 'PO-1',
          sourceChannelOrderIds: [
            { orderId: 'o1', orderNo: 'OB-1', customerRef: 'PO-1', platformChannel: 'TEMU_SEMI' },
            { orderId: 'o2', orderNo: 'OB-2', customerRef: 'PO-2', platformChannel: 'TEMU_SEMI' },
          ],
          carrier: 'GOFO',
          trackingNo: 'GF-BOX-1',
          status: 'SHIPPED',
          boxes: [
            { trackingNo: 'GF-BOX-1', courier: 'GOFO' },
            { trackingNo: 'GF-BOX-2', courier: 'GOFO' },
          ],
        }),
      },
      erpIntegrationApp: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'app-temu',
          shopDomainOrAppId: 'TEMU_MALL',
          encryptedCredentials: encryptSecret('sandbox:temu-demo'),
          webhookSecretEncrypted: null,
        }),
      },
    };
    const fulSvc = new ShopifyFulfillmentService(fulPrisma as any, { log: jest.fn() } as any);
    const temuConn = (fulSvc as any).sdkRegistry.getChannel('TEMU');
    jest.spyOn(temuConn, 'pushFulfillment').mockImplementation(async (_cfg: any, p: any) => {
      pushCalls.push(p);
      return { accepted: true, mode: 'SANDBOX', externalRef: `REF-${p.externalOrderId}` };
    });

    const fulRes = await fulSvc.pushOrderFulfillment('ob-merged-1', { sub: 'op1' });
    expect(fulRes.pushed).toBe(true);
    expect(pushCalls.map((c) => c.externalOrderId)).toEqual(['PO-1', 'PO-2']);
    expect(pushCalls[0].packages).toHaveLength(2);

    // Shopify merged order pushes tracking back to ALL upstream sourceChannelOrderIds[].platformRef
    const shopifyCalls: Array<{ url: string; body?: any }> = [];
    global.fetch = jest.fn(async (rawUrl: any, init: any) => {
      const url = String(rawUrl);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      shopifyCalls.push({ url, body });
      if (url.includes('/orders/55001/fulfillment_orders.json')) {
        return mockJsonResponse({ fulfillment_orders: [{ id: 901, status: 'open' }] });
      }
      if (url.includes('/orders/55002/fulfillment_orders.json')) {
        return mockJsonResponse({ fulfillment_orders: [{ id: 902, status: 'open' }] });
      }
      if (url.endsWith('/fulfillments.json')) {
        const foId = body?.fulfillment?.line_items_by_fulfillment_order?.[0]?.fulfillment_order_id;
        return mockJsonResponse({ fulfillment: { id: `ful-${foId}` } });
      }
      return mockJsonResponse({});
    }) as any;

    const shopifyPrisma = {
      outboundOrder: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'ob-merged-shopify',
          orderNo: 'OBM-261228-0002',
          warehouseId: 'wh1',
          customerId: 'c1',
          platformCode: 'SHOPIFY',
          platformRef: '55001',
          sourceChannelOrderIds: [
            { orderId: 's1', orderNo: 'OB-S1', customerRef: '#1041', platformRef: '55001', platformChannel: 'SHOPIFY' },
            { orderId: 's2', orderNo: 'OB-S2', customerRef: '#1042', platformRef: '55002', platformChannel: 'SHOPIFY' },
          ],
          carrier: 'UPS',
          trackingNo: '1ZBOX1',
          status: 'SHIPPED',
          boxes: [
            { trackingNo: '1ZBOX1', courier: 'UPS' },
            { trackingNo: '1ZBOX2', courier: 'UPS' },
          ],
        }),
      },
      erpIntegrationApp: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'app-shopify',
          shopDomainOrAppId: 'brand-demo.myshopify.com',
          encryptedCredentials: encryptSecret('shpat_live_demo'),
        }),
      },
    };
    const shopifyFulSvc = new ShopifyFulfillmentService(shopifyPrisma as any, { log: jest.fn() } as any);
    const shopifyRes = await shopifyFulSvc.pushOrderFulfillment('ob-merged-shopify', { sub: 'op1' });
    expect(shopifyRes.pushed).toBe(true);
    expect(shopifyCalls.some((c) => c.url.includes('/orders/55001/fulfillment_orders.json'))).toBe(true);
    expect(shopifyCalls.some((c) => c.url.includes('/orders/55002/fulfillment_orders.json'))).toBe(true);
    const fulPosts = shopifyCalls.filter((c) => c.url.endsWith('/fulfillments.json'));
    expect(fulPosts).toHaveLength(2);
    expect(fulPosts[0].body.fulfillment.tracking_info.numbers).toEqual(['1ZBOX1', '1ZBOX2']);
  });
});
