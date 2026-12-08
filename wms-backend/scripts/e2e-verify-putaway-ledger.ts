import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { PutawayTasksService } from '../src/putaway-tasks/putaway-tasks.service';
import { PutawayRulesService } from '../src/putaway-rules/putaway-rules.service';
import { ReceivingOrdersService } from '../src/receiving-orders/receiving-orders.service';
import { UsersService } from '../src/users/users.service';
import { OperationLogService } from '../src/common/operation-log.service';
import { InventoryTransactionService } from '../src/common/inventory-transaction.service';

// E2E verification of putaway: the step where received goods become stock.
//
// Until this suite no backend test called putaway() at all — the other suites
// create Inventory rows directly — so nothing noticed that it wrote whatever
// quantity the request carried (more than was received, negative, not a number),
// left no inventory-ledger row, no audit row, and let two simultaneous
// submissions of one task both add stock.
//
// Every task here comes from the REAL chain: create → startChecking → receive →
// complete, which is the only thing that creates PutawayTask rows. Runs on its
// own fixture (customer CUST-PUTLEDGER-E2E, warehouses WH-PUTLEDGER-E2E[-B]).
//
// ── Headline assertions ──────────────────────────────────────────────
//   S1/S2  each putaway writes exactly one PUTAWAY ledger row, in step with the
//          stock: Σ ledger quantity at a bin == the bin's stock.
//   S3     the quantity must be the task's quantity; anything else is a 400 that
//          changes nothing.
//   S4     five simultaneous submissions of one task add its stock once.
//   S6     a reservation that commits while a putaway is in flight is not undone
//          by it.
//   S7     the same rules hold through the real route: logged in as a throwaway
//          OPERATOR, the request is validated and the ledger names that user.

const CUST = 'CUST-PUTLEDGER-E2E';
const WH = 'WH-PUTLEDGER-E2E';
const WH_B = 'WH-PUTLEDGER-E2E-B';
const SKU = 'SKU-PUTLEDGER-E2E';
const LOCS = { L1: 'PUTLEDGER-E2E-L1', L2: 'PUTLEDGER-E2E-L2', LB: 'PUTLEDGER-E2E-LB' };
const OP_EMAIL = 'operator@putledger-e2e.invalid';
const ACTOR = { sub: 'e2e-putledger-operator', role: 'OPERATOR' };
const N = 5;

async function wipe(prisma: PrismaService, custId: string) {
  const receipts = await prisma.receivingOrder.findMany({ where: { customerId: custId }, select: { id: true } });
  const receiptIds = receipts.map((r) => r.id);
  const tasks = await prisma.putawayTask.findMany({ where: { receivingOrderId: { in: receiptIds } }, select: { id: true } });
  const users = await prisma.user.findMany({ where: { email: OP_EMAIL }, select: { id: true } });
  await prisma.operationLog.deleteMany({
    where: {
      OR: [
        { entityType: 'RECEIVING_ORDER', entityId: { in: receiptIds } },
        { entityType: 'PUTAWAY_TASK', entityId: { in: tasks.map((t) => t.id) } },
        { entityType: 'USER', entityId: { in: users.map((u) => u.id) } },
      ],
    },
  });
  await prisma.user.deleteMany({ where: { email: OP_EMAIL } });
  await prisma.inventoryTransaction.deleteMany({ where: { customerId: custId } });
  await prisma.inventory.deleteMany({ where: { customerId: custId } });
  await prisma.putawayTask.deleteMany({ where: { receivingOrderId: { in: receiptIds } } });
  await prisma.receivingItem.deleteMany({ where: { receivingOrderId: { in: receiptIds } } });
  await prisma.receivingOrder.deleteMany({ where: { id: { in: receiptIds } } });
  await prisma.location.updateMany({ where: { code: { in: Object.values(LOCS) } }, data: { status: 'EMPTY' } });
}

async function expectStatus(fn: () => Promise<any>): Promise<number | null> {
  try { await fn(); return null; } catch (e: any) { return e?.status ?? -1; }
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  const cust = await prisma.customer.upsert({
    where: { code: CUST }, update: {},
    create: { code: CUST, name: 'Putaway Ledger E2E Customer' },
  });
  const wh = await prisma.warehouse.upsert({
    where: { code: WH }, update: {}, create: { code: WH, name: 'Putaway Ledger E2E Warehouse' },
  });
  const whB = await prisma.warehouse.upsert({
    where: { code: WH_B }, update: {}, create: { code: WH_B, name: 'Putaway Ledger E2E Warehouse B' },
  });
  const product = await prisma.product.upsert({
    where: { sku: SKU }, update: { customerId: cust.id },
    create: { sku: SKU, name: 'Putaway Ledger E2E Product', customerId: cust.id },
  });
  const loc = async (code: string, warehouseId: string) => prisma.location.upsert({
    where: { code }, update: { warehouseId, status: 'EMPTY' },
    create: { code, warehouseId, zone: 'E2E', status: 'EMPTY' },
  });
  const L1 = await loc(LOCS.L1, wh.id);
  const L2 = await loc(LOCS.L2, wh.id);
  const LB = await loc(LOCS.LB, whB.id);
  await wipe(prisma, cust.id);

  const opLog = new OperationLogService(prisma);
  const invTx = new InventoryTransactionService(prisma);
  const receiving = new ReceivingOrdersService(prisma, opLog);
  const tasks = new PutawayTasksService(prisma, new PutawayRulesService(prisma), invTx, opLog);
  const putaway = (id: string, body: { locationId: string; qty: any }) => tasks.putaway(id, body, ACTOR);

  const checks: Array<[string, boolean]> = [];
  const push = (n: string, ok: boolean) => checks.push([n, ok]);

  /** A PENDING putaway task for `qty` units, produced by the real receiving chain. */
  const mkTask = async (qty: number) => {
    const order = await receiving.create({
      customerId: cust.id, warehouseId: wh.id, expectedQuantity: qty,
      items: [{ productId: product.id, expectedQty: qty }],
    });
    await receiving.startChecking(order!.id);
    await receiving.receive(order!.id, { sku: SKU, qty });
    const done: any = await receiving.complete(order!.id);
    return { ...done.createdPutawayTasks[0], receivingNo: done.receivingOrder.receivingNo } as
      { id: string; taskNo: string; qty: number; receivingNo: string };
  };
  const stockAt = async (locationId: string) => {
    const rows = await prisma.inventory.findMany({ where: { customerId: cust.id, locationId } });
    return {
      rows: rows.length,
      available: rows.reduce((s, r) => s + r.availableQty, 0),
      total: rows.reduce((s, r) => s + r.totalQty, 0),
    };
  };
  const ledgerFor = (taskId: string) =>
    prisma.inventoryTransaction.findMany({ where: { refType: 'PUTAWAY_TASK', refId: taskId } });
  const statusOf = async (taskId: string) =>
    (await prisma.putawayTask.findUniqueOrThrow({ where: { id: taskId } })).status;

  // ─── S1. First putaway into an empty bin ─────────────────────────────
  const t1 = await mkTask(5);
  await putaway(t1.id, { locationId: L1.id, qty: 5 });
  const t1After = await prisma.putawayTask.findUniqueOrThrow({ where: { id: t1.id } });
  push('S1: task is COMPLETED at the chosen bin, quantity as received',
    t1After.status === 'COMPLETED' && t1After.locationId === L1.id && t1After.qty === 5);
  const s1 = await stockAt(L1.id);
  push('S1: the bin holds 5 available / 5 total', s1.available === 5 && s1.total === 5);
  push('S1: the bin is marked OCCUPIED',
    (await prisma.location.findUniqueOrThrow({ where: { id: L1.id } })).status === 'OCCUPIED');

  const l1 = await ledgerFor(t1.id);
  push('S1: exactly one ledger row for the task', l1.length === 1);
  push('S1: ledger row is PUTAWAY 0 → +5 → 5',
    l1[0]?.type === 'PUTAWAY' && l1[0]?.qtyBefore === 0 && l1[0]?.qtyChange === 5 && l1[0]?.qtyAfter === 5);
  push('S1: ledger row names the warehouse, customer, product and bin',
    l1[0]?.warehouseId === wh.id && l1[0]?.customerId === cust.id
    && l1[0]?.productId === product.id && l1[0]?.locationId === L1.id);
  push('S1: ledger row points back at the task and names the receipt',
    l1[0]?.refNo === t1.taskNo && !!l1[0]?.reason?.includes(t1.receivingNo));
  push('S1: ledger row records who shelved it', l1[0]?.operatorId === ACTOR.sub);

  const a1 = await prisma.operationLog.findMany({ where: { entityType: 'PUTAWAY_TASK', entityId: t1.id } });
  push('S1: one audit row, action PUTAWAY, with the operator',
    a1.length === 1 && a1[0].action === 'PUTAWAY' && a1[0].operatorId === ACTOR.sub);

  // ─── S2. Second receipt into the same bin ────────────────────────────
  const t2 = await mkTask(3);
  await putaway(t2.id, { locationId: LOCS.L1, qty: 3 }); // by code: the endpoint accepts either
  const s2 = await stockAt(L1.id);
  push('S2: stock adds up in the existing row (8 / 8, still one row)',
    s2.rows === 1 && s2.available === 8 && s2.total === 8);
  const l2 = await ledgerFor(t2.id);
  push('S2: ledger row continues from the bin\'s stock, 5 → +3 → 8',
    l2.length === 1 && l2[0].qtyBefore === 5 && l2[0].qtyChange === 3 && l2[0].qtyAfter === 8);

  // ─── S3. The quantity must be the task's quantity ────────────────────
  const refused: Array<[string, any]> = [
    ['more than the task', 6], ['less than the task', 4], ['zero', 0],
    ['negative', -5], ['fractional', 2.5], ['not a number', 'abc'],
  ];
  const refusedIds: string[] = [];
  for (const [label, qty] of refused) {
    const t = await mkTask(5);
    refusedIds.push(t.id);
    push(`S3: quantity ${label} → 400`, (await expectStatus(() => putaway(t.id, { locationId: L2.id, qty }))) === 400);
    push(`S3: quantity ${label} leaves the task PENDING`, (await statusOf(t.id)) === 'PENDING');
  }
  const s3 = await stockAt(L2.id);
  push('S3: nothing reached the bin from the refused requests',
    s3.rows === 0 && (await prisma.location.findUniqueOrThrow({ where: { id: L2.id } })).status === 'EMPTY');
  push('S3: the refused requests wrote no ledger row',
    (await prisma.inventoryTransaction.count({ where: { refId: { in: refusedIds } } })) === 0);

  // Refusals that already existed keep working.
  const t3 = refusedIds[0];
  push('S3: unknown task → 404', (await expectStatus(() => putaway('no-such-task', { locationId: L2.id, qty: 5 }))) === 404);
  push('S3: unknown bin → 404', (await expectStatus(() => putaway(t3, { locationId: 'no-such-bin', qty: 5 }))) === 404);
  push('S3: bin in another warehouse → 400', (await expectStatus(() => putaway(t3, { locationId: LB.id, qty: 5 }))) === 400);
  // Prisma drops `undefined` from a filter, so a missing bin would otherwise match
  // whichever Location row comes first.
  let noBin = '';
  try { await putaway(t3, { locationId: undefined as any, qty: 5 }); } catch (e: any) { noBin = `${e?.status} ${e?.message}`; }
  push('S3: missing bin → 400 saying so, not a lookup of some other bin', noBin.startsWith('400') && noBin.includes('库位不能为空'));
  push('S3: a completed task cannot be shelved again → 409 (STALE_STATE)',
    (await expectStatus(() => putaway(t1.id, { locationId: L1.id, qty: 5 }))) === 409);

  // ─── S4. One task submitted five times at once ───────────────────────
  const t4 = await mkTask(4);
  const s4 = await Promise.allSettled(Array.from({ length: N }, () => putaway(t4.id, { locationId: L2.id, qty: 4 })));
  push('S4: exactly one of the simultaneous submissions succeeds', s4.filter((r) => r.status === 'fulfilled').length === 1);
  const s4Stock = await stockAt(L2.id);
  push('S4: the task\'s 4 units arrived once', s4Stock.available === 4 && s4Stock.total === 4);
  push('S4: one ledger row and one audit row for the task',
    (await ledgerFor(t4.id)).length === 1
    && (await prisma.operationLog.count({ where: { entityType: 'PUTAWAY_TASK', entityId: t4.id } })) === 1);

  // ─── S5. Different tasks shelved into one bin at once ────────────────
  // A guard, not new behaviour: this already held, because every putaway updates
  // the bin's Location row before it reads the stock, which queues them per bin.
  const batch: Array<{ id: string }> = [];
  for (let i = 0; i < N; i++) batch.push(await mkTask(2));
  const s5 = await Promise.allSettled(batch.map((t) => putaway(t.id, { locationId: L1.id, qty: 2 })));
  push(`S5: all ${N} simultaneous putaways succeed`, s5.filter((r) => r.status === 'fulfilled').length === N);
  const s5Stock = await stockAt(L1.id);
  push(`S5: the bin holds 8 + ${N * 2} — no putaway overwrote another`,
    s5Stock.available === 8 + N * 2 && s5Stock.total === 8 + N * 2);

  // ─── S6. Another change to the bin's stock commits mid-putaway ───────
  // The interleaving is forced: `other` reserves 3 units (as an allocation does)
  // and holds the row lock; the putaway reads the committed stock, then waits on
  // that lock to write. A total computed from its earlier read would undo the
  // reservation the moment it is released.
  const t6 = await mkTask(2);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const other = prisma.$transaction(async (tx) => {
    await tx.inventory.updateMany({
      where: { customerId: cust.id, locationId: L1.id },
      data: { availableQty: { decrement: 3 }, frozenQty: { increment: 3 } },
    });
    await gate;
  }, { timeout: 15000 });
  await sleep(500);
  const inFlight = putaway(t6.id, { locationId: L1.id, qty: 2 });
  await sleep(1200);
  release();
  await other;
  await inFlight;
  const s6 = await stockAt(L1.id);
  push('S6: the reservation and the putaway both count (available −3 +2, total +2)',
    s6.available === s5Stock.available - 3 + 2 && s6.total === s5Stock.total + 2);
  const l6 = await ledgerFor(t6.id);
  push('S6: the ledger row shows the stock the putaway actually landed on',
    l6.length === 1 && l6[0].qtyBefore === s5Stock.available - 3 && l6[0].qtyAfter === s5Stock.available - 1);

  // ─── S7. Through the real route ──────────────────────────────────────
  // Everything above calls the service, which skips the JWT guard, the
  // ValidationPipe and the controller. Here the whole app is assembled in-process
  // (no port is opened) and a throwaway OPERATOR logs in with a real password.
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  // Same options as main.ts.
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: false }));
  await app.init();
  const http = request(app.getHttpServer());

  const operator = await app.get(UsersService).create(
    { email: OP_EMAIL, name: 'Putaway Ledger E2E Operator', role: 'OPERATOR', warehouseId: wh.id },
    { sub: 'e2e-putledger-admin', role: 'SUPER_ADMIN' },
  );
  const login = await http.post('/api/v1/auth/login').send({ email: OP_EMAIL, password: operator.tempPassword });
  const token: string = login.body?.data?.accessToken ?? '';
  const t7 = await mkTask(3);
  const route = `/api/v1/putaway-tasks/${t7.id}/putaway`;
  const send = (body: any) => http.put(route).set('Authorization', `Bearer ${token}`).send(body);
  const messages = (res: { body: any }): string[] => ([] as string[]).concat(res.body?.message ?? []);

  push('S7: the operator can log in', login.status === 201 && token.length > 0);
  push('S7: without a token → 401', (await http.put(route).send({ locationId: L2.id, qty: 3 })).status === 401);
  const r1 = await send({ locationId: L2.id, qty: 'abc' });
  push('S7: malformed quantity → 400 from request validation',
    r1.status === 400 && messages(r1).includes('上架数量必须为整数'));
  const r2 = await send({ qty: 3 });
  push('S7: missing bin → 400 from request validation',
    r2.status === 400 && messages(r2).includes('库位不能为空（locationId）'));
  const r3 = await send({ locationId: L2.id, qty: 2 });
  push('S7: wrong quantity → 400 naming the task quantity',
    r3.status === 400 && messages(r3).some((m) => m.includes('任务数量 3')));
  push('S7: the refused requests left the task PENDING', (await statusOf(t7.id)) === 'PENDING');
  const r4 = await send({ locationId: L2.id, qty: 3 });
  push('S7: the correct request → 200, task COMPLETED', r4.status === 200 && r4.body?.data?.status === 'COMPLETED');
  const l7 = await ledgerFor(t7.id);
  const a7 = await prisma.operationLog.findMany({ where: { entityType: 'PUTAWAY_TASK', entityId: t7.id } });
  push('S7: ledger row and audit row carry the logged-in operator\'s id',
    l7.length === 1 && l7[0].operatorId === operator.user.id
    && a7.length === 1 && a7[0].operatorId === operator.user.id);
  await app.close();

  // ─── The ledger explains the stock ───────────────────────────────────
  for (const [name, l] of [['L1', L1], ['L2', L2]] as const) {
    const sum = await prisma.inventoryTransaction.aggregate({
      _sum: { qtyChange: true }, where: { customerId: cust.id, locationId: l.id, type: 'PUTAWAY' },
    });
    push(`ledger: Σ PUTAWAY quantity at ${name} == the bin's stock`, (sum._sum.qtyChange ?? 0) === (await stockAt(l.id)).total);
  }

  let allOk = true;
  for (const [name, ok] of checks) {
    console.log(`CROSS-CHECK ${name} -> ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) allOk = false;
  }

  await wipe(prisma, cust.id);
  await prisma.$disconnect();
  console.log(`\n${allOk ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'} (${checks.length} checks)`);
  process.exit(allOk ? 0 : 1);
}

main().catch(async (e) => {
  console.error('VERIFY ERROR:', e?.message ?? e);
  process.exit(1);
});
