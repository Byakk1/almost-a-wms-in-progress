import { createHmac } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { encryptSecret } from '../common/crypto-box';
import { computeBundleAvailableQty, resolveChannelSkuLines } from './sku-resolver';
import { ErpConnectorsService } from './erp-connectors.service';
import { ShopifyFulfillmentService } from './shopify-fulfillment.service';

describe('P0-3 Cross-Border ERP Gateway, Shopify Connector & Bundle SKU Mapping Regressions', () => {
  const TEST_ENC_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

  beforeEach(() => {
    process.env.CREDENTIALS_ENCRYPTION_KEY = TEST_ENC_KEY;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ─── 1. Pure SKU Alias & Composite Bundle Explosion ───────────────────
  describe('resolveChannelSkuLines() & computeBundleAvailableQty()', () => {
    it('explodes composite bundles, merges duplicate physical SKUs, respects platform precedence, and computes fulfillable sets', () => {
      const res = resolveChannelSkuLines({
        platform: 'SHOPIFY',
        incoming: [
          { skuCode: 'COMBO-STARTER', qty: 2 }, // 2 * (2x SKU-A + 1x SKU-B) = 4x A + 2x B
          { skuCode: 'SKU-A', qty: 1 }, // direct +1x A -> total 5x A
          { skuCode: 'MISSING-999', qty: 1 },
        ],
        mappings: [
          { platform: 'SHOPIFY', externalSkuCode: 'COMBO-STARTER', productId: 'p-a', productSku: 'SKU-A', bundleMultiplier: 2 },
          { platform: 'SHOPIFY', externalSkuCode: 'COMBO-STARTER', productId: 'p-b', productSku: 'SKU-B', bundleMultiplier: 1 },
          // ALL rule with different multiplier should be overridden by SHOPIFY exact rule
          { platform: 'ALL', externalSkuCode: 'COMBO-STARTER', productId: 'p-a', productSku: 'SKU-A', bundleMultiplier: 10 },
        ],
        directProducts: [
          { id: 'p-a', sku: 'SKU-A', externalSkuId: null },
          { id: 'p-b', sku: 'SKU-B', externalSkuId: null },
        ],
      });

      expect(res.unresolvedSkus).toEqual(['MISSING-999']);
      expect(res.lines).toHaveLength(2);
      expect(res.lines.find((l) => l.productId === 'p-a')?.requiredQty).toBe(5);
      expect(res.lines.find((l) => l.productId === 'p-b')?.requiredQty).toBe(2);

      // Available sets for 2x p-a + 1x p-b when stock is { p-a: 9, p-b: 3 } => min(floor(9/2)=4, floor(3/1)=3) = 3
      const sets = computeBundleAvailableQty(
        [
          { productId: 'p-a', bundleMultiplier: 2 },
          { productId: 'p-b', bundleMultiplier: 1 },
        ],
        new Map([
          ['p-a', 9],
          ['p-b', 3],
        ]),
      );
      expect(sets).toBe(3);
    });
  });

  // ─── 2. Open ERP Gateway: Bundle Split & Idempotent Order Creation ────
  describe('ErpConnectorsService.erpCreateOrder()', () => {
    it('explodes bundle SKU into physical OutboundOrder items and deduplicates retries by referenceNo', async () => {
      const createdOrders: any[] = [];
      const prisma: any = {
        outboundOrder: {
          findFirst: jest.fn(async ({ where }: any) => {
            const ref = where.OR?.[0]?.customerRef;
            return createdOrders.find((o) => o.customerRef === ref) ?? null;
          }),
        },
        channelSkuMapping: {
          findMany: jest.fn(async () => [
            {
              platform: 'DIANXIAOMI',
              externalSkuCode: 'DXM-2PACK',
              productId: 'prod-1',
              bundleMultiplier: 2,
              product: { id: 'prod-1', sku: 'WH-CUP-01' },
            },
          ]),
        },
        product: {
          findMany: jest.fn(async () => [{ id: 'prod-1', sku: 'WH-CUP-01', externalSkuId: null }]),
        },
        warehouse: {
          findUnique: jest.fn(async () => ({ id: 'wh-tor' })),
        },
      };
      const outboundSvc: any = {
        create: jest.fn(async (dto: any) => {
          const row = { id: 'ob-1', orderNo: 'OB-261218-0001', status: 'PENDING', customerRef: dto.customerRef, items: dto.items };
          createdOrders.push(row);
          return row;
        }),
      };

      const svc = new ErpConnectorsService(
        prisma,
        { log: jest.fn() } as any,
        outboundSvc,
        { enqueueEvent: jest.fn() } as any,
        {} as any,
      );

      const first = await svc.erpCreateOrder('cust-1', {
        referenceNo: 'DXM-ORD-888',
        platform: 'DIANXIAOMI',
        warehouseCode: 'WH-TOR',
        recipientName: 'Alex Chen',
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientZip: 'M5V 1E3',
        recipientAddress1: '100 King St W',
        items: [{ skuCode: 'DXM-2PACK', qty: 3 }], // 3 * 2 = 6 physical units!
      });

      expect(first.duplicate).toBe(false);
      expect(first.orderNo).toBe('OB-261218-0001');
      expect(outboundSvc.create).toHaveBeenCalledTimes(1);
      expect(outboundSvc.create.mock.calls[0][0].items).toEqual([{ productId: 'prod-1', requiredQty: 6 }]);

      // Second call with same referenceNo returns duplicate without re-creating
      const second = await svc.erpCreateOrder('cust-1', {
        referenceNo: 'DXM-ORD-888',
        platform: 'DIANXIAOMI',
        warehouseCode: 'WH-TOR',
        recipientName: 'Alex Chen',
        recipientCountry: 'CA',
        recipientAddress1: '100 King St W',
        items: [{ skuCode: 'DXM-2PACK', qty: 3 }],
      });
      expect(second.duplicate).toBe(true);
      expect(outboundSvc.create).toHaveBeenCalledTimes(1);
    });
  });

  // ─── 3. Shopify HMAC-SHA256 Webhook Verification & Order Ingestion ────
  describe('ErpConnectorsService.handleShopifyOrdersPaidWebhook()', () => {
    it('rejects bad HMAC signatures and ingests valid signed orders/paid webhooks with bundle splitting', async () => {
      const hookSecret = 'shopify_webhook_signing_secret_xyz';
      const encryptedHookSecret = encryptSecret(hookSecret, TEST_ENC_KEY);

      const payload = {
        id: 5566778899,
        name: '#1042',
        currency: 'USD',
        shipping_address: {
          name: 'Emily Watson',
          address1: '200 Market St',
          city: 'San Francisco',
          province_code: 'CA',
          zip: '94105',
          country_code: 'US',
        },
        line_items: [{ sku: 'SH-BUNDLE', quantity: 2, price: '59.99' }],
      };
      const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
      const validHmac = createHmac('sha256', hookSecret).update(rawBody).digest('base64');

      const prisma: any = {
        erpIntegrationApp: {
          findFirst: jest.fn(async () => ({
            id: 'app-sh-1',
            customerId: 'cust-sh',
            defaultWarehouseId: 'wh-us-la',
            platform: 'SHOPIFY',
            shopDomainOrAppId: 'cherry-brand.myshopify.com',
            webhookSecretEncrypted: encryptedHookSecret,
            syncOrdersEnabled: true,
            status: 'ACTIVE',
          })),
          update: jest.fn(async () => ({})),
        },
        outboundOrder: { findFirst: jest.fn(async () => null) },
        warehouse: { findUnique: jest.fn(async () => ({ id: 'wh-us-la' })) },
        channelSkuMapping: {
          findMany: jest.fn(async () => [
            {
              platform: 'SHOPIFY',
              externalSkuCode: 'SH-BUNDLE',
              productId: 'p-10',
              bundleMultiplier: 2,
              product: { id: 'p-10', sku: 'PHYS-10' },
            },
          ]),
        },
        product: { findMany: jest.fn(async () => []) },
      };

      const outboundSvc: any = {
        create: jest.fn(async (dto: any) => ({
          id: 'ob-sh-1',
          orderNo: 'OB-261218-0042',
          status: 'PENDING',
          ...dto,
        })),
      };

      const svc = new ErpConnectorsService(
        prisma,
        { log: jest.fn() } as any,
        outboundSvc,
        { enqueueEvent: jest.fn() } as any,
        {} as any,
      );

      // Invalid HMAC -> 401
      await expect(
        svc.handleShopifyOrdersPaidWebhook({
          shopDomain: 'cherry-brand.myshopify.com',
          hmacHeader: 'invalid_hmac_base64==',
          rawBody,
          payload,
        }),
      ).rejects.toThrow(UnauthorizedException);

      // Valid HMAC -> ingests order with 2 * 2 = 4 physical units
      const res: any = await svc.handleShopifyOrdersPaidWebhook({
        shopDomain: 'cherry-brand.myshopify.com',
        hmacHeader: validHmac,
        rawBody,
        payload,
      });

      expect(res.accepted).toBe(true);
      expect(res.orderNo).toBe('OB-261218-0042');
      expect(outboundSvc.create).toHaveBeenCalledTimes(1);
      expect(outboundSvc.create.mock.calls[0][0].platformCode).toBe('SHOPIFY');
      expect(outboundSvc.create.mock.calls[0][0].platformRef).toBe('5566778899');
      expect(outboundSvc.create.mock.calls[0][0].items[0]).toMatchObject({
        productId: 'p-10',
        requiredQty: 4,
      });
    });
  });

  // ─── 4. Shopify Fulfillment Pushback on Ship ──────────────────────────
  describe('ShopifyFulfillmentService.pushOrderFulfillment()', () => {
    it('fetches fulfillment_orders and posts tracking_info back to Shopify with notify_customer=true', async () => {
      const fetchCalls: Array<{ url: string; method?: string; body?: any }> = [];
      jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
        const url = String(input);
        fetchCalls.push({
          url,
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        if (url.includes('/fulfillment_orders.json')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ fulfillment_orders: [{ id: 9001, status: 'open' }] }),
          } as any;
        }
        if (url.endsWith('/fulfillments.json')) {
          return {
            ok: true,
            status: 201,
            json: async () => ({ fulfillment: { id: 777001 } }),
          } as any;
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const prisma: any = {
        outboundOrder: {
          findUnique: jest.fn(async () => ({
            id: 'ob-sh-1',
            orderNo: 'OB-261218-0042',
            customerId: 'cust-sh',
            platformCode: 'SHOPIFY',
            platformRef: '5566778899',
            carrier: 'UPS',
            trackingNo: '1Z999AA10123456784',
            status: 'SHIPPED',
          })),
        },
        erpIntegrationApp: {
          findFirst: jest.fn(async () => ({
            id: 'app-sh-1',
            customerId: 'cust-sh',
            platform: 'SHOPIFY',
            shopDomainOrAppId: 'cherry-brand.myshopify.com',
            encryptedCredentials: encryptSecret('shpat_test_access_token_12345', TEST_ENC_KEY),
            status: 'ACTIVE',
          })),
          update: jest.fn(async () => ({})),
        },
      };

      const svc = new ShopifyFulfillmentService(prisma, { log: jest.fn() } as any);
      const res = await svc.pushOrderFulfillment('ob-sh-1');

      expect(res.pushed).toBe(true);
      expect(res.shopifyFulfillmentId).toBe('777001');
      const postCall = fetchCalls.find((c) => c.url.endsWith('/fulfillments.json'));
      expect(postCall?.body.fulfillment.tracking_info).toEqual({
        number: '1Z999AA10123456784',
        company: 'UPS',
      });
      expect(postCall?.body.fulfillment.notify_customer).toBe(true);
    });
  });
});
