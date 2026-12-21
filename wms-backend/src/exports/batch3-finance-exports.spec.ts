import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ExcelJS from 'exceljs';
import { BadRequestException } from '@nestjs/common';
import { BillExportHandler } from './handlers/bill.handler';
import { AccountFlowExportHandler } from './handlers/account-flow.handler';
import { PaymentReceiptsExportHandler } from './handlers/payment-receipts.handler';
import { resolveCjkPdfFont } from './pdf-font.util';
import type { ResolvedExportContext } from './export.types';

describe('Batch 3 Financial Export Handlers', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'wms-b3-export-test-'));
  });

  afterEach(async () => {
    await fs.promises.rm(tmpRoot, { recursive: true, force: true });
  });

  const staffCtx: ResolvedExportContext = {
    actorId: 'user-fin',
    actorRole: 'FINANCE',
    visibility: 'STAFF',
    customerId: null,
    warehouseId: null,
    timezone: 'America/Toronto',
  };

  it('resolves a system CJK font for PDFKit without bundling binaries in git', () => {
    const font = resolveCjkPdfFont();
    expect(font).not.toBeNull();
    expect(fs.existsSync(font!.path)).toBe(true);
  });

  it('strictly excludes WAREHOUSE_ADMIN and OPERATOR from BILL, ACCOUNT_FLOW, and PAYMENT_RECEIPTS', () => {
    const billH = new BillExportHandler({} as any);
    const flowH = new AccountFlowExportHandler({} as any);
    const rcptH = new PaymentReceiptsExportHandler({} as any);

    for (const h of [billH, flowH, rcptH]) {
      expect(h.allowedRoles).not.toContain('WAREHOUSE_ADMIN');
      expect(h.allowedRoles).not.toContain('OPERATOR');
      expect(h.allowedRoles).toContain('FINANCE');
      expect(h.allowedRoles).toContain('SUPER_ADMIN');
      expect(h.allowedRoles).toContain('CUSTOMER_SERVICE');
    }
    expect(billH.allowedRoles).toContain('CUSTOMER');
    expect(flowH.allowedRoles).toContain('CUSTOMER');
    expect(rcptH.allowedRoles).not.toContain('CUSTOMER');
  });

  it('handles $0 bill count() exception and omits Sheet 3 for legacy bills with 0 BillChargeDetail rows', async () => {
    const legacyZeroBill = {
      id: 'bill-zero-1',
      billNo: 'BILL-202611-0001',
      period: '2026-11',
      currency: 'USD',
      status: 'unpaid',
      isProvisional: true,
      amount: 0,
      paidAmount: 0,
      dueDate: new Date('2026-12-15T00:00:00Z'),
      paidAt: null,
      finalizedAt: null,
      taxRegistrationNo: 'RT-123456',
      warnings: ['仓储费免收 / Storage waived'],
      createdAt: new Date('2026-12-01T12:00:00Z'),
      customer: { code: 'C-USD', name: '美元测试客户', email: 'c@example.com', billingCurrency: 'USD', invoiceLocale: 'zh-CN' },
      items: [],
    };

    const prismaMock = {
      customerBill: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValue([legacyZeroBill]),
      },
      billTemplate: {
        findFirst: jest.fn().mockResolvedValue({
          headerTitle: '月度物流对账单 / Monthly Statement',
          paymentTerms: 'Net 15 Days',
          footerNote: '感谢合作',
          bankAccount: {
            bankName: 'RBC Royal Bank',
            accountName: 'Cherry Logistics Inc.',
            accountNo: '0001234567890123',
            currencyCode: 'USD',
            swiftCode: 'ROYCCAT2',
            routingNo: '003',
          },
        }),
      },
      systemBranding: {
        findUnique: jest.fn().mockResolvedValue({
          brandName: 'Cherry WMS',
          invoiceFooter: 'Thank you.',
          supportEmail: 'billing@cherry.invalid',
        }),
      },
      billChargeDetail: {
        groupBy: jest.fn().mockResolvedValue([]),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };

    const handler = new BillExportHandler(prismaMock as any);

    // $0 bill with 0 BillItems MUST still return count = 1
    expect(await handler.count({ filters: { billId: 'bill-zero-1' } }, staffCtx)).toBe(1);

    // XLSX export omits Sheet 3 for legacy bill
    const xlsxPath = path.join(tmpRoot, 'legacy-zero.xlsx');
    const xlsxRes = await handler.writeToFile(
      { filters: { billId: 'bill-zero-1' } },
      'XLSX',
      staffCtx,
      xlsxPath,
      async () => undefined,
    );
    expect(xlsxRes.rowCount).toBe(1);
    expect(xlsxRes.sizeBytes).toBeGreaterThan(0);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(xlsxPath);
    const sheetNames = wb.worksheets.map((w) => w.name);
    expect(sheetNames).toEqual(['账单总览', '费用汇总']);
    expect(sheetNames).not.toContain('逐笔源明细');
    // Bank account preserved as exact text
    const summarySheet = wb.getWorksheet('账单总览')!;
    const row2Vals = (summarySheet.getRow(2).values as unknown[]).map((v) => String(v ?? ''));
    expect(row2Vals.some((v) => v.includes('0001234567890123'))).toBe(true);
    expect(row2Vals.some((v) => v.includes('Legacy bill'))).toBe(true);

    // PDF export generates a valid PDF with embedded CJK font
    const pdfPath = path.join(tmpRoot, 'legacy-zero.pdf');
    const pdfRes = await handler.writeToFile(
      { filters: { billId: 'bill-zero-1' } },
      'PDF',
      staffCtx,
      pdfPath,
      async () => undefined,
    );
    expect(pdfRes.mimeType).toBe('application/pdf');
    expect(pdfRes.sizeBytes).toBeGreaterThan(4000);
    const pdfBuf = await fs.promises.readFile(pdfPath);
    expect(pdfBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('writes all 3 XLSX sheets for modern bills with persisted BillChargeDetail rows', async () => {
    const modernBill = {
      id: 'bill-mod-1',
      billNo: 'BILL-202612-0001',
      period: '2026-12',
      currency: 'CAD',
      status: 'unpaid',
      isProvisional: false,
      amount: 105.0,
      paidAmount: 0,
      dueDate: new Date('2027-01-15T00:00:00Z'),
      paidAt: null,
      finalizedAt: null,
      taxRegistrationNo: null,
      warnings: [],
      createdAt: new Date('2026-12-31T12:00:00Z'),
      customer: { code: 'C-CAD', name: '加元客户', email: null, billingCurrency: 'CAD', invoiceLocale: 'zh-CN' },
      items: [
        { kind: 'BASE', feeType: 'SHIPPING', description: '基础运费', qty: 1, unitPrice: 100, totalAmount: 100, isProvisional: false },
        { kind: 'TAX', feeType: 'GST_BC', description: 'GST 5%', qty: 1, unitPrice: 100, totalAmount: 5, isProvisional: false },
      ],
    };

    const details = [
      {
        id: 'det-1',
        billId: 'bill-mod-1',
        sourceType: 'OUTBOUND_ORDER',
        sourceId: 'ord-1',
        sourceNo: 'OUT-261215-0001',
        feeType: 'SHIPPING',
        kind: 'BASE',
        description: '基础运费 (UPS)',
        eventDate: new Date('2026-12-10T10:00:00Z'),
        quantity: 1,
        unit: 'order',
        unitPrice: 100,
        amount: 100,
        currency: 'CAD',
        meta: { trackingNo: '1Z999AA10123456784', carrier: 'UPS', warehouseCode: 'YVR1' },
      },
      {
        id: 'det-2',
        billId: 'bill-mod-1',
        sourceType: 'OUTBOUND_ORDER',
        sourceId: 'ord-1',
        sourceNo: 'OUT-261215-0001',
        feeType: 'GST_BC',
        kind: 'TAX',
        description: '销售税 GST 5%（BC）',
        eventDate: new Date('2026-12-10T10:00:00Z'),
        quantity: 100,
        unit: 'CAD',
        unitPrice: 0.05,
        amount: 5,
        currency: 'CAD',
        meta: { trackingNo: '1Z999AA10123456784', carrier: 'UPS', warehouseCode: 'YVR1' },
      },
    ];

    const prismaMock = {
      customerBill: { findMany: jest.fn().mockResolvedValue([modernBill]) },
      billTemplate: { findFirst: jest.fn().mockResolvedValue(null) },
      systemBranding: { findUnique: jest.fn().mockResolvedValue(null) },
      billChargeDetail: {
        groupBy: jest.fn().mockResolvedValue([{ billId: 'bill-mod-1', _count: { _all: 2 } }]),
        findMany: jest.fn().mockResolvedValueOnce(details).mockResolvedValueOnce([]),
      },
    };

    const handler = new BillExportHandler(prismaMock as any);
    const xlsxPath = path.join(tmpRoot, 'modern.xlsx');
    await handler.writeToFile(
      { filters: { billId: 'bill-mod-1' } },
      'XLSX',
      staffCtx,
      xlsxPath,
      async () => undefined,
    );

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(xlsxPath);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['账单总览', '费用汇总', '逐笔源明细']);
    const detailSheet = wb.getWorksheet('逐笔源明细')!;
    expect(detailSheet.rowCount).toBe(3); // 1 header + 2 detail rows
    const sum = Number(detailSheet.getRow(2).getCell(12).value) + Number(detailSheet.getRow(3).getCell(12).value);
    expect(sum).toBe(105);
  });

  it('enforces CUSTOMER scoping on ACCOUNT_FLOW and preserves negative amounts in CSV', async () => {
    const prismaMock = {
      customerTransaction: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest.fn().mockResolvedValueOnce([
          {
            id: 'tx-1',
            customerId: 'cust-A',
            type: 'deduction',
            amount: -250.75,
            currency: 'USD',
            balanceBefore: 500,
            balanceAfter: 249.25,
            refType: 'CUSTOMER_BILL',
            refId: 'bill-1',
            operatorId: 'op-1',
            description: '2026-12 月度账单',
            createdAt: new Date('2026-12-15T12:00:00Z'),
            customer: { code: 'CA', name: 'Customer A', billingCurrency: 'USD' },
          },
        ]),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: 'op-1', name: 'Finance Ops', email: 'fin@test.invalid' }]),
      },
    };

    const handler = new AccountFlowExportHandler(prismaMock as any);
    const custCtx: ResolvedExportContext = {
      actorId: 'u-cust',
      actorRole: 'CUSTOMER',
      visibility: 'CUSTOMER',
      customerId: 'cust-A',
      warehouseId: null,
      timezone: 'UTC',
    };

    await handler.count({ filters: { customerId: 'cust-B-tampered' } }, custCtx);
    expect(prismaMock.customerTransaction.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ customerId: 'cust-A' }),
    });

    const csvPath = path.join(tmpRoot, 'flow-cust.csv');
    await handler.writeToFile({}, 'CSV', custCtx, csvPath, async () => undefined);
    const csvText = await fs.promises.readFile(csvPath, 'utf8');
    // Customer export MUST strip internal operatorName column and skip user.findMany
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
    expect(csvText).not.toContain('操作人');
    expect(csvText).not.toContain('Finance Ops');
    expect(csvText).toContain(',-250.75,500,249.25,CUSTOMER_BILL,bill-1,2026-12 月度账单');
    expect(csvText).not.toContain("'-250.75");

    // Staff export STILL includes operatorName and resolves staff name
    prismaMock.customerTransaction.findMany
      .mockResolvedValueOnce([
        {
          id: 'tx-1',
          customerId: 'cust-A',
          type: 'deduction',
          amount: -250.75,
          currency: 'USD',
          balanceBefore: 500,
          balanceAfter: 249.25,
          refType: 'CUSTOMER_BILL',
          refId: 'bill-1',
          operatorId: 'op-1',
          description: '2026-12 月度账单',
          createdAt: new Date('2026-12-15T12:00:00Z'),
          customer: { code: 'CA', name: 'Customer A', billingCurrency: 'USD' },
        },
      ])
      .mockResolvedValueOnce([]);
    const staffCsvPath = path.join(tmpRoot, 'flow-staff.csv');
    await handler.writeToFile({}, 'CSV', staffCtx, staffCsvPath, async () => undefined);
    const staffCsvText = await fs.promises.readFile(staffCsvPath, 'utf8');
    expect(prismaMock.user.findMany).toHaveBeenCalledTimes(1);
    expect(staffCsvText).toContain('操作人');
    expect(staffCsvText).toContain(',-250.75,500,249.25,CUSTOMER_BILL,bill-1,Finance Ops,');
  });

  it('rejects BILL PDF exports synchronously in count() when matched bills exceed 20, while allowing XLSX', async () => {
    const prismaMock = {
      customerBill: { count: jest.fn().mockResolvedValue(21) },
    };
    const handler = new BillExportHandler(prismaMock as any);

    await expect(handler.count({}, staffCtx, 'PDF')).rejects.toThrow(BadRequestException);
    expect(await handler.count({}, staffCtx, 'XLSX')).toBe(21);
  });

  it('rejects PAYMENT_RECEIPTS CSV + mode=all synchronously in count() to prevent silent FX drop', async () => {
    const prismaMock = {
      paymentNotice: { count: jest.fn().mockResolvedValue(0) },
      currencyExchangeRecord: { count: jest.fn().mockResolvedValue(5) },
    };
    const handler = new PaymentReceiptsExportHandler(prismaMock as any);

    await expect(handler.count({ options: { mode: 'all' } }, staffCtx, 'CSV')).rejects.toThrow(
      BadRequestException,
    );
    await expect(handler.count({}, staffCtx, 'CSV')).rejects.toThrow(BadRequestException);
    expect(await handler.count({ options: { mode: 'exchanges' } }, staffCtx, 'CSV')).toBe(5);
    expect(await handler.count({ options: { mode: 'all' } }, staffCtx, 'XLSX')).toBe(5);
  });

  it('writes 2-sheet XLSX (水单核销 + 换汇记录) for PAYMENT_RECEIPTS', async () => {
    const prismaMock = {
      paymentNotice: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'pn-1',
              noticeNo: 'PAY-261215-0001',
              remitCurrency: 'USD',
              remitAmount: 100,
              exchangeRate: 1.35,
              creditedCurrency: 'CAD',
              creditedAmount: 135,
              referenceNo: 'WIRE-001',
              settleBill: true,
              status: 'VERIFIED',
              verifiedAt: new Date('2026-12-15T13:00:00Z'),
              rejectReason: null,
              remark: 'OK',
              createdAt: new Date('2026-12-15T12:00:00Z'),
              customer: { code: 'CA', name: 'Customer A' },
              bill: { billNo: 'BILL-202612-0001' },
              bankAccount: { accountCode: 'BANK-CA', bankName: 'RBC' },
            },
          ])
          .mockResolvedValueOnce([]),
      },
      currencyExchangeRecord: {
        count: jest.fn().mockResolvedValue(1),
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'fx-1',
              exchangeNo: 'FX-261215-0001',
              fromCurrency: 'USD',
              fromAmount: 100,
              toCurrency: 'CAD',
              toAmount: 135,
              exchangeRate: 1.35,
              remark: 'Auto FX',
              createdAt: new Date('2026-12-15T13:00:00Z'),
              customer: { code: 'CA', name: 'Customer A' },
              paymentNotice: { noticeNo: 'PAY-261215-0001' },
            },
          ])
          .mockResolvedValueOnce([]),
      },
    };

    const handler = new PaymentReceiptsExportHandler(prismaMock as any);
    expect(await handler.count({}, staffCtx)).toBe(2);

    const xlsxPath = path.join(tmpRoot, 'receipts.xlsx');
    const res = await handler.writeToFile({}, 'XLSX', staffCtx, xlsxPath, async () => undefined);
    expect(res.rowCount).toBe(2);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(xlsxPath);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['水单核销', '换汇记录']);
    expect(wb.getWorksheet('水单核销')!.rowCount).toBe(2);
    expect(wb.getWorksheet('换汇记录')!.rowCount).toBe(2);
  });
});
