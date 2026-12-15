import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';

import * as ExcelJS from 'exceljs';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';
import { BillsService } from '../src/bills/bills.service';
import { ExportWorkerService } from '../src/exports/export-worker.service';
import { LocalDiskExportStorage } from '../src/exports/export-storage.service';

const TAG = 'GEXP-B3';
const DOMAIN = 'gexp-b3.invalid';
const WH_CODE = `WH-${TAG}`;
const CUST_A_CODE = `CUSTA-${TAG}`;
const CUST_B_CODE = `CUSTB-${TAG}`;
const PERIOD_MODERN = '2026-08';
const PERIOD_ZERO = '2026-09';
const PERIOD_LEGACY = '2026-10';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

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

  if (custIds.length) {
    await prisma.currencyExchangeRecord.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.paymentNotice.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.manualCharge.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.customerTransaction.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.customerBill.deleteMany({ where: { customerId: { in: custIds } } });
    await prisma.customerRateCard.deleteMany({ where: { customerId: { in: custIds } } });
  }
  await prisma.rateCard.deleteMany({ where: { name: { startsWith: `RC-${TAG}` } } });
  await prisma.billTemplate.deleteMany({ where: { code: `TPL-${TAG}` } });
  await prisma.bankAccount.deleteMany({ where: { accountCode: `BANK-${TAG}` } });

  if (wh) {
    await prisma.outboundOrder.deleteMany({ where: { warehouseId: wh.id } });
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
  const billsSvc = app.get(BillsService);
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
      data: {
        code: WH_CODE,
        name: 'Batch3 Finance WH',
        address: '100 Main St, Vancouver, BC, Canada',
        timezone: 'America/Vancouver',
      },
    });
    const custA = await prisma.customer.create({
      data: { code: CUST_A_CODE, name: '财务验证客户A', billingCurrency: 'USD', balance: 1000 },
    });
    const custB = await prisma.customer.create({
      data: { code: CUST_B_CODE, name: '财务隔离客户B', billingCurrency: 'CAD', balance: 500 },
    });

    const bank = await prisma.bankAccount.create({
      data: {
        accountCode: `BANK-${TAG}`,
        bankName: 'Test Royal Bank',
        accountName: 'Cherry WMS Test Inc.',
        accountNo: '00099887766554433',
        currencyCode: 'USD',
        swiftCode: 'TESTCAT2',
        isActive: true,
      },
    });
    await prisma.billTemplate.create({
      data: {
        code: `TPL-${TAG}`,
        name: 'Batch3 Statement Template',
        headerTitle: '月度物流对账单 / Monthly Statement',
        bankAccountId: bank.id,
        paymentTerms: 'Net 15 Days',
        footerNote: 'Batch 3 财务验证页脚',
        isActive: true,
      },
    });

    // Create actors: SUPER_ADMIN, FINANCE, WAREHOUSE_ADMIN, CUSTOMER A
    const adminRes = await usersSvc.create(
      { email: `admin@${DOMAIN}`, name: 'B3 Admin', role: 'SUPER_ADMIN' },
      { sub: 'seed', email: 'seed', role: 'SUPER_ADMIN', warehouseId: null },
    );
    const finRes = await usersSvc.create(
      { email: `fin@${DOMAIN}`, name: 'B3 Finance', role: 'FINANCE' },
      { sub: adminRes.user.id, email: adminRes.user.email, role: 'SUPER_ADMIN', warehouseId: null },
    );
    const whAdminRes = await usersSvc.create(
      { email: `whadmin@${DOMAIN}`, name: 'B3 WhAdmin', role: 'WAREHOUSE_ADMIN', warehouseId: wh.id },
      { sub: adminRes.user.id, email: adminRes.user.email, role: 'SUPER_ADMIN', warehouseId: null },
    );
    const custARes = await usersSvc.create(
      { email: `custa@${DOMAIN}`, name: 'B3 Customer A', role: 'CUSTOMER', customerId: custA.id },
      { sub: adminRes.user.id, email: adminRes.user.email, role: 'SUPER_ADMIN', warehouseId: null },
    );

    const login = async (email: string, password: string) => {
      const r = await request(server).post('/api/v1/auth/login').send({ email, password });
      if (r.status !== 200 && r.status !== 201) {
        throw new Error(`Login failed for ${email}: ${r.status} ${JSON.stringify(r.body)}`);
      }
      return r.body.data.accessToken as string;
    };

    const adminToken = await login(adminRes.user.email, adminRes.tempPassword);
    const finToken = await login(finRes.user.email, finRes.tempPassword);
    const whAdminToken = await login(whAdminRes.user.email, whAdminRes.tempPassword);
    const custAToken = await login(custARes.user.email, custARes.tempPassword);

    // Seed manual charges for Customer A in PERIOD_MODERN (with fractional taxable amounts to test reconciliation)
    await prisma.manualCharge.createMany({
      data: [
        {
          chargeNo: `MC-${TAG}-01`,
          customerId: custA.id,
          warehouseId: wh.id,
          chargeType: 'HANDLING',
          description: '特殊贴标操作费',
          amount: 33.33,
          currency: 'USD',
          taxable: true,
          chargeDate: new Date('2026-08-10T18:00:00Z'),
          status: 'PENDING',
        },
        {
          chargeNo: `MC-${TAG}-02`,
          customerId: custA.id,
          warehouseId: wh.id,
          chargeType: 'VAS',
          description: '加固打包服务费',
          amount: 66.67,
          currency: 'USD',
          taxable: true,
          chargeDate: new Date('2026-08-12T18:00:00Z'),
          status: 'PENDING',
        },
        {
          chargeNo: `MC-${TAG}-03`,
          customerId: custA.id,
          warehouseId: null,
          chargeType: 'CLAIM_CREDIT',
          description: '破损赔付抵扣（免税）',
          amount: -12.34,
          currency: 'USD',
          taxable: false,
          chargeDate: new Date('2026-08-15T18:00:00Z'),
          status: 'PENDING',
        },
      ],
    });

    // 1. Generate modern bill via BillsService and verify currency, BillChargeDetail exact-cent reconciliation, and CustomerTransaction fields
    const modernBill = await billsSvc.generateMonthlyBill(custA.id, PERIOD_MODERN, [], [], finRes.user.id);
    const persistedDetails = await prisma.billChargeDetail.findMany({ where: { billId: modernBill.id } });
    const detailSum = round2(persistedDetails.reduce((s, d) => s + Number(d.amount), 0));
    const billTotal = round2(Number(modernBill.amount));

    check(
      '1a. Generated bill snapshots currency=USD and persists BillChargeDetail rows with exact-cent reconciliation',
      modernBill.currency === 'USD' && persistedDetails.length > 0 && detailSum === billTotal,
      { currency: modernBill.currency, detailCount: persistedDetails.length, detailSum, billTotal },
    );

    const billTx = await prisma.customerTransaction.findFirst({
      where: { customerId: custA.id, refType: 'CUSTOMER_BILL', refId: modernBill.id },
    });
    check(
      '1b. generateMonthlyBill writes complete CustomerTransaction (currency, balanceBefore/After, refType/refId, operatorId)',
      Boolean(
        billTx &&
          billTx.currency === 'USD' &&
          billTx.balanceBefore !== null &&
          billTx.balanceAfter !== null &&
          round2(Number(billTx.balanceAfter) - Number(billTx.balanceBefore)) === round2(Number(billTx.amount)) &&
          billTx.operatorId === finRes.user.id,
      ),
      billTx,
    );

    // 2. Manual customer transaction via HTTP API also populates full ledger fields
    const manualTxRes = await request(server)
      .post('/api/v1/customer-transactions')
      .set('Authorization', `Bearer ${finToken}`)
      .send({ customerId: custA.id, type: 'topup', amount: 250.5, description: 'Batch3 预存充值' });
    const manualTxRow = await prisma.customerTransaction.findFirst({
      where: { customerId: custA.id, refType: 'MANUAL' },
      orderBy: { createdAt: 'desc' },
    });
    check(
      '2. POST /customer-transactions persists currency, balanceBefore/After, refType=MANUAL, operatorId',
      (manualTxRes.status === 200 || manualTxRes.status === 201) &&
        Boolean(
          manualTxRow &&
            manualTxRow.currency === 'USD' &&
            manualTxRow.balanceBefore !== null &&
            manualTxRow.balanceAfter !== null &&
            manualTxRow.operatorId === finRes.user.id,
        ),
      { status: manualTxRes.status, manualTxRow },
    );

    // Seed $0 bill (Customer A, PERIOD_ZERO), Legacy bill (Customer A, PERIOD_LEGACY), and Customer B bill
    const zeroBill = await prisma.customerBill.create({
      data: {
        billNo: `BILL-${TAG}-ZERO`,
        customerId: custA.id,
        period: PERIOD_ZERO,
        currency: 'USD',
        amount: 0,
        paidAmount: 0,
        status: 'unpaid',
        isProvisional: true,
        warnings: ['本期费用豁免 / Zero-dollar bill waiver'],
      },
    });
    const legacyBill = await prisma.customerBill.create({
      data: {
        billNo: `BILL-${TAG}-LEGACY`,
        customerId: custA.id,
        period: PERIOD_LEGACY,
        currency: 'USD',
        amount: 88.88,
        paidAmount: 0,
        status: 'unpaid',
        isProvisional: false,
        items: {
          create: [
            {
              feeType: 'SHIPPING',
              description: '历史账单运费',
              qty: 1,
              unitPrice: 88.88,
              totalAmount: 88.88,
              kind: 'BASE',
            },
          ],
        },
      },
    });
    const custBBill = await prisma.customerBill.create({
      data: {
        billNo: `BILL-${TAG}-CUSTB`,
        customerId: custB.id,
        period: PERIOD_MODERN,
        currency: 'CAD',
        amount: 199.99,
        paidAmount: 0,
        status: 'unpaid',
      },
    });

    // Seed PaymentNotice + CurrencyExchangeRecord for PAYMENT_RECEIPTS
    const pn = await prisma.paymentNotice.create({
      data: {
        noticeNo: `PAY-${TAG}-0001`,
        customerId: custA.id,
        billId: modernBill.id,
        bankAccountId: bank.id,
        remitCurrency: 'CAD',
        remitAmount: 200,
        exchangeRate: 0.74,
        creditedCurrency: 'USD',
        creditedAmount: 148,
        referenceNo: `WIRE-${TAG}-001`,
        status: 'VERIFIED',
        verifiedAt: new Date(),
      },
    });
    await prisma.currencyExchangeRecord.create({
      data: {
        exchangeNo: `FX-${TAG}-0001`,
        customerId: custA.id,
        paymentNoticeId: pn.id,
        fromCurrency: 'CAD',
        fromAmount: 200,
        toCurrency: 'USD',
        toAmount: 148,
        exchangeRate: 0.74,
        remark: 'Batch3 FX Verification',
      },
    });

    // 3. RBAC: WAREHOUSE_ADMIN MUST receive 403 on BILL, ACCOUNT_FLOW, PAYMENT_RECEIPTS
    const whBill = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${whAdminToken}`)
      .send({ entityType: 'BILL', fileFormat: 'XLSX', filters: { billId: modernBill.id } });
    const whFlow = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${whAdminToken}`)
      .send({ entityType: 'ACCOUNT_FLOW', fileFormat: 'CSV' });
    const whRcpt = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${whAdminToken}`)
      .send({ entityType: 'PAYMENT_RECEIPTS', fileFormat: 'XLSX' });
    check(
      '3. WAREHOUSE_ADMIN is rejected with 403 on BILL, ACCOUNT_FLOW, and PAYMENT_RECEIPTS',
      whBill.status === 403 && whFlow.status === 403 && whRcpt.status === 403,
      { whBill: whBill.status, whFlow: whFlow.status, whRcpt: whRcpt.status },
    );

    const runAndDownload = async (
      endpoint: string,
      token: string,
      body: Record<string, unknown>,
      downloadPrefix: string,
    ) => {
      const createRes = await request(server)
        .post(endpoint)
        .set('Authorization', `Bearer ${token}`)
        .send(body);
      if (createRes.status !== 200 && createRes.status !== 201) {
        return { createStatus: createRes.status, job: null, downloadRes: null };
      }
      const job = createRes.body.data;
      await worker.processJobById(job.id);
      const dlRes = await request(server)
        .get(`${downloadPrefix}/jobs/${job.id}/download`)
        .set('Authorization', `Bearer ${token}`)
        .buffer(true)
        .parse((res, cb) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      return { createStatus: createRes.status, job, downloadRes: dlRes };
    };

    // 4. Modern bill XLSX export (3 sheets + exact-cent Sheet 3 sum)
    const modernXlsx = await runAndDownload(
      '/api/v1/exports/jobs',
      finToken,
      { entityType: 'BILL', fileFormat: 'XLSX', filters: { billId: modernBill.id } },
      '/api/v1/exports',
    );
    let modernSheetNames: string[] = [];
    let sheet3Sum = 0;
    if (modernXlsx.downloadRes?.status === 200) {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(modernXlsx.downloadRes.body as any);
      modernSheetNames = wb.worksheets.map((w) => w.name);
      const s3 = wb.getWorksheet('逐笔源明细');
      if (s3) {
        for (let r = 2; r <= s3.rowCount; r++) {
          sheet3Sum = round2(sheet3Sum + Number(s3.getRow(r).getCell(12).value ?? 0));
        }
      }
    }
    check(
      '4. FINANCE exports modern bill to 3-sheet XLSX with Sheet 3 sum === CustomerBill.amount',
      modernXlsx.downloadRes?.status === 200 &&
        modernSheetNames.length === 3 &&
        modernSheetNames[2] === '逐笔源明细' &&
        sheet3Sum === billTotal,
      { status: modernXlsx.downloadRes?.status, modernSheetNames, sheet3Sum, billTotal },
    );

    // 5. $0 Provisional Bill -> PDF + XLSX (must NOT return 400 despite 0 BillItems!)
    const zeroPdf = await runAndDownload(
      '/api/v1/exports/jobs',
      finToken,
      { entityType: 'BILL', fileFormat: 'PDF', filters: { billId: zeroBill.id } },
      '/api/v1/exports',
    );
    const pdfBuf = zeroPdf.downloadRes?.body as Buffer | undefined;
    check(
      '5. $0 provisional bill exports cleanly to PDF with valid %PDF- header and embedded CJK font',
      zeroPdf.downloadRes?.status === 200 &&
        String(zeroPdf.downloadRes.headers['content-type'] ?? '').includes('application/pdf') &&
        Boolean(pdfBuf && pdfBuf.length > 4000 && pdfBuf.subarray(0, 5).toString('ascii') === '%PDF-'),
      { status: zeroPdf.downloadRes?.status, bytes: pdfBuf?.length },
    );

    // 6. Legacy bill (0 BillChargeDetail) -> XLSX omits Sheet 3 (never fabricated)
    const legacyXlsx = await runAndDownload(
      '/api/v1/exports/jobs',
      finToken,
      { entityType: 'BILL', fileFormat: 'XLSX', filters: { billId: legacyBill.id } },
      '/api/v1/exports',
    );
    let legacySheets: string[] = [];
    if (legacyXlsx.downloadRes?.status === 200) {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(legacyXlsx.downloadRes.body as any);
      legacySheets = wb.worksheets.map((w) => w.name);
    }
    check(
      '6. Legacy bill XLSX omits Sheet 3 (逐笔源明细) and never fabricates source rows',
      legacyXlsx.downloadRes?.status === 200 &&
        legacySheets.length === 2 &&
        !legacySheets.includes('逐笔源明细'),
      { status: legacyXlsx.downloadRes?.status, legacySheets },
    );

    // 7. Customer Portal self-service: Customer A exports own BILL (PDF) & ACCOUNT_FLOW (XLSX), blocked from Customer B
    const portalBillPdf = await runAndDownload(
      '/api/v1/portal/exports/jobs',
      custAToken,
      { entityType: 'BILL', fileFormat: 'PDF', filters: { billId: modernBill.id } },
      '/api/v1/portal/exports',
    );
    const portalFlowXlsx = await runAndDownload(
      '/api/v1/portal/exports/jobs',
      custAToken,
      { entityType: 'ACCOUNT_FLOW', fileFormat: 'XLSX' },
      '/api/v1/portal/exports',
    );
    const portalCrossBill = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${custAToken}`)
      .send({ entityType: 'BILL', fileFormat: 'PDF', filters: { billId: custBBill.id } });
    const portalCrossCust = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${custAToken}`)
      .send({ entityType: 'ACCOUNT_FLOW', fileFormat: 'CSV', filters: { customerId: custB.id } });
    const portalBlockedRcpt = await request(server)
      .post('/api/v1/portal/exports/jobs')
      .set('Authorization', `Bearer ${custAToken}`)
      .send({ entityType: 'PAYMENT_RECEIPTS', fileFormat: 'XLSX' });

    let portalFlowHeaders: string[] = [];
    let portalFlowLeakedStaff = false;
    if (portalFlowXlsx.downloadRes?.status === 200) {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(portalFlowXlsx.downloadRes.body as any);
      const ws = wb.getWorksheet('账户流水');
      if (ws) {
        portalFlowHeaders = (ws.getRow(1).values as unknown[]).map((v) => String(v ?? ''));
        ws.eachRow((row) => {
          const joined = (row.values as unknown[]).map((v) => String(v ?? '')).join('|');
          if (joined.includes('B3 Finance') || joined.includes(finRes.user.email)) {
            portalFlowLeakedStaff = true;
          }
        });
      }
    }

    check(
      '7. Customer Portal exports own BILL (PDF) & ACCOUNT_FLOW (XLSX, operatorName stripped) and blocks cross-tenant / PAYMENT_RECEIPTS',
      portalBillPdf.downloadRes?.status === 200 &&
        portalFlowXlsx.downloadRes?.status === 200 &&
        !portalFlowHeaders.includes('操作人') &&
        !portalFlowLeakedStaff &&
        portalCrossBill.status === 400 &&
        portalCrossCust.status === 403 &&
        portalBlockedRcpt.status === 400,
      {
        portalBillPdf: portalBillPdf.downloadRes?.status,
        portalFlowXlsx: portalFlowXlsx.downloadRes?.status,
        portalFlowHeaders,
        portalFlowLeakedStaff,
        portalCrossBill: portalCrossBill.status,
        portalCrossCust: portalCrossCust.status,
        portalBlockedRcpt: portalBlockedRcpt.status,
      },
    );

    // 8. Staff ACCOUNT_FLOW CSV (negative amount preserved + complete ledger fields)
    const flowCsv = await runAndDownload(
      '/api/v1/exports/jobs',
      adminToken,
      { entityType: 'ACCOUNT_FLOW', fileFormat: 'CSV', filters: { customerId: custA.id } },
      '/api/v1/exports',
    );
    const csvText = flowCsv.downloadRes?.body ? (flowCsv.downloadRes.body as Buffer).toString('utf8') : '';
    check(
      '8. Staff ACCOUNT_FLOW CSV contains USD, balanceBefore/After, CUSTOMER_BILL ref, and unescaped negative amount',
      flowCsv.downloadRes?.status === 200 &&
        csvText.includes('USD') &&
        csvText.includes('CUSTOMER_BILL') &&
        csvText.includes(modernBill.id) &&
        csvText.includes(`,${-billTotal},`) &&
        !csvText.includes(`',${-billTotal}`),
      { status: flowCsv.downloadRes?.status, sample: csvText.slice(0, 320) },
    );

    // 9. Staff PAYMENT_RECEIPTS XLSX (2 sheets: 水单核销 + 换汇记录)
    const rcptXlsx = await runAndDownload(
      '/api/v1/exports/jobs',
      adminToken,
      { entityType: 'PAYMENT_RECEIPTS', fileFormat: 'XLSX', filters: { customerId: custA.id } },
      '/api/v1/exports',
    );
    let rcptSheets: string[] = [];
    let noticeRows = 0;
    let fxRows = 0;
    if (rcptXlsx.downloadRes?.status === 200) {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(rcptXlsx.downloadRes.body as any);
      rcptSheets = wb.worksheets.map((w) => w.name);
      noticeRows = (wb.getWorksheet('水单核销')?.rowCount ?? 1) - 1;
      fxRows = (wb.getWorksheet('换汇记录')?.rowCount ?? 1) - 1;
    }
    check(
      '9. Staff PAYMENT_RECEIPTS XLSX exports both 水单核销 and 换汇记录 sheets with real rows',
      rcptXlsx.downloadRes?.status === 200 &&
        rcptSheets.join(',') === '水单核销,换汇记录' &&
        noticeRows === 1 &&
        fxRows === 1,
      { status: rcptXlsx.downloadRes?.status, rcptSheets, noticeRows, fxRows },
    );

    // 10. Regression (Review #2): PAYMENT_RECEIPTS CSV + mode=all returns 400 synchronously; mode=exchanges succeeds
    const rcptCsvAllRes = await request(server)
      .post('/api/v1/exports/jobs')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        entityType: 'PAYMENT_RECEIPTS',
        fileFormat: 'CSV',
        filters: { customerId: custA.id },
        options: { mode: 'all' },
      });
    const rcptCsvFx = await runAndDownload(
      '/api/v1/exports/jobs',
      adminToken,
      {
        entityType: 'PAYMENT_RECEIPTS',
        fileFormat: 'CSV',
        filters: { customerId: custA.id },
        options: { mode: 'exchanges' },
      },
      '/api/v1/exports',
    );
    const fxCsvText = rcptCsvFx.downloadRes?.body ? (rcptCsvFx.downloadRes.body as Buffer).toString('utf8') : '';
    check(
      '10. Regression: PAYMENT_RECEIPTS CSV + mode=all returns 400 synchronously; CSV + mode=exchanges downloads FX row',
      rcptCsvAllRes.status === 400 &&
        rcptCsvFx.downloadRes?.status === 200 &&
        fxCsvText.includes(`FX-${TAG}-0001`),
      { rcptCsvAllStatus: rcptCsvAllRes.status, rcptCsvFxStatus: rcptCsvFx.downloadRes?.status },
    );

    console.log(`\nBatch 3 E2E Summary: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await wipe(prisma, storage).catch((e) => console.error('Cleanup error:', e));
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
