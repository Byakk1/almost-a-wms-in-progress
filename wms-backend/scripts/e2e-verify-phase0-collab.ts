import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';

import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';

// Phase 0 End-to-End Verification on isolated DATABASE_URL_TEST:
//   1. DockAppointments CRUD + state machine (409 on illegal transition) + RBAC (403) + warehouse isolation
//   2. Messages threads + messaging + unread-count + mark-read + RBAC (403) + warehouse isolation
//   3. Warehouses CRUD (create, duplicate 409, update, deactivate/reactivate, includeInactive, RBAC 403)
//   4. Carriers fuel-import live finalization (dryRun, STILL_PROVISIONAL guard, applyFinalize -> FINALIZED)

const TAG = 'P0-COLLAB';
const DOMAIN = 'p0-collab.invalid';
const WH_A = `WH-${TAG}-A`;
const WH_B = `WH-${TAG}-B`;
const WH_NEW = `WH-${TAG}-NEW`;
const CUST_CODE = `CUST-${TAG}`;
const SKU_CODE = `SKU-${TAG}`;
const SURCHARGE_CODE = `FUEL_${TAG.replace('-', '_')}`;
const RATE_CARD_NAME = `RC-${TAG}-SHIP`;
const TEST_PERIOD = '2026-01';

async function wipe(prisma: PrismaService) {
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `@${DOMAIN}` } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);

  const whs = await prisma.warehouse.findMany({
    where: { code: { in: [WH_A, WH_B, WH_NEW] } },
    select: { id: true },
  });
  const whIds = whs.map((w) => w.id);

  const cust = await prisma.customer.findUnique({ where: { code: CUST_CODE }, select: { id: true } });
  const prod = await prisma.product.findFirst({ where: { sku: SKU_CODE }, select: { id: true } });

  if (whIds.length) {
    await prisma.dockAppointment.deleteMany({ where: { warehouseId: { in: whIds } } });
    await prisma.messageThread.deleteMany({ where: { warehouseId: { in: whIds } } });
  }
  await prisma.messageThread.deleteMany({ where: { title: { startsWith: TAG } } });
  if (userIds.length) {
    await prisma.messageThreadRead.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.teamMessage.deleteMany({ where: { senderId: { in: userIds } } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
  }

  if (cust) {
    await prisma.customerBill.deleteMany({ where: { customerId: cust.id } });
    await prisma.customerTransaction.deleteMany({ where: { customerId: cust.id } });
    await prisma.customerRateCard.deleteMany({ where: { customerId: cust.id } });
    await prisma.outboundOrder.deleteMany({ where: { customerId: cust.id } });
    await prisma.inventory.deleteMany({ where: { customerId: cust.id } });
  }
  if (prod) {
    await prisma.product.deleteMany({ where: { id: prod.id } });
  }
  if (cust) {
    await prisma.customer.deleteMany({ where: { id: cust.id } });
  }

  await prisma.rateCard.deleteMany({ where: { name: RATE_CARD_NAME } });
  await prisma.surcharge.deleteMany({ where: { code: SURCHARGE_CODE } });
  if (userIds.length) {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  if (whIds.length) {
    await prisma.location.deleteMany({ where: { warehouseId: { in: whIds } } });
    await prisma.warehouse.deleteMany({ where: { id: { in: whIds } } });
  }
}

async function main() {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = mod.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();

  const prisma = app.get(PrismaService);
  const usersSvc = app.get(UsersService);
  const server = app.getHttpServer();

  let passed = 0;
  let failed = 0;
  const check = (name: string, cond: boolean, detail?: unknown) => {
    if (cond) {
      passed += 1;
      console.log(`  PASS  ${name}`);
    } else {
      failed += 1;
      console.error(`  FAIL  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`);
    }
  };

  try {
    await wipe(prisma);

    const whA = await prisma.warehouse.create({
      data: { code: WH_A, name: 'Phase0 Wh A', address: '100 Main St, Toronto, ON M5V 2T6', timezone: 'America/Toronto' },
    });
    const whB = await prisma.warehouse.create({
      data: { code: WH_B, name: 'Phase0 Wh B', address: '200 West St, Vancouver, BC V6B 1A1', timezone: 'America/Vancouver' },
    });

    const cust = await prisma.customer.create({
      data: { code: CUST_CODE, name: 'Phase0 Test Customer', settlementType: 'credit', creditLimit: 5000, balance: 0 },
    });
    const prod = await prisma.product.create({
      data: { sku: SKU_CODE, name: 'Phase0 Widget', customerId: cust.id, weight: 1.5, length: 20, width: 15, height: 10 },
    });

    const seedAdmin = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN', isActive: true } });
    if (!seedAdmin) throw new Error('No active SUPER_ADMIN found in test DB');
    const actor = { sub: seedAdmin.id, email: seedAdmin.email, role: 'SUPER_ADMIN', warehouseId: null };

    const loginAs = async (email: string, password: string) => {
      const res = await request(server).post('/api/v1/auth/login').send({ email, password });
      if (res.status !== 200 && res.status !== 201) {
        throw new Error(`Login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
      }
      return res.body.data.accessToken as string;
    };

    const saUser = await usersSvc.create(
      { email: `sa@${DOMAIN}`, name: 'P0 SuperAdmin', role: 'SUPER_ADMIN' },
      actor,
    );
    const opAUser = await usersSvc.create(
      { email: `op-a@${DOMAIN}`, name: 'P0 Operator A', role: 'OPERATOR', warehouseId: whA.id },
      actor,
    );
    const waAUser = await usersSvc.create(
      { email: `wa-a@${DOMAIN}`, name: 'P0 Admin A', role: 'WAREHOUSE_ADMIN', warehouseId: whA.id },
      actor,
    );
    const waBUser = await usersSvc.create(
      { email: `wa-b@${DOMAIN}`, name: 'P0 Admin B', role: 'WAREHOUSE_ADMIN', warehouseId: whB.id },
      actor,
    );
    const custUser = await usersSvc.create(
      { email: `cust@${DOMAIN}`, name: 'P0 Customer', role: 'CUSTOMER', customerId: cust.id },
      actor,
    );

    const saToken = await loginAs(`sa@${DOMAIN}`, saUser.tempPassword);
    const opAToken = await loginAs(`op-a@${DOMAIN}`, opAUser.tempPassword);
    const waAToken = await loginAs(`wa-a@${DOMAIN}`, waAUser.tempPassword);
    const waBToken = await loginAs(`wa-b@${DOMAIN}`, waBUser.tempPassword);
    const custToken = await loginAs(`cust@${DOMAIN}`, custUser.tempPassword);

    // ── 1. DockAppointments ──────────────────────────────────────────
    const dockCreate = await request(server)
      .post('/api/v1/dock-appointments')
      .set('Authorization', `Bearer ${opAToken}`)
      .send({
        title: `${TAG} Inbound Container`,
        appointmentDate: '2026-12-29',
        timeSlot: '10:00-12:00',
        gate: 'Dock A2',
        kind: 'INBOUND',
        ownerUserId: opAUser.user.id,
      });
    const dockId = dockCreate.body?.data?.id as string;
    check(
      'Dock: OPERATOR creates appointment on 2026-12-29 (real 31-day calendar)',
      (dockCreate.status === 200 || dockCreate.status === 201) &&
        Boolean(dockId) &&
        dockCreate.body?.data?.appointmentDate === '2026-12-29',
      dockCreate.body,
    );

    const dockList = await request(server)
      .get('/api/v1/dock-appointments?month=2026-12')
      .set('Authorization', `Bearer ${waAToken}`);
    check(
      'Dock: GET returns appointment & real leads list',
      dockList.status === 200 &&
        dockList.body?.data?.appointments?.some((a: any) => a.id === dockId) &&
        Array.isArray(dockList.body?.data?.leads) &&
        dockList.body.data.leads.length > 0,
    );

    const dockCrossWh = await request(server)
      .post(`/api/v1/dock-appointments/${dockId}/status`)
      .set('Authorization', `Bearer ${waBToken}`)
      .send({ status: 'CHECKED_IN' });
    check('Dock: cross-warehouse admin blocked (403)', dockCrossWh.status === 403, dockCrossWh.status);

    const dockCust = await request(server)
      .get('/api/v1/dock-appointments?month=2026-12')
      .set('Authorization', `Bearer ${custToken}`);
    check('Dock: CUSTOMER role isolated (403)', dockCust.status === 403, dockCust.status);

    const dockOpCancel = await request(server)
      .post(`/api/v1/dock-appointments/${dockId}/status`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ status: 'CANCELLED' });
    check('Dock: OPERATOR blocked from cancelling (403)', dockOpCancel.status === 403, dockOpCancel.status);

    const s1 = await request(server)
      .post(`/api/v1/dock-appointments/${dockId}/status`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ status: 'CHECKED_IN' });
    const s2 = await request(server)
      .post(`/api/v1/dock-appointments/${dockId}/status`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ status: 'IN_PROGRESS' });
    const s3 = await request(server)
      .post(`/api/v1/dock-appointments/${dockId}/status`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ status: 'COMPLETED' });
    check(
      'Dock: valid lifecycle SCHEDULED -> CHECKED_IN -> IN_PROGRESS -> COMPLETED',
      [s1.status, s2.status, s3.status].every((st) => st === 200 || st === 201) &&
        s3.body?.data?.status === 'COMPLETED',
    );

    const sIllegal = await request(server)
      .post(`/api/v1/dock-appointments/${dockId}/status`)
      .set('Authorization', `Bearer ${waAToken}`)
      .send({ status: 'CHECKED_IN' });
    check(
      'Dock: illegal transition COMPLETED -> CHECKED_IN returns 409',
      sIllegal.status === 409,
      sIllegal.status,
    );

    // ── 2. Messages & Real Unread Count ──────────────────────────────
    const msgCust = await request(server)
      .get('/api/v1/messages/threads')
      .set('Authorization', `Bearer ${custToken}`);
    check('Messages: CUSTOMER role isolated (403)', msgCust.status === 403, msgCust.status);

    const threadCreate = await request(server)
      .post('/api/v1/messages/threads')
      .set('Authorization', `Bearer ${waAToken}`)
      .send({
        title: `${TAG} Bay A2 Dispatch`,
        category: 'DISPATCH',
        refNo: 'IN-261210-0001',
        initialMessage: 'Truck arriving in 10 mins.',
      });
    const threadId = threadCreate.body?.data?.id as string;
    check(
      'Messages: WAREHOUSE_ADMIN creates thread with initial message',
      (threadCreate.status === 200 || threadCreate.status === 201) && Boolean(threadId),
      threadCreate.body,
    );

    const unreadBefore = await request(server)
      .get('/api/v1/messages/unread-count')
      .set('Authorization', `Bearer ${opAToken}`);
    check(
      'Messages: OPERATOR sees >= 1 unread message before reading',
      unreadBefore.status === 200 && Number(unreadBefore.body?.data?.unreadMessageCount) >= 1,
      unreadBefore.body,
    );

    const threadCrossWh = await request(server)
      .get(`/api/v1/messages/threads/${threadId}`)
      .set('Authorization', `Bearer ${waBToken}`);
    check(
      'Messages: cross-warehouse admin blocked from WH-A thread (403)',
      threadCrossWh.status === 403,
      threadCrossWh.status,
    );

    const markRead = await request(server)
      .post(`/api/v1/messages/threads/${threadId}/read`)
      .set('Authorization', `Bearer ${opAToken}`);
    const unreadAfterRead = await request(server)
      .get(`/api/v1/messages/threads/${threadId}`)
      .set('Authorization', `Bearer ${opAToken}`);
    check(
      'Messages: mark-read clears unreadCount on thread to 0',
      (markRead.status === 200 || markRead.status === 201) &&
        unreadAfterRead.body?.data?.unreadCount === 0,
      unreadAfterRead.body?.data?.unreadCount,
    );

    const reply = await request(server)
      .post(`/api/v1/messages/threads/${threadId}/messages`)
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ content: 'Bay A2 cleared and ready.' });
    const waUnreadAfterReply = await request(server)
      .get(`/api/v1/messages/threads/${threadId}`)
      .set('Authorization', `Bearer ${waAToken}`);
    check(
      'Messages: OPERATOR reply increments WAREHOUSE_ADMIN thread unreadCount to 1',
      (reply.status === 200 || reply.status === 201) &&
        waUnreadAfterReply.body?.data?.unreadCount === 1,
      waUnreadAfterReply.body?.data?.unreadCount,
    );

    // ── 3. Warehouses CRUD ───────────────────────────────────────────
    const whOpCreate = await request(server)
      .post('/api/v1/warehouses')
      .set('Authorization', `Bearer ${opAToken}`)
      .send({ code: WH_NEW, name: 'Should Fail' });
    check('Warehouse: non-SUPER_ADMIN blocked from creating (403)', whOpCreate.status === 403);

    const whCreate = await request(server)
      .post('/api/v1/warehouses')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ code: WH_NEW.toLowerCase(), name: 'Phase0 New Hub', timezone: 'America/Toronto' });
    const newWhId = whCreate.body?.data?.id as string;
    check(
      'Warehouse: SUPER_ADMIN creates warehouse (uppercased code)',
      (whCreate.status === 200 || whCreate.status === 201) &&
        whCreate.body?.data?.code === WH_NEW,
      whCreate.body,
    );

    const whDup = await request(server)
      .post('/api/v1/warehouses')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ code: WH_NEW, name: 'Duplicate' });
    check('Warehouse: duplicate code rejected (409)', whDup.status === 409, whDup.status);

    const whUpd = await request(server)
      .put(`/api/v1/warehouses/${newWhId}`)
      .set('Authorization', `Bearer ${saToken}`)
      .send({ name: 'Phase0 Renamed Hub', address: '999 Logistics Way' });
    check(
      'Warehouse: update name & address succeeds',
      whUpd.status === 200 && whUpd.body?.data?.name === 'Phase0 Renamed Hub',
    );

    const whDeact = await request(server)
      .put(`/api/v1/warehouses/${newWhId}/status`)
      .set('Authorization', `Bearer ${saToken}`)
      .send({ isActive: false });
    const whActiveOnly = await request(server)
      .get('/api/v1/warehouses')
      .set('Authorization', `Bearer ${saToken}`);
    const whAll = await request(server)
      .get('/api/v1/warehouses?includeInactive=true')
      .set('Authorization', `Bearer ${saToken}`);
    check(
      'Warehouse: deactivated warehouse hidden from default list, shown with includeInactive=true',
      whDeact.status === 200 &&
        !whActiveOnly.body?.data?.some((w: any) => w.id === newWhId) &&
        whAll.body?.data?.some((w: any) => w.id === newWhId && w.isActive === false),
    );

    // ── 4. Carriers Fuel Actuals Live Finalize ───────────────────────
    const rc = await prisma.rateCard.create({
      data: {
        name: RATE_CARD_NAME,
        type: 'SHIPPING',
        carrier: 'P0CARRIER',
        currency: 'CAD',
        isDefault: false,
        status: 'ACTIVE',
        effectiveAt: new Date('2025-01-01T00:00:00Z'),
        zones: { create: [{ origin: '', destination: 'M5V', zone: 'Z1' }] },
        items: {
          create: [
            {
              itemCode: 'SHIP_BASE',
              itemName: 'Base Shipping',
              zone: 'Z1',
              tierBasis: 'WEIGHT_KG',
              rangeStart: 0,
              rangeEnd: 50,
              chargeUnit: 'PER_ORDER',
              unitPrice: 20,
            },
          ],
        },
      },
    });
    await prisma.customerRateCard.create({
      data: { customerId: cust.id, rateCardId: rc.id, priority: 100, discountRatio: 1.0 },
    });
    const existingGlobalFuel = await prisma.surcharge.findUnique({
      where: { code_customerScope: { code: 'FUEL', customerScope: '' } },
      select: { code: true, calcType: true, isActive: true },
    });
    const useExistingGlobalFuel = Boolean(
      existingGlobalFuel && existingGlobalFuel.isActive && existingGlobalFuel.calcType === 'PASS_THROUGH',
    );
    const activeFuelCode = useExistingGlobalFuel ? 'FUEL' : SURCHARGE_CODE;

    if (!useExistingGlobalFuel) {
      await prisma.surcharge.create({
        data: {
          code: SURCHARGE_CODE,
          name: 'Phase0 Pass-Through Fuel',
          calcType: 'PASS_THROUGH',
          taxable: true,
          carrier: 'P0CARRIER',
          appliesTo: 'SHIPPING',
          effectiveFrom: new Date('2025-01-01T00:00:00Z'),
          isActive: true,
        },
      });
    } else {
      // Create a second PASS_THROUGH surcharge temporarily to verify STILL_PROVISIONAL guard
      await prisma.surcharge.create({
        data: {
          code: SURCHARGE_CODE,
          name: 'Phase0 Extra Pass-Through',
          calcType: 'PASS_THROUGH',
          taxable: true,
          carrier: 'P0CARRIER',
          appliesTo: 'SHIPPING',
          effectiveFrom: new Date('2025-01-01T00:00:00Z'),
          isActive: true,
        },
      });
    }
    await prisma.outboundOrder.create({
      data: {
        orderNo: `OUT-${TAG}-001`,
        customerId: cust.id,
        warehouseId: whA.id,
        status: 'SHIPPED',
        carrier: 'P0CARRIER',
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientZip: 'M5V 2T6',
        packageActualWeight: 2.0,
        packageBillingWeight: 2.0,
        shippedAt: new Date('2026-01-15T12:00:00Z'),
        items: { create: [{ productId: prod.id, requiredQty: 1, pickedQty: 1, packedQty: 1 }] },
      },
    });

    const genBill = await request(server)
      .post('/api/v1/bills/generate')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ customerId: cust.id, period: TEST_PERIOD });
    const billId = genBill.body?.data?.id as string;
    const billNo = genBill.body?.data?.billNo as string;
    check(
      'Fuel: provisional bill generated with PASS_THROUGH surcharge',
      (genBill.status === 200 || genBill.status === 201) &&
        genBill.body?.data?.isProvisional === true &&
        Boolean(billNo),
      genBill.body,
    );

    if (useExistingGlobalFuel) {
      // Because both FUEL and SURCHARGE_CODE are active, importing only SURCHARGE_CODE MUST stay STILL_PROVISIONAL
      const stillProv = await request(server)
        .post('/api/v1/carriers/fuel-import')
        .set('Authorization', `Bearer ${saToken}`)
        .send({
          dryRun: false,
          applyFinalize: true,
          surchargeCode: SURCHARGE_CODE,
          rows: [{ billNo, fuelAmount: 5.5 }],
        });
      check(
        'Fuel: applyFinalize with another pending PASS_THROUGH returns STILL_PROVISIONAL (never force-clears)',
        stillProv.body?.data?.results?.[0]?.status === 'STILL_PROVISIONAL' &&
          Array.isArray(stillProv.body?.data?.results?.[0]?.pendingCodes) &&
          stillProv.body.data.results[0].pendingCodes.includes('FUEL'),
        stillProv.body?.data?.results?.[0],
      );
      // Now deactivate our extra synthetic surcharge so only global FUEL remains pending
      await prisma.surcharge.update({
        where: { code_customerScope: { code: SURCHARGE_CODE, customerScope: '' } },
        data: { isActive: false },
      });
    }

    const fuelDry = await request(server)
      .post('/api/v1/carriers/fuel-import')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        dryRun: true,
        surchargeCode: activeFuelCode,
        rows: [{ billNo, fuelAmount: 5.5 }],
      });
    const dryStatus = fuelDry.body?.data?.results?.[0]?.status;
    check(
      'Fuel: dryRun returns READY_TO_FINALIZE or STILL_PROVISIONAL with preview details',
      (fuelDry.status === 200 || fuelDry.status === 201) &&
        (dryStatus === 'READY_TO_FINALIZE' || dryStatus === 'STILL_PROVISIONAL'),
      fuelDry.body?.data?.results?.[0],
    );

    const neededConfirmations: string[] = fuelDry.body?.data?.results?.[0]?.pendingConfirmations ?? [];
    const fuelLive = await request(server)
      .post('/api/v1/carriers/fuel-import')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        dryRun: false,
        applyFinalize: true,
        surchargeCode: activeFuelCode,
        confirmations: neededConfirmations,
        rows: [{ billNo, fuelAmount: 5.5 }],
      });
    const billAfter = await prisma.customerBill.findUnique({ where: { id: billId } });
    check(
      'Fuel: applyFinalize=true finalizes bill via BillsService.finalize (isProvisional=false)',
      (fuelLive.status === 200 || fuelLive.status === 201) &&
        fuelLive.body?.data?.results?.[0]?.status === 'FINALIZED' &&
        billAfter?.isProvisional === false,
      { result: fuelLive.body?.data?.results?.[0], isProvisional: billAfter?.isProvisional },
    );

    console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await wipe(prisma).catch((e) => console.error('wipe error:', e));
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
