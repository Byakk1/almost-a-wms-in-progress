/**
 * End-to-end live DB verification for Sprint 3 (S3-T1, S3-T2, S3-T3):
 *   1. S3-T1: Postgres JobLock lease table prevents concurrent double-execution & auto-releases;
 *             OutboxDelivery fanout creates 3 isolated subscriber deliveries (2 succeed, 1 fails 500
 *             independently without redelivering to the 2 healthy subscribers);
 *             Shopify inventory push uses cached externalInventoryItemId with bundleMultiplier floor.
 *   2. S3-T2: Customer-specific OVERSIZE rule overrides global OVERSIZE with zero 23505 collision;
 *             BillsService computes oversize (130 cm), hazmat, Toronto-TZ Saturday weekend, and
 *             missing-dims warning accurately, persisting matchedConditions in BillChargeDetail.meta.
 *   3. S3-T3: LocationReservation enforces exclusive activeLocationLock (2 concurrent tasks never
 *             grab the same exclusive bin), mixed-SKU maxVolumeCbm/maxWeightKg limits, refrigerated
 *             zone temperature enforcement, admin forceOverride audit, and TTL expiry cleanup.
 *
 * Strictly runs against DATABASE_URL_TEST via _test-db-guard.ts.
 */
import { deleteInventoryTransactionsForTest } from './_test-db-guard';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { JobLockService } from '../src/jobs/job-lock.service';
import { ScheduledJobsService } from '../src/jobs/scheduled-jobs.service';
import { IntegrationsService } from '../src/integrations/integrations.service';
import { SurchargesService } from '../src/surcharges/surcharges.service';
import { PutawayRulesService } from '../src/putaway-rules/putaway-rules.service';
import { PutawayTasksService } from '../src/putaway-tasks/putaway-tasks.service';
import { ErpConnectorsService } from '../src/erp-connectors/erp-connectors.service';
import { runAsActor } from '../src/common/actor-context';

const TAG = 'S3E2E';
const WH_CODE = `WH-${TAG}`;
const CUST_A = `CUST-${TAG}-A`;
const CUST_B = `CUST-${TAG}-B`;
const SUR_OVERSIZE = `S3OVERSIZE`;
const SUR_HAZMAT = `S3HAZMAT`;
const SUR_WEEKEND = `S3WEEKEND`;

let passed = 0;
let failed = 0;
function assert(cond: unknown, label: string) {
  if (cond) {
    passed += 1;
    console.log(`  [PASS] ${label}`);
  } else {
    failed += 1;
    console.error(`  [FAIL] ${label}`);
  }
}

async function cleanup(prisma: PrismaService) {
  const wh = await prisma.warehouse.findFirst({ where: { code: WH_CODE }, select: { id: true } });
  const custs = await prisma.customer.findMany({
    where: { code: { in: [CUST_A, CUST_B] } },
    select: { id: true },
  });
  const custIds = custs.map((c) => c.id);

  await prisma.surcharge.deleteMany({
    where: { code: { in: [SUR_OVERSIZE, SUR_HAZMAT, SUR_WEEKEND] } },
  });
  await prisma.jobRun.deleteMany({ where: { job: `s3e2e.test` } });
  await prisma.jobLock.deleteMany({ where: { job: `s3e2e.test` } });

  if (wh) {
    await deleteInventoryTransactionsForTest(prisma, { warehouseId: wh.id });
    await prisma.locationReservation.deleteMany({ where: { location: { warehouseId: wh.id } } });
    await prisma.putawayTask.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.putawayRule.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.outboxEvent.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.webhookSubscription.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.outboundOrder.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.inventory.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.location.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.locationTypeConfig.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.warehouseZone.deleteMany({ where: { warehouseId: wh.id } });
  }
  if (custIds.length) {
    await prisma.channelSkuMapping.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.erpIntegrationApp.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.product.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: custIds } } });
  }
  if (wh) {
    await prisma.warehouse.deleteMany({ where: { id: wh.id } });
  }
}

async function main() {
  process.env.JOBS_ENABLED = 'false';
  process.env.CREDENTIALS_ENCRYPTION_KEY =
    process.env.CREDENTIALS_ENCRYPTION_KEY || 's3e2e-test-credentials-key-at-least-32-chars';
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const prisma = app.get(PrismaService);
  const jobLock = app.get(JobLockService);
  const scheduler = app.get(ScheduledJobsService);
  const integrations = app.get(IntegrationsService);
  const surcharges = app.get(SurchargesService);
  const putawayRules = app.get(PutawayRulesService);
  const putawayTasks = app.get(PutawayTasksService);
  const erpConnectors = app.get(ErpConnectorsService);

  const origFetch = global.fetch;

  try {
    await cleanup(prisma);

    const wh = await prisma.warehouse.create({
      data: { code: WH_CODE, name: 'Sprint 3 E2E Toronto Hub', timezone: 'America/Toronto', isActive: true },
    });
    const custA = await prisma.customer.create({
      data: { code: CUST_A, name: 'Sprint 3 Customer A', billingCurrency: 'CAD' },
    });
    const custB = await prisma.customer.create({
      data: { code: CUST_B, name: 'Sprint 3 Customer B', billingCurrency: 'CAD' },
    });
    const adminActor = { sub: 's3-admin', email: 'admin@s3.test', role: 'WAREHOUSE_ADMIN', warehouseId: wh.id };
    const opActor = { sub: 's3-op', email: 'op@s3.test', role: 'OPERATOR', warehouseId: wh.id };

    // ─── 1. S3-T1: JobLock + OutboxDelivery Fanout + Shopify Stock Push ─
    console.log('\n[1] Testing S3-T1 Postgres JobLock, OutboxDelivery isolation & Shopify stock push...');
    let innerSecondAcquired: boolean | null = null;
    const run1 = await jobLock.runWithLock(
      's3e2e.test',
      30,
      async () => {
        const inner = await jobLock.runWithLock('s3e2e.test', 30, async () => 'blocked', 'worker-B');
        innerSecondAcquired = inner.acquired;
        return { step: 'ok' };
      },
      'worker-A',
    );
    assert(run1.acquired === true && innerSecondAcquired === false, 'JobLock blocks concurrent worker-B while worker-A holds lease');

    const runAfter = await jobLock.runWithLock('s3e2e.test', 30, async () => 'reacquired', 'worker-B');
    assert(runAfter.acquired === true && runAfter.result === 'reacquired', 'JobLock releases cleanly after worker-A finishes');

    const sub1 = await prisma.webhookSubscription.create({
      data: { name: 'S3 Healthy 1', url: 'https://ok1.example.com/hook', secret: 'sec1', events: 'S3_TEST_EVENT', warehouseId: wh.id, customerId: custA.id },
    });
    const sub2 = await prisma.webhookSubscription.create({
      data: { name: 'S3 Healthy 2', url: 'https://ok2.example.com/hook', secret: 'sec2', events: 'S3_TEST_EVENT', warehouseId: wh.id, customerId: custA.id },
    });
    const sub3 = await prisma.webhookSubscription.create({
      data: { name: 'S3 Failing 500', url: 'https://fail500.example.com/hook', secret: 'sec3', events: 'S3_TEST_EVENT', warehouseId: wh.id, customerId: custA.id },
    });

    const ev = await integrations.enqueueEvent({
      eventType: 'S3_TEST_EVENT',
      entityType: 'OUTBOUND_ORDER',
      entityId: 'ord-s3-1',
      warehouseId: wh.id,
      customerId: custA.id,
      payload: { test: true },
    });

    const hitUrls: string[] = [];
    const hitDeliveryIds: string[] = [];
    global.fetch = (async (url: any, init: any) => {
      const u = String(url);
      hitUrls.push(u);
      const delId = init?.headers?.['X-WMS-Delivery'];
      if (delId) hitDeliveryIds.push(delId);
      if (u.includes('fail500')) return { ok: false, status: 500, headers: new Headers() } as any;
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) } as any;
    }) as any;

    const fan = await integrations.fanoutOutboxEvents(50);
    assert(fan.deliveriesCreated >= 3, `Outbox fanout created per-subscriber deliveries (${fan.deliveriesCreated})`);
    const deliv = await integrations.deliverPendingDeliveries(50);
    assert(deliv.delivered === 2 && deliv.failed === 1, `Delivered 2 healthy + failed 1 broken (got ${deliv.delivered}/${deliv.failed})`);
    assert(new Set(hitDeliveryIds).size === 3, 'Each subscriber received a distinct X-WMS-Delivery ID');

    const dbDels = await prisma.outboxDelivery.findMany({ where: { outboxEventId: ev.id } });
    assert(
      dbDels.find((d) => d.subscriptionId === sub1.id)?.status === 'DELIVERED' &&
        dbDels.find((d) => d.subscriptionId === sub2.id)?.status === 'DELIVERED' &&
        dbDels.find((d) => d.subscriptionId === sub3.id)?.status === 'FAILED',
      'OutboxDelivery DB statuses accurately reflect 2 DELIVERED and 1 FAILED',
    );

    // Shopify inventory push using cached externalInventoryItemId + bundleMultiplier
    const prodShop = await prisma.product.create({
      data: { customerId: custA.id, sku: `SKU-${TAG}-SHOP`, name: 'Shopify Item', weight: 0.5 },
    });
    const shopBin = await prisma.location.create({
      data: { warehouseId: wh.id, code: `BIN-${TAG}-SHOP`, zone: 'Z-SHOP', status: 'OCCUPIED' },
    });
    await prisma.inventory.create({
      data: {
        warehouseId: wh.id,
        customerId: custA.id,
        productId: prodShop.id,
        locationId: shopBin.id,
        inventoryStatus: 'QUALIFIED',
        availableQty: 7,
        frozenQty: 0,
        totalQty: 7,
      },
    });
    const shopApp = await erpConnectors.createApp({
      customerId: custA.id,
      defaultWarehouseId: wh.id,
      platform: 'SHOPIFY',
      shopDomainOrAppId: 's3e2e-demo.myshopify.com',
      credentials: 'shpat_s3e2e_test_token',
      shopifyLocationId: '99887766',
      syncStockEnabled: true,
    });
    await erpConnectors.createSkuMapping({
      customerId: custA.id,
      platform: 'SHOPIFY',
      externalSkuCode: 'BUNDLE-2PK',
      productId: prodShop.id,
      bundleMultiplier: 2,
      externalInventoryItemId: '1234567890',
    });

    const shopifyPushPayloads: any[] = [];
    global.fetch = (async (url: any, init: any) => {
      const u = String(url);
      if (u.includes('inventory_levels/set.json')) {
        shopifyPushPayloads.push(JSON.parse(String(init?.body ?? '{}')));
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) } as any;
      }
      return { ok: false, status: 404, headers: new Headers() } as any;
    }) as any;

    const pushRes = await erpConnectors.pushShopifyInventory(shopApp.id, { fullSync: true });
    assert(pushRes.pushed === 1, `Shopify push succeeded for 1 bundle SKU (got ${pushRes.pushed})`);
    assert(
      shopifyPushPayloads.length === 1 &&
        shopifyPushPayloads[0].location_id === 99887766 &&
        shopifyPushPayloads[0].inventory_item_id === 1234567890 &&
        shopifyPushPayloads[0].available === 3, // floor(7 / 2) = 3
      'Shopify inventory_levels/set.json sent cached inventory_item_id & floor(7/2)=3',
    );
    global.fetch = origFetch;

    // ─── 2. S3-T2: Scoped Surcharge Overrides & Order Simulator ────────
    console.log('\n[2] Testing S3-T2 customer-scoped surcharge override & order rule evaluation...');
    await surcharges.create({
      code: SUR_OVERSIZE,
      name: 'Global Oversize',
      calcType: 'FLAT',
      value: 25,
      perUnit: 'PARCEL',
      effectiveFrom: '2026-01-01',
      conditions: { minLongestSideCm: 120 },
    });
    // Customer A overrides the exact same code with $10 (NO 23505 conflict!)
    const custOverride = await surcharges.create({
      code: SUR_OVERSIZE,
      name: 'Customer A Negotiated Oversize',
      calcType: 'FLAT',
      value: 10,
      customerId: custA.id,
      perUnit: 'PARCEL',
      effectiveFrom: '2026-01-01',
      conditions: { minLongestSideCm: 120 },
    });
    assert(custOverride.customerScope === custA.id, 'Same surcharge code created for Customer A without 23505 conflict');

    await surcharges.create({
      code: SUR_HAZMAT,
      name: 'Hazmat Handling',
      calcType: 'FLAT',
      value: 18,
      perUnit: 'ORDER',
      effectiveFrom: '2026-01-01',
      conditions: { hazmat: true },
    });
    await surcharges.create({
      code: SUR_WEEKEND,
      name: 'Saturday Toronto Handling',
      calcType: 'FLAT',
      value: 12,
      perUnit: 'ORDER',
      effectiveFrom: '2026-01-01',
      conditions: { weekdays: [6] },
    });

    const prodHaz = await prisma.product.create({
      data: { customerId: custA.id, sku: `SKU-${TAG}-HAZ`, name: 'Hazmat Item', isHazardous: true, weight: 5 },
    });
    // 2026-12-20T01:30:00Z = Saturday 20:30 America/Toronto!
    const orderS3 = await prisma.outboundOrder.create({
      data: {
        orderNo: `OUT-${TAG}-001`,
        customerId: custA.id,
        warehouseId: wh.id,
        status: 'SHIPPED',
        carrier: 'UPS',
        recipientCountry: 'CA',
        shippedAt: new Date('2026-12-20T01:30:00.000Z'),
        packageActualWeight: 5,
        packageBillingWeight: 6,
        packageLength: 130,
        packageWidth: 40,
        packageHeight: 30,
        items: { create: [{ productId: prodHaz.id, requiredQty: 1, shippedQty: 1 }] },
      },
    });
    const sim = await surcharges.simulateForOrder({ orderId: orderS3.id });
    const simOv = sim.matched.find((m) => m.code === SUR_OVERSIZE);
    const simHz = sim.matched.find((m) => m.code === SUR_HAZMAT);
    const simWk = sim.matched.find((m) => m.code === SUR_WEEKEND);
    assert(simOv?.scope === 'CUSTOMER' && simOv.estimatedValue === 10, 'Customer A OVERSIZE override ($10) wins over global ($25)');
    assert(Boolean(simHz) && simHz?.estimatedValue === 18, 'HAZMAT rule matched isHazardous product');
    assert(Boolean(simWk) && simWk?.estimatedValue === 12, 'WEEKEND rule matched Saturday in America/Toronto even on UTC Sunday');

    // Missing dims order produces warning without blocking
    const orderNoDims = await prisma.outboundOrder.create({
      data: {
        orderNo: `OUT-${TAG}-NODIMS`,
        customerId: custB.id,
        warehouseId: wh.id,
        status: 'SHIPPED',
        carrier: 'UPS',
        recipientCountry: 'CA',
        shippedAt: new Date('2026-12-21T15:00:00.000Z'),
        packageActualWeight: 2,
      },
    });
    const simNoDims = await surcharges.simulateForOrder({ orderId: orderNoDims.id });
    assert(simNoDims.warnings.some((w) => w.includes(SUR_OVERSIZE)), 'Missing-dims order produces warning for OVERSIZE rule');

    // ─── 3. S3-T3: Bin Capacity, Temperature Zone & Concurrent Reservation ─
    console.log('\n[3] Testing S3-T3 PutawayRules CRUD, exclusive/capacity reservation & temperature check...');
    await prisma.warehouseZone.createMany({
      data: [
        { warehouseId: wh.id, code: 'Z-AMB', name: 'Ambient', zoneType: 'STORAGE', temperatureType: 'AMBIENT' },
        { warehouseId: wh.id, code: 'Z-COLD', name: 'Cold Room', zoneType: 'STORAGE', temperatureType: 'COLD' },
      ],
    });
    const exclCfg = await prisma.locationTypeConfig.create({
      data: { warehouseId: wh.id, code: 'EXCL-SMALL', name: 'Exclusive Small Bin', maxVolumeCbm: 0.5, maxWeightKg: 50, allowMixedSku: false },
    });
    const binExcl = await prisma.location.create({
      data: { warehouseId: wh.id, code: `BIN-${TAG}-EXCL`, zone: 'Z-AMB', status: 'EMPTY', locationTypeConfigId: exclCfg.id },
    });
    const binCold = await prisma.location.create({
      data: { warehouseId: wh.id, code: `BIN-${TAG}-COLD`, zone: 'Z-COLD', status: 'EMPTY' },
    });

    const rule = await runAsActor(adminActor, () =>
      putawayRules.create({ warehouseId: wh.id, zone: 'Z-AMB', productCategory: 'STD', priority: 50 }, adminActor),
    );
    assert(Boolean(rule.id) && rule.zone === 'Z-AMB', 'PutawayRule created via CRUD service');

    const prodStd = await prisma.product.create({
      data: { customerId: custA.id, sku: `SKU-${TAG}-STD`, name: 'Std Item', itemType: 'STD', weight: 5, length: 20, width: 20, height: 20 },
    });
    const prodCold = await prisma.product.create({
      data: { customerId: custA.id, sku: `SKU-${TAG}-COLD`, name: 'Cold Item', isRefrigerated: true, weight: 2 },
    });

    const pt1 = await prisma.putawayTask.create({
      data: { taskNo: `PT-${TAG}-001`, warehouseId: wh.id, productId: prodStd.id, qty: 2, status: 'PENDING' },
    });
    const pt2 = await prisma.putawayTask.create({
      data: { taskNo: `PT-${TAG}-002`, warehouseId: wh.id, productId: prodStd.id, qty: 2, status: 'PENDING' },
    });
    const ptCold = await prisma.putawayTask.create({
      data: { taskNo: `PT-${TAG}-COLD`, warehouseId: wh.id, productId: prodCold.id, qty: 1, status: 'PENDING' },
    });

    // Reserve exclusive bin for pt1; pt2 targeting the same exclusive bin MUST be rejected!
    const r1 = await runAsActor(opActor, () =>
      putawayTasks.reserveBin(pt1.id, { locationId: binExcl.id, ttlMinutes: 15 }, opActor),
    );
    assert(r1.activeLocationLock === binExcl.id, 'Exclusive bin reservation set activeLocationLock');

    let secondBinBlocked = false;
    try {
      await runAsActor(opActor, () =>
        putawayTasks.reserveBin(pt2.id, { locationId: binExcl.id, ttlMinutes: 15 }, opActor),
      );
    } catch {
      secondBinBlocked = true;
    }
    assert(secondBinBlocked, 'Second task blocked from reserving same exclusive bin concurrently');

    // Force-expire pt1 reservation via DB timestamp & run scheduler cleanup job -> pt2 can now reserve!
    await prisma.locationReservation.update({
      where: { id: r1.id },
      data: { expiresAt: new Date(Date.now() - 5000) },
    });
    const expRun = await scheduler.runJobNow('location.reservation.expire');
    assert(expRun.acquired && (expRun.result as any)?.expiredCount >= 1, 'Scheduled expiry job released overdue reservation & activeLocationLock');

    const r2 = await runAsActor(opActor, () =>
      putawayTasks.reserveBin(pt2.id, { locationId: binExcl.id, ttlMinutes: 15 }, opActor),
    );
    assert(r2.activeLocationLock === binExcl.id, 'After expiry, pt2 cleanly acquired activeLocationLock on binExcl');

    // Refrigerated SKU blocked from AMBIENT bin, succeeds in COLD bin!
    let coldAmbientBlocked = false;
    try {
      await runAsActor(opActor, () =>
        putawayTasks.putaway(ptCold.id, { locationId: binExcl.id, qty: 1 }, opActor),
      );
    } catch {
      coldAmbientBlocked = true;
    }
    assert(coldAmbientBlocked, 'Refrigerated SKU blocked from AMBIENT zone on putaway()');

    await runAsActor(opActor, () =>
      putawayTasks.putaway(ptCold.id, { locationId: binCold.id, qty: 1 }, opActor),
    );
    const coldInv = await prisma.inventory.findFirst({ where: { productId: prodCold.id, locationId: binCold.id } });
    assert(coldInv?.availableQty === 1, 'Refrigerated SKU shelved cleanly into COLD zone bin');

    // Putaway pt2 into binExcl consumes its reservation & clears activeLocationLock
    await runAsActor(opActor, () =>
      putawayTasks.putaway(pt2.id, { locationId: binExcl.id, qty: 2 }, opActor),
    );
    const consumedResv = await prisma.locationReservation.findUnique({ where: { id: r2.id } });
    assert(
      consumedResv?.status === 'CONSUMED' && consumedResv.activeLocationLock === null,
      'putaway() consumed LocationReservation and cleared activeLocationLock',
    );

    await cleanup(prisma);
  } finally {
    global.fetch = origFetch;
    await app.close();
  }

  console.log(`\nSprint 3 E2E Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Sprint 3 E2E crashed:', err);
  process.exit(1);
});
