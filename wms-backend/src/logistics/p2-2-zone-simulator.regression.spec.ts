import { BadRequestException } from '@nestjs/common';
import { extractRegionPrefix, ZoneSimulatorService } from './zone-simulator.service';

describe('P2-2 Regression: Multi-Node Zone Skipping Simulator, Heatmap & SKU Split Allocation', () => {
  function buildHarness() {
    const reportsStore: any[] = [];

    const prisma: any = {
      rateCard: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'rc-1', name: 'Canada Post 2026', carrier: 'CANADA_POST', cardRole: 'SELL', currency: 'CAD' },
        ]),
      },
      shippingZone: {
        findMany: jest.fn().mockResolvedValue([
          { rateCardId: 'rc-1', origin: 'YVR' },
          { rateCardId: 'rc-1', origin: 'YYZ' },
          { rateCardId: 'rc-1', origin: 'YUL' },
        ]),
      },
      warehouse: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'wh-1', code: 'YVR', name: 'Vancouver', address: 'Richmond, BC' },
          { id: 'wh-2', code: 'YYZ', name: 'Toronto', address: 'Mississauga, ON' },
        ]),
      },
      fuelSurchargeRate: {
        findMany: jest.fn().mockResolvedValue([
          { carrier: 'CANADA_POST', ratePct: 12.5, isActive: true },
        ]),
        findFirst: jest.fn().mockResolvedValue({ carrier: 'CANADA_POST', ratePct: 10.0, isActive: true }),
      },
      customer: {
        findUnique: jest.fn().mockResolvedValue({ id: 'cust-1', name: 'Maple Outdoor Co.' }),
      },
      outboundOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'o-1',
            orderNo: 'OUT-001',
            recipientZip: 'V6V 1A1',
            recipientProvince: 'BC',
            recipientCountry: 'CA',
            packageBillingWeight: 2.0,
            items: [{ productId: 'p-1', quantity: 2, product: { sku: 'SKU-TENT', name: 'Camp Tent' } }],
          },
          {
            id: 'o-2',
            orderNo: 'OUT-002',
            recipientZip: 'M5V 2T6',
            recipientProvince: 'ON',
            recipientCountry: 'CA',
            packageBillingWeight: 2.0,
            items: [{ productId: 'p-1', quantity: 3, product: { sku: 'SKU-TENT', name: 'Camp Tent' } }],
          },
        ]),
      },
      zoneSimulationReport: {
        findMany: jest.fn(async () => reportsStore),
        count: jest.fn(async () => reportsStore.length),
        findUnique: jest.fn(async ({ where }: any) => reportsStore.find((r) => r.id === where.id) ?? null),
        delete: jest.fn(async ({ where }: any) => {
          const idx = reportsStore.findIndex((r) => r.id === where.id);
          if (idx >= 0) reportsStore.splice(idx, 1);
          return {};
        }),
      },
      $transaction: jest.fn(async (cb: any) =>
        cb({
          $executeRaw: jest.fn().mockResolvedValue(1),
          zoneSimulationReport: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: jest.fn(async ({ data }: any) => {
              const row = { id: `zsm-${reportsStore.length + 1}`, createdAt: new Date(), ...data };
              reportsStore.push(row);
              return row;
            }),
          },
        }),
      ),
    };

    // Mock multi-origin ShippingZone matrix:
    // V6V (BC): YVR Zone 1 = $10, YYZ Zone 7 = $20, YUL Zone 8 = $22
    // M5V (ON): YVR Zone 7 = $20, YYZ Zone 1 = $10, YUL Zone 3 = $13
    // H3B (QC): YVR Zone 8 = $22, YYZ Zone 3 = $13, YUL Zone 1 = $9
    const priceTable: Record<string, Record<string, { amount: number; zone: string }>> = {
      V6V: {
        YVR: { amount: 10, zone: '1' },
        YYZ: { amount: 20, zone: '7' },
        YUL: { amount: 22, zone: '8' },
      },
      M5V: {
        YVR: { amount: 20, zone: '7' },
        YYZ: { amount: 10, zone: '1' },
        YUL: { amount: 13, zone: '3' },
      },
      H3B: {
        YVR: { amount: 22, zone: '8' },
        YYZ: { amount: 13, zone: '3' },
        YUL: { amount: 9, zone: '1' },
      },
    };

    const rateCards: any = {
      quote: jest.fn(async (req: any) => {
        const prefix = extractRegionPrefix(req.destination);
        const hit = priceTable[prefix]?.[req.origin];
        if (!hit) throw new Error('Zone miss');
        return {
          amount: hit.amount,
          zone: hit.zone,
          chargeUnit: 'PER_ORDER',
          currency: 'CAD',
          quoteOnRequest: false,
        };
      }),
    };

    const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new ZoneSimulatorService(prisma, rateCards, opLog);
    return { svc, reportsStore, opLog };
  }

  it('discovers active carriers, distinct ShippingZone origins, and active fuel rates', async () => {
    const { svc } = buildHarness();
    const opts = await svc.getOptions();
    expect(opts.carriers).toHaveLength(1);
    expect(opts.carriers[0]).toMatchObject({
      carrier: 'CANADA_POST',
      currency: 'CAD',
      activeFuelRatePct: 12.5,
    });
    expect(opts.carriers[0].origins).toEqual(['YUL', 'YVR', 'YYZ']);
  });

  it('simulates 3-node Zone Skipping from prospect CSV with fuel surcharge, transfer cost ROI, heatmap, zone shifts, and SKU split ratios', async () => {
    const { svc } = buildHarness();

    const res = await svc.simulate({
      sourceType: 'CSV_UPLOAD',
      carrier: 'CANADA_POST',
      cardRole: 'SELL',
      lookbackDays: 90,
      baselineOrigin: 'YVR',
      candidateOrigins: ['YVR', 'YYZ', 'YUL'],
      fuelRatePctOverride: 10,
      extraTransferCost: 10,
      orders: [
        { orderRef: 'O1', destination: 'V6V 1A1', province: 'BC', weightKg: 1.5, sku: 'SKU-A', qty: 2 },
        { orderRef: 'O2', destination: 'M5V 2T6', province: 'ON', weightKg: 1.5, sku: 'SKU-A', qty: 3 },
        { orderRef: 'O3', destination: 'H3B 2Y5', province: 'QC', weightKg: 1.5, sku: 'SKU-A', qty: 5 },
        { orderRef: 'O4', destination: 'ZZZ 999', province: 'XX', weightKg: 1.0, sku: 'SKU-A', qty: 1 }, // unpriced
      ],
    });

    // Baseline YVR with 10% fuel: 11 + 22 + 24.2 = 57.20
    // Optimal 3-node with 10% fuel: 11 (YVR) + 11 (YYZ) + 9.9 (YUL) = 31.90
    // Gross savings = 25.30; Net savings after $10 transfer = 15.30; ROI = 153%
    expect(res.summary.orderCount).toBe(4);
    expect(res.summary.pricedCount).toBe(3);
    expect(res.summary.unpricedCount).toBe(1);
    expect(res.summary.baselineTotalCost).toBe(57.2);
    expect(res.summary.optimizedTotalCost).toBe(31.9);
    expect(res.summary.grossSavings).toBe(25.3);
    expect(res.summary.netSavings).toBe(15.3);
    expect(res.summary.roiPct).toBe(153);
    expect(res.summary.shiftedOrderCount).toBe(2);

    // Heatmap contains all 3 priced postal prefixes
    expect(res.heatmap.map((h) => h.regionKey).sort()).toEqual(['H3B', 'M5V', 'V6V']);
    expect(res.heatmap.find((h) => h.regionKey === 'H3B')).toMatchObject({
      bestOrigin: 'YUL',
      baselineZone: '8',
      bestZone: '1',
      savings: 14.3,
    });

    // Zone shifts show 8->1 and 7->1
    expect(res.zoneShifts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fromZone: '8', toZone: '1', orderCount: 1, totalSavings: 14.3 }),
        expect.objectContaining({ fromZone: '7', toZone: '1', orderCount: 1, totalSavings: 11 }),
      ]),
    );

    // SKU-A total 10 priced units: 20% YVR (2), 30% YYZ (3), 50% YUL (5)
    expect(res.skuAllocations).toHaveLength(1);
    const skuA = res.skuAllocations[0];
    expect(skuA.totalUnits).toBe(10);
    expect(skuA.splits.find((s) => s.origin === 'YVR')?.sharePct).toBe(20);
    expect(skuA.splits.find((s) => s.origin === 'YYZ')?.sharePct).toBe(30);
    expect(skuA.splits.find((s) => s.origin === 'YUL')?.sharePct).toBe(50);
  });

  it('simulates historical WMS orders, persists ZoneSimulationReport snapshot, and supports list/get/delete', async () => {
    const { svc } = buildHarness();

    const res = await svc.simulate(
      {
        sourceType: 'HISTORICAL_ORDERS',
        customerId: 'cust-1',
        carrier: 'CANADA_POST',
        lookbackDays: 90,
        baselineOrigin: 'YVR',
        candidateOrigins: ['YVR', 'YYZ'],
        saveReport: true,
      },
      { sub: 'sales-1' },
    );

    // Auto-fetched 10% fuel from FuelSurchargeRate:
    // O-1 (BC): $11 YVR; O-2 (ON): $22 YVR -> $11 YYZ (save $11)
    expect(res.summary.fuelRatePct).toBe(10);
    expect(res.summary.grossSavings).toBe(11);
    expect(res.savedReport).toBeTruthy();
    expect(res.savedReport!.reportNo).toMatch(/^ZSM-\d{6}-0001$/);

    const list = await svc.listReports({});
    expect(list.data).toHaveLength(1);

    const detail: any = await svc.getReport(res.savedReport!.id);
    expect(detail.summary.grossSavings).toBe(11);
    expect(detail.skuAllocations[0]).toMatchObject({ sku: 'SKU-TENT', totalUnits: 5 });

    const del = await svc.deleteReport(res.savedReport!.id, { sub: 'sales-1' });
    expect(del.deleted).toBe(true);
    expect((await svc.listReports({})).data).toHaveLength(0);
  });

  it('validates candidate origin count and empty CSV input', async () => {
    const { svc } = buildHarness();
    await expect(
      svc.simulate({
        sourceType: 'CSV_UPLOAD',
        carrier: 'CANADA_POST',
        baselineOrigin: 'YVR',
        candidateOrigins: ['YVR', 'YVR'],
        orders: [{ destination: 'V6V 1A1', weightKg: 1 }],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      svc.simulate({
        sourceType: 'CSV_UPLOAD',
        carrier: 'CANADA_POST',
        baselineOrigin: 'YVR',
        candidateOrigins: ['YVR', 'YYZ'],
        orders: [],
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
