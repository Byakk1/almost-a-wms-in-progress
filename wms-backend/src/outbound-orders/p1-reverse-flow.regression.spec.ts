import { BadRequestException, ConflictException } from '@nestjs/common';
import { OutboundOrdersService } from './outbound-orders.service';
import { InterceptsService } from '../intercepts/intercepts.service';
import { PutawayTasksService } from '../putaway-tasks/putaway-tasks.service';
import { StockCountsService } from '../stock-counts/stock-counts.service';
import { AuthService } from '../auth/auth.service';
import { ProductsService } from '../products/products.service';
import { Role } from '@prisma/client';
import ExcelJS from 'exceljs';

describe('v0.1 & v0.2 P1 Reverse-Flow Regression Suite', () => {
  // ─── P0: Safe env-based admin bootstrap ─────────────────────────────────
  describe('AuthService.ensureBootstrapAdmin()', () => {
    const origEnv = { ...process.env };
    afterEach(() => {
      process.env = { ...origEnv };
    });

    it('creates initial SUPER_ADMIN from env when none exists, and never overwrites an existing admin', async () => {
      process.env.BOOTSTRAP_ADMIN_EMAIL = 'admin@cherry-wms.local';
      process.env.BOOTSTRAP_ADMIN_PASSWORD = 'StrongPassword123!';
      process.env.BOOTSTRAP_ADMIN_NAME = 'Bootstrap Admin';

      const users: any[] = [];
      const prisma: any = {
        user: {
          count: jest.fn(async ({ where }) => users.filter((u) => u.role === where.role).length),
          findUnique: jest.fn(async ({ where }) => users.find((u) => u.email === where.email) ?? null),
          create: jest.fn(async ({ data }) => {
            const row = { id: `u-${users.length + 1}`, ...data };
            users.push(row);
            return row;
          }),
        },
      };
      const opLog: any = { log: jest.fn() };
      const auth = new AuthService({ sign: jest.fn(), verify: jest.fn() } as any, prisma, opLog);

      const first = await auth.ensureBootstrapAdmin();
      expect(first).toEqual({ created: true, email: 'admin@cherry-wms.local' });
      expect(users).toHaveLength(1);
      expect(users[0].role).toBe(Role.SUPER_ADMIN);
      expect(users[0].passwordHash).not.toBe('StrongPassword123!');

      // Second boot with a DIFFERENT password must NEVER reset or overwrite the existing admin
      process.env.BOOTSTRAP_ADMIN_PASSWORD = 'DifferentPassword999!';
      const second = await auth.ensureBootstrapAdmin();
      expect(second).toEqual({ created: false, reason: 'ALREADY_EXISTS' });
      expect(users).toHaveLength(1);
      expect(prisma.user.create).toHaveBeenCalledTimes(1);
    });
  });

  // ─── P1 #1: Active intercept blocks ship / picking / packing & guards post-ship completion ───
  describe('P1 #1 — Order interception blocks fulfillment & guards post-ship complete()', () => {
    it('blocks ship() and startPicking() when an active OrderIntercept exists', async () => {
      const activeIntercept = { id: 'ic-1', interceptNo: 'IC-261217-0001', status: 'WAREHOUSE_HOLDING' };
      const tx: any = {
        outboundOrder: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'ord-1',
            orderNo: 'OUT-001',
            warehouseId: 'wh-1',
            status: 'PACKED',
            carrier: 'DemoExpress',
            trackingNo: 'TRK-001',
            items: [],
          }),
        },
        orderIntercept: {
          findFirst: jest.fn().mockResolvedValue(activeIntercept),
        },
      };
      const prisma: any = {
        $transaction: jest.fn(async (fn: any) => fn(tx)),
        outboundOrder: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'ord-1',
            orderNo: 'OUT-001',
            warehouseId: 'wh-1',
            status: 'ALLOCATED',
          }),
        },
        orderIntercept: {
          findFirst: jest.fn().mockResolvedValue(activeIntercept),
        },
      };

      const svc = new OutboundOrdersService(prisma, { log: jest.fn() } as any, { record: jest.fn() } as any);

      await expect(svc.ship('ord-1', {})).rejects.toThrow(/拦截单 IC-261217-0001/);
      await expect(svc.startPicking('ord-1')).rejects.toThrow(/拦截单 IC-261217-0001/);
    });

    it('refuses to silently complete a WAREHOUSE_ONLY intercept when order is already SHIPPED and guards concurrent claims', async () => {
      const shippedOrder = {
        id: 'ord-1',
        orderNo: 'OUT-001',
        warehouseId: 'wh-1',
        status: 'SHIPPED',
        shippedAt: new Date(),
        trackingNo: 'TRK-001',
      };
      const tx1: any = {
        orderIntercept: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'ic-1',
            interceptNo: 'IC-261217-0001',
            warehouseId: 'wh-1',
            interceptType: 'WAREHOUSE_ONLY',
            status: 'WAREHOUSE_HOLDING',
            outboundOrder: shippedOrder,
          }),
        },
      };
      const intercepts = new InterceptsService(
        { $transaction: jest.fn(async (fn: any) => fn(tx1)) } as any,
        { log: jest.fn() } as any,
        { record: jest.fn() } as any,
      );

      await expect(intercepts.complete('ic-1', {})).rejects.toThrow(BadRequestException);

      // Concurrent completion: updateMany returns count=0 -> ConflictException
      const tx2: any = {
        orderIntercept: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'ic-2',
            interceptNo: 'IC-261217-0002',
            warehouseId: 'wh-1',
            interceptType: 'WAREHOUSE_ONLY',
            status: 'WAREHOUSE_HOLDING',
            outboundOrder: { ...shippedOrder, status: 'ALLOCATED', shippedAt: null },
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
      };
      const intercepts2 = new InterceptsService(
        { $transaction: jest.fn(async (fn: any) => fn(tx2)) } as any,
        { log: jest.fn() } as any,
        { record: jest.fn() } as any,
      );

      await expect(intercepts2.complete('ic-2', {})).rejects.toThrow(ConflictException);
    });
  });

  // ─── P1 #2: Short pick freezes bin inventory + triggers SPOT StockCount + approval unfreezes ───
  describe('P1 #2 — Short-pick freezes suspect bin, creates SPOT count, and approval unfreezes', () => {
    it('freezes A-01 inventory and opens a SPOT StockCount on SHORT_PICK, so next allocation skips A-01', async () => {
      const invA = {
        id: 'inv-A01',
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        productId: 'prod-1',
        locationId: 'loc-A01',
        batchNo: 'B1',
        availableQty: 0,
        frozenQty: 3,
        totalQty: 3,
        inventoryStatus: 'QUALIFIED',
        location: { code: 'A-01' },
      };
      const createdCounts: any[] = [];
      const orderState = { id: 'ord-1', orderNo: 'OUT-SHORT-1', warehouseId: 'wh-1', status: 'PICKING' };

      const tx: any = {
        outboundOrder: {
          findUnique: jest.fn(async () => ({ ...orderState })),
          findUniqueOrThrow: jest.fn(async () => ({ ...orderState })),
          updateMany: jest.fn(async ({ data }) => {
            Object.assign(orderState, data);
            return { count: 1 };
          }),
        },
        outboundItem: {
          findMany: jest.fn(async () => [
            {
              id: 'item-1',
              productId: 'prod-1',
              requiredQty: 3,
              pickedQty: 0,
              allocations: [{ id: 'alloc-1', inventoryId: invA.id, qty: 3, inventory: invA }],
            },
          ]),
        },
        outboundAllocation: { delete: jest.fn(async () => ({})) },
        waveOrder: { findMany: jest.fn(async () => []) },
        box: { deleteMany: jest.fn(async () => ({ count: 0 })) },
        inventory: {
          updateMany: jest.fn(async ({ where, data }) => {
            if (where?.id === invA.id || where?.id?.in?.includes(invA.id)) {
              if (data.frozenQty?.decrement) invA.frozenQty -= data.frozenQty.decrement;
              if (data.availableQty?.increment) invA.availableQty += data.availableQty.increment;
              if (data.inventoryStatus) invA.inventoryStatus = data.inventoryStatus;
              return { count: 1 };
            }
            return { count: 0 };
          }),
          findUniqueOrThrow: jest.fn(async () => ({ ...invA })),
          findMany: jest.fn(async () => [{ ...invA }]),
        },
        outboundException: {
          findFirst: jest.fn(async () => null),
          create: jest.fn(async ({ data }) => ({ id: 'ex-1', ...data })),
        },
        stockCount: {
          findFirst: jest.fn(async () => null),
          create: jest.fn(async ({ data }) => {
            const sc = { id: 'sc-1', ...data };
            createdCounts.push(sc);
            return sc;
          }),
        },
      };

      const svc = new OutboundOrdersService(
        { $transaction: jest.fn(async (fn: any) => fn(tx)) } as any,
        { log: jest.fn() } as any,
        { record: jest.fn() } as any,
      );

      const res: any = await svc.markException('ord-1', {
        type: 'SHORT_PICK',
        reason: 'Bin A-01 physically empty',
        locationCode: 'A-01',
      });

      expect(invA.inventoryStatus).toBe('FROZEN');
      expect(invA.availableQty + invA.frozenQty).toBe(invA.totalQty);
      expect(createdCounts).toHaveLength(1);
      expect(createdCounts[0].type).toBe('SPOT');
      expect(res.frozenInventoryIds).toEqual(['inv-A01']);
      expect(res.triggeredStockCountNo).toBe(createdCounts[0].countNo);
    });

    it('unfreezes FROZEN inventory and releases EMPTY bin when StockCount is approved to 0', async () => {
      const inv = {
        id: 'inv-A01',
        availableQty: 3,
        frozenQty: 0,
        totalQty: 3,
        inventoryStatus: 'FROZEN',
      };
      const loc = { id: 'loc-A01', code: 'A-01', status: 'OCCUPIED' };

      const tx: any = {
        $executeRaw: jest.fn(async () => 0),
        stockCount: {
          findUnique: jest.fn(async () => ({
            id: 'sc-1',
            countNo: 'SC-261217-0001',
            warehouseId: 'wh-1',
            status: 'REVIEW',
            thresholdPct: 100,
            isOpening: false,
            startedAt: new Date(),
            lines: [
              {
                id: 'line-1',
                inventoryId: inv.id,
                locationId: loc.id,
                productId: 'prod-1',
                customerId: 'cust-1',
                batchNo: 'B1',
                snapshotQty: 3,
                countedQty: 0,
                recountQty: null,
                finalQty: 0,
                status: 'COUNTED',
                location: { code: 'A-01' },
                product: { sku: 'SKU-1' },
              },
            ],
          })),
          updateMany: jest.fn(async () => ({ count: 1 })),
          findUniqueOrThrow: jest.fn(async () => ({ id: 'sc-1', status: 'APPROVED' })),
        },
        stockCountLine: { update: jest.fn(async () => ({})) },
        inventoryTransaction: {
          aggregate: jest.fn(async () => ({ _sum: { qtyChange: 0 } })),
        },
        inventory: {
          updateMany: jest.fn(async ({ where, data }) => {
            if (data.availableQty?.increment !== undefined) {
              inv.availableQty += data.availableQty.increment;
              inv.totalQty += data.totalQty.increment;
              return { count: 1 };
            }
            if (data.inventoryStatus && where?.inventoryStatus === inv.inventoryStatus) {
              inv.inventoryStatus = data.inventoryStatus;
              return { count: 1 };
            }
            return { count: 0 };
          }),
          findUniqueOrThrow: jest.fn(async () => ({ ...inv })),
          aggregate: jest.fn(async () => ({ _sum: { totalQty: inv.totalQty } })),
        },
        location: {
          updateMany: jest.fn(async ({ where, data }) => {
            if (where.id === loc.id && where.status === loc.status) {
              loc.status = data.status;
              return { count: 1 };
            }
            return { count: 0 };
          }),
        },
      };

      const scSvc = new StockCountsService(
        { $transaction: jest.fn(async (fn: any) => fn(tx)) } as any,
        { log: jest.fn() } as any,
        { record: jest.fn() } as any,
      );

      await scSvc.approve('sc-1', {}, { role: 'SUPER_ADMIN', email: 'admin@test.invalid' });

      expect(inv.totalQty).toBe(0);
      expect(inv.availableQty).toBe(0);
      expect(inv.inventoryStatus).toBe('QUALIFIED');
      expect(loc.status).toBe('EMPTY');
    });
  });

  // ─── P1 #3: Cancelled/intercepted PACKED order spawns RETURN_TO_STOCK PutawayTask & voids Box ───
  describe('P1 #3 — Packed order cancel/intercept generates RETURN_TO_STOCK putaway task instead of restoring available stock', () => {
    it('deducts frozen+total stock, releases emptied bin, voids MEASURED boxes, and creates RETURN_TO_STOCK PutawayTask', async () => {
      const inv = {
        id: 'inv-1',
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        productId: 'prod-1',
        locationId: 'loc-1',
        batchNo: 'BATCH-ORIG',
        storageType: 'DROPSHIP',
        inboundDate: new Date('2026-11-01T00:00:00.000Z'),
        availableQty: 0,
        frozenQty: 4,
        totalQty: 4,
      };
      const loc = { id: 'loc-1', status: 'OCCUPIED' };
      const createdTasks: any[] = [];
      let boxesDeleted = 0;

      const tx: any = {
        orderIntercept: {
          findUnique: jest.fn(async () => ({
            id: 'ic-pack',
            interceptNo: 'IC-261217-0010',
            warehouseId: 'wh-1',
            interceptType: 'WAREHOUSE_ONLY',
            status: 'WAREHOUSE_HOLDING',
            outboundOrder: {
              id: 'ord-packed',
              orderNo: 'OUT-PACKED-1',
              warehouseId: 'wh-1',
              status: 'PACKED',
              shippedAt: null,
              trackingNo: 'TRK-PACK',
            },
          })),
          updateMany: jest.fn(async () => ({ count: 1 })),
          update: jest.fn(async ({ data }) => ({
            id: 'ic-pack',
            status: 'COMPLETED',
            restocked: data.restocked,
            outboundOrder: { id: 'ord-packed', orderNo: 'OUT-PACKED-1', status: 'CANCELLED', trackingNo: 'TRK-PACK' },
          })),
        },
        outboundOrder: { updateMany: jest.fn(async () => ({ count: 1 })) },
        waveOrder: { findMany: jest.fn(async () => []) },
        outboundItem: {
          findMany: jest.fn(async () => [
            {
              id: 'oi-1',
              productId: 'prod-1',
              requiredQty: 4,
              pickedQty: 4,
              allocations: [{ id: 'al-1', inventoryId: inv.id, qty: 4 }],
            },
          ]),
        },
        outboundAllocation: { delete: jest.fn(async () => ({})) },
        inventory: {
          updateMany: jest.fn(async ({ data }) => {
            if (data.frozenQty?.decrement) inv.frozenQty -= data.frozenQty.decrement;
            if (data.totalQty?.decrement) inv.totalQty -= data.totalQty.decrement;
            if (data.availableQty?.increment) inv.availableQty += data.availableQty.increment;
            return { count: 1 };
          }),
          findUniqueOrThrow: jest.fn(async () => ({ ...inv })),
          aggregate: jest.fn(async () => ({ _sum: { totalQty: inv.totalQty } })),
        },
        location: {
          updateMany: jest.fn(async ({ where, data }) => {
            if (where.id === loc.id && where.status === loc.status) {
              loc.status = data.status;
              return { count: 1 };
            }
            return { count: 0 };
          }),
        },
        putawayTask: {
          findFirst: jest.fn(async () => null),
          create: jest.fn(async ({ data }) => {
            const t = { id: 'pt-ret-1', ...data };
            createdTasks.push(t);
            return t;
          }),
        },
        box: {
          deleteMany: jest.fn(async () => {
            boxesDeleted += 1;
            return { count: 1 };
          }),
        },
        productSerial: { updateMany: jest.fn(async () => ({ count: 0 })) },
      };

      const intercepts = new InterceptsService(
        { $transaction: jest.fn(async (fn: any) => fn(tx)) } as any,
        { log: jest.fn() } as any,
        { record: jest.fn() } as any,
      );

      const res: any = await intercepts.complete('ic-pack', {});

      // Stock MUST NOT immediately reappear as sellable availableQty
      expect(inv.availableQty).toBe(0);
      expect(inv.frozenQty).toBe(0);
      expect(inv.totalQty).toBe(0);
      expect(loc.status).toBe('EMPTY');
      expect(boxesDeleted).toBe(1);
      expect(res.restocked).toBe(false);
      expect(res.returnToStockQty).toBe(4);
      expect(createdTasks).toHaveLength(1);
      expect(createdTasks[0].sourceType).toBe('RETURN_TO_STOCK');
      expect(createdTasks[0].receivingOrderId).toBeNull();
      expect(createdTasks[0].outboundOrderId).toBe('ord-packed');
      expect(createdTasks[0].originInboundDate).toEqual(inv.inboundDate);
      expect(createdTasks[0].storageType).toBe('DROPSHIP');
    });
  });

  // ─── P1 #4: Shipping last units from a bin automatically releases location to EMPTY ───
  describe('P1 #4 — Shipping depleting a bin releases Location.status to EMPTY', () => {
    it('flips location status OCCUPIED -> EMPTY after shipping the last 3 units', async () => {
      const inv = {
        id: 'inv-last',
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        productId: 'prod-1',
        locationId: 'loc-last',
        batchNo: 'B1',
        availableQty: 0,
        frozenQty: 3,
        totalQty: 3,
      };
      const loc = { id: 'loc-last', status: 'OCCUPIED' };

      const tx: any = {
        outboundOrder: {
          findUnique: jest.fn(async () => ({
            id: 'ord-ship',
            orderNo: 'OUT-SHIP-1',
            warehouseId: 'wh-1',
            status: 'PACKED',
            carrier: 'DemoExpress',
            trackingNo: 'TRK-123',
            items: [
              {
                id: 'oi-1',
                requiredQty: 3,
                packedQty: 3,
                allocations: [{ id: 'al-1', inventoryId: inv.id, qty: 3 }],
              },
            ],
          })),
          updateMany: jest.fn(async () => ({ count: 1 })),
          findUniqueOrThrow: jest.fn(async () => ({ id: 'ord-ship', status: 'SHIPPED' })),
        },
        orderIntercept: { findFirst: jest.fn(async () => null) },
        outboundItem: { update: jest.fn(async () => ({})) },
        inventory: {
          updateMany: jest.fn(async ({ data }) => {
            inv.frozenQty -= data.frozenQty.decrement;
            inv.totalQty -= data.totalQty.decrement;
            return { count: 1 };
          }),
          findUniqueOrThrow: jest.fn(async () => ({ ...inv })),
          aggregate: jest.fn(async () => ({ _sum: { totalQty: inv.totalQty } })),
        },
        location: {
          updateMany: jest.fn(async ({ where, data }) => {
            if (where.id === loc.id && where.status === loc.status) {
              loc.status = data.status;
              return { count: 1 };
            }
            return { count: 0 };
          }),
        },
        box: { findMany: jest.fn(async () => []) },
      };

      const svc = new OutboundOrdersService(
        { $transaction: jest.fn(async (fn: any) => fn(tx)) } as any,
        { log: jest.fn() } as any,
        { record: jest.fn() } as any,
      );

      await svc.ship('ord-ship', {});

      expect(inv.totalQty).toBe(0);
      expect(inv.frozenQty).toBe(0);
      expect(loc.status).toBe('EMPTY');
    });
  });

  // ─── P1 #5: packBySkuScan refuses missing weight instead of inventing 0.5kg/pc ───
  describe('P1 #5 — packBySkuScan refuses to fabricate weight when both scale & product weight are missing', () => {
    it('throws BadRequestException without mutating order state when weight is missing', async () => {
      const txCalled = jest.fn();
      const prisma: any = {
        $transaction: txCalled,
        outboundOrder: {
          findMany: jest.fn(async () => [
            {
              id: 'ord-nowt',
              orderNo: 'OUT-NOWT-1',
              status: 'PICKED',
              customer: { code: 'CUST001', name: 'Alpha' },
              carrier: 'DemoExpress',
              trackingNo: 'TRK-NOWT',
              items: [
                {
                  id: 'oi-1',
                  requiredQty: 3,
                  packedQty: 0,
                  product: {
                    id: 'prod-nowt',
                    sku: 'SKU-NOWT',
                    barcode: 'BC-NOWT',
                    name: 'Weightless Widget',
                    weight: null,
                  },
                },
              ],
            },
          ]),
        },
      };

      const svc = new OutboundOrdersService(prisma, { log: jest.fn() } as any, { record: jest.fn() } as any);

      const queue = await svc.packBySkuQueue('SKU-NOWT');
      expect(queue[0].unitWeightKg).toBeNull();

      await expect(svc.packBySkuScan({ skuOrBarcode: 'SKU-NOWT' })).rejects.toThrow(
        /未维护有效单件重量/,
      );
      expect(txCalled).not.toHaveBeenCalled();
    });
  });

  // ─── P1 #6: Multi-warehouse putaway scopes location lookup by task.warehouseId ───
  describe('P1 #6 — PutawayScopes location code lookup to task.warehouseId', () => {
    it('matches bin A-01-01 in the task warehouse even if another warehouse shares the same code', async () => {
      const locations = [
        { id: 'loc-wh1-a01', code: 'A-01-01', warehouseId: 'wh-1', status: 'EMPTY' },
        { id: 'loc-wh2-a01', code: 'A-01-01', warehouseId: 'wh-2', status: 'EMPTY' },
      ];
      let shelvedLocationId: string | null = null;

      const tx: any = {
        putawayTask: {
          findUnique: jest.fn(async () => ({
            id: 'pt-wh2',
            taskNo: 'PTR-261217-0001',
            sourceType: 'RETURN_TO_STOCK',
            receivingOrderId: null,
            receivingOrder: null,
            outboundOrder: { orderNo: 'OUT-999' },
            storageType: 'DROPSHIP',
            originInboundDate: new Date('2026-11-10T00:00:00.000Z'),
            originBatchNo: 'BATCH-ORIG',
            warehouseId: 'wh-2',
            productId: 'prod-1',
            qty: 2,
            status: 'PENDING',
            locationId: null,
            product: { id: 'prod-1', sku: 'SKU-1', customerId: 'cust-1' },
          })),
          updateMany: jest.fn(async () => ({ count: 1 })),
          findUniqueOrThrow: jest.fn(async () => ({ id: 'pt-wh2', status: 'COMPLETED', locationId: shelvedLocationId })),
        },
        location: {
          findFirst: jest.fn(async ({ where }) => {
            return (
              locations.find(
                (l) =>
                  (!where.warehouseId || l.warehouseId === where.warehouseId) &&
                  where.OR.some((c: any) => (c.id && l.id === c.id) || (c.code && l.code === c.code)),
              ) ?? null
            );
          }),
          update: jest.fn(async ({ where }) => {
            shelvedLocationId = where.id;
            return { id: where.id, status: 'OCCUPIED' };
          }),
        },
        inventory: {
          findFirst: jest.fn(async () => null),
          create: jest.fn(async ({ data }) => ({ id: 'inv-new', ...data })),
        },
      };

      const putawaySvc = new PutawayTasksService(
        { $transaction: jest.fn(async (fn: any) => fn(tx)) } as any,
        {} as any,
        { record: jest.fn() } as any,
        { log: jest.fn() } as any,
      );

      const result = await putawaySvc.putaway(
        'pt-wh2',
        { locationId: 'A-01-01', qty: 2 },
        { sub: 'op-1', email: 'op@test.invalid' },
      );

      expect(shelvedLocationId).toBe('loc-wh2-a01');
      expect(result.status).toBe('COMPLETED');
    });
  });

  // ─── P2: PDA scans business doc numbers (orderNo / taskNo) & ExcelJS import replaces xlsx ───
  describe('P2 — PDA business doc number scanning & ExcelJS product import', () => {
    it('allows pick() by business orderNo (not just internal CUID)', async () => {
      const orderRow = {
        id: 'ord-cuid-1',
        orderNo: 'OUT-261217-0042',
        warehouseId: 'wh-1',
        status: 'PICKING',
        items: [
          {
            id: 'oi-1',
            requiredQty: 2,
            pickedQty: 0,
            product: { sku: 'SKU-ALPHA-001' },
            allocations: [{ inventory: { location: { code: 'A-01-01' } } }],
          },
        ],
      };
      const tx: any = {
        outboundOrder: {
          findUnique: jest.fn(async () => null),
          findFirst: jest.fn(async ({ where }) =>
            where?.orderNo === 'OUT-261217-0042' ? orderRow : null,
          ),
        },
        orderIntercept: { findFirst: jest.fn(async () => null) },
        outboundItem: {
          update: jest.fn(async ({ data }) => ({ id: 'oi-1', pickedQty: data.pickedQty })),
        },
      };
      const svc = new OutboundOrdersService(
        { $transaction: jest.fn(async (fn: any) => fn(tx)) } as any,
        { log: jest.fn() } as any,
        { record: jest.fn() } as any,
      );

      const res = await svc.pick('OUT-261217-0042', {
        sku: 'SKU-ALPHA-001',
        qty: 2,
        locationCode: 'A-01-01',
      });

      expect(res.orderId).toBe('ord-cuid-1');
      expect(res.orderNo).toBe('OUT-261217-0042');
      expect(res.allPicked).toBe(true);
    });

    it('parses product Excel templates with ExcelJS without the deprecated xlsx package', async () => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('上传模板');
      ws.addRow(['*SKU编码', '*品名(中文)', '预估重量（单个SKU）']);
      ws.addRow(['SKU-EXCELJS-01', '测试鼠标', 0.42]);
      const buf = Buffer.from(await wb.xlsx.writeBuffer());

      const created: any[] = [];
      const prisma: any = {
        product: {
          findUnique: jest.fn(async () => null),
          create: jest.fn(async ({ data }) => {
            const row = {
              id: 'p-1',
              ...data,
              customer: { name: 'Alpha' },
              battery: null,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
            created.push(row);
            return row;
          }),
        },
        customer: {
          findUnique: jest.fn(async () => ({ id: 'cust-1', name: 'Alpha' })),
        },
      };
      const productsSvc = new ProductsService(prisma, { log: jest.fn() } as any);

      const res = await productsSvc.bulkImportExcel('cust-1', { buffer: buf } as any);
      expect(res.errors).toEqual([]);
      expect(res.created).toBe(1);
      expect(created[0].sku).toBe('SKU-EXCELJS-01');
    });
  });
});
