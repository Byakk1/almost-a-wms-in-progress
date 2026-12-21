import 'reflect-metadata';
import 'dotenv/config';
import { deleteInventoryTransactionsForTest } from './_test-db-guard';
import { PrismaService } from '../src/prisma/prisma.service';
import { OutboundOrdersService } from '../src/outbound-orders/outbound-orders.service';
import { OperationLogService } from '../src/common/operation-log.service';
import { InventoryTransactionService } from '../src/common/inventory-transaction.service';
import { RateCardsService } from '../src/rate-cards/rate-cards.service';

// E2E verification of the pilot-critical path (spec 2026-11-06, §4):
//   §4.1 order detail returns pick locations + barcode
//   §4.2 complete-packing requires a weight (dimensions all-or-none)
//   §4.3 ship requires carrier + tracking; a body carrier must be a known SHIPPING carrier
//   §4.4 carrier list = names of ACTIVE SHIPPING cards, nothing else
//   §4.5 exception resolve: RETRY (→ PENDING, progress reset) or CANCEL (admin only)
//   §4.7 a stale screen gets 409 STALE_STATE with a message that says to refresh
//
// Drives the real OutboundOrdersService on an isolated fixture (WH-PILOT-PATH-E2E /
// CUST-PILOT-PATH-E2E). Rate cards carry synthetic prices; every dynamic row is wiped
// before and after the run.

const TAG = 'PILOT-PATH-E2E';
const WH_CODE = 'WH-PILOT-PATH-E2E';
const CUST_CODE = 'CUST-PILOT-PATH-E2E';
const SKU = 'SKU-PILOT-PATH-A';
const BARCODE = 'BC-PILOT-PATH-A';
const LOC_CODE = 'PILOT-PATH-L1';
const CARRIER = 'PILOT-PATH-EXP';
const DRAFT_CARRIER = 'PILOT-PATH-DRAFT';
const ADMIN = { role: 'WAREHOUSE_ADMIN' };
const OPERATOR = { role: 'OPERATOR' };

async function wipeDynamic(prisma: PrismaService, whId: string, custId: string) {
  const orders = await prisma.outboundOrder.findMany({ where: { customerId: custId }, select: { id: true } });
  const orderIds = orders.map((o) => o.id);
  const exs = await prisma.outboundException.findMany({
    where: { outboundOrderId: { in: orderIds } }, select: { id: true },
  });
  const cards = await prisma.rateCard.findMany({ where: { name: { startsWith: TAG } }, select: { id: true } });
  const cardIds = cards.map((c) => c.id);
  // OperationLog is append-only (SHA-256 hash chain); never delete rows in E2E wipe().
  // WaveOrder → OutboundOrder is RESTRICT; orders cascade items → allocations and exceptions.
  await prisma.waveOrder.deleteMany({ where: { outboundOrderId: { in: orderIds } } });
  await prisma.wave.deleteMany({ where: { warehouseId: whId } });
  await prisma.outboundOrder.deleteMany({ where: { customerId: custId } });
  await deleteInventoryTransactionsForTest(prisma, { warehouseId: whId });
  await prisma.inventory.deleteMany({ where: { warehouseId: whId } });
  await prisma.location.deleteMany({ where: { warehouseId: whId } });
  // Cards cascade their items, zones and customer assignments.
  await prisma.rateCard.deleteMany({ where: { id: { in: cardIds } } });
}

/** Run fn expecting a throw; returns HTTP status, message and the STALE_STATE code if any. */
async function expectFail(fn: () => Promise<unknown>) {
  try {
    await fn();
    return null;
  } catch (e: any) {
    const body = typeof e?.getResponse === 'function' ? e.getResponse() : null;
    return {
      status: typeof e?.getStatus === 'function' ? (e.getStatus() as number) : null,
      message: String(e?.message ?? ''),
      code: body && typeof body === 'object' ? ((body as any).code as string | undefined) : undefined,
    };
  }
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  const wh = await prisma.warehouse.upsert({
    where: { code: WH_CODE }, update: { isActive: false },
    create: { isActive: false,  code: WH_CODE, name: 'Pilot Path E2E Warehouse' },
  });
  const cust = await prisma.customer.upsert({
    where: { code: CUST_CODE }, update: {},
    create: { code: CUST_CODE, name: 'Pilot Path E2E Customer' },
  });
  const prod = await prisma.product.upsert({
    where: { customerId_sku: { customerId: cust.id, sku: SKU } }, update: { customerId: cust.id, barcode: BARCODE },
    create: { sku: SKU, name: '试点路径测试商品', customerId: cust.id, barcode: BARCODE },
  });

  await wipeDynamic(prisma, wh.id, cust.id);

  const loc = await prisma.location.create({
    data: { code: LOC_CODE, zone: 'A', warehouseId: wh.id, status: 'OCCUPIED' },
  });
  await prisma.inventory.create({
    data: {
      warehouseId: wh.id, customerId: cust.id, productId: prod.id, locationId: loc.id,
      batchNo: 'PP-B1', availableQty: 50, totalQty: 50, frozenQty: 0,
      inventoryStatus: 'QUALIFIED', inboundDate: new Date(),
    },
  });

  const opLog = new OperationLogService(prisma);
  const rc = new RateCardsService(prisma, opLog);
  const svc = new OutboundOrdersService(prisma, opLog, new InventoryTransactionService(prisma));

  // Synthetic cards: an ACTIVE SHIPPING card (the carrier this suite ships with) and a
  // DRAFT SHIPPING card whose carrier must never be offered or accepted.
  const past = new Date(Date.UTC(2026, 0, 1)).toISOString();
  const shipping = await rc.create({
    name: `${TAG} freight`, type: 'SHIPPING', carrier: CARRIER, effectiveAt: past,
    items: [{ zone: 'Z1', tierBasis: 'WEIGHT_KG', rangeStart: 0, chargeUnit: 'PER_ORDER', unitPrice: 9 }],
    zones: [{ destination: 'V6B', zone: 'Z1' }],
  });
  await rc.activate(shipping.id);
  await rc.create({
    name: `${TAG} draft freight`, type: 'SHIPPING', carrier: DRAFT_CARRIER, effectiveAt: past,
    items: [{ zone: 'Z1', tierBasis: 'WEIGHT_KG', rangeStart: 0, chargeUnit: 'PER_ORDER', unitPrice: 9 }],
    zones: [{ destination: 'V6B', zone: 'Z1' }],
  });

  const checks: Array<[string, boolean]> = [];
  const push = (n: string, ok: boolean) => checks.push([n, ok]);
  const sample: Record<string, unknown> = {};

  const mkOrder = (qty = 1, extra: Record<string, unknown> = {}) =>
    svc.create({
      customerId: cust.id, warehouseId: wh.id,
      items: [{ productId: prod.id, requiredQty: qty }], ...extra,
    } as any) as Promise<any>;
  const reload = (id: string) =>
    prisma.outboundOrder.findUniqueOrThrow({ where: { id }, include: { items: true } });

  push('fixture: synthetic SHIPPING card is ACTIVE',
    (await prisma.rateCard.findUniqueOrThrow({ where: { id: shipping.id } })).status === 'ACTIVE');

  // ── §4.7 stale state → 409 STALE_STATE with a refresh instruction ──
  const staleOrder = await mkOrder(1);
  const staleTransition = await expectFail(() => svc.startPicking(staleOrder.id)); // PENDING → PICKING is illegal
  push('§4.7 refused transition → 409', staleTransition?.status === 409);
  push('§4.7 refused transition carries code STALE_STATE', staleTransition?.code === 'STALE_STATE');
  push('§4.7 message names the status in Chinese and says to refresh',
    !!staleTransition && staleTransition.message.includes('「待分配」') && staleTransition.message.includes('请刷新页面'));
  const stalePick = await expectFail(() => svc.pick(staleOrder.id, { sku: SKU, qty: 1 }));
  push('§4.7 pick on an order that is not PICKING → 409 STALE_STATE',
    stalePick?.status === 409 && stalePick?.code === 'STALE_STATE');
  sample.staleMessage = staleTransition?.message;

  // ── §4.1 detail returns pick locations and barcode ──
  const detOrder = await mkOrder(2);
  await svc.allocate(detOrder.id);
  const det: any = await svc.detail(detOrder.id);
  const detItem = det.items[0];
  push('§4.1 detail item carries the product barcode', detItem?.barcode === BARCODE);
  push('§4.1 detail item lists where to pick (location × qty)',
    Array.isArray(detItem?.allocations) && detItem.allocations.length === 1
    && detItem.allocations[0].locationCode === LOC_CODE && detItem.allocations[0].qty === 2);
  push('§4.1 allocation shows its batch', detItem?.allocations?.[0]?.batchNo === 'PP-B1');
  sample.detailItem = detItem;

  // ── §4.2 complete-packing requires a weight; dimensions all-or-none ──
  const walkToPacking = async (orderId: string, qty: number) => {
    await svc.allocate(orderId);
    await svc.startPicking(orderId);
    await svc.pick(orderId, { sku: SKU, qty });
    await svc.completePicking(orderId);
    await svc.startPacking(orderId);
    await svc.pack(orderId, { sku: SKU, qty });
  };
  const packOrder = await mkOrder(2);
  await walkToPacking(packOrder.id, 2);
  const noWeight = await expectFail(() => svc.completePacking(packOrder.id, {} as any));
  push('§4.2 no weight → 400 naming the weight', noWeight?.status === 400 && noWeight.message.includes('重量'));
  const zeroWeight = await expectFail(() => svc.completePacking(packOrder.id, { actualWeightKg: 0 }));
  push('§4.2 weight 0 → 400', zeroWeight?.status === 400);
  const partialDims = await expectFail(() =>
    svc.completePacking(packOrder.id, { actualWeightKg: 1.2, lengthCm: 30 }));
  push('§4.2 one dimension without the others → 400',
    partialDims?.status === 400 && partialDims.message.includes('长、宽、高'));
  push('§4.2 refusals left the order in PACKING', (await reload(packOrder.id)).status === 'PACKING');
  await svc.completePacking(packOrder.id, { actualWeightKg: 1.234, lengthCm: 30, widthCm: 20, heightCm: 10 });
  const packed = await reload(packOrder.id);
  push('§4.2 valid body → PACKED', packed.status === 'PACKED');
  push('§4.2 weight and dimensions written',
    Number(packed.packageActualWeight) === 1.234 && Number(packed.packageLength) === 30
    && Number(packed.packageWidth) === 20 && Number(packed.packageHeight) === 10);
  push('§4.2 billing weight left for billing to derive', packed.packageBillingWeight === null);
  const packLog = await prisma.operationLog.findFirst({
    where: { entityId: packOrder.id, action: 'COMPLETE_PACKING' },
  });
  push('§4.2 audit row records the weight', !!packLog && (packLog.afterData ?? '').includes('1.234'));

  // ── §4.4 carrier list: names of ACTIVE SHIPPING cards only ──
  const carriers = await svc.listCarriers();
  push('§4.4 list is plain strings (no ids, prices or zones)',
    Array.isArray(carriers) && carriers.every((c) => typeof c === 'string'));
  push('§4.4 ACTIVE shipping carrier offered', carriers.includes(CARRIER));
  push('§4.4 DRAFT shipping carrier not offered', !carriers.includes(DRAFT_CARRIER));
  push('§4.4 no duplicates', new Set(carriers).size === carriers.length);
  sample.carrierCount = carriers.length; // count only — real carrier names stay out of the log

  // ── §4.3 ship requires carrier + tracking; a body carrier must be on the list ──
  const walkToPacked = async (orderId: string, qty: number) => {
    await walkToPacking(orderId, qty);
    await svc.completePacking(orderId, { actualWeightKg: 1 });
  };
  const stockRow = () => prisma.inventory.findFirstOrThrow({ where: { warehouseId: wh.id } });

  const shipOrder = await mkOrder(1);
  await walkToPacked(shipOrder.id, 1);
  const stockBeforeRefusals = await stockRow();
  const noTracking = await expectFail(() => svc.ship(shipOrder.id, { carrier: CARRIER }));
  push('§4.3 no tracking → 400 缺少跟踪号', noTracking?.status === 400 && noTracking.message.includes('缺少跟踪号'));
  const noCarrier = await expectFail(() => svc.ship(shipOrder.id, { trackingNo: 'PP-T1' }));
  push('§4.3 no carrier → 400 缺少承运商', noCarrier?.status === 400 && noCarrier.message.includes('缺少承运商'));
  const blanks = await expectFail(() => svc.ship(shipOrder.id, { carrier: '  ', trackingNo: '' }));
  push('§4.3 blank strings count as not supplied → 400', blanks?.status === 400);
  const unknownCarrier = await expectFail(() =>
    svc.ship(shipOrder.id, { carrier: 'NO-SUCH-CARRIER', trackingNo: 'PP-T1' }));
  push('§4.3 unknown body carrier → 400', unknownCarrier?.status === 400 && unknownCarrier.message.includes('承运商'));
  const draftCarrier = await expectFail(() =>
    svc.ship(shipOrder.id, { carrier: DRAFT_CARRIER, trackingNo: 'PP-T1' }));
  push('§4.3 carrier of a DRAFT card → 400', draftCarrier?.status === 400);
  const unshipped = await reload(shipOrder.id);
  const stockAfterRefusals = await stockRow();
  push('§4.3 refusals changed nothing (PACKED, no carrier/tracking/shippedAt, stock untouched)',
    unshipped.status === 'PACKED' && unshipped.carrier === null && unshipped.trackingNo === null
    && unshipped.shippedAt === null
    && stockAfterRefusals.totalQty === stockBeforeRefusals.totalQty
    && stockAfterRefusals.frozenQty === stockBeforeRefusals.frozenQty);

  await svc.ship(shipOrder.id, { carrier: ` ${CARRIER} `, trackingNo: ' PP-T1 ' });
  const shipped = await reload(shipOrder.id);
  push('§4.3 valid body → SHIPPED with trimmed carrier + tracking and shippedAt',
    shipped.status === 'SHIPPED' && shipped.carrier === CARRIER && shipped.trackingNo === 'PP-T1'
    && shipped.shippedAt !== null);
  push('§4.3 stock left the building (total −1)', (await stockRow()).totalQty === stockBeforeRefusals.totalQty - 1);
  const shipLog = await prisma.operationLog.findFirst({ where: { entityId: shipOrder.id, action: 'SHIP' } });
  push('§4.3 audit row records carrier and tracking',
    !!shipLog && (shipLog.afterData ?? '').includes(CARRIER) && (shipLog.afterData ?? '').includes('PP-T1'));

  // Stored values (e.g. from the xlsx import) are accepted as they are; a body value overrides.
  const storedOrder = await mkOrder(1, { carrier: 'LEGACY-IMPORT-CARRIER', trackingNo: 'PP-T-STORED' });
  await walkToPacked(storedOrder.id, 1);
  await svc.ship(storedOrder.id, {});
  const stored = await reload(storedOrder.id);
  push('§4.3 stored-only carrier + tracking accepted (stored carrier not re-validated)',
    stored.status === 'SHIPPED' && stored.carrier === 'LEGACY-IMPORT-CARRIER' && stored.trackingNo === 'PP-T-STORED');
  const overrideOrder = await mkOrder(1, { carrier: 'LEGACY-IMPORT-CARRIER', trackingNo: 'PP-T-OLD' });
  await walkToPacked(overrideOrder.id, 1);
  await svc.ship(overrideOrder.id, { carrier: CARRIER, trackingNo: 'PP-T-NEW' });
  const overridden = await reload(overrideOrder.id);
  push('§4.3 body values override the stored ones', overridden.carrier === CARRIER && overridden.trackingNo === 'PP-T-NEW');

  // ── §4.5 exception resolve: RETRY (→ PENDING, progress reset) or CANCEL (admin only) ──
  const openExceptionOf = async (orderId: string) =>
    (await prisma.outboundException.findFirstOrThrow({ where: { outboundOrderId: orderId, status: 'OPEN' } })).id;
  const exceptionStatus = async (exId: string) =>
    (await prisma.outboundException.findUniqueOrThrow({ where: { id: exId } })).status;

  // RETRY from deep in the flow: packed with weight + dimensions, in a wave, then parked.
  const retryOrder = await mkOrder(2, { carrier: CARRIER, trackingNo: 'PP-T-RETRY' });
  await walkToPacking(retryOrder.id, 2);
  await svc.completePacking(retryOrder.id, { actualWeightKg: 2, lengthCm: 10, widthCm: 10, heightCm: 10 });
  const wave = await prisma.wave.create({
    data: { waveNo: 'WV-PILOT-PATH-E2E', warehouseId: wh.id, status: 'PENDING', orderCount: 1 },
  });
  await prisma.waveOrder.create({ data: { waveId: wave.id, outboundOrderId: retryOrder.id } });
  await svc.markException(retryOrder.id, { type: 'DAMAGE', reason: 'E2E retry' });
  const retryEx = await openExceptionOf(retryOrder.id);

  const noAction = await expectFail(() => svc.resolveException(retryEx, {} as any, OPERATOR));
  push('§4.5 action is required → 400', noAction?.status === 400);
  const retried: any = await svc.resolveException(retryEx, { action: 'RETRY', resolution: '重新拣货' }, OPERATOR);
  const afterRetry = await reload(retryOrder.id);
  push('§4.5 RETRY by OPERATOR: exception RESOLVED, order PENDING',
    retried.status === 'RESOLVED' && afterRetry.status === 'PENDING');
  push('§4.5 RETRY: picked/packed counts reset',
    afterRetry.items.every((i) => i.pickedQty === 0 && i.packedQty === 0));
  push('§4.5 RETRY: package measurements cleared',
    [afterRetry.packageActualWeight, afterRetry.packageLength, afterRetry.packageWidth,
      afterRetry.packageHeight, afterRetry.packageBillingWeight].every((v) => v === null));
  push('§4.5 RETRY: carrier and tracking kept',
    afterRetry.carrier === CARRIER && afterRetry.trackingNo === 'PP-T-RETRY');
  const waveAfter = await prisma.wave.findUniqueOrThrow({ where: { id: wave.id }, include: { waveOrders: true } });
  push('§4.5 resolve takes the order out of its wave', waveAfter.waveOrders.length === 0 && waveAfter.orderCount === 0);
  await svc.allocate(retryOrder.id);
  push('§4.5 RETRY: order re-allocates', (await reload(retryOrder.id)).status === 'ALLOCATED');
  const retryLogs = await prisma.operationLog.findMany({
    where: { entityId: { in: [retryEx, retryOrder.id] }, action: { in: ['RESOLVE', 'EXCEPTION_RETRY'] } },
  });
  push('§4.5 audit: exception + order rows record the action and the note',
    retryLogs.length === 2
    && retryLogs.every((l) => (l.afterData ?? '').includes('RETRY') && (l.afterData ?? '').includes('重新拣货')));

  // CANCEL: admin only.
  const cancelOrder = await mkOrder(1);
  await svc.markException(cancelOrder.id, { type: 'OTHER' });
  const cancelEx = await openExceptionOf(cancelOrder.id);
  const opCancel = await expectFail(() => svc.resolveException(cancelEx, { action: 'CANCEL' }, OPERATOR));
  push('§4.5 CANCEL by OPERATOR → 403, nothing changed',
    opCancel?.status === 403 && (await reload(cancelOrder.id)).status === 'EXCEPTION'
    && (await exceptionStatus(cancelEx)) === 'OPEN');
  await svc.resolveException(cancelEx, { action: 'CANCEL', resolution: '客户撤单' }, ADMIN);
  push('§4.5 CANCEL by admin → order CANCELLED, exception RESOLVED',
    (await reload(cancelOrder.id)).status === 'CANCELLED' && (await exceptionStatus(cancelEx)) === 'RESOLVED');
  const handled = await expectFail(() => svc.resolveException(cancelEx, { action: 'RETRY' }, ADMIN));
  push('§4.5 already-handled exception → 409 STALE_STATE',
    handled?.status === 409 && handled.code === 'STALE_STATE' && handled.message.includes('已被处理'));

  // Order cancelled from the list while its exception was still OPEN.
  const listCancelled = await mkOrder(1);
  await svc.markException(listCancelled.id, { type: 'OTHER' });
  await svc.cancel(listCancelled.id);
  const lcEx = await openExceptionOf(listCancelled.id);
  const lcRetry = await expectFail(() => svc.resolveException(lcEx, { action: 'RETRY' }, OPERATOR));
  push('§4.5 RETRY on a cancelled order → 409 with the friendly message',
    lcRetry?.status === 409 && lcRetry.code === 'STALE_STATE' && lcRetry.message.includes('该订单已被取消'));
  await svc.resolveException(lcEx, { action: 'CANCEL' }, ADMIN);
  push('§4.5 CANCEL on a cancelled order just closes the exception',
    (await exceptionStatus(lcEx)) === 'RESOLVED' && (await reload(listCancelled.id)).status === 'CANCELLED');

  // Exception still OPEN but the order moved on. Only reachable through data drift,
  // so the drift is written directly — the one direct status write in this suite.
  const drift = await mkOrder(1);
  await svc.markException(drift.id, { type: 'OTHER' });
  const driftEx = await openExceptionOf(drift.id);
  await prisma.outboundOrder.update({ where: { id: drift.id }, data: { status: 'PENDING' } });
  const driftRes = await expectFail(() => svc.resolveException(driftEx, { action: 'RETRY' }, ADMIN));
  push('§4.5 order no longer in EXCEPTION → 409 naming its status',
    driftRes?.status === 409 && driftRes.code === 'STALE_STATE' && driftRes.message.includes('「待分配」'));
  sample.resolveMessages = { handled: handled?.message, cancelledRetry: lcRetry?.message, drift: driftRes?.message };

  // ══ Tasks 2–7 append their check blocks directly above this line ══

  console.log('=== sample ===');
  console.log(JSON.stringify(sample, null, 2));
  console.log('');

  let allOk = true;
  for (const [name, ok] of checks) {
    console.log(`CROSS-CHECK ${name} -> ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) allOk = false;
  }

  await wipeDynamic(prisma, wh.id, cust.id);
  await prisma.$disconnect();
  console.log(`\n${allOk ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'} (${checks.length} checks)`);
  process.exit(allOk ? 0 : 1);
}

main().catch(async (e) => {
  console.error('VERIFY ERROR:', e?.message ?? e);
  process.exit(1);
});
