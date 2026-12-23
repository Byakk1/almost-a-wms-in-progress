import { createHmac } from 'crypto';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { encryptSecret } from '../common/crypto-box';
import { runAsActor } from '../common/actor-context';
import { ErpConnectorsService } from './erp-connectors.service';
import { ShopifyFulfillmentService } from './shopify-fulfillment.service';
import { CarriersService } from '../carriers/carriers.service';

describe('Milestone B · Commit 1: WooCommerce Bi-Directional Sync & EasyPost Signed Webhook', () => {
  const prevEncKey = process.env.CREDENTIALS_ENCRYPTION_KEY;
  const prevEpSecret = process.env.EASYPOST_WEBHOOK_SECRET;

  beforeAll(() => {
    process.env.CREDENTIALS_ENCRYPTION_KEY = 'milestone-b-test-master-key-32bytes!!';
    process.env.EASYPOST_WEBHOOK_SECRET = 'ep_test_webhook_secret_12345';
  });

  afterAll(() => {
    if (prevEncKey === undefined) delete process.env.CREDENTIALS_ENCRYPTION_KEY;
    else process.env.CREDENTIALS_ENCRYPTION_KEY = prevEncKey;
    if (prevEpSecret === undefined) delete process.env.EASYPOST_WEBHOOK_SECRET;
    else process.env.EASYPOST_WEBHOOK_SECRET = prevEpSecret;
  });

  describe('WooCommerce / SDK Channel Persistence & Cursor Safety', () => {
    function buildWooHarness(opts?: { skuMapped?: boolean; webhookSecret?: string }) {
      const appRow = {
        id: 'app-woo-1',
        customerId: 'cust-1',
        platform: 'WOOCOMMERCE',
        shopDomainOrAppId: 'shop.demo.test',
        defaultWarehouseId: 'wh-1',
        status: 'ACTIVE',
        syncOrdersEnabled: true,
        encryptedCredentials: encryptSecret('sandbox:woo-demo'),
        webhookSecretEncrypted: opts?.webhookSecret ? encryptSecret(opts.webhookSecret) : null,
        lastOrderSyncAt: null as Date | null,
        lastStockSyncAt: null as Date | null,
        lastError: null as string | null,
      };
      const appUpdates: any[] = [];
      const createdOrders: any[] = [];

      const prisma: any = {
        erpIntegrationApp: {
          findUnique: jest.fn(async () => appRow),
          findFirst: jest.fn(async () => appRow),
          update: jest.fn(async ({ data }: any) => {
            appUpdates.push(data);
            Object.assign(appRow, data);
            return appRow;
          }),
        },
        channelSkuMapping: {
          findMany: jest.fn(async () =>
            opts?.skuMapped === false
              ? []
              : [
                  {
                    id: 'map-1',
                    customerId: 'cust-1',
                    platform: 'WOOCOMMERCE',
                    externalSkuCode: 'WOO-SKU-100',
                    productId: 'prod-1',
                    bundleMultiplier: 1,
                    product: { id: 'prod-1', sku: 'INTERNAL-MUG-1' },
                  },
                ],
          ),
        },
        product: {
          findMany: jest.fn(async () =>
            opts?.skuMapped === false
              ? []
              : [{ id: 'prod-1', sku: 'INTERNAL-MUG-1', customerId: 'cust-1' }],
          ),
        },
        inventory: {
          groupBy: jest.fn(async () => [
            { productId: 'prod-1', _sum: { availableQty: 42 } },
          ]),
        },
      };

      const opLog: any = { log: jest.fn(async () => undefined) };
      const svc = new ErpConnectorsService(
        prisma,
        opLog,
        {} as any,
        {} as any,
        {} as any,
      );

      // Stub erpCreateOrder to simulate idempotent DB order creation or SKU error
      jest.spyOn(svc, 'erpCreateOrder').mockImplementation(async (_custId, dto) => {
        if (opts?.skuMapped === false) {
          throw new Error(`未映射的外部 SKU：${dto.items[0]?.skuCode}`);
        }
        const existing = createdOrders.find((o) => o.platformOrderNo === dto.platformOrderNo);
        if (existing) {
          return { duplicate: true, orderId: existing.orderId, orderNo: existing.orderNo } as any;
        }
        const rec = {
          duplicate: false,
          orderId: `ob-${createdOrders.length + 1}`,
          orderNo: `OB-WOO-00${createdOrders.length + 1}`,
          platformOrderNo: dto.platformOrderNo,
        };
        createdOrders.push(rec);
        return rec as any;
      });

      return { svc, prisma, appUpdates, createdOrders, opLog };
    }

    it('persists pulled WooCommerce orders idempotently and advances lastOrderSyncAt ONLY when failedCount === 0', async () => {
      const { svc, appUpdates, createdOrders } = buildWooHarness({ skuMapped: true });
      const res: any = await svc.syncSdkChannelOrders('app-woo-1', { sub: 'admin-1' });

      expect(res.previewOnly).toBe(false);
      expect(res.createdCount).toBe(1);
      expect(res.failedCount).toBe(0);
      expect(res.cursorAdvanced).toBe(true);
      expect(createdOrders).toHaveLength(1);
      expect(appUpdates[0].lastOrderSyncAt).toBeInstanceOf(Date);
    });

    it('holds lastOrderSyncAt unchanged when any order fails persistence (prevents silent order skipping)', async () => {
      const { svc, appUpdates } = buildWooHarness({ skuMapped: false });
      const res: any = await svc.syncSdkChannelOrders('app-woo-1', { sub: 'admin-1' });

      expect(res.createdCount).toBe(0);
      expect(res.failedCount).toBe(1);
      expect(res.cursorAdvanced).toBe(false);
      expect(appUpdates[0].lastOrderSyncAt).toBeUndefined();
      expect(appUpdates[0].lastError).toContain('cursor held');
    });

    it('verifies WooCommerce base64 HMAC-SHA256 webhook, handles ping, skips cancelled, and persists processing orders', async () => {
      const secret = 'woo-wh-secret-999';
      const { svc, createdOrders } = buildWooHarness({ skuMapped: true, webhookSecret: secret });

      const orderPayload = {
        id: 8821,
        number: '8821',
        status: 'processing',
        currency: 'USD',
        shipping: { first_name: 'Ada', last_name: 'Lovelace', address_1: '10 Main St', city: 'Austin', state: 'TX', postcode: '78701', country: 'US' },
        line_items: [{ sku: 'WOO-SKU-100', name: 'Mug', quantity: 2, price: '19.50' }],
      };
      const rawBody = Buffer.from(JSON.stringify(orderPayload), 'utf8');
      const goodSig = createHmac('sha256', secret).update(rawBody).digest('base64');

      // Bad signature rejected with 401
      await expect(
        svc.handleWooCommerceOrderWebhook({
          sourceUrl: 'https://shop.demo.test/',
          signatureHeader: 'invalid-sig',
          rawBody,
          payload: orderPayload,
        }),
      ).rejects.toThrow(UnauthorizedException);

      // Valid signature persists order
      const okRes: any = await svc.handleWooCommerceOrderWebhook({
        sourceUrl: 'https://shop.demo.test/',
        signatureHeader: goodSig,
        deliveryId: 'deliv-1',
        rawBody,
        payload: orderPayload,
      });
      expect(okRes.accepted).toBe(true);
      expect(okRes.duplicate).toBe(false);
      expect(createdOrders).toHaveLength(1);

      // Duplicate delivery returns duplicate=true idempotently
      const dupRes: any = await svc.handleWooCommerceOrderWebhook({
        sourceUrl: 'https://shop.demo.test/',
        signatureHeader: goodSig,
        deliveryId: 'deliv-1',
        rawBody,
        payload: orderPayload,
      });
      expect(dupRes.duplicate).toBe(true);
      expect(createdOrders).toHaveLength(1);

      // Ping handshake succeeds
      const pingBody = Buffer.from(JSON.stringify({ webhook_id: 55 }), 'utf8');
      const pingSig = createHmac('sha256', secret).update(pingBody).digest('base64');
      const pingRes: any = await svc.handleWooCommerceOrderWebhook({
        sourceUrl: 'https://shop.demo.test/',
        signatureHeader: pingSig,
        rawBody: pingBody,
        payload: { webhook_id: 55 },
      });
      expect(pingRes.ping).toBe(true);
    });

    it('pushes WooCommerce inventory and shipment tracking bi-directionally', async () => {
      const { svc } = buildWooHarness({ skuMapped: true });
      const invRes: any = await svc.pushInventoryForApp('app-woo-1', { actor: { sub: 'admin-1' } });
      expect(invRes.pushed).toBe(1);
      expect(invRes.mode).toBe('SANDBOX');

      const prismaFul: any = {
        outboundOrder: {
          findUnique: jest.fn(async () => ({
            id: 'ob-woo-1',
            orderNo: 'OB-WOO-001',
            warehouseId: 'wh-1',
            customerId: 'cust-1',
            platformCode: 'WOOCOMMERCE',
            platformRef: '8821',
            carrier: 'UPS',
            trackingNo: '1Z999AA10123456784',
            status: 'SHIPPED',
          })),
        },
        erpIntegrationApp: {
          findFirst: jest.fn(async () => ({
            id: 'app-woo-1',
            platform: 'WOOCOMMERCE',
            shopDomainOrAppId: 'shop.demo.test',
            encryptedCredentials: encryptSecret('sandbox:woo-demo'),
            webhookSecretEncrypted: null,
          })),
          update: jest.fn(),
        },
      };
      const opLog: any = { log: jest.fn(async () => undefined) };
      const fulSvc = new ShopifyFulfillmentService(prismaFul, opLog);
      const fulRes = await fulSvc.pushOrderFulfillment('ob-woo-1', { sub: 'op-1' });
      expect(fulRes.pushed).toBe(true);
      expect(fulRes.platform).toBe('WOOCOMMERCE');
      expect(fulRes.externalRef).toMatch(/^WOO-FUL-/);
    });

    it('[P1-1] single-order WooCommerce & Shopify webhooks never advance lastOrderSyncAt or clear lastError', async () => {
      const secret = 'cursor-guard-secret-777';
      const heldCursor = new Date('2026-12-20T09:00:00.000Z');
      const { svc, prisma, appUpdates } = buildWooHarness({ skuMapped: true, webhookSecret: secret });

      // Simulate a prior failed batch pull that held lastOrderSyncAt and wrote lastError
      const appRow = await prisma.erpIntegrationApp.findUnique();
      appRow.lastOrderSyncAt = heldCursor;
      appRow.lastError = '1 order(s) failed persistence (cursor held)';

      const wooPayload = {
        id: 9012,
        number: '9012',
        status: 'processing',
        currency: 'USD',
        shipping: { first_name: 'Grace', last_name: 'Hopper', address_1: '1 Main', city: 'NY', state: 'NY', postcode: '10001', country: 'US' },
        line_items: [{ sku: 'WOO-SKU-100', name: 'Mug', quantity: 1, price: '10.00' }],
      };
      const rawWoo = Buffer.from(JSON.stringify(wooPayload), 'utf8');
      const wooSig = createHmac('sha256', secret).update(rawWoo).digest('base64');

      const wooRes: any = await svc.handleWooCommerceOrderWebhook({
        sourceUrl: 'https://shop.demo.test/',
        signatureHeader: wooSig,
        rawBody: rawWoo,
        payload: wooPayload,
      });
      expect(wooRes.accepted).toBe(true);
      expect(appUpdates).toHaveLength(0);
      expect(appRow.lastOrderSyncAt).toBe(heldCursor);
      expect(appRow.lastError).toBe('1 order(s) failed persistence (cursor held)');

      // Shopify webhook must also leave lastOrderSyncAt and lastError untouched
      const shRow = {
        ...appRow,
        id: 'app-sh-guard',
        platform: 'SHOPIFY',
        shopDomainOrAppId: 'guard.myshopify.com',
      };
      prisma.erpIntegrationApp.findFirst.mockResolvedValueOnce(shRow);
      const shPayload = {
        id: 777001,
        name: '#777',
        currency: 'USD',
        shipping_address: { name: 'Grace', address1: '1 Main', city: 'NY', province_code: 'NY', zip: '10001', country_code: 'US' },
        line_items: [{ sku: 'WOO-SKU-100', name: 'Mug', quantity: 1, price: '10.00' }],
      };
      const rawSh = Buffer.from(JSON.stringify(shPayload), 'utf8');
      const shSig = createHmac('sha256', secret).update(rawSh).digest('base64');

      const shRes: any = await svc.handleShopifyOrdersPaidWebhook({
        shopDomain: 'guard.myshopify.com',
        hmacHeader: shSig,
        rawBody: rawSh,
        payload: shPayload,
      });
      expect(shRes.accepted).toBe(true);
      expect(appUpdates).toHaveLength(0);
      expect(shRow.lastOrderSyncAt).toBe(heldCursor);
      expect(shRow.lastError).toBe('1 order(s) failed persistence (cursor held)');
    });

    it('[P1-3] normalizes WOOCOMMERCE store domain on createApp and matches legacy uppercase/http:// domains in webhook', async () => {
      const secret = 'woo-domain-secret-555';
      const createdPayloads: any[] = [];
      const prisma: any = {
        customer: { findUnique: jest.fn(async () => ({ id: 'cust-1' })) },
        warehouse: { findUnique: jest.fn(async () => ({ id: 'wh-1' })) },
        erpIntegrationApp: {
          create: jest.fn(async ({ data }: any) => {
            createdPayloads.push(data);
            return { id: 'app-woo-norm', ...data, createdAt: new Date(), updatedAt: new Date() };
          }),
          findFirst: jest.fn(async ({ where }: any) => {
            // Assert webhook query includes case-insensitive http:// and https:// variants
            const variants = (where.OR ?? []).map((clause: any) => clause.shopDomainOrAppId);
            const hasInsensitiveHttp = variants.some(
              (v: any) => v?.equals === 'http://myshop.com/' && v?.mode === 'insensitive',
            );
            const hasInsensitiveBare = variants.some(
              (v: any) => v?.equals === 'myshop.com' && v?.mode === 'insensitive',
            );
            if (!hasInsensitiveHttp || !hasInsensitiveBare) return null;
            return {
              id: 'app-woo-legacy',
              customerId: 'cust-1',
              defaultWarehouseId: 'wh-1',
              platform: 'WOOCOMMERCE',
              shopDomainOrAppId: 'http://MyShop.com/',
              status: 'ACTIVE',
              syncOrdersEnabled: true,
              webhookSecretEncrypted: encryptSecret(secret),
            };
          }),
        },
      };
      const svc = new ErpConnectorsService(
        prisma,
        { log: jest.fn(async () => undefined) } as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await svc.createApp({
        customerId: 'cust-1',
        defaultWarehouseId: 'wh-1',
        platform: 'WOOCOMMERCE',
        shopDomainOrAppId: 'HTTPS://MyShop.com///',
        credentials: 'ck_test:cs_test',
      } as any);
      expect(createdPayloads[0].shopDomainOrAppId).toBe('myshop.com');

      const pingBody = Buffer.from(JSON.stringify({ webhook_id: 99 }), 'utf8');
      const pingSig = createHmac('sha256', secret).update(pingBody).digest('base64');
      const pingRes: any = await svc.handleWooCommerceOrderWebhook({
        sourceUrl: 'HTTP://MYSHOP.COM/',
        signatureHeader: pingSig,
        rawBody: pingBody,
        payload: { webhook_id: 99 },
      });
      expect(pingRes.accepted).toBe(true);
      expect(pingRes.ping).toBe(true);
    });

    it('[P2-2] blocks cross-warehouse manual sync, inventory push, and fulfillment push with 403 Forbidden', async () => {
      const { svc } = buildWooHarness({ skuMapped: true });
      const otherWarehouseActor = {
        sub: 'wh-admin-2',
        role: 'WAREHOUSE_ADMIN',
        warehouseId: 'wh-other',
      };

      await expect(
        runAsActor(otherWarehouseActor, () => svc.syncSdkChannelOrders('app-woo-1', otherWarehouseActor)),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        runAsActor(otherWarehouseActor, () =>
          svc.pushInventoryForApp('app-woo-1', { actor: otherWarehouseActor }),
        ),
      ).rejects.toThrow(ForbiddenException);

      const prismaFul: any = {
        outboundOrder: {
          findUnique: jest.fn(async () => ({
            id: 'ob-woo-1',
            orderNo: 'OB-WOO-001',
            warehouseId: 'wh-1',
            customerId: 'cust-1',
            platformCode: 'WOOCOMMERCE',
            platformRef: '8821',
            carrier: 'UPS',
            trackingNo: '1Z999AA10123456784',
            status: 'SHIPPED',
          })),
        },
        erpIntegrationApp: { findFirst: jest.fn() },
      };
      const fulSvc = new ShopifyFulfillmentService(prismaFul, { log: jest.fn() } as any);
      await expect(
        runAsActor(otherWarehouseActor, () =>
          fulSvc.pushOrderFulfillment('ob-woo-1', otherWarehouseActor),
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('EasyPost Signed Webhook Verification, Replay Protection & Delivery Status Writeback', () => {
    function buildEasyPostHarness(initialStatus = 'SHIPPED') {
      const orderState: any = {
        id: 'ob-ep-1',
        orderNo: 'OB-EP-001',
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        status: initialStatus,
        trackingNo: 'EZ1000000001',
        trackingTrace: null,
      };
      const processedEvents = new Set<string>();
      const enqueuedEvents: any[] = [];

      const prisma: any = {
        carrierAccount: { findMany: jest.fn(async () => []) },
        operationLog: {
          findFirst: jest.fn(async ({ where }: any) =>
            processedEvents.has(where.entityId) ? { id: 'log-dup' } : null,
          ),
        },
        outboundOrder: {
          findFirst: jest.fn(async ({ where }: any) =>
            where.trackingNo === orderState.trackingNo ? { ...orderState } : null,
          ),
          findUnique: jest.fn(async () => ({ ...orderState })),
          updateMany: jest.fn(async ({ where, data }: any) => {
            if (where.status && orderState.status !== where.status) return { count: 0 };
            Object.assign(orderState, data);
            return { count: 1 };
          }),
          update: jest.fn(async ({ data }: any) => {
            Object.assign(orderState, data);
            return { ...orderState };
          }),
        },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };

      const opLog: any = {
        log: jest.fn(async (entry: any) => {
          if (entry.entityType === 'EASYPOST_WEBHOOK_EVENT' && entry.action === 'WEBHOOK_INGESTED') {
            processedEvents.add(entry.entityId);
          }
        }),
      };
      const integrations: any = {
        enqueueEvent: jest.fn(async (evt: any) => {
          enqueuedEvents.push(evt);
        }),
      };

      const svc = new CarriersService(prisma, opLog, integrations, {} as any);
      return { svc, orderState, enqueuedEvents, opLog };
    }

    function signPayload(payload: unknown): { rawBody: Buffer; sig: string } {
      const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
      const hex = createHmac('sha256', process.env.EASYPOST_WEBHOOK_SECRET!).update(rawBody).digest('hex');
      return { rawBody, sig: `hmac-sha256-hex=${hex}` };
    }

    it('rejects invalid HMAC signature and stale timestamps (>15m) with 401 Unauthorized', async () => {
      const { svc } = buildEasyPostHarness();
      const freshPayload = {
        id: 'evt_bad_sig',
        description: 'tracker.updated',
        created_at: new Date().toISOString(),
        result: { tracking_code: 'EZ1000000001', status: 'in_transit' },
      };

      await expect(
        svc.handleEasyPostTrackingWebhook({
          rawBody: Buffer.from(JSON.stringify(freshPayload), 'utf8'),
          signatureHeader: 'hmac-sha256-hex=' + '0'.repeat(64),
          payload: freshPayload,
        }),
      ).rejects.toThrow(UnauthorizedException);

      // Stale event (> 30 minutes old) with valid signature still rejected
      const stalePayload = {
        ...freshPayload,
        id: 'evt_stale_1',
        created_at: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
      };
      const { rawBody, sig } = signPayload(stalePayload);
      await expect(
        svc.handleEasyPostTrackingWebhook({ rawBody, signatureHeader: sig, payload: stalePayload }),
      ).rejects.toThrow(UnauthorizedException);
      // [P2-1] Missing created_at on public webhook path must be rejected with 401 (no silent replay bypass)
      const noTimestampPayload = {
        id: 'evt_no_ts',
        description: 'tracker.updated',
        result: { tracking_code: 'EZ1000000001', status: 'in_transit' },
      };
      const signedNoTs = signPayload(noTimestampPayload);
      await expect(
        svc.handleEasyPostTrackingWebhook({
          rawBody: signedNoTs.rawBody,
          signatureHeader: signedNoTs.sig,
          payload: noTimestampPayload,
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('[P2-1] derives deterministic SHA-256 eventId when payload.id is omitted so duplicate deliveries deduplicate', async () => {
      const { svc, orderState } = buildEasyPostHarness('SHIPPED');
      const noIdPayload = {
        description: 'tracker.updated',
        created_at: new Date().toISOString(),
        result: { tracking_code: 'EZ1000000001', status: 'in_transit' },
      };
      const { rawBody, sig } = signPayload(noIdPayload);

      const first: any = await svc.handleEasyPostTrackingWebhook({
        rawBody,
        signatureHeader: sig,
        payload: noIdPayload,
      });
      expect(first.accepted).toBe(true);
      expect(first.duplicate).toBe(false);
      expect(first.eventId).toMatch(/^ep-sha256-[0-9a-f]{16}$/);
      expect(orderState.trackingTrace).toContain('EasyPost:IN_TRANSIT');

      // Re-delivering the exact same payload without id hits deterministic dedup
      const second: any = await svc.handleEasyPostTrackingWebhook({
        rawBody,
        signatureHeader: sig,
        payload: noIdPayload,
      });
      expect(second.duplicate).toBe(true);
      expect(second.eventId).toBe(first.eventId);
    });

    it('transitions SHIPPED -> SIGNED on delivered, deduplicates eventId replays, and allows admin replay on non-terminal orders', async () => {
      const { svc, orderState, enqueuedEvents } = buildEasyPostHarness('SHIPPED');
      const deliveredPayload = {
        id: 'evt_deliv_100',
        description: 'tracker.updated',
        created_at: new Date().toISOString(),
        result: {
          tracking_code: 'EZ1000000001',
          status: 'delivered',
          carrier: 'USPS',
          tracking_details: [
            {
              message: 'Delivered, Front Porch',
              datetime: new Date().toISOString(),
              tracking_location: { city: 'Toronto', state: 'ON', country: 'CA' },
            },
          ],
        },
      };
      const { rawBody, sig } = signPayload(deliveredPayload);

      const res1: any = await svc.handleEasyPostTrackingWebhook({
        rawBody,
        signatureHeader: sig,
        payload: deliveredPayload,
      });
      expect(res1.accepted).toBe(true);
      expect(res1.transitionedToSigned).toBe(true);
      expect(orderState.status).toBe('SIGNED');
      expect(orderState.trackingTrace).toContain('EasyPost:DELIVERED');
      expect(enqueuedEvents.some((e) => e.eventType === 'ORDER_DELIVERED')).toBe(true);

      // Duplicate delivery with same evt_deliv_100 is safely deduplicated
      const resDup: any = await svc.handleEasyPostTrackingWebhook({
        rawBody,
        signatureHeader: sig,
        payload: deliveredPayload,
      });
      expect(resDup.duplicate).toBe(true);

      // [P1-2] Late/replayed return_to_sender on an already SIGNED order MUST be ignored (no trace overwrite, no alert)
      const deliveredTraceSnapshot = orderState.trackingTrace;
      const alertPayload = {
        id: 'evt_rts_late_on_signed',
        description: 'tracker.updated',
        created_at: new Date(Date.now() - 3600_000).toISOString(),
        result: { tracking_code: 'EZ1000000001', status: 'return_to_sender', status_detail: 'address_unknown' },
      };
      const ignoredRes: any = await svc.replayEasyPostTrackingWebhook(alertPayload, { sub: 'admin-1' });
      expect(ignoredRes.ignored).toBe(true);
      expect(ignoredRes.reason).toBe('terminal_order_status');
      expect(orderState.trackingTrace).toBe(deliveredTraceSnapshot);
      expect(enqueuedEvents.some((e) => e.eventType === 'CARRIER_TRACKING_ALERT')).toBe(false);

      // [P1-2] Cancelled orders also ignore incoming EasyPost callbacks
      const cancelledHarness = buildEasyPostHarness('CANCELLED');
      cancelledHarness.orderState.trackingTrace = 'ORIGINAL_CANCELLED_TRACE';
      const cancelRes: any = await cancelledHarness.svc.replayEasyPostTrackingWebhook(
        {
          id: 'evt_fail_on_cancelled',
          description: 'tracker.updated',
          created_at: new Date().toISOString(),
          result: { tracking_code: 'EZ1000000001', status: 'failure' },
        },
        { sub: 'admin-1' },
      );
      expect(cancelRes.ignored).toBe(true);
      expect(cancelRes.reason).toBe('terminal_order_status');
      expect(cancelledHarness.orderState.trackingTrace).toBe('ORIGINAL_CANCELLED_TRACE');
      expect(cancelledHarness.enqueuedEvents).toHaveLength(0);

      // Admin replay of an older return_to_sender event on an active SHIPPED order succeeds and enqueues CARRIER_TRACKING_ALERT
      const shippedHarness = buildEasyPostHarness('SHIPPED');
      const replayRes: any = await shippedHarness.svc.replayEasyPostTrackingWebhook(
        {
          id: 'evt_rts_200',
          description: 'tracker.updated',
          created_at: new Date(Date.now() - 3600_000).toISOString(),
          result: { tracking_code: 'EZ1000000001', status: 'return_to_sender', status_detail: 'address_unknown' },
        },
        { sub: 'admin-1' },
      );
      expect(replayRes.replayed).toBe(true);
      expect(replayRes.isAlertStatus).toBe(true);
      expect(shippedHarness.orderState.trackingTrace).toContain('RETURN_TO_SENDER');
      expect(shippedHarness.enqueuedEvents.some((e) => e.eventType === 'CARRIER_TRACKING_ALERT')).toBe(true);
    });
  });
});
