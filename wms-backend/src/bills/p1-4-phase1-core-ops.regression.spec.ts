import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ExcelJS from 'exceljs';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { BillExportHandler } from '../exports/handlers/bill.handler';
import {
  cbmToCuft,
  computeChargeableWeight,
  kgToLb,
  kgToOz,
  lbToKg,
  ozToKg,
} from '../billing-charges/dim-weight';
import { BillsService } from './bills.service';
import { OutboundOrdersService } from '../outbound-orders/outbound-orders.service';
import { ReplenishmentService } from '../replenishment/replenishment.service';
import { PutawayRulesService } from '../putaway-rules/putaway-rules.service';
import { StockCountsService } from '../stock-counts/stock-counts.service';
import { RateCardsService } from '../rate-cards/rate-cards.service';
import { SerialsService } from '../serials/serials.service';
import { ErpConnectorsService } from '../erp-connectors/erp-connectors.service';
import { PrintingService } from '../printing/printing.service';
import { isValidCronExpression, isWaveTemplateDue } from '../waves/cron-schedule';
import { WavesService } from '../waves/waves.service';
import { ReceivingOrdersService } from '../receiving-orders/receiving-orders.service';

describe('Phase 1 Core Operations Regressions (PRD-304 / PRD-306 / PRD-307 / PRD-309)', () => {
  // ─── PRD-304: Metric & Imperial Dual Unit Engine ─────────────────────────
  describe('PRD-304: Imperial DIM Weight, Boundary Snapping & Rate Card Scaling', () => {
    it('prevents 1.00 lb and 15.99 oz floating-point boundary drift and computes imperial L*W*H/139', () => {
      // Exact 1 lb -> kg -> lb must snap cleanly to 1 (never 1.0000001 jumping into 2 lb tier)
      expect(kgToLb(lbToKg(1))).toBe(1);
      expect(kgToOz(ozToKg(16))).toBe(16);
      expect(kgToOz(ozToKg(15.99))).toBeCloseTo(15.99, 2);

      // Box 12 in x 10 in x 10 in = 1200 in3 -> / 139 = 8.6331 lb vs actual 5 lb
      const imp = computeChargeableWeight({
        actualWeightKg: lbToKg(5),
        lengthCm: 12 * 2.54,
        widthCm: 10 * 2.54,
        heightCm: 10 * 2.54,
        dimDivisor: 139,
        unitSystem: 'IMPERIAL',
      });
      expect(imp.unitSystem).toBe('IMPERIAL');
      expect(imp.basis).toBe('VOLUMETRIC');
      expect(imp.chargeableWeightLb).toBeCloseTo(8.6331, 3);
      expect(cbmToCuft(1)).toBeCloseTo(35.3147, 3);
    });

    it('BillsService auto-matches WEIGHT_LB / PER_LB freight and PER_CUFT_DAY storage for US imperial cards', async () => {
      const prisma: any = {
        surcharge: { findMany: jest.fn(async () => []) },
        taxRate: { findMany: jest.fn(async () => []) },
        dictionary: { findMany: jest.fn(async () => []) },
        outboundOrder: {
          findMany: jest.fn(async () => [
            {
              id: 'ord-us-1',
              orderNo: 'OB-US-001',
              customerId: 'cust-us',
              warehouseId: 'wh-us',
              status: 'SHIPPED',
              shippedAt: new Date('2026-12-10T12:00:00Z'),
              carrier: 'USPS',
              recipientCountry: 'US',
              recipientProvince: 'CA',
              recipientZip: '90210',
              packageActualWeight: lbToKg(2), // 2.00 lb
              totalWeightKg: lbToKg(2),
              warehouse: { code: 'WH-US-LAX', address: 'US/CA/LosAngeles', timezone: 'UTC' },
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
        currency: { findMany: jest.fn(async () => [{ code: 'USD', exchangeRateToBase: 1 }]) },
        customer: { findUnique: jest.fn(async () => ({ customDimDivisor: null })) },
        vasWorkOrder: { findMany: jest.fn(async () => []) },
        inventorySnapshotRun: {
          findFirst: jest.fn(async () => ({ snapshotDate: new Date('2026-12-01T00:00:00Z') })),
          findMany: jest.fn(async () =>
            Array.from({ length: 31 }, (_, i) => ({ snapshotDate: new Date(Date.UTC(2026, 11, i + 1)) })),
          ),
        },
        inventoryDailySnapshot: {
          findMany: jest.fn(async () => [
            // 1 CBM = 35.3147 cu.ft @ $0.10/cu.ft/day = $3.53
            { id: 'sn-us', warehouseId: 'wh-us', inventoryId: 'inv-us', storageType: 'DROPSHIP', volumeCbm: 1, ageDays: 5, snapshotDate: new Date('2026-12-05T00:00:00Z') },
          ]),
          count: jest.fn(async () => 0),
        },
        lpnDailySnapshot: { findMany: jest.fn(async () => []) },
        warehouse: { findMany: jest.fn(async () => [{ id: 'wh-us', code: 'WH-US-LAX', address: 'US/CA/LosAngeles' }]) },
        inventoryTransaction: { count: jest.fn(async () => 1) },
      };

      const rateCards: any = {
        resolveDimPolicy: jest.fn(async () => ({ dimDivisor: 139, dimExemptionRatio: null, unitSystem: 'IMPERIAL' })),
        quote: jest.fn(async (dto: any) => {
          if (dto.type === 'FULFILLMENT' && dto.itemCode === 'OUTBOUND_HANDLING') {
            if (dto.tierBasis === 'WEIGHT_KG') throw new Error('no metric tier');
            if (dto.tierBasis === 'WEIGHT_LB') {
              return { rateCardName: 'US Ops', currency: 'USD', chargeUnit: 'PER_ORDER', quoteOnRequest: false, amount: 2.5 };
            }
          }
          if (dto.type === 'SHIPPING') {
            if (dto.tierBasis === 'WEIGHT_KG') throw new Error('no metric tier');
            if (dto.tierBasis === 'WEIGHT_LB') {
              // $3.00/lb * 2 lb = $6.00
              return { rateCardName: 'USPS Imperial', currency: 'USD', chargeUnit: 'PER_LB', quoteOnRequest: false, amount: Number((3 * (dto.quantity ?? 1)).toFixed(2)) };
            }
          }
          if (dto.type === 'STORAGE') {
            return {
              rateCardName: 'US CuFt Storage',
              currency: 'USD',
              chargeUnit: 'PER_CUFT_DAY',
              rangeStart: 0,
              rangeEnd: null,
              unitPrice: 0.1,
              quoteOnRequest: false,
              amount: 0.1,
            };
          }
          throw new Error('unmatched');
        }),
      };

      const svc = new BillsService(prisma, rateCards, { log: jest.fn() } as any);
      const res: any = await (svc as any).compute('cust-us', '2026-12', [], [], undefined, 'USD');
      const byType = new Map<string, any>(res.lines.map((l: any) => [l.feeType, l]));

      expect(byType.get('OUTBOUND_HANDLING')?.totalAmount).toBe(2.5);
      expect(byType.get('SHIPPING')?.totalAmount).toBe(6);
      expect(byType.get('STORAGE_DROPSHIP')?.totalAmount).toBe(3.53);
    });
  });

  // ─── PRD-306: Semi-Managed Platform Label Freight Exemption & Tracking Match ─
  describe('PRD-306: PLATFORM_PROVIDED Label Freight Exemption & Ship Tracking Guard', () => {
    it('exempts warehouse freight and bills optional PLATFORM_LABEL_PRINT_FEE for PLATFORM_PROVIDED orders', async () => {
      const prisma: any = {
        surcharge: { findMany: jest.fn(async () => []) },
        taxRate: { findMany: jest.fn(async () => []) },
        dictionary: { findMany: jest.fn(async () => []) },
        outboundOrder: {
          findMany: jest.fn(async () => [
            {
              id: 'ord-semi-1',
              orderNo: 'OB-TEMU-001',
              customerId: 'cust-1',
              warehouseId: 'wh-1',
              status: 'SHIPPED',
              shippedAt: new Date('2026-12-12T12:00:00Z'),
              carrier: 'TEMU_OFFICIAL',
              trackingNo: 'TMU123456789',
              recipientCountry: 'US',
              recipientProvince: 'CA',
              recipientZip: '90001',
              packageActualWeight: 1,
              totalWeightKg: 1,
              warehouse: { code: 'WH-1', address: 'US/CA/LA', timezone: 'UTC' },
              boxes: [{ id: 'b1' }],
              items: [{ requiredQty: 1, packedQty: 1, shippedQty: 1 }],
              labels: [{ id: 'lbl-1', source: 'PLATFORM_PROVIDED', status: 'ACTIVE', carrierAccount: null }],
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
        currency: { findMany: jest.fn(async () => [{ code: 'USD', exchangeRateToBase: 1 }]) },
        customer: { findUnique: jest.fn(async () => ({ customDimDivisor: null })) },
        vasWorkOrder: { findMany: jest.fn(async () => []) },
        inventorySnapshotRun: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
        inventoryDailySnapshot: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
        inventoryTransaction: { count: jest.fn(async () => 0) },
      };
      const rateCards: any = {
        resolveDimPolicy: jest.fn(async () => ({ dimDivisor: 5000, dimExemptionRatio: null })),
        quote: jest.fn(async (dto: any) => {
          if (dto.itemCode === 'OUTBOUND_HANDLING') {
            return { rateCardName: 'Ops', currency: 'USD', chargeUnit: 'PER_ORDER', quoteOnRequest: false, amount: 3.0 };
          }
          if (dto.itemCode === 'PLATFORM_LABEL_PRINT_FEE') {
            return { rateCardName: 'Extra', currency: 'USD', chargeUnit: 'PER_LABEL', quoteOnRequest: false, amount: 0.5 };
          }
          throw new Error('SHIPPING must not be called for PLATFORM_PROVIDED label');
        }),
      };

      const svc = new BillsService(prisma, rateCards, { log: jest.fn() } as any);
      const res: any = await (svc as any).compute('cust-1', '2026-12', [], [], undefined, 'USD');
      const byType = new Map<string, any>(res.lines.map((l: any) => [l.feeType, l]));

      expect(byType.has('SHIPPING')).toBe(false);
      expect(byType.get('OUTBOUND_HANDLING')?.totalAmount).toBe(3.0);
      expect(byType.get('PLATFORM_LABEL_PRINT_FEE')?.totalAmount).toBe(0.5);
      expect(res.total).toBe(3.5);
    });

    it('blocks ship() when scanned trackingNo mismatches bound PLATFORM_PROVIDED label trackingNo', async () => {
      const tx: any = {
        outboundOrder: {
          findUnique: jest.fn(async () => ({
            id: 'ord-semi-1',
            orderNo: 'OB-TEMU-001',
            warehouseId: 'wh-1',
            customerId: 'cust-1',
            status: 'PACKED',
            carrier: 'TEMU_OFFICIAL',
            trackingNo: 'TMU123456789',
            items: [],
          })),
        },
        orderIntercept: { findFirst: jest.fn(async () => null) },
        orderLabel: {
          findFirst: jest.fn(async () => ({ trackingNo: 'TMU123456789', fileName: 'temu.pdf' })),
        },
      };
      const prisma: any = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
      const svc = new OutboundOrdersService(prisma, { log: jest.fn() } as any, { record: jest.fn() } as any);

      await expect(
        svc.ship('ord-semi-1', { trackingNo: 'WRONG-TRACKING-999' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  // ─── PRD-307: Empty Pick-Bin Replenishment, Hard Reservation & Putaway Strategies ─
  describe('PRD-307: Empty Pick-Bin Replenishment & Consolidation Putaway', () => {
    it('replenishes a sold-out dedicated PICK bin (0 inventory rows) and hard-reserves source STORAGE stock', async () => {
      const storageInv = {
        id: 'inv-store-1',
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        productId: 'prod-1',
        locationId: 'loc-store-1',
        batchNo: 'LOT-A',
        availableQty: 100,
        frozenQty: 0,
        totalQty: 100,
        location: { id: 'loc-store-1', code: 'S-01-01' },
      };

      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        inventory: {
          updateMany: jest.fn(async ({ data }: any) => {
            storageInv.availableQty -= data.availableQty.decrement;
            storageInv.frozenQty += data.frozenQty.increment;
            return { count: 1 };
          }),
          findUniqueOrThrow: jest.fn(async () => ({ ...storageInv })),
        },
        replenishmentTask: {
          findFirst: jest.fn(async () => null),
          create: jest.fn(async ({ data }: any) => ({ id: 'rp-1', ...data })),
        },
      };

      const prisma: any = {
        location: {
          findMany: jest.fn(async () => [
            {
              id: 'loc-pick-1',
              code: 'P-01-01',
              warehouseId: 'wh-1',
              locationType: 'PICK',
              minQty: 10,
              maxQty: 40,
              dedicatedCustomerId: 'cust-1',
              dedicatedProductId: 'prod-1',
            },
          ]),
        },
        inventory: {
          findMany: jest.fn(async () => []), // COMPLETELY SOLD OUT EMPTY PICK BIN!
          findFirst: jest.fn(async () => storageInv),
        },
        replenishmentTask: { findFirst: jest.fn(async () => null) },
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };

      const invTx = { record: jest.fn(async () => undefined) };
      const opLog = { log: jest.fn(async () => undefined) };
      const svc = new ReplenishmentService(prisma, invTx as any, opLog as any);

      const res = await svc.scanAndGenerate({ warehouseId: 'wh-1' });
      expect(res.createdCount).toBe(1);
      expect(res.tasks[0].requestedQty).toBe(40);
      expect(res.tasks[0].reservedInventoryId).toBe('inv-store-1');
      expect(res.tasks[0].reservedQty).toBe(40);
      expect(storageInv.availableQty).toBe(60);
      expect(storageInv.frozenQty).toBe(40);
      expect(invTx.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'FREEZE', qtyChange: -40 }), tx);
    });

    it('recommends CONSOLIDATE_SAME_SKU_LOT and DIRECT_TO_PICK bins before falling back to empty bins', () => {
      const svc = new PutawayRulesService({} as any);
      const recs = svc.recommendForTasks(
        [
          { id: 't1', warehouseId: 'wh-1', itemType: 'FAST', customerId: 'c1', productId: 'p1', batchNo: 'B1', qty: 5 },
          { id: 't2', warehouseId: 'wh-1', itemType: 'BULK', customerId: 'c1', productId: 'p2', batchNo: 'B2', qty: 10 },
        ],
        [
          { warehouseId: 'wh-1', zone: 'A', strategy: 'DIRECT_TO_PICK', productCategory: 'FAST', priority: 20 },
          { warehouseId: 'wh-1', zone: 'B', strategy: 'CONSOLIDATE_SAME_SKU_LOT', productCategory: 'BULK', priority: 10 },
        ],
        [{ id: 'empty-1', code: 'E-01', warehouseId: 'wh-1', zone: 'B' }],
        {
          dedicatedPickBins: [
            { id: 'pick-1', code: 'P-01', warehouseId: 'wh-1', zone: 'A', dedicatedCustomerId: 'c1', dedicatedProductId: 'p1', maxQty: 20, currentQty: 5 },
          ],
          occupiedSameSkuBins: [
            { locationId: 'occ-1', locationCode: 'B-02', warehouseId: 'wh-1', zone: 'B', customerId: 'c1', productId: 'p2', batchNo: 'B2', currentQty: 10, maxQty: 50 },
          ],
        },
      );

      expect(recs.get('t1')?.recommendedLocationCode).toBe('P-01');
      expect(recs.get('t1')?.matchedStrategy).toBe('DIRECT_TO_PICK');
      expect(recs.get('t2')?.recommendedLocationCode).toBe('B-02');
      expect(recs.get('t2')?.matchedStrategy).toBe('CONSOLIDATE_SAME_SKU_LOT');
    });
  });

  // ─── PRD-309: StockCount Batched GROUP BY, Practical SoD & Scoped Serials ──
  describe('PRD-309: StockCount Batch Approval (Zero N+1), SoD & Scoped ProductSerial', () => {
    it('uses a single groupBy query instead of N per-line aggregates and enforces practical SoD', async () => {
      const groupByMock = jest.fn(async () => []);
      const aggregateMock = jest.fn();
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        stockCount: {
          findUnique: jest.fn(async () => ({
            id: 'sc-1',
            countNo: 'SC-261221-0001',
            warehouseId: 'wh-1',
            status: 'REVIEW',
            thresholdPct: 5,
            isOpening: false,
            startedAt: new Date('2026-12-21T00:00:00Z'),
            createdAt: new Date('2026-12-21T00:00:00Z'),
            lines: [
              {
                id: 'l1',
                inventoryId: 'inv-1',
                productId: 'p1',
                customerId: 'c1',
                locationId: 'loc-1',
                batchNo: null,
                snapshotQty: 10,
                countedQty: 10,
                recountQty: null,
                finalQty: 10,
                countedBy: 'whadmin@test.local',
                location: { code: 'A-01' },
                product: { sku: 'SKU-1' },
              },
            ],
          })),
          updateMany: jest.fn(async () => ({ count: 1 })),
          findUniqueOrThrow: jest.fn(async () => ({ id: 'sc-1', status: 'APPROVED' })),
        },
        stockCountLine: { updateMany: jest.fn(async () => ({ count: 1 })) },
        inventoryTransaction: { groupBy: groupByMock, aggregate: aggregateMock },
        inventory: { updateMany: jest.fn(async () => ({ count: 0 })) },
      };
      const prisma: any = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
      const opLog = { log: jest.fn(async () => undefined) };
      const svc = new StockCountsService(prisma, opLog as any, { record: jest.fn() } as any);

      // Non-SUPER_ADMIN self-approval must be rejected by SoD
      await expect(
        svc.approve('sc-1', {}, { sub: 'u1', email: 'whadmin@test.local', role: 'WAREHOUSE_ADMIN' }),
      ).rejects.toThrow(ForbiddenException);

      // SUPER_ADMIN self-approval succeeds with SoD_OVERRIDE audit log and single groupBy (0 aggregate calls!)
      const okRes = await svc.approve('sc-1', {}, { sub: 'sa1', email: 'whadmin@test.local', role: 'SUPER_ADMIN' });
      expect(okRes.status).toBe('APPROVED');
      expect(groupByMock).toHaveBeenCalledTimes(1);
      expect(aggregateMock).not.toHaveBeenCalled();
      expect(opLog.log).toHaveBeenCalledWith(
        expect.objectContaining({
          afterData: expect.objectContaining({ sodOverride: true }),
        }),
        tx,
      );
    });

    it('enforces practical SoD on RateCardsService.approve() (blocks FINANCE self-approve, logs SUPER_ADMIN override)', async () => {
      const card = {
        id: 'rc-1',
        name: 'Test Card',
        type: 'FULFILLMENT',
        status: 'PENDING_REVIEW',
        isDefault: false,
        submittedBy: 'fin-1',
        reviewNote: null,
        items: [{ id: 'it-1', itemCode: 'OUTBOUND_HANDLING', tierBasis: 'NONE', chargeUnit: 'PER_ORDER', unitPrice: 3, quoteOnRequest: false, rangeStart: null, rangeEnd: null }],
      };
      const prisma: any = {
        rateCard: {
          findUnique: jest.fn(async () => card),
          update: jest.fn(async ({ data }: any) => ({ ...card, ...data })),
        },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };
      const opLog = { log: jest.fn(async () => undefined) };
      const svc = new RateCardsService(prisma, opLog as any);

      await expect(svc.approve('rc-1', 'ok', 'fin-1', 'FINANCE')).rejects.toThrow(ForbiddenException);

      const approved = await svc.approve('rc-1', 'solo admin override', 'fin-1', 'SUPER_ADMIN');
      expect(approved.status).toBe('ACTIVE');
      expect(opLog.log).toHaveBeenCalledWith(
        expect.objectContaining({
          afterData: expect.objectContaining({ sodOverride: true }),
        }),
        prisma,
      );
    });

    it('scopes ProductSerial duplicate check to (customerId, productId, serialNo)', async () => {
      const findMany = jest.fn(async () => []);
      const createMany = jest.fn(async () => ({ count: 1 }));
      const tx: any = { productSerial: { findMany, createMany } };
      const svc = new SerialsService({} as any, { log: jest.fn() } as any);

      await svc.registerReceivedSerialsInTx(tx, {
        warehouseId: 'wh-1',
        customerId: 'cust-B',
        productId: 'prod-B',
        receivingOrderId: 'rec-1',
        serialNos: ['SN-0001'],
      });

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { customerId: 'cust-B', productId: 'prod-B', serialNo: { in: ['SN-0001'] } },
        }),
      );
    });
  });

  // ─── Security & Review Hardening Regressions ────────────────────────────
  describe('Zero-Trust Review Regressions (Label objectKey, Replenishment Over-Pick, Wave Cron)', () => {
    it('never writes client-supplied labelUrl to OrderLabel.objectKey and blocks cross-warehouse objectKey reads in PrintingService', async () => {
      const createdLabels: any[] = [];
      const erpPrisma: any = {
        outboundOrder: {
          findFirst: jest.fn(async () => ({
            id: 'ord-1',
            orderNo: 'OUT-001',
            warehouseId: 'wh-1',
            customerId: 'cust-1',
            status: 'ALLOCATED',
            carrier: 'UPS',
          })),
          update: jest.fn(async () => ({})),
        },
        orderLabel: {
          updateMany: jest.fn(async () => ({ count: 0 })),
          create: jest.fn(async ({ data }: any) => {
            createdLabels.push(data);
            return { id: 'lbl-1', ...data };
          }),
        },
        $transaction: jest.fn(async (fn: any) => fn(erpPrisma)),
      };
      const erpSvc = new ErpConnectorsService(
        erpPrisma,
        { log: jest.fn(async () => undefined) } as any,
        {} as any,
        {} as any,
        {} as any,
      );

      // Missing contentBase64 (even with attacker-injected labelUrl) MUST be rejected
      await expect(
        erpSvc.erpUploadPlatformLabel(
          'cust-1',
          'OUT-001',
          { trackingNo: 'TRK-1', labelUrl: 'labels/wh-2/OUT-999/secret.pdf' } as any,
          { sub: 'erp-key-1' },
        ),
      ).rejects.toThrow(BadRequestException);

      // Valid Base64 succeeds and ALWAYS sets objectKey = null (never attacker-controlled)
      await erpSvc.erpUploadPlatformLabel(
        'cust-1',
        'OUT-001',
        {
          trackingNo: 'TRK-1',
          format: 'ZPL',
          contentBase64: Buffer.from('^XA^FDTEST^FS^XZ').toString('base64'),
          labelUrl: 'labels/wh-2/OUT-999/secret.pdf',
        } as any,
        { sub: 'erp-key-1' },
      );
      expect(createdLabels[0].objectKey).toBeNull();

      // Defense-in-depth: PrintingService refuses cross-warehouse or non-labels/ objectKey
      const getBuffer = jest.fn();
      const printPrisma: any = {
        outboundOrder: {
          findUnique: jest.fn(async () => ({
            id: 'ord-1',
            orderNo: 'OUT-001',
            warehouseId: 'wh-1',
            customer: { code: 'C1', name: 'C1' },
            items: [],
            labels: [{ format: 'PDF', contentBase64: null, objectKey: 'labels/wh-2/OUT-999/secret.pdf' }],
          })),
        },
        printLog: { count: jest.fn(async () => 0), create: jest.fn() },
      };
      const printing = new PrintingService(
        printPrisma,
        { log: jest.fn() } as any,
        {} as any,
        { getBuffer } as any,
      );
      await expect(
        printing.printDocument({ docType: 'SHIPPING_LABEL', entityId: 'ord-1', format: 'PDF' } as any, { sub: 'op-1' } as any),
      ).rejects.toThrow(BadRequestException);
      expect(getBuffer).not.toHaveBeenCalled();
    });

    it('consumes reserved frozenQty + extra availableQty atomically on replenishment over-pick (zero frozenQty leak)', async () => {
      const invUpdateCalls: any[] = [];
      const tx: any = {
        replenishmentTask: {
          findUnique: jest.fn(async () => ({
            id: 'rep-1',
            taskNo: 'REP-001',
            warehouseId: 'wh-1',
            customerId: 'cust-1',
            productId: 'prod-1',
            fromLocationId: 'loc-s1',
            toLocationId: 'loc-p1',
            requestedQty: 15,
            status: 'PENDING',
            reservedInventoryId: 'inv-src-1',
            reservedQty: 10,
            fromLocation: { code: 'S-01' },
            toLocation: { code: 'P-01' },
            product: { sku: 'SKU-1' },
          })),
          updateMany: jest.fn(async () => ({ count: 1 })),
          findUniqueOrThrow: jest.fn(async () => ({ id: 'rep-1', status: 'COMPLETED', movedQty: 12 })),
        },
        inventory: {
          findUnique: jest.fn(async () => ({
            id: 'inv-src-1',
            warehouseId: 'wh-1',
            customerId: 'cust-1',
            productId: 'prod-1',
            storageType: 'PIECE',
            inboundDate: new Date('2026-12-01'),
            expiryDate: null,
            batchNo: 'B1',
            availableQty: 10,
            frozenQty: 10,
            totalQty: 20,
          })),
          updateMany: jest.fn(async (args: any) => {
            invUpdateCalls.push(args);
            return { count: 1 };
          }),
          findUniqueOrThrow: jest.fn(async () => ({
            id: 'inv-src-1',
            availableQty: 8,
            frozenQty: 0,
            totalQty: 8,
          })),
          findFirst: jest.fn(async () => null),
          create: jest.fn(async () => ({ id: 'inv-dest-1', availableQty: 12, totalQty: 12 })),
          aggregate: jest.fn(async () => ({ _sum: { totalQty: 8 } })),
        },
        location: { update: jest.fn(async () => ({})) },
      };
      const prisma: any = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
      const svc = new ReplenishmentService(
        prisma,
        { record: jest.fn(async () => undefined) } as any,
        { log: jest.fn(async () => undefined) } as any,
      );

      // Over-pick qty = 12 > reservedQty = 10 -> MUST release all 10 frozenQty + deduct 2 availableQty
      await svc.execute('rep-1', { movedQty: 12 }, { sub: 'op-1' });
      expect(invUpdateCalls).toHaveLength(1);
      expect(invUpdateCalls[0]).toEqual({
        where: { id: 'inv-src-1', frozenQty: { gte: 10 }, availableQty: { gte: 2 }, totalQty: { gte: 12 } },
        data: { frozenQty: { decrement: 10 }, availableQty: { decrement: 2 }, totalQty: { decrement: 12 } },
      });
    });

    it('enforces 5-field scheduleCron, warehouse timezone, and window dedup in WavesService.runDueTemplates()', async () => {
      expect(isValidCronExpression('0 10,14 * * *')).toBe(true);
      expect(isValidCronExpression('invalid cron')).toBe(false);

      // 10:05 America/Los_Angeles (PST = UTC-8 in Dec) => 18:05 UTC -> matches '0 10,14 * * *' within 10-min window
      const tenOhFiveLA = new Date('2026-12-21T18:05:00Z');
      expect(
        isWaveTemplateDue({
          scheduleCron: '0 10,14 * * *',
          lastRunAt: null,
          timezone: 'America/Los_Angeles',
          now: tenOhFiveLA,
          windowMinutes: 10,
        }),
      ).toBe(true);

      // Already ran at 10:01 LA (18:01 UTC) -> deduped within same 10:00 window!
      expect(
        isWaveTemplateDue({
          scheduleCron: '0 10,14 * * *',
          lastRunAt: new Date('2026-12-21T18:01:00Z'),
          timezone: 'America/Los_Angeles',
          now: tenOhFiveLA,
          windowMinutes: 10,
        }),
      ).toBe(false);

      // 10:25 LA (18:25 UTC) -> outside 10-min window after 10:00 -> NOT due
      const tenTwentyFiveLA = new Date('2026-12-21T18:25:00Z');
      expect(
        isWaveTemplateDue({
          scheduleCron: '0 10,14 * * *',
          lastRunAt: null,
          timezone: 'America/Los_Angeles',
          now: tenTwentyFiveLA,
          windowMinutes: 10,
        }),
      ).toBe(false);

      // End-to-end WavesService.runDueTemplates(): skips non-due template, executes only due template
      const updateTemplateMock = jest.fn(async () => ({}));
      const prisma: any = {
        waveTemplate: {
          findMany: jest.fn(async () => [
            {
              id: 'tpl-due',
              warehouseId: 'wh-la',
              name: 'LA 10AM Cutoff',
              strategy: 'PICK_AND_PASS',
              carrier: null,
              orderShape: 'ALL',
              platformChannel: null,
              maxOrders: 50,
              cutoffHoursAhead: null,
              scheduleCron: '0 10,14 * * *',
              isActive: true,
              lastRunAt: null,
              warehouse: { timezone: 'America/Los_Angeles' },
            },
            {
              id: 'tpl-later',
              warehouseId: 'wh-la',
              name: 'LA 5PM Cutoff',
              strategy: 'PICK_AND_PASS',
              carrier: null,
              orderShape: 'ALL',
              platformChannel: null,
              maxOrders: 50,
              cutoffHoursAhead: null,
              scheduleCron: '0 17 * * *',
              isActive: true,
              lastRunAt: null,
              warehouse: { timezone: 'America/Los_Angeles' },
            },
          ]),
          update: updateTemplateMock,
        },
        outboundOrder: { findMany: jest.fn(async () => []) },
      };
      const wavesSvc = new WavesService(prisma, { log: jest.fn() } as any);
      const summary = await wavesSvc.runDueTemplates(tenOhFiveLA);
      expect(summary.evaluatedTemplates).toBe(2);
      expect(summary.dueTemplates).toBe(1);
      expect(summary.skippedTemplates).toBe(1);
      expect(updateTemplateMock).toHaveBeenCalledTimes(1);
      expect(updateTemplateMock).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'tpl-due' } }),
      );
    });
  });

  // ─── Phase 1 Closeout Regressions (PRD-308 / PRD-307 / PRD-309) ─────────
  describe('Phase 1 Closeout (English Commercial Invoice, Wave Urgent Replenish, PDA Blind Count)', () => {
    it('exports English XLSX sheets & translated fee descriptions when Customer.invoiceLocale is en-US', async () => {
      const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'wms-en-inv-'));
      try {
        const bill = {
          id: 'bill-en-1',
          billNo: 'BILL-202612-EN01',
          period: '2026-12',
          currency: 'USD',
          status: 'unpaid',
          isProvisional: false,
          amount: 120,
          paidAmount: 0,
          dueDate: new Date('2027-01-15T00:00:00Z'),
          paidAt: null,
          finalizedAt: new Date('2026-12-21T00:00:00Z'),
          taxRegistrationNo: null,
          warnings: [],
          createdAt: new Date('2026-12-21T00:00:00Z'),
          customer: {
            code: 'C-US',
            name: 'Acme US Brand LLC',
            email: 'ap@acme.invalid',
            billingCurrency: 'USD',
            invoiceLocale: 'en-US',
          },
          items: [
            {
              kind: 'BASE',
              feeType: 'OUTBOUND_HANDLING',
              description: '出库操作费',
              qty: 40,
              unitPrice: 3,
              totalAmount: 120,
              isProvisional: false,
            },
          ],
        };
        const prismaMock: any = {
          customerBill: { findMany: jest.fn(async () => [bill]) },
          billTemplate: { findFirst: jest.fn(async () => null) },
          systemBranding: { findUnique: jest.fn(async () => ({ brandName: 'Cherry WMS', invoiceFooter: 'Thank you.', supportEmail: null })) },
          billChargeDetail: { groupBy: jest.fn(async () => []), findMany: jest.fn(async () => []) },
        };
        const handler = new BillExportHandler(prismaMock);
        const xlsxPath = path.join(tmpDir, 'en-invoice.xlsx');
        await handler.writeToFile(
          { filters: { billId: 'bill-en-1' } },
          'XLSX',
          { actorId: 'u-fin', actorRole: 'FINANCE', visibility: 'STAFF', customerId: null, warehouseId: null, timezone: 'America/Los_Angeles' },
          xlsxPath,
          async () => undefined,
        );
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.readFile(xlsxPath);
        expect(wb.worksheets.map((w) => w.name)).toEqual(['Invoice Summary', 'Fee Summary']);
        const feeSheet = wb.getWorksheet('Fee Summary')!;
        const row2 = (feeSheet.getRow(2).values as unknown[]).map((v) => String(v ?? ''));
        expect(row2.some((v) => v === 'Outbound Pick & Pack Handling')).toBe(true);
      } finally {
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it('triggers URGENT wave shortfall replenishment with atomic STORAGE freeze when WavesService.release() sees PICK deficit', async () => {
      const storageUpdateCalls: any[] = [];
      const createdRepTasks: any[] = [];
      const repTx: any = {
        $executeRaw: jest.fn(async () => 1),
        inventory: {
          updateMany: jest.fn(async (args: any) => {
            storageUpdateCalls.push(args);
            return { count: 1 };
          }),
          findUniqueOrThrow: jest.fn(async () => ({ id: 'inv-s1', availableQty: 30, frozenQty: 20, totalQty: 50 })),
        },
        replenishmentTask: {
          findFirst: jest.fn(async () => null),
          create: jest.fn(async ({ data }: any) => {
            createdRepTasks.push(data);
            return { id: 'rp-urgent-1', ...data };
          }),
        },
      };
      const repPrisma: any = {
        location: {
          findFirst: jest.fn(async () => ({ id: 'loc-pick-1', code: 'P-01', warehouseId: 'wh-1', minQty: 5, maxQty: 20 })),
        },
        inventory: {
          aggregate: jest.fn(async () => ({ _sum: { availableQty: 2 } })),
          findFirst: jest.fn(async () => ({
            id: 'inv-s1',
            locationId: 'loc-stor-1',
            availableQty: 50,
            location: { code: 'S-01' },
          })),
        },
        replenishmentTask: { findFirst: jest.fn(async () => null) },
        $transaction: jest.fn(async (fn: any) => fn(repTx)),
      };
      const repSvc = new ReplenishmentService(
        repPrisma,
        { record: jest.fn(async () => undefined) } as any,
        { log: jest.fn(async () => undefined) } as any,
      );

      const waveTx: any = {
        wave: {
          findUnique: jest.fn(async () => ({
            id: 'w-1',
            waveNo: 'WV-261221-0001',
            warehouseId: 'wh-1',
            status: 'PENDING',
            waveOrders: [
              {
                outboundOrder: {
                  id: 'o-1',
                  orderNo: 'OB-1',
                  customerId: 'c-1',
                  status: 'WAVE_ASSIGNED',
                  pickingStartedAt: null,
                  items: [{ productId: 'p-1', requiredQty: 10 }],
                },
              },
            ],
          })),
          updateMany: jest.fn(async () => ({ count: 1 })),
          findUniqueOrThrow: jest.fn(async () => ({ id: 'w-1', waveNo: 'WV-261221-0001', status: 'RELEASED' })),
        },
        outboundOrder: { updateMany: jest.fn(async () => ({ count: 1 })) },
      };
      const wavePrisma: any = { $transaction: jest.fn(async (fn: any) => fn(waveTx)) };
      const wavesSvc = new WavesService(wavePrisma, { log: jest.fn(async () => undefined) } as any, repSvc);

      const released = await wavesSvc.release('w-1');
      expect(released.status).toBe('RELEASED');
      expect(released.triggeredReplenishments).toHaveLength(1);
      expect(storageUpdateCalls[0].data).toEqual({
        availableQty: { decrement: 18 },
        frozenQty: { increment: 18 },
      });
      expect(createdRepTasks[0].triggerReason).toContain('URGENT_WAVE_SHORTFALL:WV-261221-0001');
    });

    it('records PDA blind stock count by countNo without leaking snapshotQty or varianceQty', async () => {
      const lineUpdates: any[] = [];
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        stockCount: {
          findUnique: jest.fn(async () => null),
          findFirst: jest.fn(async () => ({
            id: 'sc-99',
            countNo: 'SC-261221-0099',
            warehouseId: 'wh-1',
            status: 'COUNTING',
            lines: [
              {
                id: 'line-1',
                status: 'PENDING',
                countedQty: null,
                snapshotQty: 42,
                location: { code: 'A-01-01' },
                product: { sku: 'SKU-BLIND-1', barcode: 'BC-1' },
              },
            ],
          })),
        },
        stockCountLine: {
          update: jest.fn(async (args: any) => {
            lineUpdates.push(args);
            return {};
          }),
        },
      };
      const prisma: any = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
      const svc = new StockCountsService(prisma, { log: jest.fn(async () => undefined) } as any, {} as any);

      const res = await svc.submitPdaBlindCount(
        'SC-261221-0099',
        { locationCode: 'a-01-01', sku: 'sku-blind-1', countedQty: 40 },
        { sub: 'op-1', email: 'op@test.local', role: 'OPERATOR' },
      );

      expect(res.blind).toBe(true);
      expect(res.recordedQty).toBe(40);
      expect((res as any).snapshotQty).toBeUndefined();
      expect((res as any).varianceQty).toBeUndefined();
      expect(lineUpdates[0].data).toMatchObject({ countedQty: 40, finalQty: 40, varianceQty: -2, status: 'COUNTED' });
    });

    it('uses resolved order.id (never receivingNo param) for updates & audit logs when receive() is called by receivingNo', async () => {
      const opLogMock = { log: jest.fn(async () => undefined) };
      const orderUpdateManyCalls: any[] = [];
      const orderFindOrThrowCalls: any[] = [];
      const tx: any = {
        receivingOrder: {
          findUnique: jest.fn(async () => null),
          findFirst: jest.fn(async () => ({
            id: 'rec-uuid-001',
            receivingNo: 'IN-261221-0001',
            warehouseId: 'wh-1',
            customerId: 'c-1',
            status: 'CHECKING',
            actualQuantity: 0,
            items: [
              {
                id: 'ri-1',
                productId: 'p-1',
                expectedQty: 10,
                receivedQty: 0,
                overReceivedQty: 0,
                damagedQty: 0,
                product: { sku: 'SKU-RCV', isLotControlled: false, isExpiryControlled: false, hasSerialNumber: false },
              },
            ],
          })),
          updateMany: jest.fn(async (args: any) => {
            orderUpdateManyCalls.push(args);
            // Strictly simulate Postgres PK match: only returns count=1 when where.id === 'rec-uuid-001'
            return { count: args?.where?.id === 'rec-uuid-001' ? 1 : 0 };
          }),
          findUniqueOrThrow: jest.fn(async (args: any) => {
            orderFindOrThrowCalls.push(args);
            if (args?.where?.id !== 'rec-uuid-001') throw new Error('Wrong PK used');
            return { id: 'rec-uuid-001', receivingNo: 'IN-261221-0001', actualQuantity: 4 };
          }),
        },
        receivingItem: {
          updateMany: jest.fn(async () => ({ count: 1 })),
          findUniqueOrThrow: jest.fn(async () => ({ id: 'ri-1', receivedQty: 4, overReceivedQty: 0, damagedQty: 0 })),
        },
      };
      const prisma: any = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
      const svc = new ReceivingOrdersService(prisma, opLogMock as any);

      const res = await svc.receive('IN-261221-0001', { sku: 'SKU-RCV', qty: 4 });
      expect(res.receivingNo).toBe('IN-261221-0001');
      expect(res.orderActualQty).toBe(4);
      expect(orderUpdateManyCalls[0].where.id).toBe('rec-uuid-001');
      expect(orderFindOrThrowCalls[0].where.id).toBe('rec-uuid-001');
      expect(opLogMock.log).toHaveBeenCalledWith(
        expect.objectContaining({ entityId: 'rec-uuid-001' }),
        tx,
      );
    });

    it('refuses ambiguous multi-batch PDA blind count without batchNo and disambiguates cleanly when batchNo is provided', async () => {
      const updatedLineIds: string[] = [];
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        stockCount: {
          findUnique: jest.fn(async () => ({
            id: 'sc-mix',
            countNo: 'SC-261221-MIX',
            warehouseId: 'wh-1',
            status: 'COUNTING',
            lines: [
              {
                id: 'line-lot-a',
                status: 'PENDING',
                countedQty: null,
                snapshotQty: 10,
                batchNo: 'LOT-A',
                location: { code: 'A-01' },
                product: { sku: 'SKU-MIX', barcode: null },
              },
              {
                id: 'line-lot-b',
                status: 'PENDING',
                countedQty: null,
                snapshotQty: 20,
                batchNo: 'LOT-B',
                location: { code: 'A-01' },
                product: { sku: 'SKU-MIX', barcode: null },
              },
            ],
          })),
        },
        stockCountLine: {
          update: jest.fn(async (args: any) => {
            updatedLineIds.push(args.where.id);
            return {};
          }),
        },
      };
      const prisma: any = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
      const svc = new StockCountsService(prisma, { log: jest.fn(async () => undefined) } as any, {} as any);

      // Ambiguous call without batchNo MUST throw BadRequestException (never silently overwrite line 1)
      await expect(
        svc.submitPdaBlindCount('sc-mix', { locationCode: 'A-01', sku: 'SKU-MIX', countedQty: 18 }),
      ).rejects.toThrow(BadRequestException);
      expect(updatedLineIds).toHaveLength(0);

      // Providing batchNo disambiguates and updates ONLY line-lot-b
      const okRes = await svc.submitPdaBlindCount('sc-mix', {
        locationCode: 'A-01',
        sku: 'SKU-MIX',
        batchNo: 'LOT-B',
        countedQty: 18,
      });
      expect(okRes.lineId).toBe('line-lot-b');
      expect(updatedLineIds).toEqual(['line-lot-b']);
    });

    it('maps authoritative BillsService feeType codes to English descriptions and defaults omitted invoiceLocale to en-US', async () => {
      const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'wms-en-feetypes-'));
      try {
        const bill = {
          id: 'bill-en-2',
          billNo: 'BILL-202612-EN02',
          period: '2026-12',
          currency: 'USD',
          status: 'unpaid',
          isProvisional: false,
          amount: 250,
          paidAmount: 0,
          dueDate: new Date('2027-01-15T00:00:00Z'),
          paidAt: null,
          finalizedAt: null,
          taxRegistrationNo: null,
          warnings: [],
          createdAt: new Date('2026-12-21T00:00:00Z'),
          // Omit invoiceLocale -> must default to en-US matching schema.prisma
          customer: { code: 'C-DEF', name: 'Default Locale Corp', email: null, billingCurrency: 'USD' },
          items: [
            { kind: 'BASE', feeType: 'SHIPPING', description: '基础运费', qty: 1, unitPrice: 100, totalAmount: 100, isProvisional: false },
            { kind: 'BASE', feeType: 'STORAGE_DROPSHIP', description: '仓储费（一件代发）', qty: 1, unitPrice: 50, totalAmount: 50, isProvisional: false },
            { kind: 'SURCHARGE', feeType: 'ODA_REMOTE', description: '偏远地区附加费 (ODA)', qty: 1, unitPrice: 25, totalAmount: 25, isProvisional: false },
            { kind: 'BASE', feeType: 'PACKAGING_MATERIAL', description: '包材耗材费', qty: 1, unitPrice: 15, totalAmount: 15, isProvisional: false },
            { kind: 'BASE', feeType: 'OVER_RECEIPT_COUNT', description: '入库超收清点费', qty: 1, unitPrice: 10, totalAmount: 10, isProvisional: false },
            { kind: 'BASE', feeType: 'MANUAL_RECEIVABLE', description: '手工应收/调账费', qty: 1, unitPrice: 50, totalAmount: 50, isProvisional: false },
          ],
        };
        const prismaMock: any = {
          customerBill: { findMany: jest.fn(async () => [bill]) },
          billTemplate: { findFirst: jest.fn(async () => null) },
          systemBranding: { findUnique: jest.fn(async () => null) },
          billChargeDetail: { groupBy: jest.fn(async () => []), findMany: jest.fn(async () => []) },
        };
        const handler = new BillExportHandler(prismaMock);
        const xlsxPath = path.join(tmpDir, 'en-feetypes.xlsx');
        await handler.writeToFile(
          { filters: { billId: 'bill-en-2' } },
          'XLSX',
          { actorId: 'u-fin', actorRole: 'FINANCE', visibility: 'STAFF', customerId: null, warehouseId: null, timezone: 'UTC' },
          xlsxPath,
          async () => undefined,
        );
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.readFile(xlsxPath);
        expect(wb.worksheets.map((w) => w.name)).toEqual(['Invoice Summary', 'Fee Summary']);
        const feeSheet = wb.getWorksheet('Fee Summary')!;
        const descriptions: string[] = [];
        feeSheet.eachRow((row, rowNumber) => {
          if (rowNumber >= 2) descriptions.push(String(row.getCell(7).value ?? ''));
        });
        expect(descriptions).toEqual([
          'Last-Mile Carrier Shipping Freight',
          'Daily Warehouse Storage Fee (Dropship)',
          'Out-of-Delivery-Area (ODA) Surcharge',
          'Packaging Material Consumption',
          'Inbound Over-Receipt Counting Fee',
          'Manual Billing Adjustment',
        ]);
      } finally {
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
