import { BadRequestException } from '@nestjs/common';
import { ExceptionStatus } from '@prisma/client';
import { StaleStateException } from '../common/stale-state.exception';
import { AMAZON_PALLET_MAX_HEIGHT_CM, LpnContainersService } from './lpn-containers.service';
import { StorageSnapshotService } from './storage-snapshot.service';
import { BillsService } from '../bills/bills.service';
import { ReceivingOrdersService } from '../receiving-orders/receiving-orders.service';
import { PutawayTasksService } from '../putaway-tasks/putaway-tasks.service';
import { ReturnsService } from '../returns/returns.service';

describe('P1-2 Regression: FBA LPN Containers, Receiving Over-Receipt/Shortage Claims & Return Photo/StorageType', () => {
  // ─── 1. LpnContainersService ────────────────────────────────────────
  describe('LpnContainersService', () => {
    function buildLpnService() {
      const store: any[] = [];
      const prisma: any = {
        warehouse: { findUnique: jest.fn().mockResolvedValue({ id: 'wh-1' }) },
        customer: { findUnique: jest.fn().mockResolvedValue({ id: 'cust-1' }) },
        location: {
          findUnique: jest.fn().mockResolvedValue({ id: 'loc-1', warehouseId: 'wh-1', code: 'FBA-P01' }),
        },
        lpnContainer: {
          findUnique: jest.fn(async ({ where }: any) => store.find((x) => x.id === where.id) ?? null),
          update: jest.fn(async ({ where, data }: any) => {
            const target = store.find((x) => x.id === where.id);
            Object.assign(target, data);
            return target;
          }),
        },
        $transaction: jest.fn(async (cb: any) =>
          cb({
            $executeRaw: jest.fn().mockResolvedValue(1),
            lpnContainer: {
              findFirst: jest.fn().mockResolvedValue(null),
              findUnique: jest.fn(async ({ where }: any) => store.find((x) => x.id === where.id) ?? null),
              findUniqueOrThrow: jest.fn(async ({ where }: any) => {
                const hit = store.find((x) => x.id === where.id);
                if (!hit) throw new Error('Not found');
                return hit;
              }),
              updateMany: jest.fn(async ({ where, data }: any) => {
                const target = store.find((x) => x.id === where.id && x.status === where.status);
                if (!target) return { count: 0 };
                Object.assign(target, data);
                return { count: 1 };
              }),
              update: jest.fn(async ({ where, data }: any) => {
                const target = store.find((x) => x.id === where.id);
                Object.assign(target, data);
                return target;
              }),
              create: jest.fn(async ({ data }: any) => {
                const row = {
                  id: `lpn-${store.length + 1}`,
                  ...data,
                  createdAt: new Date(),
                  warehouse: { id: 'wh-1', code: 'YVR', name: 'Vancouver' },
                  customer: { id: 'cust-1', code: 'C001', name: 'Acme' },
                  location: null,
                };
                store.push(row);
                return row;
              }),
            },
          }),
        ),
      };
      const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
      return { svc: new LpnContainersService(prisma, opLog), prisma, opLog, store };
    }

    it('calculates volumeCbm automatically and flags Amazon >182.9cm warning unless enforceAmazonHeightLimit=true', async () => {
      const { svc } = buildLpnService();

      // Soft warning mode (default)
      const created = await svc.create({
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        containerType: 'PALLET',
        lengthCm: 120,
        widthCm: 100,
        heightCm: 190,
        grossWeightKg: 420,
        boxCount: 24,
      });
      expect(created.lpnCode).toMatch(/^LPN-PAL-\d{6}-0001$/);
      expect(created.volumeCbm).toBeCloseTo(2.28, 4);
      expect(created.exceedsAmazonHeightLimit).toBe(true);

      // Strict Amazon 72-inch compliance mode blocks > 182.9cm
      await expect(
        svc.create({
          warehouseId: 'wh-1',
          customerId: 'cust-1',
          containerType: 'PALLET',
          lengthCm: 120,
          widthCm: 100,
          heightCm: AMAZON_PALLET_MAX_HEIGHT_CM + 1,
          grossWeightKg: 420,
          enforceAmazonHeightLimit: true,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('enforces IN_STORAGE -> STAGED -> DISPATCHED transitions and rejects transitions after DISPATCHED', async () => {
      const { svc } = buildLpnService();
      const created = await svc.create({
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        containerType: 'PALLET',
        lengthCm: 120,
        widthCm: 100,
        heightCm: 150,
        grossWeightKg: 350,
      });

      const staged = await svc.transitionStatus(created.id, 'STAGED');
      expect(staged.status).toBe('STAGED');

      const dispatched = await svc.transitionStatus(created.id, 'DISPATCHED');
      expect(dispatched.status).toBe('DISPATCHED');
      expect(dispatched.dispatchedAt).toBeTruthy();

      await expect(svc.transitionStatus(created.id, 'IN_STORAGE')).rejects.toThrow(StaleStateException);
    });
  });

  // ─── 2. StorageSnapshotService + BillsService LPN Rent Billing ──────
  describe('StorageSnapshotService & BillsService LPN container billing', () => {
    it('snapshots active IN_STORAGE/STAGED LpnContainers into LpnDailySnapshot and bills STORAGE_PALLET_FBA', async () => {
      const createdLpnSnaps: any[] = [];
      const snapPrisma: any = {
        inventorySnapshotRun: {
          findUnique: jest.fn().mockResolvedValue(null),
        },
        $transaction: jest.fn(async (cb: any) =>
          cb({
            inventorySnapshotRun: {
              create: jest.fn().mockResolvedValue({}),
              update: jest.fn().mockResolvedValue({}),
            },
            inventory: {
              findMany: jest.fn().mockResolvedValue([]),
            },
            inventoryDailySnapshot: {
              createMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
            lpnContainer: {
              findMany: jest.fn().mockResolvedValue([
                {
                  id: 'lpn-1',
                  lpnCode: 'LPN-PAL-260501-0001',
                  containerType: 'PALLET',
                  warehouseId: 'wh-1',
                  customerId: 'cust-1',
                  storageType: 'FBA',
                  volumeCbm: 1.8,
                  boxCount: 20,
                  status: 'IN_STORAGE',
                  inboundDate: new Date('2026-05-01T00:00:00Z'),
                  createdAt: new Date('2026-05-01T00:00:00Z'),
                },
              ]),
            },
            lpnDailySnapshot: {
              createMany: jest.fn(async ({ data }: any) => {
                createdLpnSnaps.push(...data);
                return { count: data.length };
              }),
            },
          }),
        ),
      };

      const snapSvc = new StorageSnapshotService(snapPrisma);
      const snapRes = await snapSvc.take(new Date('2026-05-05T12:00:00Z'));
      expect(snapRes.taken).toBe(true);
      expect((snapRes as any).lpnRowCount).toBe(1);
      expect(createdLpnSnaps).toHaveLength(1);
      expect(createdLpnSnaps[0]).toMatchObject({
        lpnContainerId: 'lpn-1',
        containerType: 'PALLET',
        ageDays: 5,
      });

      // Verify BillsService storageCharges bills the PALLET snapshot via STORAGE_PALLET_FBA
      const billPrisma: any = {
        inventorySnapshotRun: {
          findFirst: jest.fn().mockResolvedValue({ snapshotDate: new Date('2026-05-01T00:00:00Z') }),
          findMany: jest.fn().mockResolvedValue([{ snapshotDate: new Date('2026-05-05T00:00:00Z') }]),
        },
        inventoryDailySnapshot: {
          findMany: jest.fn().mockResolvedValue([]),
          count: jest.fn().mockResolvedValue(0),
        },
        lpnDailySnapshot: {
          findMany: jest.fn().mockResolvedValue([
            {
              snapshotDate: new Date('2026-05-05T00:00:00Z'),
              lpnContainerId: 'lpn-1',
              containerType: 'PALLET',
              warehouseId: 'wh-1',
              customerId: 'cust-1',
              storageType: 'FBA',
              volumeCbm: 1.8,
              ageDays: 5,
            },
            {
              snapshotDate: new Date('2026-05-05T00:00:00Z'),
              lpnContainerId: 'lpn-2',
              containerType: 'TRANSIT_CARTON',
              warehouseId: 'wh-1',
              customerId: 'cust-1',
              storageType: 'FBA',
              volumeCbm: 0.5,
              ageDays: 5,
            },
          ]),
        },
        inventoryTransaction: { count: jest.fn().mockResolvedValue(0) },
        warehouse: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'wh-1', code: 'YVR', address: '123 Dock Rd, Richmond, BC V6V 1A1, Canada' },
          ]),
        },
      };

      const rateCards: any = {
        quote: jest.fn(async (req: any) => {
          if (req.itemCode === 'STORAGE_PALLET_FBA') {
            return {
              unitPrice: 2.5,
              rateCardName: 'FBA 托盘价卡',
              currency: 'CAD',
              rangeStart: 0,
              rangeEnd: 30,
              quoteOnRequest: false,
            };
          }
          return {
            unitPrice: 1.2,
            rateCardName: 'FBA CBM 价卡',
            currency: 'CAD',
            rangeStart: 0,
            rangeEnd: 30,
            quoteOnRequest: false,
          };
        }),
      };

      const billsSvc = new BillsService(
        billPrisma,
        rateCards,
        { log: jest.fn().mockResolvedValue(undefined) } as any,
      );

      const storageRes = await (billsSvc as any).storageCharges(
        'cust-1',
        new Date('2026-05-01T00:00:00Z'),
        new Date('2026-06-01T00:00:00Z'),
        '2026-05-31T00:00:00Z',
        () => undefined,
        new Date('2026-06-02T00:00:00Z'),
      );

      const palletCharge = storageRes.groups.find((c: any) => c.feeType === 'STORAGE_PALLET_FBA');
      const cbmCharge = storageRes.groups.find((c: any) => c.feeType === 'STORAGE_FBA');
      expect(palletCharge).toBeDefined();
      expect(palletCharge.amount).toBe(2.5); // 1 pallet-day × $2.50
      expect(cbmCharge).toBeDefined();
      expect(cbmCharge.amount).toBe(0.6); // 0.5 CBM × $1.20
    });
  });

  // ─── 3. Receiving Flexible Over-Receipt Quarantine & Shortage Claim ─
  describe('ReceivingOrdersService + PutawayTasksService over-receipt quarantine & shortage claim', () => {
    it('blocks strict over-receipt by default, splits excess into overReceivedQty when allowOverReceipt=true, and auto-creates quarantine PutawayTask + ExceptionCases', async () => {
      const itemsState = [
        {
          id: 'ri-1',
          receivingOrderId: 'ro-1',
          productId: 'p-1',
          expectedQty: 10,
          receivedQty: 10,
          overReceivedQty: 0,
          product: { id: 'p-1', sku: 'SKU-OVER', name: 'Over Item', hasSerialNumber: false },
        },
        {
          id: 'ri-2',
          receivingOrderId: 'ro-1',
          productId: 'p-2',
          expectedQty: 10,
          receivedQty: 7,
          overReceivedQty: 0,
          product: { id: 'p-2', sku: 'SKU-SHORT', name: 'Short Item', hasSerialNumber: false },
        },
      ];
      let orderStatus = 'RECEIVING';
      let orderActualQty = 17;
      const createdPutaways: any[] = [];
      const createdExceptions: any[] = [];

      const prisma: any = {
        $transaction: jest.fn(async (cb: any) =>
          cb({
            $executeRaw: jest.fn().mockResolvedValue(1),
            receivingOrder: {
              findUnique: jest.fn(async () => ({
                id: 'ro-1',
                receivingNo: 'IN-260505-0001',
                warehouseId: 'wh-1',
                customerId: 'cust-1',
                storageType: 'FBA',
                status: orderStatus,
                actualQuantity: orderActualQty,
                items: itemsState,
              })),
              findUniqueOrThrow: jest.fn(async () => ({
                id: 'ro-1',
                receivingNo: 'IN-260505-0001',
                status: orderStatus,
                actualQuantity: orderActualQty,
              })),
              updateMany: jest.fn(async ({ data }: any) => {
                if (data.actualQuantity?.increment) orderActualQty += data.actualQuantity.increment;
                if (data.status) orderStatus = data.status;
                return { count: 1 };
              }),
              update: jest.fn(async ({ data }: any) => {
                if (data.status) orderStatus = data.status;
                return { id: 'ro-1', receivingNo: 'IN-260505-0001', status: orderStatus };
              }),
            },
            receivingItem: {
              findUnique: jest.fn(async ({ where }: any) => itemsState.find((i) => i.id === where.id)),
              findUniqueOrThrow: jest.fn(async ({ where }: any) => itemsState.find((i) => i.id === where.id)),
              findMany: jest.fn(async () => itemsState),
              updateMany: jest.fn(async ({ where, data }: any) => {
                const it = itemsState.find((i) => i.id === where.id)!;
                if (where.receivedQty?.lte !== undefined && it.receivedQty > where.receivedQty.lte) {
                  return { count: 0 };
                }
                it.receivedQty += data.receivedQty.increment;
                return { count: 1 };
              }),
              update: jest.fn(async ({ where, data }: any) => {
                const it = itemsState.find((i) => i.id === where.id)!;
                if (data.receivedQty?.increment) it.receivedQty += data.receivedQty.increment;
                if (data.overReceivedQty?.increment) it.overReceivedQty += data.overReceivedQty.increment;
                return it;
              }),
            },
            putawayTask: {
              findFirst: jest.fn().mockResolvedValue(null),
              create: jest.fn(async ({ data }: any) => {
                const row = { id: `pt-${createdPutaways.length + 1}`, ...data };
                createdPutaways.push(row);
                return row;
              }),
            },
            exceptionCase: {
              findFirst: jest.fn().mockResolvedValue(null),
              create: jest.fn(async ({ data }: any) => {
                const row = { id: `exc-${createdExceptions.length + 1}`, ...data };
                createdExceptions.push(row);
                return row;
              }),
            },
          }),
        ),
      };
      const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
      const svc = new ReceivingOrdersService(prisma, opLog);

      // Default strict mode rejects scanning 2 extra units on SKU-OVER
      await expect(svc.receive('ro-1', { sku: 'SKU-OVER', qty: 2 })).rejects.toThrow(BadRequestException);

      // Flexible over-receipt quarantine mode accepts and routes to overReceivedQty
      const scanRes = await svc.receive('ro-1', { sku: 'SKU-OVER', qty: 2, allowOverReceipt: true });
      expect(scanRes.newReceivedQty).toBe(10);
      expect(scanRes.overReceivedQty).toBe(2);
      expect(scanRes.overScannedQty).toBe(2);

      // Completing generates 2 normal tasks + 1 OVER_RECEIPT_QUARANTINE task, and 2 ExceptionCases (overage + shortage)
      const completeRes = await svc.complete('ro-1');
      expect(completeRes.createdPutawayTasks).toHaveLength(3);
      expect(completeRes.createdPutawayTasks.find((t: any) => t.sourceType === 'OVER_RECEIPT_QUARANTINE')).toMatchObject({
        productId: 'p-1',
        qty: 2,
        storageType: 'FBA',
      });
      expect(completeRes.createdExceptionCases).toHaveLength(2);
      expect(createdExceptions.find((e) => e.type === 'QUANTITY_MISMATCH')).toMatchObject({
        severity: 'MEDIUM',
        productId: 'p-1',
        status: ExceptionStatus.OPEN,
      });
      expect(createdExceptions.find((e) => e.type === 'MISSING_ITEM')).toMatchObject({
        severity: 'HIGH',
        productId: 'p-2',
        status: ExceptionStatus.OPEN,
      });

      // Verify PutawayTasksService shelves OVER_RECEIPT_QUARANTINE into PENDING_CHECK frozenQty (availableQty=0)
      const createdInventories: any[] = [];
      const putawayPrisma: any = {
        $transaction: jest.fn(async (cb: any) =>
          cb({
            putawayTask: {
              findUnique: jest.fn().mockResolvedValue({
                id: 'pt-quar',
                taskNo: 'PT-260505-003',
                sourceType: 'OVER_RECEIPT_QUARANTINE',
                storageType: 'FBA',
                receivingOrderId: 'ro-1',
                receivingOrder: { receivingNo: 'IN-260505-0001', storageType: 'FBA', status: 'PUTAWAY_PENDING' },
                outboundOrder: null,
                productId: 'p-1',
                product: { id: 'p-1', sku: 'SKU-OVER', customerId: 'cust-1' },
                warehouseId: 'wh-1',
                qty: 2,
                status: 'PENDING',
              }),
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
              count: jest.fn().mockResolvedValue(1),
              findUniqueOrThrow: jest.fn().mockResolvedValue({
                id: 'pt-quar',
                taskNo: 'PT-260505-003',
                status: 'COMPLETED',
              }),
            },
            location: {
              findFirst: jest.fn().mockResolvedValue({ id: 'loc-q', code: 'QUAR-01', warehouseId: 'wh-1', status: 'EMPTY' }),
              update: jest.fn().mockResolvedValue({}),
            },
            receivingOrder: {
              update: jest.fn().mockResolvedValue({ id: 'ro-1', status: 'PUTAWAY_PARTIAL' }),
            },
            inventory: {
              findFirst: jest.fn().mockResolvedValue(null),
              create: jest.fn(async ({ data }: any) => {
                const row = { id: 'inv-q1', ...data };
                createdInventories.push(row);
                return row;
              }),
            },
          }),
        ),
      };
      const putawaySvc = new PutawayTasksService(
        putawayPrisma,
        { recommendForTasks: jest.fn() } as any,
        { record: jest.fn().mockResolvedValue(undefined) } as any,
        opLog,
      );
      await putawaySvc.putaway('pt-quar', { locationId: 'loc-q', qty: 2 }, { sub: 'op-1' });
      expect(createdInventories).toHaveLength(1);
      expect(createdInventories[0]).toMatchObject({
        inventoryStatus: 'PENDING_CHECK',
        availableQty: 0,
        frozenQty: 2,
        totalQty: 2,
        storageType: 'FBA',
      });
    });
  });

  // ─── 4. ReturnsService Photo Evidence Gate & StorageType Inheritance ─
  describe('ReturnsService damaged photo evidence & original storageType inheritance', () => {
    function buildReturnsService() {
      const updatedItems: any[] = [];
      const createdInventories: any[] = [];
      const retOrder = {
        id: 'ret-1',
        returnNo: 'RT-260505-0001',
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        outboundOrderId: 'out-1',
        status: 'RECEIVED',
        items: [
          {
            id: 'reti-1',
            productId: 'p-1',
            expectedQty: 2,
            receivedQty: 2,
            goodQty: 0,
            damagedQty: 0,
            scrapQty: 0,
            product: { id: 'p-1', sku: 'SKU-FBA' },
          },
        ],
      };

      const prisma: any = {
        returnOrder: {
          findUnique: jest.fn().mockResolvedValue(retOrder),
        },
        $transaction: jest.fn(async (cb: any) =>
          cb({
            returnOrder: {
              findUnique: jest.fn().mockResolvedValue(retOrder),
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
              update: jest.fn().mockResolvedValue({ ...retOrder, status: 'COMPLETED' }),
            },
            location: {
              findFirst: jest.fn(async ({ where }: any) => {
                const id = where?.OR?.[0]?.id;
                if (id === 'loc-g') return { id: 'loc-g', code: 'A-01', warehouseId: 'wh-1', status: 'EMPTY' };
                if (id === 'loc-d') return { id: 'loc-d', code: 'DMG-01', warehouseId: 'wh-1', status: 'EMPTY' };
                return null;
              }),
              update: jest.fn().mockResolvedValue({}),
            },
            returnOrderItem: {
              update: jest.fn(async ({ data }: any) => {
                updatedItems.push(data);
                return data;
              }),
            },
            outboundAllocation: {
              findFirst: jest.fn().mockResolvedValue({
                inventory: { storageType: 'FBA' },
              }),
            },
            inventory: {
              findFirst: jest.fn().mockResolvedValue(null),
              create: jest.fn(async ({ data }: any) => {
                const row = { id: `inv-${createdInventories.length + 1}`, ...data };
                createdInventories.push(row);
                return row;
              }),
            },
          }),
        ),
      };
      const invTx: any = { record: jest.fn().mockResolvedValue(undefined) };
      const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
      return { svc: new ReturnsService(prisma, opLog, invTx), updatedItems, createdInventories };
    }

    it('rejects damagedQty > 0 when requireDamagedPhoto=true and photoUrls is empty', async () => {
      const { svc } = buildReturnsService();
      await expect(
        svc.complete('ret-1', {
          requireDamagedPhoto: true,
          items: [
            {
              itemId: 'reti-1',
              goodQty: 1,
              damagedQty: 1,
              scrapQty: 0,
              goodLocationId: 'loc-g',
              damagedLocationId: 'loc-d',
              photoUrls: [],
            },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('persists photoUrlsJson and inherits original FBA storageType from outbound allocation instead of hardcoding DROPSHIP', async () => {
      const { svc, updatedItems, createdInventories } = buildReturnsService();
      await svc.complete('ret-1', {
        requireDamagedPhoto: true,
        items: [
          {
            itemId: 'reti-1',
            goodQty: 1,
            damagedQty: 1,
            scrapQty: 0,
            goodLocationId: 'loc-g',
            damagedLocationId: 'loc-d',
            photoUrls: ['https://cdn.example.com/ret-dmg-1.jpg'],
          },
        ],
      });

      expect(updatedItems).toHaveLength(1);
      expect(updatedItems[0].photoUrlsJson).toBe(JSON.stringify(['https://cdn.example.com/ret-dmg-1.jpg']));
      expect(createdInventories).toHaveLength(2);
      expect(createdInventories.every((inv) => inv.storageType === 'FBA')).toBe(true);
      expect(createdInventories.find((inv) => inv.inventoryStatus === 'QUALIFIED')?.availableQty).toBe(1);
      // PRD-402: DAMAGED returns are quarantined into frozenQty (availableQty=0), never inflating sellable stock.
      const dmgInv = createdInventories.find((inv) => inv.inventoryStatus === 'DAMAGED');
      expect(dmgInv?.availableQty).toBe(0);
      expect(dmgInv?.frozenQty).toBe(1);
    });
  });
});
