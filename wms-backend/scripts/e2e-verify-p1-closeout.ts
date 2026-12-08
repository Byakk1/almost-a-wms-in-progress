import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';

import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';

// Online E2E verification for P1 closeout deliverables on isolated cloud wms_test:
//   - P1-07: Public /api/v1/health (readiness & ?mode=live)
//   - P1-03: /api/v1/storage-snapshots/gaps RBAC & validation
//   - Dashboard: /api/v1/dashboard/warehouse-utilization grouped zones[] (scoped to warehouse)
//   - P1-02: Differential putaway (strict compat, allowDiff shortage & qty=0, ExceptionCase,
//            ledger-derived actualPutawayQty, M11 cross-warehouse 403, RBAC, atomic resolve)

const TAG = 'P1C-E2E';
const DOMAIN = 'p1c-e2e.invalid';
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

  const receipts = whIds.length
    ? await prisma.receivingOrder.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const receiptIds = receipts.map((r) => r.id);

  const tasks = receiptIds.length
    ? await prisma.putawayTask.findMany({ where: { receivingOrderId: { in: receiptIds } }, select: { id: true } })
    : [];
  const taskIds = tasks.map((t) => t.id);

  const excs = await prisma.exceptionCase.findMany({
    where: {
      OR: [
        ...(whIds.length ? [{ warehouseId: { in: whIds } }] : []),
        ...(taskIds.length ? [{ entityId: { in: taskIds } }] : []),
        { description: { contains: TAG } },
      ],
    },
    select: { id: true },
  });
  const excIds = excs.map((e) => e.id);

  const invs = whIds.length
    ? await prisma.inventory.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const invIds = invs.map((i) => i.id);

  const allEntityIds = [
    ...userIds,
    ...whIds,
    ...(cust ? [cust.id] : []),
    ...prodIds,
    ...locIds,
    ...receiptIds,
    ...taskIds,
    ...excIds,
    ...invIds,
  ];

  await prisma.operationLog.deleteMany({
    where: {
      OR: [
        ...(userIds.length ? [{ operatorId: { in: userIds } }] : []),
        ...(allEntityIds.length ? [{ entityId: { in: allEntityIds } }] : []),
        { description: { contains: TAG } },
        { operatorName: { endsWith: `@${DOMAIN}` } },
      ],
    },
  });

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

  if (excIds.length) await prisma.exceptionCase.deleteMany({ where: { id: { in: excIds } } });
  if (taskIds.length) await prisma.putawayTask.deleteMany({ where: { id: { in: taskIds } } });
  if (receiptIds.length) await prisma.receivingOrder.deleteMany({ where: { id: { in: receiptIds } } });
  if (invIds.length) await prisma.inventory.deleteMany({ where: { id: { in: invIds } } });
  if (locIds.length) await prisma.location.deleteMany({ where: { id: { in: locIds } } });
  if (prodIds.length) await prisma.product.deleteMany({ where: { id: { in: prodIds } } });
  if (cust) await prisma.customer.delete({ where: { id: cust.id } });
  if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  if (whIds.length) await prisma.warehouse.deleteMany({ where: { id: { in: whIds } } });
}

async function main() {
  const modRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = modRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: false }));
  await app.init();

  const prisma = app.get(PrismaService);
  const usersSvc = app.get(UsersService);
  const http = app.getHttpServer();

  let pass = 0;
  let fail = 0;
  const check = (name: string, cond: boolean, detail?: string) => {
    if (cond) {
      pass += 1;
      console.log(`  PASS  ${name}`);
    } else {
      fail += 1;
      console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
    }
  };

  const login = async (email: string, password: string): Promise<string> => {
    const res = await request(http).post('/api/v1/auth/login').send({ email, password });
    if (res.status !== 200 && res.status !== 201) {
      throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
    }
    return res.body.data.accessToken;
  };

  await wipe(prisma);

  try {
    // ── Seed isolated test fixtures ────────────────────────────────────────
    const realAdmin = await prisma.user.findFirstOrThrow({ where: { role: 'SUPER_ADMIN', isActive: true } });
    const adminActor = { sub: realAdmin.id, email: realAdmin.email, role: 'SUPER_ADMIN' as const, warehouseId: null };

    const whA = await prisma.warehouse.create({ data: { code: WH_A, name: 'P1 Closeout WH A', timezone: 'America/Toronto', isActive: true } });
    const whB = await prisma.warehouse.create({ data: { code: WH_B, name: 'P1 Closeout WH B', timezone: 'America/Vancouver', isActive: true } });
    const cust = await prisma.customer.create({ data: { code: CUST, name: 'P1 Closeout Customer' } });
    const prod1 = await prisma.product.create({ data: { sku: SKU1, name: 'P1C Item 1', customerId: cust.id } });
    const prod2 = await prisma.product.create({ data: { sku: SKU2, name: 'P1C Item 2', customerId: cust.id } });
    const locA1 = await prisma.location.create({
      data: { code: `${TAG}-A-01`, warehouseId: whA.id, zone: 'Z1', row: '01', col: 1, floor: 1, pickSeq: 10, status: 'EMPTY' },
    });
    const locA2 = await prisma.location.create({
      data: { code: `${TAG}-A-02`, warehouseId: whA.id, zone: 'Z2', row: '01', col: 2, floor: 1, pickSeq: 20, status: 'EMPTY' },
    });

    const mkUser = async (
      prefix: string,
      role: 'SUPER_ADMIN' | 'WAREHOUSE_ADMIN' | 'OPERATOR' | 'FINANCE',
      warehouseId: string | null,
    ) => {
      const email = `${prefix}@${DOMAIN}`;
      const res = await usersSvc.create({ email, name: `${TAG} ${prefix}`, role, warehouseId }, adminActor);
      const token = await login(email, res.tempPassword);
      return { email, token };
    };

    const sa = await mkUser('sa', 'SUPER_ADMIN', null);
    const waA = await mkUser('wa-a', 'WAREHOUSE_ADMIN', whA.id);
    const waB = await mkUser('wa-b', 'WAREHOUSE_ADMIN', whB.id);
    const opA = await mkUser('op-a', 'OPERATOR', whA.id);
    const fin = await mkUser('fin', 'FINANCE', null);
    const saToken = sa.token;
    const waAToken = waA.token;
    const waAEmail = waA.email;
    const waBToken = waB.token;
    const opAToken = opA.token;
    const finToken = fin.token;

    // ── 1. P1-07 Health probe ──────────────────────────────────────────────
    const liveRes = await request(http).get('/api/v1/health?mode=live');
    check('P1-07: GET /health?mode=live public 200', liveRes.status === 200 && liveRes.body?.status === 'ok', JSON.stringify(liveRes.body));

    const readyRes = await request(http).get('/api/v1/health');
    check(
      'P1-07: GET /health DB readiness 200 db=up',
      readyRes.status === 200 && readyRes.body?.status === 'ok' && readyRes.body?.db === 'up',
      JSON.stringify(readyRes.body),
    );

    // ── 2. P1-03 Storage snapshot gap checker ──────────────────────────────
    const gapFin = await request(http)
      .get('/api/v1/storage-snapshots/gaps?days=7')
      .set('Authorization', `Bearer ${finToken}`);
    check(
      'P1-03: GET /storage-snapshots/gaps?days=7 (FINANCE) 200',
      gapFin.status === 200 && typeof gapFin.body?.data?.ok === 'boolean' && gapFin.body?.data?.lookbackDays === 7,
      JSON.stringify(gapFin.body),
    );

    const gapBad = await request(http)
      .get('/api/v1/storage-snapshots/gaps?days=999')
      .set('Authorization', `Bearer ${saToken}`);
    check('P1-03: GET /storage-snapshots/gaps?days=999 rejected 400', gapBad.status === 400, `status=${gapBad.status}`);

    const gapOp = await request(http)
      .get('/api/v1/storage-snapshots/gaps?days=7')
      .set('Authorization', `Bearer ${opAToken}`);
    check('P1-03: GET /storage-snapshots/gaps blocked for OPERATOR (403)', gapOp.status === 403, `status=${gapOp.status}`);

    // ── 3. P1-02 Receiving -> Putaway Tasks -> Differential Putaway ────────
    const createRec = await request(http)
      .post('/api/v1/receiving-orders')
      .set('Authorization', `Bearer ${waAToken}`)
      .send({
        customerId: cust.id,
        warehouseId: whA.id,
        expectedQuantity: 15,
        items: [
          { productId: prod1.id, expectedQty: 10 },
          { productId: prod2.id, expectedQty: 5 },
        ],
      });
    check('P1-02: create receiving order 201', createRec.status === 201, JSON.stringify(createRec.body));
    const recId = createRec.body.data.id;

    await request(http).post(`/api/v1/receiving-orders/${recId}/arrive`).set('Authorization', `Bearer ${opAToken}`).send({});
    await request(http).post(`/api/v1/receiving-orders/${recId}/check`).set('Authorization', `Bearer ${opAToken}`).send({});
    await request(http).post(`/api/v1/receiving-orders/${recId}/receive`).set('Authorization', `Bearer ${opAToken}`).send({ sku: SKU1, qty: 10 });
    await request(http).post(`/api/v1/receiving-orders/${recId}/receive`).set('Authorization', `Bearer ${opAToken}`).send({ sku: SKU2, qty: 5 });
    const compRec = await request(http).post(`/api/v1/receiving-orders/${recId}/complete`).set('Authorization', `Bearer ${opAToken}`).send({});
    check('P1-02: complete receiving generates 2 putaway tasks', compRec.status === 200 || compRec.status === 201, JSON.stringify(compRec.body));

    const tasks = await prisma.putawayTask.findMany({ where: { receivingOrderId: recId }, orderBy: { qty: 'desc' } });
    const task10 = tasks.find((t) => t.qty === 10)!;
    const task5 = tasks.find((t) => t.qty === 5)!;
    check('P1-02: tasks loaded (qty 10 & 5)', Boolean(task10 && task5));

    // Strict mode guards
    const strictMismatch = await request(http)
      .put(`/api/v1/putaway-tasks/${task10.id}/putaway`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ locationId: locA1.id, qty: 8 });
    check('P1-02: strict mode rejects mismatch (400)', strictMismatch.status === 400, `status=${strictMismatch.status}`);

    const strictZero = await request(http)
      .put(`/api/v1/putaway-tasks/${task10.id}/putaway`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ locationId: locA1.id, qty: 0 });
    check('P1-02: strict mode rejects qty=0 (400)', strictZero.status === 400, `status=${strictZero.status}`);

    const diffNoReason = await request(http)
      .put(`/api/v1/putaway-tasks/${task10.id}/putaway`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ locationId: locA1.id, qty: 8, allowDiff: true, diffReason: '   ' });
    check('P1-02: allowDiff without diffReason rejected (400)', diffNoReason.status === 400, `status=${diffNoReason.status}`);

    // Shortage putaway (10 -> 8)
    const diffShort = await request(http)
      .put(`/api/v1/putaway-tasks/${task10.id}/putaway`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ locationId: locA1.id, qty: 8, allowDiff: true, diffReason: `${TAG} 外箱破损短少2件` });
    check(
      'P1-02: shortage putaway 10->8 succeeds + creates EXC',
      diffShort.status === 200 &&
        diffShort.body?.data?.actualQty === 8 &&
        diffShort.body?.data?.diffQty === -2 &&
        String(diffShort.body?.data?.exceptionCase?.caseNo ?? '').startsWith('EXC-'),
      JSON.stringify(diffShort.body),
    );

    const inv1 = await prisma.inventory.findFirst({ where: { warehouseId: whA.id, productId: prod1.id, locationId: locA1.id } });
    const loc1After = await prisma.location.findUnique({ where: { id: locA1.id } });
    const recMid = await prisma.receivingOrder.findUnique({ where: { id: recId } });
    check(
      'P1-02: shortage inventory=8, loc=OCCUPIED, receipt=PUTAWAY_PARTIAL',
      inv1?.availableQty === 8 && loc1After?.status === 'OCCUPIED' && recMid?.status === 'PUTAWAY_PARTIAL',
      `inv=${inv1?.availableQty}, loc=${loc1After?.status}, rec=${recMid?.status}`,
    );

    // Full-shortage putaway (5 -> 0)
    const diffZero = await request(http)
      .put(`/api/v1/putaway-tasks/${task5.id}/putaway`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ locationId: locA2.id, qty: 0, allowDiff: true, diffReason: `${TAG} 整箱缺失` });
    check(
      'P1-02: full shortage putaway 5->0 succeeds + creates EXC',
      diffZero.status === 200 && diffZero.body?.data?.actualQty === 0 && diffZero.body?.data?.diffQty === -5,
      JSON.stringify(diffZero.body),
    );

    const inv2 = await prisma.inventory.findFirst({ where: { warehouseId: whA.id, productId: prod2.id } });
    const tx2 = await prisma.inventoryTransaction.findFirst({ where: { refType: 'PUTAWAY_TASK', refId: task5.id } });
    const loc2After = await prisma.location.findUnique({ where: { id: locA2.id } });
    const recDone = await prisma.receivingOrder.findUnique({ where: { id: recId } });
    check(
      'P1-02: qty=0 creates no stock/ledger, loc stays EMPTY, receipt=PUTAWAY_COMPLETED',
      !inv2 && !tx2 && loc2After?.status === 'EMPTY' && recDone?.status === 'PUTAWAY_COMPLETED',
      `inv2=${!!inv2}, tx2=${!!tx2}, loc2=${loc2After?.status}, rec=${recDone?.status}`,
    );

    // ── 4. Dashboard warehouseUtilization.zones[] ──────────────────────────
    const utilRes = await request(http)
      .get('/api/v1/dashboard/warehouse-utilization')
      .set('Authorization', `Bearer ${waAToken}`);
    const zones = utilRes.body?.data?.zones ?? [];
    check(
      'Dashboard: warehouseUtilization.zones[] scoped to WH-A (Z1=100%, Z2=0%)',
      utilRes.status === 200 &&
        zones.length === 2 &&
        zones[0].zone === 'Z1' &&
        zones[0].utilizationRate === 100 &&
        zones[1].zone === 'Z2' &&
        zones[1].utilizationRate === 0,
      JSON.stringify(utilRes.body?.data),
    );

    // ── 5. P1-02 Diff listing, M11 isolation, RBAC & resolve ───────────────
    const listA = await request(http)
      .get('/api/v1/putaway-tasks/diffs?status=PENDING')
      .set('Authorization', `Bearer ${waAToken}`);
    const rowsA: any[] = listA.body?.data ?? [];
    const r10 = rowsA.find((r) => r.taskId === task10.id);
    const r5 = rowsA.find((r) => r.taskId === task5.id);
    check(
      'P1-02: GET /putaway-tasks/diffs derives ledger actualPutawayQty (8 & 0)',
      listA.status === 200 &&
        r10?.expectedQty === 10 &&
        r10?.actualPutawayQty === 8 &&
        r10?.diffQty === -2 &&
        r5?.expectedQty === 5 &&
        r5?.actualPutawayQty === 0 &&
        r5?.diffQty === -5,
      JSON.stringify(rowsA),
    );

    const listB = await request(http)
      .get('/api/v1/putaway-tasks/diffs?status=PENDING')
      .set('Authorization', `Bearer ${waBToken}`);
    const leaked = (listB.body?.data ?? []).some((r: any) => r.taskId === task10.id || r.taskId === task5.id);
    check('P1-02: M11 isolation hides WH-A diffs from WH-B', listB.status === 200 && !leaked);

    const crossResolve = await request(http)
      .post(`/api/v1/putaway-tasks/diffs/${r10.id}/resolve`)
      .set('Authorization', `Bearer ${waBToken}`)
      .send({ resolution: 'cross-warehouse attempt' });
    check('P1-02: M11 blocks WH-B from resolving WH-A diff (403)', crossResolve.status === 403, `status=${crossResolve.status}`);

    const opResolve = await request(http)
      .post(`/api/v1/putaway-tasks/diffs/${r10.id}/resolve`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ resolution: 'operator attempt' });
    check('P1-02: RBAC blocks OPERATOR from resolving diff (403)', opResolve.status === 403, `status=${opResolve.status}`);

    const okResolve = await request(http)
      .post(`/api/v1/putaway-tasks/diffs/${r10.id}/resolve`)
      .set('Authorization', `Bearer ${waAToken}`)
      .send({ resolution: `${TAG} 已核实破损并转客户理赔` });
    check(
      'P1-02: WA-A resolves diff -> RESOLVED + resolvedBy',
      (okResolve.status === 200 || okResolve.status === 201) &&
        okResolve.body?.data?.status === 'RESOLVED' &&
        okResolve.body?.data?.resolvedBy === waAEmail,
      JSON.stringify(okResolve.body),
    );

    const dupResolve = await request(http)
      .post(`/api/v1/putaway-tasks/diffs/${r10.id}/resolve`)
      .set('Authorization', `Bearer ${waAToken}`)
      .send({ resolution: 'duplicate resolve' });
    check('P1-02: duplicate resolve rejected (400)', dupResolve.status === 400, `status=${dupResolve.status}`);

    const auditRow = await prisma.operationLog.findFirst({
      where: { entityType: 'EXCEPTION_CASE', entityId: r10.id, action: 'PUTAWAY_DIFF_RESOLVE' },
    });
    check('P1-02: OperationLog PUTAWAY_DIFF_RESOLVE recorded', Boolean(auditRow));

    console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
    if (fail > 0) process.exitCode = 1;
  } finally {
    await wipe(prisma);
    await app.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
