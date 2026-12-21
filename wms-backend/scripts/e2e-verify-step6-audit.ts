import 'reflect-metadata';
import 'dotenv/config';
import { deleteInventoryTransactionsForTest } from './_test-db-guard';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';
import { StorageSnapshotService } from '../src/storage/storage-snapshot.service';
import { runAsActor } from '../src/common/actor-context';

// E2E verification for Step 6 fixes:
//   1. AuditController route ordering & RBAC:
//      - GET /audit/operations/operator/:operatorId is NOT shadowed by :entityType/:entityId
//      - GET /audit/inventory-transactions/location/:locationId is NOT shadowed by :refType/:refId
//      - GET /audit/operations supports entityType, action, and keyword filters
//   2. InventoryService.adjust hardening:
//      - missing SKU/location returns 404 (not 200 false)
//      - deltaQty: 0 returns 400
//      - 5-way concurrent decrement on finite stock allows only valid decrements and never goes negative
//      - multi-batch targeting by inventoryId hits the exact target row
//   3. OperationLog coverage on Auth, Master Data (Customer/Product/Location/Dictionary),
//      RateCard item/zone mutations, StorageSnapshot, plus GET /products?keyword=<SKU>.
//   4. Full cleanup: zero leaked fixtures, ledger rows, or audit rows.

const TAG = 'STEP6-E2E';
const DOMAIN = 'step6-e2e.invalid';
const CUST_CODE = `CUST-${TAG}`;
const CUST2_CODE = `CUST-${TAG}-2`;
const WH_CODE = `WH-${TAG}`;
const SKU_BASE = `SKU-${TAG}`;
const SKU_NEW = `SKU-${TAG}-NEW`;
const LOC1_CODE = `${TAG}-L1`;
const LOC2_CODE = `${TAG}-L2`;
const DICT_CAT = `${TAG}-CAT`;
const DICT_CODE = `${TAG}-ITEM`;
const SNAP_DATE_STR = '2021-01-15';
const SNAP_DATE = new Date(`${SNAP_DATE_STR}T00:00:00.000Z`);

async function wipe(prisma: PrismaService) {
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `@${DOMAIN}` } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);

  const customers = await prisma.customer.findMany({
    where: { code: { in: [CUST_CODE, CUST2_CODE] } },
    select: { id: true },
  });
  const custIds = customers.map((c) => c.id);

  const wh = await prisma.warehouse.findUnique({ where: { code: WH_CODE }, select: { id: true } });
  const products = await prisma.product.findMany({
    where: { sku: { in: [SKU_BASE, SKU_NEW] } },
    select: { id: true },
  });
  const prodIds = products.map((p) => p.id);

  const locs = await prisma.location.findMany({
    where: { code: { in: [LOC1_CODE, LOC2_CODE] } },
    select: { id: true },
  });
  const locIds = locs.map((l) => l.id);

  const dicts = await prisma.dictionary.findMany({
    where: { category: DICT_CAT },
    select: { id: true },
  });
  const dictIds = dicts.map((d) => d.id);

  const cards = await prisma.rateCard.findMany({
    where: { name: { startsWith: TAG } },
    select: { id: true },
  });
  const cardIds = cards.map((c) => c.id);

  const invRows = prodIds.length
    ? await prisma.inventory.findMany({ where: { productId: { in: prodIds } }, select: { id: true } })
    : [];
  const invIds = invRows.map((i) => i.id);

  await prisma.inventoryDailySnapshot.deleteMany({ where: { snapshotDate: SNAP_DATE } });
  await prisma.inventorySnapshotRun.deleteMany({ where: { snapshotDate: SNAP_DATE } });

  const entityIds = [...userIds, ...custIds, ...prodIds, ...locIds, ...dictIds, ...cardIds, ...invIds, SNAP_DATE_STR];
  // OperationLog is append-only (SHA-256 hash chain); never delete rows in E2E wipe().

  if (custIds.length || prodIds.length || (wh ? true : false)) {
    await deleteInventoryTransactionsForTest(prisma, {
        OR: [
          ...(custIds.length ? [{ customerId: { in: custIds } }] : []),
          ...(prodIds.length ? [{ productId: { in: prodIds } }] : []),
        ],
      });
  }
  if (invIds.length) {
    await prisma.inventory.deleteMany({ where: { id: { in: invIds } } });
  }
  if (cardIds.length) {
    await prisma.rateCard.deleteMany({ where: { id: { in: cardIds } } });
  }
  if (prodIds.length) {
    await prisma.product.deleteMany({ where: { id: { in: prodIds } } });
  }
  if (locIds.length) {
    await prisma.location.deleteMany({ where: { id: { in: locIds } } });
  }
  if (dictIds.length) {
    await prisma.dictionary.deleteMany({ where: { id: { in: dictIds } } });
  }
  if (custIds.length) {
    await prisma.customer.deleteMany({ where: { id: { in: custIds } } });
  }
  if (wh) {
    await prisma.warehouse.delete({ where: { id: wh.id } });
  }
  if (userIds.length) {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
}

async function main() {
  const modRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = modRef.createNestApplication();
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(0, '127.0.0.1');

  const prisma = app.get(PrismaService);
  const usersSvc = app.get(UsersService);
  const snapshotSvc = app.get(StorageSnapshotService);
  const server = app.getHttpServer();

  await wipe(prisma);

  const checks: Array<[string, boolean]> = [];
  const push = (name: string, ok: boolean) => checks.push([name, ok]);
  const origSnapTz = process.env.SNAPSHOT_TIMEZONE;
  process.env.SNAPSHOT_TIMEZONE = 'UTC';

  try {
    // ── Seed fixtures ──────────────────────────────────────────────────
    const wh = await prisma.warehouse.create({
      data: { code: WH_CODE, name: 'Step6 E2E Warehouse', isActive: true },
    });
    const cust = await prisma.customer.create({
      data: { code: CUST_CODE, name: `${TAG} Customer`, balance: 0 },
    });
    const loc1 = await prisma.location.create({
      data: { warehouseId: wh.id, code: LOC1_CODE, zone: 'A', row: '01', col: 1, floor: 1, status: 'OCCUPIED' },
    });
    const prod = await prisma.product.create({
      data: { sku: SKU_BASE, name: `${TAG} Base Product`, customerId: cust.id },
    });
    const invBatch1 = await prisma.inventory.create({
      data: {
        warehouseId: wh.id,
        customerId: cust.id,
        productId: prod.id,
        locationId: loc1.id,
        batchNo: 'B1',
        availableQty: 3,
        frozenQty: 0,
        totalQty: 3,
        inboundDate: new Date('2026-01-01T00:00:00Z'),
      },
    });
    const invBatch2 = await prisma.inventory.create({
      data: {
        warehouseId: wh.id,
        customerId: cust.id,
        productId: prod.id,
        locationId: loc1.id,
        batchNo: 'B2',
        availableQty: 5,
        frozenQty: 0,
        totalQty: 5,
        inboundDate: new Date('2026-01-02T00:00:00Z'),
      },
    });

    const realAdmin = await prisma.user.findFirstOrThrow({
      where: { role: 'SUPER_ADMIN', isActive: true },
    });
    const adminActor = {
      sub: realAdmin.id,
      email: realAdmin.email,
      role: 'SUPER_ADMIN' as const,
      warehouseId: null,
    };

    const mkUser = async (
      prefix: string,
      role: 'SUPER_ADMIN' | 'WAREHOUSE_ADMIN' | 'OPERATOR' | 'CUSTOMER_SERVICE' | 'FINANCE',
    ) => {
      const email = `${prefix}@${DOMAIN}`;
      const res = await usersSvc.create(
        {
          email,
          name: `${TAG} ${prefix}`,
          role,
          warehouseId: role === 'WAREHOUSE_ADMIN' || role === 'OPERATOR' ? wh.id : undefined,
        },
        adminActor,
      );
      const loginRes = await request(server).post('/api/auth/login').send({ email, password: res.tempPassword });
      return {
        id: res.user.id,
        email,
        password: res.tempPassword,
        token: loginRes.body?.data?.accessToken as string,
        refreshToken: loginRes.body?.data?.refreshToken as string,
      };
    };

    const superAdmin = await mkUser('superadmin', 'SUPER_ADMIN');
    const whAdmin = await mkUser('whadmin', 'WAREHOUSE_ADMIN');
    const op = await mkUser('operator', 'OPERATOR');
    const cs = await mkUser('cs', 'CUSTOMER_SERVICE');
    const fin = await mkUser('finance', 'FINANCE');

    const authGet = (token: string, url: string) =>
      request(server).get(`/api${url}`).set('Authorization', `Bearer ${token}`);
    const authPost = (token: string, url: string, body?: any) =>
      request(server).post(`/api${url}`).set('Authorization', `Bearer ${token}`).send(body ?? {});
    const authPut = (token: string, url: string, body?: any) =>
      request(server).put(`/api${url}`).set('Authorization', `Bearer ${token}`).send(body ?? {});
    const authDel = (token: string, url: string) =>
      request(server).delete(`/api${url}`).set('Authorization', `Bearer ${token}`);

    // ── 1. Auth audit (LOGIN / LOGOUT / CHANGE_PASSWORD, no secret leakage) ──
    const newPw = 'Step6!NewPass123';
    const outRes = await authPost(op.token, '/auth/logout', { refreshToken: op.refreshToken });
    const chgRes = await authPut(op.token, '/auth/change-password', {
      oldPassword: op.password,
      newPassword: newPw,
    });
    const reLogin = await request(server).post('/api/auth/login').send({ email: op.email, password: newPw });
    const opToken2 = reLogin.body?.data?.accessToken as string;

    const opAuthLogs = await prisma.operationLog.findMany({
      where: { entityType: 'USER', entityId: op.id },
      select: { action: true, beforeData: true, afterData: true, description: true },
    });
    const opAuthActions = new Set(opAuthLogs.map((r) => r.action));
    const authSerialised = JSON.stringify(opAuthLogs);
    push(
      'Auth: LOGIN, CHANGE_PASSWORD, LOGOUT logged without leaking password/hash/token',
      chgRes.status < 300 &&
        outRes.status < 300 &&
        reLogin.status < 300 &&
        opAuthActions.has('LOGIN') &&
        opAuthActions.has('CHANGE_PASSWORD') &&
        opAuthActions.has('LOGOUT') &&
        !authSerialised.includes(op.password) &&
        !authSerialised.includes(newPw) &&
        !authSerialised.includes('$2b$') &&
        !authSerialised.includes(op.refreshToken),
    );

    // ── 2. InventoryService.adjust hardening ───────────────────────────
    const opAdjDenied = await authPost(opToken2, '/inventory/adjust', {
      inventoryId: invBatch1.id,
      deltaQty: 1,
      reasonCode: 'CYCLE_COUNT',
      reason: 'operator denied',
    });
    push('Adjust SoD (P0-06): OPERATOR is refused (403)', opAdjDenied.status === 403);

    const noCodeAdj = await authPost(whAdmin.token, '/inventory/adjust', {
      inventoryId: invBatch1.id,
      deltaQty: 1,
      reason: 'missing code',
    });
    push('Adjust: missing reasonCode returns 400', noCodeAdj.status === 400);

    const badCodeAdj = await authPost(whAdmin.token, '/inventory/adjust', {
      inventoryId: invBatch1.id,
      deltaQty: 1,
      reasonCode: 'INVALID_REASON_XYZ',
    });
    push('Adjust: invalid reasonCode returns 400', badCodeAdj.status === 400);

    const missingAdj = await authPost(whAdmin.token, '/inventory/adjust', {
      sku: 'NO-SUCH-SKU-STEP6',
      locationCode: LOC1_CODE,
      deltaQty: 1,
      reasonCode: 'CYCLE_COUNT',
    });
    push('Adjust: missing SKU/location returns 404 (not 200 false)', missingAdj.status === 404);

    const zeroAdj = await authPost(whAdmin.token, '/inventory/adjust', {
      sku: SKU_BASE,
      locationCode: LOC1_CODE,
      deltaQty: 0,
      reasonCode: 'CYCLE_COUNT',
    });
    push('Adjust: deltaQty=0 returns 400', zeroAdj.status === 400);

    // 5-way concurrent decrement of -2 against invBatch1 (availableQty=3) via inventoryId
    const RUN_KEY = `${TAG}-${Date.now().toString(36)}`;
    const burst = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        authPost(whAdmin.token, '/inventory/adjust', {
          inventoryId: invBatch1.id,
          deltaQty: -2,
          reasonCode: 'CYCLE_COUNT',
          reason: `${RUN_KEY} concurrent -2`,
        }),
      ),
    );
    const okCount = burst.filter((r) => r.status >= 200 && r.status < 300).length;
    const err400Count = burst.filter((r) => r.status === 400).length;
    const afterB1 = await prisma.inventory.findUniqueOrThrow({ where: { id: invBatch1.id } });
    const afterB2 = await prisma.inventory.findUniqueOrThrow({ where: { id: invBatch2.id } });
    const b1Logs = await prisma.operationLog.findMany({
      where: { entityType: 'INVENTORY', entityId: invBatch1.id, action: 'ADJUST' },
    });
    const b1Ledger = await prisma.inventoryTransaction.findMany({
      where: { productId: prod.id, batchNo: 'B1', type: 'ADJUST' },
    });
    push(
      'Adjust concurrency: 1 succeeds, 4 fail 400, batch1=1, batch2 untouched=5',
      okCount === 1 && err400Count === 4 && afterB1.availableQty === 1 && afterB1.totalQty === 1 && afterB2.availableQty === 5,
    );
    push(
      'Adjust audit & ledger: exactly 1 ADJUST opLog (before=3->after=1) & 1 ADJUST ledger row',
      b1Logs.length === 1 &&
        JSON.parse(b1Logs[0].beforeData ?? '{}').availableQty === 3 &&
        JSON.parse(b1Logs[0].afterData ?? '{}').availableQty === 1 &&
        b1Ledger.length === 1 &&
        b1Ledger[0].qtyBefore === 3 &&
        b1Ledger[0].qtyAfter === 1 &&
        b1Ledger[0].operatorId === whAdmin.id,
    );

    // Adjust specifically invBatch2 by inventoryId when sharing same SKU+location
    const b2Adj = await authPost(whAdmin.token, '/inventory/adjust', {
      inventoryId: invBatch2.id,
      deltaQty: 2,
      reasonCode: 'CYCLE_COUNT',
      reason: `${RUN_KEY} target batch2`,
    });
    const afterB2Updated = await prisma.inventory.findUniqueOrThrow({ where: { id: invBatch2.id } });
    push(
      'Adjust by inventoryId updates exact batch2 (5->7) while batch1 stays 1',
      b2Adj.status < 300 && afterB2Updated.availableQty === 7,
    );

    // ── 3. AuditController route ordering, RBAC & filters ──────────────
    const byOpAdmin = await authGet(whAdmin.token, `/audit/operations/operator/${op.id}`);
    const byWhAdmin = await authGet(whAdmin.token, `/audit/operations/operator/${whAdmin.id}`);
    const byOpCs = await authGet(cs.token, `/audit/operations/operator/${op.id}`);
    const byOpRows = byOpAdmin.body?.data ?? [];
    const byWhRows = byWhAdmin.body?.data ?? [];
    push(
      'Audit route: GET /audit/operations/operator/:id not shadowed (200 parsed JSON, CS gets 403)',
      byOpAdmin.status === 200 &&
        byOpCs.status === 403 &&
        Array.isArray(byOpRows) &&
        byOpRows.length >= 2 &&
        byOpRows.every((r: any) => r.operatorId === op.id) &&
        typeof byWhRows.find((r: any) => r.action === 'ADJUST')?.afterData === 'object',
    );

    const byLocOp = await authGet(opToken2, `/audit/inventory-transactions/location/${loc1.id}`);
    const byLocCs = await authGet(cs.token, `/audit/inventory-transactions/location/${loc1.id}`);
    const byLocRows = byLocOp.body?.data ?? [];
    push(
      'Audit route: GET /audit/inventory-transactions/location/:id not shadowed (200 for OP, 403 for CS)',
      byLocOp.status === 200 && byLocCs.status === 403 && Array.isArray(byLocRows) && byLocRows.length >= 2,
    );

    const filteredOps = await authGet(
      whAdmin.token,
      `/audit/operations?entityType=INVENTORY&action=ADJUST&keyword=${encodeURIComponent(RUN_KEY)}`,
    );
    push(
      'Audit filter: GET /audit/operations filters by entityType, action, and keyword',
      filteredOps.status === 200 &&
        (filteredOps.body?.data ?? []).length === 2 &&
        (filteredOps.body?.data ?? []).every((r: any) => r.entityType === 'INVENTORY' && r.action === 'ADJUST'),
    );

    // ── 4. Master-data CRUD audit + GET /products?keyword=<SKU> ────────
    const cCreate = await authPost(cs.token, '/customers', { customerCode: CUST2_CODE, name: `${TAG} Cust2` });
    const c2Id = cCreate.body?.data?.id as string;
    const cUpdate = await authPut(cs.token, `/customers/${c2Id}`, { name: `${TAG} Cust2 Edited` });
    const cStatus = await authPut(cs.token, `/customers/${c2Id}/status`, { status: 'INACTIVE' });
    const cDel = await authDel(superAdmin.token, `/customers/${c2Id}`);
    const cLogs = await prisma.operationLog.findMany({ where: { entityType: 'CUSTOMER', entityId: c2Id } });
    const cActions = new Set(cLogs.map((l) => l.action));
    push(
      'Customer CRUD logs CREATE, UPDATE, CHANGE_STATUS, DELETE',
      cCreate.status < 300 &&
        cUpdate.status < 300 &&
        cStatus.status < 300 &&
        cDel.status < 300 &&
        ['CREATE', 'UPDATE', 'CHANGE_STATUS', 'DELETE'].every((a) => cActions.has(a)),
    );

    const pCreate = await authPost(opToken2, '/products', {
      sku: SKU_NEW,
      name: `${TAG} 中文商品`,
      customerId: cust.id,
    });
    const pNewId = pCreate.body?.data?.id as string;
    const pSearchBySku = await authGet(opToken2, `/products?keyword=${encodeURIComponent(SKU_NEW)}`);
    const pUpdate = await authPut(opToken2, `/products/${pNewId}`, { name: `${TAG} Updated Product` });
    const pDel = await authDel(whAdmin.token, `/products/${pNewId}`);
    const pLogs = await prisma.operationLog.findMany({ where: { entityType: 'PRODUCT', entityId: pNewId } });
    const pActions = new Set(pLogs.map((l) => l.action));
    push(
      'Product keyword search matches SKU & CRUD logs CREATE, UPDATE, DELETE',
      pCreate.status < 300 &&
        pSearchBySku.status === 200 &&
        (pSearchBySku.body?.data ?? []).some((p: any) => p.sku === SKU_NEW) &&
        pUpdate.status < 300 &&
        pDel.status < 300 &&
        ['CREATE', 'UPDATE', 'DELETE'].every((a) => pActions.has(a)),
    );

    const lCreate = await authPost(whAdmin.token, '/locations', {
      code: LOC2_CODE,
      warehouseId: wh.id,
      zone: 'B',
      row: '02',
      col: 1,
      floor: 1,
    });
    const l2Id = lCreate.body?.data?.id as string;
    const lUpdate = await authPut(whAdmin.token, `/locations/${l2Id}`, { status: 'RESERVED' });
    const lDel = await authDel(whAdmin.token, `/locations/${l2Id}`);
    const lLogs = await prisma.operationLog.findMany({ where: { entityType: 'LOCATION', entityId: l2Id } });
    const lActions = new Set(lLogs.map((l) => l.action));
    push(
      'Location CRUD logs CREATE, UPDATE, DELETE',
      lCreate.status < 300 &&
        lUpdate.status < 300 &&
        lDel.status < 300 &&
        ['CREATE', 'UPDATE', 'DELETE'].every((a) => lActions.has(a)),
    );

    const dCreate = await authPost(whAdmin.token, '/dictionaries', {
      category: DICT_CAT,
      code: DICT_CODE,
      label: 'Step6 Test Dict',
    });
    const dId = dCreate.body?.data?.id as string;
    const dUpdate = await authPut(whAdmin.token, `/dictionaries/${dId}`, { label: 'Step6 Test Dict v2' });
    const dDel = await authDel(whAdmin.token, `/dictionaries/${dId}`);
    const dLogs = await prisma.operationLog.findMany({ where: { entityType: 'DICTIONARY', entityId: dId } });
    const dActions = new Set(dLogs.map((l) => l.action));
    push(
      'Dictionary CRUD logs CREATE, UPDATE, DELETE',
      dCreate.status < 300 &&
        dUpdate.status < 300 &&
        dDel.status < 300 &&
        ['CREATE', 'UPDATE', 'DELETE'].every((a) => dActions.has(a)),
    );

    // ── 5. RateCard ADD_ITEMS / REMOVE_ITEM & StorageSnapshot TAKE audit ──
    const rcRes = await authPost(fin.token, '/rate-cards', {
      name: `${TAG} Draft`,
      type: 'FULFILLMENT',
      effectiveAt: '2026-01-01T00:00:00.000Z',
      items: [{ itemCode: 'OUTBOUND_HANDLING', tierBasis: 'WEIGHT_KG', rangeStart: 0, chargeUnit: 'PER_ORDER', unitPrice: 5 }],
    });
    const rcId = rcRes.body?.data?.id as string;
    const rcAddItem = await authPost(fin.token, `/rate-cards/${rcId}/items`, {
      items: [{ itemCode: 'INBOUND_HANDLING', tierBasis: 'NONE', rangeStart: 0, chargeUnit: 'PER_ITEM', unitPrice: 1 }],
    });
    const rcDetail = await authGet(fin.token, `/rate-cards/${rcId}`);
    const extraItem = (rcDetail.body?.data?.items ?? []).find((i: any) => i.itemCode === 'INBOUND_HANDLING');
    const rcDelItem = await authDel(fin.token, `/rate-cards/items/${extraItem?.id}`);
    const rcLogs = await prisma.operationLog.findMany({ where: { entityType: 'RateCard', entityId: rcId } });
    const rcActions = new Set(rcLogs.map((l) => l.action));
    push(
      'RateCard item mutations log ADD_ITEMS and REMOVE_ITEM',
      rcRes.status < 300 &&
        rcAddItem.status < 300 &&
        rcDelItem.status < 300 &&
        rcActions.has('ADD_ITEMS') &&
        rcActions.has('REMOVE_ITEM'),
    );

    const snapResult = await runAsActor({ sub: whAdmin.id, email: whAdmin.email }, () =>
      snapshotSvc.take(SNAP_DATE),
    );
    const snapLogs = await prisma.operationLog.findMany({
      where: { entityType: 'STORAGE_SNAPSHOT', entityId: SNAP_DATE_STR, action: 'TAKE', operatorId: whAdmin.id },
    });
    push(
      'StorageSnapshot.take writes STORAGE_SNAPSHOT/TAKE audit row with actor',
      snapResult.taken === true && snapLogs.length === 1 && snapLogs[0].operatorId === whAdmin.id,
    );
  } finally {
    if (origSnapTz === undefined) delete process.env.SNAPSHOT_TIMEZONE;
    else process.env.SNAPSHOT_TIMEZONE = origSnapTz;
    await wipe(prisma);
  }

  const [leakedWh, leakedCust, leakedSnap] = await Promise.all([
    prisma.warehouse.count({ where: { code: WH_CODE } }),
    prisma.customer.count({ where: { code: CUST_CODE } }),
    prisma.inventorySnapshotRun.count({ where: { snapshotDate: SNAP_DATE } }),
  ]);
  push('Cleanup: 0 Step6 E2E business rows remain', leakedWh + leakedCust + leakedSnap === 0);

  await app.close();

  console.log('');
  let allOk = true;
  for (const [name, ok] of checks) {
    console.log(`CROSS-CHECK ${name} -> ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) allOk = false;
  }
  console.log(`\n${allOk ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'} (${checks.length} checks)`);
  process.exit(allOk ? 0 : 1);
}

main().catch((e) => {
  console.error('VERIFY ERROR:', e);
  process.exit(1);
});
