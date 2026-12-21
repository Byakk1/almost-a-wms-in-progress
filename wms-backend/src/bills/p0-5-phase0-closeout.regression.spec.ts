jest.mock('@nestjs/schedule', () => ({
  Cron: () => () => undefined,
}));

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { OutboundOrdersService } from '../outbound-orders/outbound-orders.service';
import { BillsService } from './bills.service';
import { ScheduledJobsService } from '../jobs/scheduled-jobs.service';

describe('Phase 0 Closeout Regressions (PRD-301 / PRD-302 / PRD-303 / PRD-305)', () => {
  // ─── PRD-301: Fail-Closed Prepaid Pricing Hold & Strict FX Guard ──────────
  describe('PRD-301: OutboundOrdersService.allocate() Fail-Closed Pricing Gate', () => {
    function buildOutboundHarness(overrides?: {
      productWeight?: number;
      carrier?: string | null;
      currencyRows?: Array<{ code: string; exchangeRateToBase: number }>;
      quoteImpl?: (dto: any) => Promise<any>;
      customerBalance?: number;
      orderStatus?: string;
    }) {
      const orderState: any = {
        id: 'ord-p301',
        orderNo: 'OB-261221-0001',
        customerId: 'cust-1',
        warehouseId: 'wh-1',
        status: overrides?.orderStatus ?? 'PENDING',
        carrier: overrides?.carrier !== undefined ? overrides.carrier : 'DemoExpress',
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientZip: 'M5V 1E3',
        isOdaRemote: false,
        totalWeightKg: overrides?.productWeight ?? 2,
        packageActualWeight: null,
        packageLength: null,
        packageWidth: null,
        packageHeight: null,
        exceptionReason: null,
        pricingStatus: null,
        pricingSnapshot: null,
        warehouse: { code: 'WH-CA-TOR', address: 'CA/ON/Toronto' },
        labels: [],
        items: [
          {
            id: 'item-1',
            productId: 'prod-1',
            requiredQty: 1,
            product: { id: 'prod-1', sku: 'SKU-1', weight: overrides?.productWeight ?? 2, length: null, width: null, height: null },
          },
        ],
      };

      const customerState: any = {
        id: 'cust-1',
        code: 'CUST001',
        name: 'Prepaid Client',
        balance: overrides?.customerBalance ?? 1000,
        frozenBalance: 0,
        creditLimit: 0,
        billingCurrency: 'CAD',
        customDimDivisor: null,
        enforcePrepaidHold: true,
      };

      const invState: any = {
        id: 'inv-1',
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        productId: 'prod-1',
        locationId: 'loc-1',
        batchNo: null,
        availableQty: 10,
        frozenQty: 0,
        totalQty: 10,
        inventoryStatus: 'QUALIFIED',
      };

      const opLog = { log: jest.fn(async () => undefined) };
      const invTx = { record: jest.fn(async () => undefined) };

      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        outboundOrder: {
          findUnique: jest.fn(async () => ({ ...orderState })),
          findUniqueOrThrow: jest.fn(async () => ({ ...orderState })),
          update: jest.fn(async ({ data }: any) => {
            Object.assign(orderState, data);
            return { ...orderState };
          }),
          updateMany: jest.fn(async ({ where, data }: any) => {
            const allowed = Array.isArray(where.status?.in) ? where.status.in : [where.status];
            if (!allowed.includes(orderState.status)) return { count: 0 };
            Object.assign(orderState, data);
            return { count: 1 };
          }),
        },
        customer: {
          findUnique: jest.fn(async () => ({ ...customerState })),
          update: jest.fn(async ({ data }: any) => {
            if (data.frozenBalance?.increment) {
              customerState.frozenBalance += data.frozenBalance.increment;
            }
            return { ...customerState };
          }),
        },
        currency: {
          findMany: jest.fn(async () => overrides?.currencyRows ?? [{ code: 'CAD', exchangeRateToBase: 1 }]),
        },
        dictionary: { findMany: jest.fn(async () => []) },
        fuelSurchargeRate: { findFirst: jest.fn(async () => null) },
        odaRemoteArea: { findMany: jest.fn(async () => []) },
        inventory: {
          findMany: jest.fn(async () => [{ ...invState }]),
          updateMany: jest.fn(async ({ data }: any) => {
            invState.availableQty -= data.availableQty.decrement;
            invState.frozenQty += data.frozenQty.increment;
            return { count: 1 };
          }),
          findUniqueOrThrow: jest.fn(async () => ({ ...invState })),
        },
        outboundAllocation: { create: jest.fn(async () => ({ id: 'alloc-1' })) },
      };

      const prisma: any = {
        ...tx,
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };

      const rateCards: any = {
        resolveDimPolicy: jest.fn(async () => ({ dimDivisor: 5000, dimExemptionRatio: null })),
        quote: jest.fn(
          overrides?.quoteImpl ??
            (async (dto: any) => ({
              rateCardName: 'Demo Card',
              currency: 'CAD',
              chargeUnit: 'PER_ORDER',
              quoteOnRequest: false,
              amount: dto.type === 'SHIPPING' ? 12 : 3,
            })),
        ),
      };

      const svc = new OutboundOrdersService(
        prisma,
        opLog as any,
        invTx as any,
        undefined,
        undefined,
        undefined,
        rateCards,
      );
      return { svc, orderState, customerState, invState, opLog };
    }

    it('fails closed into ON_HOLD_PRICING when weight is missing (refuses $0 bypass)', async () => {
      const { svc, orderState, customerState, invState } = buildOutboundHarness({ productWeight: 0 });
      const res: any = await svc.allocate('ord-p301');

      expect(res.heldForPricing).toBe(true);
      expect(res.pricingStatus).toBe('MISSING_WEIGHT');
      expect(orderState.status).toBe('ON_HOLD_PRICING');
      expect(customerState.frozenBalance).toBe(0);
      expect(invState.availableQty).toBe(10);
    });

    it('fails closed into ON_HOLD_PRICING with FX_MISSING when cross-currency rate is absent (refuses 1:1 passthrough)', async () => {
      const { svc, orderState, customerState, invState } = buildOutboundHarness({
        currencyRows: [{ code: 'CAD', exchangeRateToBase: 1 }], // USD missing!
        quoteImpl: async () => ({
          rateCardName: 'USD Freight',
          currency: 'USD',
          chargeUnit: 'PER_ORDER',
          quoteOnRequest: false,
          amount: 25,
        }),
      });
      const res: any = await svc.allocate('ord-p301');

      expect(res.heldForPricing).toBe(true);
      expect(res.pricingStatus).toBe('FX_MISSING');
      expect(orderState.status).toBe('ON_HOLD_PRICING');
      expect(customerState.frozenBalance).toBe(0);
      expect(invState.availableQty).toBe(10);
    });

    it('fails closed into ON_HOLD_PRICING when rate card returns quoteOnRequest', async () => {
      const { svc, orderState } = buildOutboundHarness({
        quoteImpl: async () => ({
          rateCardName: 'Custom Quote',
          currency: 'CAD',
          chargeUnit: 'PER_ORDER',
          quoteOnRequest: true,
          amount: null,
        }),
      });
      const res: any = await svc.allocate('ord-p301');

      expect(res.heldForPricing).toBe(true);
      expect(res.pricingStatus).toBe('QUOTE_ON_REQUEST');
      expect(orderState.status).toBe('ON_HOLD_PRICING');
    });

    it('allows Finance/Admin manual overridePricingHold() with explicit freeze amount and audit trail', async () => {
      const { svc, orderState, customerState, invState, opLog } = buildOutboundHarness({
        orderStatus: 'ON_HOLD_PRICING',
        customerBalance: 200,
      });
      const res: any = await svc.overridePricingHold(
        'ord-p301',
        { manualFreezeAmount: 45, reason: 'Confirmed custom oversize freight quote' },
        { sub: 'fin-1', email: 'fin@test.local', role: 'FINANCE' } as any,
      );

      expect(res.status).toBe('ALLOCATED');
      expect(orderState.pricingStatus).toBe('MANUAL_OVERRIDE');
      expect(customerState.frozenBalance).toBe(45);
      expect(invState.availableQty).toBe(9);
      expect(invState.frozenQty).toBe(1);
      expect(opLog.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'OVERRIDE_PRICING_HOLD' }),
      );
    });
  });

  // ─── PRD-302: UNPRICED Provisional Blocker & Role-Guarded Waiver ──────────
  describe('PRD-302: BillsService UNPRICED Blocker & UNPRICED_WAIVED Role Guard', () => {
    function buildUnpricedBillHarness() {
      const billRow: any = {
        id: 'bill-u1',
        billNo: 'BILL-202612-0001',
        customerId: 'cust-1',
        period: '2026-12',
        currency: 'CAD',
        amount: 0,
        paidAmount: 0,
        status: 'unpaid',
        isProvisional: true,
        warnings: [],
        items: [],
      };
      const prisma: any = {
        surcharge: { findMany: jest.fn(async () => []) },
        taxRate: { findMany: jest.fn(async () => []) },
        dictionary: { findMany: jest.fn(async () => []) },
        outboundOrder: {
          findMany: jest.fn(async () => [
            {
              id: 'ord-no-wt',
              orderNo: 'OB-261210-0099',
              customerId: 'cust-1',
              warehouseId: 'wh-1',
              status: 'SHIPPED',
              shippedAt: new Date('2026-12-10T12:00:00Z'),
              carrier: 'DemoExpress',
              recipientCountry: 'CA',
              recipientProvince: 'ON',
              recipientZip: 'M5V 1E3',
              packageActualWeight: 0,
              totalWeightKg: 0,
              warehouse: { code: 'WH-CA-TOR', address: 'CA/ON/Toronto', timezone: 'UTC' },
              boxes: [],
              items: [{ requiredQty: 1, packedQty: 1, shippedQty: 1 }],
              labels: [],
            },
          ]),
        },
        receivingOrder: { findMany: jest.fn(async () => []) },
        returnOrder: { findMany: jest.fn(async () => []) },
        transitOrder: { findMany: jest.fn(async () => []) },
        pickupOrder: { findMany: jest.fn(async () => []) },
        packagingConsumption: { findMany: jest.fn(async () => []) },
        fbaChargeRecord: { findMany: jest.fn(async () => []) },
        manualCharge: { findMany: jest.fn(async () => []) },
        fuelSurchargeRate: { findMany: jest.fn(async () => []) },
        odaRemoteArea: { findMany: jest.fn(async () => []) },
        currency: { findMany: jest.fn(async () => [{ code: 'CAD', exchangeRateToBase: 1 }]) },
        customer: {
          findUnique: jest.fn(async () => ({
            id: 'cust-1',
            code: 'CUST001',
            name: 'Client',
            balance: 100,
            billingCurrency: 'CAD',
            customDimDivisor: null,
            minMonthlyCharge: null,
            freeStorageDays: null,
          })),
          findUniqueOrThrow: jest.fn(async () => ({
            id: 'cust-1',
            code: 'CUST001',
            name: 'Client',
            balance: 100,
            billingCurrency: 'CAD',
          })),
        },
        vasWorkOrder: { findMany: jest.fn(async () => []) },
        inventorySnapshotRun: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
        inventoryDailySnapshot: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
        inventoryTransaction: { count: jest.fn(async () => 0) },
        customerBill: {
          findUnique: jest.fn(async () => ({ ...billRow })),
          findUniqueOrThrow: jest.fn(async () => ({ ...billRow })),
          updateMany: jest.fn(async () => ({ count: 1 })),
          update: jest.fn(async ({ data }: any) => ({ ...billRow, ...data })),
        },
        billItem: { deleteMany: jest.fn(async () => ({ count: 0 })) },
        billChargeDetail: { deleteMany: jest.fn(async () => ({ count: 0 })) },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };
      const rateCards: any = {
        resolveDimPolicy: jest.fn(async () => ({ dimDivisor: 5000, dimExemptionRatio: null })),
        quote: jest.fn(async () => {
          throw new Error('no rate card');
        }),
      };
      const opLog: any = { log: jest.fn(async () => undefined) };
      const svc = new BillsService(prisma, rateCards, opLog);
      return { svc };
    }

    it('marks UNPRICED lines provisional, requires UNPRICED_WAIVED, blocks finalize without waiver, and blocks non-finance waiver', async () => {
      const { svc } = buildUnpricedBillHarness();
      const preview = await svc.previewFinalize('bill-u1');

      expect(preview.isProvisional).toBe(true);
      expect(preview.pendingConfirmations).toContain('UNPRICED_WAIVED');
      expect(preview.unpricedDetails).toEqual(
        expect.arrayContaining([expect.objectContaining({ sourceType: 'OUTBOUND_ORDER', sourceNo: 'OB-261210-0099' })]),
      );

      await expect(svc.finalize('bill-u1', [], [], 'fin-1', 'FINANCE')).rejects.toThrow(BadRequestException);
      await expect(
        svc.finalize('bill-u1', [], ['UNPRICED_WAIVED'], 'cs-1', 'CUSTOMER_SERVICE'),
      ).rejects.toThrow(ForbiddenException);

      const finalized = await svc.finalize('bill-u1', [], ['UNPRICED_WAIVED'], 'fin-1', 'FINANCE');
      expect(finalized.isProvisional).toBe(false);
    });
  });

  // ─── PRD-303: Container Devanning, Transit/Pickup, Free Days, Peak, Min Floor ─
  describe('PRD-303: Full 3PL Revenue Coverage (Container, Transit, Pickup, Peak Storage, Min Floor)', () => {
    it('bills UNLOAD_40HQ + CONTAINER_SKU_MIX + TRANSIT_HANDLING + PICKUP_FEE + peak/free storage + MIN_MONTHLY_SHORTFALL', async () => {
      const prisma: any = {
        surcharge: { findMany: jest.fn(async () => []) },
        taxRate: { findMany: jest.fn(async () => []) },
        dictionary: { findMany: jest.fn(async () => []) },
        outboundOrder: { findMany: jest.fn(async () => []) },
        receivingOrder: {
          findMany: jest.fn(async () => [
            {
              id: 'rec-40hq',
              receivingNo: 'IN-261205-0001',
              customerId: 'cust-1',
              warehouseId: 'wh-1',
              storageType: 'DROPSHIP',
              arrivalType: 'CONTAINER_40HQ_FLOOR',
              palletCount: 0,
              cartonCount: 400,
              status: 'PUTAWAY_COMPLETED',
              completedAt: new Date('2026-12-05T12:00:00Z'),
              putawayCompletedAt: new Date('2026-12-05T14:00:00Z'),
              warehouse: { code: 'WH-CA-TOR', address: 'CA/ON/Toronto', timezone: 'UTC' },
              items: [
                { id: 'ri-1', productId: 'p1', receivedQty: 100, overReceivedQty: 0, product: { id: 'p1', weight: 0 } },
                { id: 'ri-2', productId: 'p2', receivedQty: 100, overReceivedQty: 0, product: { id: 'p2', weight: 0 } },
              ],
            },
          ]),
        },
        returnOrder: { findMany: jest.fn(async () => []) },
        transitOrder: {
          findMany: jest.fn(async () => [
            {
              id: 'tr-1',
              orderNo: 'TR-261208-0001',
              customerId: 'cust-1',
              warehouseId: 'wh-1',
              status: 'SHIPPED',
              updatedAt: new Date('2026-12-08T12:00:00Z'),
              warehouse: { code: 'WH-CA-TOR', address: 'CA/ON/Toronto', timezone: 'UTC' },
              boxes: [{ actualWeight: 20, chargeWeight: 25 }],
              items: [],
            },
          ]),
        },
        pickupOrder: {
          findMany: jest.fn(async () => [
            {
              id: 'pu-1',
              pickupNo: 'PU-261209-0001',
              customerId: 'cust-1',
              warehouseId: 'wh-1',
              status: 'PICKED_UP',
              expectedBoxes: 5,
              pickupAddress: '100 Main St',
              updatedAt: new Date('2026-12-09T12:00:00Z'),
              warehouse: { code: 'WH-CA-TOR', address: 'CA/ON/Toronto', timezone: 'UTC' },
            },
          ]),
        },
        packagingConsumption: { findMany: jest.fn(async () => []) },
        fbaChargeRecord: { findMany: jest.fn(async () => []) },
        manualCharge: { findMany: jest.fn(async () => []) },
        fuelSurchargeRate: { findMany: jest.fn(async () => []) },
        odaRemoteArea: { findMany: jest.fn(async () => []) },
        currency: { findMany: jest.fn(async () => [{ code: 'CAD', exchangeRateToBase: 1 }]) },
        customer: {
          findUnique: jest.fn(async () => ({
            customDimDivisor: null,
            minMonthlyCharge: 1000,
            freeStorageDays: 14,
          })),
        },
        vasWorkOrder: { findMany: jest.fn(async () => []) },
        inventorySnapshotRun: {
          findFirst: jest.fn(async () => ({ snapshotDate: new Date('2026-12-01T00:00:00Z') })),
          findMany: jest.fn(async () =>
            Array.from({ length: 31 }, (_, i) => ({
              snapshotDate: new Date(Date.UTC(2026, 11, i + 1)),
            })),
          ),
        },
        inventoryDailySnapshot: {
          findMany: jest.fn(async () => [
            // Day 10: ageDays=10 <= freeStorageDays=14 -> exempt ($0)
            { id: 'sn-1', warehouseId: 'wh-1', inventoryId: 'inv-1', storageType: 'DROPSHIP', volumeCbm: 2, ageDays: 10, snapshotDate: new Date('2026-12-10T00:00:00Z') },
            // Day 11: ageDays=40 > 14 in Dec (month 12, peak 1.5x) -> 2 CBM * $1.00 * 1.5 = $3.00
            { id: 'sn-2', warehouseId: 'wh-1', inventoryId: 'inv-2', storageType: 'DROPSHIP', volumeCbm: 2, ageDays: 40, snapshotDate: new Date('2026-12-11T00:00:00Z') },
          ]),
          count: jest.fn(async () => 0),
        },
        lpnDailySnapshot: { findMany: jest.fn(async () => []) },
        warehouse: {
          findMany: jest.fn(async () => [{ id: 'wh-1', code: 'WH-CA-TOR', address: 'CA/ON/Toronto' }]),
        },
        inventoryTransaction: { count: jest.fn(async () => 1) },
      };

      const rateCards: any = {
        resolveDimPolicy: jest.fn(async () => ({ dimDivisor: 5000, dimExemptionRatio: null })),
        quote: jest.fn(async (dto: any) => {
          if (dto.itemCode === 'UNLOAD_40HQ') {
            return { rateCardName: 'Inbound Card', currency: 'CAD', chargeUnit: 'PER_CONTAINER', quoteOnRequest: false, amount: 450 };
          }
          if (dto.itemCode === 'CONTAINER_SKU_MIX') {
            return { rateCardName: 'Extra Card', currency: 'CAD', chargeUnit: 'PER_ITEM', quoteOnRequest: false, amount: 20 };
          }
          if (dto.itemCode === 'TRANSIT_HANDLING') {
            return { rateCardName: 'Transit Card', currency: 'CAD', chargeUnit: 'PER_ORDER', quoteOnRequest: false, amount: 80 };
          }
          if (dto.itemCode === 'PICKUP_FEE') {
            return { rateCardName: 'Pickup Card', currency: 'CAD', chargeUnit: 'PER_CARTON', quoteOnRequest: false, amount: 10 * (dto.quantity ?? 1) };
          }
          if (dto.itemCode === 'STORAGE_DROPSHIP') {
            return {
              rateCardName: 'Peak Storage Card',
              currency: 'CAD',
              chargeUnit: 'PER_CBM_DAY',
              rangeStart: 0,
              rangeEnd: null,
              unitPrice: 1.0,
              peakSeasonMonths: '10,11,12',
              peakMultiplier: 1.5,
              quoteOnRequest: false,
              amount: 1.0,
            };
          }
          throw new Error(`unmatched ${dto.itemCode}`);
        }),
      };

      const svc = new BillsService(prisma, rateCards, { log: jest.fn() } as any);
      const res: any = await (svc as any).compute('cust-1', '2026-12', [], [], undefined, 'CAD');

      const byType = new Map<string, any>(res.lines.map((l: any) => [l.feeType, l]));
      expect(byType.get('UNLOAD_40HQ')?.totalAmount).toBe(450);
      expect(byType.get('CONTAINER_SKU_MIX')?.totalAmount).toBe(20);
      expect(byType.get('TRANSIT_HANDLING')?.totalAmount).toBe(80);
      expect(byType.get('PICKUP_FEE')?.totalAmount).toBe(50);
      expect(byType.get('STORAGE_DROPSHIP')?.totalAmount).toBe(3);
      // Subtotal before min floor = 450 + 20 + 80 + 50 + 3 = 603 -> shortfall to 1000 = 397
      expect(byType.get('MIN_MONTHLY_SHORTFALL')?.totalAmount).toBe(397);
      expect(res.total).toBe(1000);
      expect(res.isProvisional).toBe(false);
    });
  });

  // ─── PRD-305: Storage Snapshot Audit Alerting ────────────────────────────
  describe('PRD-305: ScheduledJobsService.auditStorageSnapshots()', () => {
    it('publishes an idempotent pinned URGENT staff announcement when snapshot days are missing', async () => {
      const announcements: any[] = [];
      const prisma: any = {
        announcement: {
          findFirst: jest.fn(async ({ where }: any) => announcements.find((a) => a.title === where.title) ?? null),
          create: jest.fn(async ({ data }: any) => {
            announcements.push(data);
            return { id: `ann-${announcements.length}`, ...data };
          }),
        },
      };
      const storageSnapshots: any = {
        checkGaps: jest.fn(async () => ({ missingDays: ['2026-12-19', '2026-12-20'], takenDays: [] })),
      };
      const jobs = new ScheduledJobsService(
        { runWithLock: jest.fn(async (_n, _t, fn) => fn()) } as any,
        prisma,
        {} as any,
        {} as any,
        storageSnapshots,
      );

      const first = await jobs.auditStorageSnapshots(7);
      expect(first.ok).toBe(false);
      expect(first.missingDays).toEqual(['2026-12-19', '2026-12-20']);
      expect(first.announcementCreated).toBe(true);
      expect(announcements).toHaveLength(1);
      expect(announcements[0].priority).toBe('URGENT');
      expect(announcements[0].isPinned).toBe(true);

      // Re-running on the same day must be idempotent (no duplicate announcement spam)
      const second = await jobs.auditStorageSnapshots(7);
      expect(second.announcementCreated).toBe(false);
      expect(announcements).toHaveLength(1);
    });
  });
});
