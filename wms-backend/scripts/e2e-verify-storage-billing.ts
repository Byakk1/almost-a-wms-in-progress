import 'reflect-metadata';
import 'dotenv/config';
import { deleteInventoryTransactionsForTest } from './_test-db-guard';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { OperationLogService } from '../src/common/operation-log.service';
import { InventoryTransactionService } from '../src/common/inventory-transaction.service';
import { RateCardsService } from '../src/rate-cards/rate-cards.service';
import { BillsService } from '../src/bills/bills.service';
import { ReceivingOrdersService } from '../src/receiving-orders/receiving-orders.service';
import { PutawayTasksService } from '../src/putaway-tasks/putaway-tasks.service';
import { PutawayRulesService } from '../src/putaway-rules/putaway-rules.service';
import { StorageSnapshotService } from '../src/storage/storage-snapshot.service';
import { UsersService } from '../src/users/users.service';

// E2E verification of storage billing (M10): receipt → service line on the stock
// → daily snapshot → CBM·day lines on the monthly bill.
//
// Every price here is synthetic (2 / 5 / 7). Tax rates are read from the seeded
// TaxRate table. Runs on its own fixture (customers CUST-STORAGE-E2E[-B],
// warehouse WH-STORAGE-E2E).
//
// Snapshots are written for dates in 2023-11 — 2024-03 only — long before the
// first real snapshot — and every run and row before 2025 is removed afterwards.
// While this suite runs, the "first snapshot ever" is therefore 2023-11-10.
//
// ── Headline assertions ──────────────────────────────────────────────
//   A  the receipt's service line reaches the stock; stock of another line or
//      another day never joins an existing row
//   B  a snapshot records quantity, volume and age per stock row, once per day
//   C  a fully covered month bills each lot-day at the band its age falls in
//   D  a past day with no snapshot keeps the bill provisional until confirmed
//   E  a month before the first snapshot is not billed for storage, and says so
//   F  a customer who held nothing is not held up by a missing day
//   G  a month that is not over cannot be finalized

const TAG = 'STORAGE-E2E';
const CUST = `CUST-${TAG}`;
const CUST_B = `CUST-${TAG}-B`;
const WH = `WH-${TAG}`;
const SKU = `SKU-${TAG}`;
const SKU_NODIM = `SKU-${TAG}-NODIM`;
const LOC = `${TAG}-L1`;
const LOC2 = `${TAG}-L2`;
const EMAILS = { op: `operator@storage-e2e.invalid`, fin: `finance@storage-e2e.invalid` };
const ACTOR = { sub: 'e2e-storage-operator', role: 'OPERATOR' };
const TEST_ERA_END = new Date(Date.UTC(2025, 0, 1));

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

async function wipe(prisma: PrismaService, custIds: string[]) {
  await prisma.inventoryDailySnapshot.deleteMany({ where: { snapshotDate: { lt: TEST_ERA_END } } });
  await prisma.inventorySnapshotRun.deleteMany({ where: { snapshotDate: { lt: TEST_ERA_END } } });

  const bills = await prisma.customerBill.findMany({ where: { customerId: { in: custIds } }, select: { id: true } });
  const receipts = await prisma.receivingOrder.findMany({ where: { customerId: { in: custIds } }, select: { id: true } });
  const receiptIds = receipts.map((r) => r.id);
  const tasks = await prisma.putawayTask.findMany({ where: { receivingOrderId: { in: receiptIds } }, select: { id: true } });
  const cards = await prisma.rateCard.findMany({ where: { name: { startsWith: TAG } }, select: { id: true } });
  const users = await prisma.user.findMany({ where: { email: { in: Object.values(EMAILS) } }, select: { id: true } });
  // OperationLog is append-only (SHA-256 hash chain); never delete rows in E2E wipe().
  await prisma.user.deleteMany({ where: { email: { in: Object.values(EMAILS) } } });
  await prisma.customerBill.deleteMany({ where: { customerId: { in: custIds } } });
  await prisma.customerTransaction.deleteMany({ where: { customerId: { in: custIds } } });
  await deleteInventoryTransactionsForTest(prisma, { customerId: { in: custIds } });
  await prisma.inventory.deleteMany({ where: { customerId: { in: custIds } } });
  await prisma.putawayTask.deleteMany({ where: { receivingOrderId: { in: receiptIds } } });
  await prisma.receivingItem.deleteMany({ where: { receivingOrderId: { in: receiptIds } } });
  await prisma.receivingOrder.deleteMany({ where: { id: { in: receiptIds } } });
  await prisma.rateCard.deleteMany({ where: { id: { in: cards.map((c) => c.id) } } });
  await prisma.location.updateMany({ where: { code: { in: [LOC, LOC2] } }, data: { status: 'EMPTY' } });
  await prisma.customer.updateMany({ where: { id: { in: custIds } }, data: { balance: 0 } });
}

async function expectErr(fn: () => Promise<any>): Promise<{ status: number; message: string } | null> {
  try { await fn(); return null; } catch (e: any) { return { status: e?.status ?? -1, message: e?.message ?? '' }; }
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  const mkCust = (code: string) => prisma.customer.upsert({
    where: { code }, update: {}, create: { code, name: `${code} Customer`, balance: 0 },
  });
  const cust = await mkCust(CUST);
  const custB = await mkCust(CUST_B);
  const address = 'CA/ON/Test//1 Test Rd///M1M1M1';
  const wh = await prisma.warehouse.upsert({
    where: { code: WH }, update: { isActive: false,  address }, create: { isActive: false,  code: WH, name: 'Storage E2E Warehouse', address },
  });
  // 100 × 50 × 40 cm = 0.2 CBM per unit.
  const product = await prisma.product.upsert({
    where: { customerId_sku: { customerId: cust.id, sku: SKU } }, update: { customerId: cust.id, length: 100, width: 50, height: 40 },
    create: { sku: SKU, name: 'Storage E2E Product', customerId: cust.id, length: 100, width: 50, height: 40 },
  });
  const noDim = await prisma.product.upsert({
    where: { customerId_sku: { customerId: cust.id, sku: SKU_NODIM } }, update: { customerId: cust.id },
    create: { sku: SKU_NODIM, name: 'Storage E2E Product without dimensions', customerId: cust.id },
  });
  const mkLoc = (code: string) => prisma.location.upsert({
    where: { warehouseId_code: { warehouseId: wh.id, code: code } }, update: { warehouseId: wh.id, status: 'EMPTY' },
    create: { code, warehouseId: wh.id, zone: 'E2E', status: 'EMPTY' },
  });
  const L1 = await mkLoc(LOC);
  const L2 = await mkLoc(LOC2);
  const custIds = [cust.id, custB.id];

  const checks: Array<[string, boolean]> = [];
  const push = (n: string, ok: boolean) => checks.push([n, ok]);
  let app: any;
  const origSnapTz = process.env.SNAPSHOT_TIMEZONE;
  const origBillTz = process.env.BILLING_TIMEZONE;
  process.env.SNAPSHOT_TIMEZONE = 'UTC';
  process.env.BILLING_TIMEZONE = 'UTC';

  try {
    await wipe(prisma, custIds);

    const opLog = new OperationLogService(prisma);
    const rc = new RateCardsService(prisma, opLog);
    const bills = new BillsService(prisma, rc, opLog);
    const receiving = new ReceivingOrdersService(prisma, opLog);
    const tasks = new PutawayTasksService(prisma, new PutawayRulesService(prisma), new InventoryTransactionService(prisma), opLog);
    const snapshots = new StorageSnapshotService(prisma);

    // ─── Synthetic storage cards, one per service line ──────────────────
    const effectiveAt = day('2023-01-01').toISOString();
    const dropCard = await rc.create({
      name: `${TAG} dropship storage`, type: 'STORAGE', effectiveAt,
      items: [
        { itemCode: 'STORAGE_DROPSHIP', tierBasis: 'STORAGE_DAYS', rangeStart: 0, rangeEnd: 3.001, chargeUnit: 'PER_CBM_DAY', unitPrice: 2 },
        { itemCode: 'STORAGE_DROPSHIP', tierBasis: 'STORAGE_DAYS', rangeStart: 3.001, chargeUnit: 'PER_CBM_DAY', unitPrice: 5 },
      ],
    } as any);
    const fbaCard = await rc.create({
      name: `${TAG} fba storage`, type: 'STORAGE', effectiveAt,
      items: [{ itemCode: 'STORAGE_FBA', tierBasis: 'STORAGE_DAYS', rangeStart: 0, chargeUnit: 'PER_CBM_DAY', unitPrice: 7 }],
    } as any);
    for (const c of [dropCard, fbaCard]) {
      await rc.activate(c.id);
      for (const id of custIds) await rc.assign({ customerId: id, rateCardId: c.id, priority: 10 } as any);
    }

    const onRate = await prisma.taxRate.findMany({
      where: {
        countryCode: 'CA', jurisdiction: 'ON', isActive: true, effectiveFrom: { lte: day('2023-11-01') },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: day('2026-12-01') } }],
      },
    });
    const taxPct = onRate.reduce((s, r) => s + Number(r.ratePercent), 0);
    push('setup: one Ontario tax rate covers the test months', onRate.length === 1 && taxPct > 0);
    const tax = (base: number) => round2((base * taxPct) / 100);

    // ─── A. The service line travels from the receipt to the stock ──────
    const receive = async (productId: string, sku: string, qty: number, storageType?: string) => {
      const order = await receiving.create({
        customerId: cust.id, warehouseId: wh.id, expectedQuantity: qty, storageType,
        items: [{ productId, expectedQty: qty }],
      });
      await receiving.startChecking(order!.id);
      await receiving.receive(order!.id, { sku, qty });
      const done: any = await receiving.complete(order!.id);
      await tasks.putaway(done.createdPutawayTasks[0].id, { locationId: L1.id, qty }, ACTOR);
      return order!;
    };
    const stock = () => prisma.inventory.findMany({ where: { customerId: cust.id }, orderBy: { createdAt: 'asc' } });

    const o1 = await receive(product.id, SKU, 4);
    push('A: a receipt with no line named is DROPSHIP', o1.storageType === 'DROPSHIP');
    let rows = await stock();
    push('A: its stock carries DROPSHIP', rows.length === 1 && rows[0].storageType === 'DROPSHIP' && rows[0].totalQty === 4);

    await receive(product.id, SKU, 3, 'DROPSHIP');
    rows = await stock();
    push('A: same line, same day, same bin → joins the row (7 units, one row)',
      rows.length === 1 && rows[0].totalQty === 7);

    await receive(product.id, SKU, 2, 'FBA');
    rows = await stock();
    const fbaRow = rows.find((r) => r.storageType === 'FBA');
    push('A: another line in the same bin gets its own row',
      rows.length === 2 && fbaRow?.totalQty === 2 && rows.find((r) => r.storageType === 'DROPSHIP')?.totalQty === 7);

    const r1 = rows.find((r) => r.storageType === 'DROPSHIP')!;
    await prisma.inventory.update({ where: { id: r1.id }, data: { inboundDate: day('2023-11-08') } });
    await prisma.inventory.update({ where: { id: fbaRow!.id }, data: { inboundDate: day('2023-11-01') } });
    await receive(product.id, SKU, 5, 'DROPSHIP');
    rows = await stock();
    const r3 = rows.find((r) => r.storageType === 'DROPSHIP' && r.id !== r1.id);
    push('A: same line on a later day gets its own row instead of the older row\'s age',
      rows.length === 3 && r3?.totalQty === 5
      && (await prisma.inventory.findUniqueOrThrow({ where: { id: r1.id } })).totalQty === 7);
    await prisma.inventory.update({ where: { id: r3!.id }, data: { inboundDate: day('2023-11-05') } });

    const bad = await expectErr(() => receiving.create({
      customerId: cust.id, warehouseId: wh.id, expectedQuantity: 1, storageType: 'COLD',
    }));
    push('A: an unknown service line is refused (400)', bad?.status === 400 && bad.message.includes('DROPSHIP'));

    // Stock the snapshot must handle: no dimensions, no service line, nothing left.
    await receive(noDim.id, SKU_NODIM, 1, 'DROPSHIP');
    const legacy = await prisma.inventory.create({
      data: {
        warehouseId: wh.id, customerId: cust.id, productId: product.id, locationId: L2.id,
        availableQty: 1, totalQty: 1, inboundDate: day('2023-11-09'),
      },
    });
    const empty = await prisma.inventory.create({
      data: {
        warehouseId: wh.id, customerId: cust.id, productId: product.id, locationId: L2.id,
        availableQty: 0, totalQty: 0, storageType: 'DROPSHIP', inboundDate: day('2023-11-09'),
      },
    });

    // ─── B. The snapshot ────────────────────────────────────────────────
    const t1 = await snapshots.take(new Date('2023-11-10T05:00:00.000Z'));
    push('B: the first snapshot of a day is taken', t1.taken && t1.snapshotDate === '2023-11-10');
    const snap = await prisma.inventoryDailySnapshot.findMany({
      where: { customerId: cust.id, snapshotDate: day('2023-11-10') },
    });
    const of = (id: string) => snap.find((s) => s.inventoryId === id);
    push('B: one row per stock row that holds something (5; the empty row is left out)',
      snap.length === 5 && !of(empty.id));
    push('B: quantity, volume and line are recorded (7 units × 0.2 = 1.4 CBM, DROPSHIP)',
      of(r1.id)?.totalQty === 7 && Number(of(r1.id)?.volumeCbm) === 1.4 && of(r1.id)?.storageType === 'DROPSHIP');
    push('B: age counts the shelving day as day 1 (shelved 11-08 → 3; 11-05 → 6; 11-01 → 10)',
      of(r1.id)?.ageDays === 3 && of(r3!.id)?.ageDays === 6 && of(fbaRow!.id)?.ageDays === 10);
    push('B: a product without dimensions has no volume, not zero volume',
      snap.some((s) => s.productId === noDim.id && s.volumeCbm === null && s.totalQty === 1));
    push('B: stock with no service line is recorded as such', of(legacy.id)?.storageType === null);

    const t2 = await snapshots.take(new Date('2023-11-10T23:00:00.000Z'));
    push('B: a second run the same day changes nothing',
      !t2.taken && (await prisma.inventoryDailySnapshot.count({
        where: { customerId: cust.id, snapshotDate: day('2023-11-10') },
      })) === 5);
    const both = await Promise.all([
      snapshots.take(new Date('2023-11-11T01:00:00.000Z')), snapshots.take(new Date('2023-11-11T01:00:00.000Z')),
    ]);
    push('B: two runs at once write the day once',
      both.filter((r) => r.taken).length === 1
      && (await prisma.inventoryDailySnapshot.count({ where: { customerId: cust.id, snapshotDate: day('2023-11-11') } })) === 5);
    // Keep 2023-11 to the single day the bill below is checked against.
    await prisma.inventoryDailySnapshot.deleteMany({ where: { snapshotDate: day('2023-11-11') } });
    await prisma.inventorySnapshotRun.deleteMany({ where: { snapshotDate: day('2023-11-11') } });

    // ─── Bill for 2023-11: starts mid-month, 20 days missing ────────────
    // DROPSHIP: 1.4 CBM at age 3 (×2) + 1.0 CBM at age 6 (×5) = 7.8 over 2.4 CBM·days.
    // FBA:      0.4 CBM at age 10 (×7) = 2.8.
    const line = (bill: any, feeType: string) => bill.items.find((i: any) => i.feeType === feeType);
    const warned = (bill: any, text: string) => (bill.warnings as string[]).some((w) => w.includes(text));
    const nov: any = await bills.generateMonthlyBill(cust.id, '2023-11');
    push('Nov: dropship line is 7.8 over 2.4 CBM·days',
      Number(line(nov, 'STORAGE_DROPSHIP')?.totalAmount) === 7.8 && Number(line(nov, 'STORAGE_DROPSHIP')?.qty) === 2.4);
    push('Nov: FBA line is 2.8 over 0.4 CBM·days',
      Number(line(nov, 'STORAGE_FBA')?.totalAmount) === 2.8 && Number(line(nov, 'STORAGE_FBA')?.qty) === 0.4);
    push('Nov: storage is taxed at the warehouse\'s province',
      Number(nov.amount) === round2(7.8 + 2.8 + tax(7.8) + tax(2.8)));
    push('Nov: stock without dimensions is an unpriced line, not a zero charge that looks final',
      warned(nov, '未登记尺寸') && nov.items.some((i: any) => i.kind === 'UNPRICED' && i.description.includes('未登记尺寸')));
    push('Nov: stock with no service line is an unpriced line', warned(nov, '未标注业务线'));
    push('Nov: the bill says where storage billing starts', warned(nov, '仓储费自 2023-11-10 起计'));
    push('Nov: 20 days without a snapshot are named and keep the bill provisional',
      nov.isProvisional && warned(nov, '20 天') && warned(nov, '2023-11-30') && !warned(nov, '2023-11-10。'));
    push('Nov: the storage lines are marked provisional', line(nov, 'STORAGE_DROPSHIP')?.isProvisional === true);

    const refused = await expectErr(() => bills.finalize(nov.id, [], []));
    push('Nov: finalize without the confirmation is refused, naming it',
      refused?.status === 400 && refused.message.includes('STORAGE_GAPS_ACCEPTED'));
    const novFinal: any = await bills.finalize(nov.id, [], ['STORAGE_GAPS_ACCEPTED']);
    push('Nov: finalize with the confirmation clears it and posts no difference',
      novFinal.isProvisional === false && novFinal.delta === 0 && Number(novFinal.amount) === Number(nov.amount));

    // ─── C. A fully covered month (2024-02, 29 days) ────────────────────
    const insertRuns = async (month: string, days: number, skip: number[] = []) => {
      const data: Array<{ snapshotDate: Date }> = [];
      for (let d = 1; d <= days; d++) {
        if (!skip.includes(d)) data.push({ snapshotDate: day(`${month}-${String(d).padStart(2, '0')}`) });
      }
      await prisma.inventorySnapshotRun.createMany({ data });
      return data.map((r) => r.snapshotDate);
    };
    const lot = (snapshotDate: Date, id: string, storageType: string, cbm: number, ageDays: number) => ({
      snapshotDate, inventoryId: id, warehouseId: wh.id, customerId: cust.id, productId: product.id,
      storageType, totalQty: 1, unitVolumeCbm: cbm, volumeCbm: cbm, ageDays,
    });
    const feb = await insertRuns('2024-02', 29);
    await prisma.inventoryDailySnapshot.createMany({
      data: [
        // 2 CBM for ten days, ages 1— 0: three days at 2, seven at 5 → 2 × 41 = 82.
        ...feb.slice(0, 10).map((d, i) => lot(d, 'lot-x', 'DROPSHIP', 2, i + 1)),
        // 1 CBM for two days → 14.
        ...feb.slice(0, 2).map((d, i) => lot(d, 'lot-f', 'FBA', 1, i + 1)),
      ],
    });
    const febBill: any = await bills.generateMonthlyBill(cust.id, '2024-02');
    push('C: each lot-day is charged at the band its age falls in (82 over 20 CBM·days)',
      Number(line(febBill, 'STORAGE_DROPSHIP')?.totalAmount) === 82 && Number(line(febBill, 'STORAGE_DROPSHIP')?.qty) === 20);
    push('C: the FBA line uses the FBA card (14 over 2 CBM·days)',
      Number(line(febBill, 'STORAGE_FBA')?.totalAmount) === 14 && Number(line(febBill, 'STORAGE_FBA')?.qty) === 2);
    push('C: total = storage + tax', Number(febBill.amount) === round2(82 + 14 + tax(82) + tax(14)));
    push('C: a fully covered month is final, with no storage caveat',
      febBill.isProvisional === false && !warned(febBill, '仓储费'));
    push('C: days after the stock left are not charged',
      (await prisma.inventoryDailySnapshot.count({ where: { customerId: cust.id, snapshotDate: { gte: day('2024-02-11'), lt: day('2024-03-01') } } })) === 0);

    // ─── D + F. A month with two missing days (2024-03) ─────────────────
    const mar = await insertRuns('2024-03', 31, [5, 6]);
    await prisma.inventoryDailySnapshot.createMany({ data: mar.map((d, i) => lot(d, 'lot-m', 'FBA', 1, 40 + i)) });
    const marBill: any = await bills.generateMonthlyBill(cust.id, '2024-03');
    push('D: only the 29 days that have a snapshot are charged (203)',
      Number(line(marBill, 'STORAGE_FBA')?.totalAmount) === 203 && Number(line(marBill, 'STORAGE_FBA')?.qty) === 29);
    push('D: the two missing days are named and the bill is provisional',
      marBill.isProvisional && warned(marBill, '2 天：2024-03-05、2024-03-06'));
    const marFinal: any = await bills.finalize(marBill.id, [], ['STORAGE_GAPS_ACCEPTED']);
    push('D: confirmed at finalize → final, amount unchanged, confirmation on the bill',
      marFinal.isProvisional === false && marFinal.delta === 0
      && (marFinal.warnings as string[]).some((w) => w.includes('已人工确认') && w.includes('2024-03-05')));

    const idle: any = await bills.generateMonthlyBill(custB.id, '2024-03');
    push('F: a customer who held nothing that month is final and carries no storage caveat',
      idle.isProvisional === false && !warned(idle, '仓储费') && idle.items.length === 0);

    // ─── E. Before the first snapshot ───────────────────────────────────
    const oct: any = await bills.generateMonthlyBill(cust.id, '2023-10');
    push('E: a month before the first snapshot is not billed for storage and says why',
      oct.isProvisional === false && warned(oct, '仓储费未计入') && warned(oct, '2023-11-10')
      && !oct.items.some((i: any) => String(i.feeType).startsWith('STORAGE')));

    // ─── G. A month that is not over ────────────────────────────────────
    const now = new Date();
    const period = now.toISOString().slice(0, 7);
    const lastDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
    if (now.getUTCDate() < lastDay) {
      const cur: any = await bills.generateMonthlyBill(cust.id, period);
      push('G: the current month is provisional — its remaining days have no snapshot yet',
        cur.isProvisional && warned(cur, '仓储费尚未计完'));
      const early = await expectErr(() => bills.finalize(cur.id, [], ['STORAGE_GAPS_ACCEPTED', 'TAX_REVIEW_ACCEPTED', 'EXPORT_ZERO_RATED']));
      push('G: no confirmation can finalize it before the month ends',
        early?.status === 400 && early.message.includes('仓储费尚未计完'));
    }

    // ─── The ledger still explains the balance ──────────────────────────
    for (const c of [cust, custB]) {
      const sum = await prisma.customerTransaction.aggregate({ _sum: { amount: true }, where: { customerId: c.id } });
      const balance = (await prisma.customer.findUniqueOrThrow({ where: { id: c.id } })).balance;
      push(`ledger: Σ transactions == balance (${c.code})`, round2(Number(sum._sum.amount ?? 0)) === round2(Number(balance)));
    }

    // ─── H. Through the real routes ─────────────────────────────────────
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: false }));
    await app.listen(0, '127.0.0.1');
    const http = request(app.getHttpServer());
    const login = async (email: string, role: string) => {
      const u = await app.get(UsersService).create(
        { email, name: `Storage E2E ${role}`, role, warehouseId: wh.id }, { sub: 'e2e-storage-admin', role: 'SUPER_ADMIN' },
      );
      const res = await http.post('/api/v1/auth/login').send({ email, password: u.tempPassword });
      return res.body?.data?.accessToken as string;
    };
    const opToken = await login(EMAILS.op, 'OPERATOR');
    const finToken = await login(EMAILS.fin, 'FINANCE');
    const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

    push('H: taking a snapshot needs a login (401)', (await http.post('/api/v1/storage-snapshots/run')).status === 401);
    push('H: an operator cannot take one (403)',
      (await http.post('/api/v1/storage-snapshots/run').set(auth(opToken))).status === 403);
    push('H: finance cannot take one either (403)',
      (await http.post('/api/v1/storage-snapshots/run').set(auth(finToken))).status === 403);
    const list = await http.get('/api/v1/storage-snapshots?period=2024-03').set(auth(finToken));
    const days = list.body?.data ?? [];
    push('H: finance can read which days of a month are covered (31 days, 5th and 6th missing)',
      list.status === 200 && days.length === 31 && days.filter((d: any) => d.taken).length === 29
      && days[4].taken === false && days[5].taken === false);
    push('H: a malformed period is a 400',
      (await http.get('/api/v1/storage-snapshots?period=2024-3').set(auth(finToken))).status === 400);
    push('H: an operator cannot read the coverage (403)',
      (await http.get('/api/v1/storage-snapshots?period=2024-03').set(auth(opToken))).status === 403);
  } finally {
    if (origSnapTz === undefined) delete process.env.SNAPSHOT_TIMEZONE;
    else process.env.SNAPSHOT_TIMEZONE = origSnapTz;
    if (origBillTz === undefined) delete process.env.BILLING_TIMEZONE;
    else process.env.BILLING_TIMEZONE = origBillTz;
    if (app) await app.close();
    await wipe(prisma, custIds);
    await prisma.warehouse.update({ where: { id: wh.id }, data: { isActive: false } });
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
