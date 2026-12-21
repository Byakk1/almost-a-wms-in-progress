import 'reflect-metadata';
import 'dotenv/config';
import { deleteInventoryTransactionsForTest } from './_test-db-guard';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';

// E2E verification for Step 7 (Q3, Q4, Step 1-3 hardening):
//   1. Q3: Legacy seed customers CUST001 / CUST002 + all customers satisfy balance == Σ CustomerTransaction.amount
//   2. Q4: Auth DTO validation, DB-backed RefreshToken rotation/revocation, tokenVersion immediate JWT revocation
//      on changePassword & resetPassword (while keeping deactivate/reactivate behavior intact), DELETE /customers RBAC
//   3. Step 2: Receiving DTOs (qty<=0 rejected), 409 stale state on receive, 5-way concurrent receive (no over-receipt),
//      5-way concurrent complete (1 wins, 4 get 409, putaway tasks created once), DISABLED/RESERVED location blocked
//   4. Step 3: Outbound create rejects duplicate productId & cross-customer productId, 5-way concurrent allocate & ship
//      (1 wins, 4 get 409, stock frozen/deducted once), cancel removes WaveOrder so wave cancel never deadlocks,
//      WavesService creates delete-safe WV-YYMMDD-NNNN + GET /outbound-orders?trackingNo filter works.

const TAG = 'STEP7-E2E';
const DOMAIN = 'step7-e2e.invalid';
const WH_CODE = `WH-${TAG}`;
const CUST_A = `CUST-${TAG}-A`;
const CUST_B = `CUST-${TAG}-B`;
const CUST_TEMP = `CUST-${TAG}-TMP`;
const SKU_A = `SKU-${TAG}-A`;
const SKU_B = `SKU-${TAG}-B`;
const LOC_GOOD = `${TAG}-GOOD`;
const LOC_DIS = `${TAG}-DIS`;
const LOC_RES = `${TAG}-RES`;

async function wipe(prisma: PrismaService) {
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `@${DOMAIN}` } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);

  const wh = await prisma.warehouse.findUnique({ where: { code: WH_CODE }, select: { id: true } });
  const customers = await prisma.customer.findMany({
    where: { code: { in: [CUST_A, CUST_B, CUST_TEMP] } },
    select: { id: true },
  });
  const custIds = customers.map((c) => c.id);

  const products = await prisma.product.findMany({
    where: { sku: { in: [SKU_A, SKU_B] } },
    select: { id: true },
  });
  const prodIds = products.map((p) => p.id);

  const locs = await prisma.location.findMany({
    where: { code: { in: [LOC_GOOD, LOC_DIS, LOC_RES] } },
    select: { id: true },
  });
  const locIds = locs.map((l) => l.id);

  const waveIds = wh
    ? (await prisma.wave.findMany({ where: { warehouseId: wh.id }, select: { id: true } })).map((w) => w.id)
    : [];
  const obIds = custIds.length
    ? (await prisma.outboundOrder.findMany({ where: { customerId: { in: custIds } }, select: { id: true } })).map((o) => o.id)
    : [];
  const rxIds = custIds.length
    ? (await prisma.receivingOrder.findMany({ where: { customerId: { in: custIds } }, select: { id: true } })).map((r) => r.id)
    : [];
  const ptIds = rxIds.length
    ? (await prisma.putawayTask.findMany({ where: { receivingOrderId: { in: rxIds } }, select: { id: true } })).map((p) => p.id)
    : [];
  const invIds = wh
    ? (await prisma.inventory.findMany({ where: { warehouseId: wh.id }, select: { id: true } })).map((i) => i.id)
    : [];

  // Keep append-only OperationLog intact so the global SHA-256 hash chain never breaks.
  const cards = await prisma.rateCard.findMany({ where: { name: { startsWith: TAG } }, select: { id: true } });
  const cardIds = cards.map((c) => c.id);

  if (obIds.length || waveIds.length) {
    await prisma.waveOrder.deleteMany({
      where: {
        OR: [
          ...(obIds.length ? [{ outboundOrderId: { in: obIds } }] : []),
          ...(waveIds.length ? [{ waveId: { in: waveIds } }] : []),
        ],
      },
    });
  }
  if (waveIds.length) await prisma.wave.deleteMany({ where: { id: { in: waveIds } } });
  if (obIds.length) await prisma.outboundOrder.deleteMany({ where: { id: { in: obIds } } });
  if (ptIds.length) await prisma.putawayTask.deleteMany({ where: { id: { in: ptIds } } });
  if (rxIds.length) await prisma.receivingItem.deleteMany({ where: { receivingOrderId: { in: rxIds } } });
  if (rxIds.length) await prisma.receivingOrder.deleteMany({ where: { id: { in: rxIds } } });
  if (wh || custIds.length || prodIds.length) {
    await deleteInventoryTransactionsForTest(prisma, {
        OR: [
          ...(wh ? [{ warehouseId: wh.id }] : []),
          ...(custIds.length ? [{ customerId: { in: custIds } }] : []),
          ...(prodIds.length ? [{ productId: { in: prodIds } }] : []),
        ],
      });
  }
  if (invIds.length) await prisma.inventory.deleteMany({ where: { id: { in: invIds } } });
  if (prodIds.length) await prisma.product.deleteMany({ where: { id: { in: prodIds } } });
  if (locIds.length) await prisma.location.deleteMany({ where: { id: { in: locIds } } });
  if (cardIds.length) {
    await prisma.rateCardItem.deleteMany({ where: { rateCardId: { in: cardIds } } });
    await prisma.rateCard.deleteMany({ where: { id: { in: cardIds } } });
  }
  if (custIds.length) await prisma.customer.deleteMany({ where: { id: { in: custIds } } });
  if (wh) await prisma.warehouse.delete({ where: { id: wh.id } });
  if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
}

async function main() {
  const modRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = modRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(0, '127.0.0.1');

  const prisma = app.get(PrismaService);
  const usersSvc = app.get(UsersService);
  const server = app.getHttpServer();

  await wipe(prisma);

  const checks: Array<[string, boolean]> = [];
  const push = (name: string, ok: boolean) => checks.push([name, ok]);

  try {
    // ── 1. Q3: Ledger invariant across ALL customers ────────────────────
    const ledgerDiff = await prisma.$queryRawUnsafe<Array<{ code: string }>>(`
      SELECT c.code
      FROM "Customer" c
      LEFT JOIN "CustomerTransaction" t ON t."customerId" = c.id
      GROUP BY c.id, c.code, c.balance
      HAVING c.balance <> COALESCE(SUM(t.amount), 0)
    `);
    push('Q3: zero customers have balance != sum(CustomerTransaction.amount)', ledgerDiff.length === 0);

    // ── Seed fixtures ───────────────────────────────────────────────────
    const wh = await prisma.warehouse.create({ data: { code: WH_CODE, name: 'Step7 E2E WH', isActive: true } });
    const custA = await prisma.customer.create({ data: { code: CUST_A, name: `${TAG} Cust A`, balance: 0 } });
    const custB = await prisma.customer.create({ data: { code: CUST_B, name: `${TAG} Cust B`, balance: 0 } });
    const prodA = await prisma.product.create({ data: { sku: SKU_A, name: `${TAG} Prod A`, customerId: custA.id } });
    const prodB = await prisma.product.create({ data: { sku: SKU_B, name: `${TAG} Prod B`, customerId: custB.id } });
    const locGood = await prisma.location.create({ data: { warehouseId: wh.id, code: LOC_GOOD, zone: 'A', row: '01', col: 1, floor: 1, status: 'EMPTY' } });
    const locDis = await prisma.location.create({ data: { warehouseId: wh.id, code: LOC_DIS, zone: 'A', row: '01', col: 2, floor: 1, status: 'DISABLED' } });
    const locRes = await prisma.location.create({ data: { warehouseId: wh.id, code: LOC_RES, zone: 'A', row: '01', col: 3, floor: 1, status: 'RESERVED' } });

    const realAdmin = await prisma.user.findFirstOrThrow({ where: { role: 'SUPER_ADMIN', isActive: true } });
    const adminActor = { sub: realAdmin.id, email: realAdmin.email, role: 'SUPER_ADMIN' as const, warehouseId: null };

    const mkUser = async (prefix: string, role: 'SUPER_ADMIN' | 'WAREHOUSE_ADMIN' | 'OPERATOR' | 'CUSTOMER_SERVICE') => {
      const email = `${prefix}@${DOMAIN}`;
      const res = await usersSvc.create(
        {
          email,
          name: `${TAG} ${prefix}`,
          role,
          warehouseId: role === 'WAREHOUSE_ADMIN' || role === 'OPERATOR' ? wh.id : undefined,
        },
        adminActor,
      );
      const loginRes = await request(server).post('/api/v1/auth/login').send({ email, password: res.tempPassword });
      return {
        id: res.user.id,
        email,
        password: res.tempPassword,
        token: loginRes.body?.data?.accessToken as string,
        refreshToken: loginRes.body?.data?.refreshToken as string,
      };
    };

    const sa = await mkUser('sa', 'SUPER_ADMIN');
    const wa = await mkUser('wa', 'WAREHOUSE_ADMIN');
    const op = await mkUser('op', 'OPERATOR');
    const cs = await mkUser('cs', 'CUSTOMER_SERVICE');

    const get = (t: string, u: string) => request(server).get(`/api/v1${u}`).set('Authorization', `Bearer ${t}`);
    const post = (t: string, u: string, b?: any) => request(server).post(`/api/v1${u}`).set('Authorization', `Bearer ${t}`).send(b ?? {});
    const put = (t: string, u: string, b?: any) => request(server).put(`/api/v1${u}`).set('Authorization', `Bearer ${t}`).send(b ?? {});
    const del = (t: string, u: string) => request(server).delete(`/api/v1${u}`).set('Authorization', `Bearer ${t}`);

    // ── 2. Q4 & Step 1: DB refresh tokens, rotation, tokenVersion, RBAC ─
    const badLogin = await request(server).post('/api/v1/auth/login').send({ email: '' });
    push('Auth DTO: empty login email rejected (400)', badLogin.status === 400);

    const refreshRowsBefore = await prisma.refreshToken.count({ where: { userId: op.id, revokedAt: null } });
    const rotated = await request(server).post('/api/v1/auth/refresh').send({ refreshToken: op.refreshToken });
    const replayOld = await request(server).post('/api/v1/auth/refresh').send({ refreshToken: op.refreshToken });
    push(
      'Auth DB refresh: persists row, rotates token (200), rejects replay of old token (401)',
      refreshRowsBefore === 1 && rotated.status < 300 && !!rotated.body?.data?.refreshToken && replayOld.status === 401,
    );

    const shortPw = await put(op.token, '/auth/change-password', { oldPassword: op.password, newPassword: '123' });
    push('Auth DTO: change-password <8 chars rejected (400)', shortPw.status === 400);

    const oldOpToken = rotated.body.data.accessToken as string;
    const activeRefresh2 = rotated.body.data.refreshToken as string;
    const chgOk = await put(oldOpToken, '/auth/change-password', { oldPassword: op.password, newPassword: 'Step7!Changed1' });
    const oldJwtBlocked = await get(oldOpToken, '/auth/me');
    const oldRefreshBlocked = await request(server).post('/api/v1/auth/refresh').send({ refreshToken: activeRefresh2 });
    const loginNew = await request(server).post('/api/v1/auth/login').send({ email: op.email, password: 'Step7!Changed1' });
    const opTokenFresh = loginNew.body?.data?.accessToken as string;
    push(
      'Auth tokenVersion: changePassword bumps tv, immediately revokes old JWT + all refresh tokens, new login succeeds',
      chgOk.status < 300 && oldJwtBlocked.status === 401 && oldRefreshBlocked.status === 401 && loginNew.status < 300 && !!opTokenFresh,
    );

    // Reset password also revokes existing JWT immediately
    const resetRes = await usersSvc.resetPassword(op.id, adminActor);
    const blockedAfterReset = await get(opTokenFresh, '/auth/me');
    const reLoginAfterReset = await request(server).post('/api/v1/auth/login').send({ email: op.email, password: resetRes.tempPassword });
    const opTok = reLoginAfterReset.body?.data?.accessToken as string;
    push(
      'UsersService.resetPassword revokes old JWT immediately (401) and tempPassword logs in',
      blockedAfterReset.status === 401 && reLoginAfterReset.status < 300 && !!opTok,
    );

    // DELETE /customers/:id restricted to SUPER_ADMIN
    const tmpCustRes = await post(cs.token, '/customers', { customerCode: CUST_TEMP, name: `${TAG} Tmp Cust` });
    const tmpCustId = tmpCustRes.body?.data?.id as string;
    const delByWa = await del(wa.token, `/customers/${tmpCustId}`);
    const delBySa = await del(sa.token, `/customers/${tmpCustId}`);
    push('RBAC: DELETE /customers/:id rejects WAREHOUSE_ADMIN (403) and allows SUPER_ADMIN (200)', delByWa.status === 403 && delBySa.status < 300);

    // ── 3. Step 2: Receiving DTO, concurrency & putaway location guard ──
    const rxCreate = await post(cs.token, '/receiving-orders', {
      customerId: custA.id,
      warehouseId: wh.id,
      expectedQuantity: 2,
      items: [{ productId: prodA.id, expectedQty: 2 }],
    });
    const rxId = rxCreate.body?.data?.id as string;

    const earlyRecv = await post(opTok, `/receiving-orders/${rxId}/receive`, { sku: SKU_A, qty: 1 });
    push('Receiving receive: non-CHECKING/RECEIVING state returns 409 STALE_STATE', earlyRecv.status === 409);

    await post(opTok, `/receiving-orders/${rxId}/check`);
    const badQtyZero = await post(opTok, `/receiving-orders/${rxId}/receive`, { sku: SKU_A, qty: 0 });
    const badQtyNeg = await post(opTok, `/receiving-orders/${rxId}/receive`, { sku: SKU_A, qty: -1 });
    push('Receiving DTO: qty=0 and qty=-1 rejected (400)', badQtyZero.status === 400 && badQtyNeg.status === 400);

    // 5-way concurrent receive of qty=1 on expected=2
    const rxBurst = await Promise.all(
      [1, 2, 3, 4, 5].map(() => post(opTok, `/receiving-orders/${rxId}/receive`, { sku: SKU_A, qty: 1 })),
    );
    const rxOkCount = rxBurst.filter((r) => r.status >= 200 && r.status < 300).length;
    const rx400Count = rxBurst.filter((r) => r.status === 400).length;
    const rxDb = await prisma.receivingOrder.findUniqueOrThrow({ where: { id: rxId }, include: { items: true } });
    push(
      'Receiving concurrent scan: 2 succeed, 3 rejected over-receipt (400), actualQuantity === 2',
      rxOkCount === 2 && rx400Count === 3 && rxDb.actualQuantity === 2 && rxDb.items[0].receivedQty === 2,
    );

    // 5-way concurrent complete
    const compBurst = await Promise.all(
      [1, 2, 3, 4, 5].map(() => post(opTok, `/receiving-orders/${rxId}/complete`)),
    );
    const compOk = compBurst.filter((r) => r.status >= 200 && r.status < 300).length;
    const comp409 = compBurst.filter((r) => r.status === 409).length;
    const ptRows = await prisma.putawayTask.findMany({ where: { receivingOrderId: rxId } });
    push(
      'Receiving concurrent complete: 1 wins, 4 return 409 STALE_STATE, exactly 1 PutawayTask created',
      compOk === 1 && comp409 === 4 && ptRows.length === 1 && ptRows[0].qty === 2,
    );

    const ptId = ptRows[0].id;
    const putDis = await put(opTok, `/putaway-tasks/${ptId}/putaway`, { locationId: locDis.id, qty: 2 });
    const putRes = await put(opTok, `/putaway-tasks/${ptId}/putaway`, { locationId: locRes.id, qty: 2 });
    const putGood = await put(opTok, `/putaway-tasks/${ptId}/putaway`, { locationId: locGood.id, qty: 2 });
    push(
      'Putaway location status guard: rejects DISABLED (400) and RESERVED (400), allows EMPTY',
      putDis.status === 400 && putRes.status === 400 && putGood.status < 300,
    );

    // ── 4. Step 3: Outbound & Wave hardening ────────────────────────────
    const dupOb = await post(cs.token, '/outbound-orders', {
      customerId: custA.id,
      warehouseId: wh.id,
      items: [{ productId: prodA.id, requiredQty: 1 }, { productId: prodA.id, requiredQty: 1 }],
    });
    const crossCustOb = await post(cs.token, '/outbound-orders', {
      customerId: custA.id,
      warehouseId: wh.id,
      items: [{ productId: prodB.id, requiredQty: 1 }],
    });
    push(
      'Outbound create: rejects duplicate productId (400) and cross-customer productId (400)',
      dupOb.status === 400 && crossCustOb.status === 400,
    );

    // Create 2 orders of qty=1 each (stock is 2)
    const ob1Res = await post(cs.token, '/outbound-orders', {
      customerId: custA.id, warehouseId: wh.id, items: [{ productId: prodA.id, requiredQty: 1 }],
    });
    const ob2Res = await post(cs.token, '/outbound-orders', {
      customerId: custA.id, warehouseId: wh.id, items: [{ productId: prodA.id, requiredQty: 1 }],
    });
    const ob1Id = ob1Res.body?.data?.id as string;
    const ob2Id = ob2Res.body?.data?.id as string;

    // 5-way concurrent allocate on ob1
    const allocBurst = await Promise.all(
      [1, 2, 3, 4, 5].map(() => post(opTok, `/outbound-orders/${ob1Id}/allocate`)),
    );
    const allocOk = allocBurst.filter((r) => r.status >= 200 && r.status < 300).length;
    const alloc409 = allocBurst.filter((r) => r.status === 409).length;
    const invAfterAlloc = await prisma.inventory.findFirstOrThrow({ where: { warehouseId: wh.id, productId: prodA.id } });
    push(
      'Outbound concurrent allocate: 1 wins, 4 return 409, available=1 frozen=1',
      allocOk === 1 && alloc409 === 4 && invAfterAlloc.availableQty === 1 && invAfterAlloc.frozenQty === 1,
    );

    // Allocate ob2, assign both to wave, cancel ob2 -> wave cancel should succeed (no deadlock!)
    await post(opTok, `/outbound-orders/${ob2Id}/allocate`);
    const wRes = await post(opTok, '/waves', { warehouseId: wh.id, orderIds: [ob1Id, ob2Id], strategy: 'PICK_AND_PASS' });
    const wId = wRes.body?.data?.id as string;
    const wNo = wRes.body?.data?.waveNo as string;
    const cancelOb2 = await post(wa.token, `/outbound-orders/${ob2Id}/cancel`);
    const cancelWave = await post(opTok, `/waves/${wId}/cancel`);
    const ob1AfterWaveCancel = await prisma.outboundOrder.findUniqueOrThrow({ where: { id: ob1Id } });
    push(
      'Wave deadlock fix & waveNo: cancel WAVE_ASSIGNED order removes WaveOrder so wave.cancel returns remaining order to ALLOCATED',
      wRes.status < 300 && /^WV-\d{6}-\d{4}$/.test(wNo) && cancelOb2.status < 300 && cancelWave.status < 300 && ob1AfterWaveCancel.status === 'ALLOCATED',
    );

    // Pick -> Pack -> 5-way concurrent Ship on ob1 -> trackingNo filter query
    await post(opTok, `/outbound-orders/${ob1Id}/start-picking`);
    await post(opTok, `/outbound-orders/${ob1Id}/pick`, { sku: SKU_A, qty: 1 });
    await post(opTok, `/outbound-orders/${ob1Id}/complete-picking`);
    await post(opTok, `/outbound-orders/${ob1Id}/start-packing`);
    await post(opTok, `/outbound-orders/${ob1Id}/pack`, { sku: SKU_A, qty: 1 });
    await post(opTok, `/outbound-orders/${ob1Id}/complete-packing`, { actualWeightKg: 1.5, lengthCm: 20, widthCm: 15, heightCm: 10 });

    // Seed a self-contained active SHIPPING carrier card so /outbound-orders/carriers
    // works deterministically even on a brand-new empty DB without commercial rate cards.
    await prisma.rateCard.create({
      data: {
        name: `${TAG} Shipping Carrier`,
        type: 'SHIPPING',
        carrier: `CAR-${TAG}`,
        status: 'ACTIVE',
        effectiveAt: new Date('2024-01-01T00:00:00.000Z'),
      },
    });
    const carriersRes = await get(opTok, '/outbound-orders/carriers');
    const carrier = ((carriersRes.body?.data ?? []).find((c: string) => c === `CAR-${TAG}`) ?? (carriersRes.body?.data ?? [])[0]) as string;
    const trk = `${TAG}-TRK-001`;
    const shipBurst = await Promise.all(
      [1, 2, 3, 4, 5].map(() => post(opTok, `/outbound-orders/${ob1Id}/ship`, { carrier, trackingNo: trk })),
    );
    const shipOk = shipBurst.filter((r) => r.status >= 200 && r.status < 300).length;
    const ship409 = shipBurst.filter((r) => r.status === 409).length;
    const invAfterShip = await prisma.inventory.findFirstOrThrow({ where: { warehouseId: wh.id, productId: prodA.id } });
    const queryByTrk = await get(sa.token, `/outbound-orders?status=SHIPPED&trackingNo=${encodeURIComponent(trk)}`);
    push(
      'Outbound concurrent ship & trackingNo search: 1 wins, 4 return 409, stock deducted once (total=1), trackingNo query finds order',
      shipOk === 1 && ship409 === 4 && invAfterShip.totalQty === 1 && invAfterShip.frozenQty === 0 &&
        (queryByTrk.body?.data ?? []).some((o: any) => o.id === ob1Id && o.trackingNo === trk),
    );

    // ── 5. Historical Review Fixes Verification ─────────────────────────
    // (a) S1-T1: Product bulkImport is customer-scoped — Customer B importing the same SKU
    // creates its own isolated product row without overwriting or taking over Customer A's product.
    const hijackRes = await post(wa.token, '/products/bulk-import', {
      customerId: custB.id,
      items: [{ sku: SKU_A, customerId: custB.id, nameZh: 'CustB Isolated', nameEn: 'CustB Isolated' }],
    });
    const prodAAfterHijack = await prisma.product.findUniqueOrThrow({ where: { id: prodA.id } });
    const prodBScoped = await prisma.product.findUnique({
      where: { customerId_sku: { customerId: custB.id, sku: SKU_A } },
    });
    push(
      'Product bulkImport: shipper-scoped (customerId, sku) creates isolated row for custB and preserves custA product untouched',
      hijackRes.status < 300 && hijackRes.body?.data?.updated === 0 && hijackRes.body?.data?.created === 1 &&
        prodAAfterHijack.customerId === custA.id && !!prodBScoped && prodBScoped.id !== prodA.id,
    );

    // (b) OPERATOR can read /products/customer-options (minimal fields) while /customers stays 403
    const [opCustOpts, opCustFull] = await Promise.all([
      get(opTok, '/products/customer-options'),
      get(opTok, '/customers?pageSize=1'),
    ]);
    const optSample = (opCustOpts.body?.data ?? []).find((c: any) => c.id === custA.id);
    push(
      'Products customer-options: OPERATOR gets 200 with minimal fields (no balance/creditLimit) while /customers remains 403',
      opCustOpts.status === 200 && !!optSample && optSample.customerCode && !('balance' in optSample) && !('creditLimit' in optSample) &&
        opCustFull.status === 403,
    );

    // (c) MarkExceptionDto rejects missing type with 400
    const badEx = await post(opTok, `/outbound-orders/${ob1Id}/exception`, { reason: 'missing type' });
    push('Outbound markException DTO: missing type rejected with 400', badEx.status === 400);

    // (d) Dashboard trend(days) guards NaN and clamps max 365
    const [trendNan, trendMax] = await Promise.all([
      get(opTok, '/dashboard/trend?days=abc'),
      get(opTok, '/dashboard/trend?days=9999'),
    ]);
    push(
      'Dashboard trend(days): NaN falls back to 7 buckets and oversized days clamps to 365',
      trendNan.status === 200 && (trendNan.body?.data?.labels ?? []).length === 7 &&
        trendMax.status === 200 && (trendMax.body?.data?.labels ?? []).length === 365,
    );
  } finally {
    await wipe(prisma);
  }

  const [leftoverWh, leftoverCust, leftoverCard] = await Promise.all([
    prisma.warehouse.count({ where: { code: WH_CODE } }),
    prisma.customer.count({ where: { code: { in: [CUST_A, CUST_B, CUST_TEMP] } } }),
    prisma.rateCard.count({ where: { name: { startsWith: TAG } } }),
  ]);
  push('Cleanup: 0 Step7 E2E business rows remain', leftoverWh + leftoverCust + leftoverCard === 0);

  await app.close();

  console.log('');
  let allOk = true;
  for (const [name, ok] of checks) {
    console.log(`CROSS-CHECK ${name} -> ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) allOk = false;
  }
  console.log(`\n${allOk ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'} (${checks.length} checks)`);
  process.exit(allOk ? 0 : 1);
}

main().catch((e) => {
  console.error('VERIFY ERROR:', e);
  process.exit(1);
});
