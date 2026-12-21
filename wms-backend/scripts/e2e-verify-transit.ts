import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';
import { PrismaService } from '../src/prisma/prisma.service';
import { OperationLogService } from '../src/common/operation-log.service';
import { TransitOrdersService } from '../src/transit-orders/transit-orders.service';

// E2E verification for TransitOrdersService (Step 4 remediation):
//   · create: TR-YYMMDD-NNNN + CREATE audit + duplicate/wrong-customer/empty guards
//   · list: flat { data, pagination } envelope
//   · receive: empty/negative/over-receipt rejected (400); 5-way concurrent receive → 1 succeeds, 4 get 409, 1 audit
//   · ship: blank trackingNo rejected (400); 5-way concurrent ship → 1 succeeds, 4 get 409, 1 audit

const TAG = 'TRANSIT-E2E';
const CUST = `CUST-${TAG}`;
const OTHER_CUST = `CUST-${TAG}-OTHER`;
const WH = `WH-${TAG}`;

async function wipe(prisma: PrismaService, custIds: string[]) {
  const orders = await prisma.transitOrder.findMany({
    where: { customerId: { in: custIds } },
    select: { id: true },
  });
  const orderIds = orders.map((o) => o.id);
  const boxes = await prisma.box.findMany({
    where: { transitOrderId: { in: orderIds } },
    select: { id: true },
  });
  const boxIds = boxes.map((b) => b.id);
  const entityIds = [...orderIds, ...boxIds];
  if (entityIds.length) {
    // OperationLog is append-only (SHA-256 hash chain); never delete rows in E2E wipe().
  }
  await prisma.box.deleteMany({ where: { transitOrderId: { in: orderIds } } });
  await prisma.transitOrder.deleteMany({ where: { id: { in: orderIds } } });
}

async function expectErr(fn: () => Promise<any>): Promise<{ status: number; message: string } | null> {
  try {
    await fn();
    return null;
  } catch (e: any) {
    return { status: e?.status ?? -1, message: e?.message ?? '' };
  }
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  const cust = await prisma.customer.upsert({
    where: { code: CUST }, update: {}, create: { code: CUST, name: 'Transit E2E Customer' },
  });
  const otherCust = await prisma.customer.upsert({
    where: { code: OTHER_CUST }, update: {}, create: { code: OTHER_CUST, name: 'Transit Other Customer' },
  });
  const wh = await prisma.warehouse.upsert({
    where: { code: WH }, update: { isActive: false }, create: { isActive: false,  code: WH, name: 'Transit E2E Warehouse' },
  });
  const p1 = await prisma.product.upsert({
    where: { customerId_sku: { customerId: cust.id, sku: `SKU-${TAG}-1` } },
    update: {},
    create: { sku: `SKU-${TAG}-1`, name: 'Transit SKU 1', customerId: cust.id },
  });
  const pOther = await prisma.product.upsert({
    where: { customerId_sku: { customerId: otherCust.id, sku: `SKU-${TAG}-OTHER` } },
    update: {},
    create: { sku: `SKU-${TAG}-OTHER`, name: 'Other Customer SKU', customerId: otherCust.id },
  });

  const checks: Array<[string, boolean]> = [];
  const push = (name: string, ok: boolean) => checks.push([name, ok]);

  try {
    await wipe(prisma, [cust.id, otherCust.id]);
    const svc = new TransitOrdersService(prisma, new OperationLogService(prisma));

    // ─── 1. Create + guards ─────────────────────────────────────────────
    const emptyItems = await expectErr(() =>
      svc.create({ customerId: cust.id, warehouseId: wh.id, items: [] }),
    );
    push('1: create rejects empty items (400)', emptyItems?.status === 400);

    const dupItems = await expectErr(() =>
      svc.create({
        customerId: cust.id,
        warehouseId: wh.id,
        items: [
          { productId: p1.id, expectedQty: 2 },
          { productId: p1.id, expectedQty: 3 },
        ],
      }),
    );
    push('1: create rejects duplicate productId (400)', dupItems?.status === 400);

    const wrongCust = await expectErr(() =>
      svc.create({
        customerId: cust.id,
        warehouseId: wh.id,
        items: [{ productId: pOther.id, expectedQty: 2 }],
      }),
    );
    push('1: create rejects product belonging to another customer (400)', wrongCust?.status === 400);

    const created = await svc.create({
      customerId: cust.id,
      warehouseId: wh.id,
      trackingNo: `${TAG}-IN-1`,
      items: [{ productId: p1.id, expectedQty: 5 }],
    });
    push(
      '1: create returns PENDING order with TR-YYMMDD-NNNN number',
      created.status === 'PENDING' && /^TR-\d{6}-\d{4}$/.test(created.orderNo),
    );
    const createAudit = await prisma.operationLog.findMany({
      where: { entityType: 'TRANSIT_ORDER', entityId: created.id, action: 'CREATE' },
    });
    push('1: create writes 1 CREATE audit row', createAudit.length === 1);

    // ─── 2. List envelope & detail ──────────────────────────────────────
    const listed = await svc.list({ page: 1, pageSize: 20 });
    push(
      '2: list returns flat { data, pagination } with created order',
      Array.isArray(listed.data) &&
        typeof listed.pagination?.total === 'number' &&
        listed.data.some((r) => r.id === created.id),
    );
    const detail = await svc.detail(created.id);
    push('2: detail includes items and boxes array', detail.items.length === 1 && Array.isArray(detail.boxes));

    // ─── 3. Receive validation & 5-way concurrency ──────────────────────
    const emptyRecv = await expectErr(() => svc.receive(created.id, []));
    push('3: receive rejects empty items (400)', emptyRecv?.status === 400);

    const negRecv = await expectErr(() => svc.receive(created.id, [{ productId: p1.id, qty: -1 }]));
    push('3: receive rejects negative qty (400)', negRecv?.status === 400);

    const overRecv = await expectErr(() => svc.receive(created.id, [{ productId: p1.id, qty: 6 }]));
    push('3: receive rejects over-receipt (400)', overRecv?.status === 400);

    const raceRecv = await Promise.allSettled(
      Array.from({ length: 5 }, () => svc.receive(created.id, [{ productId: p1.id, qty: 4 }])),
    );
    const recvOk = raceRecv.filter((r) => r.status === 'fulfilled');
    const recvFail = raceRecv.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    push(
      '3: 5-way concurrent receive -> 1 succeeds, 4 fail with 409',
      recvOk.length === 1 &&
        recvFail.length === 4 &&
        recvFail.every((f) => (f.reason as any)?.status === 409),
    );
    const afterRecv = await prisma.transitOrder.findUnique({
      where: { id: created.id },
      include: { items: true },
    });
    push(
      '3: concurrent receive incremented actualQty exactly once (4, not 20)',
      afterRecv?.status === 'RECEIVED' && afterRecv.items[0]?.actualQty === 4,
    );
    const recvAudit = await prisma.operationLog.count({
      where: { entityType: 'TRANSIT_ORDER', entityId: created.id, action: 'RECEIVE' },
    });
    push('3: concurrent receive wrote exactly 1 RECEIVE audit row', recvAudit === 1);

    // ─── 4. Ship validation & 5-way concurrency ─────────────────────────
    const blankShip = await expectErr(() => svc.ship(created.id, '   '));
    push('4: ship rejects blank trackingNo (400)', blankShip?.status === 400);

    const raceShip = await Promise.allSettled(
      Array.from({ length: 5 }, (_, i) => svc.ship(created.id, `${TAG}-OUT-${i}`)),
    );
    const shipOk = raceShip.filter((r) => r.status === 'fulfilled');
    const shipFail = raceShip.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    push(
      '4: 5-way concurrent ship -> 1 succeeds, 4 fail with 409',
      shipOk.length === 1 &&
        shipFail.length === 4 &&
        shipFail.every((f) => (f.reason as any)?.status === 409),
    );
    const shipAudit = await prisma.operationLog.count({
      where: { entityType: 'TRANSIT_ORDER', entityId: created.id, action: 'SHIP' },
    });
    push('4: concurrent ship wrote exactly 1 SHIP audit row', shipAudit === 1);
  } finally {
    await wipe(prisma, [cust.id, otherCust.id]);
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
