import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { decryptSecret, encryptSecret, maskSecretHint } from '../common/crypto-box';
import { ApiKeysService } from '../api-keys/api-keys.service';
import { CustomerPortalGuard } from '../portal/customer-portal.guard';
import { IntegrationsService } from '../integrations/integrations.service';
import {
  EasyPostCarrierAdapter,
  SandboxCarrierAdapter,
  ShippoCarrierAdapter,
} from './carrier-adapter';
import { CarriersService } from './carriers.service';
import { InterceptsService } from '../intercepts/intercepts.service';
import { BillsService } from '../bills/bills.service';

describe('P0-2 Multi-Tenant Open Gateway & CarrierAdapter v2 Regressions', () => {
  const TEST_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ─── 1. AES-256-GCM Credential Crypto-Box ─────────────────────────────
  describe('crypto-box (AES-256-GCM)', () => {
    it('round-trips secrets, rejects tampered ciphertexts, and fails fast on missing key', () => {
      const token = 'shippo_test_99887766554433221100';
      const cipher = encryptSecret(token, TEST_ENC_KEY);
      expect(cipher.startsWith('v1:')).toBe(true);
      expect(cipher).not.toContain(token);
      expect(decryptSecret(cipher, TEST_ENC_KEY)).toBe(token);
      expect(maskSecretHint(token)).toBe('shippo_t...1100');

      // Tampering authTag must throw
      const parts = cipher.split(':');
      const badTag = parts[2].startsWith('00') ? `ff${parts[2].slice(2)}` : `00${parts[2].slice(2)}`;
      const tampered = [parts[0], parts[1], badTag, parts[3]].join(':');
      expect(() => decryptSecret(tampered, TEST_ENC_KEY)).toThrow();

      // Missing/short key must fail fast
      expect(() => encryptSecret(token, 'short-key')).toThrow(/CREDENTIALS_ENCRYPTION_KEY/);
    });
  });

  // ─── 2. Tenant-Scoped CUSTOMER API Keys & CustomerPortalGuard ─────────
  describe('CUSTOMER API Key issuance & CustomerPortalGuard', () => {
    it('requires customerId for CUSTOMER role and mints ck_cust_* prefix', async () => {
      const prisma: any = {
        warehouse: { findUnique: jest.fn() },
        customer: { findUnique: jest.fn(async ({ where }: any) => (where.id === 'cust-a' ? { id: 'cust-a' } : null)) },
        apiKey: {
          create: jest.fn(async ({ data }: any) => ({
            id: 'ak-1',
            ...data,
            warehouse: null,
            customer: { code: 'CUST-A', name: 'Alpha Brand' },
            createdAt: new Date(),
            updatedAt: new Date(),
          })),
        },
      };
      const svc = new ApiKeysService(prisma, { log: jest.fn() } as any);

      // Missing customerId for CUSTOMER role rejected
      await expect(svc.create({ name: 'Alpha ERP', role: 'CUSTOMER' })).rejects.toThrow(
        BadRequestException,
      );

      // Binding customerId to non-CUSTOMER role rejected
      await expect(
        svc.create({ name: 'Staff Key', role: 'OPERATOR', customerId: 'cust-a' }),
      ).rejects.toThrow(BadRequestException);

      // Valid CUSTOMER key mints ck_cust_* prefix
      const issued = await svc.create({ name: 'Alpha ERP', role: 'CUSTOMER', customerId: 'cust-a' });
      expect(issued.apiKey.startsWith('ck_cust_')).toBe(true);
      expect(issued.record.customerId).toBe('cust-a');
      expect(issued.record.customerCode).toBe('CUST-A');
    });

    it('CustomerPortalGuard allows ck_cust_* API keys bound to customerId and blocks staff keys', () => {
      const guard = new CustomerPortalGuard();
      const ctxFor = (user: any) =>
        ({
          switchToHttp: () => ({ getRequest: () => ({ user }) }),
        }) as any;

      expect(
        guard.canActivate(ctxFor({ role: 'CUSTOMER', customerId: 'cust-a', apiKeyId: 'ak-1' })),
      ).toBe(true);
      expect(() =>
        guard.canActivate(ctxFor({ role: 'OPERATOR', customerId: null, apiKeyId: 'ak-2' })),
      ).toThrow(ForbiddenException);
      expect(() =>
        guard.canActivate(ctxFor({ role: 'CUSTOMER', customerId: null, apiKeyId: 'ak-3' })),
      ).toThrow(ForbiddenException);
    });
  });

  // ─── 3. Multi-Tenant Webhook Outbox Dispatch Isolation ────────────────
  describe('IntegrationsService.dispatchOutbox() — Strict Tenant Isolation', () => {
    it('delivers Customer A event to Customer A webhook + Warehouse global webhook, NEVER Customer B webhook', async () => {
      const deliveredUrls: string[] = [];
      jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
        deliveredUrls.push(String(input));
        return { ok: true, status: 200 } as Response;
      });

      const prisma: any = {
        outboxEvent: {
          findMany: jest.fn(async () => [
            {
              id: 'ev-a1',
              eventType: 'ORDER_SHIPPED',
              entityType: 'OUTBOUND_ORDER',
              entityId: 'ord-a1',
              warehouseId: 'wh-1',
              customerId: 'cust-a',
              payload: JSON.stringify({ orderNo: 'OB-A1', trackingNo: 'TRK-A1' }),
              status: 'PENDING',
              attempts: 0,
              maxAttempts: 5,
              createdAt: new Date('2026-12-18T00:00:00Z'),
            },
          ]),
          update: jest.fn(async () => ({})),
        },
        webhookSubscription: {
          findMany: jest.fn(async () => [
            {
              id: 'sub-a',
              name: 'Customer A ERP',
              url: 'https://erp-a.example.com/hook',
              secret: 'whsec_a',
              events: 'ORDER_SHIPPED',
              warehouseId: null,
              customerId: 'cust-a',
              isActive: true,
            },
            {
              id: 'sub-b',
              name: 'Customer B ERP',
              url: 'https://erp-b.example.com/hook',
              secret: 'whsec_b',
              events: '*',
              warehouseId: null,
              customerId: 'cust-b',
              isActive: true,
            },
            {
              id: 'sub-wh',
              name: 'Warehouse Global Monitor',
              url: 'https://monitor.warehouse.example.com/hook',
              secret: 'whsec_wh',
              events: '*',
              warehouseId: 'wh-1',
              customerId: null,
              isActive: true,
            },
          ]),
        },
      };

      const svc = new IntegrationsService(prisma, { log: jest.fn() } as any);
      const res = await svc.dispatchOutbox({ limit: 10 });

      expect(res.delivered).toBe(1);
      expect(deliveredUrls).toContain('https://erp-a.example.com/hook');
      expect(deliveredUrls).toContain('https://monitor.warehouse.example.com/hook');
      expect(deliveredUrls).not.toContain('https://erp-b.example.com/hook');
    });
  });

  // ─── 4. CarrierAdapter v2 (Sandbox + Shippo + EasyPost) ───────────────
  describe('CarrierAdapter v2 — Sandbox, Shippo & EasyPost', () => {
    const sampleReq = {
      orderNo: 'OB-261218-0010',
      from: {
        name: 'Cherry Toronto Hub',
        street1: '100 Main St',
        city: 'Toronto',
        state: 'ON',
        zip: 'M5V1E3',
        country: 'CA',
      },
      to: {
        name: 'Jane Doe',
        street1: '500 Market St',
        city: 'San Francisco',
        state: 'CA',
        zip: '94105',
        country: 'US',
      },
      parcels: [
        { weightKg: 1.5, lengthCm: 30, widthCm: 20, heightCm: 15 },
        { weightKg: 0.8, lengthCm: 20, widthCm: 15, heightCm: 10 },
      ],
      customsItems: [
        {
          description: 'Wireless Keyboard',
          quantity: 2,
          unitWeightKg: 0.6,
          unitValue: 45,
          currency: 'USD',
          hsCode: '8471.60',
          originCountry: 'CN',
          sku: 'KB-01',
        },
      ],
    };

    it('SandboxCarrierAdapter supports rateShop, buyLabel, and voidLabel deterministically', async () => {
      const adapter = new SandboxCarrierAdapter();
      const quotes = await adapter.rateShop(sampleReq);
      expect(quotes.length).toBeGreaterThanOrEqual(3);
      expect(quotes[0].amount).toBeLessThanOrEqual(quotes[1].amount);

      const bought = await adapter.buyLabel({ ...sampleReq, rateId: quotes[0].rateId, labelFormat: 'ZPL' });
      expect(bought.trackingNo).toMatch(/^TRK-/);
      expect(bought.externalShipmentId).toBeTruthy();
      expect(bought.carrierQuotedCost).toBe(quotes[0].amount);
      expect(Buffer.from(bought.labelPayloadBase64, 'base64').toString('utf8')).toContain('^XA');

      const voided = await adapter.voidLabel({ externalShipmentId: bought.externalShipmentId });
      expect(voided.refunded).toBe(true);
      expect(voided.status).toBe('REFUNDED');
    });

    it('ShippoCarrierAdapter sends customs declaration + multi-parcel shipment, buys label, and refunds', async () => {
      const calls: Array<{ url: string; body?: any }> = [];
      jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
        const url = String(input);
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        if (url.endsWith('/customs/declarations/')) {
          return { ok: true, status: 201, text: async () => JSON.stringify({ object_id: 'decl_123' }) } as any;
        }
        if (url.endsWith('/shipments/')) {
          return {
            ok: true,
            status: 201,
            text: async () =>
              JSON.stringify({
                object_id: 'shp_123',
                rates: [
                  { object_id: 'rate_ups', provider: 'UPS', servicelevel: { token: 'ups_ground', name: 'UPS Ground' }, amount: '11.40', currency: 'USD', estimated_days: 3 },
                  { object_id: 'rate_usps', provider: 'USPS', servicelevel: { token: 'usps_ground_advantage', name: 'USPS Ground Advantage' }, amount: '6.85', currency: 'USD', estimated_days: 4 },
                ],
              }),
          } as any;
        }
        if (url.endsWith('/transactions/')) {
          return {
            ok: true,
            status: 201,
            text: async () =>
              JSON.stringify({
                object_id: 'tx_shippo_99',
                status: 'SUCCESS',
                tracking_number: '940011189922334455',
                label_url: 'https://labels.goshippo.com/tx_shippo_99.zpl',
              }),
          } as any;
        }
        if (url.includes('labels.goshippo.com')) {
          return {
            ok: true,
            status: 200,
            arrayBuffer: async () => Buffer.from('^XA^FDTEST^FS^XZ', 'utf8'),
          } as any;
        }
        if (url.endsWith('/refunds/')) {
          return {
            ok: true,
            status: 201,
            text: async () => JSON.stringify({ object_id: 'ref_99', status: 'SUCCESS' }),
          } as any;
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const adapter = new ShippoCarrierAdapter('shippo_test_token');
      const quotes = await adapter.rateShop(sampleReq);
      expect(quotes[0].rateId).toBe('rate_usps');
      expect(quotes[0].amount).toBe(6.85);
      // Cross-border CA -> US created customs declaration and sent 2 parcels
      const shpCall = calls.find((c) => c.url.endsWith('/shipments/'));
      expect(shpCall?.body.customs_declaration).toBe('decl_123');
      expect(shpCall?.body.parcels).toHaveLength(2);

      const bought = await adapter.buyLabel({ ...sampleReq, labelFormat: 'ZPL' });
      expect(bought.trackingNo).toBe('940011189922334455');
      expect(bought.externalShipmentId).toBe('tx_shippo_99');
      expect(bought.carrierQuotedCost).toBe(6.85);

      const voidRes = await adapter.voidLabel({ externalShipmentId: 'tx_shippo_99' });
      expect(voidRes.refunded).toBe(true);
      expect(voidRes.status).toBe('REFUNDED');
    });

    it('EasyPostCarrierAdapter runs rateShop, buyLabel, and refund', async () => {
      jest.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
        const url = String(input);
        if (url.endsWith('/shipments')) {
          return {
            ok: true,
            status: 201,
            text: async () =>
              JSON.stringify({
                id: 'shp_ep_1',
                rates: [
                  { id: 'rate_ep_1', carrier: 'USPS', service: 'GroundAdvantage', rate: '6.40', currency: 'USD', delivery_days: 4 },
                ],
              }),
          } as any;
        }
        if (url.endsWith('/shipments/shp_ep_1/buy')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                id: 'shp_ep_1',
                tracking_code: 'EZ1000000001',
                selected_rate: { carrier: 'USPS', service: 'GroundAdvantage', rate: '6.40', currency: 'USD' },
                postage_label: { label_zpl_url: 'https://easypost-files.example.com/label.zpl' },
              }),
          } as any;
        }
        if (url.includes('easypost-files.example.com')) {
          return {
            ok: true,
            status: 200,
            arrayBuffer: async () => Buffer.from('^XA^FDEP^FS^XZ', 'utf8'),
          } as any;
        }
        if (url.endsWith('/shipments/shp_ep_1/refund')) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ id: 'shp_ep_1', refund_status: 'refunded' }),
          } as any;
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const adapter = new EasyPostCarrierAdapter('EZTK_test_token');
      const bought = await adapter.buyLabel({
        ...sampleReq,
        parcels: [sampleReq.parcels[0]],
        labelFormat: 'ZPL',
      });
      expect(bought.trackingNo).toBe('EZ1000000001');
      expect(bought.carrierQuotedCost).toBe(6.4);

      const refunded = await adapter.voidLabel({ externalShipmentId: 'shp_ep_1' });
      expect(refunded.refunded).toBe(true);
      expect(refunded.status).toBe('REFUNDED');
    });
  });

  // ─── 5. InterceptsService.complete() <-> Best-Effort voidOrderLabels ──
  describe('InterceptsService.complete() — Post-Commit Best-Effort Label Void', () => {
    it('completes warehouse intercept & restock even when carrier void API fails (records VOID_FAILED)', async () => {
      const labelState: any = {
        id: 'lbl-1',
        outboundOrderId: 'ord-1',
        warehouseId: 'wh-1',
        source: 'CARRIER_API',
        externalShipmentId: 'tx_live_1',
        trackingNo: 'TRK-LIVE-1',
        status: 'ACTIVE',
        voidError: null,
        carrierAccount: {
          adapterType: 'SHIPPO',
          encryptedApiToken: encryptSecret('shippo_live_secret_token', TEST_ENC_KEY),
        },
        outboundOrder: { id: 'ord-1', orderNo: 'OB-1', customerId: 'cust-1', warehouseId: 'wh-1' },
      };

      // Simulate Shippo outage during void
      process.env.CREDENTIALS_ENCRYPTION_KEY = TEST_ENC_KEY;
      jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Shippo API timeout'));

      const tx: any = {
        orderIntercept: {
          findUnique: jest.fn(async () => ({
            id: 'ic-1',
            interceptNo: 'IC-261218-0001',
            warehouseId: 'wh-1',
            interceptType: 'WAREHOUSE_ONLY',
            status: 'WAREHOUSE_HOLDING',
            outboundOrder: {
              id: 'ord-1',
              orderNo: 'OB-1',
              customerId: 'cust-1',
              warehouseId: 'wh-1',
              status: 'PENDING',
              shippedAt: null,
              trackingNo: 'TRK-LIVE-1',
            },
          })),
          updateMany: jest.fn(async () => ({ count: 1 })),
          update: jest.fn(async () => ({
            id: 'ic-1',
            status: 'COMPLETED',
            outboundOrder: { id: 'ord-1', orderNo: 'OB-1', status: 'CANCELLED', trackingNo: 'TRK-LIVE-1' },
          })),
        },
        outboundOrder: {
          updateMany: jest.fn(async () => ({ count: 1 })),
          findUnique: jest.fn(async () => ({ id: 'ord-1', estimatedFreezeAmount: 0, freezeReleasedAt: null })),
        },
        waveOrder: { findMany: jest.fn(async () => []) },
        outboundItem: { findMany: jest.fn(async () => []) },
        orderLabel: {
          updateMany: jest.fn(async ({ data }: any) => {
            labelState.status = data.status;
            return { count: 1 };
          }),
        },
      };

      const prisma: any = {
        $transaction: jest.fn(async (fn: any) => fn(tx)),
        orderLabel: {
          findMany: jest.fn(async () => [{ id: labelState.id, trackingNo: labelState.trackingNo }]),
          findUnique: jest.fn(async () => ({ ...labelState })),
          update: jest.fn(async ({ data }: any) => {
            Object.assign(labelState, data);
            return { ...labelState };
          }),
        },
      };

      const opLog: any = { log: jest.fn() };
      const integrations: any = { enqueueEvent: jest.fn() };
      const carriersSvc = new CarriersService(prisma, opLog, integrations, {} as any);
      const interceptSvc = new InterceptsService(prisma, opLog, { record: jest.fn() } as any, carriersSvc);

      const res: any = await interceptSvc.complete('ic-1', {}, { sub: 'u-1', email: 'op@test', role: 'OPERATOR', warehouseId: 'wh-1' } as any);

      // Warehouse intercept succeeded despite Shippo outage!
      expect(res.status).toBe('COMPLETED');
      expect(res.voidedLabels).toHaveLength(1);
      expect(res.voidedLabels[0].status).toBe('VOID_FAILED');
      expect(labelState.status).toBe('VOID_FAILED');
      expect(labelState.voidError).toContain('Shippo API timeout');
    });
  });

  // ─── 6. BillsService.compute(): BYOA (ownerType = CUSTOMER) Exemption ─
  describe('BillsService.compute() — BYOA Customer Carrier Account Exemption', () => {
    it('skips SHIPPING, FUEL_SURCHARGE & ODA_REMOTE when order has active label on ownerType=CUSTOMER account', async () => {
      const byoaOrder = {
        id: 'ord-byoa-1',
        orderNo: 'OB-BYOA-1',
        customerId: 'cust-1',
        warehouseId: 'wh-tor',
        status: 'SHIPPED',
        shippedAt: new Date('2026-12-15T15:00:00.000Z'),
        carrier: 'UPS',
        trackingNo: '1Z999BYOA',
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientZip: 'X1A 2B3',
        isOdaRemote: true,
        multiPackage: false,
        packageActualWeight: 5,
        packageBillingWeight: null,
        totalWeightKg: 5,
        packageLength: null,
        packageWidth: null,
        packageHeight: null,
        warehouse: { code: 'WH-CA-TOR', address: 'CA/ON/Toronto//1 Main///M5V 1E3', timezone: 'UTC' },
        boxes: [],
        items: [{ requiredQty: 1, packedQty: 1, shippedQty: 1 }],
        labels: [
          {
            id: 'lbl-byoa',
            source: 'CARRIER_API',
            status: 'ACTIVE',
            carrierAccount: { ownerType: 'CUSTOMER', code: 'CUST_UPS_BYOA' },
          },
        ],
      };

      const prisma: any = {
        surcharge: { findMany: jest.fn(async () => []) },
        taxRate: {
          findMany: jest.fn(async () => [{ countryCode: 'CA', jurisdiction: 'ON', taxType: 'HST', ratePercent: 10 }]),
        },
        dictionary: { findMany: jest.fn(async () => []) },
        outboundOrder: { findMany: jest.fn(async () => [byoaOrder]) },
        receivingOrder: { findMany: jest.fn(async () => []) },
        returnOrder: { findMany: jest.fn(async () => []) },
        packagingConsumption: { findMany: jest.fn(async () => []) },
        fbaChargeRecord: { findMany: jest.fn(async () => []) },
        manualCharge: { findMany: jest.fn(async () => []) },
        fuelSurchargeRate: {
          findMany: jest.fn(async () => [
            { carrier: 'UPS', ratePct: 12, effectiveFrom: new Date('2026-12-01T00:00:00Z'), effectiveTo: null },
          ]),
        },
        odaRemoteArea: {
          findMany: jest.fn(async () => [
            { countryCode: 'CA', postalPrefix: 'X1A', carrierCode: '', surchargeAmount: 25, currency: 'CAD', regionName: 'Remote' },
          ]),
        },
        currency: { findMany: jest.fn(async () => [{ code: 'CAD', exchangeRateToBase: 1 }]) },
        customer: { findUnique: jest.fn(async () => ({ customDimDivisor: null })) },
        inventorySnapshotRun: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
        inventoryDailySnapshot: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
        inventoryTransaction: { count: jest.fn(async () => 0) },
      };

      const rateCards: any = {
        resolveDimPolicy: jest.fn(async () => ({ dimDivisor: 5000, dimExemptionRatio: null })),
        quote: jest.fn(async (dto: any) => {
          if (dto.type === 'SHIPPING') {
            throw new Error('SHIPPING quote must NOT be called for BYOA customer carrier orders');
          }
          return {
            rateCardName: 'Ops Card',
            currency: 'CAD',
            chargeUnit: 'PER_ORDER',
            quoteOnRequest: false,
            amount: 4.0,
          };
        }),
      };

      const svc = new BillsService(prisma, rateCards, { log: jest.fn() } as any);
      const res = await (svc as any).compute('cust-1', '2026-12', [], [], undefined, 'CAD');

      // Only OUTBOUND_HANDLING ($4.00) + 10% HST ($0.40) = $4.40; zero SHIPPING, FUEL_SURCHARGE, or ODA_REMOTE
      expect(res.lines.find((l: any) => l.feeType === 'SHIPPING')).toBeUndefined();
      expect(res.lines.find((l: any) => l.feeType === 'FUEL_SURCHARGE')).toBeUndefined();
      expect(res.lines.find((l: any) => l.feeType === 'ODA_REMOTE')).toBeUndefined();
      expect(res.lines.find((l: any) => l.feeType === 'OUTBOUND_HANDLING')?.totalAmount).toBe(4);
      expect(res.total).toBe(4.4);
    });
  });
});
