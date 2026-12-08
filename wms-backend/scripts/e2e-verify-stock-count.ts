import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';

// E2E verification for Phase B (P1-01 Stock Count Module):
//   - Lifecycle: DRAFT -> COUNTING -> REVIEW -> COUNTING (recount) -> REVIEW -> APPROVED / CANCELLED
//   - Blind count masking for OPERATOR before APPROVED, unmasked after APPROVED
//   - In-flight movement reconciliation (adjust during COUNTING)
//   - Threshold approval enforcement (WAREHOUSE_ADMIN 403 -> SUPER_ADMIN approves)
//   - 5-way concurrent approve guard (1 wins, 4 get 409 STALE_STATE)
//   - Negative availableQty rollback guard
//   - Opening count (isOpening=true) baseline COUNT ledger creation
//   - Location IRA & SKU Accuracy metrics + /stock-counts/ira-summary
//   - M11 multi-warehouse isolation (list, create, detail, accuracy, mutations)

const TAG = 'SC-E2E';
const DOMAIN = 'sc-e2e.invalid';
const WH_A = `WH-${TAG}-A`;
const WH_B = `WH-${TAG}-B`;
const CUST = `CUST-${TAG}`;
const SKU1 = `SKU-${TAG}-1`;
const SKU2 = `SKU-${TAG}-2`;

async function wipe(prisma: PrismaService) {
  const users = await prisma.user.findMany({ where: { email: { endsWith: `@${DOMAIN}` } }, select: { id: true } });
  const userIds = users.map((u) => u.id);

  const whs = await prisma.warehouse.findMany({ where: { code: { in: [WH_A, WH_B] } }, select: { id: true } });
  const whIds = whs.map((w) => w.id);

  const cust = await prisma.customer.findUnique({ where: { code: CUST }, select: { id: true } });
  const prods = await prisma.product.findMany({ where: { sku: { in: [SKU1, SKU2] } }, select: { id: true } });
  const prodIds = prods.map((p) => p.id);

  const locs = whIds.length
    ? await prisma.location.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const locIds = locs.map((l) => l.id);

  const counts = whIds.length
    ? await prisma.stockCount.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const countIds = counts.map((c) => c.id);

  const invs = whIds.length
    ? await prisma.inventory.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const invIds = invs.map((i) => i.id);

  const allEntityIds = [...userIds, ...whIds, ...(cust ? [cust.id] : []), ...prodIds, ...locIds, ...countIds, ...invIds];
  await prisma.operationLog.deleteMany({
    where: {
      OR: [
        ...(userIds.length ? [{ operatorId: { in: userIds } }] : []),
        ...(allEntityIds.length ? [{ entityId: { in: allEntityIds } }] : []),
      ],
    },
  });

  if (countIds.length) {
    await prisma.stockCountLine.deleteMany({ where: { stockCountId: { in: countIds } } });
    await prisma.stockCount.deleteMany({ where: { id: { in: countIds } } });
  }
  if (whIds.length || cust || prodIds.length) {
    await prisma.inventoryTransaction.deleteMany({
      where: {
        OR: [
          ...(whIds.length ? [{ warehouseId: { in: whIds } }] : []),
          ...(cust ? [{ customerId: cust.id }] : []),
          ...(prodIds.length ? [{ productId: { in: prodIds } }] : []),
        ],
      },
    });
  }
  if (invIds.length) await prisma.inventory.deleteMany({ where: { id: { in: invIds } } });
  if (locIds.length) await prisma.location.deleteMany({ where: { id: { in: locIds } } });
  if (prodIds.length) await prisma.product.deleteMany({ where: { id: { in: prodIds } } });
  if (cust) await prisma.customer.delete({ where: { id: cust.id } });
  if (whIds.length) await prisma.warehouse.deleteMany({ where: { id: { in: whIds } } });
  if (userIds.length) {
    await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
}

async function main() {
  const modRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = modRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();

  const prisma = app.get(PrismaService);
  const usersSvc = app.get(UsersService);
  const server = app.getHttpServer();

  await wipe(prisma);

  const checks: Array<[string, boolean, string?]> = [];
  const push = (name: string, ok: boolean, detail?: string) => checks.push([name, ok, detail]);
  const get = (t: string, u: string) => request(server).get(`/api/v1${u}`).set('Authorization', `Bearer ${t}`);
  const post = (t: string, u: string, b?: any) =>
    request(server).post(`/api/v1${u}`).set('Authorization', `Bearer ${t}`).send(b ?? {});

  try {
    const realAdmin = await prisma.user.findFirstOrThrow({ where: { role: 'SUPER_ADMIN', isActive: true } });
    const adminActor = { sub: realAdmin.id, email: realAdmin.email, role: 'SUPER_ADMIN' as const, warehouseId: null };

    const whA = await prisma.warehouse.create({ data: { code: WH_A, name: `${TAG} WH A`, timezone: 'America/Toronto', isActive: true } });
    const whB = await prisma.warehouse.create({ data: { code: WH_B, name: `${TAG} WH B`, timezone: 'Australia/Melbourne', isActive: true } });
    const cust = await prisma.customer.create({ data: { code: CUST, name: `${TAG} Customer`, balance: 0 } });
    const p1 = await prisma.product.create({ data: { sku: SKU1, name: `${TAG} Item 1`, barcode: `BC-${TAG}-1`, customerId: cust.id } });
    const p2 = await prisma.product.create({ data: { sku: SKU2, name: `${TAG} Item 2`, barcode: `BC-${TAG}-2`, customerId: cust.id } });

    const loc1 = await prisma.location.create({ data: { warehouseId: whA.id, code: `${TAG}-A-01`, zone: 'A', row: '01', col: 1, floor: 1, pickSeq: 1, status: 'OCCUPIED' } });
    const loc2 = await prisma.location.create({ data: { warehouseId: whA.id, code: `${TAG}-A-02`, zone: 'A', row: '01', col: 2, floor: 1, pickSeq: 2, status: 'OCCUPIED' } });
    const locB = await prisma.location.create({ data: { warehouseId: whB.id, code: `${TAG}-B-01`, zone: 'B', row: '01', col: 1, floor: 1, pickSeq: 1, status: 'OCCUPIED' } });

    const inv1 = await prisma.inventory.create({ data: { warehouseId: whA.id, customerId: cust.id, productId: p1.id, locationId: loc1.id, availableQty: 20, frozenQty: 0, totalQty: 20 } });
    const inv2 = await prisma.inventory.create({ data: { warehouseId: whA.id, customerId: cust.id, productId: p2.id, locationId: loc2.id, availableQty: 10, frozenQty: 0, totalQty: 10 } });
    await prisma.inventory.create({ data: { warehouseId: whB.id, customerId: cust.id, productId: p1.id, locationId: locB.id, availableQty: 15, frozenQty: 0, totalQty: 15 } });

    const mkUser = async (prefix: string, role: 'SUPER_ADMIN' | 'WAREHOUSE_ADMIN' | 'OPERATOR' | 'FINANCE', warehouseId: string | null) => {
      const email = `${prefix}@${DOMAIN}`;
      const res = await usersSvc.create({ email, name: `${TAG} ${prefix}`, role, warehouseId }, adminActor);
      const loginRes = await request(server).post('/api/v1/auth/login').send({ email, password: res.tempPassword });
      return { id: res.user.id, email, token: loginRes.body?.data?.accessToken as string };
    };

    const sa = await mkUser('sa', 'SUPER_ADMIN', null);
    const waA = await mkUser('wa-a', 'WAREHOUSE_ADMIN', whA.id);
    const opA = await mkUser('op-a', 'OPERATOR', whA.id);
    const waB = await mkUser('wa-b', 'WAREHOUSE_ADMIN', whB.id);
    const fin = await mkUser('fin', 'FINANCE', null);

    // 1. RBAC & Creation
    push('SC: OPERATOR cannot create stock count (403)',
      (await post(opA.token, '/stock-counts', { warehouseId: whA.id, type: 'CYCLE' })).status === 403);
    push('SC: FINANCE cannot list stock counts (403)',
      (await get(fin.token, '/stock-counts')).status === 403);
    push('SC: WAREHOUSE_ADMIN cannot create stock count for other warehouse (403)',
      (await post(waA.token, '/stock-counts', { warehouseId: whB.id, type: 'CYCLE' })).status === 403);

    const createRes = await post(waA.token, '/stock-counts', {
      warehouseId: whA.id,
      type: 'CYCLE',
      blind: true,
      thresholdPct: 5,
      zone: 'A',
    });
    const scId = createRes.body?.data?.id as string;
    const scNo = createRes.body?.data?.countNo as string;
    push(
      'SC: create DRAFT blind CYCLE count with SC-YYMMDD-NNNN and 2 lines',
      createRes.status === 201 && /^SC-\d{6}-\d{4}$/.test(scNo) && createRes.body?.data?.status === 'DRAFT' && createRes.body?.data?.lines?.length === 2,
    );

    // 2. Start + Blind masking
    const startRes = await post(waA.token, `/stock-counts/${scId}/start`);
    push('SC: start transitions DRAFT -> COUNTING', startRes.status === 201 && startRes.body?.data?.status === 'COUNTING');

    const opView = await get(opA.token, `/stock-counts/${scId}`);
    const waView = await get(waA.token, `/stock-counts/${scId}`);
    const opLines = opView.body?.data?.lines ?? [];
    const waLines = waView.body?.data?.lines ?? [];
    push(
      'SC: blind count hides snapshotQty & varianceQty from OPERATOR while visible to WAREHOUSE_ADMIN',
      opView.status === 200
        && opLines.length === 2
        && opLines.every((l: any) => l.snapshotQty === null && l.varianceQty === null)
        && waLines.every((l: any) => l.snapshotQty !== null),
    );

    const opBlindAcc = await get(opA.token, `/stock-counts/${scId}/accuracy`);
    const opBlindList = await get(opA.token, '/stock-counts');
    const opBlindRow = (opBlindList.body?.data ?? []).find((r: any) => r.id === scId);
    push(
      'Review P0-4 blind count blocks OPERATOR on /accuracy (403) and masks varianceLines=null in list',
      opBlindAcc.status === 403 && opBlindRow?.varianceLines === null,
    );

    // 3. In-flight movement during COUNTING + Recount loop
    await new Promise((r) => setTimeout(r, 30));
    const adjDuring = await post(waA.token, '/inventory/adjust', {
      inventoryId: inv1.id,
      deltaQty: -3,
      reasonCode: 'DAMAGE',
      reason: 'in-flight adjustment during count',
    });
    push('SC: in-flight adjustment succeeds during COUNTING', adjDuring.status === 201);

    const earlyReview = await post(opA.token, `/stock-counts/${scId}/submit-review`);
    push('SC: submit-review with uncounted lines fails (400)', earlyReview.status === 400);

    const line1 = waLines.find((l: any) => l.sku === SKU1);
    const line2 = waLines.find((l: any) => l.sku === SKU2);

    // inv1 expected after in-flight -3 is 20 - 3 = 17, so counting 17 = 0 variance; inv2 is 9 = -1 variance (10% > 5% threshold)
    const countRes = await post(opA.token, `/stock-counts/${scId}/count`, {
      items: [
        { lineId: line1.id, countedQty: 17, note: 'matched after damage adjust' },
        { lineId: line2.id, countedQty: 8, note: 'initial short' },
      ],
    });
    push('SC: OPERATOR submits blind counts (2 lines)', countRes.status === 201 && countRes.body?.data?.updatedLines === 2);

    const sub1 = await post(opA.token, `/stock-counts/${scId}/submit-review`);
    push('SC: submit-review transitions COUNTING -> REVIEW', sub1.status === 201 && sub1.body?.data?.status === 'REVIEW');

    const recountReq = await post(waA.token, `/stock-counts/${scId}/request-recount`, {
      lineIds: [line2.id],
      reason: 'recheck short qty',
    });
    push('SC: request-recount moves REVIEW -> COUNTING', recountReq.status === 201 && recountReq.body?.data?.status === 'COUNTING');

    const recountSubmit = await post(opA.token, `/stock-counts/${scId}/count`, {
      items: [{ lineId: line2.id, countedQty: 9, note: 'recounted 9' }],
    });
    push('SC: recount entry succeeds', recountSubmit.status === 201);

    const sub2 = await post(opA.token, `/stock-counts/${scId}/submit-review`);
    push('SC: second submit-review moves back to REVIEW', sub2.status === 201 && sub2.body?.data?.status === 'REVIEW');

    // 4. Threshold escalation + 5-way concurrent approve
    const waApprove = await post(waA.token, `/stock-counts/${scId}/approve`, {});
    const afterWaFail = await prisma.stockCount.findUniqueOrThrow({ where: { id: scId } });
    push(
      'SC: WAREHOUSE_ADMIN blocked on >threshold variance (403) and status rolls back to REVIEW',
      waApprove.status === 403 && afterWaFail.status === 'REVIEW',
    );

    const approveBurst = await Promise.all(
      [1, 2, 3, 4, 5].map(() => post(sa.token, `/stock-counts/${scId}/approve`, { remark: 'final approval' })),
    );
    const appOk = approveBurst.filter((r) => r.status < 300).length;
    const app409 = approveBurst.filter((r) => r.status === 409).length;
    push('SC: 5-way concurrent approve -> 1 wins, 4 rejected with 409 STALE_STATE', appOk === 1 && app409 === 4);

    const inv1After = await prisma.inventory.findUniqueOrThrow({ where: { id: inv1.id } });
    const inv2After = await prisma.inventory.findUniqueOrThrow({ where: { id: inv2.id } });
    const countLedger = await prisma.inventoryTransaction.findMany({
      where: { warehouseId: whA.id, refType: 'STOCK_COUNT', refId: scId, type: 'COUNT' },
    });
    push(
      'SC: approve reconciles in-flight movement (inv1=17 untouched) and posts -1 variance on inv2 via COUNT ledger',
      inv1After.totalQty === 17
        && inv2After.totalQty === 9
        && inv2After.availableQty === 9
        && countLedger.length === 1
        && countLedger[0].qtyBefore === 10
        && countLedger[0].qtyChange === -1
        && countLedger[0].qtyAfter === 9,
    );

    const accRes = await get(waA.token, `/stock-counts/${scId}/accuracy`);
    const iraSumRes = await get(waA.token, '/stock-counts/ira-summary');
    push(
      'SC: accuracy & ira-summary compute Location IRA = 50% and SKU accuracy = 96.3%',
      accRes.status === 200
        && accRes.body?.data?.locationIraPct === 50
        && accRes.body?.data?.skuAccuracyPct === 96.3
        && iraSumRes.status === 200
        && iraSumRes.body?.data?.approvedCount === 1
        && iraSumRes.body?.data?.locationIraPct === 50,
    );

    const opViewAfter = await get(opA.token, `/stock-counts/${scId}`);
    push(
      'SC: after APPROVED, OPERATOR sees reconciled figures',
      (opViewAfter.body?.data?.lines ?? []).every((l: any) => l.snapshotQty !== null && l.varianceQty !== null),
    );

    // 5. Negative availableQty rollback guard
    await prisma.inventory.update({ where: { id: inv1.id }, data: { availableQty: 0, frozenQty: 17, totalQty: 17 } });
    const negCreate = await post(waA.token, '/stock-counts', { warehouseId: whA.id, type: 'SPOT', productIds: [p1.id], blind: false });
    const negId = negCreate.body?.data?.id as string;
    await post(waA.token, `/stock-counts/${negId}/start`);
    const negDetail = await get(waA.token, `/stock-counts/${negId}`);
    const negLineId = negDetail.body?.data?.lines?.[0]?.id as string;
    await post(waA.token, `/stock-counts/${negId}/count`, { items: [{ lineId: negLineId, countedQty: 5 }] });
    await post(waA.token, `/stock-counts/${negId}/submit-review`);
    const negApprove = await post(sa.token, `/stock-counts/${negId}/approve`, {});
    const negCountAfter = await prisma.stockCount.findUniqueOrThrow({ where: { id: negId } });
    push(
      'SC: negative availableQty guard rejects approve (400) and preserves REVIEW status',
      negApprove.status === 400 && negCountAfter.status === 'REVIEW',
    );
    const cancelRes = await post(waA.token, `/stock-counts/${negId}/cancel`);
    push('SC: cancel transitions REVIEW -> CANCELLED', cancelRes.status === 201 && cancelRes.body?.data?.status === 'CANCELLED');
    await prisma.inventory.update({ where: { id: inv1.id }, data: { availableQty: 17, frozenQty: 0, totalQty: 17 } });

    // 6. Opening stock count writes OPENING baseline COUNT ledger for zero-variance untreated inventory
    const openCreate = await post(waA.token, '/stock-counts', { warehouseId: whA.id, type: 'FULL', isOpening: true, productIds: [p2.id], blind: false });
    const openId = openCreate.body?.data?.id as string;
    await post(waA.token, `/stock-counts/${openId}/start`);
    // inv2 already has 1 ledger row from scId, test zero-prior case by clearing inv2 tx just for opening verification
    await prisma.inventoryTransaction.deleteMany({ where: { warehouseId: whA.id, productId: p2.id } });
    const openDetail = await get(waA.token, `/stock-counts/${openId}`);
    const openLineId = openDetail.body?.data?.lines?.[0]?.id as string;
    await post(waA.token, `/stock-counts/${openId}/count`, { items: [{ lineId: openLineId, countedQty: 9 }] });
    await post(waA.token, `/stock-counts/${openId}/submit-review`);
    const openApprove = await post(sa.token, `/stock-counts/${openId}/approve`, {});
    const openTx = await prisma.inventoryTransaction.findMany({ where: { refType: 'STOCK_COUNT', refId: openId, type: 'COUNT' } });
    push(
      'SC: isOpening zero-variance count writes OPENING COUNT ledger for unbacked inventory',
      openApprove.status === 201 && openTx.length === 1 && openTx[0].qtyAfter === 9 && (openTx[0].reason ?? '').startsWith('OPENING:'),
    );

    // Review P0-6: RETURN_IN movement during COUNTING is included in movementSinceStart (no double-count)
    const retScCreate = await post(waA.token, '/stock-counts', { warehouseId: whA.id, type: 'SPOT', productIds: [p2.id], blind: false });
    const retScId = retScCreate.body?.data?.id as string;
    await post(waA.token, `/stock-counts/${retScId}/start`);
    await new Promise((r) => setTimeout(r, 30));
    await prisma.inventory.update({ where: { id: inv2.id }, data: { availableQty: { increment: 2 }, totalQty: { increment: 2 } } });
    await prisma.inventoryTransaction.create({
      data: {
        warehouseId: whA.id,
        customerId: cust.id,
        productId: p2.id,
        locationId: loc2.id,
        batchNo: inv2.batchNo,
        type: 'RETURN_IN',
        qtyBefore: 9,
        qtyChange: 2,
        qtyAfter: 11,
        refType: 'RETURN_ORDER',
        refId: `e2e-rtn-${TAG}`,
        refNo: `RTN-${TAG}`,
        reason: 'E2E return putaway during stock count',
      },
    });
    const retScDetail = await get(waA.token, `/stock-counts/${retScId}`);
    const retScLineId = retScDetail.body?.data?.lines?.[0]?.id as string;
    await post(waA.token, `/stock-counts/${retScId}/count`, { items: [{ lineId: retScLineId, countedQty: 11 }] });
    await post(waA.token, `/stock-counts/${retScId}/submit-review`);
    const retScApprove = await post(sa.token, `/stock-counts/${retScId}/approve`, {});
    const retScLineAfter = await prisma.stockCountLine.findUniqueOrThrow({ where: { id: retScLineId } });
    const inv2AfterRetSc = await prisma.inventory.findUniqueOrThrow({ where: { id: inv2.id } });
    push(
      'Review P0-6 RETURN_IN during COUNTING counted in movementSinceStart (+2), variance=0, inventory stays 11',
      retScApprove.status === 201 && retScLineAfter.movementSinceStart === 2 && retScLineAfter.varianceQty === 0 && inv2AfterRetSc.availableQty === 11,
    );

    // 7. M11 Cross-warehouse isolation
    const listB = await get(waB.token, '/stock-counts');
    const bIds = (listB.body?.data ?? []).map((x: any) => x.id);
    push('SC M11: other warehouse list excludes whA counts', !bIds.includes(scId));
    push('SC M11: other warehouse detail & accuracy return 403',
      (await get(waB.token, `/stock-counts/${scId}`)).status === 403
      && (await get(waB.token, `/stock-counts/${scId}/accuracy`)).status === 403);
  } finally {
    await wipe(prisma);
    await app.close();
  }

  let passed = 0;
  for (const [name, ok, detail] of checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${detail ? ` (${detail})` : ''}`);
    if (ok) passed++;
  }
  console.log(`\nSummary: ${passed}/${checks.length} passed.`);
  process.exit(passed === checks.length ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
