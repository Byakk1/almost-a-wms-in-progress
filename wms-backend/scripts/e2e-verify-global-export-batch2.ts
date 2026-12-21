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

const TAG = 'GEXP-B2';
const DOMAIN = 'gexp-b2.invalid';
const WH_CODE = `WH-${TAG}`;
const CUST_A_CODE = `CUSTA-${TAG}`;
const CUST_B_CODE = `CUSTB-${TAG}`;
const SKU_A = `SKUA-${TAG}`;
const SKU_B = `SKUB-${TAG}`;

async function wipe(prisma: PrismaService, storage: LocalDiskExportStorage) {
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `@${DOMAIN}` } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);
  const wh = await prisma.warehouse.findUnique({ where: { code: WH_CODE }, select: { id: true } });
  const custs = await prisma.customer.findMany({
    where: { code: { in: [CUST_A_CODE, CUST_B_CODE] } },
    select: { id: true },
  });
  const custIds = custs.map((c) => c.id);

  const jobs = await prisma.exportJob.findMany({
    where: {
      OR: [
        ...(userIds.length ? [{ createdBy: { in: userIds } }] : []),
        ...(wh ? [{ warehouseId: wh.id }] : []),
        ...(custIds.length ? [{ customerId: { in: custIds } }] : []),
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

  if (wh) {
    await deleteInventoryTransactionsForTest(prisma, { warehouseId: wh.id });
    await prisma.outboundOrder.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.inventory.deleteMany({ where: { warehouseId: wh.id } });
    await prisma.location.deleteMany({ where: { warehouseId: wh.id } });
  }
  if (custIds.length) {
    await prisma.product.deleteMany({ where: { customerId: { in: custIds } } });
  }
  if (userIds.length) {
    await prisma.operationLog.deleteMany({ where: { operatorId: { in: userIds } } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  if (custIds.length) {
    await prisma.customer.deleteMany({ where: { id: { in: custIds } } });
  }
  if (wh) {
    await prisma.warehouse.delete({ where: { id: wh.id } });
  }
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

    const wh = await prisma.warehouse.create({
      data: { code: WH_CODE, name: 'Batch2 Multi-Tenant WH', timezone: 'America/Toronto' },
    });
    const custA = await prisma.customer.create({
      data: { code: CUST_A_CODE, name: 'Tenant A Corp' },
    });
    const custB = await prisma.customer.create({
      data: { code: CUST_B_CODE, name: 'Tenant B Corp' },
    });
    const prodA = await prisma.product.create({
      data: { sku: SKU_A, name: 'Tenant A Item', customerId: custA.id },
    });
    const prodB = await prisma.product.create({
      data: { sku: SKU_B, name: 'Tenant B Secret Item', customerId: custB.id },
    });
    const locA = await prisma.location.create({
      data: { code: `SECRET-BIN-A-${TAG}`, warehouseId: wh.id, zone: 'A' },
    });
    const locB = await prisma.location.create({
      data: { code: `SECRET-BIN-B-${TAG}`, warehouseId: wh.id, zone: 'B' },
    });

    await prisma.inventory.createMany({
      data: [
        { warehouseId: wh.id, customerId: custA.id, productId: prodA.id, locationId: locA.id, availableQty: 30, frozenQty: 0, totalQty: 30 },
        { warehouseId: wh.id, customerId: custB.id, productId: prodB.id, locationId: locB.id, availableQty: 99, frozenQty: 0, totalQty: 99 },
      ],
    });

    await prisma.inventoryTransaction.createMany({
      data: [
        {
          warehouseId: wh.id,
          customerId: custA.id,
          productId: prodA.id,
          locationId: locA.id,
          type: 'ADJUST',
          qtyBefore: 35,
          qtyChange: -5,
          qtyAfter: 30,
          refType: 'MANUAL_ADJUST',
          refNo: `ADJA-${TAG}`,
          operatorName: 'internal_staff_bob',
        },
        {
          warehouseId: wh.id,
          customerId: custB.id,
          productId: prodB.id,
          locationId: locB.id,
          type: 'INBOUND',
          qtyBefore: 0,
          qtyChange: 99,
          qtyAfter: 99,
          refType: 'RECEIVING_ORDER',
          refNo: `INB-${TAG}`,
          operatorName: 'internal_staff_eve',
        },
      ],
    });

    const ordA = await prisma.outboundOrder.create({
      data: {
        orderNo: `OUTA-${TAG}-001`,
        warehouseId: wh.id,
        customerId: custA.id,
        status: 'SHIPPED',
        pickingType: 'INTERNAL_WAVE_PICK',
        platformBatchNo: 'PB-SECRET-INT-01',
        fee: 45.67,
        trackingNo: '940011189922345699',
        items: { create: [{ productId: prodA.id, requiredQty: 3, shippedQty: 3 }] },
      },
    });
    const ordB = await prisma.outboundOrder.create({
      data: {
        orderNo: `OUTB-${TAG}-001`,
        warehouseId: wh.id,
        customerId: custB.id,
        status: 'SHIPPED',
        fee: 99.99,
        trackingNo: '940011189922345600',
        items: { create: [{ productId: prodB.id, requiredQty: 7, shippedQty: 7 }] },
      },
    });

    const seedAdmin = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN', isActive: true } });
    if (!seedAdmin) throw new Error('No SUPER_ADMIN in test DB');
    const seedActor = { sub: seedAdmin.id, email: seedAdmin.email, role: 'SUPER_ADMIN', warehouseId: null };

    const saUser = await usersSvc.create({ email: `sa@${DOMAIN}`, name: 'SA', role: 'SUPER_ADMIN' }, seedActor);
    const custA1 = await usersSvc.create({ email: `ca1@${DOMAIN}`, name: 'CustA1', role: 'CUSTOMER', customerId: custA.id }, seedActor);
    const custA2 = await usersSvc.create({ email: `ca2@${DOMAIN}`, name: 'CustA2', role: 'CUSTOMER', customerId: custA.id }, seedActor);
    const custB1 = await usersSvc.create({ email: `cb1@${DOMAIN}`, name: 'CustB1', role: 'CUSTOMER', customerId: custB.id }, seedActor);
    const custUnbound = await usersSvc.create({ email: `cu@${DOMAIN}`, name: 'Unbound', role: 'CUSTOMER' }, seedActor);

    const login = async (email: string, password: string) => {
      const r = await request(server).post('/api/v1/auth/login').send({ email, password });
      return r.body?.data?.accessToken as string;
    };
    const [saToken, ca1Token, ca2Token, cb1Token, unboundToken] = await Promise.all([
      login(`sa@${DOMAIN}`, saUser.tempPassword),
      login(`ca1@${DOMAIN}`, custA1.tempPassword),
      login(`ca2@${DOMAIN}`, custA2.tempPassword),
      login(`cb1@${DOMAIN}`, custB1.tempPassword),
      login(`cu@${DOMAIN}`, custUnbound.tempPassword),
    ]);

    // 1. Staff exports Customer A's orders (visibility='STAFF') -> Customer A MUST get 403 on BOTH routes & not see it in list
    const staffForA = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${saToken}`)
      .send({ entityType: 'OUTBOUND_ORDER', fileFormat: 'CSV', filters: { customerId: custA.id } });
    const staffJobId = staffForA.body?.data?.id as string;
    await worker.processJobById(staffJobId);

    const caPortalDlStaff = await request(server)
      .get(`/api/v1/portal/exports/jobs/${staffJobId}/download`)
      .set('Authorization', `Bearer ${ca1Token}`);
    const caStaffRouteDl = await request(server)
      .get(`/api/v1/exports/jobs/${staffJobId}/download`)
      .set('Authorization', `Bearer ${ca1Token}`);
    const caListBefore = await request(server)
      .get('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${ca1Token}`);
    check(
      'Staff-to-Customer Isolation: Staff job for Customer A has visibility=STAFF -> Customer A gets 403 on download & hidden from list',
      staffForA.status === 201 &&
        staffForA.body?.data?.visibility === 'STAFF' &&
        caPortalDlStaff.status === 403 &&
        caStaffRouteDl.status === 403 &&
        !(caListBefore.body?.data ?? []).some((j: any) => j.id === staffJobId),
      { vis: staffForA.body?.data?.visibility, portalDl: caPortalDlStaff.status, staffDl: caStaffRouteDl.status },
    );

    // 2. Customer A exports OUTBOUND_ORDER (XLSX), INVENTORY_STOCK (CSV), INVENTORY_FLOW (CSV) -> ONLY Tenant A data & stripped internal fields
    const caOrdExp = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${ca1Token}`)
      .send({ entityType: 'OUTBOUND_ORDER', fileFormat: 'XLSX', options: { exportMode: 'LINE_DETAIL' } });
    const caOrdJobId = caOrdExp.body?.data?.id as string;
    await worker.processJobById(caOrdJobId);

    const caOrdDl = await request(server)
      .get(`/api/v1/portal/exports/jobs/${caOrdJobId}/download`)
      .set('Authorization', `Bearer ${ca1Token}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(caOrdDl.body as any);
    const ws = wb.getWorksheet('Outbound Lines')!;
    const hdrText = (ws.getRow(1).values as any[]).join('|');
    const row2Text = (ws.getRow(2).values as any[]).join('|');
    check(
      'Customer A OUTBOUND_ORDER XLSX contains ONLY Tenant A, strips pickingType/platformBatchNo/fee, preserves trackingNo',
      caOrdExp.status === 201 &&
        caOrdExp.body?.data?.visibility === 'CUSTOMER' &&
        caOrdDl.status === 200 &&
        ws.actualRowCount === 2 &&
        row2Text.includes(`OUTA-${TAG}-001`) &&
        row2Text.includes('940011189922345699') &&
        !row2Text.includes(`OUTB-${TAG}-001`) &&
        !hdrText.includes('Picking Type') &&
        !hdrText.includes('平台发货批次') &&
        !hdrText.includes('Fee (预估/订单费用)') &&
        !row2Text.includes('INTERNAL_WAVE_PICK') &&
        !row2Text.includes('PB-SECRET-INT-01') &&
        !row2Text.includes('45.67'),
      { status: caOrdExp.status, rows: ws.actualRowCount, hdrText },
    );

    const caStockExp = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${ca1Token}`)
      .send({ entityType: 'INVENTORY_STOCK', fileFormat: 'CSV' });
    await worker.processJobById(caStockExp.body?.data?.id);
    const caStockDl = await request(server)
      .get(`/api/v1/portal/exports/jobs/${caStockExp.body?.data?.id}/download`)
      .set('Authorization', `Bearer ${ca1Token}`);
    check(
      'Customer A INVENTORY_STOCK CSV contains ONLY Tenant A & strips internal locationCode',
      caStockExp.status === 201 &&
        caStockDl.status === 200 &&
        caStockDl.text.includes(SKU_A) &&
        !caStockDl.text.includes(SKU_B) &&
        !caStockDl.text.includes('库位编码') &&
        !caStockDl.text.includes(`SECRET-BIN-A-${TAG}`),
      caStockDl.text,
    );

    const caFlowExp = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${ca1Token}`)
      .send({ entityType: 'INVENTORY_FLOW', fileFormat: 'CSV' });
    await worker.processJobById(caFlowExp.body?.data?.id);
    const caFlowDl = await request(server)
      .get(`/api/v1/portal/exports/jobs/${caFlowExp.body?.data?.id}/download`)
      .set('Authorization', `Bearer ${ca1Token}`);
    check(
      'Customer A INVENTORY_FLOW CSV contains ONLY Tenant A, strips locationCode & operatorName, keeps -5 numeric',
      caFlowExp.status === 201 &&
        caFlowDl.status === 200 &&
        caFlowDl.text.includes(SKU_A) &&
        caFlowDl.text.includes(',35,-5,30,') &&
        !caFlowDl.text.includes(SKU_B) &&
        !caFlowDl.text.includes('库位编码') &&
        !caFlowDl.text.includes('操作人') &&
        !caFlowDl.text.includes('internal_staff_bob'),
      caFlowDl.text,
    );

    // 3. Cross-tenant spoofing & template rejection
    const spoofFilter = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${ca1Token}`)
      .send({ entityType: 'OUTBOUND_ORDER', fileFormat: 'CSV', filters: { customerId: custB.id } });
    const spoofSelectedId = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${ca1Token}`)
      .send({ entityType: 'OUTBOUND_ORDER', fileFormat: 'CSV', selectedIds: [ordB.id] });
    const staffTplAttempt = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${ca1Token}`)
      .send({ entityType: 'OUTBOUND_ORDER', fileFormat: 'CSV', templateId: 'tpl-any' });
    check(
      'Spoofing Blocked: filters.customerId=custB -> 403, selectedIds=[ordB] -> 400 (0 rows), templateId -> 403',
      spoofFilter.status === 403 && spoofSelectedId.status === 400 && staffTplAttempt.status === 403,
      { spoofFilter: spoofFilter.status, spoofSelectedId: spoofSelectedId.status, tpl: staffTplAttempt.status },
    );

    // 4. Customer B cannot download/retry Customer A's job; same-customer ca2 cannot download ca1's job
    const cbDlCa = await request(server)
      .get(`/api/v1/portal/exports/jobs/${caOrdJobId}/download`)
      .set('Authorization', `Bearer ${cb1Token}`);
    const cbRetryCa = await request(server)
      .post(`/api/v1/portal/exports/jobs/${caOrdJobId}/retry`)
      .set('Authorization', `Bearer ${cb1Token}`);
    const ca2DlCa1 = await request(server)
      .get(`/api/v1/portal/exports/jobs/${caOrdJobId}/download`)
      .set('Authorization', `Bearer ${ca2Token}`);
    const ca2List = await request(server)
      .get('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${ca2Token}`);
    check(
      'Cross-User & Cross-Tenant Download/Retry Isolation: CustB -> 403, same-tenant User2 -> 403 & hidden from list',
      cbDlCa.status === 403 &&
        cbRetryCa.status === 403 &&
        ca2DlCa1.status === 403 &&
        !(ca2List.body?.data ?? []).some((j: any) => j.id === caOrdJobId),
      { cbDl: cbDlCa.status, cbRetry: cbRetryCa.status, ca2Dl: ca2DlCa1.status },
    );

    // 5. Boundary checks: Staff cannot call /portal/exports/* (403); Staff cannot download CUSTOMER job (403);
    //    Customer cannot call staff /exports/jobs (403); Staff-only entity rejected (400); Unbound CUSTOMER rejected (403)
    const saPortalCall = await request(server)
      .get('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${saToken}`);
    const saDlCustJob = await request(server)
      .get(`/api/v1/exports/jobs/${caOrdJobId}/download`)
      .set('Authorization', `Bearer ${saToken}`);
    const caStaffPost = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${ca1Token}`)
      .send({ entityType: 'OUTBOUND_ORDER', fileFormat: 'CSV' });
    const caStaffEntity = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${ca1Token}`)
      .send({ entityType: 'STOCK_COUNT', fileFormat: 'CSV' });
    const unboundCall = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${unboundToken}`)
      .send({ entityType: 'OUTBOUND_ORDER', fileFormat: 'CSV' });
    check(
      'Route & Role Boundaries: Staff->Portal 403, Staff->CustJob 403, Cust->Staff 403, StaffEntity 400, Unbound 403',
      saPortalCall.status === 403 &&
        saDlCustJob.status === 403 &&
        caStaffPost.status === 403 &&
        caStaffEntity.status === 400 &&
        unboundCall.status === 403,
      {
        saPortal: saPortalCall.status,
        saDlCust: saDlCustJob.status,
        caStaffPost: caStaffPost.status,
        caStaffEntity: caStaffEntity.status,
        unbound: unboundCall.status,
      },
    );

    // 6. Customer A retry & selectedIds on own order succeeds cleanly
    const caSelOwn = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${ca1Token}`)
      .send({ entityType: 'OUTBOUND_ORDER', fileFormat: 'CSV', selectedIds: [ordA.id] });
    const caRetryOwn = await request(server)
      .post(`/api/v1/portal/exports/jobs/${caOrdJobId}/retry`)
      .set('Authorization', `Bearer ${ca1Token}`);
    check(
      'Customer A own selectedIds export & own job retry succeed',
      caSelOwn.status === 201 && caSelOwn.body?.data?.totalMatched === 1 && caRetryOwn.status === 201,
      { sel: caSelOwn.status, matched: caSelOwn.body?.data?.totalMatched, retry: caRetryOwn.status },
    );

    console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await wipe(prisma, storage).catch((e) => console.error('wipe error:', e));
    await app.close();
  }
}

void main();
