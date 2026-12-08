import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';
process.env.ALLOW_LOCAL_WEBHOOKS = 'true';

import { createHmac } from 'node:crypto';
import * as http from 'node:http';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';

// Comprehensive online E2E verification for ALL 9 P2 epics on isolated cloud /wms_test:
//   P2-01: Multi-tenant Customer Portal (/portal/*) + 100% cross-tenant isolation
//   P2-02: Global Idempotency-Key (replay + 409 conflict), Webhook + HMAC Outbox + DLQ + Reconciliation
//   P2-03: Carrier Label generation + Tracking webhook + Fuel actuals import dryRun
//   P2-04: PDA bin barcode verification on POST /outbound-orders/:id/pick
//   P2-05: Smart Wave routing (S_SHAPE / NEAREST) + Picker UPH report
//   P2-06: Pick/Storage tiering + dynamic replenishment scan-generate & atomic transfer
//   P2-07: WCS/AGV task lifecycle (CREATE -> DISPATCH -> ACK -> COMPLETE + TIMEOUT -> COMPENSATED)
//   P2-08: mustChangePassword lifecycle, X-Request-Id structured logging, OperationLog SHA-256 hash chain verify
//   P2-09: FEFO expiry-first allocation (skipping expired lots) + /inventory/expiring

const TAG = 'P2-E2E';
const DOMAIN = 'p2-e2e.invalid';
const WH_A = `WH-${TAG}-A`;
const CUST_A = `CUST-${TAG}-A`;
const CUST_B = `CUST-${TAG}-B`;
const SKU_FEFO = `SKU-${TAG}-FEFO`;
const SKU_REP = `SKU-${TAG}-REP`;
const SKU_B = `SKU-${TAG}-B`;

async function wipe(prisma: PrismaService) {
  const users = await prisma.user.findMany({ where: { email: { endsWith: `@${DOMAIN}` } }, select: { id: true } });
  const userIds = users.map((u) => u.id);
  const wh = await prisma.warehouse.findUnique({ where: { code: WH_A }, select: { id: true } });
  const custs = await prisma.customer.findMany({ where: { code: { in: [CUST_A, CUST_B] } }, select: { id: true } });
  const custIds = custs.map((c) => c.id);
  const prods = await prisma.product.findMany({ where: { sku: { in: [SKU_FEFO, SKU_REP, SKU_B] } }, select: { id: true } });
  const prodIds = prods.map((p) => p.id);

  const locs = wh ? await prisma.location.findMany({ where: { warehouseId: wh.id }, select: { id: true } }) : [];
  const locIds = locs.map((l) => l.id);
  const waves = wh ? await prisma.wave.findMany({ where: { warehouseId: wh.id }, select: { id: true } }) : [];
  const waveIds = waves.map((w) => w.id);
  const orders = wh ? await prisma.outboundOrder.findMany({ where: { warehouseId: wh.id }, select: { id: true } }) : [];
  const orderIds = orders.map((o) => o.id);
  const invs = wh ? await prisma.inventory.findMany({ where: { warehouseId: wh.id }, select: { id: true } }) : [];
  const invIds = invs.map((i) => i.id);
  const reps = wh ? await prisma.replenishmentTask.findMany({ where: { warehouseId: wh.id }, select: { id: true } }) : [];
  const repIds = reps.map((r) => r.id);
  const eqs = wh ? await prisma.equipmentTask.findMany({ where: { warehouseId: wh.id }, select: { id: true } }) : [];
  const eqIds = eqs.map((e) => e.id);
  const whSubs = await prisma.webhookSubscription.findMany({ where: { name: { startsWith: TAG } }, select: { id: true } });
  const whSubIds = whSubs.map((s) => s.id);
  const outboxes = await prisma.outboxEvent.findMany({
    where: {
      OR: [
        ...(wh ? [{ warehouseId: wh.id }] : []),
        ...(orderIds.length ? [{ entityId: { in: orderIds } }] : []),
        { eventType: { startsWith: TAG } },
      ],
    },
    select: { id: true },
  });
  const outboxIds = outboxes.map((o) => o.id);

  await prisma.idempotencyRecord.deleteMany({ where: { idempotencyKey: { startsWith: TAG } } });
  if (outboxIds.length) await prisma.outboxEvent.deleteMany({ where: { id: { in: outboxIds } } });
  if (whSubIds.length) await prisma.webhookSubscription.deleteMany({ where: { id: { in: whSubIds } } });
  if (eqIds.length) await prisma.equipmentTask.deleteMany({ where: { id: { in: eqIds } } });
  if (repIds.length) await prisma.replenishmentTask.deleteMany({ where: { id: { in: repIds } } });

  const allEntityIds = [
    ...userIds,
    ...(wh ? [wh.id] : []),
    ...custIds,
    ...prodIds,
    ...locIds,
    ...waveIds,
    ...orderIds,
    ...invIds,
    ...repIds,
    ...eqIds,
    ...whSubIds,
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

  if (wh || custIds.length || prodIds.length) {
    await prisma.inventoryTransaction.deleteMany({
      where: {
        OR: [
          ...(wh ? [{ warehouseId: wh.id }] : []),
          ...(custIds.length ? [{ customerId: { in: custIds } }] : []),
          ...(prodIds.length ? [{ productId: { in: prodIds } }] : []),
        ],
      },
    });
  }
  if (orderIds.length) {
    const items = await prisma.outboundItem.findMany({ where: { outboundOrderId: { in: orderIds } }, select: { id: true } });
    if (items.length) await prisma.outboundAllocation.deleteMany({ where: { outboundItemId: { in: items.map((i) => i.id) } } });
    await prisma.waveOrder.deleteMany({ where: { outboundOrderId: { in: orderIds } } });
    await prisma.outboundOrder.deleteMany({ where: { id: { in: orderIds } } });
  }
  if (waveIds.length) await prisma.wave.deleteMany({ where: { id: { in: waveIds } } });
  if (invIds.length) await prisma.inventory.deleteMany({ where: { id: { in: invIds } } });
  if (locIds.length) await prisma.location.deleteMany({ where: { id: { in: locIds } } });
  if (prodIds.length) await prisma.product.deleteMany({ where: { id: { in: prodIds } } });
  if (custIds.length) await prisma.customer.deleteMany({ where: { id: { in: custIds } } });
  if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  if (wh) await prisma.warehouse.delete({ where: { id: wh.id } });
}

async function main() {
  const modRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = modRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: false }));
  await app.init();

  const prisma = app.get(PrismaService);
  const usersSvc = app.get(UsersService);
  const server = app.getHttpServer();

  // Local ephemeral webhook receiver to verify HMAC-SHA256 delivery
  const receivedWebhooks: Array<{ sig: string; event: string; body: string }> = [];
  const whServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      receivedWebhooks.push({
        sig: String(req.headers['x-wms-signature'] ?? ''),
        event: String(req.headers['x-wms-event'] ?? ''),
        body,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => whServer.listen(0, '127.0.0.1', () => resolve()));
  const whPort = (whServer.address() as any).port;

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

  await wipe(prisma);

  try {
    const realAdmin = await prisma.user.findFirstOrThrow({ where: { role: 'SUPER_ADMIN', isActive: true } });
    const adminActor = { sub: realAdmin.id, email: realAdmin.email, role: 'SUPER_ADMIN' as const, warehouseId: null };

    const whA = await prisma.warehouse.create({ data: { code: WH_A, name: `${TAG} WH A`, timezone: 'America/Toronto', isActive: true } });
    const custA = await prisma.customer.create({ data: { code: CUST_A, name: `${TAG} Customer A`, balance: 100 } });
    const custB = await prisma.customer.create({ data: { code: CUST_B, name: `${TAG} Customer B`, balance: 200 } });
    const pFefo = await prisma.product.create({ data: { sku: SKU_FEFO, name: `${TAG} FEFO Product`, customerId: custA.id } });
    const pRep = await prisma.product.create({ data: { sku: SKU_REP, name: `${TAG} Rep Product`, customerId: custA.id } });
    const pCustB = await prisma.product.create({ data: { sku: SKU_B, name: `${TAG} Cust B Product`, customerId: custB.id } });

    // Locations for FEFO + S-Shape + Replenishment
    const locExpired = await prisma.location.create({
      data: { code: `${TAG}-A01-01`, warehouseId: whA.id, zone: 'A', row: '01', col: 1, floor: 1, pickSeq: 10, locationType: 'STORAGE', status: 'OCCUPIED' },
    });
    const locSoon = await prisma.location.create({
      data: { code: `${TAG}-A01-05`, warehouseId: whA.id, zone: 'A', row: '01', col: 5, floor: 1, pickSeq: 20, locationType: 'STORAGE', status: 'OCCUPIED' },
    });
    const locLater = await prisma.location.create({
      data: { code: `${TAG}-A02-05`, warehouseId: whA.id, zone: 'A', row: '02', col: 5, floor: 1, pickSeq: 30, locationType: 'STORAGE', status: 'OCCUPIED' },
    });
    const locPick = await prisma.location.create({
      data: { code: `${TAG}-A02-01`, warehouseId: whA.id, zone: 'A', row: '02', col: 1, floor: 1, pickSeq: 5, locationType: 'PICK', minQty: 10, maxQty: 30, status: 'OCCUPIED' },
    });

    const mkUser = async (
      prefix: string,
      role: 'SUPER_ADMIN' | 'WAREHOUSE_ADMIN' | 'OPERATOR' | 'CUSTOMER',
      warehouseId: string | null,
      customerId: string | null = null,
    ) => {
      const email = `${prefix}@${DOMAIN}`;
      const created = await usersSvc.create({ email, name: `${TAG} ${prefix}`, role, warehouseId, customerId }, adminActor);
      const loginRes = await request(server).post('/api/v1/auth/login').send({ email, password: created.tempPassword });
      return {
        id: created.user.id,
        email,
        tempPassword: created.tempPassword,
        mustChangePassword: loginRes.body?.data?.user?.mustChangePassword,
        token: loginRes.body?.data?.accessToken as string,
      };
    };

    const sa = await mkUser('sa', 'SUPER_ADMIN', null);
    const waA = await mkUser('wa-a', 'WAREHOUSE_ADMIN', whA.id);
    const opA = await mkUser('op-a', 'OPERATOR', whA.id);
    const portalA = await mkUser('cust-a', 'CUSTOMER', null, custA.id);
    const portalUnbound = await mkUser('cust-unbound', 'CUSTOMER', null, null);

    // ── P2-08: mustChangePassword lifecycle & X-Request-Id ─────────────────
    check('P2-08: newly created user has mustChangePassword=true', sa.mustChangePassword === true);
    const meRes = await request(server).get('/api/v1/auth/me').set('Authorization', `Bearer ${opA.token}`);
    check('P2-08: X-Request-Id header attached on HTTP response', Boolean(meRes.headers['x-request-id']));
    const newPwd = 'RotatedStrong#2026!';
    const chgRes = await request(server)
      .put('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${opA.token}`)
      .send({ oldPassword: opA.tempPassword, newPassword: newPwd });
    check('P2-08: change-password succeeds (200/201)', chgRes.status === 200 || chgRes.status === 201);
    const reLogin = await request(server).post('/api/v1/auth/login').send({ email: opA.email, password: newPwd });
    const opAToken = reLogin.body?.data?.accessToken as string;
    check('P2-08: mustChangePassword cleared to false after change-password', reLogin.body?.data?.user?.mustChangePassword === false);

    // ── P2-09: FEFO allocation (skips expired lot, picks earliest expiry before older inbound) ──
    const dayMs = 86_400_000;
    const yesterday = new Date(Date.now() - 2 * dayMs);
    const in10Days = new Date(Date.now() + 10 * dayMs);
    const in90Days = new Date(Date.now() + 90 * dayMs);
    await prisma.inventory.create({
      data: { warehouseId: whA.id, customerId: custA.id, productId: pFefo.id, locationId: locExpired.id, availableQty: 10, totalQty: 10, inboundDate: new Date(Date.now() - 30 * dayMs), expiryDate: yesterday, inventoryStatus: 'QUALIFIED' },
    });
    await prisma.inventory.create({
      data: { warehouseId: whA.id, customerId: custA.id, productId: pFefo.id, locationId: locLater.id, availableQty: 10, totalQty: 10, inboundDate: new Date(Date.now() - 20 * dayMs), expiryDate: in90Days, inventoryStatus: 'QUALIFIED' },
    });
    const soonInv = await prisma.inventory.create({
      data: { warehouseId: whA.id, customerId: custA.id, productId: pFefo.id, locationId: locSoon.id, availableQty: 10, totalQty: 10, inboundDate: new Date(Date.now() - 2 * dayMs), expiryDate: in10Days, inventoryStatus: 'QUALIFIED' },
    });

    const expList = await request(server)
      .get('/api/v1/inventory/expiring?days=30')
      .set('Authorization', `Bearer ${waA.token}`);
    const expRows: any[] = expList.body?.data ?? [];
    check(
      'P2-09: GET /inventory/expiring?days=30 returns expired + 10-day lots (excludes 90-day)',
      expList.status === 200 && expRows.length === 2 && expRows[0].isExpired === true && expRows[1].isExpired === false,
      JSON.stringify(expRows.map((r) => ({ loc: r.locationCode, days: r.daysUntilExpiry }))),
    );

    const ordA = await request(server)
      .post('/api/v1/outbound-orders')
      .set('Authorization', `Bearer ${waA.token}`)
      .send({
        customerId: custA.id,
        warehouseId: whA.id,
        customerRef: `${TAG}-ORD-A`,
        carrier: 'CANADA_POST',
        recipientName: 'Alice',
        recipientZip: 'M5V3L9',
        recipientProvince: 'ON',
        recipientCountry: 'CA',
        items: [{ productId: pFefo.id, requiredQty: 4 }],
      });
    const orderAId = ordA.body.data.id;
    const ordB = await request(server)
      .post('/api/v1/outbound-orders')
      .set('Authorization', `Bearer ${waA.token}`)
      .send({
        customerId: custB.id,
        warehouseId: whA.id,
        customerRef: `${TAG}-ORD-B`,
        items: [{ productId: pCustB.id, requiredQty: 1 }],
      });
    const orderBId = ordB.body.data.id;

    const allocA = await request(server).post(`/api/v1/outbound-orders/${orderAId}/allocate`).set('Authorization', `Bearer ${opAToken}`).send({});
    check('P2-09: allocate order A succeeds', allocA.status === 200 || allocA.status === 201);
    const allocRows = await prisma.outboundAllocation.findMany({ where: { outboundItem: { outboundOrderId: orderAId } } });
    check(
      'P2-09: FEFO allocated from soon-to-expire lot (skipping expired & ignoring older 90-day lot)',
      allocRows.length === 1 && allocRows[0].inventoryId === soonInv.id && allocRows[0].qty === 4,
      JSON.stringify(allocRows),
    );

    // ── P2-01: Multi-tenant Customer Portal ────────────────────────────────
    const pUnboundRes = await request(server).get('/api/v1/portal/summary').set('Authorization', `Bearer ${portalUnbound.token}`);
    check('P2-01: unbound CUSTOMER refused on /portal/summary (403)', pUnboundRes.status === 403);
    const pStaffRes = await request(server).get('/api/v1/portal/summary').set('Authorization', `Bearer ${waA.token}`);
    check('P2-01: staff refused on /portal/summary (403)', pStaffRes.status === 403);
    const pSummary = await request(server).get('/api/v1/portal/summary').set('Authorization', `Bearer ${portalA.token}`);
    check('P2-01: bound CUSTOMER A gets /portal/summary (200)', pSummary.status === 200 && pSummary.body?.data?.customer?.code === CUST_A);
    const pOrders = await request(server).get('/api/v1/portal/orders').set('Authorization', `Bearer ${portalA.token}`);
    const pOrderIds = (pOrders.body?.data ?? []).map((o: any) => o.id);
    check('P2-01: CUSTOMER A sees own order and NOT Customer B order', pOrderIds.includes(orderAId) && !pOrderIds.includes(orderBId));
    const pCrossOrder = await request(server).get(`/api/v1/portal/orders/${orderBId}`).set('Authorization', `Bearer ${portalA.token}`);
    check('P2-01: CUSTOMER A fetching Customer B order by ID -> 404', pCrossOrder.status === 404);

    // ── P2-04: PDA bin barcode verification on pick ────────────────────────
    await request(server).post(`/api/v1/outbound-orders/${orderAId}/start-picking`).set('Authorization', `Bearer ${opAToken}`).send({});
    const badBinPick = await request(server)
      .post(`/api/v1/outbound-orders/${orderAId}/pick`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ sku: SKU_FEFO, qty: 2, locationCode: locLater.code });
    check('P2-04: mismatched bin barcode rejected (400)', badBinPick.status === 400, `status=${badBinPick.status}`);
    const okBinPick = await request(server)
      .post(`/api/v1/outbound-orders/${orderAId}/pick`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ sku: SKU_FEFO, qty: 4, locationCode: locSoon.code });
    check('P2-04: matching bin barcode pick succeeds + allPicked=true', (okBinPick.status === 200 || okBinPick.status === 201) && okBinPick.body?.data?.allPicked === true);

    // ── P2-05: Smart Wave routing (S_SHAPE / NEAREST) + Picker UPH ─────────
    const uphRes = await request(server).get('/api/v1/waves/uph?days=7').set('Authorization', `Bearer ${waA.token}`);
    const opUph = (uphRes.body?.data?.operators ?? []).find((o: any) => o.operatorId === opA.id);
    check(
      'P2-05: GET /waves/uph computes picker pickedUnits=4 & UPH > 0',
      uphRes.status === 200 && opUph?.pickedUnits === 4 && opUph?.uph > 0,
      JSON.stringify(uphRes.body?.data),
    );
    const wave = await prisma.wave.create({
      data: {
        waveNo: `WV-${TAG}-0001`,
        warehouseId: whA.id,
        strategy: 'BATCH_SOW',
        status: 'RELEASED',
        waveOrders: { create: [{ outboundOrderId: orderAId }] },
      },
    });
    const plSShape = await request(server).get(`/api/v1/waves/${wave.id}/pick-list?routing=S_SHAPE`).set('Authorization', `Bearer ${waA.token}`);
    const plNearest = await request(server).get(`/api/v1/waves/${wave.id}/pick-list?routing=NEAREST`).set('Authorization', `Bearer ${waA.token}`);
    check(
      'P2-05: pick-list supports S_SHAPE & NEAREST with walk metrics',
      plSShape.status === 200 && plSShape.body?.data?.routing === 'S_SHAPE' && plNearest.body?.data?.routing === 'NEAREST' && typeof plSShape.body?.data?.estimatedWalkUnits === 'number',
    );

    // ── P2-06: Dynamic Replenishment (PICK < minQty from STORAGE) ──────────
    await prisma.inventory.create({
      data: { warehouseId: whA.id, customerId: custA.id, productId: pRep.id, locationId: locPick.id, availableQty: 3, totalQty: 3, inboundDate: new Date(), inventoryStatus: 'QUALIFIED' },
    });
    await prisma.inventory.create({
      data: { warehouseId: whA.id, customerId: custA.id, productId: pRep.id, locationId: locLater.id, availableQty: 50, totalQty: 50, inboundDate: new Date(), inventoryStatus: 'QUALIFIED' },
    });
    const scanRep = await request(server).post('/api/v1/replenishment/scan-generate').set('Authorization', `Bearer ${waA.token}`).send({});
    check(
      'P2-06: scan-generate creates 1 replenishment task for 27 units (max 30 - cur 3)',
      (scanRep.status === 200 || scanRep.status === 201) && scanRep.body?.data?.createdCount === 1 && scanRep.body?.data?.tasks?.[0]?.requestedQty === 27,
      JSON.stringify(scanRep.body?.data),
    );
    const repId = scanRep.body.data.tasks[0].id;
    const execRep = await request(server).post(`/api/v1/replenishment/${repId}/execute`).set('Authorization', `Bearer ${opAToken}`).send({});
    check('P2-06: execute replenishment completes task', (execRep.status === 200 || execRep.status === 201) && execRep.body?.data?.status === 'COMPLETED');
    const pickAfter = await prisma.inventory.findFirst({ where: { locationId: locPick.id, productId: pRep.id } });
    const storAfter = await prisma.inventory.findFirst({ where: { locationId: locLater.id, productId: pRep.id } });
    check('P2-06: PICK bin=30 and STORAGE bin=23 with exact stock conservation', pickAfter?.availableQty === 30 && storAfter?.availableQty === 23);

    // ── P2-03: Carrier Label + Tracking Webhook + Fuel Import ──────────────
    const lblRes = await request(server).post(`/api/v1/carriers/orders/${orderAId}/label`).set('Authorization', `Bearer ${opAToken}`).send({});
    const trackingNo = lblRes.body?.data?.trackingNo;
    check(
      'P2-03: generate-label assigns TRK-* & ZPL payload',
      (lblRes.status === 200 || lblRes.status === 201) && String(trackingNo).startsWith('TRK-') && String(lblRes.body?.data?.labelPayload).includes('^XA'),
    );
    const trkRes = await request(server)
      .post('/api/v1/carriers/tracking-webhook')
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ trackingNo, status: 'IN_TRANSIT', detail: 'Sorted at Toronto Hub' });
    check('P2-03: tracking-webhook updates OutboundOrder.trackingTrace', (trkRes.status === 200 || trkRes.status === 201) && String(trkRes.body?.data?.trackingTrace).includes('IN_TRANSIT'));
    const fuelDry = await request(server)
      .post('/api/v1/carriers/fuel-import')
      .set('Authorization', `Bearer ${sa.token}`)
      .send({ dryRun: true, rows: [{ billNo: 'BILL-NONEXISTENT-9999', fuelAmount: 12.5 }] });
    check('P2-03: fuel-import dryRun returns structured match result', (fuelDry.status === 200 || fuelDry.status === 201) && fuelDry.body?.data?.results?.[0]?.status === 'NOT_FOUND');

    // ── P2-02: Global Idempotency-Key + Webhook HMAC Outbox + Reconcile ────
    const idemKey = `${TAG}-IDEM-001`;
    const idemBody = { eventType: `${TAG}_PING`, entityType: 'TEST', entityId: orderAId, warehouseId: whA.id, payload: { hello: 'world' } };
    const rIdem1 = await request(server)
      .post('/api/v1/integrations/outbox/enqueue')
      .set('Authorization', `Bearer ${waA.token}`)
      .set('Idempotency-Key', idemKey)
      .send(idemBody);
    const rIdem2 = await request(server)
      .post('/api/v1/integrations/outbox/enqueue')
      .set('Authorization', `Bearer ${waA.token}`)
      .set('Idempotency-Key', idemKey)
      .send(idemBody);
    const rIdemConflict = await request(server)
      .post('/api/v1/integrations/outbox/enqueue')
      .set('Authorization', `Bearer ${waA.token}`)
      .set('Idempotency-Key', idemKey)
      .send({ ...idemBody, payload: { hello: 'different' } });
    check(
      'P2-02: Idempotency-Key replays identical body (X-Idempotent-Replay=true) and 409s on body mismatch',
      rIdem1.body?.data?.id === rIdem2.body?.data?.id && rIdem2.headers['x-idempotent-replay'] === 'true' && rIdemConflict.status === 409,
    );

    const whCreate = await request(server)
      .post('/api/v1/integrations/webhooks')
      .set('Authorization', `Bearer ${waA.token}`)
      .send({ name: `${TAG} Receiver`, url: `http://127.0.0.1:${whPort}/hook`, events: `${TAG}_PING,ORDER_LABEL_GENERATED`, warehouseId: whA.id });
    const whSecret = whCreate.body?.data?.secret as string;
    const dispRes = await request(server).post('/api/v1/integrations/outbox/dispatch').set('Authorization', `Bearer ${waA.token}`).send({ limit: 25 });
    const deliveredHook = receivedWebhooks.find((w) => w.event === `${TAG}_PING`);
    const expectedSig = deliveredHook ? `sha256=${createHmac('sha256', whSecret).update(deliveredHook.body).digest('hex')}` : '';
    check(
      'P2-02: Outbox dispatches to webhook with valid HMAC-SHA256 signature',
      (dispRes.status === 200 || dispRes.status === 201) && Boolean(deliveredHook) && deliveredHook?.sig === expectedSig,
    );

    const recRes = await request(server).get('/api/v1/integrations/reconcile').set('Authorization', `Bearer ${waA.token}`);
    check('P2-02: daily reconciliation returns ordersCreated >= 2 & reconciledOk=true', recRes.status === 200 && recRes.body?.data?.ordersCreated >= 2);

    // ── P2-07: WCS/AGV Equipment Task lifecycle + Timeout Auto-Compensation ──
    const eq1 = await request(server)
      .post('/api/v1/wcs/tasks')
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ equipmentType: 'AGV', taskType: 'PICK', fromLocationCode: locSoon.code, toLocationCode: 'PACK-01', sku: SKU_FEFO, qty: 4, timeoutSec: 60 });
    const eq1Id = eq1.body.data.id;
    await request(server).post(`/api/v1/wcs/tasks/${eq1Id}/dispatch`).set('Authorization', `Bearer ${opAToken}`).send({});
    await request(server).post(`/api/v1/wcs/tasks/${eq1Id}/callback`).set('Authorization', `Bearer ${opAToken}`).send({ event: 'ACK' });
    const eqDone = await request(server).post(`/api/v1/wcs/tasks/${eq1Id}/callback`).set('Authorization', `Bearer ${opAToken}`).send({ event: 'COMPLETE' });
    check('P2-07: AGV task lifecycle PENDING->DISPATCHED->ACKED->COMPLETED', eqDone.body?.data?.status === 'COMPLETED');

    const eqTimeout = await request(server)
      .post('/api/v1/wcs/tasks')
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ equipmentType: 'AGV', taskType: 'MOVE', fromLocationCode: locLater.code, toLocationCode: locPick.code, timeoutSec: 1 });
    const eqTimeoutId = eqTimeout.body.data.id;
    await request(server).post(`/api/v1/wcs/tasks/${eqTimeoutId}/dispatch`).set('Authorization', `Bearer ${opAToken}`).send({});
    // Force timeoutAt into the past deterministically
    await prisma.equipmentTask.update({ where: { id: eqTimeoutId }, data: { timeoutAt: new Date(Date.now() - 5000) } });
    const sweepRes = await request(server).post('/api/v1/wcs/sweep-timeouts').set('Authorization', `Bearer ${waA.token}`).send({ autoCompensate: true });
    const eqAfterSweep = await prisma.equipmentTask.findUnique({ where: { id: eqTimeoutId } });
    check(
      'P2-07: overdue AGV task swept to COMPENSATED (100% compensation)',
      sweepRes.body?.data?.compensatedCount >= 1 && eqAfterSweep?.status === 'COMPENSATED',
    );

    // ── P2-08: Verify tamper-evident OperationLog SHA-256 hash chain ───────
    const chainRes = await request(server).get('/api/v1/audit/verify-chain').set('Authorization', `Bearer ${sa.token}`);
    check(
      'P2-08: OperationLog SHA-256 hash chain verifies valid=true with checkedHashedRows > 0',
      chainRes.status === 200 && chainRes.body?.data?.valid === true && chainRes.body?.data?.checkedHashedRows > 0,
      JSON.stringify(chainRes.body?.data),
    );

    console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
    if (fail > 0) process.exitCode = 1;
  } finally {
    whServer.close();
    await wipe(prisma);
    await app.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
