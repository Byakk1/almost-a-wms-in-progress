import 'reflect-metadata';
import 'dotenv/config';
import './_test-db-guard';
import { PrismaService } from '../src/prisma/prisma.service';
import { BillsService } from '../src/bills/bills.service';
import { CustomersService } from '../src/customers/customers.service';
import { RateCardsService } from '../src/rate-cards/rate-cards.service';
import { OperationLogService } from '../src/common/operation-log.service';

// E2E verification that the customer ledger survives CONCURRENT callers.
//
// The billing and account suites only ever make one call at a time, so they
// could not see that every money path was check-then-write: two simultaneous
// mark-paid calls both credited the customer, two finalizes both posted the
// delta, two generates both created a bill, and racing account movements
// overwrote each other's balance. Each section below fires the same call
// several times at once and asserts the money moved exactly once.
//
// ⚠ EVERY AMOUNT IN THIS FILE IS SYNTHETIC. Runs on its own fixture: customer
// CUST-LEDGER-E2E, warehouse WH-LEDGER-E2E and one LEDGER-E2E rate card. The
// customer's only event is one shipped order in 2026-03, so every other month
// prices to zero.

const CUST = 'CUST-LEDGER-E2E';
const WH = 'WH-LEDGER-E2E';
const TAG = 'LEDGER-E2E';
// Section D runs 2 × N transactions at once. Kept at the pg pool's default size
// (10) so no caller queues for a connection and the result does not depend on
// how quickly one frees up.
const N = 5;

async function wipe(prisma: PrismaService, custId: string) {
  const bills = await prisma.customerBill.findMany({ where: { customerId: custId }, select: { id: true } });
  await prisma.customerBill.deleteMany({ where: { customerId: custId } });
  await prisma.operationLog.deleteMany({
    where: { entityType: 'CustomerBill', entityId: { in: bills.map((b) => b.id) } },
  });
  await prisma.operationLog.deleteMany({ where: { entityType: 'CUSTOMER', entityId: custId } });
  await prisma.customerTransaction.deleteMany({ where: { customerId: custId } });
  await prisma.outboundOrder.deleteMany({ where: { customerId: custId } });
  const cards = await prisma.rateCard.findMany({ where: { name: { startsWith: TAG } }, select: { id: true } });
  await prisma.operationLog.deleteMany({
    where: { entityType: 'RateCard', entityId: { in: cards.map((c) => c.id) } },
  });
  await prisma.rateCard.deleteMany({ where: { id: { in: cards.map((c) => c.id) } } });
  await prisma.customer.update({ where: { id: custId }, data: { balance: 0 } });
}

async function main() {
  const prisma = new PrismaService();
  await prisma.$connect();

  const cust = await prisma.customer.upsert({
    where: { code: CUST }, update: {},
    create: { code: CUST, name: 'Ledger Concurrency E2E Customer', balance: 0 },
  });
  const wh = await prisma.warehouse.upsert({
    where: { code: WH }, update: {},
    create: { code: WH, name: 'Ledger Concurrency E2E Warehouse' },
  });
  await wipe(prisma, cust.id);

  const opLog = new OperationLogService(prisma);
  const customers = new CustomersService(prisma, opLog);
  const rateCards = new RateCardsService(prisma, opLog);
  const bills = new BillsService(prisma, rateCards, opLog);

  const checks: Array<[string, boolean]> = [];
  const push = (n: string, ok: boolean) => checks.push([n, ok]);
  const balance = async () =>
    Number((await prisma.customer.findUniqueOrThrow({ where: { id: cust.id } })).balance);
  const ledger = async () => {
    const rows = await prisma.customerTransaction.findMany({ where: { customerId: cust.id } });
    return { count: rows.length, sum: rows.reduce((s, r) => s + Number(r.amount), 0) };
  };
  const reconciles = async () => Math.abs((await ledger()).sum - (await balance())) < 1e-9;
  const fire = <T>(fn: () => Promise<T>) => Promise.allSettled(Array.from({ length: N }, fn));
  const fulfilled = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === 'fulfilled').length;
  const statuses = (rs: PromiseSettledResult<unknown>[]) =>
    rs.flatMap((r) => (r.status === 'rejected' ? [(r.reason as any)?.status ?? -1] : []));

  // ─── A. Racing account movements ─────────────────────────────────────
  const a = await fire(() => customers.createTransaction({ customerId: cust.id, type: 'topup', amount: 10 }));
  push(`A: all ${N} concurrent top-ups succeed`, fulfilled(a) === N);
  push(`A: balance is ${N * 10} — no movement overwrote another`, (await balance()) === N * 10);
  push('A: Σ ledger == balance', await reconciles());
  await wipe(prisma, cust.id);

  // ─── B. Racing mark-paid ─────────────────────────────────────────────
  // An issued, unpaid bill of 40 with its deduction already on the ledger.
  const unpaid = await prisma.customerBill.create({
    data: { billNo: 'BILL-LEDGER-E2E-B', customerId: cust.id, period: '2026-01', amount: 40, status: 'unpaid' },
  });
  await prisma.customerTransaction.create({ data: { customerId: cust.id, type: 'deduction', amount: -40 } });
  await prisma.customer.update({ where: { id: cust.id }, data: { balance: -40 } });

  const b = await fire(() => bills.markPaid(unpaid.id));
  push('B: exactly one concurrent mark-paid succeeds', fulfilled(b) === 1);
  push('B: the others are refused with 409', statuses(b).length === N - 1 && statuses(b).every((s) => s === 409));
  push('B: balance is back to 0 — payment credited once', (await balance()) === 0);
  push('B: exactly one payment row', (await prisma.customerTransaction.count({ where: { customerId: cust.id, type: 'payment' } })) === 1);
  push('B: Σ ledger == balance', await reconciles());
  await wipe(prisma, cust.id);

  // ─── C. Racing finalize ──────────────────────────────────────────────
  // A provisional bill of 40. The fixture month has no events, so the recompute
  // prices it at 0 and finalize must post a single +40 correction.
  const prov = await prisma.customerBill.create({
    data: {
      billNo: 'BILL-LEDGER-E2E-C', customerId: cust.id, period: '2026-02', amount: 40,
      status: 'unpaid', isProvisional: true,
    },
  });
  await prisma.customerTransaction.create({ data: { customerId: cust.id, type: 'deduction', amount: -40 } });
  await prisma.customer.update({ where: { id: cust.id }, data: { balance: -40 } });

  const c = await fire(() => bills.finalize(prov.id));
  push('C: exactly one concurrent finalize succeeds', fulfilled(c) === 1);
  push('C: balance is 0 — the delta was posted once', (await balance()) === 0);
  push('C: ledger holds the deduction and one adjustment', (await ledger()).count === 2);
  push('C: Σ ledger == balance', await reconciles());
  await wipe(prisma, cust.id);

  // ─── D. Racing generate, with top-ups landing at the same time ───────
  // One shipped order priced by a synthetic handling card, so the month has a
  // real amount to charge. The top-ups run alongside because generate used to
  // write a balance computed from a read made before its transaction began.
  const card = await rateCards.create({
    name: `${TAG} handling`, type: 'FULFILLMENT', effectiveAt: new Date(Date.UTC(2026, 0, 1)).toISOString(),
    items: [{ itemCode: 'OUTBOUND_HANDLING', tierBasis: 'WEIGHT_KG', rangeStart: 0, chargeUnit: 'PER_ORDER', unitPrice: 7 }],
  });
  await rateCards.activate(card.id);
  await rateCards.assign({ customerId: cust.id, rateCardId: card.id, priority: 10 });
  await prisma.outboundOrder.create({
    data: {
      orderNo: `${TAG}-O1`, customerId: cust.id, warehouseId: wh.id, status: 'SHIPPED',
      shippedAt: new Date(Date.UTC(2026, 2, 15)), packageActualWeight: 3,
      recipientCountry: 'CA', recipientProvince: 'AB',
    },
  });

  const [d, tops] = await Promise.all([
    fire(() => bills.generateMonthlyBill(cust.id, '2026-03')),
    fire(() => customers.createTransaction({ customerId: cust.id, type: 'topup', amount: 10 })),
  ]);
  const issued = await prisma.customerBill.findMany({ where: { customerId: cust.id, period: '2026-03' } });
  const charged = issued.length ? Number(issued[0].amount) : 0;
  push('D: exactly one concurrent generate succeeds', fulfilled(d) === 1);
  push('D: the others are refused with 409', statuses(d).length === N - 1 && statuses(d).every((s) => s === 409));
  push('D: one bill exists for the period', issued.length === 1);
  push('D: the month priced to a real amount', charged > 0);
  push(`D: all ${N} top-ups succeed alongside`, fulfilled(tops) === N);
  push(`D: balance is ${N * 10} minus the bill — charged once, no top-up lost`,
    Math.abs((await balance()) - (N * 10 - charged)) < 1e-9);
  push(`D: ledger holds ${N} top-ups and one deduction`, (await ledger()).count === N + 1);
  push('D: Σ ledger == balance', await reconciles());

  let allOk = true;
  for (const [name, ok] of checks) {
    console.log(`CROSS-CHECK ${name} -> ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) allOk = false;
  }

  await wipe(prisma, cust.id);
  await prisma.$disconnect();
  console.log(`\n${allOk ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED'} (${checks.length} checks)`);
  process.exit(allOk ? 0 : 1);
}

main().catch(async (e) => {
  console.error('VERIFY ERROR:', e?.message ?? e);
  process.exit(1);
});
