import { BadRequestException } from '@nestjs/common';
import { FbaOrdersService } from './fba-orders.service';

interface MockLot {
  id: string;
  warehouseId: string;
  customerId: string;
  productId: string;
  locationId: string;
  batchNo: string | null;
  availableQty: number;
  frozenQty: number;
  totalQty: number;
}

describe('FbaOrdersService.allocate() — Z3 I4c partial-take retry & post-CAS ledger trail', () => {
  function buildAllocateHarness(opts: {
    requiredQty: number;
    initialSnapshotLots: MockLot[];
    liveLots: Record<string, MockLot>;
    onBeforeUpdateMany?: (lotId: string, requiredGte: number, callIndex: number) => void;
    omitFindUniqueOrThrow?: boolean;
  }) {
    const orderState = {
      id: 'fo-alloc-1',
      orderNo: 'FBAO-261231-0001',
      warehouseId: 'wh-1',
      customerId: 'cust-1',
      status: 'PENDING',
      items: [
        {
          id: 'foi-1',
          productId: 'prod-1',
          requiredQty: opts.requiredQty,
          product: { id: 'prod-1', sku: 'SKU-FBA-01', minShelfLifeDays: 0 },
        },
      ],
    };

    const allocations: Array<{ id: string; fbaOrderItemId: string; inventoryId: string; qty: number }> = [];
    const invTxCalls: Array<{ payload: Record<string, unknown>; txArg: unknown }> = [];
    const opLog = { log: jest.fn().mockResolvedValue(undefined) };
    const invTx = {
      record: jest.fn((payload: Record<string, unknown>, txArg: unknown) => {
        invTxCalls.push({ payload, txArg });
        return Promise.resolve({ id: `invtx-${invTxCalls.length}` });
      }),
    };

    let updateManySeq = 0;

    const inventoryRepo: Record<string, unknown> = {
      findMany: jest.fn().mockResolvedValue(opts.initialSnapshotLots.map((l) => ({ ...l }))),
      findUnique: jest.fn(({ where }: { where: { id: string } }) => {
        const live = opts.liveLots[where.id];
        return Promise.resolve(live ? { ...live } : null);
      }),
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: { id: string; availableQty: { gte: number } };
          data: { availableQty: { decrement: number }; frozenQty: { increment: number } };
        }) => {
          updateManySeq += 1;
          opts.onBeforeUpdateMany?.(where.id, where.availableQty.gte, updateManySeq);
          const live = opts.liveLots[where.id];
          if (!live || live.availableQty < where.availableQty.gte) {
            return Promise.resolve({ count: 0 });
          }
          live.availableQty -= data.availableQty.decrement;
          live.frozenQty += data.frozenQty.increment;
          return Promise.resolve({ count: 1 });
        },
      ),
    };

    if (!opts.omitFindUniqueOrThrow) {
      inventoryRepo.findUniqueOrThrow = jest.fn(({ where }: { where: { id: string } }) => {
        const live = opts.liveLots[where.id];
        if (!live) return Promise.reject(new Error(`Missing lot ${where.id}`));
        return Promise.resolve({ ...live });
      });
    }

    const tx: any = {
      fbaOrder: {
        findUnique: jest.fn().mockResolvedValue(orderState),
        findUniqueOrThrow: jest.fn().mockImplementation(() => Promise.resolve({ ...orderState })),
        updateMany: jest.fn(({ where, data }: { where: { status: string }; data: { status: string } }) => {
          if (orderState.status !== where.status) return Promise.resolve({ count: 0 });
          orderState.status = data.status;
          return Promise.resolve({ count: 1 });
        }),
      },
      inventory: inventoryRepo,
      fbaOrderAllocation: {
        create: jest.fn(({ data }: { data: { fbaOrderItemId: string; inventoryId: string; qty: number } }) => {
          const row = { id: `alloc-${allocations.length + 1}`, ...data };
          allocations.push(row);
          return Promise.resolve(row);
        }),
      },
    };
    tx.$transaction = jest.fn((cb: (db: any) => Promise<unknown>) => cb(tx));

    const svc = new FbaOrdersService(tx, opLog as any, invTx as any);
    return { svc, tx, orderState, allocations, invTx, invTxCalls, opLog };
  }

  it('retries partial-take after concurrent lot shrink (10 -> 6) and spills remaining 4 to lot 2 without spurious OOS', async () => {
    const lot1Snap: MockLot = {
      id: 'lot-1',
      warehouseId: 'wh-1',
      customerId: 'cust-1',
      productId: 'prod-1',
      locationId: 'loc-a1',
      batchNo: 'LOT-001',
      availableQty: 10,
      frozenQty: 0,
      totalQty: 10,
    };
    const lot2Snap: MockLot = {
      id: 'lot-2',
      warehouseId: 'wh-1',
      customerId: 'cust-1',
      productId: 'prod-1',
      locationId: 'loc-a2',
      batchNo: 'LOT-002',
      availableQty: 4,
      frozenQty: 0,
      totalQty: 4,
    };

    const liveLots: Record<string, MockLot> = {
      // Concurrent allocation already took 4 from lot-1 between findMany() and our first CAS
      'lot-1': { ...lot1Snap, availableQty: 6, frozenQty: 4 },
      'lot-2': { ...lot2Snap },
    };

    const { svc, tx, allocations, invTxCalls } = buildAllocateHarness({
      requiredQty: 10,
      initialSnapshotLots: [lot1Snap, lot2Snap],
      liveLots,
    });

    const updated = await svc.allocate('fo-alloc-1', { sub: 'op-1', role: 'OPERATOR' });
    expect(updated.status).toBe('ALLOCATED');

    // Lot 1 retried and grabbed 6, Lot 2 supplied remaining 4
    expect(allocations).toEqual([
      { id: 'alloc-1', fbaOrderItemId: 'foi-1', inventoryId: 'lot-1', qty: 6 },
      { id: 'alloc-2', fbaOrderItemId: 'foi-1', inventoryId: 'lot-2', qty: 4 },
    ]);

    // Inventory conservation: availableQty + frozenQty === totalQty on both lots
    expect(liveLots['lot-1']).toEqual(expect.objectContaining({ availableQty: 0, frozenQty: 10, totalQty: 10 }));
    expect(liveLots['lot-2']).toEqual(expect.objectContaining({ availableQty: 0, frozenQty: 4, totalQty: 4 }));

    // Exact post-CAS ledger trail recorded inside the same tx
    expect(invTxCalls).toHaveLength(2);
    expect(invTxCalls[0].txArg).toBe(tx);
    expect(invTxCalls[0].payload).toEqual(
      expect.objectContaining({
        inventoryId: 'lot-1',
        type: 'FREEZE',
        qtyBefore: 6,
        qtyChange: -6,
        qtyAfter: 0,
        refType: 'FBA_ORDER',
        sourceKey: 'FBA_ALLOC:alloc-1',
      }),
    );
    expect(invTxCalls[1].txArg).toBe(tx);
    expect(invTxCalls[1].payload).toEqual(
      expect.objectContaining({
        inventoryId: 'lot-2',
        type: 'FREEZE',
        qtyBefore: 4,
        qtyChange: -4,
        qtyAfter: 0,
        refType: 'FBA_ORDER',
        sourceKey: 'FBA_ALLOC:alloc-2',
      }),
    );
  });

  it('records exact post-CAS qtyBefore/qtyAfter from postInv even when initial inv.availableQty was stale before CAS', async () => {
    const lot1Snap: MockLot = {
      id: 'lot-stale',
      warehouseId: 'wh-1',
      customerId: 'cust-1',
      productId: 'prod-1',
      locationId: 'loc-b1',
      batchNo: 'LOT-STALE',
      availableQty: 20, // stale snapshot before concurrent worker took 8
      frozenQty: 0,
      totalQty: 20,
    };
    const liveLots: Record<string, MockLot> = {
      // Another worker took 8 concurrently, leaving 12 available when our CAS (gte: 5) succeeds -> 7 left
      'lot-stale': { ...lot1Snap, availableQty: 12, frozenQty: 8 },
    };

    const { svc, invTxCalls } = buildAllocateHarness({
      requiredQty: 5,
      initialSnapshotLots: [lot1Snap],
      liveLots,
    });

    const updated = await svc.allocate('fo-alloc-1', { sub: 'op-2', role: 'OPERATOR' });
    expect(updated.status).toBe('ALLOCATED');
    expect(liveLots['lot-stale']).toEqual(expect.objectContaining({ availableQty: 7, frozenQty: 13, totalQty: 20 }));

    // Must log 12 -> 7 (postInv.availableQty + take -> postInv.availableQty), NOT stale 20 -> 15
    expect(invTxCalls).toHaveLength(1);
    expect(invTxCalls[0].payload).toEqual(
      expect.objectContaining({
        inventoryId: 'lot-stale',
        qtyBefore: 12,
        qtyChange: -5,
        qtyAfter: 7,
        sourceKey: 'FBA_ALLOC:alloc-1',
      }),
    );
  });

  it('falls back cleanly to tx.inventory.findUnique when findUniqueOrThrow is unavailable', async () => {
    const lot1Snap: MockLot = {
      id: 'lot-fallback',
      warehouseId: 'wh-1',
      customerId: 'cust-1',
      productId: 'prod-1',
      locationId: 'loc-c1',
      batchNo: null,
      availableQty: 10,
      frozenQty: 0,
      totalQty: 10,
    };
    const liveLots: Record<string, MockLot> = {
      'lot-fallback': { ...lot1Snap, availableQty: 8, frozenQty: 2 },
    };

    const { svc, invTxCalls } = buildAllocateHarness({
      requiredQty: 3,
      initialSnapshotLots: [lot1Snap],
      liveLots,
      omitFindUniqueOrThrow: true,
    });

    const updated = await svc.allocate('fo-alloc-1');
    expect(updated.status).toBe('ALLOCATED');
    expect(invTxCalls[0].payload).toEqual(
      expect.objectContaining({
        qtyBefore: 8,
        qtyChange: -3,
        qtyAfter: 5,
      }),
    );
  });

  it('fails cleanly with BadRequestException without oversell when MAX_LOT_RETRIES is exhausted under persistent contention', async () => {
    const lot1Snap: MockLot = {
      id: 'lot-contended',
      warehouseId: 'wh-1',
      customerId: 'cust-1',
      productId: 'prod-1',
      locationId: 'loc-d1',
      batchNo: 'LOT-CONTEND',
      availableQty: 10,
      frozenQty: 0,
      totalQty: 10,
    };
    const liveLots: Record<string, MockLot> = {
      'lot-contended': { ...lot1Snap },
    };

    let shrinkCalls = 0;
    const { svc, allocations, invTxCalls } = buildAllocateHarness({
      requiredQty: 10,
      initialSnapshotLots: [lot1Snap],
      liveLots,
      onBeforeUpdateMany: (lotId) => {
        // Every CAS attempt sees concurrent worker decrement availableQty by 1 just before CAS
        shrinkCalls += 1;
        liveLots[lotId].availableQty = Math.max(0, liveLots[lotId].availableQty - 1);
        liveLots[lotId].frozenQty += 1;
      },
    });

    await expect(svc.allocate('fo-alloc-1')).rejects.toThrow(BadRequestException);
    // Exactly MAX_LOT_RETRIES = 3 CAS attempts on the contended lot, zero allocations/oversell
    expect(shrinkCalls).toBe(3);
    expect(allocations).toHaveLength(0);
    expect(invTxCalls).toHaveLength(0);
    expect(liveLots['lot-contended'].availableQty + liveLots['lot-contended'].frozenQty).toBe(10);
  });

  it('fails cleanly with BadRequestException when total stock across all lots is insufficient after partial retry', async () => {
    const lot1Snap: MockLot = {
      id: 'lot-s1',
      warehouseId: 'wh-1',
      customerId: 'cust-1',
      productId: 'prod-1',
      locationId: 'loc-e1',
      batchNo: 'LOT-S1',
      availableQty: 10,
      frozenQty: 0,
      totalQty: 10,
    };
    const lot2Snap: MockLot = {
      id: 'lot-s2',
      warehouseId: 'wh-1',
      customerId: 'cust-1',
      productId: 'prod-1',
      locationId: 'loc-e2',
      batchNo: 'LOT-S2',
      availableQty: 2,
      frozenQty: 0,
      totalQty: 2,
    };
    const liveLots: Record<string, MockLot> = {
      // Only 5 left in lot-s1 + 2 in lot-s2 = 7 < 10 required
      'lot-s1': { ...lot1Snap, availableQty: 5, frozenQty: 5 },
      'lot-s2': { ...lot2Snap },
    };

    const { svc } = buildAllocateHarness({
      requiredQty: 10,
      initialSnapshotLots: [lot1Snap, lot2Snap],
      liveLots,
    });

    await expect(svc.allocate('fo-alloc-1')).rejects.toThrow(BadRequestException);
    // Neither lot ever goes negative
    expect(liveLots['lot-s1'].availableQty).toBeGreaterThanOrEqual(0);
    expect(liveLots['lot-s2'].availableQty).toBeGreaterThanOrEqual(0);
  });
});
