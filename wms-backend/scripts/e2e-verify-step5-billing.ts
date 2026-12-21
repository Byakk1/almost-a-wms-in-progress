import 'reflect-metadata';
import 'dotenv/config';
import { deleteInventoryTransactionsForTest } from './_test-db-guard';
import { PrismaService } from '../src/prisma/prisma.service';
import { OperationLogService } from '../src/common/operation-log.service';
import { InventoryTransactionService } from '../src/common/inventory-transaction.service';
import { RateCardsService } from '../src/rate-cards/rate-cards.service';
import { BillsService } from '../src/bills/bills.service';
import { ReceivingOrdersService } from '../src/receiving-orders/receiving-orders.service';
import { PutawayTasksService } from '../src/putaway-tasks/putaway-tasks.service';
import { PutawayRulesService } from '../src/putaway-rules/putaway-rules.service';

// E2E verification for Step 5 decisions (Q1, Q3, Q4-A, Q4-B, Q4-C):
//   · Q1: Warehouse -> SHIPPING_ORIGIN_MAP ('CA/ON' -> '多伦多', 'CA/BC' -> '温哥华') on multi-origin shipping card (0 '' zones)
//   · Q3: Multi-box outbound order prices each box independently on freight tier (10+10=20, not 35), handling qty=1
//   · Q4-A: Receiving complete() stamps completedAt; putaway() advances receipt PUTAWAY_PENDING -> PUTAWAY_PARTIAL -> PUTAWAY_COMPLETED;
//           billing uses completedAt rather than mutable updatedAt
//   · Q4-B: Receiving storageType='FBA' bills FBA_INBOUND_HANDLING instead of INBOUND_HANDLING
//   · Q4-C: BILLING_TIMEZONE=America/Toronto puts 2026-07-01T02:00:00Z into 2026-06, not 2026-07

const TAG = 'STEP5-E2E';
const CUST = `CUST-${TAG}`;
const WH_ON = `WH-${TAG}-ON`;
const WH_BC = `WH-${TAG}-BC`;
const CARRIER = `EXP-${TAG}`;

async function wipe(prisma: PrismaService, custId: string, whIds: string[]) {
  const bills = await prisma.customerBill.findMany({ where: { customerId: custId }, select: { id: true } });
  const obOrders = await prisma.outboundOrder.findMany({ where: { customerId: custId }, select: { id: true } });
  const rxOrders = await prisma.receivingOrder.findMany({ where: { customerId: custId }, select: { id: true } });
  const ptTasks = await prisma.putawayTask.findMany({ where: { receivingOrderId: { in: rxOrders.map((r) => r.id) } }, select: { id: true } });
  const boxes = await prisma.box.findMany({ where: { outboundOrderId: { in: obOrders.map((o) => o.id) } }, select: { id: true } });
  const cards = await prisma.rateCard.findMany({ where: { name: { startsWith: TAG } }, select: { id: true } });
  const invs = await prisma.inventory.findMany({ where: { customerId: custId }, select: { id: true } });

  const entityIds = [
    custId,
    ...bills.map((b) => b.id),
    ...obOrders.map((o) => o.id),
    ...rxOrders.map((r) => r.id),
    ...ptTasks.map((t) => t.id),
    ...boxes.map((b) => b.id),
    ...cards.map((c) => c.id),
    ...invs.map((i) => i.id),
  ];

  // OperationLog is append-only (SHA-256 hash chain); never delete rows in E2E wipe().
  await deleteInventoryTransactionsForTest(prisma, { customerId: custId });
  await prisma.customerTransaction.deleteMany({ where: { customerId: custId } });
  await prisma.billItem.deleteMany({ where: { billId: { in: bills.map((b) => b.id) } } });
  await prisma.customerBill.deleteMany({ where: { id: { in: bills.map((b) => b.id) } } });
  await prisma.box.deleteMany({ where: { outboundOrderId: { in: obOrders.map((o) => o.id) } } });
  await prisma.outboundOrder.deleteMany({ where: { id: { in: obOrders.map((o) => o.id) } } });
  await prisma.putawayTask.deleteMany({ where: { id: { in: ptTasks.map((t) => t.id) } } });
  await prisma.receivingOrder.deleteMany({ where: { id: { in: rxOrders.map((r) => r.id) } } });
  await prisma.inventory.deleteMany({ where: { customerId: custId } });
  if (whIds.length) {
    await prisma.location.deleteMany({ where: { warehouseId: { in: whIds } } });
  }
  await prisma.customerRateCard.deleteMany({ where: { customerId: custId } });
  await prisma.rateCard.deleteMany({ where: { id: { in: cards.map((c) => c.id) } } });
  await prisma.customer.update({ where: { id: custId }, data: { balance: 0 } });
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  const origTz = process.env.BILLING_TIMEZONE;

  const cust = await prisma.customer.upsert({
    where: { code: CUST }, update: { balance: 0 }, create: { code: CUST, name: 'Step 5 E2E Customer' },
  });
  const whOn = await prisma.warehouse.upsert({
    where: { code: WH_ON },
    update: { isActive: false,  address: 'CA/ON/Mississauga//100 Test Rd///L5L 5S5' },
    create: { isActive: false,  code: WH_ON, name: 'Step5 ON WH', address: 'CA/ON/Mississauga//100 Test Rd///L5L 5S5' },
  });
  const whBc = await prisma.warehouse.upsert({
    where: { code: WH_BC },
    update: { isActive: false,  address: 'CA/BC/Richmond//200 Test Rd///V7A 4X1' },
    create: { isActive: false,  code: WH_BC, name: 'Step5 BC WH', address: 'CA/BC/Richmond//200 Test Rd///V7A 4X1' },
  });

  const p1 = await prisma.product.upsert({
    where: { customerId_sku: { customerId: cust.id, sku: `SKU-${TAG}-1` } },
    update: { weight: 2, customerId: cust.id },
    create: { sku: `SKU-${TAG}-1`, name: 'Step5 Prod 1', customerId: cust.id, weight: 2 },
  });
  const p2 = await prisma.product.upsert({
    where: { customerId_sku: { customerId: cust.id, sku: `SKU-${TAG}-2` } },
    update: { weight: 3, customerId: cust.id },
    create: { sku: `SKU-${TAG}-2`, name: 'Step5 Prod 2', customerId: cust.id, weight: 3 },
  });

  const checks: Array<[string, boolean]> = [];
  const push = (name: string, ok: boolean) => checks.push([name, ok]);

  try {
    await wipe(prisma, cust.id, [whOn.id, whBc.id]);

    const opLog = new OperationLogService(prisma);
    const invTx = new InventoryTransactionService(prisma);
    const rcSvc = new RateCardsService(prisma, opLog);
    const billsSvc = new BillsService(prisma, rcSvc, opLog);
    const rxSvc = new ReceivingOrdersService(prisma, opLog);
    const ptSvc = new PutawayTasksService(prisma, new PutawayRulesService(prisma), invTx, opLog);

    const loc1 = await prisma.location.create({
      data: { warehouseId: whOn.id, code: `${TAG}-LOC-1`, zone: 'A', status: 'EMPTY' },
    });
    const loc2 = await prisma.location.create({
      data: { warehouseId: whOn.id, code: `${TAG}-LOC-2`, zone: 'A', status: 'EMPTY' },
    });

    // Multi-origin shipping card with ONLY '多伦多' and '温哥华' (ZERO '' zones).
    // 0-4kg = 10 (TOR) / 19 (VAN); 4-10kg = 35 (TOR) / 45 (VAN) -> non-linear so multi-box (2+3=5kg) differs from 10+10=20!
    const shipCard = await rcSvc.create({
      name: `${TAG} shipping`,
      type: 'SHIPPING',
      carrier: CARRIER,
      effectiveAt: new Date(Date.UTC(2025, 0, 1)).toISOString(),
      items: [
        { zone: 'Z_TOR', tierBasis: 'WEIGHT_KG', rangeStart: 0, rangeEnd: 4, chargeUnit: 'PER_ORDER', unitPrice: 10 },
        { zone: 'Z_TOR', tierBasis: 'WEIGHT_KG', rangeStart: 4, rangeEnd: 10, chargeUnit: 'PER_ORDER', unitPrice: 35 },
        { zone: 'Z_TOR', tierBasis: 'WEIGHT_KG', rangeStart: 10, rangeEnd: null, chargeUnit: 'PER_KG', unitPrice: 4 },
        { zone: 'Z_VAN', tierBasis: 'WEIGHT_KG', rangeStart: 0, rangeEnd: 4, chargeUnit: 'PER_ORDER', unitPrice: 19 },
        { zone: 'Z_VAN', tierBasis: 'WEIGHT_KG', rangeStart: 4, rangeEnd: 10, chargeUnit: 'PER_ORDER', unitPrice: 45 },
        { zone: 'Z_VAN', tierBasis: 'WEIGHT_KG', rangeStart: 10, rangeEnd: null, chargeUnit: 'PER_KG', unitPrice: 5 },
      ],
      zones: [
        { origin: '多伦多', destination: 'M5V', zone: 'Z_TOR' },
        { origin: '温哥华', destination: 'M5V', zone: 'Z_VAN' },
      ],
    } as any);
    await rcSvc.activate(shipCard.id);
    await rcSvc.assign({ customerId: cust.id, rateCardId: shipCard.id, priority: 999 } as any);

    const fulCard = await rcSvc.create({
      name: `${TAG} fulfillment`,
      type: 'FULFILLMENT',
      effectiveAt: new Date(Date.UTC(2025, 0, 1)).toISOString(),
      items: [
        { itemCode: 'OUTBOUND_HANDLING', tierBasis: 'WEIGHT_KG', rangeStart: 0, rangeEnd: null, chargeUnit: 'PER_ORDER', unitPrice: 5 },
        { itemCode: 'INBOUND_HANDLING', tierBasis: 'WEIGHT_KG', rangeStart: 0, rangeEnd: null, chargeUnit: 'PER_ORDER', unitPrice: 3 },
        { itemCode: 'FBA_INBOUND_HANDLING', tierBasis: 'WEIGHT_KG', rangeStart: 0, rangeEnd: null, chargeUnit: 'PER_ORDER', unitPrice: 8 },
      ],
    } as any);
    await rcSvc.activate(fulCard.id);
    await rcSvc.assign({ customerId: cust.id, rateCardId: fulCard.id, priority: 999 } as any);

    // ─── Q1 + Q3: Multi-origin & multi-box billing in 2026-05 ──────────
    process.env.BILLING_TIMEZONE = 'UTC';
    const shipAtMay = new Date(Date.UTC(2026, 4, 15, 12, 0, 0));

    // Order A: single box from ON (多伦多), 2kg -> Z_TOR = 10
    await prisma.outboundOrder.create({
      data: {
        orderNo: `OB-${TAG}-ON`, customerId: cust.id, warehouseId: whOn.id,
        status: 'SHIPPED', shippedAt: shipAtMay, carrier: CARRIER,
        recipientCountry: 'CA', recipientProvince: 'ON', recipientZip: 'M5V 1A1',
        packageActualWeight: 2,
      },
    });
    // Order B: single box from BC (温哥华), 2kg -> Z_VAN = 19
    await prisma.outboundOrder.create({
      data: {
        orderNo: `OB-${TAG}-BC`, customerId: cust.id, warehouseId: whBc.id,
        status: 'SHIPPED', shippedAt: shipAtMay, carrier: CARRIER,
        recipientCountry: 'CA', recipientProvince: 'ON', recipientZip: 'M5V 1A1',
        packageActualWeight: 2,
      },
    });
    // Order C: multi-box from ON (2kg + 3kg). Combined=5kg (would be 35!), per-box=10+10=20!
    await prisma.outboundOrder.create({
      data: {
        orderNo: `OB-${TAG}-MULTI`, customerId: cust.id, warehouseId: whOn.id,
        status: 'SHIPPED', shippedAt: shipAtMay, carrier: CARRIER,
        recipientCountry: 'CA', recipientProvince: 'ON', recipientZip: 'M5V 1A1',
        multiPackage: true, packageActualWeight: 5, packageBillingWeight: 5,
        boxes: {
          create: [
            { boxNo: `BOX-${TAG}-1`, status: 'SIGNED_OUT', actualWeight: 2, chargeWeight: 2, pieces: 1 },
            { boxNo: `BOX-${TAG}-2`, status: 'SIGNED_OUT', actualWeight: 3, chargeWeight: 3, pieces: 1 },
          ],
        },
      },
    });

    const billMay = await billsSvc.generateMonthlyBill(cust.id, '2026-05');
    const shipLineMay = billMay.items.find((i: any) => i.feeType === 'SHIPPING');
    const handLineMay = billMay.items.find((i: any) => i.feeType === 'OUTBOUND_HANDLING');
    const unpricedMay = billMay.items.filter((i: any) => i.kind === 'UNPRICED');
    push('Q1+Q3: 3 orders from ON/BC/multi-box all priced (0 UNPRICED)', unpricedMay.length === 0);
    push(
      'Q1+Q3: SHIPPING total = 10 (ON) + 19 (BC) + 20 (multi 10+10, not 35) = 49',
      Number(shipLineMay?.totalAmount) === 49,
    );
    push(
      'Q3: OUTBOUND_HANDLING billed once per order (3 orders * 5 = 15)',
      Number(handLineMay?.qty) === 3 && Number(handLineMay?.totalAmount) === 15,
    );

    // ─── Q4-A + Q4-B: Receiving completedAt, putaway status closure & FBA fee ──
    const rxDropship = await rxSvc.create({
      customerId: cust.id, warehouseId: whOn.id, expectedQuantity: 2, storageType: 'DROPSHIP',
      items: [{ productId: p1.id, expectedQty: 1 }, { productId: p2.id, expectedQty: 1 }],
    });
    await rxSvc.startChecking(rxDropship.id);
    await rxSvc.receive(rxDropship.id, { sku: p1.sku, qty: 1 });
    await rxSvc.receive(rxDropship.id, { sku: p2.sku, qty: 1 });
    const completedRx = await rxSvc.complete(rxDropship.id);
    push(
      'Q4-A: receiving complete() stamps completedAt and sets PUTAWAY_PENDING',
      completedRx.receivingOrder.status === 'PUTAWAY_PENDING' && !!completedRx.receivingOrder.completedAt,
    );

    const tasks = completedRx.createdPutawayTasks;
    await ptSvc.putaway(tasks[0].id, { locationId: loc1.id, qty: 1 }, { sub: 'step5-actor' });
    const afterT1 = await prisma.receivingOrder.findUnique({ where: { id: rxDropship.id } });
    push('Q4-A: 1/2 tasks shelved -> receipt moves to PUTAWAY_PARTIAL', afterT1?.status === 'PUTAWAY_PARTIAL');

    await ptSvc.putaway(tasks[1].id, { locationId: loc2.id, qty: 1 }, { sub: 'step5-actor' });
    const afterT2 = await prisma.receivingOrder.findUnique({ where: { id: rxDropship.id } });
    push('Q4-A: 2/2 tasks shelved -> receipt moves to PUTAWAY_COMPLETED', afterT2?.status === 'PUTAWAY_COMPLETED');

    // Move completedAt to 2026-04 while updatedAt remains today (2026-12):
    // bill for 2026-04 MUST include it, bill for current month MUST NOT double-count it via updatedAt.
    await prisma.receivingOrder.update({
      where: { id: rxDropship.id },
      data: { completedAt: new Date(Date.UTC(2026, 3, 10, 12, 0, 0)) },
    });

    // FBA receipt completed in 2026-04 -> must bill FBA_INBOUND_HANDLING (8), not INBOUND_HANDLING (3).
    const rxFba = await rxSvc.create({
      customerId: cust.id, warehouseId: whOn.id, expectedQuantity: 1, storageType: 'FBA',
      items: [{ productId: p1.id, expectedQty: 1 }],
    });
    await rxSvc.startChecking(rxFba.id);
    await rxSvc.receive(rxFba.id, { sku: p1.sku, qty: 1 });
    await rxSvc.complete(rxFba.id);
    await prisma.receivingOrder.update({
      where: { id: rxFba.id },
      data: { completedAt: new Date(Date.UTC(2026, 3, 20, 12, 0, 0)) },
    });

    const billApr = await billsSvc.generateMonthlyBill(cust.id, '2026-04');
    const inDropApr = billApr.items.find((i: any) => i.feeType === 'INBOUND_HANDLING');
    const inFbaApr = billApr.items.find((i: any) => i.feeType === 'FBA_INBOUND_HANDLING');
    push(
      'Q4-A+Q4-B: 2026-04 bill finds both receipts by completedAt (even with Dec updatedAt)',
      billApr.sourceEvents.receivingOrders === 2,
    );
    push(
      'Q4-B: DROPSHIP hits INBOUND_HANDLING (3) and FBA hits FBA_INBOUND_HANDLING (8)',
      Number(inDropApr?.totalAmount) === 3 && Number(inFbaApr?.totalAmount) === 8,
    );

    // ─── Q4-C: BILLING_TIMEZONE=America/Toronto boundary ───────────────
    // 2026-07-01T02:00:00Z = 2026-06-30 22:00 EDT (Toronto) -> belongs to 2026-06, NOT 2026-07.
    await prisma.outboundOrder.create({
      data: {
        orderNo: `OB-${TAG}-TZ`, customerId: cust.id, warehouseId: whOn.id,
        status: 'SHIPPED', shippedAt: new Date('2026-07-01T02:00:00.000Z'), carrier: CARRIER,
        recipientCountry: 'CA', recipientProvince: 'ON', recipientZip: 'M5V 1A1',
        packageActualWeight: 2,
      },
    });
    process.env.BILLING_TIMEZONE = 'America/Toronto';
    const billJun = await billsSvc.generateMonthlyBill(cust.id, '2026-06');
    const billJul = await billsSvc.generateMonthlyBill(cust.id, '2026-07');
    push(
      'Q4-C: 2026-07-01T02:00Z billed in 2026-06 under America/Toronto and excluded from 2026-07',
      billJun.sourceEvents.outboundOrders === 1 && billJul.sourceEvents.outboundOrders === 0,
    );
  } finally {
    if (origTz === undefined) delete process.env.BILLING_TIMEZONE;
    else process.env.BILLING_TIMEZONE = origTz;
    await wipe(prisma, cust.id, [whOn.id, whBc.id]);
  }

  let allOk = true;
  for (const [name, ok] of checks) {
    console.log(`CROSS-CHECK ${name} -> ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) allOk = false;
  }
  await prisma.$disconnect();
  console.log(`\n${allOk ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'} (${checks.length} checks)`);
  process.exit(allOk ? 0 : 1);
}

main().catch(async (e) => {
  console.error('VERIFY ERROR:', e?.stack ?? e);
  process.exit(1);
});
