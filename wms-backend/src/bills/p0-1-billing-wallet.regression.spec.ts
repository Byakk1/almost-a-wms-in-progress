import { BadRequestException } from '@nestjs/common';
import { computeChargeableWeight } from '../billing-charges/dim-weight';
import { BillsService } from './bills.service';
import { OutboundOrdersService } from '../outbound-orders/outbound-orders.service';
import { PortalService } from '../portal/portal.service';

describe('P0-1 Billing Accuracy, DIM Weight & Prepaid Wallet Hold Regressions', () => {
  // ─── 1. Configurable DIM Weight & Exemption Ratio ────────────────────────
  describe('computeChargeableWeight()', () => {
    it('supports custom divisor (5000 vs 6000) and DIM exemption ratio (免泡比)', () => {
      // 60 x 40 x 30 cm = 72,000 cm3 -> /5000 = 14.4 kg; /6000 = 12.0 kg
      const std = computeChargeableWeight({
        actualWeightKg: 10,
        lengthCm: 60,
        widthCm: 40,
        heightCm: 30,
        dimDivisor: 5000,
      });
      expect(std.volumetricWeightKg).toBe(14.4);
      expect(std.chargeableWeightKg).toBe(14.4);
      expect(std.basis).toBe('VOLUMETRIC');
      expect(std.dimExempted).toBe(false);

      const ground = computeChargeableWeight({
        actualWeightKg: 10,
        lengthCm: 60,
        widthCm: 40,
        heightCm: 30,
        dimDivisor: 6000,
      });
      expect(ground.volumetricWeightKg).toBe(12);
      expect(ground.chargeableWeightKg).toBe(12);

      // Exemption ratio 1.5 -> 14.4 <= 10 * 1.5 (15) -> exempt, bills 10kg actual
      const exempt = computeChargeableWeight({
        actualWeightKg: 10,
        lengthCm: 60,
        widthCm: 40,
        heightCm: 30,
        dimDivisor: 5000,
        dimExemptionRatio: 1.5,
      });
      expect(exempt.dimExempted).toBe(true);
      expect(exempt.chargeableWeightKg).toBe(10);
      expect(exempt.basis).toBe('ACTUAL');

      // Exemption ratio 1.2 -> 14.4 > 10 * 1.2 (12) -> NOT exempt, bills 14.4kg
      const exceeded = computeChargeableWeight({
        actualWeightKg: 10,
        lengthCm: 60,
        widthCm: 40,
        heightCm: 30,
        dimDivisor: 5000,
        dimExemptionRatio: 1.2,
      });
      expect(exceeded.dimExempted).toBe(false);
      expect(exceeded.chargeableWeightKg).toBe(14.4);
      expect(exceeded.basis).toBe('VOLUMETRIC');
    });
  });

  // ─── 2. BillsService: PER_KG scaling, OUTBOUND_EXTRA_PICK, Fuel, ODA & FX ─
  describe('BillsService.compute() — PER_KG, Extra Pick, Fuel, ODA & FX', () => {
    it('scales PER_KG freight by weight, adds OUTBOUND_EXTRA_PICK, FuelSurchargeRate, ODA (FX converted), and skips duplicate PASS_THROUGH FUEL', async () => {
      const order = {
        id: 'ord-heavy-1',
        orderNo: 'OB-261215-0001',
        customerId: 'cust-1',
        warehouseId: 'wh-tor',
        status: 'SHIPPED',
        shippedAt: new Date('2026-12-15T15:00:00.000Z'),
        carrier: 'DemoExpress',
        trackingNo: 'TRK-H1',
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientZip: 'X1A 2B3',
        isOdaRemote: true,
        multiPackage: false,
        packageActualWeight: 120,
        packageBillingWeight: null,
        totalWeightKg: 120,
        packageLength: null,
        packageWidth: null,
        packageHeight: null,
        estimatedFreezeAmount: 250,
        freezeReleasedAt: null,
        warehouse: { code: 'WH-CA-TOR', address: 'CA/ON/Toronto//1 Main///M5V 1E3', timezone: 'UTC' },
        boxes: [],
        items: [{ requiredQty: 4, packedQty: 4, shippedQty: 4 }],
      };

      const prisma: any = {
        surcharge: {
          findMany: jest.fn(async () => [
            { code: 'FUEL', name: '燃油实报', calcType: 'PASS_THROUGH', value: null, taxable: true, carrier: 'DemoExpress', appliesTo: 'SHIPPING', note: null },
          ]),
        },
        taxRate: {
          findMany: jest.fn(async () => [
            { countryCode: 'CA', jurisdiction: 'ON', taxType: 'HST', ratePercent: 13 },
          ]),
        },
        dictionary: { findMany: jest.fn(async () => []) },
        outboundOrder: { findMany: jest.fn(async () => [order]) },
        receivingOrder: { findMany: jest.fn(async () => []) },
        returnOrder: { findMany: jest.fn(async () => []) },
        packagingConsumption: { findMany: jest.fn(async () => []) },
        fbaChargeRecord: { findMany: jest.fn(async () => []) },
        manualCharge: { findMany: jest.fn(async () => []) },
        fuelSurchargeRate: {
          findMany: jest.fn(async () => [
            {
              carrier: 'DemoExpress',
              ratePct: 10,
              effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
              effectiveTo: null,
            },
          ]),
        },
        odaRemoteArea: {
          findMany: jest.fn(async () => [
            {
              countryCode: 'CA',
              postalPrefix: 'X1A',
              carrierCode: '',
              surchargeAmount: 20, // USD 20 * (1.4 / 1.0) = CAD 28.00
              currency: 'USD',
              regionName: 'Yellowknife Remote',
            },
          ]),
        },
        currency: {
          findMany: jest.fn(async () => [
            { code: 'CAD', exchangeRateToBase: 1.0 },
            { code: 'USD', exchangeRateToBase: 1.4 },
          ]),
        },
        customer: {
          findUnique: jest.fn(async () => ({ customDimDivisor: null })),
        },
        inventorySnapshotRun: {
          findFirst: jest.fn(async () => null),
          findMany: jest.fn(async () => []),
        },
        inventoryDailySnapshot: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
        inventoryTransaction: { count: jest.fn(async () => 0) },
      };

      const rateCards: any = {
        resolveDimPolicy: jest.fn(async () => ({ dimDivisor: 5000, dimExemptionRatio: null })),
        quote: jest.fn(async (dto: any) => {
          if (dto.type === 'SHIPPING') {
            // PER_KG @ $1.50/kg -> quantity=120 => $180.00
            return {
              rateCardName: 'Demo Freight',
              currency: 'CAD',
              chargeUnit: 'PER_KG',
              quoteOnRequest: false,
              amount: Number((1.5 * (dto.quantity ?? 1)).toFixed(2)),
            };
          }
          if (dto.itemCode === 'OUTBOUND_HANDLING') {
            return {
              rateCardName: 'Demo Ops',
              currency: 'CAD',
              chargeUnit: 'PER_ORDER',
              quoteOnRequest: false,
              amount: 3.0,
            };
          }
          if (dto.itemCode === 'OUTBOUND_EXTRA_PICK') {
            // 3 extra pieces @ $0.50 = $1.50
            return {
              rateCardName: 'Demo Ops',
              currency: 'CAD',
              chargeUnit: 'PER_ITEM',
              quoteOnRequest: false,
              amount: Number((0.5 * (dto.quantity ?? 1)).toFixed(2)),
            };
          }
          throw new Error('unmatched');
        }),
      };

      const svc = new BillsService(prisma, rateCards, { log: jest.fn() } as any);
      const res = await (svc as any).compute('cust-1', '2026-12', [], [], undefined, 'CAD');

      // Shipping = 120 * 1.50 = 180.00 (NOT 1.50!)
      const shipLine = res.lines.find((l: any) => l.feeType === 'SHIPPING');
      expect(shipLine.totalAmount).toBe(180);

      // Extra pick = 3 * 0.50 = 1.50
      const extraPickLine = res.lines.find((l: any) => l.feeType === 'OUTBOUND_EXTRA_PICK');
      expect(extraPickLine.totalAmount).toBe(1.5);

      // Live FuelSurchargeRate = 10% of 180 = 18.00, and PASS_THROUGH FUEL skipped -> NOT provisional
      const fuelLine = res.lines.find((l: any) => l.feeType === 'FUEL_SURCHARGE');
      expect(fuelLine.totalAmount).toBe(18);
      expect(res.isProvisional).toBe(false);
      expect(res.pendingCodes).toEqual([]);

      // ODA = USD 20 -> CAD 28.00
      const odaLine = res.lines.find((l: any) => l.feeType === 'ODA_REMOTE');
      expect(odaLine.totalAmount).toBe(28);

      // Taxable subtotal = 180 + 3 + 1.5 + 18 + 28 = 230.50; ON HST 13% = 29.97; Total = 260.47
      expect(res.total).toBe(260.47);
      expect(res.billedFreezeOrderIds).toEqual(['ord-heavy-1']);
    });

    it('allocates bill-level PASS_THROUGH actuals 1x proportionally across multiple orders (never Nx)', async () => {
      const makeOrder = (id: string, orderNo: string, weight: number) => ({
        id,
        orderNo,
        customerId: 'cust-1',
        warehouseId: 'wh-tor',
        status: 'SHIPPED',
        shippedAt: new Date('2026-12-10T12:00:00.000Z'),
        carrier: 'LegacyCarrier',
        trackingNo: `TRK-${id}`,
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientZip: 'M5V 1E3',
        isOdaRemote: false,
        multiPackage: false,
        packageActualWeight: weight,
        packageBillingWeight: null,
        totalWeightKg: weight,
        packageLength: null,
        packageWidth: null,
        packageHeight: null,
        warehouse: { code: 'WH-CA-TOR', address: 'CA/ON/Toronto//1 Main///M5V 1E3', timezone: 'UTC' },
        boxes: [],
        items: [{ requiredQty: 1, packedQty: 1, shippedQty: 1 }],
      });

      const prisma: any = {
        surcharge: {
          findMany: jest.fn(async () => [
            { code: 'FUEL', name: '燃油实报', calcType: 'PASS_THROUGH', value: null, taxable: true, carrier: 'LegacyCarrier', appliesTo: 'SHIPPING', note: null },
          ]),
        },
        taxRate: {
          findMany: jest.fn(async () => [
            { countryCode: 'CA', jurisdiction: 'ON', taxType: 'HST', ratePercent: 10 },
          ]),
        },
        dictionary: { findMany: jest.fn(async () => []) },
        outboundOrder: {
          findMany: jest.fn(async () => [
            makeOrder('o1', 'OB-1', 1), // freight $25
            makeOrder('o2', 'OB-2', 3), // freight $75
          ]),
        },
        receivingOrder: { findMany: jest.fn(async () => []) },
        returnOrder: { findMany: jest.fn(async () => []) },
        packagingConsumption: { findMany: jest.fn(async () => []) },
        fbaChargeRecord: { findMany: jest.fn(async () => []) },
        manualCharge: { findMany: jest.fn(async () => []) },
        fuelSurchargeRate: { findMany: jest.fn(async () => []) },
        odaRemoteArea: { findMany: jest.fn(async () => []) },
        currency: { findMany: jest.fn(async () => [{ code: 'CAD', exchangeRateToBase: 1 }]) },
        customer: { findUnique: jest.fn(async () => ({ customDimDivisor: null })) },
        inventorySnapshotRun: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
        inventoryDailySnapshot: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
        inventoryTransaction: { count: jest.fn(async () => 0) },
      };

      const rateCards: any = {
        resolveDimPolicy: jest.fn(async () => ({ dimDivisor: 5000, dimExemptionRatio: null })),
        quote: jest.fn(async (dto: any) => {
          if (dto.type === 'SHIPPING') {
            return {
              rateCardName: 'Legacy Freight',
              currency: 'CAD',
              chargeUnit: 'PER_ORDER',
              quoteOnRequest: false,
              amount: dto.value === 1 ? 25 : 75,
            };
          }
          return {
            rateCardName: 'Ops',
            currency: 'CAD',
            chargeUnit: 'PER_ORDER',
            quoteOnRequest: false,
            amount: 0,
          };
        }),
      };

      const svc = new BillsService(prisma, rateCards, { log: jest.fn() } as any);
      const res = await (svc as any).compute('cust-1', '2026-12', [{ code: 'FUEL', amount: 100 }], [], undefined, 'CAD');

      const fuelLine = res.lines.find((l: any) => l.feeType === 'FUEL');
      // MUST equal 100.00 (1x bill total), NEVER 200.00 (2 orders x 100)!
      expect(fuelLine.totalAmount).toBe(100);
      expect(res.isProvisional).toBe(false);
      // Base 100 + Fuel 100 = 200; Tax 10% = 20; Total = 220
      expect(res.total).toBe(220);
    });
  });

  // ─── 3. OutboundOrdersService: Prepaid Wallet Hold Gate (ON_HOLD_FUNDS) ─
  describe('OutboundOrdersService.allocate() & cancel() — Wallet Hold Gate', () => {
    it('moves order to ON_HOLD_FUNDS when funds are insufficient, allocates & freezes after top-up, and releases freeze on cancel', async () => {
      const customerState = {
        id: 'cust-1',
        code: 'CUST001',
        name: 'Prepaid Seller',
        balance: 10,
        frozenBalance: 0,
        creditLimit: 0,
        billingCurrency: 'CAD',
        customDimDivisor: null,
        enforcePrepaidHold: true,
      };
      const orderState: any = {
        id: 'ord-1',
        orderNo: 'OB-261218-0001',
        customerId: 'cust-1',
        warehouseId: 'wh-1',
        status: 'PENDING',
        carrier: 'DemoExpress',
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientZip: 'M5V 1E3',
        isOdaRemote: false,
        totalWeightKg: 2,
        estimatedFreezeAmount: 0,
        freezeCurrency: null,
        freezeReleasedAt: null,
        shippedAt: null,
        warehouse: { code: 'WH-CA-TOR', address: 'CA/ON/Toronto' },
        items: [{ id: 'oi-1', productId: 'p-1', requiredQty: 1, pickedQty: 0, product: { sku: 'SKU-1', weight: 2 } }],
      };
      const invState = {
        id: 'inv-1',
        warehouseId: 'wh-1',
        customerId: 'cust-1',
        productId: 'p-1',
        locationId: 'loc-1',
        batchNo: 'B1',
        availableQty: 5,
        frozenQty: 0,
        totalQty: 5,
        inventoryStatus: 'QUALIFIED',
      };
      const allocations: any[] = [];

      const tx: any = {
        $executeRaw: jest.fn(async () => 0),
        customer: {
          findUnique: jest.fn(async () => ({ ...customerState })),
          update: jest.fn(async ({ data }) => {
            if (data.frozenBalance?.increment !== undefined) {
              customerState.frozenBalance += data.frozenBalance.increment;
            } else if (typeof data.frozenBalance === 'number') {
              customerState.frozenBalance = data.frozenBalance;
            }
            return { ...customerState };
          }),
        },
        outboundOrder: {
          findUnique: jest.fn(async () => ({ ...orderState })),
          findUniqueOrThrow: jest.fn(async () => ({ ...orderState })),
          update: jest.fn(async ({ data }) => {
            Object.assign(orderState, data);
            return { ...orderState };
          }),
          updateMany: jest.fn(async ({ where, data }) => {
            if (where?.status?.in && !where.status.in.includes(orderState.status)) return { count: 0 };
            if (where?.freezeReleasedAt === null && orderState.freezeReleasedAt !== null) return { count: 0 };
            Object.assign(orderState, data);
            return { count: 1 };
          }),
        },
        outboundItem: {
          findMany: jest.fn(async () => [
            { ...orderState.items[0], allocations: [...allocations] },
          ]),
        },
        outboundAllocation: {
          create: jest.fn(async ({ data }) => {
            const row = { id: `al-${allocations.length + 1}`, ...data };
            allocations.push(row);
            return row;
          }),
          delete: jest.fn(async ({ where }) => {
            const idx = allocations.findIndex((a) => a.id === where.id);
            if (idx >= 0) allocations.splice(idx, 1);
            return {};
          }),
        },
        outboundException: { findFirst: jest.fn(async () => null) },
        waveOrder: { findMany: jest.fn(async () => []) },
        box: { deleteMany: jest.fn(async () => ({ count: 0 })) },
        inventory: {
          findMany: jest.fn(async () => [{ ...invState }]),
          findUniqueOrThrow: jest.fn(async () => ({ ...invState })),
          updateMany: jest.fn(async ({ data }) => {
            if (data.availableQty?.decrement) invState.availableQty -= data.availableQty.decrement;
            if (data.availableQty?.increment) invState.availableQty += data.availableQty.increment;
            if (data.frozenQty?.increment) invState.frozenQty += data.frozenQty.increment;
            if (data.frozenQty?.decrement) invState.frozenQty -= data.frozenQty.decrement;
            return { count: 1 };
          }),
        },
        currency: { findMany: jest.fn(async () => [{ code: 'CAD', exchangeRateToBase: 1 }]) },
        dictionary: { findMany: jest.fn(async () => []) },
        fuelSurchargeRate: { findFirst: jest.fn(async () => null) },
      };

      const prisma: any = {
        $transaction: jest.fn(async (fn: any) => fn(tx)),
        outboundOrder: { findUnique: jest.fn(async () => ({ ...orderState })) },
      };
      const rateCards: any = {
        resolveDimPolicy: jest.fn(async () => ({ dimDivisor: 5000, dimExemptionRatio: null })),
        quote: jest.fn(async (dto: any) => ({
          rateCardName: 'Std',
          currency: 'CAD',
          chargeUnit: 'PER_ORDER',
          quoteOnRequest: false,
          amount: dto.type === 'SHIPPING' ? 20 : 5, // Total estimated = $25
        })),
      };

      const svc = new OutboundOrdersService(
        prisma,
        { log: jest.fn() } as any,
        { record: jest.fn() } as any,
        undefined,
        undefined,
        undefined,
        rateCards,
      );

      // Step 1: Balance $10 < Estimated $25 -> held as ON_HOLD_FUNDS, inventory untouched!
      const held: any = await svc.allocate('ord-1');
      expect(held.status).toBe('ON_HOLD_FUNDS');
      expect(held.heldForFunds).toBe(true);
      expect(held.requiredAmount).toBe(25);
      expect(invState.availableQty).toBe(5);
      expect(customerState.frozenBalance).toBe(0);

      // Step 2: releaseFundsHold while still underfunded throws 400
      await expect(svc.releaseFundsHold('ord-1')).rejects.toThrow(BadRequestException);

      // Step 3: Customer tops up to $100 -> releaseFundsHold allocates & freezes $25
      customerState.balance = 100;
      const released: any = await svc.releaseFundsHold('ord-1');
      expect(released.status).toBe('ALLOCATED');
      expect(invState.availableQty).toBe(4);
      expect(invState.frozenQty).toBe(1);
      expect(customerState.frozenBalance).toBe(25);
      expect(orderState.estimatedFreezeAmount).toBe(25);

      // Step 4: Cancel order -> releases inventory AND releases $25 frozenBalance back to 0
      const cancelled: any = await svc.cancel('ord-1');
      expect(cancelled.status).toBe('CANCELLED');
      expect(invState.availableQty).toBe(5);
      expect(invState.frozenQty).toBe(0);
      expect(customerState.frozenBalance).toBe(0);
      expect(orderState.estimatedFreezeAmount).toBe(0);
    });
  });

  // ─── 4. BillsService.generateMonthlyBill(): Atomic Freeze Release ────────
  describe('BillsService.generateMonthlyBill() — Atomic Frozen Balance Release', () => {
    it('releases order frozenBalance and stamps freezeReleasedAt atomically while deducting bill total from balance', async () => {
      const customerState = {
        id: 'cust-1',
        name: 'Prepaid Seller',
        balance: 500,
        frozenBalance: 120,
        billingCurrency: 'CAD',
        customDimDivisor: null,
      };
      const orderState: any = {
        id: 'ord-billed-1',
        orderNo: 'OB-261215-0099',
        customerId: 'cust-1',
        warehouseId: 'wh-tor',
        status: 'SHIPPED',
        shippedAt: new Date('2026-12-15T15:00:00.000Z'),
        carrier: 'DemoExpress',
        trackingNo: 'TRK-99',
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientZip: 'M5V 1E3',
        isOdaRemote: false,
        multiPackage: false,
        packageActualWeight: 5,
        packageBillingWeight: null,
        totalWeightKg: 5,
        packageLength: null,
        packageWidth: null,
        packageHeight: null,
        estimatedFreezeAmount: 120,
        freezeReleasedAt: null,
        warehouse: { code: 'WH-CA-TOR', address: 'CA/ON/Toronto//1 Main///M5V 1E3', timezone: 'UTC' },
        boxes: [],
        items: [{ requiredQty: 1, packedQty: 1, shippedQty: 1 }],
      };
      const txLog: any[] = [];

      const tx: any = {
        customerBill: {
          findFirst: jest.fn(async () => null),
          create: jest.fn(async ({ data }) => ({ id: 'bill-1', ...data, items: data.items?.create ?? [] })),
        },
        manualCharge: { updateMany: jest.fn(async () => ({ count: 0 })) },
        outboundOrder: {
          findMany: jest.fn(async () =>
            orderState.freezeReleasedAt === null ? [{ id: orderState.id, estimatedFreezeAmount: orderState.estimatedFreezeAmount }] : [],
          ),
          updateMany: jest.fn(async ({ data }) => {
            if (data.freezeReleasedAt) orderState.freezeReleasedAt = data.freezeReleasedAt;
            return { count: 1 };
          }),
        },
        customer: {
          findUnique: jest.fn(async () => ({ ...customerState })),
          update: jest.fn(async ({ data }) => {
            if (typeof data.frozenBalance === 'number') {
              customerState.frozenBalance = data.frozenBalance;
            }
            if (data.balance?.increment !== undefined) {
              customerState.balance = Number((customerState.balance + data.balance.increment).toFixed(2));
            }
            return { ...customerState };
          }),
        },
        $queryRaw: jest.fn(async () => {
          const before = customerState.balance;
          return [{ balance: before }];
        }),
        customerTransaction: {
          create: jest.fn(async ({ data }) => {
            txLog.push(data);
            return data;
          }),
        },
      };

      const prisma: any = {
        $transaction: jest.fn(async (fn: any) => fn(tx)),
        customer: { findUnique: jest.fn(async () => ({ ...customerState })) },
        customerBill: { findFirst: jest.fn(async () => null) },
        surcharge: { findMany: jest.fn(async () => []) },
        taxRate: { findMany: jest.fn(async () => []) },
        dictionary: { findMany: jest.fn(async () => []) },
        outboundOrder: { findMany: jest.fn(async () => [{ ...orderState }]) },
        receivingOrder: { findMany: jest.fn(async () => []) },
        returnOrder: { findMany: jest.fn(async () => []) },
        packagingConsumption: { findMany: jest.fn(async () => []) },
        fbaChargeRecord: { findMany: jest.fn(async () => []) },
        manualCharge: { findMany: jest.fn(async () => []) },
        fuelSurchargeRate: { findMany: jest.fn(async () => []) },
        odaRemoteArea: { findMany: jest.fn(async () => []) },
        currency: { findMany: jest.fn(async () => [{ code: 'CAD', exchangeRateToBase: 1 }]) },
        inventorySnapshotRun: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
        inventoryDailySnapshot: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
        inventoryTransaction: { count: jest.fn(async () => 0) },
      };

      const rateCards: any = {
        resolveDimPolicy: jest.fn(async () => ({ dimDivisor: 5000, dimExemptionRatio: null })),
        quote: jest.fn(async (dto: any) => ({
          rateCardName: 'Std',
          currency: 'CAD',
          chargeUnit: 'PER_ORDER',
          quoteOnRequest: false,
          amount: dto.type === 'SHIPPING' ? 100 : 10, // Total bill = $110
        })),
      };

      const svc = new BillsService(prisma, rateCards, { log: jest.fn() } as any);
      jest.spyOn(svc as any, 'moveBalance').mockImplementation(async (_tx: any, _cid: any, delta: any) => {
        const before = customerState.balance;
        customerState.balance = Number((customerState.balance + Number(delta)).toFixed(2));
        return { before, after: customerState.balance };
      });

      const bill: any = await svc.generateMonthlyBill('cust-1', '2026-12');

      expect(bill.amount).toBe(110);
      expect(customerState.balance).toBe(390); // 500 - 110
      expect(customerState.frozenBalance).toBe(0); // 120 hold released!
      expect(orderState.freezeReleasedAt).toBeInstanceOf(Date);
      expect(txLog).toHaveLength(1);
      expect(txLog[0].amount).toBe(-110);
      expect(txLog[0].balanceBefore).toBe(500);
      expect(txLog[0].balanceAfter).toBe(390);
    });
  });

  // ─── 6. Review Follow-up Hardening: PER_ITEM Freight, Missing FX Fail-Closed, Inbound DIM + Over-Receipt Fee, Portal Prepaid 0-Balance Guard ─
  describe('Review Follow-up Hardening (P0-1 & P1-2 residuals)', () => {
    it('scales PER_ITEM freight by totalPieces, fails closed on missing FX rate, and bills inbound volumetric weight + OVER_RECEIPT_COUNT fee', async () => {
      const order = {
        id: 'ord-per-item',
        orderNo: 'OB-261218-0001',
        customerId: 'cust-1',
        warehouseId: 'wh-tor',
        status: 'SHIPPED',
        shippedAt: new Date('2026-12-18T12:00:00Z'),
        carrier: 'DemoExpress',
        recipientCountry: 'CA',
        recipientProvince: 'ON',
        recipientZip: 'M5V 1E3',
        multiPackage: false,
        packageActualWeight: 2,
        packageBillingWeight: null,
        totalWeightKg: 2,
        warehouse: { code: 'WH-CA-TOR', address: 'CA/ON/Toronto//1 Main///M5V 1E3', timezone: 'UTC' },
        boxes: [],
        items: [{ requiredQty: 5, packedQty: 5, shippedQty: 5 }],
      };

      const receipt = {
        id: 'rc-dim-1',
        receivingNo: 'IN-261218-0001',
        customerId: 'cust-1',
        warehouseId: 'wh-tor',
        storageType: 'FBA',
        status: 'COMPLETED',
        completedAt: new Date('2026-12-18T12:00:00Z'),
        updatedAt: new Date('2026-12-18T12:00:00Z'),
        warehouse: { address: 'CA/ON/Toronto//1 Main///M5V 1E3', timezone: 'UTC' },
        items: [
          {
            receivedQty: 2,
            overReceivedQty: 3,
            // Actual 5kg each; Volumetric 50*40*30/5000 = 12kg each -> chargeable = 24kg total!
            product: { weight: 5, length: 50, width: 40, height: 30 },
          },
        ],
      };

      const prisma: any = {
        customer: { findUnique: jest.fn(async () => ({ billingCurrency: 'CAD', customDimDivisor: null })) },
        surcharge: { findMany: jest.fn(async () => []) },
        taxRate: { findMany: jest.fn(async () => []) },
        dictionary: { findMany: jest.fn(async () => []) },
        outboundOrder: { findMany: jest.fn(async () => [order]) },
        receivingOrder: { findMany: jest.fn(async () => [receipt]) },
        returnOrder: { findMany: jest.fn(async () => []) },
        packagingConsumption: { findMany: jest.fn(async () => []) },
        fbaChargeRecord: { findMany: jest.fn(async () => []) },
        manualCharge: {
          findMany: jest.fn(async () => [
            // Cross-currency USD charge with NO USD rate in currency table -> must fail closed (amount = 0 + warning)!
            {
              id: 'mc-usd-missing-fx',
              chargeNo: 'MC-USD-1',
              chargeDate: new Date('2026-12-18T12:00:00Z'),
              amount: 100,
              currency: 'USD',
              taxable: false,
              chargeType: 'OTHER',
              description: 'Unconvertible USD charge',
              warehouse: null,
            },
          ]),
        },
        fuelSurchargeRate: { findMany: jest.fn(async () => []) },
        odaRemoteArea: { findMany: jest.fn(async () => []) },
        currency: { findMany: jest.fn(async () => [{ code: 'CAD', exchangeRateToBase: 1 }]) },
        inventorySnapshotRun: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
        inventoryDailySnapshot: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
        inventoryTransaction: { count: jest.fn(async () => 0) },
      };

      let inboundQuotedWeight = 0;
      const rateCards: any = {
        resolveDimPolicy: jest.fn(async () => ({ dimDivisor: 5000, dimExemptionRatio: null })),
        quote: jest.fn(async (dto: any) => {
          if (dto.type === 'SHIPPING') {
            return {
              rateCardName: 'Per-Item Freight',
              currency: 'CAD',
              chargeUnit: 'PER_ITEM',
              quoteOnRequest: false,
              amount: 2.0 * (dto.quantity ?? 1), // 5 pcs * $2.00 = $10.00
            };
          }
          if (dto.itemCode === 'OUTBOUND_HANDLING') {
            return { rateCardName: 'Std', currency: 'CAD', chargeUnit: 'PER_ORDER', quoteOnRequest: false, amount: 3.0 };
          }
          if (dto.itemCode === 'FBA_INBOUND_HANDLING') {
            inboundQuotedWeight = dto.value;
            return {
              rateCardName: 'FBA In',
              currency: 'CAD',
              chargeUnit: 'PER_KG',
              quoteOnRequest: false,
              amount: 0.5 * (dto.quantity ?? 1), // 24kg * $0.50 = $12.00
            };
          }
          if (dto.itemCode === 'OVER_RECEIPT_COUNT') {
            return {
              rateCardName: 'Extra',
              currency: 'CAD',
              chargeUnit: 'PER_ITEM',
              quoteOnRequest: false,
              amount: 1.5 * (dto.quantity ?? 1), // 3 over-received pcs * $1.50 = $4.50
            };
          }
          throw new Error('No card');
        }),
      };

      const svc = new BillsService(prisma, rateCards, { log: jest.fn() } as any);
      const res = await (svc as any).compute('cust-1', '2026-12', [], []);

      const shipLine = res.lines.find((l: any) => l.feeType === 'SHIPPING');
      expect(shipLine.totalAmount).toBe(10); // 5 items * $2.00 (was wrongly $2.00 before fix)

      expect(inboundQuotedWeight).toBe(24); // volumetric 12kg * 2 pcs > actual 5kg * 2 pcs
      const inLine = res.lines.find((l: any) => l.feeType === 'FBA_INBOUND_HANDLING');
      expect(inLine.totalAmount).toBe(12);

      const overLine = res.lines.find((l: any) => l.feeType === 'OVER_RECEIPT_COUNT');
      expect(overLine.totalAmount).toBe(4.5);

      // Missing FX USD manual charge MUST NOT silently add 100 USD into CAD total
      const mcLine = res.lines.find((l: any) => l.feeType === 'MANUAL_RECEIVABLE');
      expect(mcLine?.totalAmount ?? 0).toBe(0);
      expect(res.warnings.some((w: string) => w.includes('跨币种汇率缺失（USD → CAD）'))).toBe(true);
    });

    it('blocks Portal self-service order creation when prepaid customer has 0 available funds (balance=0, creditLimit=0)', async () => {
      const prisma: any = {
        customer: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'cust-zero',
            balance: 0,
            frozenBalance: 0,
            creditLimit: 0,
            billingCurrency: 'CAD',
            enforcePrepaidHold: true,
          }),
        },
      };
      const portal = new PortalService(prisma, {} as any, {} as any, {} as any);
      await expect(
        portal.createOutboundOrder('cust-zero', {
          warehouseId: 'wh-1',
          recipientName: 'Test Buyer',
          items: [{ productId: 'p-1', requiredQty: 1 }],
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
