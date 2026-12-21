import 'reflect-metadata';
import 'dotenv/config';
import { deleteInventoryTransactionsForTest } from './_test-db-guard';

import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';

// Phase 3 FBA Dedicated Line E2E Verification on isolated DATABASE_URL_TEST:
//   1. FC Addresses, FBA Logistics Products & FBA Fee Rules CRUD
//   2. FBA Order full lifecycle with unified Inventory conservation:
//      create -> allocate (-3 avail, +3 frozen) -> pick -> S12 pack carton (24kg TEAM LIFT soft alert)
//      -> S12 remeasure (deltaKg) -> S13 verify labels -> S15 dispatch (-3 frozen, -3 total)
//      + second FBA Order cancel releases frozen inventory back to available
//   3. FBA Manual Charge (rule-based + custom) -> BillsService.generateMonthlyBill includes FBA_VAS_FEE
//   4. FBA Transfer full lifecycle + exception/resume + same-warehouse direct last-mile shortcut
//   5. CUSTOMER role locked out (403) across all FBA endpoints

const TAG = 'P3-FBA';
const DOMAIN = 'p3-fba.invalid';
const WH_CODE = `WH-${TAG}`;
const CUST_CODE = `CUST-${TAG}`;
const SKU_CODE = `SKU-${TAG}`;
const FC_CODE = 'YYZ9P3';
const LPROD_CODE = `FBALP-${TAG}`;
const FEERULE_CODE = `FBAFEE-${TAG}`;

async function wipe(prisma: PrismaService) {
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `@${DOMAIN}` } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);

  const wh = await prisma.warehouse.findUnique({ where: { code: WH_CODE }, select: { id: true } });
  const cust = await prisma.customer.findUnique({ where: { code: CUST_CODE }, select: { id: true } });
  const prod = await prisma.product.findFirst({ where: { sku: SKU_CODE }, select: { id: true } });

  await prisma.fbaFcAddress.deleteMany({ where: { fcCode: FC_CODE } });
  await prisma.fbaLogisticsProduct.deleteMany({ where: { code: LPROD_CODE } });
  await prisma.fbaFeeRule.deleteMany({ where: { code: FEERULE_CODE } });

  if (wh) {
    await prisma.fbaChargeRecord.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.fbaTransfer.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.fbaOrder.deleteMany({ where: { warehouseId: wh.id } });
    await deleteInventoryTransactionsForTest(prisma, { warehouseId: wh.id });
  }
  if (cust) {
    await prisma.customerBill.deleteMany({ where: { customerId: cust.id } });
    await prisma.customerTransaction.deleteMany({ where: { customerId: cust.id } });
    await prisma.inventory.deleteMany({ where: { customerId: cust.id } });
  }
  if (prod) await prisma.product.deleteMany({ where: { id: prod.id } });
  if (cust) await prisma.customer.deleteMany({ where: { id: cust.id } });
  if (userIds.length) {
    await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  if (wh) {
    await prisma.location.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.warehouse.deleteMany({ where: { id: wh.id } });
  }
}

async function main() {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = mod.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(0, '127.0.0.1');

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

    const wh = await prisma.warehouse.create({
      data: {
        code: WH_CODE,
        name: 'Phase3 FBA Hub',
        address: 'CA/ON/Toronto//88 FBA Way///L6Y 5Z4',
        timezone: 'America/Toronto',
      },
    });
    const loc = await prisma.location.create({
      data: { code: `LOC-${TAG}-01`, warehouseId: wh.id, zone: 'FBA', row: '01', col: 1, floor: 1, pickSeq: 1, status: 'OCCUPIED' },
    });
    const cust = await prisma.customer.create({
      data: { code: CUST_CODE, name: 'Phase3 FBA Seller', settlementType: 'credit', creditLimit: 5000, balance: 0 },
    });
    const prod = await prisma.product.create({
      data: { sku: SKU_CODE, name: 'FBA Yoga Mat', customerId: cust.id, weight: 1.5 },
    });
    const inv = await prisma.inventory.create({
      data: {
        warehouseId: wh.id,
        customerId: cust.id,
        productId: prod.id,
        locationId: loc.id,
        batchNo: 'B-FBA',
        availableQty: 20,
        frozenQty: 0,
        totalQty: 20,
        inventoryStatus: 'QUALIFIED',
        storageType: 'FBA',
        inboundDate: new Date(),
      },
    });

    const seedAdmin = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN', isActive: true } });
    if (!seedAdmin) throw new Error('No SUPER_ADMIN in test DB');
    const actor = { sub: seedAdmin.id, email: seedAdmin.email, role: 'SUPER_ADMIN', warehouseId: null };

    const loginAs = async (email: string, password: string) => {
      const res = await request(server).post('/api/v1/auth/login').send({ email, password });
      return res.body.data.accessToken as string;
    };

    const saUser = await usersSvc.create({ email: `sa@${DOMAIN}`, name: 'P3 Admin', role: 'SUPER_ADMIN' }, actor);
    const opUser = await usersSvc.create({ email: `op@${DOMAIN}`, name: 'P3 Operator', role: 'OPERATOR', warehouseId: wh.id }, actor);
    const custUser = await usersSvc.create({ email: `cust@${DOMAIN}`, name: 'P3 Customer', role: 'CUSTOMER', customerId: cust.id }, actor);

    const saToken = await loginAs(`sa@${DOMAIN}`, saUser.tempPassword);
    const opToken = await loginAs(`op@${DOMAIN}`, opUser.tempPassword);
    const custToken = await loginAs(`cust@${DOMAIN}`, custUser.tempPassword);

    // ── 1. FC Address, FBA Logistics Product & Fee Rule CRUD ─────────
    const fcRes = await request(server)
      .post('/api/v1/fba/fc-addresses')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        fcCode: FC_CODE,
        countryCode: 'CA',
        provinceState: 'ON',
        city: 'Scarborough',
        postalCode: 'M1B 5K7',
        addressLine1: '6363 Millcreek Dr',
      });
    const lpRes = await request(server)
      .post('/api/v1/fba/logistics-products')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ code: LPROD_CODE, name: 'CA FBA LTL Express', transportMode: 'TRUCK', countryScope: 'CA', estimatedDays: 2 });
    const frRes = await request(server)
      .post('/api/v1/fba/fee-rules')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ code: FEERULE_CODE, name: 'FNSKU Custom Prep', feeCategory: 'LABEL_FNSKU', unitType: 'PER_UNIT', unitPrice: 1.5, currency: 'CAD' });
    check(
      'FBA Config: FC address, logistics product & fee rule created',
      (fcRes.status === 200 || fcRes.status === 201) &&
        (lpRes.status === 200 || lpRes.status === 201) &&
        (frRes.status === 200 || frRes.status === 201),
    );

    // ── 2. FBA Order Full Lifecycle + Unified Inventory Conservation ─
    const o1Res = await request(server)
      .post('/api/v1/fba/orders')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        warehouseId: wh.id,
        customerId: cust.id,
        fcCode: FC_CODE,
        amazonShipmentId: 'FBA17P3TEST',
        logisticsProductCode: LPROD_CODE,
        items: [{ productId: prod.id, fnsku: 'X001FBA001', requiredQty: 3 }],
      });
    const o1Id = o1Res.body?.data?.id as string;
    await request(server).post(`/api/v1/fba/orders/${o1Id}/allocate`).set('Authorization', `Bearer ${opToken}`);
    const invAlloc = await prisma.inventory.findUniqueOrThrow({ where: { id: inv.id } });

    await request(server).post(`/api/v1/fba/orders/${o1Id}/pick`).set('Authorization', `Bearer ${opToken}`).send({ completeAll: true });

    // S12 Pack Carton with 24.0 kg (> 22.7kg TEAM LIFT soft warning)
    const cPack = await request(server)
      .post(`/api/v1/fba/orders/${o1Id}/cartons`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ pieces: 3, lengthCm: 65, widthCm: 40, heightCm: 35, actualWeightKg: 24.0, markOrderPacked: true });
    const cartonNo = cPack.body?.data?.carton?.cartonNo as string;

    // S12 Remeasure carton to 23.2 kg -> delta = -0.8 kg
    const cRem = await request(server)
      .put(`/api/v1/fba/cartons/${cartonNo}/remeasure`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ lengthCm: 60, widthCm: 40, heightCm: 35, actualWeightKg: 23.2 });

    // S13 Verify labels & S15 Dispatch
    const lblRes = await request(server)
      .post(`/api/v1/fba/orders/${o1Id}/verify-labels`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ verifyAll: true });
    const dispRes = await request(server)
      .post(`/api/v1/fba/orders/${o1Id}/dispatch`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ carrier: 'Amazon LTL', trackingNo: `PRO-${TAG}-01` });
    const invDisp = await prisma.inventory.findUniqueOrThrow({ where: { id: inv.id } });

    // Detail includes OperationLog audit trail (FBA订单日志)
    const o1Detail = await request(server).get(`/api/v1/fba/orders/${o1Id}`).set('Authorization', `Bearer ${opToken}`);

    check(
      'FBA Order Lifecycle: allocates (-3), S12 packs (overweight+oversize alert), remeasures (-0.8kg), S13 labels, S15 dispatches (-3 total) & logs audit trail',
      invAlloc.availableQty === 17 &&
        invAlloc.frozenQty === 3 &&
        cPack.body?.data?.carton?.isOverweight === true &&
        cPack.body?.data?.carton?.isOversize === true &&
        Number(cRem.body?.data?.carton?.remeasureDeltaKg) === -0.8 &&
        lblRes.body?.data?.status === 'LABELED' &&
        dispRes.body?.data?.status === 'DISPATCHED' &&
        invDisp.availableQty === 17 &&
        invDisp.frozenQty === 0 &&
        invDisp.totalQty === 17 &&
        (o1Detail.body?.data?.logs ?? []).length >= 5,
      { invAlloc: invAlloc.availableQty, invDisp: invDisp.totalQty, delta: cRem.body?.data?.carton?.remeasureDeltaKg },
    );

    // Second FBA order cancelled releases frozen stock back to available
    const o2Res = await request(server)
      .post('/api/v1/fba/orders')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        warehouseId: wh.id,
        customerId: cust.id,
        fcCode: FC_CODE,
        items: [{ productId: prod.id, requiredQty: 4 }],
      });
    const o2Id = o2Res.body?.data?.id as string;
    await request(server).post(`/api/v1/fba/orders/${o2Id}/allocate`).set('Authorization', `Bearer ${opToken}`);
    await request(server).post(`/api/v1/fba/orders/${o2Id}/cancel`).set('Authorization', `Bearer ${saToken}`);
    const invCancel = await prisma.inventory.findUniqueOrThrow({ where: { id: inv.id } });
    check(
      'FBA Order Cancel: releases 4 frozen units back to available (17 -> 13 -> 17)',
      invCancel.availableQty === 17 && invCancel.frozenQty === 0 && invCancel.totalQty === 17,
    );

    // ── 3. FBA Manual Charges -> BillsService Live FBA_VAS_FEE ───────
    const ch1 = await request(server)
      .post('/api/v1/fba/charges')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ customerId: cust.id, fbaOrderId: o1Id, feeRuleCode: FEERULE_CODE, qty: 4 }); // 4 * 1.50 = 6.00
    const ch2 = await request(server)
      .post('/api/v1/fba/charges')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ customerId: cust.id, fbaOrderId: o1Id, feeName: 'Pallet Stretch Wrap', qty: 1, unitPrice: 19.0 }); // 19.00 -> total 25.00
    const period = new Date().toISOString().slice(0, 7);
    const billRes = await request(server)
      .post('/api/v1/bills/generate')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ customerId: cust.id, period });
    const fbaLine = (billRes.body?.data?.items ?? []).find((l: any) => l.feeType === 'FBA_VAS_FEE');
    check(
      'FBA Billing Integration: FbaChargeRecords ($6 + $19 = $25) appear as FBA_VAS_FEE in monthly bill',
      (ch1.status === 200 || ch1.status === 201) &&
        (ch2.status === 200 || ch2.status === 201) &&
        Boolean(fbaLine) &&
        Number(fbaLine.totalAmount) === 25,
      fbaLine,
    );

    // ── 4. FBA Transfer Full Chain + Exception/Resume + Direct Shortcut ─
    const t1Res = await request(server)
      .post('/api/v1/fba/transfers')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ warehouseId: wh.id, customerId: cust.id, fcCode: FC_CODE, expectedBoxes: 6, firstMileTrackingNo: 'FM-TRK-01' });
    const t1Id = t1Res.body?.data?.id as string;
    await request(server).post(`/api/v1/fba/transfers/${t1Id}/first-mile-receive`).set('Authorization', `Bearer ${opToken}`).send({ receivedBoxes: 6 });
    const exRes = await request(server)
      .post(`/api/v1/fba/transfers/${t1Id}/exception`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ type: 'DAMAGE', reason: '1 crushed outer carton' });
    const exId = exRes.body?.data?.exception?.id as string;
    await request(server)
      .post(`/api/v1/fba/transfers/exceptions/${exId}/resolve`)
      .set('Authorization', `Bearer ${saToken}`)
      .send({ action: 'RESUME', resolution: 'Repacked outer carton' });
    await request(server).post(`/api/v1/fba/transfers/${t1Id}/pack-label`).set('Authorization', `Bearer ${opToken}`).send({});
    await request(server).post(`/api/v1/fba/transfers/${t1Id}/first-mile-dispatch`).set('Authorization', `Bearer ${opToken}`).send({});
    await request(server).post(`/api/v1/fba/transfers/${t1Id}/last-mile-receive`).set('Authorization', `Bearer ${opToken}`).send({});
    await request(server).post(`/api/v1/fba/transfers/${t1Id}/last-mile-dispatch`).set('Authorization', `Bearer ${opToken}`).send({ trackingNo: 'LM-TRK-01' });
    const t1Done = await request(server).post(`/api/v1/fba/transfers/${t1Id}/complete`).set('Authorization', `Bearer ${opToken}`);

    // Same-warehouse direct shortcut: PACKED_LABELED -> LAST_MILE_DISPATCHED
    const t2Res = await request(server)
      .post('/api/v1/fba/transfers')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ warehouseId: wh.id, customerId: cust.id, fcCode: FC_CODE, expectedBoxes: 2 });
    const t2Id = t2Res.body?.data?.id as string;
    await request(server).post(`/api/v1/fba/transfers/${t2Id}/first-mile-receive`).set('Authorization', `Bearer ${opToken}`).send({});
    await request(server).post(`/api/v1/fba/transfers/${t2Id}/pack-label`).set('Authorization', `Bearer ${opToken}`).send({});
    const t2Direct = await request(server)
      .post(`/api/v1/fba/transfers/${t2Id}/last-mile-dispatch`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ carrier: 'Direct LTL', trackingNo: 'DIRECT-01' });

    check(
      'FBA Transfers: full 6-step lifecycle + exception/resume + same-warehouse direct last-mile shortcut',
      t1Done.body?.data?.status === 'COMPLETED' && t2Direct.body?.data?.status === 'LAST_MILE_DISPATCHED',
    );

    // ── 5. CUSTOMER Role Isolation ───────────────────────────────────
    const [c1, c2, c3, c4] = await Promise.all([
      request(server).get('/api/v1/fba/orders').set('Authorization', `Bearer ${custToken}`),
      request(server).get('/api/v1/fba/transfers').set('Authorization', `Bearer ${custToken}`),
      request(server).get('/api/v1/fba/fc-addresses').set('Authorization', `Bearer ${custToken}`),
      request(server).get('/api/v1/fba/charges').set('Authorization', `Bearer ${custToken}`),
    ]);
    check(
      'RBAC: CUSTOMER role isolated (403) across all FBA endpoints',
      [c1, c2, c3, c4].every((r) => r.status === 403),
      [c1.status, c2.status, c3.status, c4.status],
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
