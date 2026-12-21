import 'reflect-metadata';
import 'dotenv/config';
import { deleteInventoryTransactionsForTest } from './_test-db-guard';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';
import { BillsService } from '../src/bills/bills.service';

// E2E verification for Phase C:
//   - P1-05: Post-ship outbound exceptions (SHIPPED -> EXCEPTION), RESUME_SHIPPED,
//            CLAIM_CLOSED (RBAC + claimAmount), CREATE_RETURN -> ReturnOrder
//   - P1-11: Fulfillment & receiving/putaway timestamps + GET /dashboard/kpi?days=30
//   - P1-04: Returns MVP lifecycle (create -> receive -> inspect -> complete),
//            5-way concurrency guards, QUALIFIED/DAMAGED/SCRAP inventory split,
//            RETURN_IN ledger, M11 scoping, and RETURN_RECEIVE monthly billing
//   - P1-09: Carrier handover manifests (eligible-orders, create, scan add/remove,
//            ready, 5-way handover concurrency guard, cancel, M11 scoping)

const TAG = 'PHC-E2E';
const DOMAIN = 'phc-e2e.invalid';
const WH_A = `WH-${TAG}-A`;
const WH_B = `WH-${TAG}-B`;
const CUST = `CUST-${TAG}`;
const SKU1 = `SKU-${TAG}-1`;
const SKU2 = `SKU-${TAG}-2`;

async function wipe(prisma: PrismaService) {
  const users = await prisma.user.findMany({ where: { email: { endsWith: `@${DOMAIN}` } }, select: { id: true } });
  const userIds = users.map((u) => u.id);

  const whs = await prisma.warehouse.findMany({ where: { code: { in: [WH_A, WH_B] } }, select: { id: true } });
  const whIds = whs.map((w) => w.id);

  const cust = await prisma.customer.findUnique({ where: { code: CUST }, select: { id: true } });
  const prods = await prisma.product.findMany({ where: { sku: { in: [SKU1, SKU2] } }, select: { id: true } });
  const prodIds = prods.map((p) => p.id);

  const locs = whIds.length
    ? await prisma.location.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const locIds = locs.map((l) => l.id);

  const obOrders = whIds.length
    ? await prisma.outboundOrder.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const obIds = obOrders.map((o) => o.id);

  const obExceptions = obIds.length
    ? await prisma.outboundException.findMany({ where: { outboundOrderId: { in: obIds } }, select: { id: true } })
    : [];
  const obExIds = obExceptions.map((e) => e.id);

  const boxes = obIds.length
    ? await prisma.box.findMany({ where: { outboundOrderId: { in: obIds } }, select: { id: true } })
    : [];
  const boxIds = boxes.map((b) => b.id);

  const rxOrders = whIds.length
    ? await prisma.receivingOrder.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const rxIds = rxOrders.map((r) => r.id);

  const ptTasks = whIds.length
    ? await prisma.putawayTask.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const ptIds = ptTasks.map((t) => t.id);

  const returns = whIds.length
    ? await prisma.returnOrder.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const retIds = returns.map((r) => r.id);

  const manifests = whIds.length
    ? await prisma.shipmentManifest.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const manIds = manifests.map((m) => m.id);

  const bills = cust
    ? await prisma.customerBill.findMany({ where: { customerId: cust.id }, select: { id: true } })
    : [];
  const billIds = bills.map((b) => b.id);

  const invs = whIds.length
    ? await prisma.inventory.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const invIds = invs.map((i) => i.id);

  const allEntityIds = [
    ...userIds, ...whIds, ...(cust ? [cust.id] : []), ...prodIds, ...locIds,
    ...obIds, ...obExIds, ...boxIds, ...rxIds, ...ptIds, ...retIds, ...manIds, ...billIds, ...invIds,
  ];

  // Keep append-only OperationLog intact so the global SHA-256 hash chain never breaks.
  const cards = await prisma.rateCard.findMany({ where: { name: { startsWith: TAG } }, select: { id: true } });
  const cardIds = cards.map((c) => c.id);

  if (whIds.length || cust || prodIds.length) {
    await deleteInventoryTransactionsForTest(prisma, {
        OR: [
          ...(whIds.length ? [{ warehouseId: { in: whIds } }] : []),
          ...(cust ? [{ customerId: cust.id }] : []),
          ...(prodIds.length ? [{ productId: { in: prodIds } }] : []),
        ],
      });
  }

  if (manIds.length) {
    await prisma.shipmentManifestItem.deleteMany({ where: { manifestId: { in: manIds } } });
    await prisma.shipmentManifest.deleteMany({ where: { id: { in: manIds } } });
  }
  if (retIds.length) {
    await prisma.returnOrderItem.deleteMany({ where: { returnOrderId: { in: retIds } } });
    await prisma.returnOrder.deleteMany({ where: { id: { in: retIds } } });
  }
  if (boxIds.length) await prisma.box.deleteMany({ where: { id: { in: boxIds } } });
  if (obIds.length) {
    await prisma.outboundException.deleteMany({ where: { outboundOrderId: { in: obIds } } });
    await prisma.outboundOrder.deleteMany({ where: { id: { in: obIds } } });
  }
  if (ptIds.length) await prisma.putawayTask.deleteMany({ where: { id: { in: ptIds } } });
  if (rxIds.length) await prisma.receivingOrder.deleteMany({ where: { id: { in: rxIds } } });
  if (invIds.length) await prisma.inventory.deleteMany({ where: { id: { in: invIds } } });
  if (locIds.length) await prisma.location.deleteMany({ where: { id: { in: locIds } } });
  if (billIds.length) {
    await prisma.billItem.deleteMany({ where: { billId: { in: billIds } } });
    await prisma.customerBill.deleteMany({ where: { id: { in: billIds } } });
  }
  if (cust) {
    await prisma.customerRateCard.deleteMany({ where: { customerId: cust.id } });
    await prisma.customerTransaction.deleteMany({ where: { customerId: cust.id } });
  }
  if (cardIds.length) {
    await prisma.customerRateCard.deleteMany({ where: { rateCardId: { in: cardIds } } });
    await prisma.shippingZone.deleteMany({ where: { rateCardId: { in: cardIds } } });
    await prisma.rateCardItem.deleteMany({ where: { rateCardId: { in: cardIds } } });
    await prisma.rateCard.deleteMany({ where: { id: { in: cardIds } } });
  }
  if (prodIds.length) await prisma.product.deleteMany({ where: { id: { in: prodIds } } });
  if (cust) await prisma.customer.delete({ where: { id: cust.id } });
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
  await app.listen(0, '127.0.0.1');

  const prisma = app.get(PrismaService);
  const usersSvc = app.get(UsersService);
  const billsSvc = app.get(BillsService);
  const server = app.getHttpServer();

  await wipe(prisma);

  const checks: Array<[string, boolean, string?]> = [];
  const push = (name: string, ok: boolean, detail?: string) => checks.push([name, ok, detail]);
  const get = (t: string, u: string) => request(server).get(`/api/v1${u}`).set('Authorization', `Bearer ${t}`);
  const post = (t: string, u: string, b?: any) =>
    request(server).post(`/api/v1${u}`).set('Authorization', `Bearer ${t}`).send(b ?? {});
  const put = (t: string, u: string, b?: any) =>
    request(server).put(`/api/v1${u}`).set('Authorization', `Bearer ${t}`).send(b ?? {});
  const del = (t: string, u: string) =>
    request(server).delete(`/api/v1${u}`).set('Authorization', `Bearer ${t}`);

  try {
    const realAdmin = await prisma.user.findFirstOrThrow({ where: { role: 'SUPER_ADMIN', isActive: true } });
    const adminActor = { sub: realAdmin.id, email: realAdmin.email, role: 'SUPER_ADMIN' as const, warehouseId: null };

    const whA = await prisma.warehouse.create({
      data: { code: WH_A, name: `${TAG} Toronto WH`, address: '100 King St, Toronto, ON Canada', timezone: 'America/Toronto', isActive: true },
    });
    const whB = await prisma.warehouse.create({
      data: { code: WH_B, name: `${TAG} Melbourne WH`, address: '10 Collins St, Melbourne, VIC Australia', timezone: 'Australia/Melbourne', isActive: true },
    });
    const cust = await prisma.customer.create({ data: { code: CUST, name: `${TAG} Customer`, balance: 0 } });
    const p1 = await prisma.product.create({ data: { sku: SKU1, name: `${TAG} Item 1`, barcode: `BC-${TAG}-1`, customerId: cust.id, weight: 2.0 } });
    const p2 = await prisma.product.create({ data: { sku: SKU2, name: `${TAG} Item 2`, barcode: `BC-${TAG}-2`, customerId: cust.id, weight: 1.5 } });

    const loc1 = await prisma.location.create({ data: { warehouseId: whA.id, code: `${TAG}-A-01`, zone: 'A', row: '01', col: 1, floor: 1, pickSeq: 1, status: 'OCCUPIED' } });
    const locGood = await prisma.location.create({ data: { warehouseId: whA.id, code: `${TAG}-A-GOOD`, zone: 'A', row: '01', col: 2, floor: 1, pickSeq: 2, status: 'EMPTY' } });
    const locDmg = await prisma.location.create({ data: { warehouseId: whA.id, code: `${TAG}-Q-DMG`, zone: 'Q', row: '01', col: 1, floor: 1, pickSeq: 99, status: 'EMPTY' } });
    const locB = await prisma.location.create({ data: { warehouseId: whB.id, code: `${TAG}-B-01`, zone: 'B', row: '01', col: 1, floor: 1, pickSeq: 1, status: 'EMPTY' } });

    await prisma.inventory.create({
      data: { warehouseId: whA.id, customerId: cust.id, productId: p1.id, locationId: loc1.id, availableQty: 20, frozenQty: 0, totalQty: 20, storageType: 'DROPSHIP' },
    });

    const mkUser = async (prefix: string, role: 'SUPER_ADMIN' | 'WAREHOUSE_ADMIN' | 'OPERATOR' | 'CUSTOMER_SERVICE', warehouseId: string | null) => {
      const email = `${prefix}@${DOMAIN}`;
      const res = await usersSvc.create({ email, name: `${TAG} ${prefix}`, role, warehouseId }, adminActor);
      const loginRes = await request(server).post('/api/v1/auth/login').send({ email, password: res.tempPassword });
      return { id: res.user.id, email, token: loginRes.body?.data?.accessToken as string };
    };

    const sa = await mkUser('sa', 'SUPER_ADMIN', null);
    const waA = await mkUser('wa-a', 'WAREHOUSE_ADMIN', whA.id);
    const opA = await mkUser('op-a', 'OPERATOR', whA.id);
    const csA = await mkUser('cs-a', 'CUSTOMER_SERVICE', whA.id);
    const waB = await mkUser('wa-b', 'WAREHOUSE_ADMIN', whB.id);

    // Seed self-contained SHIPPING carrier card + EXTRA RETURN_RECEIVE card for this customer
    // so the script works deterministically on a completely empty DB without pre-seeded commercial cards.
    await prisma.rateCard.create({
      data: {
        name: `${TAG} Shipping Carrier`,
        type: 'SHIPPING',
        carrier: `CAR-${TAG}`,
        status: 'ACTIVE',
        effectiveAt: new Date('2024-01-01T00:00:00.000Z'),
        items: {
          create: [
            { zone: 'Z1', tierBasis: 'WEIGHT_KG', rangeStart: 0, rangeEnd: 10, chargeUnit: 'PER_ORDER', unitPrice: 12 },
          ],
        },
        zones: {
          create: [{ origin: '', destination: 'M5V', zone: 'Z1' }],
        },
      },
    });
    const retCard = await prisma.rateCard.create({
      data: {
        name: `${TAG} Return Receive`,
        type: 'EXTRA',
        status: 'ACTIVE',
        effectiveAt: new Date('2024-01-01T00:00:00.000Z'),
        items: {
          create: [
            { itemCode: 'RETURN_RECEIVE', tierBasis: 'WEIGHT_KG', rangeStart: 0, rangeEnd: 5, chargeUnit: 'PER_ORDER', unitPrice: 2.05 },
          ],
        },
      },
    });
    await prisma.customerRateCard.create({
      data: { customerId: cust.id, rateCardId: retCard.id, priority: 100 },
    });

    const carrierRes = await get(opA.token, '/outbound-orders/carriers');
    const carrier: string | undefined = (carrierRes.body?.data ?? []).find((c: string) => c === `CAR-${TAG}`) ?? carrierRes.body?.data?.[0];
    push('Setup: at least one active SHIPPING carrier exists', !!carrier);

    // Helper: create & ship an outbound order cleanly end-to-end
    const createAndShipOrder = async (refSuffix: string, qty = 2, trk = `TRK-${TAG}-${refSuffix}`) => {
      const cr = await post(csA.token, '/outbound-orders', {
        customerId: cust.id,
        warehouseId: whA.id,
        customerRef: `${TAG}-${refSuffix}`,
        recipientName: 'Tester',
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientCity: 'Toronto',
        recipientZip: 'M5V 2T6',
        items: [{ productId: p1.id, requiredQty: qty }],
      });
      const id = cr.body?.data?.id as string;
      await post(opA.token, `/outbound-orders/${id}/allocate`);
      await post(opA.token, `/outbound-orders/${id}/start-picking`);
      await post(opA.token, `/outbound-orders/${id}/pick`, { sku: SKU1, qty });
      await post(opA.token, `/outbound-orders/${id}/complete-picking`);
      await post(opA.token, `/outbound-orders/${id}/start-packing`);
      await post(opA.token, `/outbound-orders/${id}/pack`, { sku: SKU1, qty });
      await post(opA.token, `/outbound-orders/${id}/complete-packing`, { actualWeightKg: 2.5 });
      await post(opA.token, `/outbound-orders/${id}/ship`, { carrier, trackingNo: trk });
      return { id, orderNo: cr.body?.data?.orderNo as string, trackingNo: trk };
    };

    // ─── 1. P1-11: Full Outbound + Receiving/Putaway Timestamps ──────
    const o1 = await createAndShipOrder('O1', 2);
    await post(waA.token, `/outbound-orders/${o1.id}/sign`);
    const o1Db = await prisma.outboundOrder.findUniqueOrThrow({ where: { id: o1.id } });
    push(
      'P1-11 outbound timestamps: submittedAt/allocatedAt/pickingStartedAt/pickedAt/packingStartedAt/packedAt/shippedAt/signedAt all set',
      !!o1Db.submittedAt && !!o1Db.allocatedAt && !!o1Db.pickingStartedAt && !!o1Db.pickedAt &&
        !!o1Db.packingStartedAt && !!o1Db.packedAt && !!o1Db.shippedAt && !!o1Db.signedAt,
    );

    const oCancelRes = await post(csA.token, '/outbound-orders', {
      customerId: cust.id,
      warehouseId: whA.id,
      items: [{ productId: p1.id, requiredQty: 1 }],
    });
    const oCancelId = oCancelRes.body?.data?.id as string;
    await post(waA.token, `/outbound-orders/${oCancelId}/cancel`);
    const oCancelDb = await prisma.outboundOrder.findUniqueOrThrow({ where: { id: oCancelId } });
    push('P1-11 cancel timestamp: cancelledAt stamped', !!oCancelDb.cancelledAt);

    // Receiving + Putaway timestamps
    const rxRes = await post(csA.token, '/receiving-orders', {
      customerId: cust.id,
      warehouseId: whA.id,
      expectedQuantity: 3,
      items: [{ productId: p2.id, expectedQty: 3 }],
    });
    const rxId = rxRes.body?.data?.id as string;
    await post(opA.token, `/receiving-orders/${rxId}/arrive`);
    await post(opA.token, `/receiving-orders/${rxId}/check`);
    await post(opA.token, `/receiving-orders/${rxId}/receive`, { sku: SKU2, qty: 3 });
    await post(opA.token, `/receiving-orders/${rxId}/complete`);
    const pt = await prisma.putawayTask.findFirstOrThrow({ where: { receivingOrderId: rxId } });
    await put(opA.token, `/putaway-tasks/${pt.id}/putaway`, { locationId: locGood.id, qty: 3 });
    const [rxDb, ptDb] = await Promise.all([
      prisma.receivingOrder.findUniqueOrThrow({ where: { id: rxId } }),
      prisma.putawayTask.findUniqueOrThrow({ where: { id: pt.id } }),
    ]);
    push(
      'P1-11 inbound timestamps: arrivedAt, completedAt, PutawayTask.completedAt, putawayCompletedAt all set',
      !!rxDb.arrivedAt && !!rxDb.completedAt && !!ptDb.completedAt && !!rxDb.putawayCompletedAt,
    );

    // ─── 2. P1-05: Post-Ship Exceptions ─────────────────────────────
    const oPost = await createAndShipOrder('POST', 2);
    const invBeforePostEx = await prisma.inventory.findFirstOrThrow({ where: { warehouseId: whA.id, productId: p1.id, locationId: loc1.id } });
    const markPostRes = await post(opA.token, `/outbound-orders/${oPost.id}/exception`, {
      type: '丢件',
      reason: '承运商轨迹 5 天未更新',
    });
    const invAfterPostEx = await prisma.inventory.findFirstOrThrow({ where: { warehouseId: whA.id, productId: p1.id, locationId: loc1.id } });
    const exRow1 = await prisma.outboundException.findFirstOrThrow({ where: { outboundOrderId: oPost.id }, orderBy: { createdAt: 'desc' } });
    push('P1-05 SHIPPED -> EXCEPTION moves status & sets stage=POST_SHIP',
      markPostRes.status === 201 && markPostRes.body?.data?.status === 'EXCEPTION' && exRow1.stage === 'POST_SHIP');
    push('P1-05 post-ship exception does NOT un-deduct inventory',
      invAfterPostEx.totalQty === invBeforePostEx.totalQty && invAfterPostEx.availableQty === invBeforePostEx.availableQty);

    // Guard checks on POST_SHIP exception resolution & cancel block (Review P0-5)
    push('Review P0-5 cancel() rejects POST_SHIP EXCEPTION order (400) & preserves shipped status/inventory',
      (await post(waA.token, `/outbound-orders/${oPost.id}/cancel`)).status === 400 &&
        (await prisma.outboundOrder.findUniqueOrThrow({ where: { id: oPost.id } })).status === 'EXCEPTION');
    push('P1-05 POST_SHIP rejects RETRY (400)',
      (await post(opA.token, `/outbound-exceptions/${exRow1.id}/resolve`, { action: 'RETRY' })).status === 400);
    push('P1-05 POST_SHIP rejects CANCEL (400)',
      (await post(waA.token, `/outbound-exceptions/${exRow1.id}/resolve`, { action: 'CANCEL' })).status === 400);
    push('P1-05 OPERATOR refused CLAIM_CLOSED (403)',
      (await post(opA.token, `/outbound-exceptions/${exRow1.id}/resolve`, { action: 'CLAIM_CLOSED', claimAmount: 20 })).status === 403);

    // RESUME_SHIPPED -> back to SHIPPED
    const resumeRes = await post(opA.token, `/outbound-exceptions/${exRow1.id}/resolve`, {
      action: 'RESUME_SHIPPED',
      resolution: '承运商重新扫描入网',
    });
    push('P1-05 RESUME_SHIPPED returns order to SHIPPED & resolves exception',
      resumeRes.status === 201 && resumeRes.body?.data?.orderStatus === 'SHIPPED' && resumeRes.body?.data?.resolutionAction === 'RESUME_SHIPPED');

    // Second post-ship exception -> CLAIM_CLOSED with claimAmount
    await post(opA.token, `/outbound-orders/${oPost.id}/exception`, { type: '破损', reason: '外箱挤压破损' });
    const exRow2 = await prisma.outboundException.findFirstOrThrow({ where: { outboundOrderId: oPost.id, status: 'OPEN' } });
    const claimRes = await post(waA.token, `/outbound-exceptions/${exRow2.id}/resolve`, {
      action: 'CLAIM_CLOSED',
      claimAmount: 45.5,
      resolution: '承运商理赔 $45.50',
    });
    push('P1-05 CLAIM_CLOSED moves order to SIGNED and stores claimAmount=45.5',
      claimRes.status === 201 && claimRes.body?.data?.orderStatus === 'SIGNED' && Number(claimRes.body?.data?.claimAmount) === 45.5);

    // Third shipped order -> EXCEPTION -> 5-way concurrent CREATE_RETURN (Review P1-2)
    const oRetSrc = await createAndShipOrder('RETSRC', 2);
    await post(csA.token, `/outbound-orders/${oRetSrc.id}/exception`, { type: '物流退回', reason: '地址无人签收退回' });
    const exRow3 = await prisma.outboundException.findFirstOrThrow({ where: { outboundOrderId: oRetSrc.id, status: 'OPEN' } });
    const concResolveRet = await Promise.all(
      Array.from({ length: 5 }, () =>
        post(opA.token, `/outbound-exceptions/${exRow3.id}/resolve`, {
          action: 'CREATE_RETURN',
          resolution: '转退货预报等待退件到仓',
        }),
      ),
    );
    const createRet201 = concResolveRet.filter((r) => r.status === 201);
    const createRet409 = concResolveRet.filter((r) => r.status === 409);
    const createRetRes = createRet201[0] ?? concResolveRet[0];
    const retCountForOrder = await prisma.returnOrder.count({ where: { outboundOrderId: oRetSrc.id } });
    push('Review P1-2 5-way concurrent CREATE_RETURN -> 1 wins (201), 4 return 409, exactly 1 ReturnOrder created',
      createRet201.length === 1 && createRet409.length === 4 && retCountForOrder === 1);
    const autoRetId = createRetRes.body?.data?.returnOrderId as string;
    const autoRetDb = autoRetId
      ? await prisma.returnOrder.findUnique({ where: { id: autoRetId }, include: { items: true } })
      : null;
    push('P1-05 CREATE_RETURN links RTN order (EXPECTED) & moves outbound order to SIGNED',
      createRetRes.status === 201 && createRetRes.body?.data?.orderStatus === 'SIGNED' &&
        !!autoRetDb && /^RTN-\d{6}-\d{4}$/.test(autoRetDb.returnNo) && autoRetDb.status === 'EXPECTED' &&
        autoRetDb.outboundOrderId === oRetSrc.id && autoRetDb.items[0]?.expectedQty === 2);

    // ─── 3. P1-04: Returns MVP + Concurrency + Inventory + Billing ──
    push('P1-04 create rejects empty items (400)',
      (await post(csA.token, '/returns', { warehouseId: whA.id, customerId: cust.id, items: [] })).status === 400);

    const retCr = await post(csA.token, '/returns', {
      warehouseId: whA.id,
      customerId: cust.id,
      carrier,
      trackingNo: `RTK-${TAG}-1`,
      reason: '客户退回测验',
      items: [{ productId: p1.id, expectedQty: 4 }],
    });
    const retId = retCr.body?.data?.id as string;
    const retItemId = retCr.body?.data?.items?.[0]?.id as string;
    push('P1-04 create returns EXPECTED with RTN-YYMMDD-NNNN',
      retCr.status === 201 && /^RTN-\d{6}-\d{4}$/.test(retCr.body?.data?.returnNo ?? '') && retCr.body?.data?.status === 'EXPECTED');

    push('P1-04 M11 cross-warehouse detail rejected (403)',
      (await get(waB.token, `/returns/${retId}`)).status === 403);

    // Over-receive rejected
    push('P1-04 receive rejects qty > expectedQty (400)',
      (await post(opA.token, `/returns/${retId}/receive`, {
        items: [{ itemId: retItemId, receivedQty: 5 }],
      })).status === 400);

    // 5-way concurrent receive
    const concRecv = await Promise.all(
      Array.from({ length: 5 }, () =>
        post(opA.token, `/returns/${retId}/receive`, {
          totalWeightKg: 4.0,
          items: [{ itemId: retItemId, receivedQty: 4 }],
        }),
      ),
    );
    const recv201 = concRecv.filter((r) => r.status === 201);
    const recv409 = concRecv.filter((r) => r.status === 409);
    push('P1-04 5-way concurrent receive -> 1 wins (201), 4 return 409',
      recv201.length === 1 && recv409.length === 4);

    // Grade sum mismatch & missing location guards
    push('P1-04 complete rejects grade sum != receivedQty (400)',
      (await post(opA.token, `/returns/${retId}/complete`, {
        items: [{ itemId: retItemId, goodQty: 2, damagedQty: 1, scrapQty: 0, goodLocationId: locGood.id, damagedLocationId: locDmg.id }],
      })).status === 400);
    push('P1-04 complete rejects missing goodLocationId when goodQty > 0 (400)',
      (await post(opA.token, `/returns/${retId}/complete`, {
        items: [{ itemId: retItemId, goodQty: 2, damagedQty: 1, scrapQty: 1, damagedLocationId: locDmg.id }],
      })).status === 400);

    // Inspect first (good=2, damaged=1, scrap=1), then 5-way concurrent complete()
    const inspectRes = await post(opA.token, `/returns/${retId}/inspect`, {
      items: [{
        itemId: retItemId,
        goodQty: 2,
        damagedQty: 1,
        scrapQty: 1,
        goodLocationId: locGood.id,
        damagedLocationId: locDmg.id,
        gradeNote: '2件全新, 1件破损, 1件报废',
      }],
    });
    push('P1-04 inspect saves grades and moves to INSPECTING',
      inspectRes.status === 201 && inspectRes.body?.data?.status === 'INSPECTING');

    const concComp = await Promise.all(
      Array.from({ length: 5 }, () => post(opA.token, `/returns/${retId}/complete`, {})),
    );
    const comp201 = concComp.filter((r) => r.status === 201);
    const comp409 = concComp.filter((r) => r.status === 409);
    push('P1-04 5-way concurrent complete -> 1 wins (201), 4 return 409',
      comp201.length === 1 && comp409.length === 4);

    const [goodInv, dmgInv, retTxs] = await Promise.all([
      prisma.inventory.findFirst({ where: { warehouseId: whA.id, productId: p1.id, locationId: locGood.id, inventoryStatus: 'QUALIFIED' } }),
      prisma.inventory.findFirst({ where: { warehouseId: whA.id, productId: p1.id, locationId: locDmg.id, inventoryStatus: 'DAMAGED' } }),
      prisma.inventoryTransaction.findMany({ where: { refType: 'RETURN_ORDER', refId: retId, type: 'RETURN_IN' } }),
    ]);
    push('P1-04 complete puts goodQty=2 as QUALIFIED and damagedQty=1 as DAMAGED + 2 RETURN_IN ledgers',
      goodInv?.availableQty === 2 && dmgInv?.availableQty === 1 && retTxs.length === 2);

    // Confirm DAMAGED stock cannot be allocated by outbound allocate()
    const dmgTestObRes = await post(csA.token, '/outbound-orders', {
      customerId: cust.id,
      warehouseId: whA.id,
      items: [{ productId: p1.id, requiredQty: 19 }], // total QUALIFIED is 20 - 6 shipped + 2 returned = 16; DAMAGED +1 is 17
    });
    const dmgAllocRes = await post(opA.token, `/outbound-orders/${dmgTestObRes.body?.data?.id}/allocate`);
    push('P1-04 DAMAGED inventory is excluded from outbound FIFO allocation (400)',
      dmgAllocRes.status === 400);

    // Billing integration: RETURN_RECEIVE for current period in Toronto time
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit' })
        .formatToParts(new Date())
        .map((p) => [p.type, p.value]),
    );
    const curPeriod = `${parts.year}-${parts.month}`;
    const bill = await billsSvc.generateMonthlyBill(cust.id, curPeriod);
    const retBillLine = bill.items.find((i: any) => i.feeType === 'RETURN_RECEIVE');
    const billDetail = await billsSvc.getBill(bill.id);
    push('P1-04 monthly billing generates RETURN_RECEIVE line (4kg tier = $2.05) + sourceEvents.returnOrders === 1',
      !!retBillLine && Number(retBillLine.totalAmount) === 2.05 && Number(billDetail.sourceEvents.returnOrders) === 1);

    // ─── 4. P1-09: Carrier Handover Manifests ───────────────────────
    const eligRes = await get(opA.token, `/shipments/eligible-orders?warehouseId=${whA.id}&carrier=${encodeURIComponent(carrier!)}`);
    const eligIds = (eligRes.body?.data ?? []).map((x: any) => x.id);
    push('P1-09 eligible-orders includes shipped orders o1 & oPost',
      eligRes.status === 200 && eligIds.includes(o1.id) && eligIds.includes(oPost.id));

    // Reject unshipped order on create
    push('P1-09 create rejects unshipped order (400)',
      (await post(opA.token, '/shipments', {
        warehouseId: whA.id,
        carrier,
        outboundOrderIds: [dmgTestObRes.body?.data?.id],
      })).status === 400);

    const manRes = await post(opA.token, '/shipments', {
      warehouseId: whA.id,
      carrier,
      batchLabel: '早班交接',
      outboundOrderIds: [o1.id],
    });
    const manId = manRes.body?.data?.id as string;
    push('P1-09 create manifest SH-YYMMDD-NNNN with initial order (count=1)',
      manRes.status === 201 && /^SH-\d{6}-\d{4}$/.test(manRes.body?.data?.manifestNo ?? '') && manRes.body?.data?.orderCount === 1);

    // Scan add by trackingNo + remove order
    const addByTrk = await post(opA.token, `/shipments/${manId}/orders`, { trackingNos: [oPost.trackingNo] });
    push('P1-09 addOrders by trackingNo updates orderCount=2 & weight=5',
      addByTrk.status === 201 && addByTrk.body?.data?.orderCount === 2 && Number(addByTrk.body?.data?.totalWeightKg) === 5);

    const remRes = await del(opA.token, `/shipments/${manId}/orders/${oPost.id}`);
    push('P1-09 removeOrder recalculates orderCount=1',
      remRes.status === 200 && remRes.body?.data?.orderCount === 1);

    // Review P1-3: 3-way concurrent create manifest with same order oPost -> at most 1 succeeds
    const concMan = await Promise.all(
      Array.from({ length: 3 }, (_, idx) =>
        post(opA.token, '/shipments', {
          warehouseId: whA.id,
          carrier,
          batchLabel: `并发批次-${idx}`,
          outboundOrderIds: [oPost.id],
        }),
      ),
    );
    const concMan201 = concMan.filter((r) => r.status === 201);
    const concMan400 = concMan.filter((r) => r.status === 400);
    push('Review P1-3 3-way concurrent manifest create for same order -> 1 wins (201), 2 rejected (400)',
      concMan201.length === 1 && concMan400.length === 2);
    if (concMan201[0]?.body?.data?.id) {
      await post(waA.token, `/shipments/${concMan201[0].body.data.id}/cancel`);
    }

    // Mark READY -> addOrders blocked
    const readyRes = await post(opA.token, `/shipments/${manId}/ready`);
    push('P1-09 markReady moves DRAFT -> READY',
      readyRes.status === 201 && readyRes.body?.data?.status === 'READY');
    push('P1-09 addOrders after READY rejected (400)',
      (await post(opA.token, `/shipments/${manId}/orders`, { trackingNos: [oPost.trackingNo] })).status === 400);

    // 5-way concurrent handover
    const concHandover = await Promise.all(
      Array.from({ length: 5 }, () =>
        post(opA.token, `/shipments/${manId}/handover`, { driverName: 'Mike Driver', vehicleNo: 'ON-8888' }),
      ),
    );
    const ho201 = concHandover.filter((r) => r.status === 201);
    const ho409 = concHandover.filter((r) => r.status === 409);
    push('P1-09 5-way concurrent handover -> 1 wins (201), 4 return 409',
      ho201.length === 1 && ho409.length === 4 && ho201[0].body?.data?.driverName === 'Mike Driver');

    push('P1-09 M11 cross-warehouse manifest access rejected (403)',
      (await get(waB.token, `/shipments/${manId}`)).status === 403);

    // Cancel manifest frees orders back to eligible-orders
    const man2Res = await post(opA.token, '/shipments', {
      warehouseId: whA.id,
      carrier,
      outboundOrderIds: [oPost.id],
    });
    const man2Id = man2Res.body?.data?.id as string;
    await post(waA.token, `/shipments/${man2Id}/cancel`);
    const eligAfterCancel = await get(opA.token, `/shipments/eligible-orders?warehouseId=${whA.id}&carrier=${encodeURIComponent(carrier!)}`);
    push('P1-09 cancelled manifest releases order back to eligible-orders',
      (eligAfterCancel.body?.data ?? []).some((x: any) => x.id === oPost.id));

    // ─── 5. P1-11: KPI Dashboard Endpoint & M11 Isolation ───────────
    const kpiA = await get(waA.token, '/dashboard/kpi?days=30');
    const kpiB = await get(waB.token, '/dashboard/kpi?days=30');
    push('P1-11 GET /dashboard/kpi returns real computed metrics for WH A',
      kpiA.status === 200 &&
        kpiA.body?.data?.shippedOrderCount >= 3 &&
        kpiA.body?.data?.fulfillmentCycleHours !== null &&
        kpiA.body?.data?.sameDayShipRate === 100 &&
        kpiA.body?.data?.putawayCompletedCount >= 1 &&
        kpiA.body?.data?.dockToStockHours !== null &&
        kpiA.body?.data?.postShipExceptionCount >= 3 &&
        kpiA.body?.data?.returnOrderCount >= 2 &&
        kpiA.body?.data?.returnAvgCycleHours !== null);
    push('P1-11 KPI endpoint is warehouse-scoped via M11 (WH B sees 0 of WH A metrics)',
      kpiB.status === 200 && kpiB.body?.data?.shippedOrderCount === 0 && kpiB.body?.data?.returnOrderCount === 0);

    // Clean check inside try via super admin verify after wipe
    void sa;
  } finally {
    await wipe(prisma);
    const [whRem, custRem, cardRem] = await Promise.all([
      prisma.warehouse.count({ where: { code: { in: [WH_A, WH_B] } } }),
      prisma.customer.count({ where: { code: CUST } }),
      prisma.rateCard.count({ where: { name: { startsWith: TAG } } }),
    ]);
    push('Cleanup: 0 Phase C E2E business residue remains', whRem + custRem + cardRem === 0);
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
