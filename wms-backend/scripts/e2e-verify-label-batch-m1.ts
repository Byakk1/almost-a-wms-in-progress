import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';

import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';
import { ExportWorkerService } from '../src/exports/export-worker.service';
import { LocalDiskExportStorage } from '../src/exports/export-storage.service';
import { MAX_LABEL_BYTES } from '../src/common/base64.util';

const TAG = 'LBL-M1';
const DOMAIN = 'lbl-m1.invalid';
const WH1_CODE = `WH1-${TAG}`;
const WH2_CODE = `WH2-${TAG}`;
const CUST_CODE = `CUST-${TAG}`;
const WAVE1_NO = `WV-${TAG}-0001`;
const WAVE2_NO = `WV-${TAG}-0002`;

const VALID_1X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

async function makeValidPdfBase64(width = 288, height = 432): Promise<string> {
  const doc = await PDFDocument.create();
  doc.addPage([width, height]);
  const bytes = await doc.save();
  return Buffer.from(bytes).toString('base64');
}

async function wipe(prisma: PrismaService, storage: LocalDiskExportStorage) {
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `@${DOMAIN}` } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);
  const whs = await prisma.warehouse.findMany({
    where: { code: { in: [WH1_CODE, WH2_CODE] } },
    select: { id: true },
  });
  const whIds = whs.map((w) => w.id);
  const cust = await prisma.customer.findUnique({ where: { code: CUST_CODE }, select: { id: true } });

  const jobs = await prisma.exportJob.findMany({
    where: {
      OR: [
        ...(userIds.length ? [{ createdBy: { in: userIds } }] : []),
        ...(whIds.length ? [{ warehouseId: { in: whIds } }] : []),
        ...(cust ? [{ customerId: cust.id }] : []),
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

  await prisma.wave.deleteMany({ where: { waveNo: { in: [WAVE1_NO, WAVE2_NO] } } });
  if (whIds.length) {
    await prisma.orderLabel.deleteMany({ where: { warehouseId: { in: whIds } } });
    await prisma.outboundOrder.deleteMany({ where: { warehouseId: { in: whIds } } });
  }
  if (userIds.length) {
    await prisma.operationLog.deleteMany({ where: { operatorId: { in: userIds } } });
    await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  if (cust) {
    await prisma.customer.delete({ where: { id: cust.id } });
  }
  if (whIds.length) {
    await prisma.warehouse.deleteMany({ where: { id: { in: whIds } } });
  }
}

async function main() {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = mod.createNestApplication<NestExpressApplication>();
  app.useBodyParser('json', { limit: '4mb' });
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

  const origMaxOrders = process.env.EXPORT_LABEL_MAX_ORDERS;
  const origMaxBytes = process.env.EXPORT_LABEL_MAX_BYTES;

  try {
    await wipe(prisma, storage);

    const wh1 = await prisma.warehouse.create({
      data: { code: WH1_CODE, name: 'M1 WH1', timezone: 'America/Toronto' },
    });
    const wh2 = await prisma.warehouse.create({
      data: { code: WH2_CODE, name: 'M1 WH2', timezone: 'America/Vancouver' },
    });
    const cust = await prisma.customer.create({
      data: { code: CUST_CODE, name: 'M1 Label Customer' },
    });

    const adminRes = await usersSvc.create(
      { email: `admin@${DOMAIN}`, name: 'M1 Admin', role: 'SUPER_ADMIN' },
      { sub: 'seed', email: 'seed', role: 'SUPER_ADMIN', warehouseId: null },
    );
    const wh1AdminRes = await usersSvc.create(
      { email: `wh1@${DOMAIN}`, name: 'M1 WH1 Admin', role: 'WAREHOUSE_ADMIN', warehouseId: wh1.id },
      { sub: adminRes.user.id, email: adminRes.user.email, role: 'SUPER_ADMIN', warehouseId: null },
    );
    const unboundWhAdminRes = await usersSvc.create(
      { email: `wh0@${DOMAIN}`, name: 'M1 Unbound WH Admin', role: 'WAREHOUSE_ADMIN' },
      { sub: adminRes.user.id, email: adminRes.user.email, role: 'SUPER_ADMIN', warehouseId: null },
    );
    const finRes = await usersSvc.create(
      { email: `fin@${DOMAIN}`, name: 'M1 Finance', role: 'FINANCE' },
      { sub: adminRes.user.id, email: adminRes.user.email, role: 'SUPER_ADMIN', warehouseId: null },
    );
    const custRes = await usersSvc.create(
      { email: `cust@${DOMAIN}`, name: 'M1 Customer', role: 'CUSTOMER', customerId: cust.id },
      { sub: adminRes.user.id, email: adminRes.user.email, role: 'SUPER_ADMIN', warehouseId: null },
    );

    const login = async (email: string, password: string) => {
      const r = await request(server).post('/api/v1/auth/login').send({ email, password });
      if (r.status !== 200 && r.status !== 201) {
        throw new Error(`Login failed for ${email}: ${r.status}`);
      }
      return r.body.data.accessToken as string;
    };

    const wh1Token = await login(wh1AdminRes.user.email, wh1AdminRes.tempPassword);
    const wh0Token = await login(unboundWhAdminRes.user.email, unboundWhAdminRes.tempPassword);
    const finToken = await login(finRes.user.email, finRes.tempPassword);
    const custToken = await login(custRes.user.email, custRes.tempPassword);

    // Seed 6 orders in WH1 + 1 order in WH2
    const mkOrder = (orderNo: string, warehouseId: string, status: any, trackingNo?: string | null) =>
      prisma.outboundOrder.create({
        data: {
          orderNo,
          customerId: cust.id,
          warehouseId,
          status,
          trackingNo: trackingNo ?? null,
        },
      });

    const o1 = await mkOrder(`OUT-${TAG}-001`, wh1.id, 'PACKED', 'TRK-M1-001');
    const o2 = await mkOrder(`OUT-${TAG}-002`, wh1.id, 'PACKED', 'TRK-M1-002');
    const o3 = await mkOrder(`OUT-${TAG}-003`, wh1.id, 'PACKED', null);
    const o4 = await mkOrder(`OUT-${TAG}-004`, wh1.id, 'PACKED', 'TRK-M1-004');
    const o5 = await mkOrder(`OUT-${TAG}-005`, wh1.id, 'CANCELLED', 'TRK-M1-005');
    const o6 = await mkOrder(`OUT-${TAG}-006`, wh1.id, 'PACKED', 'TRK-M1-006');
    const oWh2 = await mkOrder(`OUT-${TAG}-WH2`, wh2.id, 'PACKED', 'TRK-M1-WH2');

    const olderPdf = await makeValidPdfBase64(595, 842); // A4 (older)
    const latestPdf = await makeValidPdfBase64(288, 432); // 4x6 (latest — MUST win!)

    await prisma.orderLabel.create({
      data: {
        outboundOrderId: o1.id,
        warehouseId: wh1.id,
        format: 'PDF',
        fileName: 'older-a4.pdf',
        contentBase64: olderPdf,
        createdAt: new Date('2026-12-10T00:00:00Z'),
      },
    });
    await prisma.orderLabel.create({
      data: {
        outboundOrderId: o1.id,
        warehouseId: wh1.id,
        format: 'PDF',
        fileName: 'latest-4x6.pdf',
        contentBase64: `data:application/pdf;base64,${latestPdf}`,
        trackingNo: 'TRK-M1-001',
        createdAt: new Date('2026-12-15T00:00:00Z'),
      },
    });
    await prisma.orderLabel.create({
      data: {
        outboundOrderId: o2.id,
        warehouseId: wh1.id,
        format: 'PNG',
        fileName: 'label-png.png',
        contentBase64: VALID_1X1_PNG_BASE64,
        trackingNo: 'TRK-M1-002',
      },
    });
    await prisma.orderLabel.create({
      data: {
        outboundOrderId: o3.id,
        warehouseId: wh1.id,
        format: 'ZPL',
        fileName: 'label-zpl.zpl',
        contentBase64: Buffer.from('^XA^FO50,50^FDCherryM1^FS^XZ').toString('base64'),
      },
    });
    // o4: NO_LABEL, o5: CANCELLED, o6: CORRUPT PDF
    await prisma.orderLabel.create({
      data: {
        outboundOrderId: o6.id,
        warehouseId: wh1.id,
        format: 'PDF',
        fileName: 'corrupt.pdf',
        contentBase64: Buffer.from('garbage-not-a-pdf').toString('base64'),
      },
    });
    await prisma.orderLabel.create({
      data: {
        outboundOrderId: oWh2.id,
        warehouseId: wh2.id,
        format: 'PDF',
        fileName: 'wh2.pdf',
        contentBase64: latestPdf,
      },
    });

    const wave1 = await prisma.wave.create({
      data: {
        waveNo: WAVE1_NO,
        warehouseId: wh1.id,
        orderCount: 6,
        waveOrders: {
          create: [o1, o2, o3, o4, o5, o6].map((o, idx) => ({
            outboundOrderId: o.id,
            createdAt: new Date(Date.UTC(2026, 11, 15, 10, idx, 0)),
          })),
        },
      },
    });
    const wave2 = await prisma.wave.create({
      data: {
        waveNo: WAVE2_NO,
        warehouseId: wh2.id,
        orderCount: 1,
        waveOrders: { create: [{ outboundOrderId: oWh2.id }] },
      },
    });

    // 1. Portal upload hardening: >2MB & CANCELLED rejected, valid data-URL prefix cleaned
    const portalCancel = await request(server)
      .post(`/api/v1/portal/outbound-orders/${o5.id}/labels`)
      .set('Authorization', `Bearer ${custToken}`)
      .send({ fileName: 'cancel.pdf', format: 'PDF', contentBase64: latestPdf });
    const hugeB64 = 'A'.repeat(Math.ceil(((MAX_LABEL_BYTES + 2048) * 4) / 3));
    const portalHuge = await request(server)
      .post(`/api/v1/portal/outbound-orders/${o2.id}/labels`)
      .set('Authorization', `Bearer ${custToken}`)
      .send({ fileName: 'huge.pdf', format: 'PDF', contentBase64: hugeB64 });
    check(
      '1. Portal uploadOrderLabel rejects CANCELLED order (400) and >2MB payload (400)',
      portalCancel.status === 400 && portalHuge.status === 400,
      { portalCancel: portalCancel.status, portalHuge: portalHuge.status },
    );

    const downloadBin = (url: string, token: string) =>
      request(server)
        .get(url)
        .set('Authorization', `Bearer ${token}`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });

    // 2. Wave Merged PDF export (6 orders -> 2 pages merged [latest 4x6 PDF + 4x6 PNG], 4 skipped)
    const createPdfRes = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh1Token}`)
      .send({ entityType: 'ORDER_LABEL_BATCH', fileFormat: 'PDF', filters: { waveId: wave1.id } });
    const pdfJobId = createPdfRes.body?.data?.id as string | undefined;
    if (pdfJobId) await worker.pollHeavyOnce();

    const listRes = await request(server)
      .get('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh1Token}`);
    const listRow = (listRes.body?.data ?? []).find((j: any) => j.id === pdfJobId);

    const detailRes = pdfJobId
      ? await request(server)
          .get(`/api/v1/exports/jobs/${pdfJobId}`)
          .set('Authorization', `Bearer ${wh1Token}`)
      : null;

    const dlPdfRes = pdfJobId ? await downloadBin(`/api/v1/exports/jobs/${pdfJobId}/download`, wh1Token) : null;
    let pdfPages = 0;
    let page1W = 0;
    let page2Dims = [0, 0];
    if (dlPdfRes?.status === 200) {
      const merged = await PDFDocument.load(dlPdfRes.body as Buffer);
      pdfPages = merged.getPageCount();
      page1W = Math.round(merged.getPage(0).getWidth());
      page2Dims = [Math.round(merged.getPage(1).getWidth()), Math.round(merged.getPage(1).getHeight())];
    }

    check(
      '2. Wave PDF merges 2 pages (latest 4x6 PDF + 4x6 PNG), lists lightweight resultSummary, and exposes full 4-item skip list in detail',
      createPdfRes.status === 201 &&
        dlPdfRes?.status === 200 &&
        pdfPages === 2 &&
        page1W === 288 &&
        page2Dims[0] === 288 &&
        page2Dims[1] === 432 &&
        listRow?.resultSummary?.successCount === 2 &&
        listRow?.resultSummary?.skippedCount === 4 &&
        listRow?.resultJson === undefined &&
        detailRes?.body?.data?.result?.skipped?.length === 4,
      {
        createStatus: createPdfRes.status,
        pdfPages,
        page1W,
        page2Dims,
        resultSummary: listRow?.resultSummary,
        skipped: detailRes?.body?.data?.result?.skipped,
      },
    );

    // 3. Wave ZIP export (PDF + PNG + ZPL + skipped-labels.txt)
    const createZipRes = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh1Token}`)
      .send({ entityType: 'ORDER_LABEL_BATCH', fileFormat: 'ZIP', filters: { waveId: wave1.id } });
    const zipJobId = createZipRes.body?.data?.id as string | undefined;
    if (zipJobId) await worker.pollHeavyOnce();

    const dlZipRes = zipJobId ? await downloadBin(`/api/v1/exports/jobs/${zipJobId}/download`, wh1Token) : null;
    const zipBuf = dlZipRes?.body as Buffer | undefined;
    check(
      '3. Wave ZIP retains PDF/PNG/ZPL with {orderNo}_{trackingNo}.{ext} naming and includes skipped-labels.txt',
      createZipRes.status === 201 &&
        dlZipRes?.status === 200 &&
        Boolean(
          zipBuf &&
            zipBuf.subarray(0, 2).toString('ascii') === 'PK' &&
            zipBuf.includes(Buffer.from(`OUT-${TAG}-001_TRK-M1-001.pdf`)) &&
            zipBuf.includes(Buffer.from(`OUT-${TAG}-002_TRK-M1-002.png`)) &&
            zipBuf.includes(Buffer.from(`OUT-${TAG}-003.zpl`)) &&
            zipBuf.includes(Buffer.from('skipped-labels.txt')),
        ),
      { createStatus: createZipRes.status, dlStatus: dlZipRes?.status, bytes: zipBuf?.length },
    );

    // 4. Pre-checks return 400 synchronously without creating jobs
    const zeroOrdersRes = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh1Token}`)
      .send({ entityType: 'ORDER_LABEL_BATCH', fileFormat: 'PDF', filters: { orderNo: 'NO-SUCH-ORDER-XYZ' } });
    const zplOnlyPdfRes = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh1Token}`)
      .send({ entityType: 'ORDER_LABEL_BATCH', fileFormat: 'PDF', selectedIds: [o3.id] });

    process.env.EXPORT_LABEL_MAX_ORDERS = '2';
    const overOrderRes = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh1Token}`)
      .send({ entityType: 'ORDER_LABEL_BATCH', fileFormat: 'PDF', filters: { waveId: wave1.id } });
    delete process.env.EXPORT_LABEL_MAX_ORDERS;

    process.env.EXPORT_LABEL_MAX_BYTES = '10';
    const overBytesRes = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh1Token}`)
      .send({ entityType: 'ORDER_LABEL_BATCH', fileFormat: 'PDF', filters: { waveId: wave1.id } });
    delete process.env.EXPORT_LABEL_MAX_BYTES;

    check(
      '4. Pre-checks reject 0 orders, ZPL-only PDF, >maxOrders, and >maxBytes synchronously with 400',
      zeroOrdersRes.status === 400 &&
        zplOnlyPdfRes.status === 400 &&
        overOrderRes.status === 400 &&
        overBytesRes.status === 400,
      {
        zero: zeroOrdersRes.status,
        zplOnly: zplOnlyPdfRes.status,
        overOrder: overOrderRes.status,
        overBytes: overBytesRes.status,
      },
    );

    // 5. Role & Warehouse isolation (including P0 fix: FINANCE blocked on list/detail/download/retry of ORDER_LABEL_BATCH)
    const finCreate = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${finToken}`)
      .send({ entityType: 'ORDER_LABEL_BATCH', fileFormat: 'PDF', filters: { waveId: wave1.id } });
    const finList = await request(server)
      .get('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${finToken}`);
    const finSeesLabelJob = (finList.body?.data ?? []).some((j: any) => j.id === pdfJobId);
    const finDetail = await request(server)
      .get(`/api/v1/exports/jobs/${pdfJobId}`)
      .set('Authorization', `Bearer ${finToken}`);
    const finDl = await request(server)
      .get(`/api/v1/exports/jobs/${pdfJobId}/download`)
      .set('Authorization', `Bearer ${finToken}`);
    const crossWhWave = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh1Token}`)
      .send({ entityType: 'ORDER_LABEL_BATCH', fileFormat: 'PDF', filters: { waveId: wave2.id } });
    const unboundWh = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${wh0Token}`)
      .send({ entityType: 'ORDER_LABEL_BATCH', fileFormat: 'PDF', filters: { waveId: wave1.id } });
    const custBlocked = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ entityType: 'ORDER_LABEL_BATCH', fileFormat: 'PDF' });

    check(
      '5. Security: FINANCE blocked across create/list/detail/download; cross-warehouse, unbound-warehouse, and CUSTOMER all rejected',
      finCreate.status === 403 &&
        !finSeesLabelJob &&
        finDetail.status === 403 &&
        finDl.status === 403 &&
        crossWhWave.status === 403 &&
        unboundWh.status === 403 &&
        custBlocked.status === 400,
      {
        finCreate: finCreate.status,
        finSeesLabelJob,
        finDetail: finDetail.status,
        finDl: finDl.status,
        crossWhWave: crossWhWave.status,
        unboundWh: unboundWh.status,
        custBlocked: custBlocked.status,
      },
    );

    // 6. Retry clears old resultJson
    const retryRes = await request(server)
      .post(`/api/v1/exports/jobs/${pdfJobId}/retry`)
      .set('Authorization', `Bearer ${wh1Token}`);
    check(
      '6. Retry resets status=PENDING and clears resultSummary/resultJson',
      (retryRes.status === 200 || retryRes.status === 201) &&
        retryRes.body?.data?.status === 'PENDING' &&
        retryRes.body?.data?.resultSummary === null,
      retryRes.body?.data,
    );

    console.log(`\nM1 E2E Summary: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    if (origMaxOrders === undefined) delete process.env.EXPORT_LABEL_MAX_ORDERS;
    else process.env.EXPORT_LABEL_MAX_ORDERS = origMaxOrders;
    if (origMaxBytes === undefined) delete process.env.EXPORT_LABEL_MAX_BYTES;
    else process.env.EXPORT_LABEL_MAX_BYTES = origMaxBytes;
    await wipe(prisma, storage).catch((e) => console.error('Cleanup error:', e));
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
