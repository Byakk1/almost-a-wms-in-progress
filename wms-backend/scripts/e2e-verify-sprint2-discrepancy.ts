/**
 * End-to-end live DB verification for Sprint 2 (S2-T1 Evidence + S2-T2 ASN Line Discrepancies):
 *   1. Blind-receipt masking for OPERATOR vs WAREHOUSE_ADMIN.
 *   2. Receive A x8 GOOD + A x1 DAMAGED + B x3 UNPLANNED -> complete() moves order to
 *      PUTAWAY_PENDING (non-blocking) with discrepancyStatus=OPEN and opens 3 discrepancies
 *      (SHORTAGE 1, DAMAGED 1, UNEXPECTED_SKU 3) + 3 PutawayTasks + outbox webhook event.
 *   3. Putaway all 3 tasks -> 8 good units immediately QUALIFIED & available; damaged in DAMAGED
 *      frozenQty=1; unplanned in PENDING_CHECK frozenQty=3; order advances to PUTAWAY_COMPLETED.
 *   4. EvidenceService presign -> local PUT -> SHA-256 verification (tamper rejected) -> commit ->
 *      customer signed GET download + cross-tenant IDOR 404 rejection.
 *   5. Customer decides ACCEPT_TO_STOCK on B (becomes QUALIFIED availableQty=3) & SCRAP on damaged A
 *      with $15 fee (deducted to 0 + PENDING ManualCharge created) + CLAIM_CARRIER on shortage ->
 *      parent ReceivingOrder.discrepancyStatus flips to RESOLVED.
 *   6. InventoryService.reconcile() reports 0 conservation violations and 0 ledger drifts.
 *
 * Strictly runs against DATABASE_URL_TEST via _test-db-guard.ts.
 */
import { deleteInventoryTransactionsForTest } from './_test-db-guard';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ReceivingOrdersService } from '../src/receiving-orders/receiving-orders.service';
import { ReceivingDiscrepanciesService } from '../src/receiving-orders/receiving-discrepancies.service';
import { PutawayTasksService } from '../src/putaway-tasks/putaway-tasks.service';
import { InventoryService } from '../src/inventory/inventory.service';
import { EvidenceService } from '../src/evidence/evidence.service';
import { runAsActor } from '../src/common/actor-context';

const TAG = 'S2E2E';
const WH_CODE = `WH-${TAG}`;
const BIN_CODE = `BIN-${TAG}-01`;
const CUST_A = `CUST-${TAG}-A`;
const CUST_B = `CUST-${TAG}-B`;
const SKU_A = `SKU-${TAG}-A`;
const SKU_B = `SKU-${TAG}-B`;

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

  if (wh) {
    await deleteInventoryTransactionsForTest(prisma, { warehouseId: wh.id });
    await prisma.evidenceFile.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.receivingDiscrepancy.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.manualCharge.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.outboxEvent.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.exceptionCase.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.putawayTask.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.receivingOrder.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.inventory.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.location.deleteMany({ where: { warehouseId: wh.id } });
  }
  if (custIds.length) {
    await prisma.product.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: custIds } } });
  }
  if (wh) {
    await prisma.warehouse.deleteMany({ where: { id: wh.id } });
  }
}

async function main() {
  const tmpEvidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cherry-s2-e2e-'));
  process.env.EVIDENCE_STORAGE = 'local';
  process.env.EVIDENCE_STORAGE_DIR = tmpEvidenceDir;
  delete process.env.S3_BUCKET;

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const prisma = app.get(PrismaService);
  const receivingSvc = app.get(ReceivingOrdersService);
  const discSvc = app.get(ReceivingDiscrepanciesService);
  const putawaySvc = app.get(PutawayTasksService);
  const invSvc = app.get(InventoryService);
  const evidenceSvc = app.get(EvidenceService);

  try {
    await cleanup(prisma);

    // ─── Seed Fixtures ──────────────────────────────────────────────
    const wh = await prisma.warehouse.create({
      data: { code: WH_CODE, name: 'Sprint 2 E2E Warehouse', isActive: true },
    });
    const bin = await prisma.location.create({
      data: { warehouseId: wh.id, code: BIN_CODE, zone: 'A' },
    });
    const custA = await prisma.customer.create({
      data: { code: CUST_A, name: 'Sprint 2 Shipper A', billingCurrency: 'CAD' },
    });
    const custB = await prisma.customer.create({
      data: { code: CUST_B, name: 'Sprint 2 Shipper B', billingCurrency: 'CAD' },
    });
    const prodA = await prisma.product.create({
      data: { customerId: custA.id, sku: SKU_A, name: 'Sprint 2 Item A', weight: 1.0 },
    });
    const prodB = await prisma.product.create({
      data: { customerId: custA.id, sku: SKU_B, name: 'Sprint 2 Item B (Unplanned)', weight: 1.0 },
    });

    const adminActor = { sub: 'e2e-admin', email: 'admin@e2e.test', role: 'WAREHOUSE_ADMIN', warehouseId: wh.id };
    const opActor = { sub: 'e2e-op', email: 'op@e2e.test', role: 'OPERATOR', warehouseId: wh.id };

    console.log('\n[1] Creating Blind-Receipt ASN (SKU A x10) and verifying blind masking...');
    const createdOrder = await runAsActor(adminActor, () =>
      receivingSvc.create({
        customerId: custA.id,
        warehouseId: wh.id,
        expectedQuantity: 10,
        storageType: 'DROPSHIP',
        blindReceipt: true,
        containerNo: 'MSCU9988776',
        sealNo: 'SEAL-S2',
        externalAsnNo: 'ASN-EXT-S2',
        items: [{ productId: prodA.id, expectedQty: 10 }],
      }),
    );
    const opDetail = await runAsActor(opActor, () => receivingSvc.detail(createdOrder.id));
    const admDetail = await runAsActor(adminActor, () => receivingSvc.detail(createdOrder.id));
    assert(opDetail.expectedQuantity === null && opDetail.items[0].expectedQty === null, 'OPERATOR sees expectedQuantity=null in blindReceipt mode');
    assert(admDetail.expectedQuantity === 10 && admDetail.items[0].expectedQty === 10, 'WAREHOUSE_ADMIN sees expectedQuantity=10');

    console.log('\n[2] Receiving A x8 GOOD, A x1 DAMAGED, B x3 UNPLANNED & completing receipt...');
    await runAsActor(opActor, async () => {
      await receivingSvc.arrive(createdOrder.id);
      await receivingSvc.startChecking(createdOrder.id);
      await receivingSvc.receive(createdOrder.id, { sku: SKU_A, qty: 8, condition: 'GOOD' });
      await receivingSvc.receive(createdOrder.id, { sku: SKU_A, qty: 1, condition: 'DAMAGED' });
      await receivingSvc.receive(createdOrder.id, { sku: SKU_B, qty: 3, allowUnplanned: true });
    });

    const completed = await runAsActor(opActor, () => receivingSvc.complete(createdOrder.id));
    assert(completed.receivingOrder.status === 'PUTAWAY_PENDING', 'ReceivingOrder moves to PUTAWAY_PENDING (non-blocking)');
    assert(completed.receivingOrder.discrepancyStatus === 'OPEN', 'ReceivingOrder.discrepancyStatus = OPEN');
    assert(completed.createdPutawayTasks.length === 3, `Generated 3 putaway tasks (got ${completed.createdPutawayTasks.length})`);
    assert(completed.createdDiscrepancies.length === 3, `Generated 3 discrepancies (got ${completed.createdDiscrepancies.length})`);

    const discShort = completed.createdDiscrepancies.find((d) => d.type === 'SHORTAGE');
    const discDmg = completed.createdDiscrepancies.find((d) => d.type === 'DAMAGED');
    const discUnp = completed.createdDiscrepancies.find((d) => d.type === 'UNEXPECTED_SKU');
    assert(discShort?.affectedQty === 1, `SHORTAGE affectedQty = 1 (got ${discShort?.affectedQty})`);
    assert(discDmg?.affectedQty === 1, `DAMAGED affectedQty = 1 (got ${discDmg?.affectedQty})`);
    assert(discUnp?.affectedQty === 3, `UNEXPECTED_SKU affectedQty = 3 (got ${discUnp?.affectedQty})`);

    const openedOutbox = await prisma.outboxEvent.findFirst({
      where: { entityId: createdOrder.id, eventType: 'receiving.discrepancy.opened' },
    });
    assert(Boolean(openedOutbox), 'Outbox event receiving.discrepancy.opened enqueued');

    console.log('\n[3] Putting away all 3 tasks (good + damaged + unplanned)...');
    for (const pt of completed.createdPutawayTasks) {
      await runAsActor(opActor, () =>
        putawaySvc.putaway(pt.id, { locationId: bin.id, qty: pt.qty }, { sub: opActor.sub } as any),
      );
    }

    const invAfterPutaway = await prisma.inventory.findMany({ where: { warehouseId: wh.id } });
    const goodA = invAfterPutaway.find((r) => r.productId === prodA.id && r.inventoryStatus === 'QUALIFIED');
    const dmgA = invAfterPutaway.find((r) => r.productId === prodA.id && r.inventoryStatus === 'DAMAGED');
    const qB = invAfterPutaway.find((r) => r.productId === prodB.id && r.inventoryStatus === 'PENDING_CHECK');
    assert(goodA?.availableQty === 8 && goodA.frozenQty === 0, '8 good SKU A units immediately QUALIFIED & allocatable');
    assert(dmgA?.availableQty === 0 && dmgA.frozenQty === 1, '1 damaged SKU A unit quarantined in DAMAGED (frozenQty=1)');
    assert(qB?.availableQty === 0 && qB.frozenQty === 3, '3 unplanned SKU B units quarantined in PENDING_CHECK (frozenQty=3)');

    const orderAfterPutaway = await prisma.receivingOrder.findUniqueOrThrow({ where: { id: createdOrder.id } });
    assert(orderAfterPutaway.status === 'PUTAWAY_COMPLETED', 'Parent receipt advanced to PUTAWAY_COMPLETED (billable!)');
    assert(orderAfterPutaway.discrepancyStatus === 'OPEN', 'Parent receipt discrepancyStatus remains OPEN until resolved');

    console.log('\n[4] Uploading SHA-256 verified Evidence photo & testing customer IDOR isolation...');
    const imgBytes = Buffer.from('JPEG-E2E-DAMAGED-CARTON-PHOTO-BYTES-2026');
    const imgSha = createHash('sha256').update(imgBytes).digest('hex');
    const presigned = await runAsActor(opActor, () =>
      evidenceSvc.presign({
        warehouseId: wh.id,
        customerId: custA.id,
        entityType: 'RECEIVING_DISCREPANCY',
        entityId: discDmg!.id,
        mediaType: 'image/jpeg',
        sizeBytes: imgBytes.length,
        fileName: 'damaged-carton.jpg',
      }),
    );
    const putToken = decodeURIComponent(presigned.uploadUrl.split('/').pop()!);
    await evidenceSvc.handleLocalUpload(putToken, imgBytes);

    let tamperRejected = false;
    try {
      await runAsActor(opActor, () =>
        evidenceSvc.commit(
          {
            warehouseId: wh.id,
            customerId: custA.id,
            entityType: 'RECEIVING_DISCREPANCY',
            entityId: discDmg!.id,
            objectKey: presigned.objectKey,
            sha256: 'f'.repeat(64),
            mediaType: 'image/jpeg',
            sizeBytes: imgBytes.length,
          },
          opActor,
        ),
      );
    } catch {
      tamperRejected = true;
    }
    assert(tamperRejected, 'Tampered SHA-256 rejected on EvidenceService.commit');

    // Defense-in-depth: cross-warehouse / OrderLabel objectKey hijacking & customerId spoofing blocked
    let hijackBlocked = false;
    try {
      await runAsActor(opActor, () =>
        evidenceSvc.commit(
          {
            warehouseId: wh.id,
            entityType: 'RECEIVING_DISCREPANCY',
            entityId: discDmg!.id,
            objectKey: `labels/${wh.id}/OUT-1/fake.pdf`,
            sha256: imgSha,
            mediaType: 'image/jpeg',
            sizeBytes: imgBytes.length,
          },
          opActor,
        ),
      );
    } catch {
      hijackBlocked = true;
    }
    assert(hijackBlocked, 'Non-evidence / cross-prefix objectKey hijack rejected on commit');

    let spoofCustomerBlocked = false;
    try {
      await runAsActor(opActor, () =>
        evidenceSvc.commit(
          {
            warehouseId: wh.id,
            customerId: custB.id,
            entityType: 'RECEIVING_DISCREPANCY',
            entityId: discDmg!.id,
            objectKey: presigned.objectKey,
            sha256: imgSha,
            mediaType: 'image/jpeg',
            sizeBytes: imgBytes.length,
          },
          opActor,
        ),
      );
    } catch {
      spoofCustomerBlocked = true;
    }
    assert(spoofCustomerBlocked, 'Spoofed cross-tenant customerId rejected on commit');

    // Commit WITHOUT customerId -> server auto-backfills authoritative custA.id
    const committedEv = await runAsActor(opActor, () =>
      evidenceSvc.commit(
        {
          warehouseId: wh.id,
          entityType: 'RECEIVING_DISCREPANCY',
          entityId: discDmg!.id,
          objectKey: `  ${presigned.objectKey}  `,
          sha256: imgSha,
          mediaType: 'image/jpeg',
          sizeBytes: imgBytes.length,
          fileName: 'damaged-carton.jpg',
        },
        opActor,
      ),
    );
    assert(committedEv.customerId === custA.id && committedEv.objectKey === presigned.objectKey, 'Server auto-backfilled authoritative customerId and trimmed objectKey');
    const custASigned = await evidenceSvc.getSignedUrlForCustomer(custA.id, committedEv.id);
    const getToken = decodeURIComponent(custASigned.url.split('/').pop()!);
    const downloaded = await evidenceSvc.handleLocalDownload(getToken);
    assert(downloaded.buffer.equals(imgBytes), 'Customer A signed URL downloads exact evidence bytes');

    let idorRejected = false;
    try {
      await evidenceSvc.getSignedUrlForCustomer(custB.id, committedEv.id);
    } catch {
      idorRejected = true;
    }
    assert(idorRejected, 'Customer B cross-tenant evidence access rejected (404)');

    console.log('\n[5] Customer confirms disposition & warehouse resolves all 3 discrepancies...');
    await runAsActor(adminActor, () =>
      discSvc.requestCustomer(discUnp!.id, { note: '3 unplanned SKU B arrived' }, adminActor),
    );
    await runAsActor(adminActor, () =>
      discSvc.requestCustomer(discDmg!.id, { note: '1 crushed carton', billableFee: 15 }, adminActor),
    );

    let crossTenantDecideBlocked = false;
    try {
      await discSvc.decideForCustomer(custB.id, discUnp!.id, { decision: 'ACCEPT_TO_STOCK' });
    } catch {
      crossTenantDecideBlocked = true;
    }
    assert(crossTenantDecideBlocked, 'Customer B cross-tenant discrepancy decide blocked (404)');

    await discSvc.decideForCustomer(custA.id, discUnp!.id, { decision: 'ACCEPT_TO_STOCK' }, { sub: 'portal-A' });
    await discSvc.decideForCustomer(custA.id, discDmg!.id, { decision: 'SCRAP' }, { sub: 'portal-A' });

    const resUnp = await runAsActor(adminActor, () => discSvc.resolve(discUnp!.id, {}, adminActor));
    assert(resUnp.adjustedStockQty === 3, 'ACCEPT_TO_STOCK moved 3 unplanned SKU B units to QUALIFIED');

    const resDmg = await runAsActor(adminActor, () => discSvc.resolve(discDmg!.id, { billableFee: 15 }, adminActor));
    assert(resDmg.adjustedStockQty === 1 && Boolean(resDmg.manualChargeId), 'SCRAP deducted 1 damaged unit & created ManualCharge');

    const mc = await prisma.manualCharge.findUnique({ where: { id: resDmg.manualChargeId! } });
    assert(mc !== null && Number(mc.amount) === 15 && mc.status === 'PENDING' && mc.chargeType === 'VAS', 'ManualCharge ($15 PENDING VAS) persisted for billing');

    await runAsActor(adminActor, () =>
      discSvc.resolve(discShort!.id, { decision: 'CLAIM_CARRIER', resolutionNote: 'Claim filed with forwarder' }, adminActor),
    );

    const finalOrder = await prisma.receivingOrder.findUniqueOrThrow({ where: { id: createdOrder.id } });
    assert(finalOrder.discrepancyStatus === 'RESOLVED', 'Parent ReceivingOrder.discrepancyStatus rolled up to RESOLVED');

    const finalQualB = await prisma.inventory.findFirst({
      where: { warehouseId: wh.id, productId: prodB.id, inventoryStatus: 'QUALIFIED' },
    });
    const finalDmgA = await prisma.inventory.findFirst({
      where: { warehouseId: wh.id, productId: prodA.id, inventoryStatus: 'DAMAGED' },
    });
    assert(finalQualB?.availableQty === 3 && finalQualB.totalQty === 3, 'SKU B now has 3 QUALIFIED available units');
    assert(finalDmgA?.frozenQty === 0 && finalDmgA.totalQty === 0, 'Damaged SKU A row reduced to 0');

    console.log('\n[6] Running InventoryService.reconcile() conservation & ledger drift check...');
    const recon = await runAsActor(adminActor, () => invSvc.reconcile(wh.id));
    assert(recon.conservationViolationCount === 0, `reconcile conservationViolationCount = 0 (got ${recon.conservationViolationCount})`);
    assert(recon.ledgerDriftCount === 0, `reconcile ledgerDriftCount = 0 (got ${recon.ledgerDriftCount})`);

    await cleanup(prisma);
  } finally {
    await app.close();
    try {
      fs.rmSync(tmpEvidenceDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  console.log(`\nSprint 2 E2E Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Sprint 2 E2E crashed:', err);
  process.exit(1);
});
