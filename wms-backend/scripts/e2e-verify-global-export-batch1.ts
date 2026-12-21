import 'reflect-metadata';
import 'dotenv/config';
import { deleteInventoryTransactionsForTest } from './_test-db-guard';

import * as ExcelJS from 'exceljs';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';
import { ExportWorkerService } from '../src/exports/export-worker.service';
import { LocalDiskExportStorage } from '../src/exports/export-storage.service';

const TAG = 'GEXP-B1';
const DOMAIN = 'gexp-b1.invalid';
const WH1_CODE = `WH1-${TAG}`;
const WH2_CODE = `WH2-${TAG}`;
const CUST_CODE = `CUST-${TAG}`;
const SKU_CODE = `SKU-${TAG}`;

async function wipe(prisma: PrismaService, storage: LocalDiskExportStorage) {
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `@${DOMAIN}` } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);
  const warehouses = await prisma.warehouse.findMany({
    where: { code: { in: [WH1_CODE, WH2_CODE] } },
    select: { id: true },
  });
  const whIds = warehouses.map((w) => w.id);

  const jobs = await prisma.exportJob.findMany({
    where: {
      OR: [
        ...(userIds.length ? [{ createdBy: { in: userIds } }] : []),
        ...(whIds.length ? [{ warehouseId: { in: whIds } }] : []),
      ],
    },
    select: { id: true, storageKey: true },
  });
  for (const j of jobs) {
    if (j.storageKey) await storage.delete(j.storageKey);
  }
  if (jobs.length) {
    await prisma.exportJob.deleteMany({ where: { id: { in: jobs.map((j) => j.id) } } });
  }

  if (whIds.length) {
    await prisma.stockCount.deleteMany({ where: { warehouseId: { in: whIds } } });
    await deleteInventoryTransactionsForTest(prisma, { warehouseId: { in: whIds } });
    await prisma.outboundOrder.deleteMany({ where: { warehouseId: { in: whIds } } });
    await prisma.receivingOrder.deleteMany({ where: { warehouseId: { in: whIds } } });
    await prisma.inventory.deleteMany({ where: { warehouseId: { in: whIds } } });
    await prisma.location.deleteMany({ where: { warehouseId: { in: whIds } } });
  }
  const cust = await prisma.customer.findUnique({ where: { code: CUST_CODE }, select: { id: true } });
  if (cust) {
    await prisma.product.deleteMany({ where: { customerId: cust.id } });
  }
  if (userIds.length) {
    await prisma.operationLog.deleteMany({ where: { operatorId: { in: userIds } } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  if (cust) await prisma.customer.delete({ where: { id: cust.id } });
  if (whIds.length) await prisma.warehouse.deleteMany({ where: { id: { in: whIds } } });
}

async function main() {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = mod.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
  await app.init();
  await app.listen(0, '127.0.0.1');
  const server = app.getHttpServer();

  const prisma = app.get(PrismaService);
  const usersSvc = app.get(UsersService);
  const worker = app.get(ExportWorkerService);
  const storage = app.get(LocalDiskExportStorage);

  let passed = 0;
  let failed = 0;
  const check = (name: string, cond: boolean, detail?: unknown) => {
    if (cond) {
      passed += 1;
      console.log(`  PASS  ${name}`);
    } else {
      failed += 1;
      console.error(`  FAIL  ${name}`, detail ?? '');
    }
  };

  try {
    await wipe(prisma, storage);

    const wh1 = await prisma.warehouse.create({
      data: { code: WH1_CODE, name: 'Toronto Test WH', timezone: 'America/Toronto' },
    });
    const wh2 = await prisma.warehouse.create({
      data: { code: WH2_CODE, name: 'Vancouver Test WH', timezone: 'UTC' },
    });
    const cust = await prisma.customer.create({
      data: { code: CUST_CODE, name: 'Global Export Test Customer' },
    });
    const prod = await prisma.product.create({
      data: { sku: SKU_CODE, externalSkuId: '940011189922345601', name: 'Test SKU', customerId: cust.id, safetyStock: 100 },
    });
    const prodOk = await prisma.product.create({
      data: { sku: `${SKU_CODE}-OK`, name: 'Sufficient Multi-Bin SKU', customerId: cust.id, safetyStock: 100 },
    });
    const loc1 = await prisma.location.create({
      data: { code: `LOC1-${TAG}`, warehouseId: wh1.id, zone: 'A' },
    });
    const loc2 = await prisma.location.create({
      data: { code: `LOC2-${TAG}`, warehouseId: wh1.id, zone: 'A' },
    });
    const inv1 = await prisma.inventory.create({
      data: {
        warehouseId: wh1.id,
        customerId: cust.id,
        productId: prod.id,
        locationId: loc1.id,
        availableQty: 40,
        frozenQty: 0,
        totalQty: 40,
        inboundDate: new Date(Date.now() - 10 * 86_400_000),
      },
    });
    await prisma.inventory.create({
      data: {
        warehouseId: wh1.id,
        customerId: cust.id,
        productId: prod.id,
        locationId: loc2.id,
        availableQty: 40,
        frozenQty: 0,
        totalQty: 40,
        inboundDate: new Date(Date.now() - 8 * 86_400_000),
      },
    });
    // Sufficient multi-bin SKU: 60 + 60 = 120 >= safetyStock(100), each bin < 100
    await prisma.inventory.createMany({
      data: [
        { warehouseId: wh1.id, customerId: cust.id, productId: prodOk.id, locationId: loc1.id, availableQty: 60, frozenQty: 0, totalQty: 60 },
        { warehouseId: wh1.id, customerId: cust.id, productId: prodOk.id, locationId: loc2.id, availableQty: 60, frozenQty: 0, totalQty: 60 },
      ],
    });
    await prisma.inventoryTransaction.create({
      data: {
        warehouseId: wh1.id,
        customerId: cust.id,
        productId: prod.id,
        locationId: loc1.id,
        type: 'ADJUST',
        qtyBefore: 55,
        qtyChange: -5,
        qtyAfter: 50,
        refType: 'MANUAL_ADJUST',
        refNo: `ADJ-${TAG}`,
        reason: 'Negative qty test',
        operatorName: 'tester',
      },
    });
    const ord = await prisma.outboundOrder.create({
      data: {
        orderNo: `OUT-${TAG}-001`,
        warehouseId: wh1.id,
        customerId: cust.id,
        status: 'SHIPPED',
        creator: 'alice_creator',
        trackingNo: '940011189922345678',
        recipientName: '=1+1',
        fee: -12.34,
        shippedAt: new Date('2026-12-10T15:00:00Z'),
        items: {
          create: [
            { productId: prod.id, requiredQty: 2, shippedQty: 2 },
            { productId: prodOk.id, requiredQty: 1, shippedQty: 1 },
          ],
        },
      },
    });
    await prisma.outboundException.create({
      data: {
        exceptionNo: `EXC-${TAG}-001`,
        outboundOrderId: ord.id,
        type: 'DAMAGE',
        stage: 'PRE_SHIP',
        reason: 'Box dented',
        status: 'OPEN',
      },
    });
    await prisma.stockCount.create({
      data: {
        countNo: `SC-${TAG}-001`,
        warehouseId: wh1.id,
        type: 'CYCLE',
        blind: true,
        status: 'COUNTING',
        lines: {
          create: [
            {
              inventoryId: inv1.id,
              locationId: loc1.id,
              productId: prod.id,
              customerId: cust.id,
              snapshotQty: 50,
              countedQty: 48,
              finalQty: 48,
              varianceQty: -2,
              status: 'COUNTED',
            },
          ],
        },
      },
    });
    await prisma.receivingOrder.create({
      data: {
        receivingNo: `IN-${TAG}-001`,
        warehouseId: wh1.id,
        customerId: cust.id,
        expectedQuantity: 10,
        actualQuantity: 10,
        status: 'COMPLETED',
        items: { create: [{ productId: prod.id, expectedQty: 10, receivedQty: 10 }] },
      },
    });

    const seedAdmin = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN', isActive: true } });
    if (!seedAdmin) throw new Error('No SUPER_ADMIN in test DB');
    const seedActor = { sub: seedAdmin.id, email: seedAdmin.email, role: 'SUPER_ADMIN', warehouseId: null };
    const saUser = await usersSvc.create({ email: `sa@${DOMAIN}`, name: 'SA', role: 'SUPER_ADMIN' }, seedActor);
    const wh1User = await usersSvc.create({ email: `wh1@${DOMAIN}`, name: 'WH1', role: 'WAREHOUSE_ADMIN', warehouseId: wh1.id }, seedActor);
    const wh2User = await usersSvc.create({ email: `wh2@${DOMAIN}`, name: 'WH2', role: 'WAREHOUSE_ADMIN', warehouseId: wh2.id }, seedActor);
    const op1User = await usersSvc.create({ email: `op1@${DOMAIN}`, name: 'OP1', role: 'OPERATOR', warehouseId: wh1.id }, seedActor);
    const op2User = await usersSvc.create({ email: `op2@${DOMAIN}`, name: 'OP2', role: 'OPERATOR', warehouseId: wh1.id }, seedActor);
    const custUser = await usersSvc.create({ email: `cust@${DOMAIN}`, name: 'CUST', role: 'CUSTOMER', customerId: cust.id }, seedActor);

    const login = async (email: string, password: string) => {
      const r = await request(server).post('/api/v1/auth/login').send({ email, password });
      return r.body?.data?.accessToken as string;
    };
    const [saToken, wh1Token, wh2Token, op1Token, op2Token, custToken] = await Promise.all([
      login(`sa@${DOMAIN}`, saUser.tempPassword),
      login(`wh1@${DOMAIN}`, wh1User.tempPassword),
      login(`wh2@${DOMAIN}`, wh2User.tempPassword),
      login(`op1@${DOMAIN}`, op1User.tempPassword),
      login(`op2@${DOMAIN}`, op2User.tempPassword),
      login(`cust@${DOMAIN}`, custUser.tempPassword),
    ]);

    // 1. SUPER_ADMIN creates OUTBOUND_ORDER XLSX filtered by creator
    const saOrderExp = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        entityType: 'OUTBOUND_ORDER',
        fileFormat: 'XLSX',
        filters: { creator: 'alice_creator' },
      });
    const saJobId = saOrderExp.body?.data?.id as string;
    check('Create OUTBOUND_ORDER XLSX returns PENDING with totalMatched=1', saOrderExp.status === 201 && saOrderExp.body?.data?.status === 'PENDING' && saOrderExp.body?.data?.totalMatched === 1, saOrderExp.body);

    await worker.processJobById(saJobId);

    const saDl = await request(server)
      .get(`/api/v1/exports/jobs/${saJobId}/download`)
      .set('Authorization', `Bearer ${saToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(saDl.body as any);
    const ws = wb.getWorksheet('Outbound Orders')!;
    const headers = (ws.getRow(1).values as any[]).slice(1);
    const row2 = ws.getRow(2);
    const trkIdx = headers.findIndex((h) => String(h).includes('主跟踪号')) + 1;
    const rcptIdx = headers.findIndex((h) => String(h).includes('收件人')) + 1;
    const feeIdx = headers.findIndex((h) => String(h).includes('Fee')) + 1;
    check(
      'XLSX preserves 18-digit trackingNo as text (@), plain "=1+1" without apostrophe, and numeric -12.34',
      saDl.status === 200 &&
        String(saDl.headers['content-type']).includes('spreadsheetml') &&
        row2.getCell(trkIdx).value === '940011189922345678' &&
        row2.getCell(trkIdx).numFmt === '@' &&
        row2.getCell(rcptIdx).value === '=1+1' &&
        row2.getCell(feeIdx).value === -12.34,
      {
        ct: saDl.headers['content-type'],
        trk: row2.getCell(trkIdx).value,
        fmt: row2.getCell(trkIdx).numFmt,
        rcpt: row2.getCell(rcptIdx).value,
        fee: row2.getCell(feeIdx).value,
      },
    );

    // 2. Security: WAREHOUSE_ADMIN gets 403 on SUPER_ADMIN null-warehouse job; CUSTOMER gets 403
    const wh1CrossDl = await request(server)
      .get(`/api/v1/exports/jobs/${saJobId}/download`)
      .set('Authorization', `Bearer ${wh1Token}`);
    const custStaffDl = await request(server)
      .get(`/api/v1/exports/jobs/${saJobId}/download`)
      .set('Authorization', `Bearer ${custToken}`);
    check('Security: WAREHOUSE_ADMIN 403 on cross-warehouse job & CUSTOMER 403 on staff routes', wh1CrossDl.status === 403 && custStaffDl.status === 403, { wh1: wh1CrossDl.status, cust: custStaffDl.status });

    // 3. Blind StockCount export as OPERATOR masks snapshotQty & varianceQty
    const scExp = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${op1Token}`)
      .send({ entityType: 'STOCK_COUNT', fileFormat: 'CSV' });
    const scJobId = scExp.body?.data?.id as string;
    await worker.processJobById(scJobId);
    const scDl = await request(server)
      .get(`/api/v1/exports/jobs/${scJobId}/download`)
      .set('Authorization', `Bearer ${op1Token}`);
    const scCols = scDl.text.replace(/^\uFEFF/, '').trimEnd().split('\r\n')[1].split(',');
    check('Security (C3): OPERATOR blind StockCount export blanks snapshotQty/movement/variance while keeping countedQty', scDl.status === 200 && scCols[12] === '' && scCols[13] === '' && scCols[17] === '' && scCols[14] === '48', scCols);

    // 4. OPERATOR 2 cannot see or download OPERATOR 1's job
    const op2List = await request(server)
      .get('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${op2Token}`);
    const op2DlOp1 = await request(server)
      .get(`/api/v1/exports/jobs/${scJobId}/download`)
      .set('Authorization', `Bearer ${op2Token}`);
    check('Security (C5): OPERATOR list & download isolated to own jobs', op2DlOp1.status === 403 && !(op2List.body?.data ?? []).some((j: any) => j.id === scJobId), { dl: op2DlOp1.status });

    // 5. INVENTORY_FLOW CSV preserves negative qtyChange (-5) without apostrophe
    const flowExp = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh1Token}`)
      .send({ entityType: 'INVENTORY_FLOW', fileFormat: 'CSV' });
    await worker.processJobById(flowExp.body?.data?.id);
    const flowDl = await request(server)
      .get(`/api/v1/exports/jobs/${flowExp.body?.data?.id}/download`)
      .set('Authorization', `Bearer ${wh1Token}`);
    check('INVENTORY_FLOW streams batch lookups & keeps negative qtyChange (-5) numeric', flowDl.status === 200 && flowDl.text.includes(',55,-5,50,') && flowDl.text.includes(SKU_CODE), flowDl.text);

    // 6. INVENTORY_STOCK (SKU_SUMMARY), OUTBOUND_EXCEPTION, REPORT (INBOUND_DETAILS) + empty count 400
    const stockExp = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh1Token}`)
      .send({ entityType: 'INVENTORY_STOCK', fileFormat: 'XLSX', options: { mode: 'SKU_SUMMARY' } });
    const excExp = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh1Token}`)
      .send({ entityType: 'OUTBOUND_EXCEPTION', fileFormat: 'CSV' });
    const repExp = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh1Token}`)
      .send({ entityType: 'REPORT', fileFormat: 'CSV', options: { reportType: 'INBOUND_DETAILS' } });
    const emptyWh2Exp = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh2Token}`)
      .send({ entityType: 'OUTBOUND_ORDER', fileFormat: 'XLSX' });

    await worker.processJobById(stockExp.body?.data?.id);
    await worker.processJobById(excExp.body?.data?.id);
    await worker.processJobById(repExp.body?.data?.id);
    const repDl = await request(server)
      .get(`/api/v1/exports/jobs/${repExp.body?.data?.id}/download`)
      .set('Authorization', `Bearer ${wh1Token}`);
    check(
      'All remaining Batch 1 handlers succeed & empty filter returns 400',
      stockExp.status === 201 &&
        excExp.status === 201 &&
        repExp.status === 201 &&
        repDl.status === 200 &&
        repDl.text.includes(`IN-${TAG}-001`) &&
        emptyWh2Exp.status === 400,
      { stock: stockExp.status, exc: excExp.status, rep: repExp.status, empty: emptyWh2Exp.status },
    );

    // 7. Per-user rate limit: op1 creates 5 jobs total (1 already created above + 4 more), 6th -> 429, while op2 on SAME IP succeeds!
    for (let i = 0; i < 4; i += 1) {
      const r = await request(server)
        .post('/api/v1/exports/jobs')
        .set('Authorization', `Bearer ${op1Token}`)
        .send({ entityType: 'INVENTORY_STOCK', fileFormat: 'CSV' });
      if (r.body?.data?.id) await worker.processJobById(r.body.data.id);
    }
    const sixthOp1 = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${op1Token}`)
      .send({ entityType: 'INVENTORY_STOCK', fileFormat: 'CSV' });
    const firstOp2 = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${op2Token}`)
      .send({ entityType: 'INVENTORY_STOCK', fileFormat: 'CSV' });
    check(
      'Per-user rate limit: 6th req/min for op1 returns 429 while op2 on same IP still succeeds (201)',
      sixthOp1.status === 429 && firstOp2.status === 201,
      { op1_6th: sixthOp1.status, op2_1st: firstOp2.status },
    );

    // 8. Retry endpoint re-queues completed/failed job cleanly
    const retryRes = await request(server)
      .post(`/api/v1/exports/jobs/${saJobId}/retry`)
      .set('Authorization', `Bearer ${saToken}`);
    await worker.processJobById(saJobId);
    const retryDl = await request(server)
      .get(`/api/v1/exports/jobs/${saJobId}/download`)
      .set('Authorization', `Bearer ${saToken}`);
    check('POST /exports/jobs/:id/retry re-queues and regenerates artifact', retryRes.status === 201 && retryRes.body?.data?.status === 'PENDING' && retryDl.status === 200, { retry: retryRes.status, dl: retryDl.status });

    // 9. Regression (Fix #1): multi-bin lowStockOnly aggregates (warehouseId, productId)
    //    prodOk (60+60=120 >= 100) returns 400; prod (40+40=80 < 100) exports ONLY its 2 bins, excluding prodOk
    const okLow400 = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        entityType: 'INVENTORY_STOCK',
        fileFormat: 'CSV',
        filters: { sku: `${SKU_CODE}-OK`, lowStockOnly: true },
      });
    const realLowExp = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        entityType: 'INVENTORY_STOCK',
        fileFormat: 'CSV',
        filters: { warehouseId: wh1.id, lowStockOnly: true },
      });
    await worker.processJobById(realLowExp.body?.data?.id);
    const realLowDl = await request(server)
      .get(`/api/v1/exports/jobs/${realLowExp.body?.data?.id}/download`)
      .set('Authorization', `Bearer ${saToken}`);
    check(
      'Regression (Fix #1): lowStockOnly aggregates multi-bin stock (60+60>=100 -> 400; 40+40<100 -> 2 bins only)',
      okLow400.status === 400 &&
        realLowExp.status === 201 &&
        realLowExp.body?.data?.totalMatched === 2 &&
        realLowDl.status === 200 &&
        realLowDl.text.includes(SKU_CODE) &&
        !realLowDl.text.includes(`${SKU_CODE}-OK`),
      { okLow400: okLow400.status, totalMatched: realLowExp.body?.data?.totalMatched },
    );

    // 10. Regression (Fix #2 + #4): LINE_DETAIL totalMatched counts exact line rows (2 items) & selectedIds works
    const lineSelExp = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${saToken}`)
      .send({
        entityType: 'OUTBOUND_ORDER',
        fileFormat: 'CSV',
        selectedIds: [ord.id],
        options: { exportMode: 'LINE_DETAIL' },
      });
    await worker.processJobById(lineSelExp.body?.data?.id);
    const lineSelDl = await request(server)
      .get(`/api/v1/exports/jobs/${lineSelExp.body?.data?.id}/download`)
      .set('Authorization', `Bearer ${saToken}`);
    const lineSelRows = lineSelDl.text.replace(/^\uFEFF/, '').split('\r\n');
    check(
      'Regression (Fix #2 & #4): LINE_DETAIL + selectedIds counts exact 2 item rows and streams 2 data rows',
      lineSelExp.status === 201 &&
        lineSelExp.body?.data?.totalMatched === 2 &&
        lineSelDl.status === 200 &&
        lineSelRows.length === 3,
      { status: lineSelExp.status, totalMatched: lineSelExp.body?.data?.totalMatched, rows: lineSelRows.length },
    );

    console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await wipe(prisma, storage).catch((e) => console.error('wipe error:', e));
    await app.close();
  }
}

void main();
