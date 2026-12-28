import { BadRequestException } from '@nestjs/common';
import { StaleStateException } from '../common/stale-state.exception';
import { VasService } from './vas.service';
import { BillsService } from '../bills/bills.service';

describe('P1-1 VAS Work Order Engine (Atomic Inventory Conversion, Storage-Age Inheritance & Billing)', () => {
  // ─── 1. Full Lifecycle + Storage-Age Inheritance + Partial Scrap/Unfreeze ─
  it('runs Quote -> Confirm/Freeze (DAMAGED RMA) -> Start -> QC Reject -> QC Approve with atomic stock conversion & earliest inboundDate inheritance', async () => {
    const oldDate = new Date('2026-08-01T00:00:00.000Z');
    const newerDate = new Date('2026-10-15T00:00:00.000Z');

    const invStore: Record<string, any> = {
      'inv-old': {
        id: 'inv-old',
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        productId: 'p-old',
        locationId: 'loc-dmg',
        batchNo: 'B-OLD',
        availableQty: 6,
        frozenQty: 0,
        totalQty: 6,
        inventoryStatus: 'DAMAGED',
        inboundDate: oldDate,
        storageType: 'FBA',
      },
      'inv-new': {
        id: 'inv-new',
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        productId: 'p-old',
        locationId: 'loc-dmg',
        batchNo: 'B-NEW',
        availableQty: 10,
        frozenQty: 0,
        totalQty: 10,
        inventoryStatus: 'DAMAGED',
        inboundDate: newerDate,
        storageType: 'FBA',
      },
    };
    const createdTargets: any[] = [];
    const invTxs: any[] = [];
    const outboxEvents: any[] = [];

    const vasState: any = {
      id: 'vas-1',
      vasNo: 'VAS-261218-0001',
      warehouseId: 'wh-1',
      customerId: 'cust-1',
      vasType: 'RMA_REFURBISH',
      status: 'DRAFT',
      quotedAmount: null,
      actualFeeAmount: 0,
      currency: 'CAD',
      laborMinutes: 0,
      evidencePhotosJson: null,
      operatorId: null,
      qcBy: null,
      qcRejectReason: null,
      completedAt: null,
      remark: 'Refurbish damaged returns to clean FNSKU',
    };

    const linesState: any[] = [
      {
        id: 'vl-src',
        vasWorkOrderId: 'vas-1',
        direction: 'CONSUME_SOURCE',
        productId: 'p-old',
        inventoryId: null,
        lockedAllocationsJson: null,
        fromInventoryStatus: 'DAMAGED',
        targetLocationId: null,
        newFnsku: null,
        plannedQty: 10,
        completedQty: 0,
        scrapQty: 0,
      },
      {
        id: 'vl-dst',
        vasWorkOrderId: 'vas-1',
        direction: 'PRODUCE_TARGET',
        productId: 'p-new',
        inventoryId: null,
        lockedAllocationsJson: null,
        fromInventoryStatus: 'QUALIFIED',
        targetLocationId: 'loc-good',
        newFnsku: 'X001NEWFNSKU',
        plannedQty: 10,
        completedQty: 0,
        scrapQty: 0,
      },
    ];

    let feesState: any[] = [];

    const tx: any = {
      vasWorkOrder: {
        findUnique: jest.fn(async () => ({
          ...vasState,
          lines: linesState.map((l) => ({ ...l })),
          feeItems: feesState.map((f) => ({ ...f })),
        })),
        findUniqueOrThrow: jest.fn(async () => ({
          ...vasState,
          lines: linesState.map((l) => ({ ...l })),
          feeItems: feesState.map((f) => ({ ...f })),
        })),
        updateMany: jest.fn(async ({ where, data }: any) => {
          if (where.status && where.status !== vasState.status) return { count: 0 };
          Object.assign(vasState, data);
          return { count: 1 };
        }),
        update: jest.fn(async ({ data }: any) => {
          Object.assign(vasState, data);
          return { ...vasState };
        }),
      },
      vasWorkOrderLine: {
        update: jest.fn(async ({ where, data }: any) => {
          const l = linesState.find((x) => x.id === where.id);
          if (l) Object.assign(l, data);
          return l;
        }),
      },
      vasWorkOrderFee: {
        deleteMany: jest.fn(async () => {
          feesState = [];
          return { count: 0 };
        }),
        createMany: jest.fn(async ({ data }: any) => {
          for (const d of data) {
            feesState.push({ id: `fee-${feesState.length + 1}`, ...d });
          }
          return { count: data.length };
        }),
        findMany: jest.fn(async () => feesState.map((f) => ({ ...f }))),
      },
      inventory: {
        findMany: jest.fn(async ({ where }: any) =>
          Object.values(invStore)
            .filter(
              (i) =>
                i.warehouseId === where.warehouseId &&
                i.customerId === where.customerId &&
                i.productId === where.productId &&
                (!where.inventoryStatus || i.inventoryStatus === where.inventoryStatus) &&
                i.availableQty > 0,
            )
            .sort((a, b) => a.inboundDate.getTime() - b.inboundDate.getTime()),
        ),
        findUnique: jest.fn(async ({ where }: any) => (invStore[where.id] ? { ...invStore[where.id] } : null)),
        findFirst: jest.fn(async () => null),
        updateMany: jest.fn(async ({ where, data }: any) => {
          const row = invStore[where.id];
          if (!row) return { count: 0 };
          if (where.availableQty?.gte !== undefined && row.availableQty < where.availableQty.gte) return { count: 0 };
          if (where.frozenQty?.gte !== undefined && row.frozenQty < where.frozenQty.gte) return { count: 0 };
          if (where.totalQty?.gte !== undefined && row.totalQty < where.totalQty.gte) return { count: 0 };
          if (data.availableQty?.decrement) row.availableQty -= data.availableQty.decrement;
          if (data.availableQty?.increment) row.availableQty += data.availableQty.increment;
          if (data.frozenQty?.increment) row.frozenQty += data.frozenQty.increment;
          if (data.frozenQty?.decrement) row.frozenQty -= data.frozenQty.decrement;
          if (data.totalQty?.decrement) row.totalQty -= data.totalQty.decrement;
          return { count: 1 };
        }),
        aggregate: jest.fn(async () => ({ _sum: { totalQty: 1 } })),
        update: jest.fn(async ({ where, data }: any) => {
          const row = invStore[where.id];
          if (data.frozenQty?.decrement) row.frozenQty -= data.frozenQty.decrement;
          if (data.totalQty?.decrement) row.totalQty -= data.totalQty.decrement;
          if (data.availableQty?.increment) row.availableQty += data.availableQty.increment;
          return { ...row };
        }),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: `inv-target-${createdTargets.length + 1}`, ...data };
          createdTargets.push(row);
          return row;
        }),
      },
    };

    const prisma: any = {
      $transaction: jest.fn(async (fn: any) => fn(tx)),
    };
    const opLog: any = { log: jest.fn() };
    const invTx: any = {
      record: jest.fn(async (d: any) => {
        invTxs.push(d);
      }),
    };
    const integrations: any = {
      enqueueEvent: jest.fn(async (e: any) => {
        outboxEvents.push(e);
      }),
    };

    const svc = new VasService(prisma, opLog, invTx, integrations);

    // Invalid jump DRAFT -> COMPLETED must throw 409 StaleStateException
    await expect(svc.approveQcAndComplete('vas-1')).rejects.toThrow(StaleStateException);

    // 1. Quote: DRAFT -> QUOTED_PENDING_CONFIRM ($15.00 for 10 units @ $1.50)
    const quoted = await svc.quote('vas-1', {
      quotedAmount: 15,
      feeItems: [{ itemCode: 'REFURBISH', feeName: '退件翻新换标费', qty: 10, unitPrice: 1.5, billable: true }],
    });
    expect(quoted.status).toBe('QUOTED_PENDING_CONFIRM');
    expect(outboxEvents.some((e) => e.eventType === 'VAS_QUOTED')).toBe(true);

    // 2. Customer confirms quote in Portal -> freezes 10 DAMAGED units FIFO (6 from inv-old + 4 from inv-new)
    const frozen = await svc.freezeMaterials('vas-1', { sub: 'cust-user-1' }, 'cust-1');
    expect(frozen.status).toBe('MATERIAL_FROZEN');
    expect(invStore['inv-old'].availableQty).toBe(0);
    expect(invStore['inv-old'].frozenQty).toBe(6);
    expect(invStore['inv-new'].availableQty).toBe(6);
    expect(invStore['inv-new'].frozenQty).toBe(4);

    // 3. Start work: MATERIAL_FROZEN -> IN_PROGRESS
    const started = await svc.startWork('vas-1', { sub: 'op-1' });
    expect(started.status).toBe('IN_PROGRESS');

    // 4. Submit QC: 8 refurbished OK, 1 scrapped (9 consumed total, 1 locked unit unused -> must unfreeze!)
    const inQc = await svc.submitForQc(
      'vas-1',
      {
        laborMinutes: 35,
        evidencePhotos: ['https://cdn.example.com/after.jpg'],
        lineProgress: [
          { lineId: 'vl-src', completedQty: 8, scrapQty: 1 },
          { lineId: 'vl-dst', completedQty: 8 },
        ],
      },
      { sub: 'op-1' },
    );
    expect(inQc.status).toBe('QC_REVIEW');

    // 5. Reject QC once -> returns to IN_PROGRESS, then re-submit
    const rejected = await svc.rejectQc('vas-1', { reason: 'Label misaligned on 1 unit' }, { sub: 'qc-1' });
    expect(rejected.status).toBe('IN_PROGRESS');
    expect(rejected.qcRejectReason).toContain('misaligned');

    await svc.submitForQc('vas-1', { laborMinutes: 40 }, { sub: 'op-1' });

    // 6. Approve QC -> Atomic inventory conversion!
    const done = await svc.approveQcAndComplete('vas-1', { sub: 'qc-1' });
    expect(done.status).toBe('COMPLETED');
    expect(done.actualFeeAmount).toBe(15);

    // Source inv-old (6 locked) -> all 6 consumed (total=0, frozen=0)
    expect(invStore['inv-old'].frozenQty).toBe(0);
    expect(invStore['inv-old'].totalQty).toBe(0);

    // Source inv-new (4 locked) -> 3 consumed + 1 unused unfrozen back to available! (avail 6+1=7, total 10-3=7, frozen=0)
    expect(invStore['inv-new'].frozenQty).toBe(0);
    expect(invStore['inv-new'].availableQty).toBe(7);
    expect(invStore['inv-new'].totalQty).toBe(7);

    // Produced target inventory: 8 QUALIFIED units inheriting earliest inboundDate (2026-08-01) & storageType ('FBA')!
    expect(createdTargets).toHaveLength(1);
    expect(createdTargets[0].productId).toBe('p-new');
    expect(createdTargets[0].availableQty).toBe(8);
    expect(createdTargets[0].inventoryStatus).toBe('QUALIFIED');
    expect(createdTargets[0].inboundDate).toEqual(oldDate);
    expect(createdTargets[0].storageType).toBe('FBA');

    expect(outboxEvents.some((e) => e.eventType === 'VAS_WORK_ORDER_COMPLETED')).toBe(true);
    expect(invTxs.filter((t) => t.type === 'FREEZE')).toHaveLength(2);
    expect(invTxs.filter((t) => t.type === 'UNFREEZE')).toHaveLength(1);
  });

  // ─── 2. Cancel Unfreezes Locked Materials Cleanly ─────────────────────
  it('unfreezes all locked source batches when a MATERIAL_FROZEN VAS order is cancelled', async () => {
    const invRow = {
      id: 'inv-1',
      warehouseId: 'wh-1',
      customerId: 'cust-1',
      productId: 'p-1',
      locationId: 'loc-1',
      batchNo: 'B1',
      availableQty: 2,
      frozenQty: 8,
      totalQty: 10,
      inventoryStatus: 'QUALIFIED',
    };
    const vasState: any = {
      id: 'vas-cancel-1',
      vasNo: 'VAS-261218-0002',
      warehouseId: 'wh-1',
      customerId: 'cust-1',
      status: 'MATERIAL_FROZEN',
      remark: null,
    };
    const linesState: any[] = [
      {
        id: 'vl-1',
        direction: 'CONSUME_SOURCE',
        productId: 'p-1',
        lockedAllocationsJson: JSON.stringify([
          { inventoryId: 'inv-1', locationId: 'loc-1', batchNo: 'B1', qty: 8, inboundDate: null, storageType: 'DROPSHIP', inventoryStatus: 'QUALIFIED' },
        ]),
      },
    ];

    const tx: any = {
      vasWorkOrder: {
        findUnique: jest.fn(async () => ({ ...vasState, lines: linesState, feeItems: [] })),
        findUniqueOrThrow: jest.fn(async () => ({ ...vasState, lines: linesState, feeItems: [] })),
        updateMany: jest.fn(async ({ data }: any) => {
          Object.assign(vasState, data);
          return { count: 1 };
        }),
      },
      vasWorkOrderLine: {
        update: jest.fn(async ({ data }: any) => {
          Object.assign(linesState[0], data);
          return linesState[0];
        }),
      },
      inventory: {
        findUnique: jest.fn(async () => ({ ...invRow })),
        update: jest.fn(async ({ data }: any) => {
          if (data.frozenQty?.decrement) invRow.frozenQty -= data.frozenQty.decrement;
          if (data.availableQty?.increment) invRow.availableQty += data.availableQty.increment;
          return { ...invRow };
        }),
      },
    };

    const svc = new VasService(
      { $transaction: jest.fn(async (fn: any) => fn(tx)) } as any,
      { log: jest.fn() } as any,
      { record: jest.fn() } as any,
    );

    // Customer Portal cannot cancel an already MATERIAL_FROZEN work order
    await expect(svc.cancel('vas-cancel-1', {}, undefined, 'cust-1')).rejects.toThrow(BadRequestException);

    // Staff cancels -> unfreezes 8 units back to available (available=10, frozen=0)
    const cancelled = await svc.cancel('vas-cancel-1', { reason: 'Client withdrew request' }, { sub: 'admin-1' });
    expect(cancelled.status).toBe('CANCELLED');
    expect(invRow.availableQty).toBe(10);
    expect(invRow.frozenQty).toBe(0);
    expect(linesState[0].lockedAllocationsJson).toBeNull();
  });

  // ─── 3. BillsService.compute(): Auto-Rollup of Completed VAS Fees ─────
  it('rolls completed billable VAS work order fees (with FX conversion & warehouse province tax) into monthly CustomerBill', async () => {
    const prisma: any = {
      surcharge: { findMany: jest.fn(async () => []) },
      taxRate: {
        findMany: jest.fn(async () => [
          { countryCode: 'CA', jurisdiction: 'ON', taxType: 'HST', ratePercent: 13 },
        ]),
      },
      dictionary: { findMany: jest.fn(async () => []) },
      outboundOrder: { findMany: jest.fn(async () => []) },
      receivingOrder: { findMany: jest.fn(async () => []) },
      returnOrder: { findMany: jest.fn(async () => []) },
      packagingConsumption: { findMany: jest.fn(async () => []) },
      fbaChargeRecord: { findMany: jest.fn(async () => []) },
      manualCharge: { findMany: jest.fn(async () => []) },
      fuelSurchargeRate: { findMany: jest.fn(async () => []) },
      odaRemoteArea: { findMany: jest.fn(async () => []) },
      currency: {
        findMany: jest.fn(async () => [
          { code: 'CAD', exchangeRateToBase: 1.0 },
          { code: 'USD', exchangeRateToBase: 1.4 },
        ]),
      },
      customer: { findUnique: jest.fn(async () => ({ customDimDivisor: null })) },
      vasWorkOrder: {
        findMany: jest.fn(async () => [
          {
            id: 'vas-100',
            vasNo: 'VAS-261215-0001',
            vasType: 'FNSKU_RELABEL',
            currency: 'USD',
            laborMinutes: 25,
            completedAt: new Date('2026-12-15T18:00:00.000Z'),
            warehouse: { address: 'CA/ON/Toronto//1 Main///M5V 1E3', timezone: 'UTC' },
            feeItems: [
              { id: 'fi-1', itemCode: 'LABEL_FNSKU', feeName: 'FNSKU换标', qty: 100, unitPrice: 0.5, amount: 50, billable: true }, // USD 50 * 1.4 = CAD 70.00
              { id: 'fi-2', itemCode: 'INTERNAL_COST', feeName: '内部工时成本', qty: 1, unitPrice: 10, amount: 10, billable: false }, // excluded!
            ],
          },
        ]),
      },
      inventorySnapshotRun: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
      inventoryDailySnapshot: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
      inventoryTransaction: { count: jest.fn(async () => 0) },
    };

    const svc = new BillsService(prisma, {} as any, { log: jest.fn() } as any);
    const res = await (svc as any).compute('cust-1', '2026-12', [], [], undefined, 'CAD');

    const vasLine = res.lines.find((l: any) => l.feeType === 'VAS_WORK_ORDER_FEE');
    expect(vasLine).toBeDefined();
    expect(vasLine.totalAmount).toBe(70); // USD 50 -> CAD 70.00 (internal non-billable excluded!)
    // CAD 70.00 + 13% ON HST ($9.10) = CAD 79.10
    expect(res.total).toBe(79.1);
  });
});
