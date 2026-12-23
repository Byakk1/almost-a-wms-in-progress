import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  CODE128_PATTERNS,
  encodeCode128B,
  renderBarcodeBatchPdf4x6,
  renderBarcodeBatchPdfA4Grid,
  renderBarcodeBatchZpl,
  renderDemoBarcodeSheetPdf,
  sanitizeZplText,
} from './code128';
import { PrintingService } from './printing.service';
import { LocationsService } from '../locations/locations.service';
import { InventoryService } from '../inventory/inventory.service';
import { buildCsvText } from '../common/csv.util';

describe('Milestone A · Commit 2: Day-1 Onboarding Bulk Imports & Code128 Vector Barcodes', () => {
  describe('ISO/IEC 15417 Code128B Encoder, ZPL Sanitizer & Vector PDF Renderers', () => {
    it('satisfies exact ISO-15417 module width sums across all 107 symbols and exact Mod-103 checksum', () => {
      expect(CODE128_PATTERNS).toHaveLength(107);
      for (let i = 0; i <= 105; i++) {
        const pat = CODE128_PATTERNS[i];
        expect(pat).toHaveLength(6);
        const sum = [...pat].reduce((acc, ch) => acc + Number(ch), 0);
        expect(sum).toBe(11);
      }
      const stop = CODE128_PATTERNS[106];
      expect(stop).toHaveLength(7);
      expect([...stop].reduce((acc, ch) => acc + Number(ch), 0)).toBe(13);

      // Verify Mod-103 checksum for "A-01-01":
      // StartB=104; 'A'=33, '-'=13, '0'=16, '1'=17, '-'=13, '0'=16, '1'=17
      // sum = 104 + 1*33 + 2*13 + 3*16 + 4*17 + 5*13 + 6*16 + 7*17 = 559; 559 % 103 = 44
      const encoded = encodeCode128B('A-01-01');
      expect(encoded.checksum).toBe(44);
      expect(encoded.codes[0]).toBe(104);
      expect(encoded.codes[encoded.codes.length - 2]).toBe(44);
      expect(encoded.codes[encoded.codes.length - 1]).toBe(106);
      expect(encoded.totalModules).toBe((7 + 2) * 11 + 13);
    });

    it('sanitizes ZPL command injection characters and generates valid PDFs (4x6, A4 grid, 2-page Demo Sheet)', async () => {
      expect(sanitizeZplText('SKU^FDHACK~DG\r\nOK')).toBe('SKU FDHACK DG  OK');
      const zpl = renderBarcodeBatchZpl([
        { code: 'A-01-01', title: 'Bin^A-01-01', subtitle: 'Zone A', copies: 2 },
      ]);
      expect(zpl).toContain('^XA');
      expect(zpl).toContain('^BCN,140,Y,N,N^FDA-01-01^FS');
      expect(zpl).toContain('^PQ2');
      expect(zpl).not.toContain('Bin^A');

      const pdf4x6 = await renderBarcodeBatchPdf4x6([
        { code: 'A-01-01', title: 'A-01-01', subtitle: 'Zone A' },
        { code: 'SKU-001', title: 'Widget', subtitle: 'Owner: SELF' },
      ]);
      expect(pdf4x6.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      const pdfA4 = await renderBarcodeBatchPdfA4Grid([
        { code: 'A-01-01', title: 'A-01-01' },
        { code: 'A-01-02', title: 'A-01-02' },
      ]);
      expect(pdfA4.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      const demoPdf = await renderDemoBarcodeSheetPdf({
        warehouseCode: 'WH-TOR',
        warehouseName: 'Toronto Hub',
        generatedAtIso: '2026-12-23T12:00:00.000Z',
        locations: [{ code: 'A-01-01', meta: 'Zone A | PICK' }],
        skus: [{ code: 'SKU-DEMO-001', title: 'Demo SKU', meta: 'pcs' }],
        receivingOrders: [{ code: 'IN-261223-0001', meta: 'CHECKING' }],
        outboundOrders: [{ code: 'OB-261223-0001', meta: 'PACKING' }],
        waves: [{ code: 'WV-261223-0001', meta: 'RELEASED' }],
      });
      const demoStr = demoPdf.toString('latin1');
      expect(demoStr.startsWith('%PDF-')).toBe(true);
      // Verify exactly 2 pages (/Type /Page entries, excluding /Type /Pages)
      const pageMatches = demoStr.match(/\/Type \/Page\b/g) ?? [];
      expect(pageMatches.length).toBe(2);
    });
  });

  describe('LocationsService.bulkImport() CSV Validation, Formula Neutralization & Safe Upsert', () => {
    it('flags duplicate CSV codes, invalid chars, and maxQty < minQty in dryRun with formula-safe errorCsv', async () => {
      const prisma: any = {
        warehouse: { findUnique: jest.fn(async () => ({ id: 'wh-1', code: 'WH1', name: 'Main' })) },
        location: { findMany: jest.fn(async () => []) },
      };
      const svc = new LocationsService(prisma);

      const csv = [
        'code,zone,row,col,floor,pickSeq,locationType,minQty,maxQty,status',
        'A-01-01,A,01,1,1,10,PICK,5,50,EMPTY',
        'A-01-01,A,01,1,1,20,PICK,5,50,EMPTY',
        '=BAD BIN,B,01,2,1,30,STORAGE,10,5,EMPTY',
      ].join('\n');

      const res = await svc.bulkImport({
        warehouseId: 'wh-1',
        dryRun: true,
        csvText: csv,
      });
      expect(res.dryRun).toBe(true);
      expect(res.totalRows).toBe(3);
      expect(res.validCount).toBe(1);
      expect(res.errorCount).toBe(2);
      expect(res.errors[0].code).toBe('A-01-01');
      expect(res.errors[1].message).toContain('maxQty');
      expect(res.errorCsv).toBeTruthy();
      expect(res.errorCsv).toContain("'=BAD BIN");
    });

    it('preserves OCCUPIED status on UPSERT while creating new bins and updating metadata', async () => {
      const updateCalls: any[] = [];
      const createManyCalls: any[] = [];
      const prisma: any = {
        warehouse: { findUnique: jest.fn(async () => ({ id: 'wh-1', code: 'WH1', name: 'Main' })) },
        location: {
          findMany: jest.fn(async () => [{ id: 'loc-occ', code: 'A-01-01', status: 'OCCUPIED' }]),
          createMany: jest.fn(async (arg: any) => {
            createManyCalls.push(arg);
            return { count: arg.data.length };
          }),
          update: jest.fn(async (arg: any) => {
            updateCalls.push(arg);
            return arg;
          }),
        },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };
      const opLog: any = { log: jest.fn(async () => undefined) };
      const svc = new LocationsService(prisma, opLog);

      const csv = [
        'code,zone,locationType,status',
        'A-01-01,A,PICK,EMPTY',
        'A-01-02,A,STORAGE,EMPTY',
      ].join('\n');

      const res = await svc.bulkImport({
        warehouseId: 'wh-1',
        dryRun: false,
        mode: 'UPSERT',
        csvText: csv,
      });

      expect(res.committed).toBe(true);
      expect(res.created).toBe(1);
      expect(res.updated).toBe(1);
      expect(createManyCalls[0].data[0].code).toBe('A-01-02');
      // Existing OCCUPIED bin must stay OCCUPIED even though CSV passed EMPTY (status omitted from updateData)
      expect(updateCalls[0].data.status).toBeUndefined();
      expect(opLog.log).toHaveBeenCalledTimes(1);
    });

    it('merges only supplied columns on partial-CSV UPSERT without wiping omitted metadata', async () => {
      const updateCalls: any[] = [];
      const prisma: any = {
        warehouse: { findUnique: jest.fn(async () => ({ id: 'wh-1', code: 'WH1', name: 'Main' })) },
        location: {
          findMany: jest.fn(async () => [
            { id: 'loc-1', code: 'A-01-01', status: 'EMPTY', minQty: 5, maxQty: 50 },
          ]),
          createMany: jest.fn(),
          update: jest.fn(async (arg: any) => {
            updateCalls.push(arg);
            return arg;
          }),
        },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };
      const svc = new LocationsService(prisma, { log: jest.fn(async () => undefined) } as any);

      const res = await svc.bulkImport({
        warehouseId: 'wh-1',
        dryRun: false,
        mode: 'UPSERT',
        csvText: 'code,minQty,maxQty\nA-01-01,10,80',
      });
      expect(res.committed).toBe(true);
      expect(res.updated).toBe(1);
      expect(updateCalls[0].data).toEqual({ minQty: 10, maxQty: 80 });
      expect('zone' in updateCalls[0].data).toBe(false);
      expect('locationType' in updateCalls[0].data).toBe(false);
      expect('pickSeq' in updateCalls[0].data).toBe(false);
    });

    it('neutralizes non-numeric leading minus formulas in CSV export while keeping negative numbers intact', () => {
      const csv = buildCsvText(
        ['a', 'b', 'c', 'd'],
        [{ a: '-1+1', b: '-cmd|calc', c: '-42', d: '-3.14' }],
      );
      expect(csv).toContain("'-1+1");
      expect(csv).toContain("'-cmd|calc");
      expect(csv).toContain(',-42,-3.14');
    });
  });

  describe('InventoryService.bulkImportOpeningStock() Ledger Conservation & 1PL Owner Resolution', () => {
    it('auto-binds SELF in 1PL mode, creates Inventory + matching INBOUND ledger, and flips EMPTY bin to OCCUPIED', async () => {
      const createdInvs: any[] = [];
      const recordedTxs: any[] = [];
      const locUpdates: any[] = [];

      const prisma: any = {
        warehouse: { findUnique: jest.fn(async () => ({ id: 'wh-1', code: 'WH1', name: 'Main' })) },
        location: {
          findMany: jest.fn(async () => [{ id: 'loc-1', code: 'A-01-01', status: 'EMPTY' }]),
          updateMany: jest.fn(async (arg: any) => {
            locUpdates.push(arg);
            return { count: 1 };
          }),
        },
        customer: {
          findMany: jest.fn(async () => [{ id: 'cust-self', code: 'SELF', status: 'ACTIVE' }]),
        },
        product: {
          findMany: jest.fn(async () => [{ id: 'prod-1', customerId: 'cust-self', sku: 'SKU-1', unit: 'pcs' }]),
        },
        inventory: {
          findFirst: jest.fn(async () => null),
          create: jest.fn(async ({ data }: any) => {
            const row = { id: 'inv-new-1', ...data };
            createdInvs.push(row);
            return row;
          }),
        },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };

      const invTx: any = {
        record: jest.fn(async (entry: any) => {
          recordedTxs.push(entry);
        }),
      };
      const opLog: any = { log: jest.fn(async () => undefined) };
      const modules1pl: any = {
        getConfig: jest.fn(async () => ({ billingEnabled: false, defaultCustomerId: 'cust-self' })),
        resolveEffectiveCustomerId: jest.fn(async () => 'cust-self'),
      };

      const svc = new InventoryService(prisma, opLog, invTx, modules1pl);
      const res = await svc.bulkImportOpeningStock({
        warehouseId: 'wh-1',
        referenceNo: 'OPENING-TEST-01',
        csvText: 'sku,locationCode,qty,batchNo\nSKU-1,A-01-01,25,LOT-1',
      });

      expect(res.committed).toBe(true);
      expect(res.importedRows).toBe(1);
      expect(res.totalQtyImported).toBe(25);
      // Conservation check: totalQty === availableQty + frozenQty
      expect(createdInvs[0]).toMatchObject({
        availableQty: 25,
        frozenQty: 0,
        totalQty: 25,
        customerId: 'cust-self',
        storageType: 'DROPSHIP',
      });
      // Balanced physical ledger entry (zero drift on InventoryService.reconcile())
      expect(recordedTxs[0]).toMatchObject({
        type: 'INBOUND',
        qtyBefore: 0,
        qtyChange: 25,
        qtyAfter: 25,
        refType: 'OPENING_STOCK',
        refNo: 'OPENING-TEST-01',
      });
      expect(locUpdates[0]).toMatchObject({
        where: { id: { in: ['loc-1'] }, status: 'EMPTY' },
        data: { status: 'OCCUPIED' },
      });
    });

    it('rejects partial bad rows atomically (400 with errorCsv) and catches DISABLED bins + invalid expiry dates', async () => {
      const prisma: any = {
        warehouse: { findUnique: jest.fn(async () => ({ id: 'wh-1', code: 'WH1', name: 'Main' })) },
        location: {
          findMany: jest.fn(async () => [{ id: 'loc-dis', code: 'Z-99', status: 'DISABLED' }]),
        },
        customer: {
          findMany: jest.fn(async () => [{ id: 'cust-1', code: 'C1', status: 'ACTIVE' }]),
        },
        product: {
          findMany: jest.fn(async () => [{ id: 'prod-1', customerId: 'cust-1', sku: 'SKU-1', unit: 'pcs' }]),
        },
        $transaction: jest.fn(),
      };
      const svc = new InventoryService(
        prisma,
        { log: jest.fn() } as any,
        { record: jest.fn() } as any,
      );

      await expect(
        svc.bulkImportOpeningStock({
          warehouseId: 'wh-1',
          customerId: 'cust-1',
          csvText: 'sku,locationCode,qty,expiryDate\nSKU-1,Z-99,10,2026-02-30',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('blocks duplicate OPENING_STOCK referenceNo in same warehouse with 409 Conflict (and flags in dryRun)', async () => {
      const prisma: any = {
        warehouse: { findUnique: jest.fn(async () => ({ id: 'wh-1', code: 'WH1', name: 'Main' })) },
        location: {
          findMany: jest.fn(async () => [{ id: 'loc-1', code: 'A-01-01', status: 'EMPTY' }]),
        },
        customer: {
          findMany: jest.fn(async () => [{ id: 'cust-1', code: 'C1', status: 'ACTIVE' }]),
        },
        product: {
          findMany: jest.fn(async () => [{ id: 'prod-1', customerId: 'cust-1', sku: 'SKU-1', unit: 'pcs' }]),
        },
        inventoryTransaction: {
          findFirst: jest.fn(async () => ({ id: 'tx-existing-1' })),
        },
        inventory: {
          findFirst: jest.fn(),
          create: jest.fn(),
        },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };
      const svc = new InventoryService(
        prisma,
        { log: jest.fn() } as any,
        { record: jest.fn() } as any,
      );

      // Dry-run surfaces row-0 duplicate warning
      const dry = await svc.bulkImportOpeningStock({
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        referenceNo: 'OPENING-DUP-1',
        dryRun: true,
        csvText: 'sku,locationCode,qty\nSKU-1,A-01-01,10',
      });
      expect(dry.errorCount).toBe(1);
      expect(dry.errors[0].rowNo).toBe(0);

      // Formal commit throws 409 Conflict without creating inventory
      await expect(
        svc.bulkImportOpeningStock({
          warehouseId: 'wh-1',
          customerId: 'cust-1',
          referenceNo: 'OPENING-DUP-1',
          dryRun: false,
          csvText: 'sku,locationCode,qty\nSKU-1,A-01-01,10',
        }),
      ).rejects.toThrow(ConflictException);
      expect(prisma.inventory.create).not.toHaveBeenCalled();
    });
  });

  describe('PrintingService batch barcodes & 2-Page Demo Test Barcode Sheet', () => {
    it('generates ZPL/PDF batches and falls back cleanly on an empty warehouse for the Demo Barcode Sheet', async () => {
      const prisma: any = {
        warehouse: {
          findFirst: jest.fn(async () => ({ id: 'wh-1', code: 'WH-DEMO', name: 'Demo Warehouse' })),
        },
        location: {
          findMany: jest.fn(async () => [
            { id: 'l1', code: 'A-01-01', warehouseId: 'wh-1', zone: 'A', locationType: 'PICK', status: 'EMPTY', warehouse: { id: 'wh-1', code: 'WH-DEMO' } },
          ]),
        },
        product: { findMany: jest.fn(async () => []) },
        receivingOrder: { findMany: jest.fn(async () => []) },
        outboundOrder: { findMany: jest.fn(async () => []) },
        wave: { findMany: jest.fn(async () => []) },
      };
      const opLog: any = { log: jest.fn(async () => undefined) };
      const svc = new PrintingService(prisma, opLog, {} as any);

      const zplRes = await svc.generateBarcodeBatch({
        targetType: 'LOCATION',
        format: 'ZPL',
        copies: 2,
      });
      expect(zplRes.labelCount).toBe(2);
      expect(zplRes.zplText).toContain('^FDA-01-01^FS');

      const sheet = await svc.generateDemoBarcodeSheet();
      expect(sheet.pageCount).toBe(2);
      expect(sheet.mimeType).toBe('application/pdf');
      const pdfBytes = Buffer.from(sheet.contentBase64, 'base64');
      expect(pdfBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // ZPL pre-filtering drops pure-control-char items so labelCount matches emitted ZPL labels
      const zplFiltered = await svc.generateBarcodeBatch({
        targetType: 'CUSTOM',
        format: 'ZPL',
        items: [{ code: '^^^~~~' }, { code: 'BIN-OK-1' }],
      });
      expect(zplFiltered.labelCount).toBe(1);
      expect(zplFiltered.zplText).toContain('^FDBIN-OK-1^FS');

      await expect(
        svc.generateBarcodeBatch({
          targetType: 'CUSTOM',
          format: 'ZPL',
          items: [{ code: '^^^~~~' }],
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
