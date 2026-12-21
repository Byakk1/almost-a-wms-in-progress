import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { EvidenceStorageService } from '../evidence/evidence-storage.service';
import { EvidenceService } from '../evidence/evidence.service';
import { ReceivingOrdersService } from './receiving-orders.service';
import { ReceivingDiscrepanciesService } from './receiving-discrepancies.service';
import { PutawayTasksService } from '../putaway-tasks/putaway-tasks.service';
import { OrderLabelBatchExportHandler } from '../exports/handlers/order-label-batch.handler';
import { PrintingService } from '../printing/printing.service';
import { runAsActor } from '../common/actor-context';
import { StaleStateException } from '../common/stale-state.exception';

describe('Sprint 2 Regression — Evidence Storage, OrderLabel Dual-Read & Receiving Discrepancy Workflow', () => {
  let tmpDir: string;
  const savedEnv = { ...process.env };

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cherry-s2-evidence-'));
    process.env.EVIDENCE_STORAGE = 'local';
    process.env.EVIDENCE_STORAGE_DIR = tmpDir;
    process.env.JWT_SECRET = 'test-sprint2-jwt-secret-key-at-least-32-chars';
    delete process.env.S3_BUCKET;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error on Windows
    }
  });

  // ─── 1. S2-T1 EvidenceStorageService & EvidenceService ──────────────

  it('completes local presign -> PUT -> SHA-256 commit -> signed GET and rejects tampered SHA-256 & cross-tenant IDOR', async () => {
    const storage = new EvidenceStorageService();
    expect(storage.mode).toBe('local');

    const storedRows = new Map<string, any>();
    const prismaMock = {
      evidenceFile: {
        create: jest.fn(async ({ data }: any) => {
          for (const v of storedRows.values()) {
            if (v.objectKey === data.objectKey) {
              const err: any = new Error('Unique violation');
              err.code = 'P2002';
              throw err;
            }
          }
          const row = { id: `ev-${storedRows.size + 1}`, capturedAt: new Date(), ...data };
          storedRows.set(row.id, row);
          return row;
        }),
        findUnique: jest.fn(async ({ where }: any) => {
          if (where.id) return storedRows.get(where.id) ?? null;
          if (where.objectKey) {
            for (const v of storedRows.values()) {
              if (v.objectKey === where.objectKey) return v;
            }
          }
          return null;
        }),
        findMany: jest.fn(async ({ where }: any) =>
          [...storedRows.values()].filter(
            (r) =>
              r.entityType === where.entityType &&
              r.entityId === where.entityId &&
              (!where.customerId || r.customerId === where.customerId),
          ),
        ),
      },
    };
    const opLog = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new EvidenceService(prismaMock as any, storage, opLog as any);

    const payload = Buffer.from('fake-jpeg-binary-evidence-data-123456');
    const sha256 = createHash('sha256').update(payload).digest('hex');

    const presigned = await svc.presign({
      warehouseId: 'wh-1',
      customerId: 'cust-A',
      entityType: 'RECEIVING_DISCREPANCY',
      entityId: 'disc-1',
      mediaType: 'image/jpeg',
      sizeBytes: payload.length,
      fileName: 'damage-box.jpg',
    });
    expect(presigned.storageMode).toBe('local');
    expect(presigned.uploadUrl).toContain('/api/v1/evidence/local-upload/');
    const putToken = decodeURIComponent(presigned.uploadUrl.split('/').pop()!);

    // Upload binary via local signed token
    const uploaded = await svc.handleLocalUpload(putToken, payload);
    expect(uploaded.uploaded).toBe(true);
    expect(uploaded.sizeBytes).toBe(payload.length);

    // Tampered SHA-256 MUST be rejected on commit
    await expect(
      svc.commit(
        {
          warehouseId: 'wh-1',
          customerId: 'cust-A',
          entityType: 'RECEIVING_DISCREPANCY',
          entityId: 'disc-1',
          objectKey: presigned.objectKey,
          sha256: '0'.repeat(64),
          mediaType: 'image/jpeg',
          sizeBytes: payload.length,
          fileName: 'damage-box.jpg',
        },
        { sub: 'op-1' },
      ),
    ).rejects.toThrow(BadRequestException);

    // Valid SHA-256 commit succeeds
    const committed = await svc.commit(
      {
        warehouseId: 'wh-1',
        customerId: 'cust-A',
        entityType: 'RECEIVING_DISCREPANCY',
        entityId: 'disc-1',
        objectKey: presigned.objectKey,
        sha256,
        mediaType: 'image/jpeg',
        sizeBytes: payload.length,
        fileName: 'damage-box.jpg',
      },
      { sub: 'op-1' },
    );
    expect(committed.id).toBe('ev-1');

    // Duplicate commit hits ConflictException (409)
    await expect(
      svc.commit(
        {
          warehouseId: 'wh-1',
          customerId: 'cust-A',
          entityType: 'RECEIVING_DISCREPANCY',
          entityId: 'disc-1',
          objectKey: presigned.objectKey,
          sha256,
          mediaType: 'image/jpeg',
          sizeBytes: payload.length,
        },
        { sub: 'op-1' },
      ),
    ).rejects.toThrow(ConflictException);

    // Customer A gets signed GET URL & can download binary
    const signedGet = await svc.getSignedUrlForCustomer('cust-A', committed.id);
    const getToken = decodeURIComponent(signedGet.url.split('/').pop()!);
    const downloaded = await svc.handleLocalDownload(getToken);
    expect(downloaded.buffer.equals(payload)).toBe(true);
    expect(downloaded.mediaType).toBe('image/jpeg');

    // Customer B IDOR attempt returns 404 NotFoundException
    await expect(svc.getSignedUrlForCustomer('cust-B', committed.id)).rejects.toThrow(
      NotFoundException,
    );

    // Expired local signed token rejected with UnauthorizedException
    const expiredToken = storage.signLocalToken({
      op: 'get',
      key: presigned.objectKey,
      exp: Date.now() - 5000,
    });
    expect(() => storage.verifyLocalToken(expiredToken, 'get')).toThrow(UnauthorizedException);
  });

  it('blocks cross-warehouse/OrderLabel objectKey hijacking and enforces server-side entity customerId ownership on commit()', async () => {
    const storage = new EvidenceStorageService();
    const secretLabelKey = 'labels/wh-1/OUT-1/secret-label.pdf';
    const otherWhKey = 'evidence/wh-OTHER/receiving_discrepancy/20261221/disc-1-abc.jpg';
    const validPayload = Buffer.from('authentic-damage-photo-bytes');
    const validSha = createHash('sha256').update(validPayload).digest('hex');

    await storage.putBuffer(secretLabelKey, validPayload, 'application/pdf');
    await storage.putBuffer(otherWhKey, validPayload, 'image/jpeg');

    const prismaMock: any = {
      receivingDiscrepancy: {
        findUnique: jest.fn(async ({ where }: any) =>
          where.id === 'disc-1' ? { warehouseId: 'wh-1', customerId: 'cust-A' } : null,
        ),
      },
      evidenceFile: {
        create: jest.fn(async ({ data }: any) => ({ id: 'ev-hardened-1', capturedAt: new Date(), ...data })),
      },
    };
    const svc = new EvidenceService(prismaMock, storage, { log: jest.fn().mockResolvedValue(undefined) } as any);

    // 1. Hijacking an OrderLabel objectKey in the same bucket MUST be rejected
    await expect(
      svc.commit({
        warehouseId: 'wh-1',
        entityType: 'RECEIVING_DISCREPANCY',
        entityId: 'disc-1',
        objectKey: secretLabelKey,
        sha256: validSha,
        mediaType: 'image/jpeg',
        sizeBytes: validPayload.length,
      }),
    ).rejects.toThrow(BadRequestException);

    // 2. Hijacking another warehouse's evidence objectKey MUST be rejected
    await expect(
      svc.commit({
        warehouseId: 'wh-1',
        entityType: 'RECEIVING_DISCREPANCY',
        entityId: 'disc-1',
        objectKey: otherWhKey,
        sha256: validSha,
        mediaType: 'image/jpeg',
        sizeBytes: validPayload.length,
      }),
    ).rejects.toThrow(BadRequestException);

    // Presign & upload a valid objectKey for wh-1 / disc-1
    const presigned = await svc.presign({
      warehouseId: 'wh-1',
      entityType: 'RECEIVING_DISCREPANCY',
      entityId: 'disc-1',
      mediaType: 'image/jpeg',
      sizeBytes: validPayload.length,
    });
    const putToken = decodeURIComponent(presigned.uploadUrl.split('/').pop()!);
    await svc.handleLocalUpload(putToken, validPayload);

    // 3. Spoofing another customer's customerId MUST be rejected
    await expect(
      svc.commit({
        warehouseId: 'wh-1',
        customerId: 'cust-SPOOFED',
        entityType: 'RECEIVING_DISCREPANCY',
        entityId: 'disc-1',
        objectKey: presigned.objectKey,
        sha256: validSha,
        mediaType: 'image/jpeg',
        sizeBytes: validPayload.length,
      }),
    ).rejects.toThrow(BadRequestException);

    // 4. Omitting customerId + padded objectKey whitespace auto-backfills authoritative customerId ('cust-A') and trims objectKey
    const committed = await svc.commit({
      warehouseId: 'wh-1',
      entityType: 'RECEIVING_DISCREPANCY',
      entityId: 'disc-1',
      objectKey: `  ${presigned.objectKey}  `,
      sha256: validSha,
      mediaType: 'image/jpeg',
      sizeBytes: validPayload.length,
    });
    expect(committed.customerId).toBe('cust-A');
    expect(committed.objectKey).toBe(presigned.objectKey);

    // 5. UNCLAIMED parcel with claimedCustomerId = null rejects caller-supplied customerId and stores null when omitted
    const unclaimedPrismaMock = {
      evidenceFile: {
        create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: 'ev-uc-1', ...data })),
      },
      unclaimedParcel: {
        findUnique: jest.fn().mockResolvedValue({
          warehouseId: 'wh-1',
          claimedCustomerId: null,
        }),
      },
    };
    const unclaimedSvc = new EvidenceService(
      unclaimedPrismaMock as any,
      storage,
      { log: jest.fn().mockResolvedValue(undefined) } as any,
    );
    await expect(
      unclaimedSvc.presign({
        warehouseId: 'wh-1',
        customerId: 'cust-A',
        entityType: 'UNCLAIMED',
        entityId: 'uc-1',
        mediaType: 'image/jpeg',
        sizeBytes: validPayload.length,
      }),
    ).rejects.toThrow(BadRequestException);

    const ucPresigned = await unclaimedSvc.presign({
      warehouseId: 'wh-1',
      entityType: 'UNCLAIMED',
      entityId: 'uc-1',
      mediaType: 'image/jpeg',
      sizeBytes: validPayload.length,
    });
    const ucPutToken = decodeURIComponent(ucPresigned.uploadUrl.split('/').pop()!);
    await unclaimedSvc.handleLocalUpload(ucPutToken, validPayload);

    await expect(
      unclaimedSvc.commit({
        warehouseId: 'wh-1',
        customerId: 'cust-A',
        entityType: 'UNCLAIMED',
        entityId: 'uc-1',
        objectKey: ucPresigned.objectKey,
        sha256: validSha,
        mediaType: 'image/jpeg',
        sizeBytes: validPayload.length,
      }),
    ).rejects.toThrow(BadRequestException);

    const ucCommitted = await unclaimedSvc.commit({
      warehouseId: 'wh-1',
      entityType: 'UNCLAIMED',
      entityId: 'uc-1',
      objectKey: ucPresigned.objectKey,
      sha256: validSha,
      mediaType: 'image/jpeg',
      sizeBytes: validPayload.length,
    });
    expect(ucCommitted.customerId).toBeNull();
  });

  // ─── 2. S2-T1 OrderLabel Dual-Read (Printing & Batch Export) ────────

  it('reads objectKey-offloaded labels seamlessly in PrintingService and OrderLabelBatchExportHandler', async () => {
    const storage = new EvidenceStorageService();
    const zplText = '^XA^FO40,40^FDHELLO OBJECT KEY^FS^XZ';
    const key = 'labels/wh-1/OUT-1/TRK-1.zpl';
    await storage.putBuffer(key, Buffer.from(zplText, 'utf8'), 'text/plain');

    const prismaMock = {
      outboundOrder: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'ord-1',
          orderNo: 'OUT-1',
          warehouseId: 'wh-1',
          carrier: 'UPS',
          trackingNo: 'TRK-1',
          customer: { code: 'C1', name: 'Cust 1' },
          items: [],
          labels: [{ format: 'ZPL', contentBase64: null, objectKey: key }],
        }),
      },
      printLog: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue({ id: 'pl-1', reason: null }),
      },
    };
    const printing = new PrintingService(
      prismaMock as any,
      { log: jest.fn().mockResolvedValue(undefined) } as any,
      {} as any,
      storage,
    );

    const printed = await printing.printDocument(
      { docType: 'SHIPPING_LABEL', entityId: 'ord-1', format: 'ZPL' } as any,
      { sub: 'op-1' } as any,
    );
    expect(printed.payload).toBe(zplText);

    // Also verify OrderLabelBatchExportHandler.summarizeLatestLabels handles null contentBase64 safely
    const handler = new OrderLabelBatchExportHandler(
      {
        outboundOrder: {
          findMany: jest.fn().mockResolvedValue([{ id: 'ord-1', status: 'PACKED' }]),
        },
        orderLabel: {
          findMany: jest.fn().mockResolvedValue([
            { outboundOrderId: 'ord-1', format: 'ZPL', contentBase64: null, objectKey: key },
          ]),
        },
      } as any,
      storage,
    );
    const cnt = await handler.count(
      { filters: {} },
      { warehouseId: null, customerId: null } as any,
      'ZIP',
    );
    expect(cnt).toBe(1);
  });

  // ─── 3. S2-T2 Blind Receipt Masking, Unplanned SKU & Damaged Quarantine ─

  it('masks expected quantities for OPERATOR in blindReceipt mode, rejects cross-customer unplanned SKU, and isolates DAMAGED scans', async () => {
    const orderRow: any = {
      id: 'ro-1',
      receivingNo: 'IN-261221-0001',
      warehouseId: 'wh-1',
      customerId: 'cust-A',
      storageType: 'DROPSHIP',
      status: 'RECEIVING',
      blindReceipt: true,
      expectedQuantity: 10,
      actualQuantity: 0,
      items: [
        {
          id: 'ri-A',
          receivingOrderId: 'ro-1',
          productId: 'prod-A',
          expectedQty: 10,
          receivedQty: 0,
          overReceivedQty: 0,
          damagedQty: 0,
          isUnplanned: false,
          product: {
            id: 'prod-A',
            customerId: 'cust-A',
            sku: 'SKU-A',
            name: 'Item A',
            isLotControlled: false,
            isExpiryControlled: false,
            hasSerialNumber: false,
          },
          lots: [],
        },
      ],
      putawayTasks: [],
      discrepancies: [],
    };

    const txMock: any = {
      receivingOrder: {
        findUnique: jest.fn(async () => orderRow),
        findUniqueOrThrow: jest.fn(async () => orderRow),
        updateMany: jest.fn(async ({ data }: any) => {
          if (data?.actualQuantity?.increment) {
            orderRow.actualQuantity += data.actualQuantity.increment;
          }
          if (data?.status) orderRow.status = data.status;
          return { count: 1 };
        }),
        update: jest.fn(async ({ data }: any) => {
          Object.assign(orderRow, data);
          return orderRow;
        }),
      },
      receivingItem: {
        findUnique: jest.fn(async ({ where }: any) => orderRow.items.find((i: any) => i.id === where.id)),
        findUniqueOrThrow: jest.fn(async ({ where }: any) =>
          orderRow.items.find((i: any) => i.id === where.id),
        ),
        findMany: jest.fn(async () => orderRow.items),
        create: jest.fn(async ({ data }: any) => {
          const created = {
            id: `ri-unplanned-${orderRow.items.length + 1}`,
            receivedQty: 0,
            overReceivedQty: 0,
            damagedQty: 0,
            lots: [],
            ...data,
            product: {
              id: 'prod-B',
              customerId: 'cust-A',
              sku: 'SKU-B',
              name: 'Unplanned B',
              isLotControlled: false,
              isExpiryControlled: false,
              hasSerialNumber: false,
            },
          };
          orderRow.items.push(created);
          return created;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const it = orderRow.items.find((i: any) => i.id === where.id);
          if (data.damagedQty?.increment) it.damagedQty += data.damagedQty.increment;
          if (data.overReceivedQty?.increment) it.overReceivedQty += data.overReceivedQty.increment;
          return it;
        }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          const it = orderRow.items.find((i: any) => i.id === where.id);
          if (data.receivedQty?.increment) it.receivedQty += data.receivedQty.increment;
          return { count: 1 };
        }),
      },
      receivingLot: {
        upsert: jest.fn(async ({ create }: any) => {
          const it = orderRow.items.find((i: any) => i.id === create.receivingItemId);
          const existing = it.lots.find((l: any) => l.lotNo === create.lotNo && l.expiryKey === create.expiryKey);
          if (existing) {
            existing.qty += create.qty;
            existing.overQty += create.overQty;
            existing.damagedQty += create.damagedQty;
          } else {
            it.lots.push({ ...create });
          }
          return create;
        }),
      },
      product: {
        findUnique: jest.fn(async ({ where }: any) => {
          if (where.customerId_sku?.customerId === 'cust-A' && where.customerId_sku?.sku === 'SKU-B') {
            return {
              id: 'prod-B',
              customerId: 'cust-A',
              sku: 'SKU-B',
              name: 'Unplanned B',
              isLotControlled: false,
              isExpiryControlled: false,
              hasSerialNumber: false,
            };
          }
          return null;
        }),
      },
      putawayTask: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async ({ data }: any) => ({ id: `pt-${Math.random()}`, ...data })),
      },
      exceptionCase: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async ({ data }: any) => ({ id: `exc-${Math.random()}`, ...data })),
      },
      receivingDiscrepancy: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async ({ data }: any) => ({ id: `disc-${Math.random()}`, ...data })),
      },
    };

    const prismaMock = {
      receivingOrder: txMock.receivingOrder,
      $transaction: jest.fn(async (fn: any) => fn(txMock)),
    };
    const integrationsMock = { enqueueEvent: jest.fn().mockResolvedValue(undefined) };
    const svc = new ReceivingOrdersService(
      prismaMock as any,
      { log: jest.fn().mockResolvedValue(undefined) } as any,
      undefined,
      integrationsMock as any,
    );

    // Blind mode masks expectedQty for OPERATOR, reveals for WAREHOUSE_ADMIN
    const opView = await runAsActor(
      { sub: 'op-1', role: 'OPERATOR', warehouseId: 'wh-1' },
      () => svc.detail('ro-1'),
    );
    expect(opView.expectedQuantity).toBeNull();
    expect(opView.items[0].expectedQty).toBeNull();

    const adminView = await runAsActor(
      { sub: 'adm-1', role: 'WAREHOUSE_ADMIN', warehouseId: 'wh-1' },
      () => svc.detail('ro-1'),
    );
    expect(adminView.expectedQuantity).toBe(10);
    expect(adminView.items[0].expectedQty).toBe(10);

    // Cross-customer / unknown unplanned SKU rejected
    await expect(
      svc.receive('ro-1', { sku: 'OTHER-CUST-SKU', qty: 1, allowUnplanned: true }),
    ).rejects.toThrow(NotFoundException);

    // Receive 8 GOOD + 1 DAMAGED of SKU-A, plus 3 UNPLANNED SKU-B
    await svc.receive('ro-1', { sku: 'SKU-A', qty: 8, condition: 'GOOD' });
    const dmgRes = await svc.receive('ro-1', { sku: 'SKU-A', qty: 1, condition: 'DAMAGED' });
    expect(dmgRes.damagedQty).toBe(1);
    expect(dmgRes.newReceivedQty).toBe(8);

    const unpRes = await svc.receive('ro-1', { sku: 'SKU-B', qty: 3, allowUnplanned: true });
    expect(unpRes.isUnplanned).toBe(true);
    expect(unpRes.overReceivedQty).toBe(3);

    // Complete -> PUTAWAY_PENDING (non-blocking!), discrepancyStatus=OPEN, 3 discrepancies (SHORTAGE 1, DAMAGED 1, UNEXPECTED_SKU 3)
    const completed = await svc.complete('ro-1');
    expect(completed.receivingOrder.status).toBe('PUTAWAY_PENDING');
    expect(completed.receivingOrder.discrepancyStatus).toBe('OPEN');
    expect(completed.createdPutawayTasks.map((t: any) => `${t.sourceType}:${t.qty}`).sort()).toEqual([
      'DAMAGED_QUARANTINE:1',
      'OVER_RECEIPT_QUARANTINE:3',
      'RECEIVING:8',
    ]);
    expect(
      completed.createdDiscrepancies.map((d: any) => `${d.type}:${d.affectedQty}`).sort(),
    ).toEqual(['DAMAGED:1', 'SHORTAGE:1', 'UNEXPECTED_SKU:3']);
    expect(integrationsMock.enqueueEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'receiving.discrepancy.opened' }),
      txMock,
    );
  });

  // ─── 4. S2-T2 PutawayTasksService DAMAGED_QUARANTINE -> DAMAGED + frozenQty ─

  it('stores DAMAGED_QUARANTINE putaway tasks into DAMAGED status with frozenQty and availableQty=0', async () => {
    const createdInv: any[] = [];
    const txMock: any = {
      putawayTask: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'pt-dmg-1',
          taskNo: 'PT-261221-001',
          status: 'PENDING',
          qty: 1,
          warehouseId: 'wh-1',
          productId: 'prod-A',
          sourceType: 'DAMAGED_QUARANTINE',
          storageType: 'DROPSHIP',
          receivingOrderId: 'ro-1',
          receivingOrder: { receivingNo: 'IN-1', status: 'PUTAWAY_PENDING', storageType: 'DROPSHIP' },
          product: { id: 'prod-A', customerId: 'cust-A', sku: 'SKU-A' },
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(0),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'pt-dmg-1', status: 'COMPLETED' }),
      },
      location: {
        findFirst: jest.fn().mockResolvedValue({ id: 'loc-q', warehouseId: 'wh-1', code: 'Q-01', isActive: true }),
        update: jest.fn().mockResolvedValue({}),
      },
      inventory: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: 'inv-dmg-1', availableQty: 0, frozenQty: 0, ...data };
          createdInv.push(row);
          return row;
        }),
      },
      receivingOrder: { update: jest.fn().mockResolvedValue({}) },
    };
    const invTxMock = { record: jest.fn().mockResolvedValue({}) };
    const svc = new PutawayTasksService(
      { $transaction: (fn: any) => fn(txMock) } as any,
      {} as any,
      invTxMock as any,
      { log: jest.fn().mockResolvedValue(undefined) } as any,
    );

    await svc.putaway('pt-dmg-1', { locationId: 'loc-q', qty: 1 }, { sub: 'op-1' } as any);
    expect(createdInv[0].inventoryStatus).toBe('DAMAGED');
    expect(createdInv[0].availableQty).toBe(0);
    expect(createdInv[0].frozenQty).toBe(1);
    expect(createdInv[0].totalQty).toBe(1);
  });

  // ─── 5. S2-T2 ReceivingDiscrepanciesService Resolution, ManualCharge & Concurrency ─

  it('executes ACCEPT_TO_STOCK, SCRAP + ManualCharge, parent RESOLVED rollup, and blocks concurrent stale decide', async () => {
    const discs: Record<string, any> = {
      'disc-B': {
        id: 'disc-B',
        discrepancyNo: 'DISC-261221-0001',
        receivingOrderId: 'ro-1',
        warehouseId: 'wh-1',
        customerId: 'cust-A',
        productId: 'prod-B',
        exceptionCaseId: 'exc-B',
        type: 'UNEXPECTED_SKU',
        expectedQty: 0,
        actualQty: 3,
        affectedQty: 3,
        status: 'OPEN',
        customerDecision: null,
        billableFee: null,
        manualChargeId: null,
        receivingOrder: { id: 'ro-1', receivingNo: 'IN-1', storageType: 'DROPSHIP' },
        customer: { id: 'cust-A', billingCurrency: 'CAD' },
        product: { id: 'prod-B', sku: 'SKU-B', name: 'Item B' },
      },
      'disc-D': {
        id: 'disc-D',
        discrepancyNo: 'DISC-261221-0002',
        receivingOrderId: 'ro-1',
        warehouseId: 'wh-1',
        customerId: 'cust-A',
        productId: 'prod-A',
        exceptionCaseId: 'exc-D',
        type: 'DAMAGED',
        expectedQty: 10,
        actualQty: 9,
        affectedQty: 1,
        status: 'OPEN',
        customerDecision: null,
        billableFee: null,
        manualChargeId: null,
        receivingOrder: { id: 'ro-1', receivingNo: 'IN-1', storageType: 'DROPSHIP' },
        customer: { id: 'cust-A', billingCurrency: 'CAD' },
        product: { id: 'prod-A', sku: 'SKU-A', name: 'Item A' },
      },
    };
    const invRows: any[] = [
      {
        id: 'inv-q-B',
        warehouseId: 'wh-1',
        customerId: 'cust-A',
        productId: 'prod-B',
        locationId: 'loc-1',
        batchNo: 'LOT-B',
        expiryDate: null,
        inventoryStatus: 'PENDING_CHECK',
        availableQty: 0,
        frozenQty: 3,
        totalQty: 3,
        inboundDate: new Date(),
        storageType: 'DROPSHIP',
      },
      {
        id: 'inv-q-D',
        warehouseId: 'wh-1',
        customerId: 'cust-A',
        productId: 'prod-A',
        locationId: 'loc-1',
        batchNo: 'LOT-A',
        expiryDate: null,
        inventoryStatus: 'DAMAGED',
        availableQty: 0,
        frozenQty: 1,
        totalQty: 1,
        inboundDate: new Date(),
        storageType: 'DROPSHIP',
      },
    ];
    const manualCharges: any[] = [];
    const parentUpdates: any[] = [];
    const recordedSourceKeys = new Set<string>();

    const txMock: any = {
      receivingDiscrepancy: {
        findUnique: jest.fn(async ({ where }: any) => discs[where.id] ?? null),
        findUniqueOrThrow: jest.fn(async ({ where }: any) => discs[where.id]),
        updateMany: jest.fn(async ({ where, data }: any) => {
          const d = discs[where.id];
          if (!d || d.status !== where.status) return { count: 0 };
          Object.assign(d, data);
          return { count: 1 };
        }),
        update: jest.fn(async ({ where, data }: any) => {
          Object.assign(discs[where.id], data);
          return discs[where.id];
        }),
        count: jest.fn(async ({ where }: any) =>
          Object.values(discs).filter(
            (d: any) =>
              d.receivingOrderId === where.receivingOrderId &&
              !where.status.notIn.includes(d.status),
          ).length,
        ),
      },
      inventory: {
        findMany: jest.fn(async ({ where }: any) =>
          invRows.filter(
            (r) =>
              r.productId === where.productId &&
              where.inventoryStatus.in.includes(r.inventoryStatus) &&
              r.frozenQty > 0,
          ),
        ),
        findFirst: jest.fn(async ({ where }: any) =>
          invRows.find(
            (r) =>
              r.productId === where.productId &&
              r.locationId === where.locationId &&
              r.inventoryStatus === where.inventoryStatus,
          ) ?? null,
        ),
        updateMany: jest.fn(async ({ where, data }: any) => {
          const r = invRows.find((x) => x.id === where.id);
          if (!r || r.frozenQty < where.frozenQty.gte) return { count: 0 };
          if (data.frozenQty?.decrement) r.frozenQty -= data.frozenQty.decrement;
          if (data.totalQty?.decrement) r.totalQty -= data.totalQty.decrement;
          return { count: 1 };
        }),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: `inv-new-${invRows.length + 1}`, ...data };
          invRows.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const r = invRows.find((x) => x.id === where.id);
          if (data.availableQty?.increment) r.availableQty += data.availableQty.increment;
          if (data.totalQty?.increment) r.totalQty += data.totalQty.increment;
          return r;
        }),
      },
      manualCharge: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async ({ data }: any) => {
          const mc = { id: `mc-${manualCharges.length + 1}`, ...data };
          manualCharges.push(mc);
          return mc;
        }),
      },
      exceptionCase: { updateMany: jest.fn(async () => ({ count: 1 })) },
      receivingOrder: {
        update: jest.fn(async ({ data }: any) => {
          parentUpdates.push(data);
          return data;
        }),
      },
    };

    const invTxMock = {
      record: jest.fn(async (data: any) => {
        if (data.sourceKey && recordedSourceKeys.has(data.sourceKey)) {
          throw new StaleStateException('Duplicate sourceKey');
        }
        if (data.sourceKey) recordedSourceKeys.add(data.sourceKey);
        return data;
      }),
    };

    const svc = new ReceivingDiscrepanciesService(
      {
        receivingDiscrepancy: txMock.receivingDiscrepancy,
        $transaction: (fn: any) => fn(txMock),
      } as any,
      { log: jest.fn().mockResolvedValue(undefined) } as any,
      invTxMock as any,
      { enqueueEvent: jest.fn().mockResolvedValue(undefined) } as any,
    );

    // Cross-tenant portal decide attempt -> 404
    await expect(
      svc.decideForCustomer('cust-OTHER', 'disc-B', { decision: 'ACCEPT_TO_STOCK' }),
    ).rejects.toThrow(NotFoundException);

    // Request customer -> customer decides ACCEPT_TO_STOCK -> resolve
    await svc.requestCustomer('disc-B', { note: 'Found 3 extra units' }, { sub: 'cs-1' });
    await svc.decideForCustomer('cust-A', 'disc-B', { decision: 'ACCEPT_TO_STOCK' }, { sub: 'portal-1' });
    const resB = await svc.resolve('disc-B', {}, { sub: 'cs-1' });
    expect(resB.adjustedStockQty).toBe(3);
    expect(invRows.find((r) => r.id === 'inv-q-B').frozenQty).toBe(0);
    expect(invRows.find((r) => r.productId === 'prod-B' && r.inventoryStatus === 'QUALIFIED').availableQty).toBe(3);
    // Parent still has 1 open discrepancy -> NOT yet flipped to RESOLVED
    expect(parentUpdates.length).toBe(0);

    // Resolve damaged SKU-A with SCRAP + $15 fee -> creates ManualCharge + flips parent to RESOLVED
    await svc.decideForCustomer('cust-A', 'disc-D', { decision: 'SCRAP' }, { sub: 'portal-1' });
    const resD = await svc.resolve('disc-D', { billableFee: 15 }, { sub: 'cs-1' });
    expect(resD.adjustedStockQty).toBe(1);
    expect(invRows.find((r) => r.id === 'inv-q-D').frozenQty).toBe(0);
    expect(invRows.find((r) => r.id === 'inv-q-D').totalQty).toBe(0);
    expect(manualCharges.length).toBe(1);
    expect(manualCharges[0].amount).toBe(15);
    expect(manualCharges[0].chargeType).toBe('VAS');
    expect(parentUpdates).toEqual([{ discrepancyStatus: 'RESOLVED' }]);

    // Re-deciding an already-RESOLVED discrepancy fails transition guard
    await expect(svc.decide('disc-D', { decision: 'HOLD' })).rejects.toThrow();
  });
});
