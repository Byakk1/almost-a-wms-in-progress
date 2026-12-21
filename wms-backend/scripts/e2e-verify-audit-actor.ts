import 'reflect-metadata';
import 'dotenv/config';
import { deleteInventoryTransactionsForTest } from './_test-db-guard';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';
import { InventoryService } from '../src/inventory/inventory.service';

// E2E verification that the audit trail says WHO acted.
//
// Before this suite the operation log and the inventory ledger recorded what
// happened and when, but almost never by whom: of some sixty writers only user
// management, putaway and exception handling named the operator. With one admin
// account that went unnoticed; with several staff it means a shipment, a stock
// adjustment or a payment confirmation cannot be attributed to anyone.
//
// Attribution only exists for a logged-in request, so nothing here calls a
// service to do the work: the whole app is assembled in-process (no port is
// opened), six throwaway users of four roles log in with real passwords, and
// every step is an HTTP request. Each row a step writes must carry the id and
// e-mail of the user who sent that request — not merely "some" operator.
//
// ── Headline assertions ──────────────────────────────────────────────
//   A–G  every audit row and every ledger row on the inbound, outbound, wave,
//        stock-adjust, carton and money paths names the user who made the request.
//   B/C  packing a line and parking an order as an exception leave an audit row
//        at all (they wrote none); so do creating a receipt (A) and receiving or
//        shipping a transit order (F).
//   H    the exception centre takes the operator from the login, and ignores an
//        operator id supplied in the request body.
//   I    six simultaneous requests from two users are each attributed to their
//        own sender.
//   J    work done outside a request is recorded with no operator, not with the
//        last one seen.
//   K    sweep: not one row written through the routes above lacks an operator.
//   L    nothing but the two audit services inserts into either table.

const TAG = 'ACTOR-E2E';
const CUST = `CUST-${TAG}`;
const WH = `WH-${TAG}`;
const SKU = `SKU-${TAG}`;
const LOC = `${TAG}-L1`;
const DOMAIN = 'actor-e2e.invalid';
const CARRIER = `${TAG} carrier`;

type Who = { label: string; id: string; email: string; token: string };
type Stamped = { operatorId: string | null; operatorName: string | null };

async function wipe(prisma: PrismaService, custId: string, whId: string) {
  const ids = async (rows: Promise<Array<{ id: string }>>) => (await rows).map((r) => r.id);
  const receiptIds = await ids(prisma.receivingOrder.findMany({ where: { customerId: custId }, select: { id: true } }));
  const taskIds = await ids(prisma.putawayTask.findMany({ where: { receivingOrderId: { in: receiptIds } }, select: { id: true } }));
  const orderIds = await ids(prisma.outboundOrder.findMany({ where: { customerId: custId }, select: { id: true } }));
  const exIds = await ids(prisma.outboundException.findMany({ where: { outboundOrderId: { in: orderIds } }, select: { id: true } }));
  const waveIds = await ids(prisma.wave.findMany({ where: { warehouseId: whId }, select: { id: true } }));
  const stockIds = await ids(prisma.inventory.findMany({ where: { customerId: custId }, select: { id: true } }));
  const billIds = await ids(prisma.customerBill.findMany({ where: { customerId: custId }, select: { id: true } }));
  const caseIds = await ids(prisma.exceptionCase.findMany({ where: { customerId: custId }, select: { id: true } }));
  const transitIds = await ids(prisma.transitOrder.findMany({ where: { customerId: custId }, select: { id: true } }));
  const boxIds = await ids(prisma.box.findMany({ where: { transitOrder: { customerId: custId } }, select: { id: true } }));
  const cardIds = await ids(prisma.rateCard.findMany({ where: { name: { startsWith: TAG } }, select: { id: true } }));
  const userIds = await ids(prisma.user.findMany({ where: { email: { endsWith: `@${DOMAIN}` } }, select: { id: true } }));

  // OperationLog is append-only (SHA-256 hash chain); never delete rows in E2E wipe().
  await prisma.exceptionCase.deleteMany({ where: { id: { in: caseIds } } });
  await prisma.box.deleteMany({ where: { id: { in: boxIds } } });
  await prisma.transitOrder.deleteMany({ where: { customerId: custId } });
  // Cards cascade their items, zones and customer assignments.
  await prisma.rateCard.deleteMany({ where: { id: { in: cardIds } } });
  // WaveOrder → OutboundOrder is RESTRICT; orders cascade items → allocations and exceptions.
  await prisma.waveOrder.deleteMany({ where: { outboundOrderId: { in: orderIds } } });
  await prisma.wave.deleteMany({ where: { id: { in: waveIds } } });
  await prisma.outboundOrder.deleteMany({ where: { id: { in: orderIds } } });
  await deleteInventoryTransactionsForTest(prisma, { customerId: custId });
  await prisma.inventory.deleteMany({ where: { customerId: custId } });
  await prisma.putawayTask.deleteMany({ where: { id: { in: taskIds } } });
  await prisma.receivingItem.deleteMany({ where: { receivingOrderId: { in: receiptIds } } });
  await prisma.receivingOrder.deleteMany({ where: { id: { in: receiptIds } } });
  await prisma.billItem.deleteMany({ where: { billId: { in: billIds } } });
  await prisma.customerBill.deleteMany({ where: { id: { in: billIds } } });
  await prisma.customerTransaction.deleteMany({ where: { customerId: custId } });
  await prisma.customer.update({ where: { id: custId }, data: { balance: 0 } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.location.updateMany({ where: { code: LOC }, data: { status: 'EMPTY' } });
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  const cust = await prisma.customer.upsert({
    where: { code: CUST }, update: {}, create: { code: CUST, name: 'Audit Actor E2E Customer' },
  });
  const wh = await prisma.warehouse.upsert({
    where: { code: WH }, update: { isActive: false }, create: { isActive: false,  code: WH, name: 'Audit Actor E2E Warehouse' },
  });
  const product = await prisma.product.upsert({
    where: { customerId_sku: { customerId: cust.id, sku: SKU } }, update: { customerId: cust.id },
    create: { sku: SKU, name: 'Audit Actor E2E Product', customerId: cust.id },
  });
  const bin = await prisma.location.upsert({
    where: { warehouseId_code: { warehouseId: wh.id, code: LOC } }, update: { warehouseId: wh.id, status: 'EMPTY' },
    create: { code: LOC, warehouseId: wh.id, zone: 'E2E', status: 'EMPTY' },
  });
  await wipe(prisma, cust.id, wh.id);

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  // Same options as main.ts.
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: false }));
  await app.listen(0, '127.0.0.1');
  const http = request(app.getHttpServer());

  const checks: Array<[string, boolean]> = [];
  const push = (n: string, ok: boolean) => checks.push([n, ok]);

  // ─── Six users, four roles, real logins ──────────────────────────────
  const users = app.get(UsersService);
  const signIn = async (label: string, local: string, role: string): Promise<Who> => {
    const email = `${local}@${DOMAIN}`;
    const made = await users.create(
      { email, name: `Audit Actor E2E ${label}`, role: role as any, warehouseId: wh.id },
      { sub: 'e2e-actor-setup', role: 'SUPER_ADMIN' },
    );
    const login = await http.post('/api/v1/auth/login').send({ email, password: made.tempPassword });
    return { label, id: made.user.id, email, token: login.body?.data?.accessToken ?? '' };
  };
  const cs = await signIn('customer-service user', 'cs', 'CUSTOMER_SERVICE');
  const op = await signIn('operator', 'op', 'OPERATOR');
  const op2 = await signIn('second operator', 'op2', 'OPERATOR');
  const admin = await signIn('warehouse admin', 'admin', 'WAREHOUSE_ADMIN');
  const fin = await signIn('finance user', 'fin', 'FINANCE');
  const fin2 = await signIn('second finance user', 'fin2', 'FINANCE');
  const everyone = [cs, op, op2, admin, fin, fin2];
  push('setup: all six users can log in', everyone.every((u) => u.token.length > 0));

  const send = (u: Who, method: 'post' | 'put', path: string, body: any = {}) =>
    http[method](`/api/v1${path}`).set('Authorization', `Bearer ${u.token}`).send(body);
  const ok = (res: { status: number }) => res.status === 200 || res.status === 201;
  const by = (rows: Stamped[], u: Who, count = 1) =>
    rows.length === count && rows.every((r) => r.operatorId === u.id && r.operatorName === u.email);
  const runStart = new Date();
  const audit = (entityType: string, entityId: string, action: string) =>
    prisma.operationLog.findMany({ where: { entityType, entityId, action, createdAt: { gte: runStart } } });
  const ledger = (refId: string, type: string) =>
    prisma.inventoryTransaction.findMany({ where: { refId, type } });

  /** One request, then: it succeeded and the audit row it wrote names its sender. */
  const step = async (
    name: string, u: Who, method: 'post' | 'put', path: string, body: any,
    entityType: string, entityId: () => string, action: string,
  ) => {
    const res = await send(u, method, path, body);
    const rows = ok(res) ? await audit(entityType, entityId(), action) : [];
    push(`${name} → ${action} row names the ${u.label}`, ok(res) && by(rows, u));
    return res;
  };

  // ─── A. Inbound ──────────────────────────────────────────────────────
  const created = await send(cs, 'post', '/receiving-orders', {
    customerId: cust.id, warehouseId: wh.id, expectedQuantity: 10, items: [{ productId: product.id, expectedQty: 10 }],
  });
  const receiptId: string = created.body?.data?.id ?? '';
  push('A: create receipt → CREATE row names the customer-service user',
    ok(created) && by(await audit('RECEIVING_ORDER', receiptId, 'CREATE'), cs));

  const R = () => receiptId;
  await step('A: arrive', op, 'post', `/receiving-orders/${receiptId}/arrive`, {}, 'RECEIVING_ORDER', R, 'ARRIVE');
  await step('A: start checking', op, 'post', `/receiving-orders/${receiptId}/check`, {}, 'RECEIVING_ORDER', R, 'CHECK');
  await step('A: scan-receive', op, 'post', `/receiving-orders/${receiptId}/receive`, { sku: SKU, qty: 10 }, 'RECEIVING_ORDER', R, 'RECEIVE');
  const completed = await step('A: complete receiving', op, 'post', `/receiving-orders/${receiptId}/complete`, {}, 'RECEIVING_ORDER', R, 'COMPLETE');
  const taskId: string = completed.body?.data?.createdPutawayTasks?.[0]?.id ?? '';
  await step('A: putaway', op2, 'put', `/putaway-tasks/${taskId}/putaway`, { locationId: bin.id, qty: 10 },
    'PUTAWAY_TASK', () => taskId, 'PUTAWAY');
  push('A: putaway → PUTAWAY ledger row names the second operator', by(await ledger(taskId, 'PUTAWAY'), op2));

  const second = await send(cs, 'post', '/receiving-orders',
    { customerId: cust.id, warehouseId: wh.id, expectedQuantity: 1, items: [{ productId: product.id, expectedQty: 1 }] });
  const receipt2: string = second.body?.data?.id ?? '';
  await step('A: mark receipt as exception', cs, 'post', `/receiving-orders/${receipt2}/exception`, { reason: 'E2E damaged carton' },
    'RECEIVING_ORDER', () => receipt2, 'EXCEPTION');
  await step('A: close receipt exception', admin, 'post', `/receiving-orders/${receipt2}/close-exception`, {},
    'RECEIVING_ORDER', () => receipt2, 'CLOSE_EXCEPTION');

  // ─── B. Outbound, start to finish ────────────────────────────────────
  const newOrder = async (qty: number) => {
    const res = await send(cs, 'post', '/outbound-orders', {
      customerId: cust.id, warehouseId: wh.id, carrier: CARRIER, trackingNo: `${TAG}-TRK`,
      items: [{ productId: product.id, requiredQty: qty }],
    });
    return { res, id: (res.body?.data?.id ?? '') as string };
  };
  const O = (id: string) => `/outbound-orders/${id}`;

  const b = await newOrder(2);
  const B = () => b.id;
  push('B: create order → CREATE row names the customer-service user', ok(b.res) && by(await audit('OUTBOUND_ORDER', b.id, 'CREATE'), cs));
  await step('B: allocate', op, 'post', `${O(b.id)}/allocate`, {}, 'OUTBOUND_ORDER', B, 'ALLOCATE');
  push('B: allocate → FREEZE ledger row names the operator', by(await ledger(b.id, 'FREEZE'), op));
  await step('B: start picking', op, 'post', `${O(b.id)}/start-picking`, {}, 'OUTBOUND_ORDER', B, 'START_PICKING');
  await step('B: pick', op, 'post', `${O(b.id)}/pick`, { sku: SKU, qty: 2 }, 'OUTBOUND_ORDER', B, 'PICK');
  await step('B: complete picking', op, 'post', `${O(b.id)}/complete-picking`, {}, 'OUTBOUND_ORDER', B, 'COMPLETE_PICKING');
  await step('B: start packing', op2, 'post', `${O(b.id)}/start-packing`, {}, 'OUTBOUND_ORDER', B, 'START_PACKING');
  await step('B: pack a line', op2, 'post', `${O(b.id)}/pack`, { sku: SKU, qty: 2 }, 'OUTBOUND_ORDER', B, 'PACK');
  const packRow = (await audit('OUTBOUND_ORDER', b.id, 'PACK'))[0];
  const packAfter = packRow?.afterData ? JSON.parse(packRow.afterData) : {};
  push('B: the PACK row says what was packed (SKU, 2 of 2)',
    packAfter.sku === SKU && packAfter.packedQty === 2 && packAfter.requiredQty === 2);
  await step('B: complete packing', op2, 'post', `${O(b.id)}/complete-packing`, { actualWeightKg: 1 }, 'OUTBOUND_ORDER', B, 'COMPLETE_PACKING');
  await step('B: ship', op, 'post', `${O(b.id)}/ship`, {}, 'OUTBOUND_ORDER', B, 'SHIP');
  push('B: ship → OUTBOUND ledger row names the operator', by(await ledger(b.id, 'OUTBOUND'), op));
  await step('B: sign', admin, 'post', `${O(b.id)}/sign`, {}, 'OUTBOUND_ORDER', B, 'SIGN');

  // ─── C. Outbound exception, retry, cancel ────────────────────────────
  const c = await newOrder(1);
  const C = () => c.id;
  await send(op, 'post', `${O(c.id)}/allocate`);
  await step('C: park order as exception', cs, 'post', `${O(c.id)}/exception`, { type: 'DAMAGE', reason: 'E2E crushed box' },
    'OUTBOUND_ORDER', C, 'EXCEPTION');
  const ex = await prisma.outboundException.findFirst({ where: { outboundOrderId: c.id } });
  const exRow = (await audit('OUTBOUND_ORDER', c.id, 'EXCEPTION'))[0];
  const exAfter = exRow?.afterData ? JSON.parse(exRow.afterData) : {};
  push('C: the EXCEPTION row carries the exception number, type and reason',
    !!ex && exAfter.status === 'EXCEPTION' && exAfter.exceptionNo === ex.exceptionNo
    && exAfter.type === 'DAMAGE' && exAfter.reason === 'E2E crushed box');
  push('C: exception → UNFREEZE ledger row names the customer-service user', by(await ledger(c.id, 'UNFREEZE'), cs));
  const resolved = await send(op2, 'post', `/outbound-exceptions/${ex?.id}/resolve`, { action: 'RETRY', resolution: 'E2E repacked' });
  push('C: resolve exception → RESOLVE and EXCEPTION_RETRY rows name the second operator',
    ok(resolved) && by(await audit('OUTBOUND_EXCEPTION', ex?.id ?? '', 'RESOLVE'), op2)
    && by(await audit('OUTBOUND_ORDER', c.id, 'EXCEPTION_RETRY'), op2));
  await step('C: cancel the retried order', admin, 'post', `${O(c.id)}/cancel`, {}, 'OUTBOUND_ORDER', C, 'CANCEL');

  // ─── D. Cancel an allocated order ────────────────────────────────────
  const d = await newOrder(1);
  await send(op, 'post', `${O(d.id)}/allocate`);
  await step('D: cancel', admin, 'post', `${O(d.id)}/cancel`, {}, 'OUTBOUND_ORDER', () => d.id, 'CANCEL');
  push('D: cancel → UNFREEZE ledger row names the warehouse admin', by(await ledger(d.id, 'UNFREEZE'), admin));

  // ─── E. Waves ────────────────────────────────────────────────────────
  const e = await newOrder(1);
  await send(op, 'post', `${O(e.id)}/allocate`);
  const wave1 = await send(op2, 'post', '/waves', { warehouseId: wh.id, orderIds: [e.id] });
  const wave1Id: string = wave1.body?.data?.id ?? '';
  push('E: create wave → CREATE and WAVE_ASSIGN rows name the second operator',
    ok(wave1) && by(await audit('WAVE', wave1Id, 'CREATE'), op2) && by(await audit('OUTBOUND_ORDER', e.id, 'WAVE_ASSIGN'), op2));
  const waveCancel = await send(admin, 'post', `/waves/${wave1Id}/cancel`);
  push('E: cancel wave → CANCEL and WAVE_UNASSIGN rows name the warehouse admin',
    ok(waveCancel) && by(await audit('WAVE', wave1Id, 'CANCEL'), admin) && by(await audit('OUTBOUND_ORDER', e.id, 'WAVE_UNASSIGN'), admin));
  const wave2 = await send(op, 'post', '/waves', { warehouseId: wh.id, orderIds: [e.id] });
  const wave2Id: string = wave2.body?.data?.id ?? '';
  const released = await send(op2, 'post', `/waves/${wave2Id}/release`);
  push('E: release wave → RELEASE and START_PICKING rows name the second operator',
    ok(released) && by(await audit('WAVE', wave2Id, 'RELEASE'), op2) && by(await audit('OUTBOUND_ORDER', e.id, 'START_PICKING'), op2));

  // ─── F. Manual stock adjustment, cartons ─────────────────────────────
  const stock = await prisma.inventory.findFirstOrThrow({ where: { customerId: cust.id, locationId: bin.id } });
  await step('F: adjust stock', admin, 'post', '/inventory/adjust', { sku: SKU, locationCode: LOC, deltaQty: 1, reasonCode: 'CYCLE_COUNT', reason: 'E2E recount' },
    'INVENTORY', () => stock.id, 'ADJUST');
  push('F: adjust → ADJUST ledger row names the warehouse admin',
    by(await prisma.inventoryTransaction.findMany({ where: { customerId: cust.id, type: 'ADJUST' } }), admin));

  // Fixture: transit orders have no create route.
  const transit = await prisma.transitOrder.create({
    data: {
      orderNo: `TR-${TAG}-${Date.now()}`, customerId: cust.id, warehouseId: wh.id, status: 'PENDING',
      items: { create: [{ productId: product.id, expectedQty: 4 }] },
    },
  });
  // Receiving and shipping a transit order wrote no audit row at all.
  const T = () => transit.id;
  await step('F: receive transit order', op, 'put', `/transit-orders/${transit.id}/receive`,
    { items: [{ productId: product.id, qty: 3 }] }, 'TRANSIT_ORDER', T, 'RECEIVE');
  const trRecv = (await audit('TRANSIT_ORDER', transit.id, 'RECEIVE'))[0];
  const trRecvAfter = trRecv?.afterData ? JSON.parse(trRecv.afterData) : {};
  push('F: the RECEIVE row says what was counted (3 of 4) and the new status',
    trRecvAfter.status === 'RECEIVED' && trRecvAfter.items?.[0]?.sku === SKU
    && trRecvAfter.items?.[0]?.qty === 3 && trRecvAfter.items?.[0]?.actualQty === 3 && trRecvAfter.items?.[0]?.expectedQty === 4);
  await step('F: ship transit order', op2, 'put', `/transit-orders/${transit.id}/ship`,
    { trackingNo: `${TAG}-TRTRK` }, 'TRANSIT_ORDER', T, 'SHIP');
  const trShip = (await audit('TRANSIT_ORDER', transit.id, 'SHIP'))[0];
  const trShipAfter = trShip?.afterData ? JSON.parse(trShip.afterData) : {};
  push('F: the SHIP row carries the tracking number',
    trShipAfter.status === 'SHIPPED' && trShipAfter.trackingNo === `${TAG}-TRTRK`);
  const refusedShip = await send(op, 'put', `/transit-orders/${transit.id}/ship`, { trackingNo: 'again' });
  push('F: a refused transit action writes no audit row',
    refusedShip.status === 409 && (await audit('TRANSIT_ORDER', transit.id, 'SHIP')).length === 1);
  const boxed = await send(op, 'post', '/boxes', { transitOrderId: transit.id, count: 1 });
  const box: { id: string; boxNo: string } = boxed.body?.data?.[0] ?? { id: '', boxNo: '' };
  push('F: create carton → CREATE row names the operator', ok(boxed) && by(await audit('BOX', box.id, 'CREATE'), op));
  await step('F: measure carton', op2, 'put', `/boxes/${box.boxNo}/measure`, { length: 10, width: 10, height: 10, actualWeight: 1 },
    'BOX', () => box.id, 'MEASURE');
  await step('F: sign carton out', admin, 'post', '/boxes/sign-out', { boxNos: [box.boxNo], trackingNo: `${TAG}-BOXTRK` },
    'BOX', () => box.id, 'SIGN_OUT');

  // ─── G. Money ────────────────────────────────────────────────────────
  await step('G: top up the account', fin, 'post', '/customer-transactions', { customerId: cust.id, type: 'topup', amount: 100 },
    'CUSTOMER', () => cust.id, 'ACCOUNT_TRANSACTION');
  // 2020: a month in which the fixture customer has no activity to price.
  const generated = await send(cs, 'post', '/bills/generate', { customerId: cust.id, period: '2020-01' });
  const billId: string = generated.body?.data?.id ?? '';
  push('G: generate bill → GENERATE row names the customer-service user',
    ok(generated) && by(await audit('CustomerBill', billId, 'GENERATE'), cs));
  await step('G: mark bill paid', fin, 'post', `/bills/${billId}/mark-paid`, {}, 'CustomerBill', () => billId, 'MARK_PAID');
  // Fixture: a provisional bill, so that finalize has something to close.
  const provisional = await prisma.customerBill.create({
    data: { billNo: `BILL-${TAG}-P`, customerId: cust.id, period: '2020-02', amount: 0, status: 'unpaid', isProvisional: true },
  });
  await step('G: finalize bill', fin2, 'post', `/bills/${provisional.id}/finalize`, {}, 'CustomerBill', () => provisional.id, 'FINALIZE');

  // A DRAFT card prices nothing, so creating one here cannot touch any bill.
  const card = await send(fin, 'post', '/rate-cards', {
    name: `${TAG} draft card`, type: 'FULFILLMENT', effectiveAt: new Date(Date.UTC(2020, 0, 1)).toISOString(),
    items: [{ itemCode: 'OUTBOUND_HANDLING', tierBasis: 'WEIGHT_KG', rangeStart: 0, chargeUnit: 'PER_ORDER', unitPrice: 7 }],
  });
  const cardId: string = card.body?.data?.id ?? '';
  const cardRows = await prisma.operationLog.findMany({ where: { entityId: cardId } });
  push('G: create rate card → its audit row names the finance user', ok(card) && by(cardRows, fin));
  const archived = await send(fin2, 'put', `/rate-cards/${cardId}/archive`);
  const cardRows2 = await prisma.operationLog.findMany({ where: { entityId: cardId, NOT: { id: { in: cardRows.map((r) => r.id) } } } });
  push('G: archive rate card → its audit row names the second finance user', ok(archived) && by(cardRows2, fin2));

  // ─── H. Exception centre: the login decides who, not the body ────────
  const IMPOSTOR = 'someone-else';
  const case1 = await send(op, 'post', '/exceptions', {
    entityType: 'OUTBOUND_ORDER', entityId: b.id, type: 'OTHER', title: 'E2E case one',
    customerId: cust.id, createdBy: IMPOSTOR,
  });
  const case1Id: string = case1.body?.data?.id ?? '';
  push('H: open case → CREATE row names the operator', ok(case1) && by(await audit('EXCEPTION_CASE', case1Id, 'CREATE'), op));
  push('H: the case records the logged-in reporter, not the name in the body', case1.body?.data?.createdBy === op.email);
  await step('H: start case (body names someone else)', op, 'post', `/exceptions/${case1Id}/start`, { operatorId: IMPOSTOR },
    'EXCEPTION_CASE', () => case1Id, 'START_PROCESSING');
  const caseResolved = await step('H: resolve case (body names someone else)', op2, 'post', `/exceptions/${case1Id}/resolve`,
    { resolution: 'E2E fixed', resolvedBy: IMPOSTOR }, 'EXCEPTION_CASE', () => case1Id, 'RESOLVE');
  push('H: the case records the logged-in resolver, not the name in the body', caseResolved.body?.data?.resolvedBy === op2.email);
  await step('H: close case (body names someone else)', admin, 'post', `/exceptions/${case1Id}/close`, { operatorId: IMPOSTOR },
    'EXCEPTION_CASE', () => case1Id, 'CLOSE');
  const case2 = await send(op, 'post', '/exceptions', {
    entityType: 'OUTBOUND_ORDER', entityId: b.id, type: 'OTHER', title: 'E2E case two', customerId: cust.id,
  });
  const case2Id: string = case2.body?.data?.id ?? '';
  await step('H: cancel case (body names someone else)', admin, 'post', `/exceptions/${case2Id}/cancel`, { operatorId: IMPOSTOR },
    'EXCEPTION_CASE', () => case2Id, 'CANCEL');
  push('H: no row anywhere carries the id supplied in a body',
    (await prisma.operationLog.count({ where: { operatorId: IMPOSTOR } })) === 0);

  // ─── I. Simultaneous requests from two users ─────────────────────────
  // The amount marks the sender: 11 from finance, 13 from the second finance user.
  const burst = await Promise.all([
    ...[1, 2, 3].map(() => send(fin, 'post', '/customer-transactions', { customerId: cust.id, type: 'topup', amount: 11 })),
    ...[1, 2, 3].map(() => send(fin2, 'post', '/customer-transactions', { customerId: cust.id, type: 'topup', amount: 13 })),
  ]);
  const movements = (await audit('CUSTOMER', cust.id, 'ACCOUNT_TRANSACTION'))
    .map((r) => ({ ...r, amount: JSON.parse(r.afterData ?? '{}').amount as number }));
  push('I: all six simultaneous top-ups succeed', burst.every(ok));
  push('I: the three top-ups of 11 name the finance user', by(movements.filter((m) => m.amount === 11), fin, 3));
  push('I: the three top-ups of 13 name the second finance user', by(movements.filter((m) => m.amount === 13), fin2, 3));

  // ─── J. Outside a request ────────────────────────────────────────────
  // A script or job has no logged-in user. Its rows must say so, not inherit
  // the operator of the request that happened to run last.
  await app.get(InventoryService).adjust({ sku: SKU, locationCode: LOC, deltaQty: -1, reasonCode: 'CYCLE_COUNT', reason: 'E2E outside a request' });
  const outside = await prisma.inventoryTransaction.findMany({
    where: { customerId: cust.id, type: 'ADJUST', reason: { contains: 'E2E outside a request' } },
  });
  push('J: a direct service call writes its ledger row with no operator',
    outside.length === 1 && outside[0].operatorId === null && outside[0].operatorName === null);

  // ─── K. Sweep ────────────────────────────────────────────────────────
  const known = new Set(everyone.map((u) => u.id));
  const entityIds = [
    receiptId, receipt2, taskId, b.id, c.id, d.id, e.id, ex?.id ?? '', wave1Id, wave2Id,
    stock.id, transit.id, box.id, billId, provisional.id, cardId, case1Id, case2Id, cust.id,
  ];
  // Section J wrote one audit row on purpose with no operator; it is not a route row.
  const routeAudit = (await prisma.operationLog.findMany({ where: { entityId: { in: entityIds }, createdAt: { gte: runStart } } }))
    .filter((r) => !(r.description ?? '').includes('E2E outside a request'));
  push(`K: none of the ${routeAudit.length} audit rows written through the routes lacks an operator`,
    routeAudit.length >= 40 && routeAudit.every((r) => !!r.operatorId && !!r.operatorName));
  push('K: every operator on those rows is one of the six users',
    routeAudit.every((r) => known.has(r.operatorId ?? '')));
  const allLedger = await prisma.inventoryTransaction.findMany({
    where: { customerId: cust.id, NOT: { reason: { contains: 'E2E outside a request' } } },
  });
  push(`K: none of the ${allLedger.length} ledger rows written through the routes lacks an operator`,
    allLedger.length >= 8 && allLedger.every((r) => !!r.operatorId && known.has(r.operatorId) && !!r.operatorName));

  // ─── L. One way in ───────────────────────────────────────────────────
  // The checks above cover the routes this suite drives. What makes the rule hold
  // for the rest is that both tables have a single writer; this fails if a
  // service starts inserting into either of them directly.
  const SINKS = ['operation-log.service.ts', 'inventory-transaction.service.ts'];
  const direct = /\b(operationLog|inventoryTransaction)\s*\.\s*(create|createMany|createManyAndReturn|upsert)\b/;
  const strays: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts') && !SINKS.includes(entry.name) && direct.test(fs.readFileSync(full, 'utf8'))) {
        strays.push(entry.name);
      }
    }
  };
  walk(path.join(__dirname, '..', 'src'));
  push(`L: only the two audit services insert audit or ledger rows${strays.length ? ` (also: ${strays.join(', ')})` : ''}`,
    strays.length === 0);

  await app.close();

  let allOk = true;
  for (const [name, passed] of checks) {
    console.log(`CROSS-CHECK ${name} -> ${passed ? 'PASS' : 'FAIL'}`);
    if (!passed) allOk = false;
  }

  await wipe(prisma, cust.id, wh.id);
  await prisma.$disconnect();
  console.log(`\n${allOk ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'} (${checks.length} checks)`);
  process.exit(allOk ? 0 : 1);
}

main().catch(async (e) => {
  console.error('VERIFY ERROR:', e?.message ?? e);
  process.exit(1);
});
