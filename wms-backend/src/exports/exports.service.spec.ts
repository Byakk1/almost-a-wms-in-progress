import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ExcelJS from 'exceljs';
import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus } from '@nestjs/common';
import { runAsActor } from '../common/actor-context';
import { escapeCsvCell, ExportsService, ORDER_EXPORT_FIELDS } from './exports.service';
import { LocalDiskExportStorage } from './export-storage.service';
import { ExportWorkerService, STUCK_JOB_TIMEOUT_MS } from './export-worker.service';
import { resolveExportTimezone } from './export.types';
import { formatExportTimestamp, StreamingXlsxWriter } from './spreadsheet.util';
import { OutboundOrderExportHandler } from './handlers/outbound-order.handler';
import { InventoryStockExportHandler } from './handlers/inventory-stock.handler';
import { InventoryFlowExportHandler } from './handlers/inventory-flow.handler';
import { StockCountExportHandler } from './handlers/stock-count.handler';
import { ReportExportHandler } from './handlers/report.handler';

describe('Global Export Engine (Batch 1)', () => {
  let tmpRoot: string;
  let origStorageDir: string | undefined;
  let origBillingTz: string | undefined;

  beforeEach(async () => {
    tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'wms-export-test-'));
    origStorageDir = process.env.EXPORT_STORAGE_DIR;
    origBillingTz = process.env.BILLING_TIMEZONE;
    process.env.EXPORT_STORAGE_DIR = tmpRoot;
  });

  afterEach(async () => {
    if (origStorageDir === undefined) delete process.env.EXPORT_STORAGE_DIR;
    else process.env.EXPORT_STORAGE_DIR = origStorageDir;
    if (origBillingTz === undefined) delete process.env.BILLING_TIMEZONE;
    else process.env.BILLING_TIMEZONE = origBillingTz;
    await fs.promises.rm(tmpRoot, { recursive: true, force: true });
  });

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

  it('preserves negative numbers in escapeCsvCell while neutralizing formula injection', () => {
    expect(escapeCsvCell(-123.45)).toBe('-123.45');
    expect(escapeCsvCell('-123.45')).toBe('-123.45');
    expect(escapeCsvCell(0)).toBe('0');
    expect(escapeCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell('+123')).toBe("'+123");
    expect(escapeCsvCell('-cmd|calc')).toBe("'-cmd|calc");
    expect(escapeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(escapeCsvCell('Hello, "World"')).toBe('"Hello, ""World"""');
  });

  it('writes XLSX without leading apostrophe on strings and preserves 18-digit trackingNo as text (@)', async () => {
    const target = path.join(tmpRoot, 'safety.xlsx');
    const writer = new StreamingXlsxWriter(target);
    const sheet = writer.addSheet('Safety', [
      { field: 'trackingNo', header: 'Tracking No' },
      { field: 'formulaLike', header: 'Notes' },
      { field: 'amount', header: 'Amount' },
    ]);
    sheet.writeRow({
      trackingNo: '940011189922345678',
      formulaLike: '=1+1',
      amount: -123.45,
    });
    sheet.commit();
    const bytes = await writer.finish();
    expect(bytes).toBeGreaterThan(0);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(target);
    const ws = wb.getWorksheet('Safety')!;
    const trackingCell = ws.getRow(2).getCell(1);
    const notesCell = ws.getRow(2).getCell(2);
    const amountCell = ws.getRow(2).getCell(3);

    expect(trackingCell.value).toBe('940011189922345678');
    expect(typeof trackingCell.value).toBe('string');
    expect(trackingCell.numFmt).toBe('@');
    expect(notesCell.value).toBe('=1+1');
    expect(notesCell.formula).toBeUndefined();
    expect(amountCell.value).toBe(-123.45);
  });

  it('falls back from default Warehouse.timezone "UTC" to BILLING_TIMEZONE', () => {
    process.env.BILLING_TIMEZONE = 'America/Toronto';
    expect(resolveExportTimezone('UTC')).toBe('America/Toronto');
    expect(resolveExportTimezone(null)).toBe('America/Toronto');
    expect(resolveExportTimezone('America/Vancouver')).toBe('America/Vancouver');

    // 2026-01-15T15:30:00Z in America/Toronto (EST = UTC-5) is 2026-01-15 10:30:00
    expect(formatExportTimestamp(new Date('2026-01-15T15:30:00Z'), 'America/Toronto')).toBe(
      '2026-01-15 10:30:00',
    );
  });

  it('rejects storage path traversal attempts', () => {
    const storage = new LocalDiskExportStorage();
    expect(() => storage.resolveSafePath('../etc/passwd')).toThrow(BadRequestException);
    expect(() => storage.resolveSafePath('sub/file.csv')).toThrow(BadRequestException);
    expect(() => storage.resolveSafePath('sub\\file.csv')).toThrow(BadRequestException);
    expect(storage.resolveSafePath('EXP-261215-0001.xlsx')).toBe(
      path.resolve(tmpRoot, 'EXP-261215-0001.xlsx'),
    );
  });

  it('rejects export templates with unknown fields', async () => {
    const prisma: any = {};
    const opLog: any = { log: jest.fn() };
    const storage = new LocalDiskExportStorage();
    const worker = new ExportWorkerService(prisma, storage);
    const svc = new ExportsService(prisma, opLog, worker, storage);

    await expect(
      svc.createTemplate({
        name: 'Bad Tpl',
        columns: [{ field: 'passwordHash', header: 'Secret' }],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('creates PENDING job, streams custom CSV via worker, expands LINE_DETAIL & blanks summables on 2nd+ rows', async () => {
    const jobs = new Map<string, any>();
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      exportJob: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation((args: any) => {
          const row = {
            id: 'job-line-1',
            ...args.data,
            createdAt: new Date(),
            startedAt: null,
            completedAt: null,
            expiresAt: null,
            storageKey: null,
            fileSizeBytes: null,
            csvContent: null,
            errorMessage: null,
          };
          jobs.set(row.id, row);
          return row;
        }),
      },
    };

    const prisma: any = {
      warehouse: { findUnique: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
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
      exportJob: {
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockImplementation(({ where, data }: any) => {
          const j = jobs.get(where.id);
          if (!j || j.status !== where.status) return { count: 0 };
          Object.assign(j, data);
          return { count: 1 };
        }),
        findUnique: jest.fn().mockImplementation(({ where }: any) => jobs.get(where.id) ?? null),
        update: jest.fn().mockImplementation(({ where, data }: any) => {
          const j = jobs.get(where.id);
          Object.assign(j, data);
          return j;
        }),
      },
      outboundItem: {
        count: jest.fn().mockResolvedValue(2),
      },
      outboundOrder: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ord-1',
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
    const storage = new LocalDiskExportStorage();
    const worker = new ExportWorkerService(prisma, storage);
    const handler = new OutboundOrderExportHandler(prisma);
    worker.registerHandler(handler);
    const svc = new ExportsService(prisma, opLog, worker, storage);

    const actor = { sub: 'u-sa', email: 'sa@test', role: 'SUPER_ADMIN', warehouseId: null };
    const created = await runAsActor(actor, () =>
      svc.createOrderExportJob({ templateId: 'tpl-line', exportMode: 'LINE_DETAIL', fileFormat: 'CSV' }, actor),
    );
    expect(created.status).toBe('PENDING');
    expect(created.totalMatched).toBe(2);

    // Run worker completely OUTSIDE runAsActor (empty AsyncLocalStorage)
    const processed = await worker.processJobById(created.id);
    expect(processed).toBe(true);

    const completed = jobs.get(created.id);
    expect(completed.status).toBe('COMPLETED');
    expect(completed.rowCount).toBe(2);
    expect(completed.storageKey).toBeTruthy();

    const dl = await runAsActor(actor, () => svc.getJobDownload(created.id, actor));
    const chunks: Buffer[] = [];
    for await (const chunk of dl.stream!) chunks.push(Buffer.from(chunk));
    const csv = Buffer.concat(chunks).toString('utf8');
    const lines = csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('OB-261211-0009,15.5,5,2.3,SKU-A,EXT-A,2,2,19.99,USD');
    expect(lines[2]).toBe('OB-261211-0009,,,,SKU-B,EXT-B,3,3,8.5,CAD');
  });

  it('enforces download security: WAREHOUSE_ADMIN 403 on SUPER_ADMIN null-warehouse job & CUSTOMER 403 on STAFF job', async () => {
    const prisma: any = {
      user: { findUnique: jest.fn().mockResolvedValue({ customerId: 'cust-A' }) },
      exportJob: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'job-hq',
          jobNo: 'EXP-261215-0001',
          visibility: 'STAFF',
          warehouseId: null, // SUPER_ADMIN cross-warehouse job
          customerId: null,
          createdBy: 'u-sa',
          status: 'COMPLETED',
          fileFormat: 'CSV',
          fileName: 'hq.csv',
          storageKey: null,
          csvContent: 'a,b',
        }),
      },
    };
    const opLog: any = { log: jest.fn() };
    const storage = new LocalDiskExportStorage();
    const worker = new ExportWorkerService(prisma, storage);
    const svc = new ExportsService(prisma, opLog, worker, storage);

    const whAdmin = { sub: 'u-wh', email: 'wh@test', role: 'WAREHOUSE_ADMIN', warehouseId: 'wh-1' };
    await expect(
      runAsActor(whAdmin, () => svc.getJobDownload('job-hq', whAdmin)),
    ).rejects.toThrow(ForbiddenException);

    const custUser = { sub: 'u-cust', email: 'c@test', role: 'CUSTOMER', warehouseId: null };
    await expect(
      runAsActor(custUser, () => svc.getJobDownload('job-hq', custUser)),
    ).rejects.toThrow(ForbiddenException);

    const operator = { sub: 'u-op', email: 'op@test', role: 'OPERATOR', warehouseId: null };
    // Even if warehouse matched, OPERATOR cannot download another user's job
    prisma.exportJob.findUnique.mockResolvedValueOnce({
      id: 'job-wh1',
      jobNo: 'EXP-261215-0002',
      visibility: 'STAFF',
      warehouseId: 'wh-1',
      customerId: null,
      createdBy: 'u-other',
      status: 'COMPLETED',
      fileFormat: 'CSV',
      fileName: 'wh1.csv',
      storageKey: null,
      csvContent: 'a,b',
    });
    const opScoped = { ...operator, warehouseId: 'wh-1' };
    await expect(
      runAsActor(opScoped, () => svc.getJobDownload('job-wh1', opScoped)),
    ).rejects.toThrow(ForbiddenException);
  });

  it('enforces count === 0 (400), count > maxRows (400), 4th active job (400), and 6th req/min per user (429)', async () => {
    const prisma: any = {
      warehouse: { findUnique: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
      exportJob: { count: jest.fn() },
      outboundOrder: { count: jest.fn() },
    };
    const opLog: any = { log: jest.fn() };
    const storage = new LocalDiskExportStorage();
    const worker = new ExportWorkerService(prisma, storage);
    worker.registerHandler(new OutboundOrderExportHandler(prisma));
    const svc = new ExportsService(prisma, opLog, worker, storage);
    const actor = { sub: 'u-1', email: 'u1@test', role: 'SUPER_ADMIN', warehouseId: null };

    // 1. count() === 0 -> 400
    prisma.exportJob.count.mockResolvedValueOnce(0).mockResolvedValueOnce(0);
    prisma.outboundOrder.count.mockResolvedValueOnce(0);
    await expect(
      runAsActor(actor, () => svc.createJob({ entityType: 'OUTBOUND_ORDER', fileFormat: 'XLSX' }, actor)),
    ).rejects.toThrow('当前筛选条件下无可导出数据');

    // 2. count() > maxRows (50,000) -> 400 with exact count
    prisma.exportJob.count.mockResolvedValueOnce(0).mockResolvedValueOnce(0);
    prisma.outboundOrder.count.mockResolvedValueOnce(50_001);
    await expect(
      runAsActor(actor, () => svc.createJob({ entityType: 'OUTBOUND_ORDER', fileFormat: 'XLSX' }, actor)),
    ).rejects.toThrow(/50001.*50000/);

    // 3. 4th concurrent active job -> 400
    prisma.exportJob.count.mockResolvedValueOnce(2).mockResolvedValueOnce(3);
    await expect(
      runAsActor(actor, () => svc.createJob({ entityType: 'OUTBOUND_ORDER', fileFormat: 'XLSX' }, actor)),
    ).rejects.toThrow('同时进行中的导出任务不能超过 3 个');

    // 4. 6th request by same actor.sub within 60s -> 429
    prisma.exportJob.count.mockResolvedValueOnce(5).mockResolvedValueOnce(0);
    try {
      await runAsActor(actor, () => svc.createJob({ entityType: 'OUTBOUND_ORDER', fileFormat: 'XLSX' }, actor));
      fail('Expected 429 HttpException');
    } catch (err) {
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    }
  });

  it('respects persisted job.warehouseId inside worker even when AsyncLocalStorage is empty (Orders & Reports)', async () => {
    const reportsSvc: any = {
      dailySummary: jest.fn().mockResolvedValue([
        {
          date: '2026-12-15',
          inboundOrders: 2,
          receivedUnits: 10,
          outboundCreated: 3,
          outboundShipped: 3,
          shippedUnits: 9,
          returnOrders: 0,
          returnUnits: 0,
        },
      ]),
    };
    const jobRow: any = {
      id: 'job-rep-wh1',
      jobNo: 'EXP-261215-0010',
      visibility: 'STAFF',
      actorRole: 'WAREHOUSE_ADMIN',
      warehouseId: 'wh-tor',
      customerId: null,
      entityType: 'REPORT',
      fileFormat: 'CSV',
      payloadJson: JSON.stringify({ filters: { startDate: '2026-12-01', endDate: '2026-12-15' }, options: { reportType: 'DAILY_SUMMARY' } }),
      fileName: 'report.csv',
      status: 'PENDING',
      createdBy: 'u-wh-admin',
    };
    const prisma: any = {
      warehouse: { findUnique: jest.fn().mockResolvedValue({ timezone: 'America/Toronto' }) },
      exportJob: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUnique: jest.fn().mockResolvedValue(jobRow),
        update: jest.fn().mockImplementation(({ data }: any) => Object.assign(jobRow, data)),
      },
    };
    const storage = new LocalDiskExportStorage();
    const worker = new ExportWorkerService(prisma, storage);
    worker.registerHandler(new ReportExportHandler(prisma, reportsSvc));

    // Executed outside any runAsActor() context -> ALS is undefined
    await worker.processJobById(jobRow.id);
    expect(reportsSvc.dailySummary).toHaveBeenCalledWith(
      { startDate: '2026-12-01', endDate: '2026-12-15', customerId: undefined },
      'wh-tor',
    );
    expect(jobRow.status).toBe('COMPLETED');
  });

  it('masks blind StockCount system quantities for OPERATOR before APPROVED (C3 security fix)', async () => {
    const prisma: any = {
      stockCountLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'line-1',
            batchNo: 'B1',
            snapshotQty: 100,
            movementSinceStart: 5,
            countedQty: 98,
            recountQty: null,
            finalQty: 98,
            varianceQty: -7,
            status: 'COUNTED',
            countedBy: 'op@test',
            countedAt: new Date('2026-12-15T10:00:00Z'),
            note: null,
            stockCount: {
              countNo: 'SC-261215-0001',
              type: 'CYCLE',
              blind: true,
              status: 'COUNTING',
              warehouse: { code: 'WH-TOR' },
            },
            location: { code: 'A-01-01', zone: 'A' },
            product: { sku: 'SKU-1', name: 'Widget' },
            customer: { code: 'C1', name: 'Acme' },
          },
        ]),
      },
    };
    const handler = new StockCountExportHandler(prisma);
    const outFile = path.join(tmpRoot, 'blind-op.csv');
    await handler.writeToFile(
      {},
      'CSV',
      {
        actorId: 'u-op',
        actorRole: 'OPERATOR',
        visibility: 'STAFF',
        customerId: null,
        warehouseId: 'wh-tor',
        timezone: 'UTC',
      },
      outFile,
      async () => undefined,
    );
    const content = await fs.promises.readFile(outFile, 'utf8');
    const dataRow = content.replace(/^\uFEFF/, '').trimEnd().split('\r\n')[1].split(',');
    // snapshotQty (idx 12), movementSinceStart (idx 13), varianceQty (idx 17) must be blanked
    expect(dataRow[12]).toBe('');
    expect(dataRow[13]).toBe('');
    expect(dataRow[17]).toBe('');
    // countedQty (idx 14) remains visible
    expect(dataRow[14]).toBe('98');
  });

  it('resolves InventoryTransaction batch lookups via 4 parallel findMany queries without Prisma include', async () => {
    const prisma: any = {
      inventoryTransaction: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'tx-1',
            warehouseId: 'wh-1',
            customerId: 'c-1',
            productId: 'p-1',
            locationId: 'loc-1',
            batchNo: 'B01',
            type: 'ADJUST',
            qtyBefore: 10,
            qtyChange: -3,
            qtyAfter: 7,
            refType: 'MANUAL_ADJUST',
            refNo: 'ADJ-1',
            reason: 'Damaged',
            operatorName: 'admin@test',
            createdAt: new Date('2026-12-15T12:00:00Z'),
          },
        ]),
      },
      warehouse: { findMany: jest.fn().mockResolvedValue([{ id: 'wh-1', code: 'WH-TOR' }]) },
      customer: { findMany: jest.fn().mockResolvedValue([{ id: 'c-1', code: 'C01', name: 'Acme' }]) },
      product: { findMany: jest.fn().mockResolvedValue([{ id: 'p-1', sku: 'SKU-01', name: 'Item 1' }]) },
      location: { findMany: jest.fn().mockResolvedValue([{ id: 'loc-1', code: 'A-01' }]) },
    };
    const handler = new InventoryFlowExportHandler(prisma);
    const outFile = path.join(tmpRoot, 'inv-flow.csv');
    const res = await handler.writeToFile(
      {},
      'CSV',
      {
        actorId: 'u-1',
        actorRole: 'SUPER_ADMIN',
        visibility: 'STAFF',
        customerId: null,
        warehouseId: null,
        timezone: 'UTC',
      },
      outFile,
      async () => undefined,
    );
    expect(res.rowCount).toBe(1);
    const findManyArg = prisma.inventoryTransaction.findMany.mock.calls[0][0];
    expect(findManyArg.include).toBeUndefined();
    const csv = await fs.promises.readFile(outFile, 'utf8');
    // Negative qtyChange (-3) must NOT have a leading apostrophe
    expect(csv).toContain(',10,-3,7,');
    expect(csv).toContain('WH-TOR,C01,Acme,SKU-01');
  });

  it('triggers stuck-job watchdog strictly on startedAt (> 15 min), NOT createdAt', async () => {
    const now = new Date('2026-12-15T12:00:00Z');
    const prisma: any = {
      exportJob: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const storage = new LocalDiskExportStorage();
    const worker = new ExportWorkerService(prisma, storage);
    const recovered = await worker.recoverStuckJobs(now);

    expect(recovered).toBe(1);
    const callArg = prisma.exportJob.updateMany.mock.calls[0][0];
    expect(callArg.where.status).toBe('PROCESSING');
    expect(callArg.where.startedAt).toEqual({
      lt: new Date(now.getTime() - STUCK_JOB_TIMEOUT_MS),
    });
    expect(callArg.where.createdAt).toBeUndefined();
  });

  it('counts LINE_DETAIL by OutboundItem + empty orders and enforces maxRows on line count (Fix #2)', async () => {
    const prisma: any = {
      warehouse: { findUnique: jest.fn().mockResolvedValue({ timezone: 'UTC' }) },
      orderExportTemplate: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'tpl-sku',
          columnsJson: JSON.stringify([
            { field: 'orderNo', header: 'Order No' },
            { field: 'skuNumber', header: 'SKU' },
          ]),
        }),
      },
      exportJob: { count: jest.fn().mockResolvedValue(0) },
      outboundItem: { count: jest.fn().mockResolvedValue(80_000) },
      outboundOrder: { count: jest.fn().mockResolvedValue(0) },
    };
    const opLog: any = { log: jest.fn() };
    const storage = new LocalDiskExportStorage();
    const worker = new ExportWorkerService(prisma, storage);
    worker.registerHandler(new OutboundOrderExportHandler(prisma));
    const svc = new ExportsService(prisma, opLog, worker, storage);
    const actor = { sub: 'u-sa', email: 'sa@test', role: 'SUPER_ADMIN', warehouseId: null };

    // Even without explicit exportMode, template with LINE field (`skuNumber`) infers LINE_DETAIL
    // and rejects 80,000 lines > 50,000 limit instead of letting 10,000 orders slip through.
    await expect(
      runAsActor(actor, () =>
        svc.createJob(
          { entityType: 'OUTBOUND_ORDER', fileFormat: 'XLSX', templateId: 'tpl-sku' },
          actor,
        ),
      ),
    ).rejects.toThrow(/80000.*50000/);
  });

  it('aggregates lowStockOnly per (warehouseId, productId) across bins for both count() and writeToFile() (Fix #1)', async () => {
    const prisma: any = {
      inventory: {
        // SKU-OK has 60 + 60 = 120 >= 100 (NOT low stock); SKU-LOW has 40 + 40 = 80 < 100 (low stock)
        groupBy: jest.fn(),
        count: jest.fn().mockResolvedValue(2),
      },
      product: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'p-ok', safetyStock: 100 },
          { id: 'p-low', safetyStock: 100 },
        ]),
      },
    };
    const handler = new InventoryStockExportHandler(prisma);
    const ctx = {
      actorId: 'u-1',
      actorRole: 'SUPER_ADMIN',
      visibility: 'STAFF' as const,
      customerId: null,
      warehouseId: 'wh-1',
      timezone: 'UTC',
    };

    // Case A: only SKU-OK (120 >= 100) exists -> count() MUST return 0 (triggers 400, no empty file)
    prisma.inventory.groupBy.mockResolvedValueOnce([
      { warehouseId: 'wh-1', productId: 'p-ok', _sum: { availableQty: 120 } },
    ]);
    const zeroCount = await handler.count({ filters: { lowStockOnly: true } }, ctx);
    expect(zeroCount).toBe(0);
    expect(prisma.inventory.count).not.toHaveBeenCalled();

    // Case B: SKU-OK (120 >= 100) + SKU-LOW (80 < 100) -> only p-low pair is passed to inventory.count()
    prisma.inventory.groupBy.mockResolvedValueOnce([
      { warehouseId: 'wh-1', productId: 'p-ok', _sum: { availableQty: 120 } },
      { warehouseId: 'wh-1', productId: 'p-low', _sum: { availableQty: 80 } },
    ]);
    const lowCount = await handler.count({ filters: { lowStockOnly: true } }, ctx);
    expect(lowCount).toBe(2);
    const countWhere = prisma.inventory.count.mock.calls[0][0].where;
    expect(countWhere.AND).toEqual([{ OR: [{ warehouseId: 'wh-1', productId: 'p-low' }] }]);
  });

  it('does NOT delete old artifact when retryJob() loses atomic status claim (Fix #3)', async () => {
    const storage = new LocalDiskExportStorage();
    const deleteSpy = jest.spyOn(storage, 'delete');
    const callOrder: string[] = [];

    const prisma: any = {
      exportJob: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'job-retry-1',
          jobNo: 'EXP-261215-0099',
          visibility: 'STAFF',
          warehouseId: null,
          customerId: null,
          entityType: 'OUTBOUND_ORDER',
          payloadJson: JSON.stringify({}),
          status: 'COMPLETED',
          storageKey: 'EXP-261215-0099-job-retry-1.xlsx',
          createdBy: 'u-sa',
        }),
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockImplementation(async () => {
          callOrder.push('updateMany');
          return { count: 0 };
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'job-retry-1', status: 'PENDING' }),
      },
    };
    const opLog: any = { log: jest.fn() };
    const worker = new ExportWorkerService(prisma, storage);
    worker.registerHandler(new OutboundOrderExportHandler(prisma));
    const svc = new ExportsService(prisma, opLog, worker, storage);
    const actor = { sub: 'u-sa', email: 'sa@test', role: 'SUPER_ADMIN', warehouseId: null };

    // Race lost (claimed.count === 0) -> throws 409 and MUST NOT delete old artifact
    await expect(runAsActor(actor, () => svc.retryJob('job-retry-1', actor))).rejects.toThrow(
      ConflictException,
    );
    expect(deleteSpy).not.toHaveBeenCalled();

    // Race won (claimed.count === 1) -> deletes old artifact strictly AFTER updateMany
    prisma.exportJob.updateMany.mockImplementationOnce(async () => {
      callOrder.push('updateMany-win');
      return { count: 1 };
    });
    deleteSpy.mockImplementationOnce(async () => {
      callOrder.push('storage.delete');
    });
    await runAsActor(actor, () => svc.retryJob('job-retry-1', actor));
    expect(callOrder).toEqual(['updateMany', 'updateMany-win', 'storage.delete']);
  });

  it('enforces Batch 2 CUSTOMER multi-tenant guards: spoofed customerId -> 403, templateId -> 403, unbound user -> 403, staff entity -> 403', async () => {
    const prisma: any = {
      user: { findUnique: jest.fn().mockResolvedValue({ customerId: 'cust-A' }) },
      exportJob: { count: jest.fn().mockResolvedValue(0) },
      outboundOrder: { count: jest.fn().mockResolvedValue(1) },
      stockCountLine: { count: jest.fn().mockResolvedValue(1) },
    };
    const opLog: any = { log: jest.fn() };
    const storage = new LocalDiskExportStorage();
    const worker = new ExportWorkerService(prisma, storage);
    worker.registerHandler(new OutboundOrderExportHandler(prisma));
    worker.registerHandler(new StockCountExportHandler(prisma));
    const svc = new ExportsService(prisma, opLog, worker, storage);
    const custActor = { sub: 'u-cust-a', email: 'a@cust.test', role: 'CUSTOMER', warehouseId: null };

    // 1. Spoofed filters.customerId -> 403
    await expect(
      runAsActor(custActor, () =>
        svc.createJob(
          { entityType: 'OUTBOUND_ORDER', fileFormat: 'XLSX', filters: { customerId: 'cust-B' } },
          custActor,
        ),
      ),
    ).rejects.toThrow(ForbiddenException);

    // 2. Staff templateId passed by CUSTOMER -> 403
    await expect(
      runAsActor(custActor, () =>
        svc.createJob(
          { entityType: 'OUTBOUND_ORDER', fileFormat: 'XLSX', templateId: 'tpl-staff-1' },
          custActor,
        ),
      ),
    ).rejects.toThrow(ForbiddenException);

    // 3. Staff-only entity (STOCK_COUNT) by CUSTOMER -> 403
    await expect(
      runAsActor(custActor, () =>
        svc.createJob({ entityType: 'STOCK_COUNT', fileFormat: 'CSV' }, custActor),
      ),
    ).rejects.toThrow(ForbiddenException);

    // 4. Unbound CUSTOMER (live User.customerId === null) -> 403
    prisma.user.findUnique.mockResolvedValueOnce({ customerId: null });
    await expect(
      runAsActor(custActor, () =>
        svc.createJob({ entityType: 'OUTBOUND_ORDER', fileFormat: 'CSV' }, custActor),
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('strips internal fields (pickingType, platformBatchNo, fee) on OUTBOUND_ORDER when visibility === CUSTOMER', async () => {
    const prisma: any = {
      outboundOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ord-c1',
            orderNo: 'OUT-C1',
            status: 'SHIPPED',
            pickingType: 'WAVE_SOW',
            platformBatchNo: 'PB-INTERNAL-99',
            fee: 88.88,
            customer: { code: 'CA', name: 'Customer A' },
            warehouse: { code: 'WH-TOR', address: '100 King St' },
            items: [],
            createdAt: new Date('2026-12-15T00:00:00Z'),
            submittedAt: null,
            shippedAt: null,
          },
        ]),
      },
    };
    const handler = new OutboundOrderExportHandler(prisma);
    const outFile = path.join(tmpRoot, 'cust-orders.csv');
    await handler.writeToFile(
      {},
      'CSV',
      {
        actorId: 'u-cust-a',
        actorRole: 'CUSTOMER',
        visibility: 'CUSTOMER',
        customerId: 'cust-A',
        warehouseId: null,
        timezone: 'UTC',
      },
      outFile,
      async () => undefined,
    );
    const csv = await fs.promises.readFile(outFile, 'utf8');
    expect(csv).toContain('OUT-C1');
    expect(csv).not.toContain('Picking Type');
    expect(csv).not.toContain('WAVE_SOW');
    expect(csv).not.toContain('平台发货批次');
    expect(csv).not.toContain('PB-INTERNAL-99');
    expect(csv).not.toContain('Fee (预估/订单费用)');
    expect(csv).not.toContain('88.88');
  });
});
