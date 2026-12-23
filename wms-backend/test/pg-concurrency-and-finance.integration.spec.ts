import path from 'node:path';
import dotenv from 'dotenv';
import { ConflictException } from '@nestjs/common';
import { PrismaService } from '../src/prisma/prisma.service';
import { OperationLogService } from '../src/common/operation-log.service';
import { InventoryTransactionService } from '../src/common/inventory-transaction.service';
import { RateCardsService } from '../src/rate-cards/rate-cards.service';
import { OutboundOrdersService } from '../src/outbound-orders/outbound-orders.service';
import { BillsService } from '../src/bills/bills.service';

// Load local .env without overriding CI-provided environment variables.
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const TEST_DB_URL = process.env.DATABASE_URL_TEST?.trim();
const PROD_DB_URL = process.env.DATABASE_URL?.trim();

if (!TEST_DB_URL) {
  throw new Error(
    'DATABASE_URL_TEST is required for real PostgreSQL integration tests. Refusing to run without an isolated test DB.',
  );
}
if (PROD_DB_URL && TEST_DB_URL === PROD_DB_URL && process.env.ALLOW_SAME_TEST_DB !== '1') {
  throw new Error(
    'SAFETY ABORT: DATABASE_URL_TEST equals DATABASE_URL. Point DATABASE_URL_TEST to a dedicated test database.',
  );
}

// Force PrismaService to connect exclusively to DATABASE_URL_TEST.
process.env.DATABASE_URL = TEST_DB_URL;

describe('Real PostgreSQL Integration & Concurrency Invariants (PRD-313)', () => {
  let prisma: PrismaService;
  let opLog: OperationLogService;
  let invTx: InventoryTransactionService;
  let rateCards: RateCardsService;
  let outboundSvc: OutboundOrdersService;
  let billsSvc: BillsService;

  const runTag = `IT${Date.now().toString(36).toUpperCase()}`;
  const createdCustomerIds: string[] = [];
  const createdWarehouseIds: string[] = [];
  const createdRateCardIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    opLog = new OperationLogService(prisma);
    invTx = new InventoryTransactionService(prisma);
    rateCards = new RateCardsService(prisma, opLog);
    outboundSvc = new OutboundOrdersService(
      prisma,
      opLog,
      invTx,
      undefined,
      undefined,
      undefined,
      rateCards,
    );
    billsSvc = new BillsService(prisma, rateCards, opLog);

    // Ensure USD base currency exists for FX & billing math
    await prisma.currency.upsert({
      where: { code: 'USD' },
      update: { isBase: true, isActive: true, exchangeRateToBase: 1 },
      create: { code: 'USD', nameEn: 'US Dollar', nameZh: '美元', symbol: '$', isBase: true, isActive: true, exchangeRateToBase: 1 },
    });
  });

  afterAll(async () => {
    try {
      if (createdCustomerIds.length > 0) {
        const orders = await prisma.outboundOrder.findMany({
          where: { customerId: { in: createdCustomerIds } },
          select: { id: true },
        });
        const orderIds = orders.map((o) => o.id);
        if (orderIds.length > 0) {
          await prisma.outboundAllocation.deleteMany({ where: { outboundItem: { outboundOrderId: { in: orderIds } } } });
          await prisma.box.deleteMany({ where: { outboundOrderId: { in: orderIds } } });
          await prisma.outboundItem.deleteMany({ where: { outboundOrderId: { in: orderIds } } });
          await prisma.orderLabel.deleteMany({ where: { outboundOrderId: { in: orderIds } } });
          await prisma.outboundOrder.deleteMany({ where: { id: { in: orderIds } } });
        }

        const bills = await prisma.customerBill.findMany({
          where: { customerId: { in: createdCustomerIds } },
          select: { id: true },
        });
        const billIds = bills.map((b) => b.id);
        if (billIds.length > 0) {
          await prisma.billChargeDetail.deleteMany({ where: { billId: { in: billIds } } });
          await prisma.customerBill.deleteMany({ where: { id: { in: billIds } } });
        }

        await prisma.productSerial.deleteMany({ where: { customerId: { in: createdCustomerIds } } });
        await prisma.inventory.deleteMany({
          where: { customerId: { in: createdCustomerIds } },
        });
        await prisma.customerRateCard.deleteMany({ where: { customerId: { in: createdCustomerIds } } });
      }
      if (createdRateCardIds.length > 0) {
        await prisma.shippingZone.deleteMany({ where: { rateCardId: { in: createdRateCardIds } } });
        await prisma.rateCardItem.deleteMany({ where: { rateCardId: { in: createdRateCardIds } } });
        await prisma.rateCard.deleteMany({ where: { id: { in: createdRateCardIds } } });
      }
      // Note: InventoryTransaction, CustomerTransaction, OperationLog are append-only via DB triggers,
      // so test products/customers/warehouses (uniquely prefixed with runTag) remain safely archived in DATABASE_URL_TEST.
    } finally {
      await prisma.$disconnect();
    }
  });

  it('verifies PostgreSQL schema parity, additive SQL ledger, and multi-tenant ProductSerial unique constraint', async () => {
    const indexes = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN ('ProductSerial_customerId_productId_serialNo_key', 'ProductSerial_serialNo_key')
    `;
    const names = new Set(indexes.map((r) => r.indexname));
    expect(names.has('ProductSerial_customerId_productId_serialNo_key')).toBe(true);
    expect(names.has('ProductSerial_serialNo_key')).toBe(false);

    const wh = await prisma.warehouse.create({
      data: { code: `${runTag}-WH0`, name: `${runTag} Serial WH`, isActive: true, timezone: 'UTC' },
    });
    createdWarehouseIds.push(wh.id);

    const [custA, custB] = await Promise.all([
      prisma.customer.create({
        data: { code: `${runTag}-SA`, name: `${runTag} Tenant A`, billingCurrency: 'USD', settlementType: 'POSTPAID' },
      }),
      prisma.customer.create({
        data: { code: `${runTag}-SB`, name: `${runTag} Tenant B`, billingCurrency: 'USD', settlementType: 'POSTPAID' },
      }),
    ]);
    createdCustomerIds.push(custA.id, custB.id);

    const [prodA, prodB] = await Promise.all([
      prisma.product.create({ data: { customerId: custA.id, sku: `${runTag}-SKU`, name: 'Shared SKU A' } }),
      prisma.product.create({ data: { customerId: custB.id, sku: `${runTag}-SKU`, name: 'Shared SKU B' } }),
    ]);

    const sharedSerial = `${runTag}-SN-0001`;
    await prisma.productSerial.create({
      data: { warehouseId: wh.id, customerId: custA.id, productId: prodA.id, serialNo: sharedSerial, status: 'IN_STOCK' },
    });
    // Different customer can register identical serialNo without conflict
    await prisma.productSerial.create({
      data: { warehouseId: wh.id, customerId: custB.id, productId: prodB.id, serialNo: sharedSerial, status: 'IN_STOCK' },
    });
    // Same customer + same product + same serialNo must be rejected by PostgreSQL unique index
    await expect(
      prisma.productSerial.create({
        data: { warehouseId: wh.id, customerId: custA.id, productId: prodA.id, serialNo: sharedSerial, status: 'IN_STOCK' },
      }),
    ).rejects.toThrow();
  });

  it('prevents inventory oversell under concurrent OutboundOrdersService.allocate() calls on real PostgreSQL', async () => {
    const wh = await prisma.warehouse.create({
      data: { code: `${runTag}-WH1`, name: `${runTag} Race WH`, isActive: true, timezone: 'UTC' },
    });
    createdWarehouseIds.push(wh.id);

    const loc = await prisma.location.create({
      data: { warehouseId: wh.id, code: `${runTag}-A01`, locationType: 'PICK', zone: 'A' },
    });

    const cust = await prisma.customer.create({
      data: {
        code: `${runTag}-RC`,
        name: `${runTag} Race Customer`,
        billingCurrency: 'USD',
        settlementType: 'POSTPAID',
        enforcePrepaidHold: false,
        creditLimit: 5000,
      },
    });
    createdCustomerIds.push(cust.id);

    const prod = await prisma.product.create({
      data: { customerId: cust.id, sku: `${runTag}-HOT`, name: 'Constrained Hot SKU', weight: 0.5 },
    });

    // Seed exactly 10 available units in 1 bin
    const inv = await prisma.inventory.create({
      data: {
        warehouseId: wh.id,
        customerId: cust.id,
        productId: prod.id,
        locationId: loc.id,
        totalQty: 10,
        availableQty: 10,
        frozenQty: 0,
      },
    });

    // Create 5 competing orders, each requesting 3 units (total demand = 15 > 10 available)
    const orders: Array<{ id: string }> = [];
    for (let i = 0; i < 5; i += 1) {
      const created = await outboundSvc.create({
        customerId: cust.id,
        warehouseId: wh.id,
        recipientName: `Buyer ${i}`,
        recipientAddress1: '100 Main St',
        recipientCity: 'Los Angeles',
        recipientProvince: 'CA',
        recipientZip: '90001',
        recipientCountry: 'US',
        items: [{ productId: prod.id, requiredQty: 3 }],
      } as any);
      orders.push(created);
    }

    // Fire all 5 allocations concurrently against real PostgreSQL!
    const settled = await Promise.allSettled(orders.map((o) => outboundSvc.allocate(o.id)));
    const succeeded = settled.filter(
      (r) => r.status === 'fulfilled' && (r.value as any)?.status === 'ALLOCATED',
    );
    const failed = settled.filter((r) => r.status === 'rejected');

    // Under real PG concurrent CAS contention: 1..3 orders succeed, NEVER > 3 (zero oversell!),
    // and frozenQty must equal succeeded.length * 3 with exact totalQty conservation.
    expect(succeeded.length).toBeGreaterThanOrEqual(1);
    expect(succeeded.length).toBeLessThanOrEqual(3);
    expect(succeeded.length + failed.length).toBe(5);

    const invAfter = await prisma.inventory.findUniqueOrThrow({ where: { id: inv.id } });
    expect(invAfter.totalQty).toBe(10);
    expect(invAfter.frozenQty).toBe(succeeded.length * 3);
    expect(invAfter.availableQty).toBe(10 - succeeded.length * 3);
    expect(invAfter.availableQty).toBeGreaterThanOrEqual(1);
    expect(invAfter.availableQty + invAfter.frozenQty).toBe(invAfter.totalQty);
  });

  it('enforces end-to-end Prepaid wallet freeze, shipment, monthly bill generation, finalize & exact balance conservation on real PostgreSQL', async () => {
    const wh = await prisma.warehouse.create({
      data: {
        code: `${runTag}-WH2`,
        name: `${runTag} Billing WH`,
        isActive: true,
        timezone: 'UTC',
        unitSystem: 'METRIC',
      },
    });
    createdWarehouseIds.push(wh.id);

    const loc = await prisma.location.create({
      data: { warehouseId: wh.id, code: `${runTag}-B01`, locationType: 'PICK', zone: 'B' },
    });

    const cust = await prisma.customer.create({
      data: {
        code: `${runTag}-PRE`,
        name: `${runTag} Prepaid Brand`,
        billingCurrency: 'USD',
        settlementType: 'PREPAID',
        enforcePrepaidHold: true,
        balance: 100, // $100 prepaid wallet deposit
        frozenBalance: 0,
        creditLimit: 0,
      },
    });
    createdCustomerIds.push(cust.id);

    // Create active SELL rate cards covering FULFILLMENT (OUTBOUND_HANDLING $3/order) and SHIPPING (UPS $7/order)
    const rcFulfillment = await prisma.rateCard.create({
      data: {
        name: `${runTag} Standard Fulfillment SELL`,
        type: 'FULFILLMENT',
        cardRole: 'SELL',
        status: 'ACTIVE',
        currency: 'USD',
        unitSystem: 'METRIC',
        dimDivisor: 5000,
        effectiveAt: new Date('2025-01-01T00:00:00Z'),
        items: {
          create: [
            {
              itemCode: 'OUTBOUND_HANDLING',
              itemName: 'Order Handling',
              tierBasis: 'WEIGHT_KG',
              chargeUnit: 'PER_ORDER',
              rangeStart: 0,
              rangeEnd: 50,
              unitPrice: 3,
              minFee: 0,
            },
          ],
        },
      },
    });
    const rcShipping = await prisma.rateCard.create({
      data: {
        name: `${runTag} Standard Shipping SELL`,
        type: 'SHIPPING',
        carrier: 'UPS',
        cardRole: 'SELL',
        status: 'ACTIVE',
        currency: 'USD',
        unitSystem: 'METRIC',
        dimDivisor: 5000,
        effectiveAt: new Date('2025-01-01T00:00:00Z'),
        zones: {
          create: [{ destination: '941', zone: 'Z1' }],
        },
        items: {
          create: [
            {
              itemCode: null,
              itemName: 'Standard Ground',
              zone: 'Z1',
              tierBasis: 'WEIGHT_KG',
              chargeUnit: 'PER_ORDER',
              rangeStart: 0,
              rangeEnd: 10,
              unitPrice: 7,
              minFee: 0,
            },
          ],
        },
      },
    });
    createdRateCardIds.push(rcFulfillment.id, rcShipping.id);

    await prisma.customerRateCard.createMany({
      data: [
        { customerId: cust.id, rateCardId: rcFulfillment.id, priority: 10 },
        { customerId: cust.id, rateCardId: rcShipping.id, priority: 10 },
      ],
    });

    const prod = await prisma.product.create({
      data: { customerId: cust.id, sku: `${runTag}-WIDGET`, name: 'Prepaid Widget', weight: 1.0 },
    });

    await prisma.inventory.create({
      data: {
        warehouseId: wh.id,
        customerId: cust.id,
        productId: prod.id,
        locationId: loc.id,
        totalQty: 5,
        availableQty: 5,
        frozenQty: 0,
      },
    });

    // 1. Create & allocate prepaid order -> wallet must freeze estimated $10 ($3 handle + $7 shipping)
    const order = await outboundSvc.create({
      customerId: cust.id,
      warehouseId: wh.id,
      carrier: 'UPS',
      recipientName: 'Jane Customer',
      recipientAddress1: '200 Market St',
      recipientCity: 'San Francisco',
      recipientProvince: 'CA',
      recipientZip: '94105',
      recipientCountry: 'US',
      items: [{ productId: prod.id, requiredQty: 1 }],
    } as any);

    const allocated = await outboundSvc.allocate(order.id);
    expect(allocated.status).toBe('ALLOCATED');

    const custAfterAlloc = await prisma.customer.findUniqueOrThrow({ where: { id: cust.id } });
    expect(Number(custAfterAlloc.frozenBalance)).toBeGreaterThan(0);

    // 2. Pick -> Pack -> Ship
    await outboundSvc.startPicking(order.id);
    await outboundSvc.pick(order.id, { sku: prod.sku, locationCode: loc.code, qty: 1 } as any);
    await outboundSvc.completePicking(order.id);

    await outboundSvc.startPacking(order.id);
    await outboundSvc.pack(order.id, { sku: prod.sku, qty: 1 } as any);
    await outboundSvc.completePacking(order.id, {
      actualWeightKg: 1.0,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
    } as any);

    const shipped = await outboundSvc.ship(order.id, {
      carrier: 'UPS',
      trackingNo: `${runTag}-TRK-001`,
    } as any);
    expect(shipped.status).toBe('SHIPPED');
    expect(shipped.shippedAt).toBeTruthy();

    // 3. Generate monthly bill for current UTC period & verify exact deduction + duplicate guard + markPaid settlement
    const now = new Date();
    const period = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const bill = await billsSvc.generateMonthlyBill(cust.id, period);
    expect(Number(bill.amount)).toBeGreaterThanOrEqual(10);

    // Duplicate bill generation for the same customer + period must be rejected with 409 Conflict
    await expect(billsSvc.generateMonthlyBill(cust.id, period)).rejects.toThrow(ConflictException);

    const custAfterBill = await prisma.customer.findUniqueOrThrow({ where: { id: cust.id } });
    // Prepaid balance conserved: initial $100 minus billed amount, with frozenBalance released to 0 on ship()
    const expectedAfterBill = Number((100 - Number(bill.amount)).toFixed(2));
    expect(Number(custAfterBill.balance)).toBeCloseTo(expectedAfterBill, 2);
    expect(Number(custAfterBill.frozenBalance)).toBe(0);

    // 4. Mark bill paid -> credits back bill.amount so balance returns to $100.00
    const paid = await billsSvc.markPaid(bill.id);
    expect(paid.status).toBe('paid');
    const custAfterPaid = await prisma.customer.findUniqueOrThrow({ where: { id: cust.id } });
    expect(Number(custAfterPaid.balance)).toBeCloseTo(100, 2);
  });
});
