import { StorageSnapshotService } from './storage-snapshot.service';

describe('StorageSnapshotService timezone age alignment', () => {
  const origSnapTz = process.env.SNAPSHOT_TIMEZONE;
  const origBillTz = process.env.BILLING_TIMEZONE;

  afterEach(() => {
    if (origSnapTz === undefined) delete process.env.SNAPSHOT_TIMEZONE;
    else process.env.SNAPSHOT_TIMEZONE = origSnapTz;
    if (origBillTz === undefined) delete process.env.BILLING_TIMEZONE;
    else process.env.BILLING_TIMEZONE = origBillTz;
  });

  it('computes ageDays in the same local calendar timezone as snapshotDate (no evening UTC drift)', async () => {
    delete process.env.SNAPSHOT_TIMEZONE;
    process.env.BILLING_TIMEZONE = 'America/Toronto';

    const createdRows: any[] = [];
    const tx: any = {
      inventorySnapshotRun: {
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
      },
      inventory: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'inv-1',
            warehouseId: 'wh-tor',
            customerId: 'cust-1',
            productId: 'prod-1',
            storageType: 'DROPSHIP',
            totalQty: 5,
            // 2025-03-10 22:00 EDT (Toronto) == 2025-03-11T02:00:00Z (UTC next day!)
            inboundDate: new Date('2025-03-11T02:00:00.000Z'),
            createdAt: new Date('2025-03-11T02:00:00.000Z'),
            product: { length: 100, width: 100, height: 100, dimensionUnit: 'cm' },
          },
        ]),
      },
      inventoryDailySnapshot: {
        createMany: jest.fn(({ data }: any) => {
          createdRows.push(...data);
          return Promise.resolve({ count: data.length });
        }),
      },
    };
    const prisma: any = {
      inventorySnapshotRun: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };

    const svc = new StorageSnapshotService(prisma);
    // Snapshot taken on 2025-03-11 12:00 EDT (2025-03-11T16:00:00Z):
    // Inbound was March 10 local -> March 10 is Day 1, March 11 is Day 2.
    const res = await svc.take(new Date('2025-03-11T16:00:00.000Z'));

    expect(res).toEqual({ snapshotDate: '2025-03-11', taken: true, rowCount: 1 });
    expect(createdRows).toHaveLength(1);
    expect(createdRows[0].ageDays).toBe(2);
  });
});
