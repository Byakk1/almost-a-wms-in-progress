import { BadRequestException, ConflictException } from '@nestjs/common';
import { ProductsService } from '../products/products.service';
import { InventoryService } from '../inventory/inventory.service';
import { WavesService } from '../waves/waves.service';
import { ReceivingOrdersService } from '../receiving-orders/receiving-orders.service';
import { PutawayTasksService } from '../putaway-tasks/putaway-tasks.service';
import { InventoryTransactionService } from './inventory-transaction.service';
import { StaleStateException } from './stale-state.exception';
import { isCheckViolation } from './doc-no';
import { JwtService } from '@nestjs/jwt';
import { PrincipalThrottlerGuard, PublicIpThrottlerGuard } from './guards/principal-throttler.guard';

describe('Sprint 1 Integrity Regression Suite (S1-T1 .. S1-T4)', () => {
  // ─── S1-T1: Shipper-scoped SKU & Warehouse-scoped Bin ─────────────────

  describe('S1-T1 Scoped SKU & Bin Uniqueness', () => {
    it('ProductsService.bulkImport scopes lookup by (customerId, sku) so two shippers share identical SKU', async () => {
      const store = new Map<string, { id: string; customerId: string; sku: string; name: string }>();
      const prisma: any = {
        customer: { findUnique: jest.fn(async ({ where: { id } }) => ({ id, code: id, name: id })) },
        product: {
          findUnique: jest.fn(async ({ where }: any) => {
            const key = where.customerId_sku
              ? `${where.customerId_sku.customerId}::${where.customerId_sku.sku}`
              : where.id;
            return store.get(key) ?? null;
          }),
          create: jest.fn(async ({ data }: any) => {
            const row = {
              id: `prod-${store.size + 1}`,
              ...data,
              createdAt: new Date(),
              updatedAt: new Date(),
              customer: { name: data.customerId },
              battery: null,
            };
            store.set(`${data.customerId}::${data.sku}`, row);
            return row;
          }),
        },
      };
      const svc = new ProductsService(prisma);

      const resA = await svc.bulkImport('cust-A', [{ sku: 'SHARED-001', customerId: 'cust-A', nameZh: 'A商品' } as any]);
      const resB = await svc.bulkImport('cust-B', [{ sku: 'SHARED-001', customerId: 'cust-B', nameZh: 'B商品' } as any]);

      expect(resA).toEqual({ created: 1, updated: 0, errors: [] });
      expect(resB).toEqual({ created: 1, updated: 0, errors: [] });
      expect(store.get('cust-A::SHARED-001')?.name).toBe('A商品');
      expect(store.get('cust-B::SHARED-001')?.name).toBe('B商品');
    });

    it('InventoryService.adjust throws 409 with candidate list when bare sku matches multiple shippers', async () => {
      const prisma: any = {
        dictionary: { findUnique: jest.fn(async () => ({ code: 'DAMAGE', label: '破损', isActive: true })) },
        $transaction: async (fn: any) =>
          fn({
            inventory: {
              findMany: jest.fn(async () => [
                {
                  id: 'inv-A',
                  warehouseId: 'wh-1',
                  customerId: 'cust-A',
                  productId: 'p-A',
                  locationId: 'loc-1',
                  batchNo: 'B1',
                  availableQty: 10,
                  frozenQty: 0,
                  totalQty: 10,
                  safetyStock: 0,
                  unit: 'pcs',
                  updatedAt: new Date(),
                  product: { id: 'p-A', sku: 'SHARED-001', name: 'A Item' },
                  customer: { id: 'cust-A', name: 'Cust A' },
                  location: { code: 'A-01-01' },
                  warehouse: { code: 'WH-TOR' },
                },
                {
                  id: 'inv-B',
                  warehouseId: 'wh-1',
                  customerId: 'cust-B',
                  productId: 'p-B',
                  locationId: 'loc-1',
                  batchNo: 'B2',
                  availableQty: 5,
                  frozenQty: 0,
                  totalQty: 5,
                  safetyStock: 0,
                  unit: 'pcs',
                  updatedAt: new Date(),
                  product: { id: 'p-B', sku: 'SHARED-001', name: 'B Item' },
                  customer: { id: 'cust-B', name: 'Cust B' },
                  location: { code: 'A-01-01' },
                  warehouse: { code: 'WH-TOR' },
                },
              ]),
            },
          }),
      };
      const svc = new InventoryService(prisma, { log: jest.fn() } as any, { record: jest.fn() } as any);

      let caught: any;
      try {
        await svc.adjust({ sku: 'SHARED-001', locationCode: 'A-01-01', deltaQty: -1, reasonCode: 'DAMAGE' });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ConflictException);
      const body = caught.getResponse();
      expect(body.candidates).toHaveLength(2);
      expect(body.candidates.map((c: any) => c.inventoryId)).toEqual(['inv-A', 'inv-B']);
    });

    it('WavesService.pickList BATCH_SOW separates identical SKU text belonging to different productIds', async () => {
      const prisma: any = {
        wave: {
          findUnique: jest.fn(async () => ({
            id: 'w-1',
            waveNo: 'WV-261221-0001',
            warehouseId: 'wh-1',
            strategy: 'BATCH_SOW',
            waveOrders: [
              {
                outboundOrder: {
                  orderNo: 'OUT-1',
                  items: [
                    {
                      productId: 'p-cust-A',
                      product: { sku: 'SHARED-001', name: 'Cust A Item' },
                      allocations: [{ qty: 2, inventory: { location: { code: 'A-01-01', zone: 'A', row: '01', col: 1, floor: 1, pickSeq: 1 } } }],
                    },
                  ],
                },
              },
              {
                outboundOrder: {
                  orderNo: 'OUT-2',
                  items: [
                    {
                      productId: 'p-cust-B',
                      product: { sku: 'SHARED-001', name: 'Cust B Item' },
                      allocations: [{ qty: 3, inventory: { location: { code: 'A-01-01', zone: 'A', row: '01', col: 1, floor: 1, pickSeq: 1 } } }],
                    },
                  ],
                },
              },
            ],
          })),
        },
      };
      const svc = new WavesService(prisma, { log: jest.fn() } as any);
      const res: any = await svc.pickList('w-1');
      expect(res.lines).toHaveLength(2);
      expect(res.lines.map((l: any) => l.productId).sort()).toEqual(['p-cust-A', 'p-cust-B']);
    });
  });

  // ─── S1-T2: End-to-End Lot & Expiry Capture ───────────────────────────

  describe('S1-T2 Lot & Expiry Capture + Quarantine + Putaway Isolation', () => {
    it('ReceivingOrdersService.receive enforces mandatory lotNo/expiryDate and flags expired lots without blocking dock intake', async () => {
      const upsertedLots: any[] = [];
      const makeTx = (product: any) => ({
        receivingOrder: {
          findUnique: jest.fn(async () => ({
            id: 'ro-1',
            receivingNo: 'IN-261221-0001',
            warehouseId: 'wh-1',
            customerId: 'cust-1',
            status: 'CHECKING',
            actualQuantity: 0,
            items: [{ id: 'ri-1', productId: 'p-1', expectedQty: 10, receivedQty: 0, overReceivedQty: 0, product }],
          })),
          updateMany: jest.fn(async () => ({ count: 1 })),
          findUniqueOrThrow: jest.fn(async () => ({ id: 'ro-1', actualQuantity: 2, status: 'RECEIVING' })),
        },
        receivingItem: {
          updateMany: jest.fn(async () => ({ count: 1 })),
          update: jest.fn(async () => ({})),
          findUniqueOrThrow: jest.fn(async () => ({ id: 'ri-1', receivedQty: 2, overReceivedQty: 0 })),
        },
        receivingLot: {
          upsert: jest.fn(async (args: any) => {
            upsertedLots.push(args);
            return args.create;
          }),
        },
      });

      const controlledProduct = {
        id: 'p-1',
        sku: 'FOOD-001',
        hasSerialNumber: false,
        isLotControlled: true,
        isExpiryControlled: true,
        minShelfLifeDays: 30,
      };
      const prisma: any = {
        $transaction: async (fn: any) => fn(makeTx(controlledProduct)),
      };
      const svc = new ReceivingOrdersService(prisma, { log: jest.fn() } as any);

      // Missing lotNo -> rejected 400
      await expect(
        svc.receive('ro-1', { sku: 'FOOD-001', qty: 2, expiryDate: '2027-06-01' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Missing expiryDate -> rejected 400
      await expect(
        svc.receive('ro-1', { sku: 'FOOD-001', qty: 2, lotNo: 'LOT-A' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Already-expired lot -> accepted at dock, flagged isExpired = true for quarantine
      const res = await svc.receive('ro-1', {
        sku: 'FOOD-001',
        qty: 2,
        lotNo: 'LOT-OLD',
        expiryDate: '2020-01-01',
      });
      expect(res.isExpired).toBe(true);
      expect(res.lotNo).toBe('LOT-OLD');
      expect(res.expiryDate).toBe('2020-01-01');
      expect(upsertedLots).toHaveLength(1);
      expect(upsertedLots[0].where.receivingItemId_lotNo_expiryKey).toEqual({
        receivingItemId: 'ri-1',
        lotNo: 'LOT-OLD',
        expiryKey: '2020-01-01',
      });
      expect(upsertedLots[0].create.isExpired).toBe(true);
    });

    it('ReceivingOrdersService.complete splits per-lot putaway tasks and files EXPIRED case for expired lots', async () => {
      const createdTasks: any[] = [];
      const createdCases: any[] = [];
      const tx: any = {
        $executeRaw: jest.fn(async () => 0),
        receivingOrder: {
          findUnique: jest.fn(async () => ({
            id: 'ro-1',
            receivingNo: 'IN-261221-0001',
            warehouseId: 'wh-1',
            customerId: 'cust-1',
            storageType: 'DROPSHIP',
            status: 'RECEIVING',
          })),
          updateMany: jest.fn(async () => ({ count: 1 })),
          update: jest.fn(async ({ data }: any) => ({ id: 'ro-1', ...data })),
        },
        receivingItem: {
          findMany: jest.fn(async () => [
            {
              id: 'ri-1',
              productId: 'p-1',
              expectedQty: 10,
              receivedQty: 10,
              overReceivedQty: 0,
              product: { id: 'p-1', sku: 'FOOD-001' },
              lots: [
                { lotNo: 'LOT-GOOD', expiryKey: '2028-05-01', expiryDate: new Date('2028-05-01T00:00:00Z'), qty: 7, overQty: 0, isExpired: false },
                { lotNo: 'LOT-EXP', expiryKey: '2020-01-01', expiryDate: new Date('2020-01-01T00:00:00Z'), qty: 3, overQty: 0, isExpired: true },
              ],
            },
          ]),
        },
        putawayTask: {
          findFirst: jest.fn(async () => null),
          create: jest.fn(async ({ data }: any) => {
            createdTasks.push(data);
            return { id: `pt-${createdTasks.length}`, ...data };
          }),
        },
        exceptionCase: {
          findFirst: jest.fn(async () => null),
          create: jest.fn(async ({ data }: any) => {
            createdCases.push(data);
            return { id: `exc-${createdCases.length}`, ...data };
          }),
        },
      };
      const svc = new ReceivingOrdersService(
        { $transaction: async (fn: any) => fn(tx) } as any,
        { log: jest.fn() } as any,
      );
      const out = await svc.complete('ro-1');
      expect(out.createdPutawayTasks).toHaveLength(2);
      expect(createdTasks[0]).toMatchObject({ sourceType: 'RECEIVING', originBatchNo: 'LOT-GOOD', qty: 7 });
      expect(createdTasks[1]).toMatchObject({ sourceType: 'EXPIRED_QUARANTINE', originBatchNo: 'LOT-EXP', qty: 3 });
      expect(createdCases).toHaveLength(1);
      expect(createdCases[0].type).toBe('EXPIRED');
    });

    it('PutawayTasksService.putaway routes EXPIRED_QUARANTINE into PENDING_CHECK frozenQty with expiryDate & sourceKey', async () => {
      const createdInv: any[] = [];
      const recordedTx: any[] = [];
      const exp = new Date('2020-01-01T00:00:00Z');
      const taskRecord = {
        id: 'pt-exp-1',
        taskNo: 'PT-261221-001',
        warehouseId: 'wh-1',
        productId: 'p-1',
        receivingOrderId: null,
        sourceType: 'EXPIRED_QUARANTINE',
        storageType: 'DROPSHIP',
        originBatchNo: 'LOT-EXP',
        expiryDate: exp,
        qty: 3,
        status: 'PENDING',
        product: { id: 'p-1', sku: 'FOOD-001', customerId: 'cust-1' },
        receivingOrder: null,
        outboundOrder: null,
      };
      const tx: any = {
        putawayTask: {
          findUnique: jest.fn(async () => taskRecord),
          findFirst: jest.fn(async () => taskRecord),
          findUniqueOrThrow: jest.fn(async () => ({ ...taskRecord, status: 'COMPLETED' })),
          updateMany: jest.fn(async () => ({ count: 1 })),
        },
        location: {
          findFirst: jest.fn(async () => ({ id: 'loc-q', code: 'Q-01-01', warehouseId: 'wh-1', status: 'EMPTY' })),
          update: jest.fn(async () => ({})),
        },
        inventory: {
          findFirst: jest.fn(async () => null),
          create: jest.fn(async ({ data }: any) => {
            createdInv.push(data);
            return { id: 'inv-q-1', ...data };
          }),
        },
      };
      const svc = new PutawayTasksService(
        { $transaction: async (fn: any) => fn(tx) } as any,
        {} as any,
        { record: jest.fn(async (d: any) => recordedTx.push(d)) } as any,
        { log: jest.fn() } as any,
      );
      await svc.putaway('pt-exp-1', { locationId: 'Q-01-01', qty: 3 }, { sub: 'op-1' });
      expect(createdInv[0]).toMatchObject({
        batchNo: 'LOT-EXP',
        expiryDate: exp,
        availableQty: 0,
        frozenQty: 3,
        totalQty: 3,
        inventoryStatus: 'PENDING_CHECK',
      });
      expect(recordedTx[0].sourceKey).toBe('PUTAWAY:pt-exp-1');
    });
  });

  // ─── S1-T3: Inventory DB Guardrails & Reconcile ───────────────────────

  describe('S1-T3 Inventory Guardrails & Reconcile', () => {
    it('InventoryTransactionService.record requires refType and maps duplicate sourceKey to 409 StaleStateException', async () => {
      const txSvc = new InventoryTransactionService({
        inventoryTransaction: {
          create: jest.fn(async () => {
            throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
          }),
        },
      } as any);

      await expect(
        txSvc.record({
          warehouseId: 'wh-1',
          productId: 'p-1',
          type: 'PUTAWAY',
          qtyBefore: 0,
          qtyChange: 5,
          qtyAfter: 5,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        txSvc.record({
          warehouseId: 'wh-1',
          productId: 'p-1',
          type: 'PUTAWAY',
          qtyBefore: 0,
          qtyChange: 5,
          qtyAfter: 5,
          refType: 'PUTAWAY_TASK',
          refId: 'pt-1',
          sourceKey: 'PUTAWAY:pt-1',
        }),
      ).rejects.toBeInstanceOf(StaleStateException);
    });

    it('isCheckViolation detects PG 23514 errors and reconcile() reports conservation & ledger drifts', async () => {
      expect(isCheckViolation({ meta: { driverAdapterError: { cause: { originalCode: '23514' } } } })).toBe(true);
      expect(isCheckViolation({ message: 'violates check constraint "Inventory_qty_nonneg_chk"' })).toBe(true);
      expect(isCheckViolation({ code: 'P2002' })).toBe(false);

      const prisma: any = {
        inventory: {
          findMany: jest.fn(async () => [
            {
              id: 'inv-ok',
              warehouseId: 'wh-1',
              productId: 'p-1',
              locationId: 'loc-1',
              batchNo: 'B1',
              availableQty: 8,
              frozenQty: 2,
              totalQty: 10,
              warehouse: { code: 'WH-1' },
              product: { id: 'p-1', sku: 'SKU-1', name: 'Item 1' },
              location: { code: 'A-01' },
            },
            {
              id: 'inv-bad',
              warehouseId: 'wh-1',
              productId: 'p-2',
              locationId: 'loc-2',
              batchNo: 'B2',
              availableQty: 5,
              frozenQty: 1,
              totalQty: 9, // conservation violation: 5 + 1 != 9
              warehouse: { code: 'WH-1' },
              product: { id: 'p-2', sku: 'SKU-2', name: 'Item 2' },
              location: { code: 'A-02' },
            },
          ]),
        },
        inventoryTransaction: {
          groupBy: jest.fn(async () => [
            { warehouseId: 'wh-1', productId: 'p-1', locationId: 'loc-1', _sum: { qtyChange: 10 }, _count: { id: 2 } },
            { warehouseId: 'wh-1', productId: 'p-2', locationId: 'loc-2', _sum: { qtyChange: 6 }, _count: { id: 1 } },
          ]),
        },
      };
      const svc = new InventoryService(prisma, { log: jest.fn() } as any, { record: jest.fn() } as any);
      const report = await svc.reconcile('wh-1');
      expect(report.checkedInventoryRows).toBe(2);
      expect(report.conservationViolationCount).toBe(1);
      expect(report.ledgerDriftCount).toBe(1);
      expect(report.readyToValidateConstraint).toBe(false);
    });
  });

  // ─── S1-T4: Dual-Layer Rate Limiting Guards ───────────────────────────

  describe('S1-T4 Dual-Layer IP & Principal Throttler Guards', () => {
    const makeCtx = (req: any) =>
      ({
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ header: jest.fn() }) }),
      }) as any;

    it('PublicIpThrottlerGuard skips default IP bucket for authenticated requests while enforcing nat_burst', async () => {
      const prevSecret = process.env.JWT_SECRET;
      process.env.JWT_SECRET =
        prevSecret && prevSecret.length >= 32
          ? prevSecret
          : 's1_test_jwt_secret_key_at_least_32_characters_long';
      const signedJwt = new JwtService().sign(
        { sub: 'u_s1_throttle' },
        { secret: process.env.JWT_SECRET, expiresIn: '15m' },
      );
      const reflector = { getAllAndOverride: jest.fn(() => false) } as any;
      const guard = new PublicIpThrottlerGuard({} as any, {} as any, reflector);
      const superSpy = jest.spyOn(Object.getPrototypeOf(PublicIpThrottlerGuard.prototype), 'handleRequest').mockResolvedValue(true);

      const authReq = { headers: { authorization: `Bearer ${signedJwt}` }, ip: '10.0.0.1' };
      await (guard as any).handleRequest({ context: makeCtx(authReq), throttler: { name: 'default' } });
      expect(superSpy).not.toHaveBeenCalled();

      await (guard as any).handleRequest({ context: makeCtx(authReq), throttler: { name: 'nat_burst' } });
      expect(superSpy).toHaveBeenCalledTimes(1);

      superSpy.mockClear();
      const unauthReq = { headers: {}, ip: '10.0.0.1' };
      await (guard as any).handleRequest({ context: makeCtx(unauthReq), throttler: { name: 'default' } });
      expect(superSpy).toHaveBeenCalledTimes(1);
      superSpy.mockRestore();
      if (prevSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevSecret;
    });

    it('PrincipalThrottlerGuard tracks authenticated user/API key independently of shared NAT IP', async () => {
      const guard = new PrincipalThrottlerGuard({} as any, {} as any, {} as any);
      const trackerUserA = await (guard as any).getTracker({ user: { sub: 'user-a' }, ip: '203.0.113.10' });
      const trackerUserB = await (guard as any).getTracker({ user: { sub: 'user-b' }, ip: '203.0.113.10' });
      const trackerApiKey = await (guard as any).getTracker({ user: { sub: 'apikey:k1', apiKeyId: 'k1' }, ip: '203.0.113.10' });

      expect(trackerUserA).toBe('principal:user-a');
      expect(trackerUserB).toBe('principal:user-b');
      expect(trackerApiKey).toBe('principal:apikey:k1');
      expect(trackerUserA).not.toBe(trackerUserB);
    });
  });
});
