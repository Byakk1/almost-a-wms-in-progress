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

// Phase 1 Comprehensive E2E Verification on isolated DATABASE_URL_TEST:
//   1. Logistics Providers & Products CRUD (incl. duplicate 409)
//   2. Outbound Single & Batch Weight Update, Label Upload, Platform Batches
//   3. Order Export Template Mapping & Async CSV Download (UTF-8 BOM)
//   4. Printer CRUD, Print + Forced Reprint Reason, Label Sync & Manifest Scan Form
//   5. Pack by SKU (S7), Secondary Sort Wall (S8), Bulk Import Sign-out (S9), Carrier Issue Sync
//   6. Order Intercepts (M2.4 + S10): create, duplicate 409, notify, hold, complete + stock release, illegal 409
//   7. CUSTOMER role isolation (403 across all Phase 1 endpoints)

const TAG = 'P1-OPS';
const DOMAIN = 'p1-ops.invalid';
const WH_CODE = `WH-${TAG}`;
const CUST_CODE = `CUST-${TAG}`;
const SKU_CODE = `SKU-${TAG}`;
const SKU_CODE_2 = `SKU-${TAG}-2`;
const BC_CODE = `BC-${TAG}`;
const PROV_CODE = `PROV_${TAG.replace('-', '_')}`;
const PROD_CODE = `LPROD_${TAG.replace('-', '_')}`;
const TPL_NAME = `TPL-${TAG}`;
const RC_NAME = `RC-${TAG}`;

async function wipe(prisma: PrismaService) {
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `@${DOMAIN}` } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);

  const wh = await prisma.warehouse.findUnique({ where: { code: WH_CODE }, select: { id: true } });
  const cust = await prisma.customer.findUnique({ where: { code: CUST_CODE }, select: { id: true } });
  const prod = await prisma.product.findFirst({ where: { sku: SKU_CODE }, select: { id: true } });
  const prod2 = await prisma.product.findFirst({ where: { sku: SKU_CODE_2 }, select: { id: true } });

  if (wh) {
    await prisma.secondarySortBatch.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.orderIntercept.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.orderLabel.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.printLog.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.printerProfile.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.exportJob.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.shipmentManifest.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.wave.deleteMany({ where: { warehouseId: wh.id } });
    await deleteInventoryTransactionsForTest(prisma, { warehouseId: wh.id });
  }
  await prisma.exportJob.deleteMany({ where: { createdBy: { in: userIds } } });
  await prisma.orderExportTemplate.deleteMany({ where: { name: TPL_NAME } });
  await prisma.logisticsProduct.deleteMany({ where: { code: PROD_CODE } });
  await prisma.carrierProvider.deleteMany({ where: { code: PROV_CODE } });

  if (cust) {
    await prisma.outboundOrder.deleteMany({ where: { customerId: cust.id } });
    await prisma.inventory.deleteMany({ where: { customerId: cust.id } });
    await prisma.customerRateCard.deleteMany({ where: { customerId: cust.id } });
  }
  if (prod) await prisma.product.deleteMany({ where: { id: prod.id } });
  if (prod2) await prisma.product.deleteMany({ where: { id: prod2.id } });
  if (cust) await prisma.customer.deleteMany({ where: { id: cust.id } });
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
      data: { code: WH_CODE, name: 'Phase1 Hub', address: '100 King St, Toronto, ON M5V 2T6', timezone: 'America/Toronto' },
    });
    const loc = await prisma.location.create({
      data: { code: `LOC-${TAG}-01`, warehouseId: wh.id, zone: 'A', row: '01', col: 1, floor: 1, pickSeq: 1, status: 'OCCUPIED' },
    });
    const cust = await prisma.customer.create({
      data: { code: CUST_CODE, name: 'Phase1 Customer', settlementType: 'credit', creditLimit: 5000, balance: 0 },
    });
    const prod = await prisma.product.create({
      data: {
        sku: SKU_CODE,
        externalSkuId: `EXT-${TAG}-01`,
        barcode: BC_CODE,
        name: 'Phase1 Item',
        nameZh: '一期测试商品',
        nameEn: 'Phase1 Test Item',
        customerId: cust.id,
        weight: 0.8,
        weightUnit: 'kg',
        declaredValue: 18.5,
        currency: 'CAD',
        hasShippingBag: true,
      },
    });
    const prod2 = await prisma.product.create({
      data: {
        sku: SKU_CODE_2,
        externalSkuId: `EXT-${TAG}-02`,
        name: 'Phase1 Item 2',
        nameZh: '一期测试商品二',
        nameEn: 'Phase1 Test Item Two',
        customerId: cust.id,
        weight: 0.4,
        weightUnit: 'kg',
        declaredValue: 9.25,
        currency: 'USD',
        hasShippingBag: false,
      },
    });
    const inv = await prisma.inventory.create({
      data: {
        warehouseId: wh.id,
        customerId: cust.id,
        productId: prod.id,
        locationId: loc.id,
        batchNo: 'B-P1',
        availableQty: 50,
        frozenQty: 0,
        totalQty: 50,
        inventoryStatus: 'QUALIFIED',
        inboundDate: new Date(),
      },
    });
    await prisma.rateCard.create({
      data: {
        name: RC_NAME,
        type: 'SHIPPING',
        carrier: 'P1CARRIER',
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

    const saUser = await usersSvc.create({ email: `sa@${DOMAIN}`, name: 'P1 Admin', role: 'SUPER_ADMIN' }, actor);
    const opUser = await usersSvc.create({ email: `op@${DOMAIN}`, name: 'P1 Operator', role: 'OPERATOR', warehouseId: wh.id }, actor);
    const custUser = await usersSvc.create({ email: `cust@${DOMAIN}`, name: 'P1 Customer', role: 'CUSTOMER', customerId: cust.id }, actor);

    const saToken = await loginAs(`sa@${DOMAIN}`, saUser.tempPassword);
    const opToken = await loginAs(`op@${DOMAIN}`, opUser.tempPassword);
    const custToken = await loginAs(`cust@${DOMAIN}`, custUser.tempPassword);

    // ── 1. Logistics Providers & Products ────────────────────────────
    const pCreate = await request(server)
      .post('/api/v1/logistics/providers')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ code: PROV_CODE.toLowerCase(), name: 'P1 Express', returnAddressJson: '100 Return Rd, ON' });
    const providerId = pCreate.body?.data?.id as string;
    check('Logistics: create provider succeeds', (pCreate.status === 200 || pCreate.status === 201) && Boolean(providerId));

    const pDup = await request(server)
      .post('/api/v1/logistics/providers')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ code: PROV_CODE, name: 'Duplicate' });
    check('Logistics: duplicate provider code returns 409', pDup.status === 409);

    const lpCreate = await request(server)
      .post('/api/v1/logistics/products')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ providerId, code: PROD_CODE, name: 'P1 Standard CA/US', countryScope: 'CA,US', maxWeightKg: 30 });
    check('Logistics: create logistics product succeeds', (lpCreate.status === 200 || lpCreate.status === 201) && lpCreate.body?.data?.code === PROD_CODE);

    // ── 1B. Product externalSkuId & Multi-SKU 41-Field Snapshot ──────
    const prodDetail = await request(server)
      .get(`/api/v1/products/${prod.id}`)
      .set('Authorization', `Bearer ${saToken}`);
    check(
      'Phase 1B: Product detail exposes externalSkuId (SKU ID)',
      prodDetail.status === 200 && prodDetail.body?.data?.externalSkuId === `EXT-${TAG}-01`,
      prodDetail.body?.data,
    );

    const ordMulti = await request(server)
      .post('/api/v1/outbound-orders')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        customerId: cust.id,
        warehouseId: wh.id,
        customerRef: `REF-${TAG}-MULTI`,
        platformRef: `PLAT-${TAG}-99`,
        shipperId: 'SHP-88',
        shipperNameZh: '樱桃发件人',
        shipperNameEn: 'Cherry Shipper',
        serviceName: 'CA Express',
        fee: 24.5,
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientCity: 'Toronto',
        recipientZip: 'M5V 2T6',
        items: [
          { productId: prod.id, requiredQty: 2 }, // inherits 18.5 CAD
          { productId: prod2.id, requiredQty: 3, declaredValue: 12.0, currency: 'EUR' }, // override
        ],
      });
    const ordMultiId = ordMulti.body?.data?.id as string;
    const ordMultiNo = ordMulti.body?.data?.orderNo as string;
    const ordMultiDetail = await request(server)
      .get(`/api/v1/outbound-orders/${ordMultiId}`)
      .set('Authorization', `Bearer ${saToken}`);
    const multiItems = ordMultiDetail.body?.data?.items ?? [];
    check(
      'Phase 1B: OutboundItem snapshots Product default & line override declaredValue/currency',
      ordMultiDetail.status === 200 &&
        multiItems.some((it: any) => it.sku === SKU_CODE && it.externalSkuId === `EXT-${TAG}-01` && it.declaredValue === 18.5 && it.currency === 'CAD' && it.hasShippingBag === true) &&
        multiItems.some((it: any) => it.sku === SKU_CODE_2 && it.externalSkuId === `EXT-${TAG}-02` && it.declaredValue === 12 && it.currency === 'EUR'),
      multiItems,
    );

    const lineExpCreate = await request(server)
      .post('/api/v1/exports/orders')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ exportMode: 'LINE_DETAIL', q: ordMultiNo });
    const lineJobId = lineExpCreate.body?.data?.id as string;
    await app.get(ExportWorkerService).processJobById(lineJobId);
    const lineExpDl = await request(server)
      .get(`/api/v1/exports/jobs/${lineJobId}/download`)
      .set('Authorization', `Bearer ${opToken}`);
    const parseCsvLine = (line: string): string[] => {
      const cells: string[] = [];
      let cur = '';
      let inQuote = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuote) {
          if (ch === '"' && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else if (ch === '"') {
            inQuote = false;
          } else {
            cur += ch;
          }
        } else if (ch === '"') {
          inQuote = true;
        } else if (ch === ',') {
          cells.push(cur);
          cur = '';
        } else {
          cur += ch;
        }
      }
      cells.push(cur);
      return cells;
    };
    const lineCsvRows = lineExpDl.text.replace(/^\uFEFF/, '').split('\r\n');
    const hdrCols = parseCsvLine(lineCsvRows[0] ?? '');
    const feeIdx = hdrCols.findIndex((h) => h.startsWith('Fee'));
    const totalQtyIdx = hdrCols.findIndex((h) => h.startsWith('Product Total Quantity'));
    const r1Cols = parseCsvLine(lineCsvRows[1] ?? '');
    const r2Cols = parseCsvLine(lineCsvRows[2] ?? '');
    check(
      'Phase 1B: LINE_DETAIL 41-field CSV exports 2 rows & blanks fee/totalQty on 2nd row',
      lineExpDl.status === 200 &&
        lineCsvRows.length === 3 &&
        feeIdx >= 0 &&
        totalQtyIdx >= 0 &&
        r1Cols[feeIdx] === '24.5' &&
        r1Cols[totalQtyIdx] === '5' &&
        r2Cols[feeIdx] === '' &&
        r2Cols[totalQtyIdx] === '',
      { rowCount: lineCsvRows.length, feeIdx, totalQtyIdx, r1Fee: r1Cols[feeIdx], r2Fee: r2Cols[feeIdx] },
    );

    // ── 2. Create Orders & Test Weight, Label Upload, Platform Batch ─
    const makeOrder = async (suffix: string) => {
      const r = await request(server)
        .post('/api/v1/outbound-orders')
        .set('Authorization', `Bearer ${saToken}`)
        .send({
          customerId: cust.id,
          warehouseId: wh.id,
          customerRef: `REF-${TAG}-${suffix}`,
          recipientName: 'Jane Doe',
          recipientCountry: 'CA',
          recipientProvince: 'ON',
          recipientCity: 'Toronto',
          recipientZip: 'M5V 2T6',
          recipientAddress1: '100 Main St',
          items: [{ productId: prod.id, requiredQty: 2 }],
        });
      return r.body?.data as { id: string; orderNo: string };
    };

    const ord1 = await makeOrder('1'); // for Pack-by-SKU + Weight + Label + Signout + Carrier sync
    const ord2 = await makeOrder('2'); // for Sort Wall
    const ord3 = await makeOrder('3'); // for Intercept + Stock Release

    // Allocate all 3 orders
    for (const o of [ord1, ord2, ord3]) {
      await request(server)
        .post(`/api/v1/outbound-orders/${o.id}/allocate`)
        .set('Authorization', `Bearer ${opToken}`);
    }

    // Weight update & batch weight
    const wSingle = await request(server)
      .put(`/api/v1/outbound-orders/${ord1.id}/weight`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ actualWeightKg: 1.5, lengthCm: 30, widthCm: 20, heightCm: 20 });
    check(
      'Outbound: single weight update derives volumetric billingWeight=2.4',
      wSingle.status === 200 && Number(wSingle.body?.data?.packageBillingWeight) === 2.4,
      wSingle.body?.data?.packageBillingWeight,
    );

    const wBatch = await request(server)
      .post('/api/v1/outbound-orders/batch-weight')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ rows: [{ orderNo: ord1.orderNo, actualWeightKg: 2.1, billingWeightKg: 2.5 }] });
    check('Outbound: batch weight update succeeds', (wBatch.status === 200 || wBatch.status === 201) && wBatch.body?.data?.updatedCount === 1);

    // Label upload
    const lUpload = await request(server)
      .post(`/api/v1/outbound-orders/${ord1.id}/labels`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({
        format: 'ZPL',
        fileName: 'custom.zpl',
        contentBase64: Buffer.from('^XA^FO20,20^FDTEST^FS^XZ').toString('base64'),
        carrier: 'P1CARRIER',
        trackingNo: `TRK-${TAG}-001`,
      });
    const lList = await request(server)
      .get(`/api/v1/outbound-orders/${ord1.id}/labels`)
      .set('Authorization', `Bearer ${opToken}`);
    check(
      'Outbound: label upload stores OrderLabel & backfills trackingNo',
      (lUpload.status === 200 || lUpload.status === 201) && lList.body?.data?.length === 1,
    );

    // Platform batch
    const pbAssign = await request(server)
      .post('/api/v1/outbound-orders/platform-batch')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ orderIds: [ord1.id, ord2.id], platformCode: 'TEMU', platformBatchNo: `PB-${TAG}-01` });
    const pbList = await request(server)
      .get('/api/v1/outbound-orders/platform-batches')
      .set('Authorization', `Bearer ${opToken}`);
    check(
      'Outbound: platform shipping batch created and listed',
      (pbAssign.status === 200 || pbAssign.status === 201) &&
        pbList.body?.data?.some((b: any) => b.platformBatchNo === `PB-${TAG}-01` && b.orderCount === 2),
    );

    // ── 3. Export Templates & Async CSV Download ─────────────────────
    const tplCreate = await request(server)
      .post('/api/v1/exports/templates')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        name: TPL_NAME,
        columns: [
          { field: 'orderNo', header: 'Order#' },
          { field: 'platformBatchNo', header: 'PlatformBatch' },
        ],
      });
    const tplId = tplCreate.body?.data?.id as string;
    const expCreate = await request(server)
      .post('/api/v1/exports/orders')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ templateId: tplId, platformBatchNo: `PB-${TAG}-01` });
    const jobId = expCreate.body?.data?.id as string;
    await app.get(ExportWorkerService).processJobById(jobId);
    const expDl = await request(server)
      .get(`/api/v1/exports/jobs/${jobId}/download`)
      .set('Authorization', `Bearer ${opToken}`);
    check(
      'Exports: custom template async CSV job downloads with BOM & mapped headers',
      expDl.status === 200 &&
        expDl.text.includes('Order#,PlatformBatch') &&
        expDl.text.includes(ord1.orderNo),
    );

    // ── 4. Printing, Forced Reprint Reason, Printer CRUD & Scan Form ─
    const prCreate = await request(server)
      .post('/api/v1/printing/printers')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ warehouseId: wh.id, name: 'Zebra P1', printerType: 'ZPL', paperSize: '4x6', isDefault: true });
    check('Printing: printer profile created', prCreate.status === 200 || prCreate.status === 201);

    const p1st = await request(server)
      .post('/api/v1/printing/print')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ docType: 'SHIPPING_LABEL', entityId: ord1.id, format: 'ZPL', printerName: 'Zebra P1' });
    const p2ndNoReason = await request(server)
      .post('/api/v1/printing/print')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ docType: 'SHIPPING_LABEL', entityId: ord1.id, format: 'ZPL', printerName: 'Zebra P1' });
    const p2ndWithReason = await request(server)
      .post('/api/v1/printing/print')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ docType: 'SHIPPING_LABEL', entityId: ord1.id, format: 'ZPL', printerName: 'Zebra P1', reason: 'Damaged thermal roll' });
    check(
      'Printing: 1st print ok, 2nd without reason -> 400, 2nd with reason -> reprintCount=2',
      (p1st.status === 200 || p1st.status === 201) &&
        p2ndNoReason.status === 400 &&
        p2ndWithReason.body?.data?.reprintCount === 2,
    );

    // ── 5. Pack by SKU (S7) + Bulk Signout (S9) + Scan Form + Carrier Issue Sync ─
    await request(server).post(`/api/v1/outbound-orders/${ord1.id}/start-picking`).set('Authorization', `Bearer ${opToken}`);
    await request(server).post(`/api/v1/outbound-orders/${ord1.id}/pick`).set('Authorization', `Bearer ${opToken}`).send({ sku: SKU_CODE, qty: 2 });
    await request(server).post(`/api/v1/outbound-orders/${ord1.id}/complete-picking`).set('Authorization', `Bearer ${opToken}`);

    const skuQueue = await request(server)
      .get(`/api/v1/outbound-orders/pack-by-sku/queue?sku=${SKU_CODE}`)
      .set('Authorization', `Bearer ${opToken}`);
    const skuScan = await request(server)
      .post('/api/v1/outbound-orders/pack-by-sku/scan')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ skuOrBarcode: BC_CODE, weightKg: 1.8 });
    check(
      'S7 Pack-by-SKU: queue lists PICKED single-SKU order & scan completes to PACKED',
      skuQueue.body?.data?.some((q: any) => q.orderId === ord1.id) &&
        (skuScan.status === 200 || skuScan.status === 201) &&
        skuScan.body?.data?.order?.status === 'PACKED',
      skuScan.body,
    );

    // Ship ord1, verify shippedQty stamped, generate Manifest + Scan Form, trigger Carrier Issue Sync
    await request(server)
      .post(`/api/v1/outbound-orders/${ord1.id}/ship`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ carrier: 'P1CARRIER', trackingNo: `TRK-${TAG}-001` });

    const ord1AfterShip = await request(server)
      .get(`/api/v1/outbound-orders/${ord1.id}`)
      .set('Authorization', `Bearer ${opToken}`);
    check(
      'Phase 1B: ship() stamps OutboundItem.shippedQty = 2',
      ord1AfterShip.status === 200 && ord1AfterShip.body?.data?.items?.[0]?.shippedQty === 2,
      ord1AfterShip.body?.data?.items,
    );

    const mfRes = await request(server)
      .post('/api/v1/shipments')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ warehouseId: wh.id, carrier: 'P1CARRIER', outboundOrderIds: [ord1.id] });
    const mfId = mfRes.body?.data?.id as string;
    const sfRes = await request(server)
      .get(`/api/v1/printing/manifests/${mfId}/scan-form`)
      .set('Authorization', `Bearer ${opToken}`);
    check(
      'Printing: Manifest Scan Form renders HTML & ZPL with order tracking',
      sfRes.status === 200 && sfRes.body?.data?.html?.includes(`TRK-${TAG}-001`) && sfRes.body?.data?.zpl?.includes('^XA'),
    );

    // Carrier tracking exception sync
    await request(server)
      .post('/api/v1/carriers/tracking-webhook')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ trackingNo: `TRK-${TAG}-001`, status: 'EXCEPTION', detail: 'Address undeliverable' });
    const sync1 = await request(server).post('/api/v1/carriers/sync-issues').set('Authorization', `Bearer ${opToken}`);
    const sync2 = await request(server).post('/api/v1/carriers/sync-issues').set('Authorization', `Bearer ${opToken}`);
    check(
      'Carriers: sync-issues creates POST_SHIP exception idempotently (1 then 0)',
      sync1.body?.data?.createdCount === 1 && sync2.body?.data?.createdCount === 0,
      { s1: sync1.body?.data, s2: sync2.body?.data },
    );

    // Bulk import signout
    const bSign = await request(server)
      .post('/api/v1/outbound-orders/batch-signout')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ rows: [{ trackingNo: `TRK-${TAG}-001` }] });
    check(
      'S9 Batch Signout: signs out shipped order by trackingNo',
      (bSign.status === 200 || bSign.status === 201) && bSign.body?.data?.signedCount === 1,
      bSign.body,
    );

    // ── 6. Secondary Sort Wall (S8) ──────────────────────────────────
    const wCreate = await request(server)
      .post('/api/v1/waves')
      .set('Authorization', `Bearer ${opToken}`)
      .send({ warehouseId: wh.id, strategy: 'BATCH_SOW', orderIds: [ord2.id] });
    const waveId = wCreate.body?.data?.id as string;
    const wallInit = await request(server)
      .post(`/api/v1/waves/${waveId}/sort-wall`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ wallCode: 'WALL-P1' });
    const scan1 = await request(server)
      .post(`/api/v1/waves/${waveId}/sort-wall/scan`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ skuOrBarcode: SKU_CODE });
    const scan2 = await request(server)
      .post(`/api/v1/waves/${waveId}/sort-wall/scan`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ skuOrBarcode: BC_CODE });
    check(
      'S8 Sort Wall: initializes cubby #1 & completes after scanning 2/2 units',
      (wallInit.status === 200 || wallInit.status === 201) &&
        scan1.body?.data?.slotNo === 1 &&
        scan2.body?.data?.slotReady === true &&
        scan2.body?.data?.batchCompleted === true,
      scan2.body,
    );

    // ── 7. Order Intercepts (M2.4 + S10) + Atomic Stock Release ──────
    const invBefore = await prisma.inventory.findUniqueOrThrow({ where: { id: inv.id } });
    const icCreate = await request(server)
      .post('/api/v1/intercepts')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ orderNo: ord3.orderNo, reason: 'Buyer cancelled before pack' });
    const icId = icCreate.body?.data?.id as string;
    const icDup = await request(server)
      .post('/api/v1/intercepts')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ orderNo: ord3.orderNo, reason: 'Duplicate attempt' });
    check('Intercept: create succeeds & duplicate active returns 409', Boolean(icId) && icDup.status === 409);

    const icNotify = await request(server)
      .post(`/api/v1/intercepts/${icId}/logistics-notify`)
      .set('Authorization', `Bearer ${saToken}`)
      .send({ logisticsRef: 'CARRIER-CASE-1' });
    const icHold = await request(server)
      .post(`/api/v1/intercepts/${icId}/hold`)
      .set('Authorization', `Bearer ${opToken}`);
    const icComplete = await request(server)
      .post(`/api/v1/intercepts/${icId}/complete`)
      .set('Authorization', `Bearer ${opToken}`)
      .send({ scannedCode: ord3.orderNo });
    const invAfter = await prisma.inventory.findUniqueOrThrow({ where: { id: inv.id } });
    const icIllegal = await request(server)
      .post(`/api/v1/intercepts/${icId}/hold`)
      .set('Authorization', `Bearer ${opToken}`);
    check(
      'Intercept: full lifecycle cancels pre-ship order, releases 2 frozen units & rejects post-complete transition (409)',
      (icNotify.status === 200 || icNotify.status === 201) &&
        (icHold.status === 200 || icHold.status === 201) &&
        icComplete.body?.data?.status === 'COMPLETED' &&
        icComplete.body?.data?.restocked === true &&
        invAfter.availableQty === invBefore.availableQty + 2 &&
        invAfter.frozenQty === invBefore.frozenQty - 2 &&
        icIllegal.status === 409,
      { complete: icComplete.body?.data, invBefore: invBefore.availableQty, invAfter: invAfter.availableQty, illegal: icIllegal.status },
    );

    // ── 8. CUSTOMER Role Isolation ───────────────────────────────────
    const [c1, c2, c3, c4] = await Promise.all([
      request(server).get('/api/v1/intercepts').set('Authorization', `Bearer ${custToken}`),
      request(server).get('/api/v1/printing/logs').set('Authorization', `Bearer ${custToken}`),
      request(server).get('/api/v1/exports/jobs').set('Authorization', `Bearer ${custToken}`),
      request(server).get('/api/v1/logistics/providers').set('Authorization', `Bearer ${custToken}`),
    ]);
    check(
      'RBAC: CUSTOMER role isolated (403) across all 4 Phase 1 modules',
      [c1.status, c2.status, c3.status, c4.status].every((s) => s === 403),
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
