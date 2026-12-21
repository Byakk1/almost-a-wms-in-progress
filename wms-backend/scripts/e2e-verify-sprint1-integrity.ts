/**
 * End-to-end DB verification for Sprint 1 (S1-T1, S1-T2, S1-T3):
 *   1. S1-T1: Two customers share identical SKU; two warehouses share identical bin code;
 *             InventoryService.adjust returns 409 with candidates on ambiguous bare sku.
 *   2. S1-T2: Multi-lot receiving -> per-lot putaway tasks -> separate Inventory rows ->
 *             expired lot routed to EXPIRED_QUARANTINE (PENDING_CHECK) + EXPIRED ExceptionCase;
 *             FEFO allocation picks earliest non-expired lot & respects minShelfLifeDays.
 *   3. S1-T3: PostgreSQL CHECK constraint blocks negative/non-conserved Inventory writes;
 *             append-only trigger blocks direct DELETE/UPDATE on InventoryTransaction;
 *             duplicate sourceKey rejected with 409; reconcile() reports zero violations.
 *
 * Strictly runs against DATABASE_URL_TEST via _test-db-guard.ts.
 */
import { deleteInventoryTransactionsForTest } from './_test-db-guard';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ProductsService } from '../src/products/products.service';
import { LocationsService } from '../src/locations/locations.service';
import { ReceivingOrdersService } from '../src/receiving-orders/receiving-orders.service';
import { PutawayTasksService } from '../src/putaway-tasks/putaway-tasks.service';
import { OutboundOrdersService } from '../src/outbound-orders/outbound-orders.service';
import { InventoryService } from '../src/inventory/inventory.service';
import { InventoryTransactionService } from '../src/common/inventory-transaction.service';
import { runAsActor } from '../src/common/actor-context';

const TAG = 'S1E2E';
const WH_A = `WH-${TAG}-A`;
const WH_B = `WH-${TAG}-B`;
const CUST_A = `CUST-${TAG}-A`;
const CUST_B = `CUST-${TAG}-B`;
const SHARED_SKU = `SKU-${TAG}-SHARED`;
const LOT_SKU = `SKU-${TAG}-LOT`;
const SHARED_BIN = `BIN-${TAG}-01`;

async function cleanup(prisma: PrismaService) {
  const whs = await prisma.warehouse.findMany({ where: { code: { in: [WH_A, WH_B] } }, select: { id: true } });
  const custs = await prisma.customer.findMany({ where: { code: { in: [CUST_A, CUST_B] } }, select: { id: true } });
  const whIds = whs.map((w) => w.id);
  const custIds = custs.map((c) => c.id);

  if (whIds.length) {
    await deleteInventoryTransactionsForTest(prisma, { warehouseId: { in: whIds } });
    await prisma.exceptionCase.deleteMany({ where: { warehouseId: { in: whIds } } });
    await prisma.outboundOrder.deleteMany({ where: { warehouseId: { in: whIds } } });
    await prisma.putawayTask.deleteMany({ where: { warehouseId: { in: whIds } } });
    await prisma.receivingOrder.deleteMany({ where: { warehouseId: { in: whIds } } });
    await prisma.inventory.deleteMany({ where: { warehouseId: { in: whIds } } });
    await prisma.location.deleteMany({ where: { warehouseId: { in: whIds } } });
  }
  if (custIds.length) {
    await prisma.product.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: custIds } } });
  }
  if (whIds.length) {
    await prisma.warehouse.deleteMany({ where: { id: { in: whIds } } });
  }
}

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const prisma = app.get(PrismaService);
  const products = app.get(ProductsService);
  const locations = app.get(LocationsService);
  const receiving = app.get(ReceivingOrdersService);
  const putaway = app.get(PutawayTasksService);
  const outbound = app.get(OutboundOrdersService);
  const inventory = app.get(InventoryService);
  const invTx = app.get(InventoryTransactionService);

  const checks: Array<[string, boolean]> = [];
  const push = (label: string, ok: boolean) => {
    checks.push([label, ok]);
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`);
  };

  await cleanup(prisma);

  const superAdmin = { sub: 'e2e-s1-admin', email: 's1@test.local', role: 'SUPER_ADMIN', warehouseId: null };

  try {
    await runAsActor(superAdmin, async () => {
      const [whA, whB, custA, custB] = await Promise.all([
        prisma.warehouse.create({ data: { code: WH_A, name: 'S1 WH A', isActive: false } }),
        prisma.warehouse.create({ data: { code: WH_B, name: 'S1 WH B', isActive: false } }),
        prisma.customer.create({ data: { code: CUST_A, name: 'S1 Cust A', enforcePrepaidHold: false } }),
        prisma.customer.create({ data: { code: CUST_B, name: 'S1 Cust B', enforcePrepaidHold: false } }),
      ]);

      // 1. S1-T1: Identical SKU across two shippers & identical bin across two warehouses
      const pA = await products.create({ sku: SHARED_SKU, name: 'A Widget', customerId: custA.id } as any);
      const pB = await products.create({ sku: SHARED_SKU, name: 'B Widget', customerId: custB.id } as any);
      push('S1-T1: Two customers create identical SKU independently', pA.id !== pB.id && pA.sku === pB.sku);

      const binA = await locations.create({ code: SHARED_BIN, warehouseId: whA.id, zone: 'A', row: '01', col: 1 });
      const binB = await locations.create({ code: SHARED_BIN, warehouseId: whB.id, zone: 'A', row: '01', col: 1 });
      push('S1-T1: Two warehouses create identical bin code independently', binA.id !== binB.id && binA.code === binB.code);

      // Put stock for both customers into WH_A / SHARED_BIN so bare sku adjust is ambiguous
      await prisma.inventory.create({
        data: { warehouseId: whA.id, customerId: custA.id, productId: pA.id, locationId: binA.id, availableQty: 5, frozenQty: 0, totalQty: 5 },
      });
      await prisma.inventory.create({
        data: { warehouseId: whA.id, customerId: custB.id, productId: pB.id, locationId: binA.id, availableQty: 5, frozenQty: 0, totalQty: 5 },
      });
      await prisma.dictionary.upsert({
        where: { category_code: { category: 'ADJUST_REASON', code: 'DAMAGE' } },
        update: { isActive: true },
        create: { category: 'ADJUST_REASON', code: 'DAMAGE', label: '破损', isActive: true },
      });

      let got409Candidates = false;
      try {
        await inventory.adjust({ warehouseId: whA.id, sku: SHARED_SKU, locationCode: SHARED_BIN, deltaQty: -1, reasonCode: 'DAMAGE' });
      } catch (err: any) {
        got409Candidates = err?.status === 409 && Array.isArray(err?.getResponse?.()?.candidates) && err.getResponse().candidates.length === 2;
      }
      push('S1-T1: Ambiguous bare sku adjust returns HTTP 409 with 2 candidates', got409Candidates);

      const scopedAdj = await inventory.adjust({
        warehouseId: whA.id,
        customerId: custA.id,
        sku: SHARED_SKU,
        locationCode: SHARED_BIN,
        deltaQty: -1,
        reasonCode: 'DAMAGE',
      });
      push('S1-T1: Scoped customerId + warehouseId adjust succeeds cleanly', scopedAdj.availableQty === 4);

      // 2. S1-T2: Multi-lot & expiry receiving -> putaway isolation -> FEFO allocation
      const lotProd = await products.create({
        sku: LOT_SKU,
        name: 'Expiry Product',
        customerId: custA.id,
        isLotControlled: true,
        isExpiryControlled: true,
        minShelfLifeDays: 15,
      } as any);

      const ro = await receiving.create({
        customerId: custA.id,
        warehouseId: whA.id,
        expectedQuantity: 10,
        items: [{ productId: lotProd.id, expectedQty: 10 }],
      });
      await receiving.arrive(ro.id);
      await receiving.startChecking(ro.id);

      const dEarly = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
      const dLate = new Date(Date.now() + 180 * 86_400_000).toISOString().slice(0, 10);
      const dShort = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10); // < 15d minShelfLifeDays

      const r1 = await receiving.receive(ro.id, { sku: LOT_SKU, qty: 4, lotNo: 'LOT-EARLY', expiryDate: dEarly });
      const r2 = await receiving.receive(ro.id, { sku: LOT_SKU, qty: 4, lotNo: 'LOT-LATE', expiryDate: dLate });
      const r3 = await receiving.receive(ro.id, { sku: LOT_SKU, qty: 2, lotNo: 'LOT-SHORT', expiryDate: dShort });
      push('S1-T2: Receive flags short-shelf-life lot as isExpired without rejecting dock intake', !r1.isExpired && !r2.isExpired && r3.isExpired);

      const comp = await receiving.complete(ro.id);
      push(
        'S1-T2: Complete creates 3 per-lot putaway tasks (1 EXPIRED_QUARANTINE) + 1 EXPIRED exception case',
        comp.createdPutawayTasks.length === 3 &&
          comp.createdPutawayTasks.some((t: any) => t.sourceType === 'EXPIRED_QUARANTINE') &&
          comp.createdExceptionCases.some((c: any) => c.type === 'EXPIRED'),
      );

      for (const task of comp.createdPutawayTasks) {
        await putaway.putaway(task.id, { locationId: binA.code, qty: task.qty }, superAdmin);
      }
      const lotInvs = await prisma.inventory.findMany({
        where: { warehouseId: whA.id, productId: lotProd.id },
        orderBy: { batchNo: 'asc' },
      });
      const shortRow = lotInvs.find((i) => i.batchNo === 'LOT-SHORT');
      push(
        'S1-T2: All 3 lots coexist in same bin as 3 unmerged rows; short lot is PENDING_CHECK frozenQty=2 avail=0',
        lotInvs.length === 3 && shortRow?.inventoryStatus === 'PENDING_CHECK' && shortRow.availableQty === 0 && shortRow.frozenQty === 2,
      );

      const ob = await outbound.create({
        customerId: custA.id,
        warehouseId: whA.id,
        items: [{ productId: lotProd.id, requiredQty: 6 }],
      } as any);
      await outbound.allocate(ob.id);
      const allocs = await prisma.outboundAllocation.findMany({
        where: { outboundItem: { outboundOrderId: ob.id } },
        include: { inventory: true },
      });
      const earlyAlloc = allocs.find((a) => a.inventory.batchNo === 'LOT-EARLY');
      const lateAlloc = allocs.find((a) => a.inventory.batchNo === 'LOT-LATE');
      const shortAlloc = allocs.find((a) => a.inventory.batchNo === 'LOT-SHORT');
      push(
        'S1-T2: FEFO allocates 4 from LOT-EARLY + 2 from LOT-LATE and 0 from quarantined LOT-SHORT',
        earlyAlloc?.qty === 4 && lateAlloc?.qty === 2 && !shortAlloc,
      );

      // 3. S1-T3: DB CHECK constraint, append-only trigger, duplicate sourceKey, reconcile()
      let checkBlocked = false;
      try {
        await prisma.$executeRaw`UPDATE "Inventory" SET "availableQty" = -1 WHERE id = ${lotInvs[0].id}`;
      } catch {
        checkBlocked = true;
      }
      push('S1-T3: DB CHECK constraint blocks negative availableQty directly in PostgreSQL', checkBlocked);

      let deleteBlocked = false;
      try {
        await prisma.inventoryTransaction.deleteMany({ where: { warehouseId: whA.id } });
      } catch {
        deleteBlocked = true;
      }
      push('S1-T3: Append-only trigger blocks direct DELETE on InventoryTransaction', deleteBlocked);

      let dupSourceKeyBlocked = false;
      try {
        await invTx.record({
          warehouseId: whA.id,
          customerId: custA.id,
          productId: lotProd.id,
          locationId: binA.id,
          type: 'PUTAWAY',
          qtyBefore: 0,
          qtyChange: 1,
          qtyAfter: 1,
          refType: 'PUTAWAY_TASK',
          refId: comp.createdPutawayTasks[0].id,
          sourceKey: `PUTAWAY:${comp.createdPutawayTasks[0].id}`,
        });
      } catch (err: any) {
        dupSourceKeyBlocked = err?.status === 409;
      }
      push('S1-T3: Duplicate sourceKey rejected with HTTP 409 StaleStateException', dupSourceKeyBlocked);

      const recReport = await inventory.reconcile(whA.id);
      push(
        'S1-T3: inventory.reconcile() reports zero conservation violations and readyToValidateConstraint=true',
        recReport.conservationViolationCount === 0 && recReport.readyToValidateConstraint === true,
      );
    });
  } finally {
    await cleanup(prisma);
    await app.close();
  }

  const failed = checks.filter(([, ok]) => !ok);
  console.log(`\nSprint 1 E2E Summary: ${checks.length - failed.length}/${checks.length} passed`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
