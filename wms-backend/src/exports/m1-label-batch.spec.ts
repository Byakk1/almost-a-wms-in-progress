import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PDFDocument } from 'pdf-lib';
import { runAsActor } from '../common/actor-context';
import { approxBase64Bytes, decodeBase64Strict, MAX_LABEL_BYTES, sanitizeBase64Payload } from '../common/base64.util';
import { PortalService } from '../portal/portal.service';
import { ExportsService } from './exports.service';
import { ExportWorkerService } from './export-worker.service';
import { LocalDiskExportStorage } from './export-storage.service';
import { OrderLabelBatchExportHandler } from './handlers/order-label-batch.handler';
import type { ExportHandler, ResolvedExportContext } from './export.types';

// Valid 1x1 red PNG
const VALID_1X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

async function makeValidPdfBase64(width = 288, height = 432): Promise<string> {
  const doc = await PDFDocument.create();
  doc.addPage([width, height]);
  const bytes = await doc.save();
  return Buffer.from(bytes).toString('base64');
}

describe('M1 Export Security Hardening & ORDER_LABEL_BATCH', () => {
  let tmpRoot: string;
  let origMaxOrders: string | undefined;
  let origMaxBytes: string | undefined;

  beforeEach(async () => {
    tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'wms-m1-label-test-'));
    origMaxOrders = process.env.EXPORT_LABEL_MAX_ORDERS;
    origMaxBytes = process.env.EXPORT_LABEL_MAX_BYTES;
    delete process.env.EXPORT_LABEL_MAX_ORDERS;
    delete process.env.EXPORT_LABEL_MAX_BYTES;
  });

  afterEach(async () => {
    if (origMaxOrders === undefined) delete process.env.EXPORT_LABEL_MAX_ORDERS;
    else process.env.EXPORT_LABEL_MAX_ORDERS = origMaxOrders;
    if (origMaxBytes === undefined) delete process.env.EXPORT_LABEL_MAX_BYTES;
    else process.env.EXPORT_LABEL_MAX_BYTES = origMaxBytes;
    await fs.promises.rm(tmpRoot, { recursive: true, force: true });
  });

  it('sanitizes data URL prefixes and strictly validates base64 payloads', () => {
    const clean = sanitizeBase64Payload(`data:application/pdf;base64, ${VALID_1X1_PNG_BASE64}\n`);
    expect(clean).toBe(VALID_1X1_PNG_BASE64);
    expect(approxBase64Bytes(clean)).toBe(Buffer.from(VALID_1X1_PNG_BASE64, 'base64').length);
    expect(decodeBase64Strict(`data:image/png;base64,${VALID_1X1_PNG_BASE64}`)).not.toBeNull();
    expect(decodeBase64Strict('not!!valid@@base64')).toBeNull();
    expect(decodeBase64Strict('')).toBeNull();
  });

  it('enforces allowedRoles and humanSessionOnly across createJob, listJobs, getJobDetail, download, and retry', async () => {
    const storage = new LocalDiskExportStorage();
    const worker = new ExportWorkerService({} as any, storage);

    const labelHandler: ExportHandler = {
      entityType: 'ORDER_LABEL_BATCH',
      allowedRoles: ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE'],
      supportedFormats: ['PDF', 'ZIP'],
      maxRows: 500,
      count: jest.fn().mockResolvedValue(1),
      writeToFile: jest.fn(),
    };
    const reconHandler: ExportHandler = {
      entityType: 'CARRIER_RECON',
      allowedRoles: ['SUPER_ADMIN', 'FINANCE'],
      supportedFormats: ['XLSX'],
      maxRows: 50_000,
      humanSessionOnly: true,
      count: jest.fn().mockResolvedValue(1),
      writeToFile: jest.fn(),
    };
    worker.registerHandler(labelHandler);
    worker.registerHandler(reconHandler);

    const jobsById: Record<string, any> = {
      'job-label': {
        id: 'job-label',
        jobNo: 'EXP-261216-0001',
        entityType: 'ORDER_LABEL_BATCH',
        visibility: 'STAFF',
        warehouseId: 'wh-1',
        customerId: null,
        createdBy: 'wh-admin-1',
        status: 'COMPLETED',
        fileFormat: 'PDF',
        fileName: 'labels.pdf',
        storageKey: null,
        csvContent: null,
        resultJson: JSON.stringify({ successCount: 2, skippedCount: 1, skipped: [{ orderNo: 'O1', reason: 'NO_LABEL' }] }),
        payloadJson: '{}',
      },
      'job-recon': {
        id: 'job-recon',
        jobNo: 'EXP-261216-0002',
        entityType: 'CARRIER_RECON',
        visibility: 'STAFF',
        warehouseId: null,
        customerId: null,
        createdBy: 'fin-1',
        status: 'COMPLETED',
        fileFormat: 'XLSX',
        fileName: 'recon.xlsx',
        storageKey: null,
        csvContent: null,
        resultJson: null,
        payloadJson: '{}',
      },
    };

    const prismaMock = {
      exportJob: {
        findUnique: jest.fn(({ where }) => Promise.resolve(jobsById[where.id] ?? null)),
        findMany: jest.fn().mockResolvedValue([jobsById['job-recon']]),
        count: jest.fn().mockResolvedValue(0),
      },
      warehouse: { findUnique: jest.fn().mockResolvedValue(null) },
    };

    const svc = new ExportsService(prismaMock as any, { log: jest.fn() } as any, worker, storage);

    // 1. FINANCE cannot access ORDER_LABEL_BATCH detail/download/retry, and listJobs excludes ORDER_LABEL_BATCH
    const finActor = { sub: 'fin-1', role: 'FINANCE', warehouseId: null };
    await expect(runAsActor(finActor, () => svc.getJobDetail('job-label', finActor))).rejects.toThrow(
      ForbiddenException,
    );
    await expect(runAsActor(finActor, () => svc.getJobDownload('job-label', finActor))).rejects.toThrow(
      ForbiddenException,
    );
    await expect(runAsActor(finActor, () => svc.retryJob('job-label', finActor))).rejects.toThrow(
      ForbiddenException,
    );

    const finList = await runAsActor(finActor, () => svc.listJobs(finActor));
    expect(prismaMock.exportJob.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          entityType: { notIn: ['ORDER_LABEL_BATCH'] },
        }),
      }),
    );
    expect(finList[0]).not.toHaveProperty('resultJson');
    expect(finList[0]).toHaveProperty('resultSummary', null);

    // 2. API Key with SUPER_ADMIN role is blocked on humanSessionOnly CARRIER_RECON across create/detail/download/retry/list
    const apiKeyAdmin = { sub: 'apikey:k1', role: 'SUPER_ADMIN', warehouseId: null, apiKeyId: 'k1' };
    await expect(
      runAsActor(apiKeyAdmin, () =>
        svc.createJob({ entityType: 'CARRIER_RECON', fileFormat: 'XLSX' } as any, apiKeyAdmin),
      ),
    ).rejects.toThrow(ForbiddenException);
    await expect(runAsActor(apiKeyAdmin, () => svc.getJobDetail('job-recon', apiKeyAdmin))).rejects.toThrow(
      ForbiddenException,
    );
    await expect(runAsActor(apiKeyAdmin, () => svc.getJobDownload('job-recon', apiKeyAdmin))).rejects.toThrow(
      ForbiddenException,
    );
    await expect(runAsActor(apiKeyAdmin, () => svc.retryJob('job-recon', apiKeyAdmin))).rejects.toThrow(
      ForbiddenException,
    );
    await runAsActor(apiKeyAdmin, () => svc.listJobs(apiKeyAdmin));
    expect(prismaMock.exportJob.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          entityType: { notIn: ['CARRIER_RECON'] },
        }),
      }),
    );
  });

  it('merges PDF + PNG (4x6 thermal page), skips ZPL/CANCELLED/NO_LABEL/CORRUPT, and produces ZIP with skipped-labels.txt', async () => {
    const validPdfB64 = await makeValidPdfBase64(288, 432);
    const orders = [
      { id: 'o1', orderNo: 'OUT-001', status: 'PACKED', trackingNo: 'TRK001' },
      { id: 'o2', orderNo: 'OUT-002', status: 'PACKED', trackingNo: 'TRK002' },
      { id: 'o3', orderNo: 'OUT-003', status: 'PACKED', trackingNo: null },
      { id: 'o4', orderNo: 'OUT-004', status: 'CANCELLED', trackingNo: 'TRK004' },
      { id: 'o5', orderNo: 'OUT-005', status: 'PACKED', trackingNo: 'TRK005' },
      { id: 'o6', orderNo: 'OUT-006', status: 'PACKED', trackingNo: 'TRK006' },
    ];
    const latestLabels: Record<string, { format: string; contentBase64: string; trackingNo?: string | null } | null> = {
      o1: { format: 'PDF', contentBase64: `data:application/pdf;base64,${validPdfB64}`, trackingNo: 'TRK001' },
      o2: { format: 'PNG', contentBase64: `data:image/png;base64,${VALID_1X1_PNG_BASE64}`, trackingNo: 'TRK002' },
      o3: { format: 'ZPL', contentBase64: Buffer.from('^XA^FO50,50^FDTest^FS^XZ').toString('base64'), trackingNo: null },
      o5: null,
      o6: { format: 'PDF', contentBase64: Buffer.from('not-a-valid-pdf').toString('base64'), trackingNo: 'TRK006' },
    };

    const prismaMock = {
      outboundOrder: {
        findMany: jest.fn().mockResolvedValue(orders),
        count: jest.fn().mockResolvedValue(orders.length),
      },
      orderLabel: {
        findMany: jest.fn().mockResolvedValue([
          { outboundOrderId: 'o1', format: 'PDF', contentBase64: latestLabels.o1!.contentBase64 },
          { outboundOrderId: 'o2', format: 'PNG', contentBase64: latestLabels.o2!.contentBase64 },
          { outboundOrderId: 'o3', format: 'ZPL', contentBase64: latestLabels.o3!.contentBase64 },
          { outboundOrderId: 'o6', format: 'PDF', contentBase64: latestLabels.o6!.contentBase64 },
        ]),
        findFirst: jest.fn(({ where }) => Promise.resolve(latestLabels[where.outboundOrderId] ?? null)),
      },
    };

    const handler = new OrderLabelBatchExportHandler(prismaMock as any);
    const ctx: ResolvedExportContext = {
      actorId: 'u1',
      actorRole: 'WAREHOUSE_ADMIN',
      visibility: 'STAFF',
      customerId: null,
      warehouseId: 'wh-1',
      timezone: 'America/Toronto',
    };

    // Pre-check succeeds
    expect(await handler.count({}, ctx, 'PDF')).toBe(6);

    // 1. Merged PDF: 2 pages (PDF + PNG on 288x432 thermal page), 4 skipped
    const pdfPath = path.join(tmpRoot, 'merged.pdf');
    const pdfRes = await handler.writeToFile({}, 'PDF', ctx, pdfPath, async () => undefined);
    expect(pdfRes.rowCount).toBe(2);
    const pdfParsed = JSON.parse(pdfRes.resultJson!);
    expect(pdfParsed).toEqual({
      successCount: 2,
      skippedCount: 4,
      skipped: [
        { orderNo: 'OUT-003', reason: 'ZPL_NOT_MERGEABLE' },
        { orderNo: 'OUT-004', reason: 'CANCELLED' },
        { orderNo: 'OUT-005', reason: 'NO_LABEL' },
        { orderNo: 'OUT-006', reason: 'CORRUPT' },
      ],
    });
    const mergedDoc = await PDFDocument.load(await fs.promises.readFile(pdfPath));
    expect(mergedDoc.getPageCount()).toBe(2);
    const pngPage = mergedDoc.getPage(1);
    expect(pngPage.getWidth()).toBe(288);
    expect(pngPage.getHeight()).toBe(432);

    // 2. Individual ZIP: 3 files (PDF + PNG + ZPL) + skipped-labels.txt
    const zipPath = path.join(tmpRoot, 'labels.zip');
    const zipRes = await handler.writeToFile({}, 'ZIP', ctx, zipPath, async () => undefined);
    expect(zipRes.rowCount).toBe(3);
    const zipParsed = JSON.parse(zipRes.resultJson!);
    expect(zipParsed).toEqual({
      successCount: 3,
      skippedCount: 3,
      skipped: [
        { orderNo: 'OUT-004', reason: 'CANCELLED' },
        { orderNo: 'OUT-005', reason: 'NO_LABEL' },
        { orderNo: 'OUT-006', reason: 'CORRUPT' },
      ],
    });
    const zipBuf = await fs.promises.readFile(zipPath);
    expect(zipBuf.subarray(0, 2).toString('ascii')).toBe('PK');
    expect(zipBuf.includes(Buffer.from('OUT-001_TRK001.pdf'))).toBe(true);
    expect(zipBuf.includes(Buffer.from('OUT-002_TRK002.png'))).toBe(true);
    expect(zipBuf.includes(Buffer.from('OUT-003.zpl'))).toBe(true);
    expect(zipBuf.includes(Buffer.from('skipped-labels.txt'))).toBe(true);
  });

  it('rejects oversized, over-count, and ZPL-only PDF pre-checks synchronously in count()', async () => {
    const ctx: ResolvedExportContext = {
      actorId: 'u1',
      actorRole: 'WAREHOUSE_ADMIN',
      visibility: 'STAFF',
      customerId: null,
      warehouseId: 'wh-1',
      timezone: 'UTC',
    };

    // Over max orders
    process.env.EXPORT_LABEL_MAX_ORDERS = '2';
    const overOrderHandler = new OrderLabelBatchExportHandler({
      outboundOrder: {
        findMany: jest.fn().mockResolvedValue([
          { id: '1', status: 'PACKED' },
          { id: '2', status: 'PACKED' },
          { id: '3', status: 'PACKED' },
        ]),
        count: jest.fn().mockResolvedValue(3),
      },
    } as any);
    await expect(overOrderHandler.count({}, ctx, 'PDF')).rejects.toThrow(BadRequestException);
    delete process.env.EXPORT_LABEL_MAX_ORDERS;

    // ZPL-only in PDF mode -> 400, but ZIP mode -> 1
    const zplOnlyHandler = new OrderLabelBatchExportHandler({
      outboundOrder: { findMany: jest.fn().mockResolvedValue([{ id: '1', status: 'PACKED' }]) },
      orderLabel: {
        findMany: jest.fn().mockResolvedValue([
          { outboundOrderId: '1', format: 'ZPL', contentBase64: Buffer.from('^XA^XZ').toString('base64') },
        ]),
      },
    } as any);
    await expect(zplOnlyHandler.count({}, ctx, 'PDF')).rejects.toThrow(BadRequestException);
    expect(await zplOnlyHandler.count({}, ctx, 'ZIP')).toBe(1);

    // Over max bytes
    process.env.EXPORT_LABEL_MAX_BYTES = '10';
    const overBytesHandler = new OrderLabelBatchExportHandler({
      outboundOrder: { findMany: jest.fn().mockResolvedValue([{ id: '1', status: 'PACKED' }]) },
      orderLabel: {
        findMany: jest.fn().mockResolvedValue([
          { outboundOrderId: '1', format: 'PDF', contentBase64: Buffer.alloc(64, 'a').toString('base64') },
        ]),
      },
    } as any);
    await expect(overBytesHandler.count({}, ctx, 'PDF')).rejects.toThrow(BadRequestException);
  });

  it('enforces 2MB limit, CANCELLED order block, and base64 prefix cleanup on PortalService.uploadOrderLabel', async () => {
    const prismaMock = {
      outboundOrder: {
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      orderLabel: {
        create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'lbl-1', ...data })),
      },
    };
    const svc = new PortalService(prismaMock as any, {} as any, {} as any, {} as any);

    // 1. CANCELLED order rejected
    prismaMock.outboundOrder.findFirst.mockResolvedValueOnce({
      id: 'ord-c',
      status: 'CANCELLED',
      warehouseId: 'wh-1',
      carrier: null,
      trackingNo: null,
    });
    await expect(
      svc.uploadOrderLabel('cust-1', 'ord-c', { fileName: 'a.pdf', contentBase64: VALID_1X1_PNG_BASE64 }, 'u1'),
    ).rejects.toThrow(BadRequestException);

    // 2. Oversized > 2MB rejected
    prismaMock.outboundOrder.findFirst.mockResolvedValueOnce({
      id: 'ord-1',
      status: 'PACKED',
      warehouseId: 'wh-1',
      carrier: null,
      trackingNo: null,
    });
    const oversizedBase64 = 'A'.repeat(Math.ceil(((MAX_LABEL_BYTES + 1024) * 4) / 3));
    await expect(
      svc.uploadOrderLabel('cust-1', 'ord-1', { fileName: 'huge.pdf', contentBase64: oversizedBase64 }, 'u1'),
    ).rejects.toThrow(BadRequestException);

    // 3. Valid upload strips data URL prefix before persisting
    prismaMock.outboundOrder.findFirst.mockResolvedValueOnce({
      id: 'ord-1',
      status: 'PACKED',
      warehouseId: 'wh-1',
      carrier: null,
      trackingNo: null,
    });
    const created = await svc.uploadOrderLabel(
      'cust-1',
      'ord-1',
      { fileName: 'lbl.png', format: 'PNG', contentBase64: `data:image/png;base64,${VALID_1X1_PNG_BASE64}` },
      'u1',
    );
    expect(created.contentBase64).toBe(VALID_1X1_PNG_BASE64);
  });

  it('throws BadRequestException and cleans temp file when all labels in ZIP mode are corrupt/skipped (successCount === 0)', async () => {
    const prismaMock = {
      outboundOrder: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'o-bad', orderNo: 'OUT-BAD-1', status: 'PACKED', trackingNo: 'TRK-BAD' },
        ]),
      },
      orderLabel: {
        findFirst: jest.fn().mockResolvedValue({
          format: 'PDF',
          contentBase64: Buffer.from('not-a-pdf-header').toString('base64'),
          trackingNo: 'TRK-BAD',
        }),
      },
    };

    const handler = new OrderLabelBatchExportHandler(prismaMock as any);
    const ctx: ResolvedExportContext = {
      actorId: 'u1',
      actorRole: 'WAREHOUSE_ADMIN',
      visibility: 'STAFF',
      customerId: null,
      warehouseId: 'wh-1',
      timezone: 'UTC',
    };
    const zipPath = path.join(tmpRoot, 'all-corrupt.zip');
    await expect(
      handler.writeToFile({}, 'ZIP', ctx, zipPath, async () => undefined),
    ).rejects.toThrow(BadRequestException);
    expect(fs.existsSync(zipPath)).toBe(false);
  });
});
