import 'reflect-metadata';
import 'dotenv/config';
import { deleteInventoryTransactionsForTest } from './_test-db-guard';

import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';
import { ExportWorkerService } from '../src/exports/export-worker.service';

// Phase 2 Comprehensive E2E Verification on isolated DATABASE_URL_TEST:
//   1. Warehouse deep config: Zones, Location Types, Pick Carts, Packaging Material + Restock
//   2. SN Full-Chain Enforcement: Receive requires SN -> Pack blocks without SN -> Bind SN -> Complete Packing + Deduct Packaging -> Ship advances SN to SHIPPED
//   3. BillsService live integration: Generated monthly bill includes PACKAGING_MATERIAL fee line
//   4. Logistics Rules + ODA + Geo Alias + Address Validation: Auto-normalize province, detect ODA, auto-route, BLOCK hazardous ODA order (400)
//   5. Unclaimed Parcel Pool + Customer Portal Privacy Isolation: exact tracking lookup, no cross-tenant leak, claim -> approve -> convert to Receiving & Return
//   6. Master Data (Country / Currency / BankAccount) + Pickups -> TransitOrder + TransitDispatch bulk sign-out
//   7. 5 Operational Reports + G2 Async CSV Export
//   8. CUSTOMER role locked out (403) across all 6 new Phase 2 staff controllers

const TAG = 'P2-OPS';
const DOMAIN = 'p2-ops.invalid';
const WH_CODE = `WH-${TAG}`;
const CUST_CODE = `CUST-${TAG}`;
const CUST2_CODE = `CUST2-${TAG}`;
const SKU_SN = `SKU-SN-${TAG}`;
const SKU_HAZ = `SKU-HAZ-${TAG}`;
const RC_NAME = `RC-${TAG}`;
const RULE_ROUTE = `RULE-ROUTE-${TAG}`;
const RULE_BLOCK = `RULE-BLOCK-${TAG}`;
const BANK_CODE = `BANK-${TAG}`;

async function wipe(prisma: PrismaService) {
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `@${DOMAIN}` } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);

  const wh = await prisma.warehouse.findUnique({ where: { code: WH_CODE }, select: { id: true } });
  const custs = await prisma.customer.findMany({
    where: { code: { in: [CUST_CODE, CUST2_CODE] } },
    select: { id: true },
  });
  const custIds = custs.map((c) => c.id);
  const prods = await prisma.product.findMany({
    where: { sku: { in: [SKU_SN, SKU_HAZ] } },
    select: { id: true },
  });
  const prodIds = prods.map((p) => p.id);

  await prisma.logisticsRule.deleteMany({ where: { code: { in: [RULE_ROUTE, RULE_BLOCK] } } });
  await prisma.odaRemoteArea.deleteMany({ where: { postalPrefix: 'Z9Z' } });
  await prisma.geoRegionAlias.deleteMany({ where: { aliasName: 'ONTARIO_P2_TEST' } });
  await prisma.bankAccount.deleteMany({ where: { accountCode: BANK_CODE } });

  if (wh) {
    await prisma.productSerial.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.packagingConsumption.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.packagingMaterial.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.pickCart.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.warehouseZone.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.locationTypeConfig.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.unclaimedParcel.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.pickupOrder.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.transitDispatch.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.exportJob.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.putawayTask.deleteMany({ where: { warehouseId: wh.id } });
    await deleteInventoryTransactionsForTest(prisma, { warehouseId: wh.id });
  }
  await prisma.exportJob.deleteMany({ where: { createdBy: { in: userIds } } });

  if (custIds.length) {
    await prisma.customerBill.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.customerTransaction.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.returnOrder.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.transitOrder.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.receivingOrder.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.outboundOrder.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.inventory.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.customerRateCard.deleteMany({ where: { customerId: { in: custIds } } });
  }
  if (prodIds.length) await prisma.product.deleteMany({ where: { id: { in: prodIds } } });
  if (custIds.length) await prisma.customer.deleteMany({ where: { id: { in: custIds } } });
  await prisma.rateCard.deleteMany({ where: { name: RC_NAME } });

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
        name: 'Phase2 Hub',
        address: 'CA/ON/Toronto//100 King St///M5V 2T6',
        pickupAddress: 'Dock 3, 100 King St, Toronto',
        timezone: 'America/Toronto',
      },
    });
    const loc = await prisma.location.create({
      data: { code: `LOC-${TAG}-01`, warehouseId: wh.id, zone: 'A', row: '01', col: 1, floor: 1, pickSeq: 1, status: 'OCCUPIED' },
    });
    const cust = await prisma.customer.create({
      data: { code: CUST_CODE, name: 'Phase2 Customer', settlementType: 'credit', creditLimit: 5000, balance: 0 },
    });
    const cust2 = await prisma.customer.create({
      data: { code: CUST2_CODE, name: 'Phase2 Other Customer', settlementType: 'credit', creditLimit: 5000, balance: 0 },
    });
    const prodSn = await prisma.product.create({
      data: {
        sku: SKU_SN,
        name: 'Serialized Camera',
        customerId: cust.id,
        weight: 0.6,
        hasSerialNumber: true,
      },
    });
    const prodHaz = await prisma.product.create({
      data: {
        sku: SKU_HAZ,
        name: 'Hazardous Spray',
        customerId: cust.id,
        weight: 0.5,
        isHazardous: true,
        hazardCode: 'UN1950',
      },
    });
    await prisma.inventory.create({
      data: {
        warehouseId: wh.id,
        customerId: cust.id,
        productId: prodSn.id,
        locationId: loc.id,
        batchNo: 'B-P2',
        availableQty: 20,
        frozenQty: 0,
        totalQty: 20,
        inventoryStatus: 'QUALIFIED',
        inboundDate: new Date(),
      },
    });
    await prisma.rateCard.create({
      data: {
        name: RC_NAME,
        type: 'SHIPPING',
        carrier: 'P2CARRIER',
        currency: 'CAD',
        isDefault: true,
        status: 'ACTIVE',
        effectiveAt: new Date('2025-01-01T00:00:00Z'),
      },
    });

    const seedAdmin = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN', isActive: true } });
    if (!seedAdmin) throw new Error('No SUPER_ADMIN in test DB');
    const actor = { sub: seedAdmin.id, email: seedAdmin.email, role: 'SUPER_ADMIN', warehouseId: null };

    const loginAs = async (email: string, password: string) => {
      const res = await request(server).post('/api/v1/auth/login').send({ email, password });
      return res.body.data.accessToken as string;
    };

    const saUser = await usersSvc.create({ email: `sa@${DOMAIN}`, name: 'P2 Admin', role: 'SUPER_ADMIN' }, actor);
    const opUser = await usersSvc.create({ email: `op@${DOMAIN}`, name: 'P2 Operator', role: 'OPERATOR', warehouseId: wh.id }, actor);
    const custUser = await usersSvc.create({ email: `cust@${DOMAIN}`, name: 'P2 Customer', role: 'CUSTOMER', customerId: cust.id }, actor);
    const cust2User = await usersSvc.create({ email: `cust2@${DOMAIN}`, name: 'P2 Customer 2', role: 'CUSTOMER', customerId: cust2.id }, actor);

    const saToken = await loginAs(`sa@${DOMAIN}`, saUser.tempPassword);
    const opToken = await loginAs(`op@${DOMAIN}`, opUser.tempPassword);
    const custToken = await loginAs(`cust@${DOMAIN}`, custUser.tempPassword);
    const cust2Token = await loginAs(`cust2@${DOMAIN}`, cust2User.tempPassword);

    // ── 1. Warehouse Config (Zone, LocationType, PickCart, Packaging) ─
    const zRes = await request(server)
      .post('/api/v1/warehouse-config/zones')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ warehouseId: wh.id, code: 'Z-PICK', name: 'Fast Pick Zone', zoneType: 'PICK' });
    const ltRes = await request(server)
      .post('/api/v1/warehouse-config/location-types')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ warehouseId: wh.id, code: 'SHELF-S', name: 'Small Shelf', lengthCm: 60, widthCm: 40, heightCm: 40, maxWeightKg: 50 });
    const cartRes = await request(server)
      .post('/api/v1/warehouse-config/pick-carts')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ warehouseId: wh.id, code: 'CART-01', name: '12-Slot Cart', slotCount: 12 });
    const pkgRes = await request(server)
      .post('/api/v1/warehouse-config/packaging')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ warehouseId: wh.id, code: 'BOX-P2', name: 'Medium Carton', unitPrice: 3.5, currency: 'CAD', stockQty: 10 });
    const materialId = pkgRes.body?.data?.id as string;
    const restockRes = await request(server)
      .post(`/api/v1/warehouse-config/packaging/${materialId}/restock`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ qty: 5 });
    check(
      'WarehouseConfig: zone, locationType, pickCart & packaging restock (10->15)',
      (zRes.status === 200 || zRes.status === 201) &&
        (ltRes.status === 200 || ltRes.status === 201) &&
        (cartRes.status === 200 || cartRes.status === 201) &&
        restockRes.body?.data?.stockQty === 15,
    );

    // ── 2. SN Full-Chain Enforcement (Receive -> Pack -> Ship) + Packaging Billing ─
    const recCreate = await request(server)
      .post('/api/v1/receiving-orders')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        customerId: cust.id,
        warehouseId: wh.id,
        expectedQuantity: 2,
        items: [{ productId: prodSn.id, expectedQty: 2 }],
      });
    const recId = recCreate.body?.data?.id as string;
    await request(server).post(`/api/v1/receiving-orders/${recId}/arrive`).set('Authorization', `Bearer ${opToken}`);
    await request(server).post(`/api/v1/receiving-orders/${recId}/check`).set('Authorization', `Bearer ${opToken}`);

    const recNoSn = await request(server)
      .post(`/api/v1/receiving-orders/${recId}/receive`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ sku: SKU_SN, qty: 2 });
    const recWithSn = await request(server)
      .post(`/api/v1/receiving-orders/${recId}/receive`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ sku: SKU_SN, qty: 2, serialNos: [`SN-${TAG}-A1`, `SN-${TAG}-A2`] });
    check(
      'SN Receive: blocks without SN (400) and succeeds with 2 unique SNs',
      recNoSn.status === 400 && (recWithSn.status === 200 || recWithSn.status === 201),
      { noSn: recNoSn.status, withSn: recWithSn.status },
    );

    // Create outbound order for 2 units of serialized SKU
    const ordRes = await request(server)
      .post('/api/v1/outbound-orders')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        customerId: cust.id,
        warehouseId: wh.id,
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientZip: 'M5V 2T6',
        fee: 14.0,
        items: [{ productId: prodSn.id, requiredQty: 2 }],
      });
    const ordId = ordRes.body?.data?.id as string;
    await request(server).post(`/api/v1/outbound-orders/${ordId}/allocate`).set('Authorization', `Bearer ${opToken}`);
    await request(server).post(`/api/v1/outbound-orders/${ordId}/start-picking`).set('Authorization', `Bearer ${opToken}`);
    await request(server).post(`/api/v1/outbound-orders/${ordId}/pick`).set('Authorization', `Bearer ${opToken}`).send({ sku: SKU_SN, qty: 2 });
    await request(server).post(`/api/v1/outbound-orders/${ordId}/complete-picking`).set('Authorization', `Bearer ${opToken}`);
    await request(server).post(`/api/v1/outbound-orders/${ordId}/start-packing`).set('Authorization', `Bearer ${opToken}`);
    await request(server).post(`/api/v1/outbound-orders/${ordId}/pack`).set('Authorization', `Bearer ${opToken}`).send({ sku: SKU_SN, qty: 2 });

    // Try completePacking BEFORE binding SN -> must return 400!
    const packNoSn = await request(server)
      .post(`/api/v1/outbound-orders/${ordId}/complete-packing`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ actualWeightKg: 1.4 });
    // Bind both SNs
    const bindSn = await request(server)
      .post('/api/v1/serials/bind-outbound')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ outboundOrderId: ordId, serialNos: [`SN-${TAG}-A1`, `SN-${TAG}-A2`] });
    // Now completePacking WITH 2 cartons of BOX-P2 ($3.50 x 2 = $7.00)
    const packOk = await request(server)
      .post(`/api/v1/outbound-orders/${ordId}/complete-packing`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ actualWeightKg: 1.4, packagingMaterials: [{ materialId, qty: 2 }] });
    // Ship order -> SNs must become SHIPPED
    const shipOk = await request(server)
      .post(`/api/v1/outbound-orders/${ordId}/ship`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ carrier: 'P2CARRIER', trackingNo: `TRK-${TAG}-01` });
    const snLedger = await request(server)
      .get(`/api/v1/serials?outboundOrderId=${ordId}`)
      .set('Authorization', `Bearer ${opToken}`);
    const pkgAfter = await prisma.packagingMaterial.findUniqueOrThrow({ where: { id: materialId } });
    check(
      'SN Pack/Ship & Packaging Deduct: blocks w/o SN (400), binds SN, deducts 2 cartons (15->13), ships SNs',
      packNoSn.status === 400 &&
        (bindSn.status === 200 || bindSn.status === 201) &&
        (packOk.status === 200 || packOk.status === 201) &&
        (shipOk.status === 200 || shipOk.status === 201) &&
        pkgAfter.stockQty === 13 &&
        (snLedger.body?.data ?? []).every((s: any) => s.status === 'SHIPPED') &&
        (snLedger.body?.data ?? []).length === 2,
      { packNoSn: packNoSn.status, stock: pkgAfter.stockQty, sns: snLedger.body?.data?.length },
    );

    // ── 3. BillsService Live Packaging Fee Integration ───────────────
    const nowPeriod = new Date().toISOString().slice(0, 7);
    const billRes = await request(server)
      .post('/api/v1/bills/generate')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ customerId: cust.id, period: nowPeriod });
    const pkgBillLine = (billRes.body?.data?.items ?? []).find((l: any) => l.feeType === 'PACKAGING_MATERIAL');
    check(
      'Billing Integration: monthly bill includes PACKAGING_MATERIAL line ($7.00)',
      (billRes.status === 200 || billRes.status === 201) &&
        Boolean(pkgBillLine) &&
        Number(pkgBillLine.totalAmount) === 7,
      pkgBillLine,
    );

    // ── 4. Logistics Rules, ODA, Geo Alias & Auto-Route / Block ──────
    await request(server)
      .post('/api/v1/logistics/oda-areas/bulk-import')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ countryCode: 'CA', surchargeAmount: 25, currency: 'CAD', prefixesText: 'Z9Z' });
    await request(server)
      .post('/api/v1/logistics/geo-aliases')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ countryCode: 'CA', canonicalCode: 'ON', aliasName: 'ONTARIO_P2_TEST' });
    await request(server)
      .post('/api/v1/logistics/rules')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        code: RULE_ROUTE,
        name: 'Auto Route ODA CA',
        priority: 10,
        action: 'ASSIGN_PRODUCT',
        conditions: { countryCodes: ['CA'], odaOnly: true },
        targetCarrier: 'P2CARRIER',
        targetServiceName: 'P2 Remote Express',
      });
    await request(server)
      .post('/api/v1/logistics/rules')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        code: RULE_BLOCK,
        name: 'Block Hazmat ODA',
        priority: 5,
        action: 'BLOCK',
        conditions: { hazardousOnly: true, odaOnly: true },
        blockReason: 'ODA偏远地区禁运危险品',
      });

    const ordAutoRoute = await request(server)
      .post('/api/v1/outbound-orders')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        customerId: cust.id,
        warehouseId: wh.id,
        recipientCountry: 'CA',
        recipientProvince: 'ONTARIO_P2_TEST',
        recipientZip: 'Z9Z 1A1',
        items: [{ productId: prodSn.id, requiredQty: 1 }],
      });
    const ordBlocked = await request(server)
      .post('/api/v1/outbound-orders')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        customerId: cust.id,
        warehouseId: wh.id,
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientZip: 'Z9Z 1A1',
        items: [{ productId: prodHaz.id, requiredQty: 1 }],
      });
    check(
      'Logistics Rules: normalizes alias->ON, flags ODA, auto-routes carrier, blocks Hazmat ODA (400)',
      (ordAutoRoute.status === 200 || ordAutoRoute.status === 201) &&
        ordAutoRoute.body?.data?.recipientProvince === 'ON' &&
        ordAutoRoute.body?.data?.isOdaRemote === true &&
        ordAutoRoute.body?.data?.carrier === 'P2CARRIER' &&
        ordBlocked.status === 400,
      { route: ordAutoRoute.body?.data?.carrier, oda: ordAutoRoute.body?.data?.isOdaRemote, blocked: ordBlocked.status },
    );

    // ── 5. Unclaimed Parcel + Customer Portal Exact Lookup + Dual Convert ─
    const uc1 = await request(server)
      .post('/api/v1/unclaimed')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ warehouseId: wh.id, trackingNo: `UC-TRK-${TAG}-1`, carrier: 'UPS', weightKg: 1.2, tempLocationCode: 'HOLD-1' });
    const uc1Id = uc1.body?.data?.id as string;
    const uc2 = await request(server)
      .post('/api/v1/unclaimed')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ warehouseId: wh.id, trackingNo: `UC-TRK-${TAG}-2`, carrier: 'UPS', weightKg: 0.9 });
    const uc2Id = uc2.body?.data?.id as string;

    // Customer 1 looks up by exact tracking and submits claim
    const pLookup = await request(server)
      .get(`/api/v1/portal/unclaimed/lookup?trackingNo=UC-TRK-${TAG}-1`)
      .set('Authorization', `Bearer ${custToken}`);
    const pClaim = await request(server)
      .post(`/api/v1/portal/unclaimed/${uc1Id}/claim`)
      .set('Authorization', `Bearer ${custToken}`)
      .send({ claimNote: 'This is our sample box' });
    // Customer 2 must NOT see Customer 1's claimed parcel!
    const pOtherLookup = await request(server)
      .get(`/api/v1/portal/unclaimed/lookup?trackingNo=UC-TRK-${TAG}-1`)
      .set('Authorization', `Bearer ${cust2Token}`);
    // Staff approves claim & converts uc1 -> ReceivingOrder, uc2 -> ReturnOrder
    await request(server)
      .post(`/api/v1/unclaimed/${uc1Id}/claim`)
      .set('Authorization', `Bearer ${saToken}`)
      .send({ customerId: cust.id });
    const convRec = await request(server)
      .post(`/api/v1/unclaimed/${uc1Id}/convert-receiving`)
      .set('Authorization', `Bearer ${saToken}`)
      .send({ items: [{ productId: prodSn.id, qty: 2 }] });
    await request(server)
      .post(`/api/v1/unclaimed/${uc2Id}/claim`)
      .set('Authorization', `Bearer ${saToken}`)
      .send({ customerId: cust.id });
    const convRet = await request(server)
      .post(`/api/v1/unclaimed/${uc2Id}/convert-return`)
      .set('Authorization', `Bearer ${saToken}`)
      .send({ items: [{ productId: prodSn.id, qty: 1 }] });
    check(
      'Unclaimed & Portal Isolation: exact lookup, cross-tenant hidden, dual convert (Receiving & Return)',
      (pLookup.body?.data ?? []).length === 1 &&
        (pClaim.status === 200 || pClaim.status === 201) &&
        (pOtherLookup.body?.data ?? []).length === 0 &&
        Boolean(convRec.body?.data?.receivingOrder?.receivingNo) &&
        Boolean(convRet.body?.data?.returnOrder?.returnNo),
    );

    // ── 6. Master Data + Pickups -> Transit -> TransitDispatch ───────
    const bankRes = await request(server)
      .post('/api/v1/master-data/bank-accounts')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        accountCode: BANK_CODE,
        bankName: 'RBC Royal Bank',
        accountName: 'Cherry Logistics Inc.',
        accountNo: '0001234567',
        currencyCode: 'CAD',
        countryCode: 'CA',
        swiftCode: 'ROYCCAT2',
      });
    const puCreate = await request(server)
      .post('/api/v1/transit-ops/pickups')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        warehouseId: wh.id,
        customerId: cust.id,
        contactName: 'Alice',
        contactPhone: '416-555-0100',
        pickupAddress: '200 Bay St, Toronto',
        scheduledDate: new Date().toISOString().slice(0, 10),
        expectedBoxes: 2,
      });
    const puId = puCreate.body?.data?.id as string;
    await request(server).post(`/api/v1/transit-ops/pickups/${puId}/schedule`).set('Authorization', `Bearer ${opToken}`).send({ driverName: 'Bob', vehicleNo: 'ON-TRK-99' });
    await request(server).post(`/api/v1/transit-ops/pickups/${puId}/pick-up`).set('Authorization', `Bearer ${opToken}`);
    const puConv = await request(server).post(`/api/v1/transit-ops/pickups/${puId}/convert-transit`).set('Authorization', `Bearer ${opToken}`);
    const trId = puConv.body?.data?.transitOrder?.id as string;

    // Create & measure a transit box, then consolidate into TransitDispatch and dispatch!
    const boxCreate = await request(server)
      .post('/api/v1/boxes')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ transitOrderId: trId, count: 1, pieces: 5 });
    const boxRow = boxCreate.body?.data?.[0];
    await request(server)
      .put(`/api/v1/boxes/${boxRow.boxNo}/measure`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ length: 40, width: 30, height: 20, actualWeight: 4.5 });
    const tdCreate = await request(server)
      .post('/api/v1/transit-ops/dispatches')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ warehouseId: wh.id, carrier: 'Linehaul-P2', boxIds: [boxRow.id] });
    const tdId = tdCreate.body?.data?.id as string;
    const tdDisp = await request(server)
      .post(`/api/v1/transit-ops/dispatches/${tdId}/dispatch`)
      .set('Authorization', `Bearer ${opToken}`);
    const boxAfterDisp = await prisma.box.findUniqueOrThrow({ where: { id: boxRow.id } });
    check(
      'MasterData & TransitOps: BankAccount created, Pickup->TransitOrder, TransitDispatch signs out box',
      (bankRes.status === 200 || bankRes.status === 201) &&
        Boolean(trId) &&
        tdDisp.body?.data?.status === 'DISPATCHED' &&
        boxAfterDisp.status === 'SIGNED_OUT',
    );

    // ── 7. 5 Operational Reports + G2 Async CSV Export ───────────────
    const [r1, r2, r3, r4, r5, rExp] = await Promise.all([
      request(server).get('/api/v1/reports/daily-summary').set('Authorization', `Bearer ${opToken}`),
      request(server).get('/api/v1/reports/daily-shipments').set('Authorization', `Bearer ${opToken}`),
      request(server).get('/api/v1/reports/daily-shipping-fees').set('Authorization', `Bearer ${opToken}`),
      request(server).get('/api/v1/reports/inbound-details').set('Authorization', `Bearer ${opToken}`),
      request(server).get('/api/v1/reports/sku-turnover').set('Authorization', `Bearer ${opToken}`),
      request(server)
        .post('/api/v1/reports/export')
        .set('Authorization', `Bearer ${opToken}`)
        .send({ reportType: 'SKU_TURNOVER', customerId: cust.id }),
    ]);
    const expJobId = rExp.body?.data?.id as string;
    await app.get(ExportWorkerService).processJobById(expJobId);
    const expDl = await request(server)
      .get(`/api/v1/exports/jobs/${expJobId}/download`)
      .set('Authorization', `Bearer ${opToken}`);
    check(
      'Reports: all 5 operational reports return 200 & export CSV downloads via G2',
      [r1, r2, r3, r4, r5].every((r) => r.status === 200 && Array.isArray(r.body?.data)) &&
        expDl.status === 200 &&
        expDl.text.includes(SKU_SN),
    );

    // ── 8. CUSTOMER Role Isolation (403 across all 6 new modules) ────
    const staffEndpoints = await Promise.all([
      request(server).get('/api/v1/warehouse-config/zones').set('Authorization', `Bearer ${custToken}`),
      request(server).get('/api/v1/serials').set('Authorization', `Bearer ${custToken}`),
      request(server).get('/api/v1/unclaimed').set('Authorization', `Bearer ${custToken}`),
      request(server).get('/api/v1/master-data/countries').set('Authorization', `Bearer ${custToken}`),
      request(server).get('/api/v1/transit-ops/pickups').set('Authorization', `Bearer ${custToken}`),
      request(server).get('/api/v1/reports/daily-summary').set('Authorization', `Bearer ${custToken}`),
    ]);
    check(
      'RBAC: CUSTOMER role isolated (403) across all 6 Phase 2 staff modules',
      staffEndpoints.every((r) => r.status === 403),
      staffEndpoints.map((r) => r.status),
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
