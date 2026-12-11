import { BadRequestException } from '@nestjs/common';
import { escapeCsvCell, ExportsService, ORDER_EXPORT_FIELDS } from './exports.service';

describe('ExportsService', () => {
  it('exposes all 41 core fields in ORDER_EXPORT_FIELDS', () => {
    const fieldSet = new Set(ORDER_EXPORT_FIELDS.map((f) => f.field));
    const required41 = [
      'shipperId', 'shipperNameZh', 'shipperNameEn', 'serviceName',
      'customerRef', 'platformRef', 'orderNo', 'inboundOrderNo',
      'createdAt', 'trackingNo', 'trackingNo1', 'multiPackage',
      'recipientZip', 'recipientCountry', 'recipientProvince', 'recipientCity',
      'fee', 'totalWeightKg', 'totalVolumeCbm',
      'packageActualWeight', 'packageBillingWeight', 'packageActualVolume',
      'platformCode', 'warehouseCode', 'warehouseAddress', 'orderSource',
      'productTotalQty', 'submittedAt', 'shippedAt', 'pickingType',
      'skuNumber', 'externalSkuId', 'requiredQty', 'shippedQty',
      'nameZh', 'nameEn', 'declaredValue', 'currency',
      'hasShippingBag', 'productWeight', 'weightUnit',
    ];
    for (const key of required41) {
      expect(fieldSet.has(key)).toBe(true);
    }
  });

  it('neutralizes CSV formula injection and escapes commas/quotes', () => {
    expect(escapeCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell('Hello, "World"')).toBe('"Hello, ""World"""');
    expect(escapeCsvCell('+123')).toBe("'+123");
  });

  it('rejects export templates with unknown fields', async () => {
    const prisma: any = {};
    const opLog: any = { log: jest.fn() };
    const svc = new ExportsService(prisma, opLog);

    await expect(
      svc.createTemplate({
        name: 'Bad Tpl',
        columns: [{ field: 'passwordHash', header: 'Secret' }],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('generates UTF-8 BOM CSV with custom template headers', async () => {
    let capturedCsv = '';
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      exportJob: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation((args: any) => {
          capturedCsv = args.data.csvContent;
          return {
            id: 'job-1',
            jobNo: args.data.jobNo,
            fileName: args.data.fileName,
            status: 'COMPLETED',
            rowCount: args.data.rowCount,
          };
        }),
      },
    };
    const prisma: any = {
      orderExportTemplate: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'tpl-1',
          columnsJson: JSON.stringify([
            { field: 'orderNo', header: 'Order Number' },
            { field: 'trackingNo', header: 'Tracking' },
          ]),
        }),
      },
      outboundOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            orderNo: 'OUT-100',
            status: 'SHIPPED',
            trackingNo: 'TRK-100',
            customer: { code: 'C1', name: 'Acme' },
            warehouse: { code: 'WH-TOR', address: '100 King St' },
            items: [],
            createdAt: new Date('2026-12-11T00:00:00Z'),
            submittedAt: null,
            shippedAt: null,
          },
        ]),
      },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const opLog: any = { log: jest.fn() };
    const svc = new ExportsService(prisma, opLog);

    const job = await svc.createOrderExportJob({ templateId: 'tpl-1' });
    expect(job.rowCount).toBe(1);
    expect(capturedCsv.startsWith('\uFEFFOrder Number,Tracking\r\nOUT-100,TRK-100')).toBe(true);
  });

  it('expands 1 row per SKU in LINE_DETAIL mode and blanks order-level summables on 2nd+ rows', async () => {
    let capturedCsv = '';
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      exportJob: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation((args: any) => {
          capturedCsv = args.data.csvContent;
          return {
            id: 'job-2',
            jobNo: args.data.jobNo,
            fileName: args.data.fileName,
            status: 'COMPLETED',
            rowCount: args.data.rowCount,
          };
        }),
      },
    };
    const prisma: any = {
      orderExportTemplate: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'tpl-line',
          columnsJson: JSON.stringify([
            { field: 'orderNo', header: 'W.H. Order No.' },
            { field: 'fee', header: 'Fee' },
            { field: 'productTotalQty', header: 'Product Total Quantity' },
            { field: 'packageActualWeight', header: 'Package Actual Weight' },
            { field: 'skuNumber', header: 'SKU Number' },
            { field: 'externalSkuId', header: 'SKU ID' },
            { field: 'requiredQty', header: 'Quantity' },
            { field: 'shippedQty', header: 'Outbound Quantity' },
            { field: 'declaredValue', header: 'Declare Value' },
            { field: 'currency', header: 'Currency' },
          ]),
        }),
      },
      outboundOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            orderNo: 'OB-261211-0009',
            status: 'SHIPPED',
            fee: 15.5,
            packageActualWeight: 2.3,
            customer: { code: 'C1', name: 'Acme' },
            warehouse: { code: 'WH-TOR', address: '100 King St' },
            createdAt: new Date('2026-12-11T00:00:00Z'),
            submittedAt: new Date('2026-12-11T00:05:00Z'),
            shippedAt: new Date('2026-12-11T03:00:00Z'),
            items: [
              {
                requiredQty: 2,
                shippedQty: 2,
                declaredValue: 19.99,
                currency: 'USD',
                product: { sku: 'SKU-A', externalSkuId: 'EXT-A', declaredValue: 12, currency: 'CAD' },
              },
              {
                requiredQty: 3,
                shippedQty: 3,
                declaredValue: 8.5,
                currency: 'CAD',
                product: { sku: 'SKU-B', externalSkuId: 'EXT-B', declaredValue: 8.5, currency: 'CAD' },
              },
            ],
          },
        ]),
      },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const opLog: any = { log: jest.fn() };
    const svc = new ExportsService(prisma, opLog);

    const job = await svc.createOrderExportJob({ templateId: 'tpl-line', exportMode: 'LINE_DETAIL' });
    expect(job.rowCount).toBe(2);
    const lines = capturedCsv.replace(/^\uFEFF/, '').split('\r\n');
    expect(lines).toHaveLength(3);
    // Row 1 keeps order-level summables (fee=15.5, productTotalQty=5, packageActualWeight=2.3)
    expect(lines[1]).toBe('OB-261211-0009,15.5,5,2.3,SKU-A,EXT-A,2,2,19.99,USD');
    // Row 2 blanks fee/productTotalQty/packageActualWeight while keeping line-level SKU values
    expect(lines[2]).toBe('OB-261211-0009,,,,SKU-B,EXT-B,3,3,8.5,CAD');
  });
});
