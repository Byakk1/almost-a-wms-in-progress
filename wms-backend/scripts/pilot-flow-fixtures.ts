import 'reflect-metadata';
import 'dotenv/config';
import { PrismaService } from '../src/prisma/prisma.service';
import { OperationLogService } from '../src/common/operation-log.service';
import { RateCardsService } from '../src/rate-cards/rate-cards.service';
import { UsersService } from '../src/users/users.service';

// Fixtures for wms-frontend/scripts/verify-pilot-flow.cjs (spec 2026-11-06, §6.2-6.3).
//   setup    create the tagged warehouse, customer, product, bin, freight card and three users
//   cleanup  delete everything the run created, children first, in one transaction
//   counts   row count of every table in the public schema
// Each command prints one line of JSON on stdout. The temporary passwords in setup's
// output exist only in that pipe; nothing here writes a file.
//
// Rows are found by exact tagged code, then deleted by id with the tag as a second
// guard. No real customer, rate card or price is read. The freight price is synthetic.

const TAG = 'PILOT-FLOW-E2E';
const WH_CODE = `WH-${TAG}`;
const CUST_CODE = `CUST-${TAG}`;
const CUST_NAME = 'Pilot Flow E2E Customer';
const SKU = `SKU-${TAG}`;
const BARCODE = `BC-${TAG}`;
const LOC_CODE = `LOC-${TAG}`;
const CARRIER = `EXP-${TAG}`;
const CARD_NAME = `${TAG} freight`;
const EMAIL_SUFFIX = '@pilot-flow-e2e.invalid';
const FIXTURE_ACTOR = { sub: 'pilot-flow-fixture', role: 'SUPER_ADMIN' };

async function cleanup(prisma: PrismaService) {
  const [warehouses, customers, products, locations, cards, users] = await Promise.all([
    prisma.warehouse.findMany({ where: { code: WH_CODE }, select: { id: true } }),
    prisma.customer.findMany({ where: { code: CUST_CODE }, select: { id: true } }),
    prisma.product.findMany({ where: { sku: SKU }, select: { id: true } }),
    prisma.location.findMany({ where: { code: LOC_CODE }, select: { id: true } }),
    prisma.rateCard.findMany({ where: { name: CARD_NAME }, select: { id: true } }),
    prisma.user.findMany({ where: { email: { endsWith: EMAIL_SUFFIX } }, select: { id: true } }),
  ]);
  const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);
  const whIds = ids(warehouses);
  const custIds = ids(customers);
  const productIds = ids(products);
  const locIds = ids(locations);
  const cardIds = ids(cards);
  const userIds = ids(users);

  const [orders, receipts, bills] = await Promise.all([
    prisma.outboundOrder.findMany({ where: { customerId: { in: custIds } }, select: { id: true } }),
    prisma.receivingOrder.findMany({ where: { customerId: { in: custIds } }, select: { id: true } }),
    prisma.customerBill.findMany({ where: { customerId: { in: custIds } }, select: { id: true } }),
  ]);
  const orderIds = ids(orders);
  const receiptIds = ids(receipts);
  const billIds = ids(bills);
  const [exceptions, tasks] = await Promise.all([
    prisma.outboundException.findMany({ where: { outboundOrderId: { in: orderIds } }, select: { id: true } }),
    prisma.putawayTask.findMany({ where: { receivingOrderId: { in: receiptIds } }, select: { id: true } }),
  ]);

  // Audit rows have no foreign keys, so nothing else would remove them.
  const auditedIds = [
    ...orderIds, ...receiptIds, ...billIds, ...ids(exceptions), ...ids(tasks),
    ...whIds, ...custIds, ...productIds, ...locIds, ...cardIds, ...userIds,
  ];

  await prisma.$transaction(async (tx) => {
    // 1. Outbound
    await tx.waveOrder.deleteMany({ where: { outboundOrderId: { in: orderIds } } });
    await tx.wave.deleteMany({ where: { warehouseId: { in: whIds } } });
    await tx.outboundAllocation.deleteMany({ where: { outboundItem: { outboundOrderId: { in: orderIds } } } });
    await tx.outboundException.deleteMany({ where: { outboundOrderId: { in: orderIds } } });
    await tx.outboundItem.deleteMany({ where: { outboundOrderId: { in: orderIds } } });
    await tx.outboundOrder.deleteMany({ where: { id: { in: orderIds } } });
    // 2. Billing
    await tx.billItem.deleteMany({ where: { billId: { in: billIds } } });
    await tx.customerBill.deleteMany({ where: { id: { in: billIds } } });
    // 3. Inbound
    await tx.putawayTask.deleteMany({ where: { receivingOrderId: { in: receiptIds } } });
    await tx.receivingItem.deleteMany({ where: { receivingOrderId: { in: receiptIds } } });
    await tx.receivingOrder.deleteMany({ where: { id: { in: receiptIds } } });
    // 4. Stock
    await tx.inventoryTransaction.deleteMany({
      where: {
        OR: [
          { customerId: { in: custIds } }, { warehouseId: { in: whIds } },
          { refId: { in: [...orderIds, ...receiptIds] } }, { operatorId: { in: userIds } },
        ],
      },
    });
    await tx.inventory.deleteMany({ where: { OR: [{ customerId: { in: custIds } }, { warehouseId: { in: whIds } }] } });
    // 5. Master data — the code columns are the second guard.
    await tx.location.deleteMany({ where: { id: { in: locIds }, code: LOC_CODE } });
    await tx.product.deleteMany({ where: { id: { in: productIds }, sku: SKU } });
    await tx.customerRateCard.deleteMany({ where: { OR: [{ customerId: { in: custIds } }, { rateCardId: { in: cardIds } }] } });
    await tx.rateCardItem.deleteMany({ where: { rateCardId: { in: cardIds } } });
    await tx.shippingZone.deleteMany({ where: { rateCardId: { in: cardIds } } });
    await tx.rateCard.deleteMany({ where: { id: { in: cardIds }, name: CARD_NAME } });
    await tx.customerTransaction.deleteMany({ where: { customerId: { in: custIds } } });
    await tx.customer.deleteMany({ where: { id: { in: custIds }, code: CUST_CODE } });
    await tx.warehouse.deleteMany({ where: { id: { in: whIds }, code: WH_CODE } });
    // 6. Audit and users
    await tx.operationLog.deleteMany({ where: { OR: [{ entityId: { in: auditedIds } }, { operatorId: { in: userIds } }] } });
    // createdBy holds the reporter's e-mail (set from the login, never from the request).
    await tx.exceptionCase.deleteMany({ where: { createdBy: { endsWith: EMAIL_SUFFIX } } });
    await tx.user.deleteMany({ where: { id: { in: userIds }, email: { endsWith: EMAIL_SUFFIX } } });
  }, { timeout: 60000 });

  return { orders: orderIds.length, receipts: receiptIds.length, bills: billIds.length, users: userIds.length };
}

async function setup(prisma: PrismaService) {
  const warehouse = await prisma.warehouse.create({
    data: { code: WH_CODE, name: 'Pilot Flow E2E Warehouse', address: 'CA/BC/Vancouver//1 Test Rd///V6B1A1' },
  });
  const customer = await prisma.customer.create({ data: { code: CUST_CODE, name: CUST_NAME } });
  await prisma.product.create({
    data: { sku: SKU, name: '试点流程测试商品', customerId: customer.id, barcode: BARCODE },
  });
  await prisma.location.create({ data: { code: LOC_CODE, zone: 'A', warehouseId: warehouse.id, status: 'EMPTY' } });

  const opLog = new OperationLogService(prisma);
  const cards = new RateCardsService(prisma, opLog);
  const freight = await cards.create({
    name: CARD_NAME, type: 'SHIPPING', carrier: CARRIER,
    effectiveAt: new Date(Date.UTC(2026, 0, 1)).toISOString(),
    items: [{ zone: 'Z1', tierBasis: 'WEIGHT_KG', rangeStart: 0, chargeUnit: 'PER_ORDER', unitPrice: 9 }],
    zones: [{ destination: 'V6B', zone: 'Z1' }],
  });
  await cards.activate(freight.id);
  await cards.assign({ customerId: customer.id, rateCardId: freight.id, priority: 10 });

  const usersService = new UsersService(prisma, opLog);
  const mkUser = async (key: string, role: 'CUSTOMER_SERVICE' | 'OPERATOR' | 'WAREHOUSE_ADMIN') => {
    const email = `${key}${EMAIL_SUFFIX}`;
    const { tempPassword } = await usersService.create(
      { email, name: `Pilot ${key}`, role, warehouseId: warehouse.id },
      FIXTURE_ACTOR,
    );
    return { email, password: tempPassword };
  };

  return {
    customerId: customer.id, customerName: CUST_NAME, warehouseId: warehouse.id, warehouseCode: WH_CODE,
    sku: SKU, barcode: BARCODE, locationCode: LOC_CODE, carrier: CARRIER,
    users: {
      cs: await mkUser('cs', 'CUSTOMER_SERVICE'),
      operator: await mkUser('operator', 'OPERATOR'),
      admin: await mkUser('admin', 'WAREHOUSE_ADMIN'),
    },
  };
}

async function counts(prisma: PrismaService) {
  const tables = await prisma.$queryRaw<Array<{ table_name: string }>>`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`;
  const result: Record<string, number> = {};
  for (const { table_name: name } of tables) {
    // The name comes from the catalog above, never from input.
    const [row] = await prisma.$queryRawUnsafe<Array<{ c: number }>>(`SELECT count(*)::int AS c FROM "${name}"`);
    result[name] = row.c;
  }
  return result;
}

async function main() {
  const commands: Record<string, (p: PrismaService) => Promise<unknown>> = { setup, cleanup, counts };
  const command = commands[process.argv[2]];
  if (!command) throw new Error('usage: pilot-flow-fixtures.ts setup | cleanup | counts');
  const prisma = new PrismaService();
  await prisma.$connect();
  const result = await command(prisma);
  await prisma.$disconnect();
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

main().catch((e) => {
  console.error('FIXTURE ERROR:', e?.message ?? e);
  process.exit(1);
});
