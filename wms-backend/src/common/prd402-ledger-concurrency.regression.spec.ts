import { ConflictException, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { FbaOrdersService } from '../fba/fba-orders.service';
import { WavesService } from '../waves/waves.service';
import { OutboundOrdersService } from '../outbound-orders/outbound-orders.service';
import { OutboundPackingService } from '../outbound-orders/outbound-packing.service';
import { ReplenishmentService } from '../replenishment/replenishment.service';
import { ReturnsService } from '../returns/returns.service';
import { StockCountsService } from '../stock-counts/stock-counts.service';
import { ProfitabilityService } from '../finance-ops/profitability.service';
import { InventoryService } from '../inventory/inventory.service';
import { releaseOrderAllocations } from './return-to-stock.util';
import { StaleStateException } from './stale-state.exception';

describe('PRD-402 Concurrency, Ledger Integrity & LMS/P&L Regression Suite', () => {
  it('FbaOrdersService.dispatch() claims status via CAS before mutating inventory so concurrent dispatch fails with StaleStateException', async () => {
    const invUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const tx = {
      fbaOrder: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'fba1',
          orderNo: 'FBA-001',
          warehouseId: 'wh1',
          status: 'LABELED',
          fcCode: 'YYZ4',
          items: [{ id: 'it1', allocations: [{ id: 'al1', inventoryId: 'inv1', qty: 5 }] }],
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }), // Lost CAS race
      },
      inventory: { updateMany: invUpdateMany },
    };
    const prisma = { $transaction: jest.fn(async (fn) => fn(tx)) } as any;
    const svc = new FbaOrdersService(prisma, { log: jest.fn() } as any, { record: jest.fn() } as any);

    await expect(
      svc.dispatch('fba1', { carrier: 'UPS', trackingNo: '1Z999' } as any),
    ).rejects.toThrow(StaleStateException);
    expect(invUpdateMany).not.toHaveBeenCalled();
  });

  it('WavesService.scanSortWall() enforces per-SKU SecondarySortSlotItem tracking (scanning SKU-A twice cannot finish {1xA, 1xB})', async () => {
    const slotItems = [
      { id: 'si_a', productId: 'pA', requiredQty: 1, sortedQty: 0 },
      { id: 'si_b', productId: 'pB', requiredQty: 1, sortedQty: 0 },
    ];
    const slot = {
      id: 'slot1',
      slotNo: 1,
      outboundOrderId: 'o1',
      orderNo: 'OB-1',
      requiredQty: 2,
      sortedQty: 0,
      status: 'PENDING',
      items: slotItems,
      outboundOrder: {
        id: 'o1',
        orderNo: 'OB-1',
        status: 'PICKED',
        items: [
          { productId: 'pA', product: { id: 'pA', sku: 'SKU-A', barcode: 'BC-A', name: 'A' } },
          { productId: 'pB', product: { id: 'pB', sku: 'SKU-B', barcode: 'BC-B', name: 'B' } },
        ],
      },
    };
    const batch = { id: 'b1', waveId: 'w1', wallCode: 'WALL-01', status: 'OPEN', slots: [slot] };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'b1' }]),
      secondarySortBatch: {
        findFirst: jest.fn().mockResolvedValue({ id: 'b1' }),
        findUnique: jest.fn().mockImplementation(async () => batch),
        update: jest.fn(),
      },
      secondarySortSlotItem: {
        updateMany: jest.fn().mockImplementation(async ({ where }) => {
          const item = slotItems.find((i) => i.id === where.id && i.sortedQty < i.requiredQty);
          if (!item) return { count: 0 };
          item.sortedQty += 1;
          return { count: 1 };
        }),
      },
      secondarySortSlot: {
        updateMany: jest.fn().mockImplementation(async () => {
          slot.sortedQty += 1;
          return { count: 1 };
        }),
      },
    };
    const prisma = {
      wave: { findUnique: jest.fn().mockResolvedValue({ id: 'w1', warehouseId: 'wh1' }) },
      $transaction: jest.fn(async (fn) => fn(tx)),
    } as any;
    const svc = new WavesService(prisma, { log: jest.fn() } as any);

    const first = await svc.scanSortWall('w1', { skuOrBarcode: 'SKU-A' });
    expect(first.slotReady).toBe(false);
    expect(first.sortedQty).toBe(1);

    // Second scan of SKU-A MUST fail with NotFoundException (SKU-A already satisfied; slot needs SKU-B)
    await expect(svc.scanSortWall('w1', { skuOrBarcode: 'SKU-A' })).rejects.toThrow(NotFoundException);

    // Scanning SKU-B completes the slot
    const second = await svc.scanSortWall('w1', { skuOrBarcode: 'SKU-B' });
    expect(second.slotReady).toBe(true);
    expect(second.batchCompleted).toBe(true);
  });

  it('OutboundOrdersService.allocate() prioritizes PICK bins ahead of STORAGE for non-expiring lots while keeping strict FEFO for expiring lots', async () => {
    const reservedIds: string[] = [];
    const tx = {
      outboundOrder: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'o1',
          orderNo: 'OB-1',
          warehouseId: 'wh1',
          customerId: 'c1',
          status: 'PENDING',
          items: [{ id: 'oi1', productId: 'p1', requiredQty: 2, product: { sku: 'SKU-1', minShelfLifeDays: 0 } }],
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'o1', status: 'ALLOCATED' }),
      },
      customer: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'c1',
          enforcePrepaidHold: false,
          balance: 1000,
          frozenBalance: 0,
          creditLimit: 0,
        }),
      },
      inventory: {
        findMany: jest.fn().mockResolvedValue([
          // Older inbound STORAGE lot (no expiry)
          {
            id: 'inv_storage',
            warehouseId: 'wh1',
            customerId: 'c1',
            productId: 'p1',
            locationId: 'loc_storage',
            location: { locationType: 'STORAGE' },
            availableQty: 10,
            expiryDate: null,
            inboundDate: new Date('2026-01-01T00:00:00Z'),
            createdAt: new Date('2026-01-01T00:00:00Z'),
          },
          // Newer inbound PICK lot (no expiry) -> MUST win over STORAGE!
          {
            id: 'inv_pick',
            warehouseId: 'wh1',
            customerId: 'c1',
            productId: 'p1',
            locationId: 'loc_pick',
            location: { locationType: 'PICK' },
            availableQty: 10,
            expiryDate: null,
            inboundDate: new Date('2026-06-01T00:00:00Z'),
            createdAt: new Date('2026-06-01T00:00:00Z'),
          },
        ]),
        updateMany: jest.fn().mockImplementation(async ({ where }) => {
          reservedIds.push(where.id);
          return { count: 1 };
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'inv_pick', availableQty: 8 }),
      },
      outboundAllocation: { create: jest.fn().mockResolvedValue({ id: 'oa1' }) },
    };
    const prisma = { $transaction: jest.fn(async (fn) => fn(tx)) } as any;
    const svc = new OutboundOrdersService(prisma, { log: jest.fn() } as any, { record: jest.fn() } as any);

    await svc.allocate('o1');
    expect(reservedIds).toEqual(['inv_pick']);
  });

  it('ReplenishmentService.execute() does not merge destination PICK inventory with different expiryDate or inboundDate', async () => {
    const destFindFirst = jest.fn().mockResolvedValue(null);
    const destCreate = jest.fn().mockResolvedValue({ id: 'inv_dest', availableQty: 5, totalQty: 5 });
    const srcExpiry = new Date('2027-03-01T00:00:00Z');
    const srcInbound = new Date('2026-10-15T08:00:00Z');
    const tx = {
      replenishmentTask: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'rep1',
          taskNo: 'REP-01',
          warehouseId: 'wh1',
          customerId: 'c1',
          productId: 'p1',
          fromLocationId: 'loc_from',
          toLocationId: 'loc_to',
          fromLocation: { code: 'S-01' },
          toLocation: { code: 'P-01' },
          product: { sku: 'SKU-1' },
          requestedQty: 5,
          status: 'PENDING',
          reservedInventoryId: null,
          reservedQty: 0,
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'rep1', status: 'COMPLETED' }),
      },
      inventory: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'inv_src',
            warehouseId: 'wh1',
            customerId: 'c1',
            productId: 'p1',
            locationId: 'loc_from',
            batchNo: 'B1',
            expiryDate: srcExpiry,
            inboundDate: srcInbound,
            storageType: 'DROPSHIP',
            availableQty: 10,
            totalQty: 10,
          })
          .mockImplementationOnce(destFindFirst),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'inv_src', availableQty: 5, totalQty: 5 }),
        create: destCreate,
        aggregate: jest.fn().mockResolvedValue({ _sum: { totalQty: 5 } }),
      },
      location: { update: jest.fn() },
    };
    const prisma = { $transaction: jest.fn(async (fn) => fn(tx)) } as any;
    const invTxRecord = jest.fn().mockResolvedValue({});
    const svc = new ReplenishmentService(prisma, { record: invTxRecord } as any, { log: jest.fn() } as any);

    await svc.execute('rep1', { movedQty: 5 });
    expect(destFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          expiryDate: srcExpiry,
          inboundDate: expect.objectContaining({ gte: expect.any(Date), lt: expect.any(Date) }),
        }),
      }),
    );
    expect(destCreate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ expiryDate: srcExpiry }) }),
    );
    expect(invTxRecord).toHaveBeenCalledWith(
      expect.objectContaining({ sourceKey: 'REPLENISH_OUT:rep1', inventoryId: 'inv_src' }),
      tx,
    );
  });

  it('return-to-stock preserves expiryDate on generated PutawayTask', async () => {
    const expiry = new Date('2027-08-01T00:00:00Z');
    const createdPutaway = jest.fn().mockResolvedValue({ id: 'pt1', taskNo: 'PTR-1' });
    const tx = {
      outboundItem: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'oi1', productId: 'p1', requiredQty: 2, pickedQty: 2, allocations: [{ id: 'a1', inventoryId: 'inv1', qty: 2 }] },
        ]),
      },
      inventory: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'inv1',
          warehouseId: 'wh1',
          customerId: 'c1',
          productId: 'p1',
          locationId: 'loc1',
          batchNo: 'LOT-E',
          expiryDate: expiry,
          inboundDate: new Date('2026-01-10T00:00:00Z'),
          storageType: 'DROPSHIP',
          totalQty: 5,
        }),
        aggregate: jest.fn().mockResolvedValue({ _sum: { totalQty: 5 } }),
      },
      putawayTask: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: createdPutaway,
      },
      outboundAllocation: { delete: jest.fn() },
    };

    await releaseOrderAllocations(
      tx,
      { record: jest.fn() } as any,
      { log: jest.fn() } as any,
      {
        order: {
          id: 'o1',
          orderNo: 'OB-1',
          warehouseId: 'wh1',
          status: 'PICKED',
        },
        refType: 'OUTBOUND_ORDER',
        refId: 'o1',
        refNo: 'OB-1',
        unfreezeReason: 'u',
        returnReason: 'r',
      },
    );

    expect(createdPutaway).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ expiryDate: expiry, originBatchNo: 'LOT-E' }),
      }),
    );
  });

  it('ReturnsService puts DAMAGED returns into frozenQty (availableQty=0) and scopes resolveGradeLocation by warehouseId', async () => {
    const locFindFirst = jest.fn().mockResolvedValue({ id: 'loc_dmg', code: 'DMG-01', warehouseId: 'wh1', status: 'EMPTY' });
    const invCreate = jest.fn().mockResolvedValue({
      id: 'inv_dmg',
      warehouseId: 'wh1',
      customerId: 'c1',
      productId: 'p1',
      locationId: 'loc_dmg',
      batchNo: 'RTN-1',
      availableQty: 0,
      frozenQty: 3,
      totalQty: 3,
    });
    const svc = new ReturnsService({} as any, { log: jest.fn() } as any, { record: jest.fn() } as any);

    await (svc as any).resolveGradeLocation({ location: { findFirst: locFindFirst } }, 'wh1', 'DMG-01', '残品库位');
    expect(locFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ warehouseId: 'wh1' }),
      }),
    );

    await (svc as any).putReturnStock(
      {
        location: { update: jest.fn() },
        inventory: { findFirst: jest.fn().mockResolvedValue(null), create: invCreate },
      },
      {
        warehouseId: 'wh1',
        customerId: 'c1',
        productId: 'p1',
        locationId: 'loc_dmg',
        qty: 3,
        inventoryStatus: 'DAMAGED',
        storageType: 'DROPSHIP',
        returnOrder: { id: 'ret1', returnNo: 'RTN-001' },
        reason: 'damaged',
      },
    );

    expect(invCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          availableQty: 0,
          frozenQty: 3,
          totalQty: 3,
          inventoryStatus: 'DAMAGED',
          freezeReason: 'DAMAGED_RETURN',
        }),
      }),
    );
  });

  it('StockCountsService.approve() restricts unfreezing on FULL counts strictly to freezeReason=SHORT_PICK', async () => {
    const invUpdateMany = jest.fn().mockResolvedValue({ count: 0 });
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      stockCount: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'sc1',
          countNo: 'SC-1',
          warehouseId: 'wh1',
          type: 'FULL',
          status: 'REVIEW',
          isOpening: false,
          thresholdPct: 5,
          startedAt: new Date(),
          createdAt: new Date(),
          lines: [
            {
              id: 'l1',
              inventoryId: 'inv_qh',
              locationId: 'loc1',
              productId: 'p1',
              customerId: 'c1',
              batchNo: null,
              snapshotQty: 10,
              countedQty: 10,
              recountQty: null,
              finalQty: 10,
              countedBy: 'op@example.com',
              location: { code: 'A-01' },
              product: { sku: 'SKU-1' },
            },
          ],
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'sc1', status: 'APPROVED' }),
      },
      inventoryTransaction: { groupBy: jest.fn().mockResolvedValue([]) },
      stockCountLine: { updateMany: jest.fn(), update: jest.fn() },
      inventory: { updateMany: invUpdateMany },
    };
    const prisma = { $transaction: jest.fn(async (fn) => fn(tx)) } as any;
    const svc = new StockCountsService(prisma, { log: jest.fn() } as any, { record: jest.fn() } as any);

    await svc.approve('sc1', {}, { sub: 'admin1', email: 'admin@example.com', role: 'SUPER_ADMIN' });
    expect(invUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          inventoryStatus: 'FROZEN',
          freezeReason: 'SHORT_PICK',
        }),
      }),
    );
  });

  it('ProfitabilityService parses OperationLog JSON string afterData for true UPH and converts mixed-currency P&L summary', async () => {
    const prisma = {
      operationLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            operatorId: 'op1',
            entityType: 'OUTBOUND_ORDER',
            action: 'PICK',
            afterData: JSON.stringify({ sku: 'SKU-1', qty: 25 }),
            createdAt: new Date('2026-12-10T10:15:00Z'),
          },
          {
            operatorId: 'op1',
            entityType: 'OUTBOUND_ORDER',
            action: 'PACK',
            afterData: JSON.stringify({ sku: 'SKU-1', qty: 15 }),
            createdAt: new Date('2026-12-10T10:30:00Z'),
          },
        ]),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: 'op1', name: 'Alex', email: 'alex@wh.local', role: 'OPERATOR', warehouseId: 'wh1' }]),
      },
      vasWorkOrder: { findMany: jest.fn().mockResolvedValue([]) },
      warehouse: { findMany: jest.fn().mockResolvedValue([{ id: 'wh1', code: 'WH1', name: 'WH1', hourlyLaborRate: 20 }]) },
      customer: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'c_cad', code: 'C-CAD', name: 'CAD Client', billingCurrency: 'CAD' },
          { id: 'c_usd', code: 'C-USD', name: 'USD Client', billingCurrency: 'USD' },
        ]),
      },
      currency: {
        findMany: jest.fn().mockResolvedValue([
          { code: 'CAD', exchangeRateToBase: 1, isBase: true },
          { code: 'USD', exchangeRateToBase: 1.4, isBase: false },
        ]),
      },
      customerBill: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'b1', customerId: 'c_cad', amount: 100, currency: 'CAD' },
          { id: 'b2', customerId: 'c_usd', amount: 100, currency: 'USD' },
        ]),
      },
      outboundOrder: { findMany: jest.fn().mockResolvedValue([]) },
      carrierBillLine: { findMany: jest.fn().mockResolvedValue([]) },
      packagingConsumption: { findMany: jest.fn().mockResolvedValue([]) },
      receivingOrder: { findMany: jest.fn().mockResolvedValue([]) },
      manualCharge: { findMany: jest.fn().mockResolvedValue([]) },
    } as any;

    const svc = new ProfitabilityService(prisma);

    // 1. LMS UPH parses JSON string afterData -> 25 + 15 = 40 units over 1 active hour (UPH=40, LPH=2)
    const lms = await svc.lmsLeaderboard({ period: '2026-12' });
    expect(lms.operators).toHaveLength(1);
    expect(lms.operators[0].unitsProcessed).toBe(40);
    expect(lms.operators[0].uph).toBe(40);
    expect(lms.operators[0].lph).toBe(2);

    // 2. Customer P&L converts USD 100 (= CAD 140) + CAD 100 = CAD 240 in summaryCurrency='CAD'
    const pnl = await svc.customerPnl({ period: '2026-12' });
    expect(pnl.summary.summaryCurrency).toBe('CAD');
    expect(pnl.summary.totalRevenue).toBe(240);
    expect(pnl.summary.summaryFxWarnings).toEqual([]);
    // Verify carrierBillLine query uses outboundOrderId / importBatch.billingPeriod instead of createdAt
    const cbWhere = prisma.carrierBillLine.findMany.mock.calls[0][0].where;
    expect(cbWhere.createdAt).toBeUndefined();
    expect(cbWhere.OR).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ outboundOrderId: null, importBatch: { billingPeriod: '2026-12' } }),
      ]),
    );
  });

  it('InventoryService.bulkImportOpeningStock() marks chunk locations OCCUPIED per chunk and reports committed row count on mid-import failure', async () => {
    const locationUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    let chunkCalls = 0;
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      inventoryTransaction: { findFirst: jest.fn().mockResolvedValue(null) },
      inventory: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }) => ({ id: `inv_${Math.random()}`, ...data })),
      },
      location: { updateMany: locationUpdateMany },
    };
    const prisma = {
      warehouse: { findUnique: jest.fn().mockResolvedValue({ id: 'wh1', code: 'WH1', name: 'WH1' }) },
      customer: { findMany: jest.fn().mockResolvedValue([{ id: 'c1', code: 'C1', name: 'C1', status: 'ACTIVE' }]) },
      product: { findMany: jest.fn().mockResolvedValue([{ id: 'p1', sku: 'SKU-1', customerId: 'c1', unit: 'pcs' }]) },
      location: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'loc1', code: 'A-01', status: 'EMPTY' },
          { id: 'loc2', code: 'A-02', status: 'EMPTY' },
        ]),
      },
      inventoryTransaction: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(async (fn) => {
        chunkCalls += 1;
        if (chunkCalls === 2) {
          throw new Error('transient DB disconnect');
        }
        return fn(tx);
      }),
    } as any;

    const svc = new InventoryService(prisma, { log: jest.fn() } as any, { record: jest.fn() } as any);
    const lines = ['sku,customerCode,locationCode,qty'];
    for (let i = 0; i < 250; i += 1) lines.push('SKU-1,C1,A-01,1');
    for (let i = 0; i < 10; i += 1) lines.push('SKU-1,C1,A-02,1');

    await expect(
      svc.bulkImportOpeningStock({
        warehouseId: 'wh1',
        referenceNo: 'OPEN-PARTIAL-1',
        csvText: lines.join('\n'),
        dryRun: false,
      }),
    ).rejects.toThrow(InternalServerErrorException);

    // Chunk 1 committed and marked loc1 OCCUPIED inside its own transaction
    expect(locationUpdateMany).toHaveBeenCalledTimes(1);
    expect(locationUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['loc1'] }, status: 'EMPTY' },
      data: { status: 'OCCUPIED' },
    });

    // Error explicitly communicates committed row count (250) so operator does not re-import prior rows
    chunkCalls = 0;
    await expect(
      svc.bulkImportOpeningStock({
        warehouseId: 'wh1',
        referenceNo: 'OPEN-PARTIAL-1',
        csvText: lines.join('\n'),
        dryRun: false,
      }),
    ).rejects.toThrow(/前 250 行已提交/);
  });

  it('ProfitabilityService.customerPnl() batches carrierBillLine outboundOrderId IN-clauses at 5,000 IDs for high-volume warehouses', async () => {
    const orders = Array.from({ length: 6_200 }, (_, i) => ({
      id: `ord_${i}`,
      customerId: 'c1',
      warehouseId: 'wh1',
      items: [{ requiredQty: 1 }],
      pickingStartedAt: null,
      pickedAt: null,
      packingStartedAt: null,
      packedAt: null,
      labels: [],
    }));
    const carrierBillLineFindMany = jest
      .fn()
      .mockResolvedValueOnce([{ outboundOrderId: 'ord_0', customerId: 'c1', carrierTotalCost: 10, importBatch: { currency: 'USD' } }])
      .mockResolvedValueOnce([{ outboundOrderId: 'ord_6000', customerId: 'c1', carrierTotalCost: 15, importBatch: { currency: 'USD' } }]);

    const prisma = {
      warehouse: { findMany: jest.fn().mockResolvedValue([{ id: 'wh1', code: 'WH1', name: 'WH1', hourlyLaborRate: 20 }]) },
      customer: { findMany: jest.fn().mockResolvedValue([{ id: 'c1', code: 'C1', name: 'C1', billingCurrency: 'USD' }]) },
      currency: { findMany: jest.fn().mockResolvedValue([{ code: 'USD', exchangeRateToBase: 1, isBase: true }]) },
      customerBill: { findMany: jest.fn().mockResolvedValue([{ id: 'b1', customerId: 'c1', amount: 100, currency: 'USD' }]) },
      outboundOrder: { findMany: jest.fn().mockResolvedValue(orders) },
      carrierBillLine: { findMany: carrierBillLineFindMany },
      packagingConsumption: { findMany: jest.fn().mockResolvedValue([]) },
      vasWorkOrder: { findMany: jest.fn().mockResolvedValue([]) },
      receivingOrder: { findMany: jest.fn().mockResolvedValue([]) },
      manualCharge: { findMany: jest.fn().mockResolvedValue([]) },
    } as any;

    const svc = new ProfitabilityService(prisma);
    const pnl = await svc.customerPnl({ period: '2026-12' });

    expect(carrierBillLineFindMany).toHaveBeenCalledTimes(2);
    expect(carrierBillLineFindMany.mock.calls[0][0].where.OR[0].outboundOrderId.in).toHaveLength(5_000);
    expect(carrierBillLineFindMany.mock.calls[1][0].where.outboundOrderId.in).toHaveLength(1_200);
    expect(pnl.summary.totalCarrierCost).toBe(25);
  });

  it('OutboundPackingService.pack() serializes boxNo creation via advisory lock, handles P2002 race fallback, and rejects cross-order box hijacking', async () => {
    const executeRaw = jest.fn().mockResolvedValue(1);
    const boxUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const baseOrder = {
      id: 'ord_1',
      orderNo: 'OB-1',
      warehouseId: 'wh1',
      status: 'PACKING',
      carrier: 'UPS',
      items: [{ id: 'it1', requiredQty: 5, packedQty: 0, product: { sku: 'SKU-1' } }],
    };

    // Case 1: Box already belongs to another order -> ConflictException
    const txCrossOrder = {
      $executeRaw: executeRaw,
      outboundOrder: { findUnique: jest.fn().mockResolvedValue(baseOrder) },
      outboundItem: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({ packedQty: 1 }),
      },
      box: {
        findFirst: jest.fn().mockResolvedValue({ id: 'box_other', outboundOrderId: 'ord_OTHER' }),
        create: jest.fn(),
        update: jest.fn(),
      },
    };
    const svc1 = new OutboundPackingService(
      { $transaction: jest.fn(async (fn) => fn(txCrossOrder)) } as any,
      { log: jest.fn() } as any,
    );
    await expect(svc1.pack('ord_1', { sku: 'SKU-1', qty: 1, boxNo: 'BOX-SHARED' } as any)).rejects.toThrow(
      ConflictException,
    );
    expect(executeRaw).toHaveBeenCalledTimes(1);

    // Case 2: Concurrent P2002 unique violation on create falls back to atomic increment for same order
    const txRace = {
      outboundOrder: { findUnique: jest.fn().mockResolvedValue(baseOrder) },
      outboundItem: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue({ packedQty: 2 }),
      },
      box: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockRejectedValue({ code: 'P2002' }),
        updateMany: boxUpdateMany,
      },
    };
    const svc2 = new OutboundPackingService(
      { $transaction: jest.fn(async (fn) => fn(txRace)) } as any,
      { log: jest.fn() } as any,
    );
    const res = await svc2.pack('ord_1', { sku: 'SKU-1', qty: 2, boxNo: 'BOX-NEW' } as any);
    expect(res.boxNo).toBe('BOX-NEW');
    expect(boxUpdateMany).toHaveBeenCalledWith({
      where: { boxNo: 'BOX-NEW', outboundOrderId: 'ord_1' },
      data: { pieces: { increment: 2 } },
    });
  });
});
