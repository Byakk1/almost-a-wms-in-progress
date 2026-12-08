import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';
import { PrismaService } from '../src/prisma/prisma.service';
import { OperationLogService } from '../src/common/operation-log.service';
import { InventoryTransactionService } from '../src/common/inventory-transaction.service';
import { OutboundOrdersService } from '../src/outbound-orders/outbound-orders.service';
import { BoxesService } from '../src/boxes/boxes.service';
import { RateCardsService } from '../src/rate-cards/rate-cards.service';

// E2E verification of boxes created by the packing flow (M10).
//
// Until now a box could only be created by POST /boxes against a transit order.
// Completing packing on an outbound order now creates its box from the weight and
// dimensions entered there, and shipping the order signs that box out.
//
// Orders are seeded directly in PACKING with no items (the all-packed check is
// then vacuously true) — a deliberate state seed; the pick/pack chain itself is
// covered by e2e-verify-pilot-path. The freight price is synthetic.

const TAG = 'PACKBOX-E2E';
const CUST = `CUST-${TAG}`;
const WH = `WH-${TAG}`;
const CARRIER = `EXP-${TAG}`;

async function wipe(prisma: PrismaService, custId: string) {
  const orders = await prisma.outboundOrder.findMany({ where: { customerId: custId }, select: { id: true } });
  const orderIds = orders.map((o) => o.id);
  const boxes = await prisma.box.findMany({ where: { outboundOrderId: { in: orderIds } }, select: { id: true } });
  const exceptions = await prisma.outboundException.findMany({ where: { outboundOrderId: { in: orderIds } }, select: { id: true } });
  const cards = await prisma.rateCard.findMany({ where: { name: { startsWith: TAG } }, select: { id: true } });
  await prisma.operationLog.deleteMany({
    where: { entityId: { in: [...orders, ...boxes, ...exceptions, ...cards].map((r) => r.id) } },
  });
  // Boxes replaced by a re-pack are already gone; their audit rows are found by number.
  await prisma.operationLog.deleteMany({ where: { entityType: 'BOX', description: { contains: `OB-${TAG}` } } });
  await prisma.outboundException.deleteMany({ where: { outboundOrderId: { in: orderIds } } });
  await prisma.outboundOrder.deleteMany({ where: { id: { in: orderIds } } }); // boxes cascade
  await prisma.rateCard.deleteMany({ where: { id: { in: cards.map((c) => c.id) } } });
}

async function expectErr(fn: () => Promise<any>): Promise<{ status: number; message: string } | null> {
  try { await fn(); return null; } catch (e: any) { return { status: e?.status ?? -1, message: e?.message ?? '' }; }
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();
  const cust = await prisma.customer.upsert({
    where: { code: CUST }, update: {}, create: { code: CUST, name: 'Pack Box E2E Customer' },
  });
  const wh = await prisma.warehouse.upsert({
    where: { code: WH }, update: {}, create: { code: WH, name: 'Pack Box E2E Warehouse' },
  });

  const checks: Array<[string, boolean]> = [];
  const push = (n: string, ok: boolean) => checks.push([n, ok]);

  try {
    await wipe(prisma, cust.id);
    const opLog = new OperationLogService(prisma);
    const outbound = new OutboundOrdersService(prisma, opLog, new InventoryTransactionService(prisma));
    const boxesSvc = new BoxesService(prisma, opLog);
    const rc = new RateCardsService(prisma, opLog);

    // ship() only accepts a carrier that has an active freight card.
    const card = await rc.create({
      name: `${TAG} freight`, type: 'SHIPPING', carrier: CARRIER, effectiveAt: new Date(Date.UTC(2026, 0, 1)).toISOString(),
      items: [{ zone: 'Z1', tierBasis: 'WEIGHT_KG', rangeStart: 0, chargeUnit: 'PER_ORDER', unitPrice: 11 }],
      zones: [{ destination: 'V6B', zone: 'Z1' }],
    } as any);
    await rc.activate(card.id);

    const mkOrder = (n: number) => prisma.outboundOrder.create({
      data: {
        orderNo: `OB-${TAG}-${n}`, customerId: cust.id, warehouseId: wh.id, status: 'PACKING',
        recipientCountry: 'CA', recipientProvince: 'BC', recipientZip: 'V6B 1A1',
      },
    });
    const boxesOf = (orderId: string) => prisma.box.findMany({ where: { outboundOrderId: orderId } });

    // ─── 1. Weight only ─────────────────────────────────────────────────
    const o1 = await mkOrder(1);
    push('1: no box exists before packing completes', (await boxesOf(o1.id)).length === 0);
    const packed: any = await outbound.completePacking(o1.id, { actualWeightKg: 2.5 });
    const b1 = await boxesOf(o1.id);
    push('1: completing packing creates exactly one box', b1.length === 1);
    push('1: the response names the box', packed.boxNo === b1[0]?.boxNo && /^BOX-\d{6}-\d{4}$/.test(packed.boxNo));
    push('1: the box is MEASURED with the weight entered at packing',
      b1[0]?.status === 'MEASURED' && b1[0]?.actualWeight === 2.5 && !!b1[0]?.measuredAt);
    push('1: with no dimensions, chargeable weight is the actual weight',
      b1[0]?.chargeWeight === 2.5 && b1[0]?.volWeight === null && b1[0]?.length === null);
    push('1: the box carries the destination and belongs to no transit order',
      b1[0]?.destination === 'CA/BC' && b1[0]?.transitOrderId === null);
    const audit1 = await prisma.operationLog.findMany({ where: { entityType: 'BOX', entityId: b1[0]?.id } });
    push('1: one audit row records the box', audit1.length === 1 && audit1[0].action === 'CREATE');

    const listed = await boxesSvc.list({ outboundOrderId: o1.id });
    push('1: the box list shows it under the outbound order\'s number and customer',
      listed.data.length === 1 && listed.data[0].orderNo === o1.orderNo
      && listed.data[0].customerName === 'Pack Box E2E Customer');

    // ─── 2. With dimensions: volumetric weight wins ─────────────────────
    const o2 = await mkOrder(2);
    await outbound.completePacking(o2.id, { actualWeightKg: 3, lengthCm: 50, widthCm: 40, heightCm: 30 });
    const b2 = (await boxesOf(o2.id))[0];
    push('2: dimensions are stored and volumetric weight is L×W×H/5000 (12)',
      b2?.length === 50 && b2?.width === 40 && b2?.height === 30 && b2?.volWeight === 12);
    push('2: chargeable weight is the greater of the two (12, not 3)', b2?.chargeWeight === 12);

    // ─── 3. The box cannot leave without its order ──────────────────────
    const early = await expectErr(() => boxesSvc.signOut({ boxNos: [b1[0].boxNo], trackingNo: 'X' } as any));
    push('3: signing the box out at the transit desk is refused, naming the order',
      early?.status === 400 && early.message.includes(o1.orderNo));
    push('3: the refused sign-out changed nothing', (await boxesOf(o1.id))[0]?.status === 'MEASURED');

    // ─── 4. Shipping the order signs the box out ────────────────────────
    await outbound.ship(o1.id, { carrier: CARRIER, trackingNo: `${TAG}-T1` });
    const shipped = (await boxesOf(o1.id))[0];
    push('4: shipping signs the box out with the order\'s carrier and tracking number',
      shipped?.status === 'SIGNED_OUT' && shipped?.trackingNo === `${TAG}-T1`
      && shipped?.courier === CARRIER && !!shipped?.signedOutAt);
    push('4: the sign-out is audited',
      (await prisma.operationLog.count({ where: { entityType: 'BOX', entityId: shipped?.id, action: 'SIGN_OUT' } })) === 1);
    push('4: another order\'s box is untouched', (await boxesOf(o2.id))[0]?.status === 'MEASURED');

    // ─── 5. Packed again after an exception: still one box ──────────────
    await outbound.markException(o2.id, { type: 'DAMAGED', reason: 'e2e re-pack' });
    await prisma.outboundOrder.update({ where: { id: o2.id }, data: { status: 'PACKING' } }); // state seed
    await outbound.completePacking(o2.id, { actualWeightKg: 4 });
    const again = await boxesOf(o2.id);
    push('5: re-packing replaces the earlier box instead of adding a second',
      again.length === 1 && again[0].id !== b2.id && again[0].actualWeight === 4 && again[0].length === null);

    // ─── 6. Two orders packed at once get different numbers ─────────────
    const [o3, o4] = await Promise.all([mkOrder(3), mkOrder(4)]);
    const both = await Promise.allSettled([
      outbound.completePacking(o3.id, { actualWeightKg: 1 }), outbound.completePacking(o4.id, { actualWeightKg: 1 }),
    ]);
    const n3 = (await boxesOf(o3.id))[0]?.boxNo;
    const n4 = (await boxesOf(o4.id))[0]?.boxNo;
    push('6: both succeed, each with its own box number',
      both.every((r) => r.status === 'fulfilled') && !!n3 && !!n4 && n3 !== n4);

    // ─── 7. A failed packing leaves no box ──────────────────────────────
    const o5 = await mkOrder(5);
    const noWeight = await expectErr(() => outbound.completePacking(o5.id, {} as any));
    push('7: packing without a weight is still refused and creates no box',
      noWeight?.status === 400 && (await boxesOf(o5.id)).length === 0);

    // ─── 8. Multi-box packing, ship & re-pack audit ─────────────────────
    const o6 = await mkOrder(6);
    const multiPacked: any = await outbound.completePacking(o6.id, {
      packages: [
        { actualWeightKg: 2, lengthCm: 50, widthCm: 40, heightCm: 30, pieces: 1 },
        { actualWeightKg: 3.5, pieces: 2 },
      ],
    });
    const mBoxes = await boxesOf(o6.id);
    const mOrder = await prisma.outboundOrder.findUnique({ where: { id: o6.id } });
    push('8: multi-box packing creates 2 sequential MEASURED boxes',
      mBoxes.length === 2 &&
        multiPacked.boxNos?.length === 2 &&
        mBoxes.every((b) => b.status === 'MEASURED') &&
        Number(mBoxes[1].boxNo.slice(-4)) === Number(mBoxes[0].boxNo.slice(-4)) + 1);
    push('8: multi-box sets multiPackage=true, actual=5.5, billing=15.5 (12 + 3.5)',
      mOrder?.multiPackage === true &&
        Number(mOrder.packageActualWeight) === 5.5 &&
        Number(mOrder.packageBillingWeight) === 15.5);

    await outbound.ship(o6.id, { carrier: CARRIER, trackingNo: `${TAG}-MULTI` });
    const mShipped = await boxesOf(o6.id);
    const mSignAudits = await prisma.operationLog.count({
      where: { entityType: 'BOX', entityId: { in: mBoxes.map((b) => b.id) }, action: 'SIGN_OUT' },
    });
    push('8: shipping multi-box order signs out BOTH boxes and writes 2 SIGN_OUT audits',
      mShipped.every((b) => b.status === 'SIGNED_OUT' && b.trackingNo === `${TAG}-MULTI`) && mSignAudits === 2);

    const replaceAudits = await prisma.operationLog.count({
      where: { entityType: 'BOX', entityId: b2.id, action: 'REPLACE_DELETE' },
    });
    push('8: re-packing wrote REPLACE_DELETE audit for the replaced box', replaceAudits === 1);

    // ─── 9. ownerType filter separates transit vs outbound boxes ────────
    const outboundFiltered = await boxesSvc.list({ outboundOrderId: o1.id, ownerType: 'OUTBOUND' });
    const transitFiltered = await boxesSvc.list({ boxNo: shipped?.boxNo, ownerType: 'TRANSIT' });
    push('9: ownerType=OUTBOUND includes outbound box, ownerType=TRANSIT excludes it',
      outboundFiltered.data.length === 1 && transitFiltered.data.length === 0);

    // ─── 10. pack() rejects invalid qty ─────────────────────────────────
    const o7 = await prisma.outboundOrder.create({
      data: { orderNo: `OB-${TAG}-7`, customerId: cust.id, warehouseId: wh.id, status: 'PACKING' },
    });
    const badPack0 = await expectErr(() => outbound.pack(o7.id, { sku: 'ANY', qty: 0 }));
    const badPackNeg = await expectErr(() => outbound.pack(o7.id, { sku: 'ANY', qty: -1 }));
    const badPackFloat = await expectErr(() => outbound.pack(o7.id, { sku: 'ANY', qty: 1.5 }));
    push('10: pack() rejects qty 0 / -1 / 1.5 with 400',
      badPack0?.status === 400 && badPackNeg?.status === 400 && badPackFloat?.status === 400);
  } finally {
    await wipe(prisma, cust.id);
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
