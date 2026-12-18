import { BadRequestException, ConflictException } from '@nestjs/common';
import { StaleStateException } from '../common/stale-state.exception';
import { CarrierReconciliationService } from './carrier-reconciliation.service';

describe('P1-3 Regression: Carrier Cost Card, CSV Auto-Reconciliation, Clawback & Margin P&L', () => {
  function buildHarness() {
    const batches: any[] = [];
    const linesStore: any[] = [];
    const manualCharges: any[] = [];

    const prisma: any = {
      outboundOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ord-1',
            orderNo: 'OUT-260501-0001',
            trackingNo: '1Z-DIM-001',
            trackingNo1: null,
            carrier: 'UPS',
            warehouseId: 'wh-1',
            customerId: 'cust-1',
            recipientZip: 'V6V 1A1',
            packageBillingWeight: 1.5,
            packageActualWeight: 1.4,
            totalWeightKg: 1.4,
            fee: null,
            shippedAt: new Date('2026-05-05T10:00:00Z'),
            createdAt: new Date('2026-05-05T08:00:00Z'),
            customer: { id: 'cust-1', code: 'C01', name: 'Alpha Brand', billingCurrency: 'CAD' },
            warehouse: { id: 'wh-1', code: 'YVR', name: 'Vancouver' },
            labels: [
              {
                id: 'lbl-1',
                trackingNo: '1Z-DIM-001',
                carrierAccountId: 'acct-wh',
                carrierQuotedCost: 9.5,
                costCurrency: 'CAD',
                status: 'ACTIVE',
              },
            ],
          },
          {
            id: 'ord-2',
            orderNo: 'OUT-260501-0002',
            trackingNo: '1Z-OVERBILL-002',
            trackingNo1: null,
            carrier: 'UPS',
            warehouseId: 'wh-1',
            customerId: 'cust-2',
            recipientZip: 'M5V 2T6',
            packageBillingWeight: 2.0,
            packageActualWeight: 2.0,
            totalWeightKg: 2.0,
            fee: null,
            shippedAt: new Date('2026-05-06T10:00:00Z'),
            createdAt: new Date('2026-05-06T08:00:00Z'),
            customer: { id: 'cust-2', code: 'C02', name: 'Beta Store', billingCurrency: 'CAD' },
            warehouse: { id: 'wh-1', code: 'YVR', name: 'Vancouver' },
            labels: [
              {
                id: 'lbl-2',
                trackingNo: '1Z-OVERBILL-002',
                carrierAccountId: 'acct-wh',
                carrierQuotedCost: 9.0,
                costCurrency: 'CAD',
                status: 'ACTIVE',
              },
            ],
          },
          {
            id: 'ord-3',
            orderNo: 'OUT-260501-0003',
            trackingNo: '1Z-BYOA-003',
            trackingNo1: null,
            carrier: 'UPS',
            warehouseId: 'wh-1',
            customerId: 'cust-1',
            recipientZip: 'V6V 1A1',
            packageBillingWeight: 1.0,
            packageActualWeight: 1.0,
            totalWeightKg: 1.0,
            fee: null,
            shippedAt: new Date('2026-05-07T10:00:00Z'),
            createdAt: new Date('2026-05-07T08:00:00Z'),
            customer: { id: 'cust-1', code: 'C01', name: 'Alpha Brand', billingCurrency: 'CAD' },
            warehouse: { id: 'wh-1', code: 'YVR', name: 'Vancouver' },
            labels: [
              {
                id: 'lbl-3',
                trackingNo: '1Z-BYOA-003',
                carrierAccountId: 'acct-cust',
                carrierQuotedCost: 8.0,
                costCurrency: 'CAD',
                status: 'ACTIVE',
              },
            ],
          },
        ]),
      },
      orderLabel: { findMany: jest.fn().mockResolvedValue([]) },
      carrierAccount: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'acct-wh', ownerType: 'WAREHOUSE', name: 'Warehouse UPS Master' },
          { id: 'acct-cust', ownerType: 'CUSTOMER', name: 'Alpha Own UPS' },
        ]),
      },
      billChargeDetail: {
        findMany: jest.fn().mockResolvedValue([
          // ord-1 already billed at 12.00 CAD total freight (10.00 shipping + 2.00 fuel); ord-2 unbilled yet
          { sourceId: 'ord-1', feeType: 'SHIPPING', kind: 'BASE', amount: 10.0 },
          { sourceId: 'ord-1', feeType: 'FUEL_SURCHARGE', kind: 'SURCHARGE', amount: 2.0 },
        ]),
      },
      carrierBillImport: {
        findUnique: jest.fn(async ({ where }: any) => batches.find((b) => b.id === where.id) ?? null),
        findMany: jest.fn(async () => batches),
        update: jest.fn(async ({ where, data }: any) => {
          const b = batches.find((x) => x.id === where.id)!;
          if (data.clawbackGenerated?.increment) {
            b.clawbackGenerated = Number(b.clawbackGenerated ?? 0) + data.clawbackGenerated.increment;
          }
          if (data.status) b.status = data.status;
          if (data.closedAt) b.closedAt = data.closedAt;
          return b;
        }),
      },
      carrierBillLine: {
        findMany: jest.fn(async ({ where }: any) => {
          return linesStore.filter((l) => {
            if (where?.importId && typeof where.importId === 'string' && l.importId !== where.importId) return false;
            if (where?.importId?.in && !where.importId.in.includes(l.importId)) return false;
            if (where?.id?.in && !where.id.in.includes(l.id)) return false;
            return true;
          });
        }),
      },
      $transaction: jest.fn(async (cb: any) =>
        cb({
          $executeRaw: jest.fn().mockResolvedValue(1),
          carrierBillImport: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: jest.fn(async ({ data }: any) => {
              const id = `cbi-${batches.length + 1}`;
              const createdLines = (data.lines?.create ?? []).map((l: any, idx: number) => ({
                id: `cbl-${linesStore.length + idx + 1}`,
                importId: id,
                clawbackManualChargeId: null,
                clawbackManualChargeNo: null,
                clawbackAmount: null,
                ...l,
              }));
              linesStore.push(...createdLines);
              const batch = { id, ...data, lines: createdLines, createdAt: new Date() };
              batches.push(batch);
              return batch;
            }),
            update: jest.fn(async ({ where, data }: any) => {
              const b = batches.find((x) => x.id === where.id)!;
              if (data.clawbackGenerated?.increment) {
                b.clawbackGenerated = Number(b.clawbackGenerated ?? 0) + data.clawbackGenerated.increment;
              }
              return b;
            }),
          },
          carrierBillLine: {
            findMany: jest.fn(async ({ where }: any) =>
              linesStore.filter(
                (l) => l.importId === where.importId && (!where.id?.in || where.id.in.includes(l.id)),
              ),
            ),
            updateMany: jest.fn(async ({ where, data }: any) => {
              const target = linesStore.find(
                (l) => l.id === where.id && l.clawbackManualChargeId === null,
              );
              if (!target) return { count: 0 };
              Object.assign(target, data);
              return { count: 1 };
            }),
          },
          manualCharge: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: jest.fn(async ({ data }: any) => {
              const row = { id: `mc-${manualCharges.length + 1}`, ...data };
              manualCharges.push(row);
              return row;
            }),
          },
        }),
      ),
    };

    const rateCards: any = {
      quote: jest.fn(async (req: any) => {
        // SELL card quotes
        if (req.cardRole === 'SELL') {
          if (req.customerId === 'cust-1' && req.value >= 3.5) {
            return { amount: 18.0, quoteOnRequest: false }; // re-quoted SELL at 4.0kg
          }
          if (req.customerId === 'cust-2') {
            return { amount: 15.0, quoteOnRequest: false }; // unbilled ord-2 SELL estimate
          }
        }
        // COST card quotes
        if (req.cardRole === 'COST') {
          if (req.value >= 3.5) return { amount: 17.5, quoteOnRequest: false };
          return { amount: 9.0, quoteOnRequest: false };
        }
        return null;
      }),
    };

    const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new CarrierReconciliationService(prisma, opLog, rateCards);
    return { svc, batches, linesStore, manualCharges, opLog };
  }

  it('reconciles DIM_JUMP + EXTRA_SURCHARGE (SELL requote + markup), CARRIER_OVERBILL (COST card), BYOA_SKIP, and GHOST_TRACKING', async () => {
    const { svc } = buildHarness();

    const batch = await svc.importAndReconcile(
      {
        carrier: 'UPS',
        billingPeriod: '2026-05',
        fileName: 'ups-may-2026.csv',
        currency: 'CAD',
        surchargeMarkupPct: 10,
        dimWeightToleranceKg: 0.05,
        costOverbillTolerance: 0.5,
        lines: [
          {
            trackingNo: '1Z-DIM-001',
            carrierBilledWtKg: 4.0,
            carrierDimensionsRaw: '48x36x30 cm',
            carrierBaseCost: 15.0,
            carrierFuelCost: 3.0,
            carrierSurchargesCost: 5.0,
            carrierSurchargeCodes: 'RESIDENTIAL,AHS',
            carrierTotalCost: 23.0,
          },
          {
            trackingNo: '1Z-OVERBILL-002',
            carrierBilledWtKg: 2.0,
            carrierBaseCost: 10.0,
            carrierFuelCost: 1.5,
            carrierSurchargesCost: 0,
            carrierTotalCost: 11.5,
          },
          {
            trackingNo: '1Z-BYOA-003',
            carrierBilledWtKg: 1.0,
            carrierTotalCost: 14.0,
          },
          {
            trackingNo: '1Z-GHOST-999',
            carrierBilledWtKg: 2.5,
            carrierTotalCost: 29.99,
          },
        ],
      },
      { sub: 'fin-1' },
    );

    expect(batch.importNo).toMatch(/^CBI-\d{6}-0001$/);
    expect(batch.totalRows).toBe(4);
    expect(batch.matchedCount).toBe(3);
    expect(batch.discrepancyCount).toBe(2); // DIM_JUMP + CARRIER_OVERBILL
    expect(batch.ghostLabelCount).toBe(1);
    expect(batch.byoaSkipCount).toBe(1);

    const dimLine = batch.lines.find((l: any) => l.trackingNo === '1Z-DIM-001');
    expect(dimLine.auditFlag).toBe('DIM_JUMP');
    expect(dimLine.revenueSource).toBe('BILL_DETAIL');
    expect(dimLine.customerBilledRevenue).toBe(12.0);
    expect(dimLine.grossMargin).toBe(-11.0); // 12 - 23
    // SELL requote diff (18 - 12 = 6.00) + surcharge pass-through with 10% markup (5 * 1.1 = 5.50) = 11.50
    expect(dimLine.suggestedClawback).toBe(11.5);
    expect(dimLine.clawbackBasis).toBe('SELL_REQUOTE');

    const overbillLine = batch.lines.find((l: any) => l.trackingNo === '1Z-OVERBILL-002');
    expect(overbillLine.auditFlag).toBe('CARRIER_OVERBILL');
    expect(overbillLine.revenueSource).toBe('SELL_ESTIMATE');
    expect(overbillLine.customerBilledRevenue).toBe(15.0);
    expect(overbillLine.expectedCarrierCost).toBe(9.0);
    expect(overbillLine.costVariance).toBe(2.5);
    expect(overbillLine.grossMargin).toBe(3.5);

    const byoaLine = batch.lines.find((l: any) => l.trackingNo === '1Z-BYOA-003');
    expect(byoaLine.auditFlag).toBe('BYOA_SKIP');
    expect(byoaLine.isByoa).toBe(true);
    expect(byoaLine.grossMargin).toBeNull();
    expect(byoaLine.suggestedClawback).toBe(0);

    const ghostLine = batch.lines.find((l: any) => l.trackingNo === '1Z-GHOST-999');
    expect(ghostLine.auditFlag).toBe('GHOST_TRACKING');
    expect(ghostLine.customerId).toBeNull();
  });

  it('generates CARRIER_CLAWBACK ManualCharge with evidence, blocks duplicate clawback & ghost clawback, computes adjusted margin P&L, and locks on close', async () => {
    const { svc, manualCharges } = buildHarness();

    const batch = await svc.importAndReconcile({
      carrier: 'UPS',
      billingPeriod: '2026-05',
      fileName: 'ups-may.csv',
      currency: 'CAD',
      surchargeMarkupPct: 10,
      lines: [
        {
          trackingNo: '1Z-DIM-001',
          carrierBilledWtKg: 4.0,
          carrierDimensionsRaw: '48x36x30 cm',
          carrierSurchargesCost: 5.0,
          carrierSurchargeCodes: 'RESIDENTIAL',
          carrierTotalCost: 23.0,
        },
        {
          trackingNo: '1Z-OVERBILL-002',
          carrierBilledWtKg: 2.0,
          carrierTotalCost: 11.5,
        },
        {
          trackingNo: '1Z-BYOA-003',
          carrierBilledWtKg: 1.0,
          carrierTotalCost: 14.0,
        },
        {
          trackingNo: '1Z-GHOST-999',
          carrierBilledWtKg: 2.0,
          carrierTotalCost: 20.0,
        },
      ],
    });

    const dimLine = batch.lines.find((l: any) => l.trackingNo === '1Z-DIM-001');
    const ghostLine = batch.lines.find((l: any) => l.trackingNo === '1Z-GHOST-999');

    // Ghost line cannot be clawed back to a customer
    await expect(
      svc.generateClawbacks(batch.id, { items: [{ lineId: ghostLine.id, amount: 20.0 }] }),
    ).rejects.toThrow(BadRequestException);

    // Valid clawback creates CARRIER_CLAWBACK ManualCharge with full carrier evidence
    const clawRes = await svc.generateClawbacks(
      batch.id,
      { items: [{ lineId: dimLine.id }] },
      { sub: 'fin-1' },
    );
    expect(clawRes.createdCount).toBe(1);
    expect(clawRes.totalClawbackAmount).toBe(11.5);
    expect(manualCharges).toHaveLength(1);
    expect(manualCharges[0]).toMatchObject({
      customerId: 'cust-1',
      chargeType: 'CARRIER_CLAWBACK',
      amount: 11.5,
      status: 'PENDING',
    });
    expect(manualCharges[0].description).toContain('1Z-DIM-001');
    expect(manualCharges[0].description).toContain('48x36x30 cm');
    expect(manualCharges[0].description).toContain('RESIDENTIAL');

    // Duplicate clawback on same line is blocked with 409 Conflict
    await expect(
      svc.generateClawbacks(batch.id, { items: [{ lineId: dimLine.id, amount: 5.0 }] }),
    ).rejects.toThrow(ConflictException);

    // Real Freight Margin P&L Summary excludes BYOA & Ghost, shows post-clawback recovery
    const summary = await svc.getMarginSummary({ billingPeriod: '2026-05' });
    expect(summary.overview.matchedWarehouseShipments).toBe(2);
    expect(summary.overview.byoaShipments).toBe(1);
    expect(summary.overview.ghostLabels).toBe(1);
    expect(summary.overview.totalRevenue).toBe(27.0); // 12 + 15
    expect(summary.overview.totalCarrierCost).toBe(34.5); // 23 + 11.5
    expect(summary.overview.totalGrossMargin).toBe(-7.5); // 27 - 34.5
    expect(summary.overview.totalClawbackRecovered).toBe(11.5);
    expect(summary.overview.adjustedGrossMargin).toBe(4.0); // -7.5 + 11.5 = +4.00 profit!
    expect(summary.byCustomer[0].customerId).toBe('cust-1'); // worst raw margin first
    expect(summary.byCarrier[0]).toMatchObject({
      carrier: 'UPS',
      dimJumpCount: 1,
      overbillCount: 1,
      ghostCount: 1,
    });

    // Closing the batch prevents further clawbacks and rejects double-close
    const closed = await svc.closeImport(batch.id, { sub: 'fin-1' });
    expect(closed.status).toBe('CLOSED');
    await expect(
      svc.generateClawbacks(batch.id, { items: [{ lineId: dimLine.id, amount: 1 }] }),
    ).rejects.toThrow(BadRequestException);
    await expect(svc.closeImport(batch.id)).rejects.toThrow(StaleStateException);
  });
});
