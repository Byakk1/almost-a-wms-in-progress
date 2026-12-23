import { DashboardService } from './dashboard.service';

describe('DashboardService.trend() mode-aware topBreakdown (V4.6)', () => {
  const buildPrisma = (now: Date) => ({
    receivingOrder: {
      findMany: jest.fn(async () => [{ createdAt: now, actualQuantity: 12 }]),
    },
    outboundItem: {
      findMany: jest.fn(async () => [
        {
          packedQty: 30,
          outboundOrder: {
            createdAt: now,
            carrier: 'UPS',
            customer: { name: 'Alpha Corp', code: 'ALPHA' },
          },
        },
        {
          packedQty: 10,
          outboundOrder: {
            createdAt: now,
            carrier: 'FedEx',
            customer: { name: 'Beta LLC', code: 'BETA' },
          },
        },
      ]),
    },
  });

  it('slices daily topBreakdown by Customer in 3PL mode (billingEnabled=true)', async () => {
    const now = new Date();
    const prisma: any = buildPrisma(now);
    const modules3pl: any = { isModuleEnabled: jest.fn(async () => true) };
    const svc = new DashboardService(prisma, modules3pl);

    const res = await svc.trend(7);
    expect(res.breakdownDimension).toBe('customer');
    expect(res.labels).toHaveLength(7);
    const todaySlice = res.topBreakdown[res.topBreakdown.length - 1];
    expect(todaySlice).toEqual([
      { label: 'Alpha Corp', qty: 30, pct: 75 },
      { label: 'Beta LLC', qty: 10, pct: 25 },
    ]);
  });

  it('slices daily topBreakdown by Carrier in 1PL mode (billingEnabled=false)', async () => {
    const now = new Date();
    const prisma: any = buildPrisma(now);
    const modules1pl: any = { isModuleEnabled: jest.fn(async () => false) };
    const svc = new DashboardService(prisma, modules1pl);

    const res = await svc.trend(7);
    expect(res.breakdownDimension).toBe('carrier');
    const todaySlice = res.topBreakdown[res.topBreakdown.length - 1];
    expect(todaySlice).toEqual([
      { label: 'UPS', qty: 30, pct: 75 },
      { label: 'FedEx', qty: 10, pct: 25 },
    ]);
  });
});
