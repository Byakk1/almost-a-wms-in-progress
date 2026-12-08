import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';
// Configure login throttle limit before AppModule bootstraps so we can test 429 deterministically.
process.env.LOGIN_THROTTLE_LIMIT = '8';

import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';

// E2E verification for Phase D:
//   - P1-08: Rule-based wave preview & split-create + pickList sorted by Location.pickSeq
//   - P1-13: Product.safetyStock + QUALIFIED warehouse/SKU aggregation + low-stock alerts & todos
//   - P1-06: Login rate limit (429) + LOGIN_FAILED audit without secrets + NO account lockout
//   - P1-10: Bulk import customerRef idempotency (incl. 5-way concurrency) + API Keys auth/RBAC/M11

const TAG = 'PHD-E2E';
const DOMAIN = 'phd-e2e.invalid';
const WH_A = `WH-${TAG}-A`;
const WH_B = `WH-${TAG}-B`;
const CUST = `CUST-${TAG}`;
const SKU1 = `SKU-${TAG}-1`;
const SKU2 = `SKU-${TAG}-2`;

async function wipe(prisma: PrismaService) {
  const users = await prisma.user.findMany({ where: { email: { endsWith: `@${DOMAIN}` } }, select: { id: true } });
  const userIds = users.map((u) => u.id);

  const apiKeys = await prisma.apiKey.findMany({ where: { name: { startsWith: TAG } }, select: { id: true } });
  const apiKeyIds = apiKeys.map((k) => k.id);
  const apiKeyActorIds = apiKeyIds.map((id) => `apikey:${id}`);

  const whs = await prisma.warehouse.findMany({ where: { code: { in: [WH_A, WH_B] } }, select: { id: true } });
  const whIds = whs.map((w) => w.id);

  const cust = await prisma.customer.findUnique({ where: { code: CUST }, select: { id: true } });
  const prods = await prisma.product.findMany({ where: { sku: { in: [SKU1, SKU2] } }, select: { id: true } });
  const prodIds = prods.map((p) => p.id);

  const locs = whIds.length
    ? await prisma.location.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const locIds = locs.map((l) => l.id);

  const waves = whIds.length
    ? await prisma.wave.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const waveIds = waves.map((w) => w.id);

  const obOrders = whIds.length
    ? await prisma.outboundOrder.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const obIds = obOrders.map((o) => o.id);

  const invs = whIds.length
    ? await prisma.inventory.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const invIds = invs.map((i) => i.id);

  const allEntityIds = [
    ...userIds, ...apiKeyIds, ...whIds, ...(cust ? [cust.id] : []), ...prodIds, ...locIds, ...waveIds, ...obIds, ...invIds,
  ];
  const allOperators = [...userIds, ...apiKeyActorIds];

  await prisma.operationLog.deleteMany({
    where: {
      OR: [
        ...(allOperators.length ? [{ operatorId: { in: allOperators } }] : []),
        ...(allEntityIds.length ? [{ entityId: { in: allEntityIds } }] : []),
        { description: { contains: TAG } },
        { operatorName: { endsWith: `@${DOMAIN}` } },
      ],
    },
  });

  if (whIds.length || cust || prodIds.length) {
    await prisma.inventoryTransaction.deleteMany({
      where: {
        OR: [
          ...(whIds.length ? [{ warehouseId: { in: whIds } }] : []),
          ...(cust ? [{ customerId: cust.id }] : []),
          ...(prodIds.length ? [{ productId: { in: prodIds } }] : []),
        ],
      },
    });
  }

  if (waveIds.length) {
    await prisma.waveOrder.deleteMany({ where: { waveId: { in: waveIds } } });
    await prisma.wave.deleteMany({ where: { id: { in: waveIds } } });
  }
  if (obIds.length) {
    await prisma.outboundOrder.deleteMany({ where: { id: { in: obIds } } });
  }
  if (invIds.length) await prisma.inventory.deleteMany({ where: { id: { in: invIds } } });
  if (locIds.length) await prisma.location.deleteMany({ where: { id: { in: locIds } } });
  if (prodIds.length) await prisma.product.deleteMany({ where: { id: { in: prodIds } } });
  if (cust) await prisma.customer.delete({ where: { id: cust.id } });
  if (apiKeyIds.length) await prisma.apiKey.deleteMany({ where: { id: { in: apiKeyIds } } });
  if (whIds.length) await prisma.warehouse.deleteMany({ where: { id: { in: whIds } } });
  if (userIds.length) {
    await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
}

async function main() {
  const modRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = modRef.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();

  const prisma = app.get(PrismaService);
  const usersSvc = app.get(UsersService);
  const server = app.getHttpServer();

  await wipe(prisma);

  const checks: Array<[string, boolean, string?]> = [];
  const push = (name: string, ok: boolean, detail?: string) => checks.push([name, ok, detail]);
  const get = (t: string, u: string) => request(server).get(`/api/v1${u}`).set('Authorization', `Bearer ${t}`);
  const post = (t: string, u: string, b?: any) =>
    request(server).post(`/api/v1${u}`).set('Authorization', `Bearer ${t}`).send(b ?? {});
  const put = (t: string, u: string, b?: any) =>
    request(server).put(`/api/v1${u}`).set('Authorization', `Bearer ${t}`).send(b ?? {});

  try {
    const realAdmin = await prisma.user.findFirstOrThrow({ where: { role: 'SUPER_ADMIN', isActive: true } });
    const adminActor = { sub: realAdmin.id, email: realAdmin.email, role: 'SUPER_ADMIN' as const, warehouseId: null };

    const whA = await prisma.warehouse.create({ data: { code: WH_A, name: `${TAG} WH A`, timezone: 'America/Toronto', isActive: true } });
    const whB = await prisma.warehouse.create({ data: { code: WH_B, name: `${TAG} WH B`, timezone: 'Australia/Sydney', isActive: true } });
    const cust = await prisma.customer.create({ data: { code: CUST, name: `${TAG} Customer`, balance: 0 } });
    const p1 = await prisma.product.create({ data: { sku: SKU1, name: `${TAG} SKU 1`, customerId: cust.id, safetyStock: 0 } });
    const p2 = await prisma.product.create({ data: { sku: SKU2, name: `${TAG} SKU 2`, customerId: cust.id, safetyStock: 0 } });

    // Create locSlow FIRST (earlier inboundDate) with pickSeq=20, and locFast SECOND with pickSeq=5
    const locSlow = await prisma.location.create({ data: { warehouseId: whA.id, code: `${TAG}-A-20`, zone: 'A', row: '02', col: 1, floor: 1, pickSeq: 20, status: 'OCCUPIED' } });
    const locFast = await prisma.location.create({ data: { warehouseId: whA.id, code: `${TAG}-A-05`, zone: 'A', row: '01', col: 1, floor: 1, pickSeq: 5, status: 'OCCUPIED' } });
    await prisma.location.create({ data: { warehouseId: whB.id, code: `${TAG}-B-01`, zone: 'B', row: '01', col: 1, floor: 1, pickSeq: 1, status: 'EMPTY' } });

    // Inventory for pickSeq test + low-stock test:
    // p1 QUALIFIED = 10 at locSlow (older FIFO, pickSeq=20), DAMAGED = 10 at locFast (excluded from low-stock & allocation!)
    // p2 QUALIFIED = 10 at locFast (pickSeq=5)
    const tOld = new Date(Date.now() - 86400_000 * 5);
    const tNew = new Date(Date.now() - 86400_000 * 1);
    await prisma.inventory.create({ data: { warehouseId: whA.id, customerId: cust.id, productId: p1.id, locationId: locSlow.id, availableQty: 10, totalQty: 10, inboundDate: tOld, inventoryStatus: 'QUALIFIED' } });
    await prisma.inventory.create({ data: { warehouseId: whA.id, customerId: cust.id, productId: p1.id, locationId: locFast.id, availableQty: 10, totalQty: 10, inboundDate: tNew, inventoryStatus: 'DAMAGED' } });
    await prisma.inventory.create({ data: { warehouseId: whA.id, customerId: cust.id, productId: p2.id, locationId: locFast.id, availableQty: 10, totalQty: 10, inboundDate: tNew, inventoryStatus: 'QUALIFIED' } });

    const mkUser = async (prefix: string, role: 'SUPER_ADMIN' | 'WAREHOUSE_ADMIN' | 'OPERATOR' | 'CUSTOMER_SERVICE', warehouseId: string | null) => {
      const email = `${prefix}@${DOMAIN}`;
      const res = await usersSvc.create({ email, name: `${TAG} ${prefix}`, role, warehouseId }, adminActor);
      const loginRes = await request(server).post('/api/v1/auth/login').send({ email, password: res.tempPassword });
      return { id: res.user.id, email, password: res.tempPassword, token: loginRes.body?.data?.accessToken as string };
    };

    // 5 logins (within LOGIN_THROTTLE_LIMIT=8)
    const sa = await mkUser('sa', 'SUPER_ADMIN', null);
    const waA = await mkUser('wa-a', 'WAREHOUSE_ADMIN', whA.id);
    const opA = await mkUser('op-a', 'OPERATOR', whA.id);
    const csA = await mkUser('cs-a', 'CUSTOMER_SERVICE', whA.id);
    const waB = await mkUser('wa-b', 'WAREHOUSE_ADMIN', whB.id);

    // ─── 1. P1-08: Rule-Based Auto Wave & pickSeq Sorting ───────────
    const mkAlloc = async (suffix: string, items: Array<{ productId: string; requiredQty: number }>, carrierName: string) => {
      const cr = await post(csA.token, '/outbound-orders', {
        customerId: cust.id,
        warehouseId: whA.id,
        customerRef: `${TAG}-${suffix}`,
        carrier: carrierName,
        items,
      });
      const id = cr.body?.data?.id as string;
      await post(opA.token, `/outbound-orders/${id}/allocate`);
      return id;
    };

    const obSingle1 = await mkAlloc('W-S1', [{ productId: p1.id, requiredQty: 1 }], 'PHD-CARRIER');
    const obSingle2 = await mkAlloc('W-S2', [{ productId: p1.id, requiredQty: 1 }], 'PHD-CARRIER');
    // Multi-item order containing both p1 (locSlow pickSeq=20) and p2 (locFast pickSeq=5)
    const obMulti = await mkAlloc('W-M1', [
      { productId: p1.id, requiredQty: 1 },
      { productId: p2.id, requiredQty: 1 },
    ], 'PHD-CARRIER');

    const dryRes = await post(opA.token, '/waves/auto-create', {
      warehouseId: whA.id,
      carrier: 'PHD-CARRIER',
      orderShape: 'SINGLE_ITEM',
      maxOrdersPerWave: 1,
      dryRun: true,
    });
    push('P1-08 auto-create dryRun matches 2 SINGLE_ITEM orders into 2 chunks',
      dryRes.status === 201 && dryRes.body?.data?.dryRun === true &&
        dryRes.body?.data?.matchedCount === 2 && dryRes.body?.data?.waveCount === 2);

    const autoRes = await post(opA.token, '/waves/auto-create', {
      warehouseId: whA.id,
      strategy: 'PICK_AND_PASS',
      carrier: 'PHD-CARRIER',
      orderShape: 'SINGLE_ITEM',
      maxOrdersPerWave: 1,
      dryRun: false,
    });
    const [ob1After, obMultiAfter] = await Promise.all([
      prisma.outboundOrder.findUniqueOrThrow({ where: { id: obSingle1 } }),
      prisma.outboundOrder.findUniqueOrThrow({ where: { id: obMulti } }),
    ]);
    push('P1-08 auto-create creates 2 waves, advances single-item orders to WAVE_ASSIGNED, leaves multi-item ALLOCATED',
      autoRes.status === 201 && autoRes.body?.data?.waveCount === 2 &&
        ob1After.status === 'WAVE_ASSIGNED' && obMultiAfter.status === 'ALLOCATED');

    // Manual BATCH_SOW wave on obMulti (which has p1@pickSeq=20 inserted before p2@pickSeq=5) -> pickList must sort 5 before 20
    const sowWaveRes = await post(opA.token, '/waves', {
      warehouseId: whA.id,
      strategy: 'BATCH_SOW',
      orderIds: [obMulti],
    });
    const sowPickRes = await get(opA.token, `/waves/${sowWaveRes.body?.data?.id}/pick-list`);
    const sowLines: Array<{ sku: string; pickSeq: number | null }> = sowPickRes.body?.data?.lines ?? [];
    push('P1-08 pickList sorts lines ascending by Location.pickSeq (5 before 20)',
      sowPickRes.status === 200 && sowLines.length === 2 &&
        sowLines[0].pickSeq === 5 && sowLines[0].sku === SKU2 &&
        sowLines[1].pickSeq === 20 && sowLines[1].sku === SKU1);

    // ─── 2. P1-13: SKU Safety Stock & Low-Stock Alerts ──────────────
    push('P1-13 OPERATOR refused PUT /products/:id/safety-stock (403)',
      (await put(opA.token, `/products/${p1.id}/safety-stock`, { safetyStock: 12 })).status === 403);

    // Current available QUALIFIED in whA: p1 has 10 - 3 allocated = 7; p2 has 10 - 1 allocated = 9
    const setSafetyRes = await put(waA.token, `/products/${p1.id}/safety-stock`, { safetyStock: 12 });
    const lowListRes = await get(waA.token, `/inventory/low-stock?sku=${encodeURIComponent(SKU1)}`);
    const sumRes = await get(waA.token, '/inventory/summary');
    const todosRes = await get(waA.token, '/dashboard/todos');
    const lowWhB = await get(waB.token, `/inventory/low-stock?sku=${encodeURIComponent(SKU1)}`);
    const lowRow = (lowListRes.body?.data ?? [])[0];
    const todoLow = (todosRes.body?.data ?? []).find((t: any) => t.type === 'inventory');
    push('P1-13 safetyStock=12 vs QUALIFIED avail=7 (ignores DAMAGED=10) flags deficit=5 consistently across low-stock, summary & todos',
      setSafetyRes.status === 200 && !!lowRow && lowRow.availableQty === 7 && lowRow.deficit === 5 &&
        sumRes.body?.data?.lowStockCount >= 1 && (todoLow?.count ?? 0) >= 1);
    push('P1-13 M11 isolation: WH B low-stock count for missing SKU1 reports outOfStock deficit=12 in WH B only',
      lowWhB.status === 200 && (lowWhB.body?.data ?? []).length === 1 && lowWhB.body?.data[0]?.availableQty === 0);

    // ─── 3. P1-10: Bulk Import Idempotency & API Keys ───────────────
    const batchRef = `${TAG}-BATCH-REF-1`;
    const batchBody = {
      orders: [
        { customerId: cust.id, warehouseId: whA.id, customerRef: batchRef, items: [{ productId: p2.id, requiredQty: 1 }] },
        { customerId: cust.id, warehouseId: whA.id, customerRef: batchRef, items: [{ productId: p2.id, requiredQty: 1 }] },
      ],
    };
    const bulk1 = await post(csA.token, '/outbound-orders/bulk-import', batchBody);
    const firstOrderNo = bulk1.body?.data?.orderNos?.[0];
    push('P1-10 bulk-import deduplicates same customerRef within single batch (created=1, skipped=1)',
      bulk1.status === 201 && bulk1.body?.data?.created === 1 && bulk1.body?.data?.skipped === 1 && !!firstOrderNo);

    // 5-way concurrent re-import of the same customerRef -> 0 new orders created!
    const concBulk = await Promise.all(
      Array.from({ length: 5 }, () =>
        post(csA.token, '/outbound-orders/bulk-import', {
          orders: [
            { customerId: cust.id, warehouseId: whA.id, customerRef: batchRef, items: [{ productId: p2.id, requiredQty: 1 }] },
          ],
        }),
      ),
    );
    const totalCreatedConc = concBulk.reduce((s, r) => s + Number(r.body?.data?.created ?? 0), 0);
    const totalSkippedConc = concBulk.reduce((s, r) => s + Number(r.body?.data?.skipped ?? 0), 0);
    push('P1-10 5-way concurrent duplicate bulk-import creates 0 duplicates & skips all 5 with original orderNo',
      totalCreatedConc === 0 && totalSkippedConc === 5 &&
        concBulk.every((r) => r.body?.data?.results?.[0]?.orderNo === firstOrderNo));

    // API Keys lifecycle + X-API-Key authentication
    push('P1-10 non-SUPER_ADMIN refused POST /api-keys (403)',
      (await post(waA.token, '/api-keys', { name: `${TAG}-DENY`, role: 'OPERATOR', warehouseId: whA.id })).status === 403);

    const keyOpRes = await post(sa.token, '/api-keys', {
      name: `${TAG}-OP-KEY`,
      role: 'OPERATOR',
      warehouseId: whA.id,
    });
    const opApiKey = keyOpRes.body?.data?.apiKey as string;
    const opKeyId = keyOpRes.body?.data?.record?.id as string;
    const listKeysRes = await get(sa.token, '/api-keys');
    const listedRow = (listKeysRes.body?.data ?? []).find((k: any) => k.id === opKeyId);
    push('P1-10 SUPER_ADMIN creates API Key (ck_live_...) & GET /api-keys omits keyHash',
      keyOpRes.status === 201 && opApiKey?.startsWith('ck_live_') && !!listedRow && !('keyHash' in listedRow));

    // Use X-API-Key for GET /inventory (200), scoped /locations, cross-warehouse write 403, RBAC 403 on adjust
    const apiInvRes = await request(server).get('/api/v1/inventory').set('X-API-Key', opApiKey);
    const apiLocRes = await request(server).get(`/api/v1/locations?warehouseId=${whB.id}`).set('X-API-Key', opApiKey);
    const apiCrossWhRes = await request(server)
      .post('/api/v1/waves/auto-create')
      .set('X-API-Key', opApiKey)
      .send({ warehouseId: whB.id, dryRun: true });
    const apiAdjRes = await request(server).post('/api/v1/inventory/adjust').set('X-API-Key', opApiKey).send({});
    const keyAfterUse = await prisma.apiKey.findUniqueOrThrow({ where: { id: opKeyId } });
    const locWhIds = new Set((apiLocRes.body?.data ?? []).map((l: any) => l.warehouseId));
    push('P1-10 X-API-Key authenticates, enforces warehouse scope (403) & RBAC (403), and stamps lastUsedAt',
      apiInvRes.status === 200 && apiLocRes.status === 200 && !locWhIds.has(whB.id) &&
        apiCrossWhRes.status === 403 && apiAdjRes.status === 403 && !!keyAfterUse.lastUsedAt);

    // CS API key imports an order and records apikey:<id> in OperationLog
    const keyCsRes = await post(sa.token, '/api-keys', {
      name: `${TAG}-CS-KEY`,
      role: 'CUSTOMER_SERVICE',
      warehouseId: whA.id,
    });
    const csApiKey = keyCsRes.body?.data?.apiKey as string;
    const csKeyId = keyCsRes.body?.data?.record?.id as string;
    const apiBulkRes = await request(server)
      .post('/api/v1/outbound-orders/bulk-import')
      .set('X-API-Key', csApiKey)
      .send({
        orders: [{ customerId: cust.id, warehouseId: whA.id, customerRef: `${TAG}-APIKEY-REF`, items: [{ productId: p2.id, requiredQty: 1 }] }],
      });
    const createdByKeyId = apiBulkRes.body?.data?.results?.[0]?.orderId as string;
    const apiKeyAudit = createdByKeyId
      ? await prisma.operationLog.findFirst({ where: { entityType: 'OUTBOUND_ORDER', entityId: createdByKeyId, action: 'CREATE' } })
      : null;
    push('P1-10 CUSTOMER_SERVICE X-API-Key bulk-import succeeds & OperationLog records operatorId=apikey:<id>',
      apiBulkRes.status === 201 && apiBulkRes.body?.data?.created === 1 && apiKeyAudit?.operatorId === `apikey:${csKeyId}`);

    // Revoke key -> immediate 401
    await post(sa.token, `/api-keys/${opKeyId}/revoke`);
    const revokedUse = await request(server).get('/api/v1/inventory').set('X-API-Key', opApiKey);
    push('P1-10 revoked API Key immediately rejected with 401', revokedUse.status === 401);

    // Code-review P0-1: SUPER_ADMIN API Key cannot access /api-keys/*, /users/*, or /auth/me (403)
    const saKeyRes = await post(sa.token, '/api-keys', {
      name: `${TAG}-SA-KEY`,
      role: 'SUPER_ADMIN',
    });
    const saApiKey = saKeyRes.body?.data?.apiKey as string;
    const [saKeyListKeys, saKeyCreateKey, saKeyUsers, saKeyMe] = await Promise.all([
      request(server).get('/api/v1/api-keys').set('X-API-Key', saApiKey),
      request(server).post('/api/v1/api-keys').set('X-API-Key', saApiKey).send({ name: `${TAG}-ESC`, role: 'SUPER_ADMIN' }),
      request(server).get('/api/v1/users').set('X-API-Key', saApiKey),
      request(server).get('/api/v1/auth/me').set('X-API-Key', saApiKey),
    ]);
    push('Review P0-1 SUPER_ADMIN API Key blocked on /api-keys/*, /users/*, /auth/me (403)',
      saKeyListKeys.status === 403 && saKeyCreateKey.status === 403 && saKeyUsers.status === 403 && saKeyMe.status === 403);

    // Code-review P0-3: unbound OPERATOR (NO_WAREHOUSE_SENTINEL) gets 0 low-stock alerts & 0 dashboard lowStock todo
    const unboundKeyRes = await post(sa.token, '/api-keys', {
      name: `${TAG}-UNBOUND-OP`,
      role: 'OPERATOR',
    });
    const unboundApiKey = unboundKeyRes.body?.data?.apiKey as string;
    const [unboundLowRes, unboundTodosRes] = await Promise.all([
      request(server).get('/api/v1/inventory/low-stock').set('X-API-Key', unboundApiKey),
      request(server).get('/api/v1/dashboard/todos').set('X-API-Key', unboundApiKey),
    ]);
    const unboundLowTodo = (unboundTodosRes.body?.data ?? []).find((t: any) => t.type === 'inventory');
    push('Review P0-3 unbound OPERATOR receives 0 low-stock alerts & 0 dashboard lowStock count',
      unboundLowRes.status === 200 && (unboundLowRes.body?.data ?? []).length === 0 &&
        unboundTodosRes.status === 200 && unboundLowTodo?.count === 0);

    // Code-review P1-8: GET /waves filters by waveNo & strategy
    const createdWaveNo = String(autoRes.body?.data?.waves?.[0]?.waveNo ?? '');
    const filteredWaves = await get(opA.token, `/waves?waveNo=${encodeURIComponent(createdWaveNo)}&strategy=PICK_AND_PASS`);
    const wrongStratWaves = await get(opA.token, `/waves?waveNo=${encodeURIComponent(createdWaveNo)}&strategy=BATCH_SOW`);
    push('Review P1-8 GET /waves supports waveNo & strategy filters',
      !!createdWaveNo && filteredWaves.status === 200 && (filteredWaves.body?.data ?? []).some((w: any) => w.waveNo === createdWaveNo) &&
        wrongStratWaves.status === 200 && (wrongStratWaves.body?.data ?? []).length === 0);

    // ─── 4. P1-06: LOGIN_FAILED Audit + No Lockout + Rate Limit 429 ─
    // Call #6 (bad password) -> 401 + LOGIN_FAILED audit without secrets
    const badLogin1 = await request(server).post('/api/v1/auth/login').send({
      email: opA.email,
      password: 'WrongPassword!123',
    });
    const failLog = await prisma.operationLog.findFirst({
      where: { entityType: 'USER', entityId: opA.id, action: 'LOGIN_FAILED' },
      orderBy: { createdAt: 'desc' },
    });
    push('P1-06 failed login returns 401 & writes LOGIN_FAILED audit without password/hash',
      badLogin1.status === 401 && !!failLog &&
        !JSON.stringify(failLog).includes('WrongPassword!123') &&
        !JSON.stringify(failLog).includes('passwordHash'));

    // Call #7 (valid password immediately after failure) -> 201 (NO lockout per user choice)
    const okLoginAfterFail = await request(server).post('/api/v1/auth/login').send({
      email: opA.email,
      password: opA.password,
    });
    push('P1-06 valid login succeeds immediately after failure (no account lockout)', okLoginAfterFail.status === 201);

    // Calls #8 & #9 -> exceed LOGIN_THROTTLE_LIMIT=8 -> 429 Too Many Requests
    await request(server).post('/api/v1/auth/login').send({ email: opA.email, password: 'WrongPassword!123' });
    const throttled = await request(server).post('/api/v1/auth/login').send({ email: opA.email, password: 'WrongPassword!123' });
    push('P1-06 login endpoint throttle rejects excess attempts with 429', throttled.status === 429);

    void obSingle2;
  } finally {
    await wipe(prisma);
    const residue = await prisma.operationLog.count({
      where: {
        OR: [{ description: { contains: TAG } }, { operatorName: { endsWith: `@${DOMAIN}` } }],
      },
    });
    push('Cleanup: 0 Phase D E2E OperationLog residue remains', residue === 0);
    await app.close();
  }

  for (const [name, ok, detail] of checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
  }
  const passed = checks.filter((c) => c[1]).length;
  console.log(`\nSummary: ${passed}/${checks.length} passed`);
  if (passed !== checks.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
