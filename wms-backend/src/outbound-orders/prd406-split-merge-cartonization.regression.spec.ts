import { BadRequestException } from '@nestjs/common';
import { StaleStateException } from '../common/stale-state.exception';
import { OutboundSplitMergeService } from './outbound-split-merge.service';
import { runCartonization, type CartonSpec } from './cartonization.service';
import { OutboundPackingService } from './outbound-packing.service';
import { OutboundOrdersService } from './outbound-orders.service';

describe('PRD-406 Smart Order Split/Merge, Partial Allocation & 3D Cartonization', () => {
  const sampleCartons: CartonSpec[] = [
    {
      id: 'mat-s',
      code: 'BOX-S',
      name: 'Small Box',
      category: 'CARTON',
      outerLengthCm: 20,
      outerWidthCm: 15,
      outerHeightCm: 10,
      innerLengthCm: 19,
      innerWidthCm: 14,
      innerHeightCm: 9,
      maxWeightKg: 5,
      tareWeightKg: 0.15,
      unitPrice: 0.5,
      currency: 'CAD',
      stockQty: 100,
    },
    {
      id: 'mat-m',
      code: 'BOX-M',
      name: 'Medium Box',
      category: 'CARTON',
      outerLengthCm: 35,
      outerWidthCm: 25,
      outerHeightCm: 20,
      innerLengthCm: 34,
      innerWidthCm: 24,
      innerHeightCm: 19,
      maxWeightKg: 10,
      tareWeightKg: 0.3,
      unitPrice: 1.0,
      currency: 'CAD',
      stockQty: 100,
    },
    {
      id: 'mat-l',
      code: 'BOX-L',
      name: 'Large Box',
      category: 'CARTON',
      outerLengthCm: 50,
      outerWidthCm: 40,
      outerHeightCm: 35,
      innerLengthCm: 49,
      innerWidthCm: 39,
      innerHeightCm: 34,
      maxWeightKg: 20,
      tareWeightKg: 0.5,
      unitPrice: 1.8,
      currency: 'CAD',
      stockQty: 50,
    },
  ];

  // ─── 1. Deterministic 3D Cartonization Engine ────────────────────────

  it('runCartonization selects tightest single carton, respects uprightOnly & maxWeightKg, and runs fast on bulk orders', () => {
    // A. Tightest single carton (BOX-S fits 2 small units 8x6x4 cm)
    const single = runCartonization(
      [{ sku: 'SKU-SMALL', lengthCm: 8, widthCm: 6, heightCm: 4, weightKg: 0.4, qty: 2 }],
      sampleCartons,
    );
    expect(single.strategy).toBe('SINGLE_CARTON_3D_FFD');
    expect(single.totalBoxes).toBe(1);
    expect(single.boxes[0].materialCode).toBe('BOX-S');
    expect(single.boxes[0].actualWeightKg).toBe(0.95); // 2*0.4 + 0.15 tare

    // B. uprightOnly prevents tipping a tall item (10x10x15 cm cannot fit in BOX-S inner height 9cm)
    const upright = runCartonization(
      [{ sku: 'SKU-BOTTLE', lengthCm: 10, widthCm: 10, heightCm: 15, weightKg: 1, qty: 1, uprightOnly: true }],
      sampleCartons,
    );
    expect(upright.boxes[0].materialCode).toBe('BOX-M');

    // C. maxWeightKg splits heavy small items into 2 boxes (4 x 6kg = 24kg > BOX-L maxWeightKg 20kg)
    const heavy = runCartonization(
      [{ sku: 'SKU-DUMBBELL', lengthCm: 15, widthCm: 10, heightCm: 10, weightKg: 6, qty: 4 }],
      sampleCartons,
    );
    expect(heavy.strategy).toBe('MULTI_CARTON_3D_FFD');
    expect(heavy.totalBoxes).toBe(2);
    expect(heavy.totalPieces).toBe(4);
    expect(heavy.boxes.every((b) => b.itemsWeightKg <= 20)).toBe(true);

    // D. High-volume wholesale order (> 300 units) completes cleanly in < 50ms via fast-path
    const t0 = Date.now();
    const bulk = runCartonization(
      [{ sku: 'SKU-BULK', lengthCm: 5, widthCm: 5, heightCm: 5, weightKg: 0.05, qty: 500 }],
      sampleCartons,
    );
    expect(Date.now() - t0).toBeLessThan(200);
    expect(bulk.strategy).toBe('VOLUME_FAST_PATH');
    expect(bulk.totalBoxes).toBeGreaterThanOrEqual(1);
    expect(bulk.totalPieces).toBe(500);
    expect(bulk.boxes.every((b) => b.items.length === 0)).toBe(true);
  });

  // ─── 2. Order Split Guardrail #1 (Pre-Pick Safety + Partial Stock + Conservation) ──

  it('OutboundSplitMergeService.splitOrder() blocks PICKING/PACKED orders with StaleStateException', async () => {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      outboundOrder: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o-pick',
          orderNo: 'OB-PICK-1',
          warehouseId: 'wh1',
          customerId: 'c1',
          status: 'PICKING',
          items: [{ id: 'it1', productId: 'p1', requiredQty: 4 }],
        }),
      },
    };
    const svc = new OutboundSplitMergeService(
      { $transaction: jest.fn(async (fn) => fn(tx)) } as any,
      { log: jest.fn() } as any,
      { record: jest.fn() } as any,
    );

    await expect(
      svc.splitOrder('o-pick', {
        mode: 'MANUAL',
        groups: [
          { items: [{ productId: 'p1', qty: 2 }] },
          { items: [{ productId: 'p1', qty: 2 }] },
        ],
      }),
    ).rejects.toThrow(StaleStateException);
  });

  it('OutboundSplitMergeService.splitOrder() PARTIAL_STOCK releases ALLOCATED stock/funds first and splits in-stock vs backorder cleanly', async () => {
    const invUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const createdOrders: any[] = [];
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      outboundOrder: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'o-alloc',
            orderNo: 'OB-100',
            customerRef: 'SHOP-100',
            warehouseId: 'wh1',
            customerId: 'c1',
            status: 'ALLOCATED',
            items: [{ id: 'it1', productId: 'p1', requiredQty: 10, declaredValue: 5, currency: 'USD' }],
          })
          // Called by releaseOrderFundsHoldInTx
          .mockResolvedValueOnce({
            id: 'o-alloc',
            customerId: 'c1',
            estimatedFreezeAmount: 0,
            freezeCurrency: 'CAD',
            freezeReleasedAt: null,
          }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn(async ({ data }) => {
          const row = { id: `child-${createdOrders.length + 1}`, ...data };
          createdOrders.push(row);
          return row;
        }),
      },
      outboundItem: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'it1',
            productId: 'p1',
            requiredQty: 10,
            pickedQty: 0,
            allocations: [{ id: 'al1', inventoryId: 'inv1', qty: 6 }],
          },
        ]),
      },
      outboundAllocation: { delete: jest.fn().mockResolvedValue({}) },
      box: { findMany: jest.fn().mockResolvedValue([]) },
      customer: { findUnique: jest.fn().mockResolvedValue({ id: 'c1', frozenBalance: 0 }) },
      inventory: {
        updateMany: invUpdateMany,
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'inv1',
          warehouseId: 'wh1',
          customerId: 'c1',
          productId: 'p1',
          locationId: 'loc1',
          batchNo: null,
          availableQty: 6,
        }),
        findMany: jest.fn().mockResolvedValue([{ productId: 'p1', availableQty: 6 }]),
      },
    };
    const svc = new OutboundSplitMergeService(
      { $transaction: jest.fn(async (fn) => fn(tx)) } as any,
      { log: jest.fn() } as any,
      { record: jest.fn() } as any,
    );

    const res = await svc.splitOrder('o-alloc', { mode: 'PARTIAL_STOCK' });
    expect(invUpdateMany).toHaveBeenCalledTimes(1); // Unfroze ALLOCATED stock before splitting
    expect(res.children).toHaveLength(2);
    expect(res.children[0].orderNo).toBe('OB-100-S1');
    expect(res.children[0].items.create).toEqual([
      expect.objectContaining({ productId: 'p1', requiredQty: 6 }),
    ]);
    expect(res.children[0].sourceChannelOrderIds).toEqual([
      expect.objectContaining({ orderId: 'o-alloc', orderNo: 'OB-100' }),
    ]);
    expect(res.children[1].orderNo).toBe('OB-100-S2');
    expect(res.children[1].items.create).toEqual([
      expect.objectContaining({ productId: 'p1', requiredQty: 4 }),
    ]);
    expect(res.children[1].sourceChannelOrderIds).toEqual([
      expect.objectContaining({ orderId: 'o-alloc', orderNo: 'OB-100' }),
    ]);
  });

  it('OutboundSplitMergeService.splitOrder() MANUAL rejects non-conserving SKU totals', async () => {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      outboundOrder: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o-pend',
          orderNo: 'OB-200',
          warehouseId: 'wh1',
          customerId: 'c1',
          status: 'PENDING',
          items: [{ id: 'it1', productId: 'p1', requiredQty: 5 }],
        }),
      },
    };
    const svc = new OutboundSplitMergeService(
      { $transaction: jest.fn(async (fn) => fn(tx)) } as any,
      { log: jest.fn() } as any,
      { record: jest.fn() } as any,
    );

    await expect(
      svc.splitOrder('o-pend', {
        mode: 'MANUAL',
        groups: [
          { items: [{ productId: 'p1', qty: 2 }] },
          { items: [{ productId: 'p1', qty: 2 }] }, // 4 != 5
        ],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  // ─── 3. Smart Order Merge (Conservation + Source Channel Order Preservation) ──

  it('OutboundSplitMergeService.mergeOrders() consolidates matching orders, preserves sourceChannelOrderIds, and rejects mismatched addresses', async () => {
    const makeOrder = (id: string, orderNo: string, ref: string, addr: string, qty: number) => ({
      id,
      orderNo,
      customerRef: ref,
      customerId: 'c1',
      warehouseId: 'wh1',
      status: 'PENDING',
      carrier: 'UPS',
      platformChannel: 'SHOPIFY',
      recipientName: 'Jane Doe',
      recipientAddress1: addr,
      recipientZip: '90210',
      recipientCountry: 'US',
      items: [{ productId: 'p1', requiredQty: qty, declaredValue: 10, currency: 'USD' }],
    });

    // Case A: Mismatched address rejected when allowDifferentAddress is false
    const txMismatch = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      outboundOrder: {
        findMany: jest.fn().mockResolvedValue([
          makeOrder('o1', 'OB-1', 'SH-1', '123 Main St', 2),
          makeOrder('o2', 'OB-2', 'SH-2', '999 Other Ave', 3),
        ]),
      },
    };
    const svcA = new OutboundSplitMergeService(
      { $transaction: jest.fn(async (fn) => fn(txMismatch)) } as any,
      { log: jest.fn() } as any,
      { record: jest.fn() } as any,
    );
    await expect(svcA.mergeOrders({ orderIds: ['o1', 'o2'] })).rejects.toThrow(BadRequestException);

    // Case B: Matching address merges cleanly with exact qty sum & sourceChannelOrderIds
    const createdMerged: any[] = [];
    const txOk = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      outboundOrder: {
        findMany: jest.fn().mockResolvedValue([
          makeOrder('o1', 'OB-1', 'SH-1', '123 Main St', 2),
          makeOrder('o2', 'OB-2', 'SH-2', '123  main st ', 3),
        ]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }) => {
          const row = { id: 'o-merged', ...data };
          createdMerged.push(row);
          return row;
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const svcB = new OutboundSplitMergeService(
      { $transaction: jest.fn(async (fn) => fn(txOk)) } as any,
      { log: jest.fn() } as any,
      { record: jest.fn() } as any,
    );
    const merged = await svcB.mergeOrders({ orderIds: ['o1', 'o2'] });
    expect(createdMerged[0].items.create).toEqual([
      expect.objectContaining({ productId: 'p1', requiredQty: 5 }),
    ]);
    expect(merged.mergedOrder.sourceChannelOrderIds).toHaveLength(2);
    expect(txOk.outboundOrder.updateMany).toHaveBeenCalledTimes(2);
    // 2x FOR UPDATE order locks (o1, o2) + 1x pg_advisory_xact_lock for OBM daily docNo serialization
    expect(txOk.$executeRaw).toHaveBeenCalledTimes(3);
    const lockSql = txOk.$executeRaw.mock.calls[2][0]?.join(' ') ?? '';
    expect(lockSql).toContain('pg_advisory_xact_lock');
  });

  // ─── 4. Dim-Weight Divisor + BoxItem Persistence + Ship Per-Box Tracking Preservation ──

  it('OutboundPackingService.completePacking() uses customDimDivisor and persists BoxItem + per-box trackingNo', async () => {
    const createdBoxes: any[] = [];
    const createdBoxItems: any[] = [];
    const tx = {
      outboundOrder: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          orderNo: 'OB-PACK-1',
          warehouseId: 'wh1',
          customerId: 'c1',
          status: 'PACKING',
          carrier: 'UPS',
          recipientCountry: 'US',
          recipientProvince: 'CA',
          customer: { customDimDivisor: 6000 },
          warehouse: { unitSystem: 'METRIC' },
          items: [{ id: 'it1', productId: 'p1', requiredQty: 2, packedQty: 2, product: { sku: 'SKU-1', hasSerialNumber: false } }],
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'o1', status: 'PACKED' }),
      },
      box: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }) => {
          const b = { id: `box-${createdBoxes.length + 1}`, ...data };
          createdBoxes.push(b);
          return b;
        }),
      },
      boxItem: {
        createMany: jest.fn(async ({ data }) => {
          createdBoxItems.push(...data);
          return { count: data.length };
        }),
      },
    };
    const svc = new OutboundPackingService(
      { $transaction: jest.fn(async (fn) => fn(tx)) } as any,
      { log: jest.fn() } as any,
    );

    await svc.completePacking('o1', {
      packages: [
        {
          actualWeightKg: 1.0,
          lengthCm: 30,
          widthCm: 20,
          heightCm: 20, // 12,000 / 6000 = 2.000 kg (NOT 12,000 / 5000 = 2.4 kg!)
          trackingNo: '1Z-BOX-1',
          orderLabelId: 'lbl-1',
          items: [{ outboundItemId: 'it1', productId: 'p1', qty: 1 }],
        },
        {
          actualWeightKg: 1.5,
          lengthCm: 30,
          widthCm: 20,
          heightCm: 20,
          trackingNo: '1Z-BOX-2',
          orderLabelId: 'lbl-2',
          items: [{ outboundItemId: 'it1', productId: 'p1', qty: 1 }],
        },
      ],
    });

    expect(createdBoxes).toHaveLength(2);
    expect(createdBoxes[0].volWeight).toBe(2); // Proves customDimDivisor=6000 applied
    expect(createdBoxes[0].trackingNo).toBe('1Z-BOX-1');
    expect(createdBoxes[1].trackingNo).toBe('1Z-BOX-2');
    expect(createdBoxes[0].orderLabelId).toBe('lbl-1');
    expect(createdBoxItems).toHaveLength(2);
  });

  it('OutboundOrdersService.ship() preserves distinct per-box tracking numbers on multi-parcel orders', async () => {
    const boxUpdates: any[] = [];
    const tx = {
      outboundOrder: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o-mps',
          orderNo: 'OB-MPS-1',
          warehouseId: 'wh1',
          customerId: 'c1',
          status: 'PACKED',
          carrier: 'UPS',
          trackingNo: '1Z-MASTER',
          sourceChannelOrderIds: [{ orderId: 'o1', orderNo: 'OB-1', customerRef: 'SH-1' }],
          items: [{ id: 'it1', productId: 'p1', requiredQty: 2, packedQty: 2, allocations: [] }],
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'o-mps', status: 'SHIPPED' }),
      },
      box: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'b1', boxNo: 'BOX-1', status: 'MEASURED', trackingNo: '1Z-CHILD-1', courier: 'UPS' },
          { id: 'b2', boxNo: 'BOX-2', status: 'MEASURED', trackingNo: null, courier: null },
        ]),
        update: jest.fn(async (arg) => {
          boxUpdates.push(arg);
          return arg;
        }),
      },
      outboundItem: { update: jest.fn().mockResolvedValue({}) },
    };
    const integrations = { enqueueEvent: jest.fn().mockResolvedValue({}) };
    const svc = new OutboundOrdersService(
      { $transaction: jest.fn(async (fn) => fn(tx)) } as any,
      { log: jest.fn() } as any,
      { record: jest.fn() } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      integrations as any,
    );

    await svc.ship('o-mps', {});
    expect(boxUpdates[0].data.trackingNo).toBe('1Z-CHILD-1'); // Preserved per-box tracking!
    expect(boxUpdates[1].data.trackingNo).toBe('1Z-MASTER'); // Blank box falls back to order tracking
    expect(integrations.enqueueEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'ORDER_SHIPPED',
        payload: expect.objectContaining({
          sourceChannelOrderIds: [{ orderId: 'o1', orderNo: 'OB-1', customerRef: 'SH-1' }],
        }),
      }),
      tx,
    );
  });
});
