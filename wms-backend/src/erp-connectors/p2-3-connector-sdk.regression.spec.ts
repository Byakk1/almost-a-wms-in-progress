import fs from 'node:fs';
import path from 'node:path';
import { Test } from '@nestjs/testing';
import { createCarrierAdapter } from '../carriers/carrier-adapter';
import { CarriersService } from '../carriers/carriers.service';
import { ErpConnectorsService } from './erp-connectors.service';
import { encryptSecret } from '../common/crypto-box';
import { OutboundOrdersService } from '../outbound-orders/outbound-orders.service';
import { OutboundPricingService } from '../outbound-orders/outbound-pricing.service';
import { OutboundPackingService } from '../outbound-orders/outbound-packing.service';
import { OutboundLabelsBatchesService } from '../outbound-orders/outbound-labels-batches.service';
import { OutboundExceptionsService } from '../outbound-orders/outbound-exceptions.service';
import { BillsService } from '../bills/bills.service';
import { BillsQuoteHelper } from '../bills/bills-quote.helper';
import { BillsChargeEngineService } from '../bills/bills-charge-engine.service';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { InventoryTransactionService } from '../common/inventory-transaction.service';
import { RateCardsService } from '../rate-cards/rate-cards.service';

describe('PRD-313: Standard Connector SDK, SSRF Guards & Facade DI Regressions', () => {
  const prevKey = process.env.CREDENTIALS_ENCRYPTION_KEY;
  beforeAll(() => {
    process.env.CREDENTIALS_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  });
  afterAll(() => {
    if (prevKey === undefined) delete process.env.CREDENTIALS_ENCRYPTION_KEY;
    else process.env.CREDENTIALS_ENCRYPTION_KEY = prevKey;
  });

  it('maintains 100% file-for-file parity between packages/connector-sdk/src and wms-backend/src/connector-sdk with zero stray files', () => {
    const pkgSrc = path.resolve(__dirname, '../../../packages/connector-sdk/src');
    const backendSrc = path.resolve(__dirname, '../connector-sdk');
    if (!fs.existsSync(pkgSrc)) {
      // Skip only when running outside monorepo root (e.g. isolated Docker image build)
      return;
    }

    const walkFiles = (dir: string, rel = ''): string[] => {
      const files: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          files.push(...walkFiles(path.join(dir, entry.name), nextRel));
        } else {
          files.push(nextRel);
        }
      }
      return files.sort();
    };

    const pkgFiles = walkFiles(pkgSrc);
    const backendFiles = walkFiles(backendSrc);
    expect(backendFiles).toEqual(pkgFiles);

    for (const rel of pkgFiles) {
      const a = fs.readFileSync(path.join(pkgSrc, rel), 'utf8').replace(/\r\n/g, '\n');
      const b = fs.readFileSync(path.join(backendSrc, rel), 'utf8').replace(/\r\n/g, '\n');
      expect(b).toBe(a);
    }
  });

  it('assembles OutboundOrdersService and BillsService facade sub-service graphs cleanly via NestJS DI', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: PrismaService, useValue: {} },
        { provide: OperationLogService, useValue: { log: jest.fn() } },
        { provide: InventoryTransactionService, useValue: { record: jest.fn() } },
        { provide: RateCardsService, useValue: { quote: jest.fn() } },
        OutboundPricingService,
        OutboundPackingService,
        OutboundLabelsBatchesService,
        OutboundExceptionsService,
        OutboundOrdersService,
        BillsQuoteHelper,
        BillsChargeEngineService,
        BillsService,
      ],
    }).compile();

    expect(moduleRef.get(OutboundOrdersService)).toBeInstanceOf(OutboundOrdersService);
    expect(moduleRef.get(OutboundPricingService)).toBeInstanceOf(OutboundPricingService);
    expect(moduleRef.get(OutboundPackingService)).toBeInstanceOf(OutboundPackingService);
    expect(moduleRef.get(OutboundLabelsBatchesService)).toBeInstanceOf(OutboundLabelsBatchesService);
    expect(moduleRef.get(OutboundExceptionsService)).toBeInstanceOf(OutboundExceptionsService);
    expect(moduleRef.get(BillsService)).toBeInstanceOf(BillsService);
    expect(moduleRef.get(BillsQuoteHelper)).toBeInstanceOf(BillsQuoteHelper);
    expect(moduleRef.get(BillsChargeEngineService)).toBeInstanceOf(BillsChargeEngineService);
    await moduleRef.close();
  });

  it('dispatches UNIUNI, GOFO, AUSTRALIA_POST, and ROYAL_MAIL through createCarrierAdapter() and multi-currency autoRateShop()', async () => {
    const req = {
      orderNo: 'OUT-SDK-313',
      from: { name: 'Cherry WH', street1: '100 Port Blvd', city: 'Los Angeles', state: 'CA', zip: '90001', country: 'US' },
      to: { name: 'Taylor Buyer', street1: '500 Market St', city: 'San Francisco', state: 'CA', zip: '94105', country: 'US' },
      parcels: [{ weightKg: 1.2, lengthCm: 25, widthCm: 20, heightCm: 15 }],
    };

    for (const adapterType of ['UNIUNI', 'GOFO', 'AUSTRALIA_POST', 'ROYAL_MAIL'] as const) {
      const adapter = createCarrierAdapter({ adapterType, apiToken: `sandbox:${adapterType.toLowerCase()}` });
      const quotes = await adapter.rateShop(req);
      expect(quotes.length).toBeGreaterThanOrEqual(2);
      const label = await adapter.buyLabel({ ...req, rateId: quotes[0].rateId, labelFormat: 'PDF' });
      expect(label.trackingNo).toBeTruthy();
      expect(Buffer.from(label.labelPayloadBase64, 'base64').toString('utf8').startsWith('%PDF-1.4')).toBe(true);
      const voided = await adapter.voidLabel({ externalShipmentId: label.externalShipmentId });
      expect(voided.refunded).toBe(true);
    }

    const prisma: any = {
      outboundOrder: {
        findUnique: jest.fn(async () => ({
          id: 'ord-sdk-1',
          orderNo: 'OUT-SDK-313',
          warehouseId: 'wh-1',
          customerId: 'cust-1',
          status: 'PACKED',
          recipientName: 'Taylor',
          recipientAddress1: '500 Market St',
          recipientCity: 'San Francisco',
          recipientProvince: 'CA',
          recipientZip: '94105',
          recipientCountry: 'US',
          packageActualWeight: 1.2,
          packageLength: 25,
          packageWidth: 20,
          packageHeight: 15,
          warehouse: { id: 'wh-1', code: 'LAX1', name: 'LA', address: '100 Port Blvd, Los Angeles, CA 90001, US' },
          boxes: [],
          items: [{ requiredQty: 1, product: { sku: 'SKU-1', name: 'Widget', weight: 1.2, declaredValue: 25, currency: 'USD' } }],
        })),
      },
      customer: { findUnique: jest.fn(async () => ({ billingCurrency: 'USD' })) },
      currency: {
        findMany: jest.fn(async () => [
          { code: 'USD', isBase: true, exchangeRateToBase: 1 },
          { code: 'GBP', isBase: false, exchangeRateToBase: 1.27 },
        ]),
      },
      carrierAccount: {
        findMany: jest.fn(async () => [
          {
            id: 'acc-uni',
            code: 'UNI-US-1',
            adapterType: 'UNIUNI',
            ownerType: 'WAREHOUSE',
            warehouseId: 'wh-1',
            carrierCode: 'ALL',
            labelFormat: 'PDF',
            isActive: true,
            encryptedApiToken: encryptSecret('sandbox:uni'),
          },
          {
            id: 'acc-rm',
            code: 'RM-UK-1',
            adapterType: 'ROYAL_MAIL',
            ownerType: 'WAREHOUSE',
            warehouseId: 'wh-1',
            carrierCode: 'ALL',
            labelFormat: 'PDF',
            isActive: true,
            encryptedApiToken: encryptSecret('sandbox:rm'),
          },
        ]),
      },
      rateCard: { findMany: jest.fn(async () => []) },
    };

    const carriersSvc = new CarriersService(
      prisma,
      { log: jest.fn(async () => undefined) } as any,
      { enqueueEvent: jest.fn(async () => undefined) } as any,
      {} as any,
    );

    const catalog = carriersSvc.listSdkCarrierCatalog();
    expect(catalog.carriers.map((c) => c.id)).toEqual(
      expect.arrayContaining(['UNIUNI', 'GOFO', 'AUSTRALIA_POST', 'ROYAL_MAIL']),
    );

    const shop = await carriersSvc.autoRateShop('ord-sdk-1', {});
    expect(shop.eligibleQuotes.some((q) => q.adapter === 'UNIUNI')).toBe(true);
    expect(shop.eligibleQuotes.some((q) => q.adapter === 'ROYAL_MAIL')).toBe(true);
    for (let i = 1; i < shop.eligibleQuotes.length; i += 1) {
      expect(shop.eligibleQuotes[i].normalizedCost).toBeGreaterThanOrEqual(shop.eligibleQuotes[i - 1].normalizedCost);
    }
  });

  it('pulls SDK channel orders in previewOnly mode without advancing lastOrderSyncAt cursor', async () => {
    const apps: Record<string, any> = {
      'app-amz': {
        id: 'app-amz',
        platform: 'AMAZON_SP_API',
        shopDomainOrAppId: 'ATVPDKIKX0DER',
        encryptedCredentials: encryptSecret('sandbox:amz-demo'),
        webhookSecretEncrypted: null,
        lastOrderSyncAt: null,
      },
      'app-temu': {
        id: 'app-temu',
        platform: 'TEMU_SEMI',
        shopDomainOrAppId: 'TEMU_US_01',
        encryptedCredentials: encryptSecret('sandbox:temu-demo'),
        webhookSecretEncrypted: null,
        lastOrderSyncAt: null,
      },
    };

    const appUpdate = jest.fn(async ({ where, data }: any) => ({ ...apps[where.id], ...data }));
    const prisma: any = {
      erpIntegrationApp: {
        findUnique: jest.fn(async ({ where }: any) => apps[where.id] ?? null),
        update: appUpdate,
      },
    };
    const opLog: any = { log: jest.fn(async () => undefined) };

    const svc = new ErpConnectorsService(prisma, opLog, {} as any, {} as any, {} as any);
    const catalog = svc.listSdkCatalog();
    expect(catalog.channels.map((c) => c.id)).toEqual(
      expect.arrayContaining(['AMAZON_SP_API', 'TIKTOK_SHOP', 'TEMU', 'WOOCOMMERCE']),
    );

    const ping = await svc.testSdkAppConnection('app-amz');
    expect(ping.ok).toBe(true);
    expect(ping.mode).toBe('SANDBOX');

    const amzSync: any = await svc.pullOrdersForApp('app-amz', { sub: 'admin-1' });
    expect(amzSync.channelId).toBe('AMAZON_SP_API');
    expect(amzSync.previewOnly).toBe(true);
    expect(amzSync.cursorAdvanced).toBe(false);
    expect(amzSync.pulledCount).toBeGreaterThanOrEqual(1);
    expect(amzSync.fbaInboundPlans.length).toBeGreaterThanOrEqual(1);
    // Crucial P1 guard: lastOrderSyncAt MUST NOT be written during preview-only sync
    expect(appUpdate).toHaveBeenCalledWith({
      where: { id: 'app-amz' },
      data: { lastError: null },
    });

    const temuSync: any = await svc.pullOrdersForApp('app-temu', { sub: 'admin-1' });
    expect(temuSync.channelId).toBe('TEMU');
    expect(temuSync.previewOnly).toBe(true);
    expect(temuSync.cursorAdvanced).toBe(false);
    expect(temuSync.pulledCount).toBeGreaterThanOrEqual(1);
  });
});
