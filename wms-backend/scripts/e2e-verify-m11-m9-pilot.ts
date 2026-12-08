import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';
import { BillsService } from '../src/bills/bills.service';
import { RateCardsService } from '../src/rate-cards/rate-cards.service';

// E2E verification for:
//   Epic 1 (Tax Engine): CA BC/MB/SK 3PL PST-exempt (5% GST only), ON 13% HST,
//                        AU 10% domestic GST vs CA->AU 0% EXPORT,
//                        NZ 15% domestic GST vs CA->NZ 0% EXPORT.
//   Epic 2 (M11 Multi-WH): OPERATOR/WAREHOUSE_ADMIN/branch CS+FINANCE strict scoping
//                        (lists, creates, by-id mutations/reads return 403),
//                        unassigned OPERATOR sentinel (empty lists + 403 writes),
//                        HQ FINANCE/CS cross-warehouse visibility & consolidated billing,
//                        User.customerId column reserved & nullable.
//   Epic 3 (M9 Pilot Prep): GET /warehouses returns strictly the 8 real warehouses.

const TAG = 'M11-PILOT-E2E';
const DOMAIN = 'm11-pilot-e2e.invalid';
const WH_CODES = ['WH-M11-CA', 'WH-M11-VAN', 'WH-M11-AU', 'WH-M11-NZ'] as const;
const EXPECTED_REAL_WAREHOUSES = [
  'AUMEL4',
  'AUSYN1',
  'AUSYN3',
  'CAVAN1',
  'CAVAN3',
  'CAYYZ2',
  'CAYYZ7',
  'NZAKL1',
];

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

async function wipe(prisma: PrismaService) {
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `@${DOMAIN}` } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);

  const whs = await prisma.warehouse.findMany({
    where: { code: { in: [...WH_CODES] } },
    select: { id: true },
  });
  const whIds = whs.map((w) => w.id);

  const custs = await prisma.customer.findMany({
    where: { code: { startsWith: `${TAG}-CUST` } },
    select: { id: true },
  });
  const custIds = custs.map((c) => c.id);

  const prods = await prisma.product.findMany({
    where: { sku: { startsWith: `${TAG}-SKU` } },
    select: { id: true },
  });
  const prodIds = prods.map((p) => p.id);

  const locs = whIds.length
    ? await prisma.location.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const locIds = locs.map((l) => l.id);

  const rxs = whIds.length
    ? await prisma.receivingOrder.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const rxIds = rxs.map((r) => r.id);

  const obs = custIds.length
    ? await prisma.outboundOrder.findMany({ where: { customerId: { in: custIds } }, select: { id: true } })
    : [];
  const obIds = obs.map((o) => o.id);

  const trs = custIds.length
    ? await prisma.transitOrder.findMany({ where: { customerId: { in: custIds } }, select: { id: true } })
    : [];
  const trIds = trs.map((t) => t.id);

  const waves = whIds.length
    ? await prisma.wave.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const waveIds = waves.map((w) => w.id);

  const bills = custIds.length
    ? await prisma.customerBill.findMany({ where: { customerId: { in: custIds } }, select: { id: true } })
    : [];
  const billIds = bills.map((b) => b.id);

  const excs = whIds.length
    ? await prisma.exceptionCase.findMany({ where: { warehouseId: { in: whIds } }, select: { id: true } })
    : [];
  const excIds = excs.map((e) => e.id);

  const boxes = trIds.length || obIds.length
    ? await prisma.box.findMany({
        where: {
          OR: [
            ...(trIds.length ? [{ transitOrderId: { in: trIds } }] : []),
            ...(obIds.length ? [{ outboundOrderId: { in: obIds } }] : []),
          ],
        },
        select: { id: true },
      })
    : [];
  const boxIds = boxes.map((b) => b.id);

  const allEntityIds = [
    ...userIds, ...whIds, ...custIds, ...prodIds, ...locIds,
    ...rxIds, ...obIds, ...trIds, ...waveIds, ...billIds, ...excIds, ...boxIds,
  ];
  await prisma.operationLog.deleteMany({
    where: {
      OR: [
        ...(userIds.length ? [{ operatorId: { in: userIds } }] : []),
        ...(allEntityIds.length ? [{ entityId: { in: allEntityIds } }] : []),
        { description: { contains: TAG } },
      ],
    },
  });

  if (boxIds.length) await prisma.box.deleteMany({ where: { id: { in: boxIds } } });
  if (excIds.length) await prisma.exceptionCase.deleteMany({ where: { id: { in: excIds } } });
  if (billIds.length) await prisma.customerBill.deleteMany({ where: { id: { in: billIds } } });
  if (custIds.length) await prisma.customerTransaction.deleteMany({ where: { customerId: { in: custIds } } });
  if (obIds.length || waveIds.length) {
    await prisma.waveOrder.deleteMany({
      where: {
        OR: [
          ...(obIds.length ? [{ outboundOrderId: { in: obIds } }] : []),
          ...(waveIds.length ? [{ waveId: { in: waveIds } }] : []),
        ],
      },
    });
  }
  if (waveIds.length) await prisma.wave.deleteMany({ where: { id: { in: waveIds } } });
  if (obIds.length) await prisma.outboundOrder.deleteMany({ where: { id: { in: obIds } } });
  if (trIds.length) await prisma.transitOrder.deleteMany({ where: { id: { in: trIds } } });
  if (rxIds.length) {
    await prisma.putawayTask.deleteMany({ where: { receivingOrderId: { in: rxIds } } });
    await prisma.receivingItem.deleteMany({ where: { receivingOrderId: { in: rxIds } } });
    await prisma.receivingOrder.deleteMany({ where: { id: { in: rxIds } } });
  }
  if (whIds.length || custIds.length || prodIds.length) {
    await prisma.inventoryTransaction.deleteMany({
      where: {
        OR: [
          ...(whIds.length ? [{ warehouseId: { in: whIds } }] : []),
          ...(custIds.length ? [{ customerId: { in: custIds } }] : []),
          ...(prodIds.length ? [{ productId: { in: prodIds } }] : []),
        ],
      },
    });
  }
  if (whIds.length) await prisma.inventory.deleteMany({ where: { warehouseId: { in: whIds } } });
  if (locIds.length) await prisma.location.deleteMany({ where: { id: { in: locIds } } });
  if (prodIds.length) await prisma.product.deleteMany({ where: { id: { in: prodIds } } });
  const cards = await prisma.rateCard.findMany({ where: { name: { startsWith: TAG } }, select: { id: true } });
  if (cards.length) {
    await prisma.rateCard.deleteMany({ where: { id: { in: cards.map((c) => c.id) } } });
  }
  if (custIds.length) await prisma.customer.deleteMany({ where: { id: { in: custIds } } });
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
  const billsSvc = app.get(BillsService);
  const rcSvc = app.get(RateCardsService);
  const server = app.getHttpServer();

  await wipe(prisma);

  const checks: Array<[string, boolean, string?]> = [];
  const push = (name: string, ok: boolean, detail?: string) => checks.push([name, ok, detail]);

  const get = (t: string, u: string) => request(server).get(`/api/v1${u}`).set('Authorization', `Bearer ${t}`);
  const post = (t: string, u: string, b?: any) =>
    request(server).post(`/api/v1${u}`).set('Authorization', `Bearer ${t}`).send(b ?? {});
  const put = (t: string, u: string, b?: any) =>
    request(server).put(`/api/v1${u}`).set('Authorization', `Bearer ${t}`).send(b ?? {});
  const del = (t: string, u: string) => request(server).delete(`/api/v1${u}`).set('Authorization', `Bearer ${t}`);

  try {
    const realAdmin = await prisma.user.findFirstOrThrow({ where: { role: 'SUPER_ADMIN', isActive: true } });
    const adminActor = { sub: realAdmin.id, email: realAdmin.email, role: 'SUPER_ADMIN' as const, warehouseId: null };

    const mkUser = async (
      prefix: string,
      role: 'SUPER_ADMIN' | 'WAREHOUSE_ADMIN' | 'OPERATOR' | 'CUSTOMER_SERVICE' | 'FINANCE',
      warehouseId: string | null = null,
    ) => {
      const email = `${prefix}@${DOMAIN}`;
      const res = await usersSvc.create(
        { email, name: `${TAG} ${prefix}`, role, warehouseId },
        adminActor,
      );
      const loginRes = await request(server)
        .post('/api/v1/auth/login')
        .send({ email, password: res.tempPassword });
      return {
        id: res.user.id,
        email,
        token: loginRes.body?.data?.accessToken as string,
      };
    };

    const sa = await mkUser('sa', 'SUPER_ADMIN', null);

    // ─── Section 1: Epic 3 Real Warehouse Catalog (M9 Pilot Prep) ──────
    const realWhRes = await get(sa.token, '/warehouses');
    const realCodes = ((realWhRes.body?.data ?? []) as Array<{ code: string }>).map((w) => w.code).sort();
    push(
      'Epic 3: GET /warehouses lists strictly the 8 real warehouses',
      realWhRes.status === 200 && JSON.stringify(realCodes) === JSON.stringify(EXPECTED_REAL_WAREHOUSES),
      `got ${JSON.stringify(realCodes)}`,
    );

    // ─── Seed temporary warehouses & fixtures for Epic 1 + Epic 2 ──────
    const whCA = await prisma.warehouse.create({
      data: { code: 'WH-M11-CA', name: `${TAG} Canada East WH`, address: 'CA/ON/Toronto//1 Bay St///M5J2N8', timezone: 'America/Toronto', isActive: true },
    });
    const whVan = await prisma.warehouse.create({
      data: { code: 'WH-M11-VAN', name: `${TAG} Canada West WH`, address: 'CA/BC/Vancouver//1 Georgia St///V6C1A1', timezone: 'America/Vancouver', isActive: true },
    });
    const whAU = await prisma.warehouse.create({
      data: { code: 'WH-M11-AU', name: `${TAG} Australia WH`, address: 'AU/VIC/Melbourne//1 Collins St///3000', timezone: 'Australia/Melbourne', isActive: true },
    });
    const whNZ = await prisma.warehouse.create({
      data: { code: 'WH-M11-NZ', name: `${TAG} New Zealand WH`, address: 'NZ/AKL/Auckland//1 Queen St///1010', timezone: 'Pacific/Auckland', isActive: true },
    });

    const cust = await prisma.customer.create({
      data: { code: `${TAG}-CUST-1`, name: `${TAG} Customer`, balance: 0 },
    });
    const prod = await prisma.product.create({
      data: { sku: `${TAG}-SKU-1`, name: `${TAG} Widget`, customerId: cust.id },
    });

    // ─── Section 2: Epic 1 Tax Engine (CA no-PST + AU/NZ domestic vs export) ──
    const past = new Date(Date.UTC(2024, 0, 1)).toISOString();
    const rcHandle = await rcSvc.create({
      name: `${TAG} Handling $10`,
      type: 'FULFILLMENT',
      effectiveAt: past,
      items: [{ itemCode: 'OUTBOUND_HANDLING', tierBasis: 'WEIGHT_KG', rangeStart: 0, chargeUnit: 'PER_ORDER', unitPrice: 10 }],
    });
    await rcSvc.activate(rcHandle.id);
    await rcSvc.assign({ customerId: cust.id, rateCardId: rcHandle.id, priority: 10 });

    const mkTaxOrder = (no: string, warehouseId: string, shippedAt: Date, country: string, province: string | null) =>
      prisma.outboundOrder.create({
        data: {
          orderNo: `${TAG}-TAX-${no}`,
          customerId: cust.id,
          warehouseId,
          status: 'SHIPPED',
          shippedAt,
          packageActualWeight: 2,
          recipientCountry: country,
          recipientProvince: province,
        },
      });

    const taxAmt = (b: any, feeType: string) => Number(b.items.find((i: any) => i.feeType === feeType)?.totalAmount ?? 0);
    const taxSum = (b: any) => r2(b.items.filter((i: any) => i.kind === 'TAX').reduce((s: number, i: any) => s + Number(i.totalAmount), 0));

    // Month 1 (2026-01): CA domestic BC / MB / SK / ON (base = $10 each)
    await mkTaxOrder('CA-BC', whCA.id, new Date(Date.UTC(2026, 0, 10)), 'CA', 'BC');
    await mkTaxOrder('CA-MB', whCA.id, new Date(Date.UTC(2026, 0, 11)), 'CA', 'MB');
    await mkTaxOrder('CA-SK', whCA.id, new Date(Date.UTC(2026, 0, 12)), 'CA', 'SK');
    await mkTaxOrder('CA-ON', whCA.id, new Date(Date.UTC(2026, 0, 13)), 'CA', 'ON');
    const billCa: any = await billsSvc.generateMonthlyBill(cust.id, '2026-01');
    push('Epic 1: CA BC 5% GST only (no PST_BC)', taxAmt(billCa, 'GST_BC') === 0.5 && taxAmt(billCa, 'PST_BC') === 0);
    push('Epic 1: CA MB 5% GST only (no PST_MB)', taxAmt(billCa, 'GST_MB') === 0.5 && taxAmt(billCa, 'PST_MB') === 0);
    push('Epic 1: CA SK 5% GST only (no PST_SK)', taxAmt(billCa, 'GST_SK') === 0.5 && taxAmt(billCa, 'PST_SK') === 0);
    push('Epic 1: CA ON 13% HST', taxAmt(billCa, 'HST_ON') === 1.3);

    // Month 2 (2026-02): AU domestic (AU WH -> AU dest) => 10% GST_AU ($1.00)
    await mkTaxOrder('AU-DOM', whAU.id, new Date(Date.UTC(2026, 1, 10)), 'AU', 'VIC');
    const billAuDom: any = await billsSvc.generateMonthlyBill(cust.id, '2026-02');
    push('Epic 1: AU domestic (AU->AU) applies 10% GST_AU', taxAmt(billAuDom, 'GST_AU') === 1.0 && taxSum(billAuDom) === 1.0);

    // Month 3 (2026-03): CA->AU export => 0% EXPORT (NOT 10% AU GST)
    await mkTaxOrder('AU-EXP', whCA.id, new Date(Date.UTC(2026, 2, 10)), 'AU', 'NSW');
    const billAuExp: any = await billsSvc.generateMonthlyBill(cust.id, '2026-03');
    push('Epic 1: Export (CA->AU) is 0% zero-rated', taxAmt(billAuExp, 'GST_AU') === 0 && taxSum(billAuExp) === 0);

    // Month 4 (2026-04): NZ domestic (NZ WH -> NZ dest) => 15% GST_NZ ($1.50)
    await mkTaxOrder('NZ-DOM', whNZ.id, new Date(Date.UTC(2026, 3, 10)), 'NZ', 'AKL');
    const billNzDom: any = await billsSvc.generateMonthlyBill(cust.id, '2026-04');
    push('Epic 1: NZ domestic (NZ->NZ) applies 15% GST_NZ', taxAmt(billNzDom, 'GST_NZ') === 1.5 && taxSum(billNzDom) === 1.5);

    // Month 5 (2026-05): CA->NZ export => 0% EXPORT (NOT 15% NZ GST)
    await mkTaxOrder('NZ-EXP', whCA.id, new Date(Date.UTC(2026, 4, 10)), 'NZ', 'AKL');
    const billNzExp: any = await billsSvc.generateMonthlyBill(cust.id, '2026-05');
    push('Epic 1: Export (CA->NZ) is 0% zero-rated', taxAmt(billNzExp, 'GST_NZ') === 0 && taxSum(billNzExp) === 0);

    // ─── Section 3: Epic 2 M11 Multi-Warehouse Isolation + User.customerId ─
    const opA = await mkUser('op-a', 'OPERATOR', whCA.id);
    const waA = await mkUser('wa-a', 'WAREHOUSE_ADMIN', whCA.id);
    const opNone = await mkUser('op-none', 'OPERATOR', null);
    const finHQ = await mkUser('fin-hq', 'FINANCE', null);
    const finBranch = await mkUser('fin-branch', 'FINANCE', whCA.id);
    const csHQ = await mkUser('cs-hq', 'CUSTOMER_SERVICE', null);
    const csBranch = await mkUser('cs-branch', 'CUSTOMER_SERVICE', whCA.id);

    // Locations & inventory in whCA and whAU
    const locA = await prisma.location.create({
      data: { warehouseId: whCA.id, code: `${TAG}-LOC-CA`, zone: 'A', row: '01', col: 1, floor: 1, status: 'OCCUPIED' },
    });
    const locB = await prisma.location.create({
      data: { warehouseId: whAU.id, code: `${TAG}-LOC-AU`, zone: 'A', row: '01', col: 1, floor: 1, status: 'OCCUPIED' },
    });
    const invA = await prisma.inventory.create({
      data: { warehouseId: whCA.id, customerId: cust.id, productId: prod.id, locationId: locA.id, availableQty: 20, frozenQty: 0, totalQty: 20 },
    });
    const invB = await prisma.inventory.create({
      data: { warehouseId: whAU.id, customerId: cust.id, productId: prod.id, locationId: locB.id, availableQty: 20, frozenQty: 0, totalQty: 20 },
    });

    const rxA = await prisma.receivingOrder.create({
      data: { receivingNo: `${TAG}-RX-CA`, customerId: cust.id, warehouseId: whCA.id, status: 'PENDING' },
    });
    const rxB = await prisma.receivingOrder.create({
      data: { receivingNo: `${TAG}-RX-AU`, customerId: cust.id, warehouseId: whAU.id, status: 'PENDING' },
    });
    const ptA = await prisma.putawayTask.create({
      data: { taskNo: `${TAG}-PT-CA`, receivingOrderId: rxA.id, warehouseId: whCA.id, productId: prod.id, qty: 1, status: 'PENDING' },
    });
    const ptB = await prisma.putawayTask.create({
      data: { taskNo: `${TAG}-PT-AU`, receivingOrderId: rxB.id, warehouseId: whAU.id, productId: prod.id, qty: 1, status: 'PENDING' },
    });

    const obA = await prisma.outboundOrder.create({
      data: {
        orderNo: `${TAG}-OB-CA`,
        customerId: cust.id,
        warehouseId: whCA.id,
        status: 'SHIPPED',
        shippedAt: new Date(Date.UTC(2026, 6, 5)),
        packageActualWeight: 2,
        recipientCountry: 'CA',
        recipientProvince: 'ON',
      },
    });
    const obB = await prisma.outboundOrder.create({
      data: {
        orderNo: `${TAG}-OB-AU`,
        customerId: cust.id,
        warehouseId: whAU.id,
        status: 'SHIPPED',
        shippedAt: new Date(Date.UTC(2026, 6, 6)),
        packageActualWeight: 2,
        recipientCountry: 'AU',
        recipientProvince: 'VIC',
      },
    });
    const waveA = await prisma.wave.create({ data: { waveNo: `${TAG}-WV-CA`, warehouseId: whCA.id, status: 'PENDING', orderCount: 0 } });
    const waveB = await prisma.wave.create({ data: { waveNo: `${TAG}-WV-AU`, warehouseId: whAU.id, status: 'PENDING', orderCount: 0 } });
    const trA = await prisma.transitOrder.create({ data: { orderNo: `${TAG}-TR-CA`, customerId: cust.id, warehouseId: whCA.id, status: 'PENDING' } });
    const trB = await prisma.transitOrder.create({ data: { orderNo: `${TAG}-TR-AU`, customerId: cust.id, warehouseId: whAU.id, status: 'PENDING' } });
    const boxA = await prisma.box.create({ data: { boxNo: `${TAG}-BX-CA`, transitOrderId: trA.id, status: 'PENDING' } });
    const boxB = await prisma.box.create({ data: { boxNo: `${TAG}-BX-AU`, transitOrderId: trB.id, status: 'PENDING' } });
    const excA = await prisma.exceptionCase.create({
      data: { caseNo: `${TAG}-EX-CA`, entityType: 'INVENTORY', entityId: invA.id, type: 'OTHER', title: `${TAG} CA`, warehouseId: whCA.id },
    });
    const excB = await prisma.exceptionCase.create({
      data: { caseNo: `${TAG}-EX-AU`, entityType: 'INVENTORY', entityId: invB.id, type: 'OTHER', title: `${TAG} AU`, warehouseId: whAU.id },
    });

    // 3a. Warehouses dropdown scoping
    const whOpA = await get(opA.token, '/warehouses');
    const whBranchFin = await get(finBranch.token, '/warehouses');
    const whBranchCs = await get(csBranch.token, '/warehouses');
    const whHqFin = await get(finHQ.token, '/warehouses');
    const whNone = await get(opNone.token, '/warehouses');
    const idsOf = (r: any) => ((r.body?.data ?? []) as Array<{ id: string }>).map((x) => x.id);
    push(
      'M11: OPERATOR/branch CS/branch FINANCE see only assigned warehouse',
      idsOf(whOpA).length === 1 && idsOf(whOpA)[0] === whCA.id
        && idsOf(whBranchFin).length === 1 && idsOf(whBranchFin)[0] === whCA.id
        && idsOf(whBranchCs).length === 1 && idsOf(whBranchCs)[0] === whCA.id,
    );
    push('M11: unassigned OPERATOR sees 0 warehouses', whNone.status === 200 && idsOf(whNone).length === 0);
    push('M11: HQ FINANCE sees both CA and AU warehouses', idsOf(whHqFin).includes(whCA.id) && idsOf(whHqFin).includes(whAU.id));

    // 3b. Read scoping & cross-warehouse 403 across all operational modules for opA / waA
    const invList = await get(opA.token, '/inventory?pageSize=50');
    const invIds = idsOf(invList);
    push('M11: inventory list excludes other warehouse', invIds.includes(invA.id) && !invIds.includes(invB.id));
    push('P0-06: OPERATOR blocked from inventory adjust on own warehouse (403)',
      (await post(opA.token, '/inventory/adjust', { inventoryId: invA.id, deltaQty: 1, reasonCode: 'OTHER' })).status === 403);
    push('M11: WAREHOUSE_ADMIN inventory adjust on other warehouse returns 403',
      (await post(waA.token, '/inventory/adjust', { inventoryId: invB.id, deltaQty: 1, reasonCode: 'OTHER', reason: 'cross-wh' })).status === 403);

    const locList = await get(opA.token, '/locations?pageSize=50');
    const locListIds = idsOf(locList);
    push('M11: locations list excludes other warehouse', locListIds.includes(locA.id) && !locListIds.includes(locB.id));
    push('A5: create location without full coords returns 400',
      (await post(waA.token, '/locations', { code: `${TAG}-LOC-BAD`, warehouseId: whCA.id, row: '09', col: 9 })).status === 400);
    push('M11: create location in other warehouse returns 403',
      (await post(waA.token, '/locations', { code: `${TAG}-LOC-X`, warehouseId: whAU.id, zone: 'A', row: '09', col: 9, floor: 1 })).status === 403);
    push('M11: update location in other warehouse returns 403',
      (await put(waA.token, `/locations/${locB.id}`, { status: 'RESERVED' })).status === 403);
    push('M11: delete location in other warehouse returns 403',
      (await del(waA.token, `/locations/${locB.id}`)).status === 403);

    const ptList = await get(opA.token, '/putaway-tasks?pageSize=50');
    push('M11: putaway tasks exclude other warehouse', idsOf(ptList).includes(ptA.id) && !idsOf(ptList).includes(ptB.id));
    push('M11: putaway on other warehouse returns 403',
      (await put(opA.token, `/putaway-tasks/${ptB.id}/putaway`, { locationId: locB.id, qty: 1 })).status === 403);

    const rxList = await get(opA.token, '/receiving-orders?pageSize=50');
    push('M11: receiving list excludes other warehouse', idsOf(rxList).includes(rxA.id) && !idsOf(rxList).includes(rxB.id));
    push('M11: receiving detail of other warehouse returns 403', (await get(opA.token, `/receiving-orders/${rxB.id}`)).status === 403);
    push('M11: create receiving in other warehouse returns 403',
      (await post(opA.token, '/receiving-orders', { customerId: cust.id, warehouseId: whAU.id, items: [{ productId: prod.id, expectedQty: 1 }] })).status === 403);

    const obList = await get(opA.token, '/outbound-orders?pageSize=50');
    push('M11: outbound list excludes other warehouse', idsOf(obList).includes(obA.id) && !idsOf(obList).includes(obB.id));
    push('M11: outbound detail of other warehouse returns 403', (await get(opA.token, `/outbound-orders/${obB.id}`)).status === 403);
    push('M11: create outbound in other warehouse returns 403',
      (await post(opA.token, '/outbound-orders', { customerId: cust.id, warehouseId: whAU.id, items: [{ productId: prod.id, requiredQty: 1 }] })).status === 403);

    const waveList = await get(opA.token, '/waves?pageSize=50');
    push('M11: wave list excludes other warehouse', idsOf(waveList).includes(waveA.id) && !idsOf(waveList).includes(waveB.id));
    push('M11: wave detail of other warehouse returns 403', (await get(opA.token, `/waves/${waveB.id}`)).status === 403);
    push('M11: create wave in other warehouse returns 403',
      (await post(opA.token, '/waves', { warehouseId: whAU.id, orderIds: [obB.id], strategy: 'PICK_AND_PASS' })).status === 403);

    const trList = await get(opA.token, '/transit-orders?pageSize=50');
    push('M11: transit list excludes other warehouse', idsOf(trList).includes(trA.id) && !idsOf(trList).includes(trB.id));
    push('M11: transit detail of other warehouse returns 403', (await get(opA.token, `/transit-orders/${trB.id}`)).status === 403);
    push('M11: create transit in other warehouse returns 403',
      (await post(opA.token, '/transit-orders', { customerId: cust.id, warehouseId: whAU.id, items: [{ productId: prod.id, expectedQty: 1 }] })).status === 403);

    const boxList = await get(opA.token, '/boxes?pageSize=50');
    push('M11: boxes list excludes other warehouse', idsOf(boxList).includes(boxA.id) && !idsOf(boxList).includes(boxB.id));
    push('M11: measure box of other warehouse returns 403',
      (await put(opA.token, `/boxes/${boxB.boxNo}/measure`, { length: 10, width: 10, height: 10, actualWeight: 1 })).status === 403);

    const excList = await get(opA.token, '/exceptions?pageSize=50');
    push('M11: exception list excludes other warehouse', idsOf(excList).includes(excA.id) && !idsOf(excList).includes(excB.id));
    push('M11: exception detail of other warehouse returns 403', (await get(opA.token, `/exceptions/${excB.id}`)).status === 403);

    // 3c. Unassigned OPERATOR sentinel checks
    const noneOb = await get(opNone.token, '/outbound-orders?pageSize=50');
    const noneInv = await get(opNone.token, '/inventory?pageSize=50');
    push('M11: unassigned OPERATOR lists return 0 rows', idsOf(noneOb).length === 0 && idsOf(noneInv).length === 0);
    push('M11: unassigned OPERATOR detail/create rejected (403)',
      (await get(opNone.token, `/outbound-orders/${obA.id}`)).status === 403
      && (await post(opNone.token, '/outbound-orders', { customerId: cust.id, warehouseId: whCA.id, items: [{ productId: prod.id, requiredQty: 1 }] })).status === 403);

    // 3d. HQ CS & HQ FINANCE cross-warehouse consolidated access
    const csHqOb = await get(csHQ.token, '/outbound-orders?pageSize=50');
    const csBrOb = await get(csBranch.token, '/outbound-orders?pageSize=50');
    push('M11: HQ CS sees both warehouses; branch CS sees only CA',
      idsOf(csHqOb).includes(obA.id) && idsOf(csHqOb).includes(obB.id)
      && idsOf(csBrOb).includes(obA.id) && !idsOf(csBrOb).includes(obB.id));

    const consolBill = await post(finHQ.token, '/bills/generate', { customerId: cust.id, period: '2026-07' });
    const consolData = consolBill.body?.data;
    const consolItems: any[] = consolData?.items ?? [];
    const handlingLine = consolItems.find((i: any) => i.feeType === 'OUTBOUND_HANDLING');
    const consolAmount = Number(consolData?.amount ?? 0);
    push(
      'M11: HQ FINANCE generates consolidated cross-warehouse bill (CA+AU = 2 orders)',
      consolBill.status === 201
        && Number(handlingLine?.qty) === 2
        && Number(handlingLine?.totalAmount) === 20
        && taxAmt(consolData, 'HST_ON') === 1.3
        && taxAmt(consolData, 'GST_AU') === 1.0
        && consolAmount === 22.3,
      `status=${consolBill.status}, qty=${handlingLine?.qty}, handling=${handlingLine?.totalAmount}, amount=${consolAmount}`,
    );

    // 3e. Dashboard 200 for scoped operator
    const dashStats = await get(opA.token, '/dashboard/stats');
    push('M11: scoped OPERATOR dashboard/stats returns 200', dashStats.status === 200);

    // 3f. User.customerId reserved & nullable in Prisma
    const saRow = await prisma.user.findUniqueOrThrow({ where: { id: sa.id }, select: { id: true, customerId: true } });
    push('M11: User.customerId column reserved & nullable', saRow.customerId === null);

    // ─── Section 4: P0-10 Per-Warehouse Timezone Billing Periods ───────
    const custTz = await prisma.customer.create({
      data: { code: `${TAG}-CUST-TZ`, name: `${TAG} Timezone Customer`, balance: 0 },
    });
    await rcSvc.assign({ customerId: custTz.id, rateCardId: rcHandle.id, priority: 10 });
    await mkTaxOrder('TZ-YYZ', whCA.id, new Date('2026-08-01T03:30:00Z'), 'CA', 'ON')
      .then((o) => prisma.outboundOrder.update({ where: { id: o.id }, data: { customerId: custTz.id } }));
    await mkTaxOrder('TZ-YVR', whVan.id, new Date('2026-08-01T06:30:00Z'), 'CA', 'BC')
      .then((o) => prisma.outboundOrder.update({ where: { id: o.id }, data: { customerId: custTz.id } }));
    await mkTaxOrder('TZ-AKL', whNZ.id, new Date('2026-07-31T12:30:00Z'), 'NZ', 'AKL')
      .then((o) => prisma.outboundOrder.update({ where: { id: o.id }, data: { customerId: custTz.id } }));

    const tzJulRes = await post(finHQ.token, '/bills/generate', { customerId: custTz.id, period: '2026-07' });
    const tzAugRes = await post(finHQ.token, '/bills/generate', { customerId: custTz.id, period: '2026-08' });
    const tzJulGet = await get(finHQ.token, `/bills/${tzJulRes.body?.data?.id}`);
    const tzAugGet = await get(finHQ.token, `/bills/${tzAugRes.body?.data?.id}`);
    const julQty = Number(tzJulRes.body?.data?.items?.find((i: any) => i.feeType === 'OUTBOUND_HANDLING')?.qty ?? 0);
    const augQty = Number(tzAugRes.body?.data?.items?.find((i: any) => i.feeType === 'OUTBOUND_HANDLING')?.qty ?? 0);
    push(
      'P0-10: 2026-07 includes Toronto + Vancouver 23:30 local (qty=2), excludes Auckland',
      tzJulRes.status === 201 && julQty === 2 && tzJulGet.body?.data?.sourceEvents?.outboundOrders === 2,
      `qty=${julQty}, sourceEvents=${tzJulGet.body?.data?.sourceEvents?.outboundOrders}`,
    );
    push(
      'P0-10: 2026-08 includes Auckland 00:30 local (qty=1), excludes CA',
      tzAugRes.status === 201 && augQty === 1 && tzAugGet.body?.data?.sourceEvents?.outboundOrders === 1,
      `qty=${augQty}, sourceEvents=${tzAugGet.body?.data?.sourceEvents?.outboundOrders}`,
    );
  } finally {
    await wipe(prisma);
    await app.close();
  }

  let passed = 0;
  for (const [name, ok, detail] of checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${detail ? ` (${detail})` : ''}`);
    if (ok) passed++;
  }
  console.log(`\nSummary: ${passed}/${checks.length} passed.`);
  process.exit(passed === checks.length ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
