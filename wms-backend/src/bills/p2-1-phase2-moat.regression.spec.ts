import { NotFoundException } from '@nestjs/common';
import { CarriersService } from '../carriers/carriers.service';
import { EvidenceService } from '../evidence/evidence.service';
import { ProfitabilityService } from '../finance-ops/profitability.service';

describe('Phase 2 Commercial Moat Regressions (PRD-310 / PRD-311 / PRD-312)', () => {
  // ─── PRD-310: Multi-Account Auto Rate-Shopping Engine ────────────────────
  describe('PRD-310: Multi-Account Auto Rate-Shopping, Compliance & Local COST Card', () => {
    it('filters out air express quotes for battery orders, compares API + local COST card, and auto-buys the winning label', async () => {
      const order = {
        id: 'ord-rs-1',
        orderNo: 'OUT-RS-001',
        warehouseId: 'wh-us',
        customerId: 'cust-1',
        status: 'PACKED',
        trackingNo: null,
        carrier: null,
        shipByDeadlineAt: null,
        recipientName: 'Jane Doe',
        recipientAddress1: '100 Main St',
        recipientCity: 'Los Angeles',
        recipientProvince: 'CA',
        recipientZip: '90001',
        recipientCountry: 'US',
        packageActualWeight: 2,
        packageLength: 30,
        packageWidth: 20,
        packageHeight: 15,
        warehouse: { id: 'wh-us', code: 'LAX1', name: 'LA West', address: '500 Port Blvd, Los Angeles, CA 90001, US' },
        boxes: [],
        items: [
          {
            requiredQty: 1,
            product: {
              sku: 'SKU-BAT',
              name: 'Power Bank',
              nameEn: 'Power Bank',
              batteryConfig: '纯电池',
              itemType: 'BATTERY',
              weight: 1.5,
              declaredValue: 35,
              currency: 'USD',
            },
          },
        ],
      };

      const prisma: any = {
        outboundOrder: {
          findUnique: jest.fn(async () => order),
          update: jest.fn(async () => order),
        },
        carrierAccount: {
          findMany: jest.fn(async () => [
            {
              id: 'acc-wh-1',
              code: 'WH-SANDBOX',
              adapterType: 'SANDBOX',
              ownerType: 'WAREHOUSE',
              warehouseId: 'wh-us',
              customerId: null,
              carrierCode: 'ALL',
              labelFormat: 'PDF',
              isActive: true,
              isDefault: true,
              apiTokenEnc: null,
            },
          ]),
          findUnique: jest.fn(async () => ({
            id: 'acc-wh-1',
            code: 'WH-SANDBOX',
            adapterType: 'SANDBOX',
            ownerType: 'WAREHOUSE',
            warehouseId: 'wh-us',
            customerId: null,
            carrierCode: 'ALL',
            labelFormat: 'PDF',
            isActive: true,
            apiTokenEnc: null,
          })),
        },
        rateCard: {
          findMany: jest.fn(async () => [
            {
              id: 'rc-cost-1',
              name: 'Regional Ground COST',
              type: 'SHIPPING',
              cardRole: 'COST',
              status: 'ACTIVE',
              currency: 'USD',
              unitSystem: 'METRIC',
              dimDivisor: 5000,
              items: [
                {
                  id: 'rci-1',
                  itemCode: 'SHIPPING',
                  itemName: 'Regional Ground',
                  tierBasis: 'WEIGHT_KG',
                  chargeUnit: 'PER_ORDER',
                  rangeStart: 0,
                  rangeEnd: 10,
                  unitPrice: 99,
                  minFee: 0,
                  quoteOnRequest: false,
                },
              ],
            },
          ]),
        },
        orderLabel: {
          create: jest.fn(async ({ data }: any) => ({ id: 'lbl-auto-1', ...data })),
        },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };

      const svc = new CarriersService(
        prisma,
        { log: jest.fn(async () => undefined) } as any,
        { enqueueEvent: jest.fn(async () => undefined) } as any,
        {} as any,
      );
      const res = await svc.autoRateShop('ord-rs-1', { markupPct: 20, autoBuy: true }, { sub: 'op-1' });

      expect(res.hasBatteryOrHazmat).toBe(true);
      // Air / Express options must be excluded for pure battery shipments
      expect(res.excludedQuotes.some((q) => q.excludeReason === 'AIR_PROHIBITED_BATTERY_OR_HAZMAT')).toBe(true);
      expect(res.eligibleQuotes.length).toBeGreaterThanOrEqual(2);
      // Eligible quotes sorted ascending by landedCost
      for (let i = 1; i < res.eligibleQuotes.length; i += 1) {
        expect(res.eligibleQuotes[i].landedCost).toBeGreaterThanOrEqual(res.eligibleQuotes[i - 1].landedCost);
      }
      expect(res.recommended?.isRecommended).toBe(true);
      expect(res.recommended?.estimatedSellPrice).toBeCloseTo(
        Math.round((res.recommended!.landedCost * 1.2 + Number.EPSILON) * 100) / 100,
        2,
      );
      expect(res.purchasedLabel?.trackingNo).toBeTruthy();
    });
  });

  // ─── PRD-311: WebRTC Packing Evidence (video/webm) & Portal Tenant Isolation ─
  describe('PRD-311: PACK Evidence WebM Support & Cross-Tenant Portal Isolation', () => {
    it('allows presign for PACK video/webm and blocks cross-tenant portal reads with 404', async () => {
      const storageMock: any = {
        presignPut: jest.fn(async ({ objectKey }: any) => ({
          objectKey,
          uploadUrl: `https://storage.invalid/put/${objectKey}`,
          method: 'PUT',
          headers: {},
          expiresInSeconds: 300,
        })),
        presignGet: jest.fn(async ({ objectKey }: any) => ({
          url: `https://storage.invalid/get/${objectKey}`,
          expiresInSeconds: 300,
        })),
      };
      const prismaMock: any = {
        outboundOrder: {
          findUnique: jest.fn(async () => ({ warehouseId: 'wh-1', customerId: 'cust-A' })),
        },
        evidenceFile: {
          findUnique: jest.fn(async () => ({
            id: 'ev-pack-1',
            warehouseId: 'wh-1',
            customerId: 'cust-A',
            objectKey: 'evidence/wh-1/pack/ord-1/clip.webm',
            mediaType: 'video/webm',
            sha256: 'a'.repeat(64),
            sizeBytes: 250000,
            fileName: 'clip.webm',
          })),
        },
      };

      const svc = new EvidenceService(prismaMock, storageMock, { log: jest.fn() } as any);
      const presigned = await svc.presign({
        warehouseId: 'wh-1',
        entityType: 'PACK',
        entityId: 'ord-1',
        mediaType: 'video/webm',
        sizeBytes: 250000,
        fileName: 'pack-clip.webm',
      });
      expect(presigned.objectKey).toMatch(/\.webm$/);

      // Owner customer gets signed URL
      const ownerUrl = await svc.getSignedUrlForCustomer('cust-A', 'ev-pack-1');
      expect(ownerUrl.mediaType).toBe('video/webm');

      // Different tenant receives 404 (IDOR blocked)
      await expect(svc.getSignedUrlForCustomer('cust-B', 'ev-pack-1')).rejects.toThrow(NotFoundException);
    });
  });

  // ─── PRD-312: Customer Real Contribution P&L & LMS Lite ──────────────────
  describe('PRD-312: Customer Real Contribution P&L & LMS Lite UPH/LPH', () => {
    it('computes exact contribution profit (Revenue - Carrier - Packaging - Labor - Claims) and flags loss-making customers', async () => {
      const prisma: any = {
        warehouse: {
          findMany: jest.fn(async () => [{ id: 'wh-1', code: 'LAX1', name: 'LA', hourlyLaborRate: 24 }]),
        },
        customer: {
          findMany: jest.fn(async () => [
            { id: 'c-profit', code: 'PROFIT', name: 'Profitable Brand', billingCurrency: 'USD' },
            { id: 'c-loss', code: 'LOSS', name: 'Labor-Heavy Brand', billingCurrency: 'USD' },
          ]),
        },
        customerBill: {
          findMany: jest.fn(async () => [
            { customerId: 'c-profit', amount: 1000, currency: 'USD' },
            { customerId: 'c-loss', amount: 100, currency: 'USD' },
          ]),
        },
        outboundOrder: {
          findMany: jest.fn(async () => [
            {
              id: 'o-1',
              customerId: 'c-profit',
              warehouseId: 'wh-1',
              items: [{ requiredQty: 2 }],
              pickingStartedAt: new Date('2026-12-10T10:00:00Z'),
              pickedAt: new Date('2026-12-10T10:03:00Z'), // 3 min
              packingStartedAt: new Date('2026-12-10T10:05:00Z'),
              packedAt: new Date('2026-12-10T10:07:00Z'), // 2 min -> total 5 min = $2.00 @ $24/h
              labels: [{ carrierQuotedCost: 12 }],
            },
            {
              id: 'o-2',
              customerId: 'c-loss',
              warehouseId: 'wh-1',
              items: [{ requiredQty: 5 }],
              pickingStartedAt: new Date('2026-12-10T11:00:00Z'),
              pickedAt: new Date('2026-12-10T11:30:00Z'), // 30 min
              packingStartedAt: new Date('2026-12-10T11:30:00Z'),
              packedAt: new Date('2026-12-10T12:00:00Z'), // 30 min -> total 60 min = $24.00 @ $24/h
              labels: [],
            },
          ]),
        },
        carrierBillLine: {
          findMany: jest.fn(async () => [
            { outboundOrderId: 'o-1', customerId: 'c-profit', carrierTotalCost: 400 },
            { outboundOrderId: 'o-2', customerId: 'c-loss', carrierTotalCost: 90 },
          ]),
        },
        packagingConsumption: {
          findMany: jest.fn(async () => [
            { customerId: 'c-profit', totalAmount: 50 },
            { customerId: 'c-loss', totalAmount: 10 },
          ]),
        },
        vasWorkOrder: {
          findMany: jest.fn(async () => [
            { customerId: 'c-loss', warehouseId: 'wh-1', laborMinutes: 120 }, // +2h = +$48.00
          ]),
        },
        receivingOrder: { findMany: jest.fn(async () => []) },
        manualCharge: {
          findMany: jest.fn(async () => [{ customerId: 'c-loss', amount: -15 }]), // $15 claim credit
        },
      };

      const svc = new ProfitabilityService(prisma);
      const pnl = await svc.customerPnl({ period: '2026-12' });

      expect(pnl.summary.lossMakingCount).toBe(1);
      // Sorted ascending by profit -> loss-making customer surfaced first
      expect(pnl.rows[0].customerId).toBe('c-loss');
      // c-loss: 100 - 90 (carrier) - 10 (pack) - 72 (3h * $24/h) - 15 (claim) = -87
      expect(pnl.rows[0].contributionProfit).toBe(-87);
      expect(pnl.rows[0].isLossMaking).toBe(true);

      // c-profit: 1000 - 400 (reconciled carrier, skipping quoted $12) - 50 (pack) - 2 (5m * $24/h) - 0 = 548
      expect(pnl.rows[1].customerId).toBe('c-profit');
      expect(pnl.rows[1].contributionProfit).toBe(548);
      expect(pnl.rows[1].marginPct).toBe(54.8);
      expect(pnl.rows[1].carrierCostSource).toBe('RECONCILED');
    });

    it('computes operator UPH and LPH accurately in LMS Lite leaderboard', async () => {
      const prisma: any = {
        operationLog: {
          findMany: jest.fn(async () => [
            { operatorId: 'op-1', entityType: 'OUTBOUND_ORDER', action: 'PICK', afterData: { qty: 30 }, createdAt: new Date('2026-12-10T10:15:00Z') },
            { operatorId: 'op-1', entityType: 'OUTBOUND_ORDER', action: 'PACK', afterData: { qty: 30 }, createdAt: new Date('2026-12-10T10:45:00Z') },
            { operatorId: 'op-2', entityType: 'RECEIVING_ORDER', action: 'RECEIVE', afterData: { scannedQty: 100 }, createdAt: new Date('2026-12-10T14:05:00Z') },
          ]),
        },
        user: {
          findMany: jest.fn(async () => [
            { id: 'op-1', name: 'Alice Picker', email: 'alice@test.local', role: 'OPERATOR', warehouseId: 'wh-1' },
            { id: 'op-2', name: 'Bob Receiver', email: 'bob@test.local', role: 'OPERATOR', warehouseId: 'wh-1' },
          ]),
        },
        putawayTask: { findMany: jest.fn(async () => []) },
        vasWorkOrder: { findMany: jest.fn(async () => []) },
      };

      const svc = new ProfitabilityService(prisma);
      const board = await svc.lmsLeaderboard({ period: '2026-12' });
      expect(board.operators).toHaveLength(2);
      expect(board.operators[0].operatorName).toBe('Bob Receiver');
      expect(board.operators[0].uph).toBe(100);
      expect(board.operators[1].operatorName).toBe('Alice Picker');
      expect(board.operators[1].uph).toBe(60);
      expect(board.operators[1].lph).toBe(2);
      expect(board.isEstimated).toBe(true);
      expect(board.estimationNote).toBeTruthy();
    });
  });

  // ─── Zero-Trust Review Regressions (P0/P1 FX, Zones, VOID/CLAIM_CREDIT, Cross-Month, Single-WH) ─
  describe('Phase 2 Review Regressions: FX Normalization, Half-Open Zone Bounds & P&L Integrity', () => {
    it('ranks multi-currency quotes by FX-normalized cost, enforces [rangeStart, rangeEnd), and filters ShippingZone on local COST cards', async () => {
      const order = {
        id: 'ord-fx-1',
        orderNo: 'OUT-FX-001',
        warehouseId: 'wh-us',
        customerId: 'cust-us',
        status: 'PACKED',
        trackingNo: null,
        carrier: null,
        shipByDeadlineAt: null,
        recipientName: 'Alex',
        recipientAddress1: '100 Main St',
        recipientCity: 'Los Angeles',
        recipientProvince: 'CA',
        recipientZip: '90001',
        recipientCountry: 'US',
        packageActualWeight: 2, // exact boundary between [0, 2) and [2, 5)
        packageLength: 20,
        packageWidth: 15,
        packageHeight: 10,
        warehouse: { id: 'wh-us', code: 'LAX1', name: 'LA West', address: '500 Port Blvd, Los Angeles, CA 90001, US' },
        boxes: [],
        items: [
          {
            requiredQty: 1,
            product: { sku: 'SKU-STD', name: 'Mug', nameEn: 'Mug', batteryConfig: null, itemType: 'NORMAL', weight: 2, declaredValue: 20, currency: 'USD' },
          },
        ],
      };

      const prisma: any = {
        outboundOrder: { findUnique: jest.fn(async () => order) },
        customer: { findUnique: jest.fn(async () => ({ billingCurrency: 'USD' })) },
        currency: {
          findMany: jest.fn(async () => [
            { code: 'USD', isBase: true, exchangeRateToBase: 1 },
            { code: 'CAD', isBase: false, exchangeRateToBase: 0.72 },
          ]),
        },
        carrierAccount: { findMany: jest.fn(async () => []) },
        rateCard: {
          findMany: jest.fn(async () => [
            {
              id: 'rc-cad',
              name: 'Canada Cross-Border COST',
              type: 'SHIPPING',
              cardRole: 'COST',
              status: 'ACTIVE',
              currency: 'CAD',
              unitSystem: 'METRIC',
              dimDivisor: 5000,
              zones: [
                { origin: null, destination: '900', zone: 'Z1' },
                { origin: null, destination: '100', zone: 'Z2' },
              ],
              items: [
                // Lower tier [0, 2) must NOT match exact 2.0 kg
                { id: 'cad-low', itemCode: 'SHIPPING', itemName: 'CAD <2kg', tierBasis: 'WEIGHT_KG', chargeUnit: 'PER_ORDER', zone: 'Z1', rangeStart: 0, rangeEnd: 2, unitPrice: 5, minFee: 0, quoteOnRequest: false },
                // Correct tier [2, 5) in Z1: 12 CAD * 0.72 = 8.64 USD
                { id: 'cad-z1', itemCode: 'SHIPPING', itemName: 'CAD Z1 2-5kg', tierBasis: 'WEIGHT_KG', chargeUnit: 'PER_ORDER', zone: 'Z1', rangeStart: 2, rangeEnd: 5, unitPrice: 12, minFee: 0, quoteOnRequest: false },
                // Wrong zone Z2 (cheaper 6 CAD) must be excluded for zip 90001
                { id: 'cad-z2', itemCode: 'SHIPPING', itemName: 'CAD Z2 2-5kg', tierBasis: 'WEIGHT_KG', chargeUnit: 'PER_ORDER', zone: 'Z2', rangeStart: 2, rangeEnd: 5, unitPrice: 6, minFee: 0, quoteOnRequest: false },
              ],
            },
            {
              id: 'rc-usd',
              name: 'US Ground COST',
              type: 'SHIPPING',
              cardRole: 'COST',
              status: 'ACTIVE',
              currency: 'USD',
              unitSystem: 'METRIC',
              dimDivisor: 5000,
              zones: [],
              items: [
                // 10 USD (numerically smaller than 12 CAD, but more expensive after FX)
                { id: 'usd-10', itemCode: 'SHIPPING', itemName: 'US 2-5kg', tierBasis: 'WEIGHT_KG', chargeUnit: 'PER_ORDER', zone: null, rangeStart: 2, rangeEnd: 5, unitPrice: 10, minFee: 0, quoteOnRequest: false },
              ],
            },
          ]),
        },
      };

      const svc = new CarriersService(
        prisma,
        { log: jest.fn(async () => undefined) } as any,
        { enqueueEvent: jest.fn(async () => undefined) } as any,
        {} as any,
      );
      const res = await svc.autoRateShop('ord-fx-1', {});

      expect(res.comparisonCurrency).toBe('USD');
      // Full eligible list must be strictly sorted ascending by FX-normalized cost
      for (let i = 1; i < res.eligibleQuotes.length; i += 1) {
        expect(res.eligibleQuotes[i].normalizedCost).toBeGreaterThanOrEqual(res.eligibleQuotes[i - 1].normalizedCost);
      }
      // Local COST cards: only 2 should match — CAD Z1 [2, 5) and USD [2, 5), neither [0, 2) nor Z2
      const localCards = res.eligibleQuotes.filter((q) => q.source === 'LOCAL_COST_CARD');
      expect(localCards).toHaveLength(2);
      expect(localCards[0].serviceName).toBe('CAD Z1 2-5kg [Zone Z1]');
      expect(localCards[0].landedCost).toBe(12);
      expect(localCards[0].currency).toBe('CAD');
      expect(localCards[0].normalizedCost).toBe(8.64);
      expect(localCards[1].serviceName).toBe('US 2-5kg');
      expect(localCards[1].normalizedCost).toBe(10);
    });

    it('excludes VOID manual charges, includes CLAIM_CREDIT, converts FX into customer currency, avoids cross-month double counting, and isolates single-warehouse revenue', async () => {
      const manualChargeFindMany = jest.fn(async () => [
        { customerId: 'c-cad', amount: -10, currency: 'USD' }, // -10 USD -> 13.89 CAD claim cost (10 / 0.72)
      ]);
      const outboundOrderFindMany = jest.fn(async () => [
        {
          id: 'o-cad-1',
          customerId: 'c-cad',
          warehouseId: 'wh-1',
          items: [{ requiredQty: 1 }],
          pickingStartedAt: null,
          pickedAt: null,
          packingStartedAt: null,
          packedAt: null,
          labels: [],
        },
      ]);

      const prisma: any = {
        currency: {
          findMany: jest.fn(async () => [
            { code: 'USD', isBase: true, exchangeRateToBase: 1 },
            { code: 'CAD', isBase: false, exchangeRateToBase: 0.72 },
          ]),
        },
        warehouse: {
          findMany: jest.fn(async () => [
            { id: 'wh-1', code: 'YYZ1', name: 'Toronto', hourlyLaborRate: 0 },
            { id: 'wh-2', code: 'YVR1', name: 'Vancouver', hourlyLaborRate: 0 },
          ]),
        },
        customer: {
          findMany: jest.fn(async () => [{ id: 'c-cad', code: 'CAN1', name: 'Canada Brand', billingCurrency: 'CAD' }]),
        },
        customerBill: {
          findMany: jest.fn(async () => [
            {
              id: 'bill-cad-1',
              customerId: 'c-cad',
              amount: 300,
              currency: 'CAD',
            },
          ]),
        },
        billChargeDetail: {
          findMany: jest.fn(async () => [
            { billId: 'bill-cad-1', amount: 200, currency: 'CAD', meta: { warehouseCode: 'YYZ1' } },
            { billId: 'bill-cad-1', amount: 100, currency: 'CAD', meta: { warehouseCode: 'YVR1' } },
          ]),
        },
        outboundOrder: { findMany: outboundOrderFindMany },
        carrierBillLine: {
          findMany: jest.fn(async () => [
            {
              outboundOrderId: 'o-cad-1',
              customerId: 'c-cad',
              carrierTotalCost: 72, // 72 USD / 0.72 = 100.00 CAD
              importBatch: { currency: 'USD' },
            },
          ]),
        },
        packagingConsumption: { findMany: jest.fn(async () => []) },
        vasWorkOrder: { findMany: jest.fn(async () => []) },
        receivingOrder: { findMany: jest.fn(async () => []) },
        manualCharge: { findMany: manualChargeFindMany },
      };

      const svc = new ProfitabilityService(prisma);
      const pnl = await svc.customerPnl({ period: '2026-12', warehouseId: 'wh-1' });

      // Assert P0 ManualCharge query uses notIn: ['VOID', 'VOIDED'] and includes 'CLAIM_CREDIT'
      const mcArgs = (manualChargeFindMany.mock.calls[0] as any)?.[0];
      expect(mcArgs.where.status).toEqual({ notIn: ['VOID', 'VOIDED'] });
      const chargeTypeClause = mcArgs.where.OR.find((c: any) => c.chargeType);
      expect(chargeTypeClause.chargeType.in).toContain('CLAIM_CREDIT');

      // Assert P1 cross-month OutboundOrder filter checks shippedAt first and only packedAt when unshipped
      const ordArgs = (outboundOrderFindMany.mock.calls[0] as any)?.[0];
      expect(ordArgs.where.OR[0]).toHaveProperty('shippedAt');
      expect(ordArgs.where.OR[1]).toMatchObject({ shippedAt: null, status: 'PACKED' });

      // Assert P1 single-warehouse revenue isolation (200 CAD for YYZ1, not 300 CAD total)
      // and FX conversion (72 USD carrier -> 100 CAD; 10 USD claim -> 13.89 CAD)
      const row = pnl.rows[0];
      expect(row.currency).toBe('CAD');
      expect(row.revenueScope).toBe('WAREHOUSE_DETAIL');
      expect(row.billedRevenue).toBe(200);
      expect(row.carrierActualCost).toBe(100);
      expect(row.claimsCost).toBe(13.89);
      expect(row.contributionProfit).toBe(86.11);
    });
  });
});
