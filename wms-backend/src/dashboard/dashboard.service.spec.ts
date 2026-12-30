import { DashboardService } from './dashboard.service';
import { runAsActor } from '../common/actor-context';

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

  it('stats() returns pendingInbound/pendingPick/pendingPutaway and honors ?warehouseId= only for unscoped HQ roles', async () => {
    const recCount = jest.fn(async (...args: any[]) => {
      void args;
      return 4;
    });
    const outCount = jest.fn(async (...args: any[]) => {
      void args;
      return 3;
    });
    const putCount = jest.fn(async (...args: any[]) => {
      void args;
      return 2;
    });
    const prisma: any = {
      receivingOrder: {
        aggregate: jest.fn(async () => ({ _sum: { actualQuantity: 10 } })),
        count: recCount,
      },
      outboundItem: {
        aggregate: jest.fn(async () => ({ _sum: { packedQty: 8 } })),
      },
      outboundOrder: { count: outCount },
      putawayTask: { count: putCount },
      inventory: { findMany: jest.fn(async () => [{ productId: 'p1' }]) },
    };
    const svc = new DashboardService(prisma);

    // 1. SUPER_ADMIN can filter dashboard stats by requested ?warehouseId=wh-2
    const adminStats = await runAsActor(
      { sub: 'u-admin', role: 'SUPER_ADMIN', warehouseId: null },
      () => svc.stats('wh-2'),
    );
    expect(adminStats.pendingInbound).toBe(4);
    expect(adminStats.pendingPick).toBe(3);
    expect(adminStats.pendingPutaway).toBe(2);
    expect(recCount.mock.calls[0][0].where.warehouseId).toBe('wh-2');

    // 2. WAREHOUSE_ADMIN bound to wh-1 CANNOT override scope via ?warehouseId=wh-2
    recCount.mockClear();
    await runAsActor(
      { sub: 'u-wh1', role: 'WAREHOUSE_ADMIN', warehouseId: 'wh-1' },
      () => svc.stats('wh-2'),
    );
    expect(recCount.mock.calls[0][0].where.warehouseId).toBe('wh-1');
  });
});
