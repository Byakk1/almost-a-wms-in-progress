import { BadRequestException } from '@nestjs/common';
import { OutboundOrdersService } from './outbound-orders.service';

describe('OutboundOrdersService (Phase 1 extensions)', () => {
  const makeSvc = () => {
    const prisma: any = {
      outboundOrder: { findUnique: jest.fn(), update: jest.fn() },
      orderLabel: { create: jest.fn(), findMany: jest.fn() },
      $transaction: jest.fn((cb: any) => cb(prisma)),
    };
    const invTx: any = { record: jest.fn() };
    const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new OutboundOrdersService(prisma, opLog, invTx);
    return { svc, prisma, opLog };
  };

  it('rejects label uploads exceeding 2MB limit', async () => {
    const { svc, prisma } = makeSvc();
    prisma.outboundOrder.findUnique.mockResolvedValue({
      id: 'ord-1',
      orderNo: 'OUT-1',
      warehouseId: 'wh-1',
      status: 'PACKED',
    });

    const hugeBase64 = 'A'.repeat(3_000_000);
    await expect(
      svc.uploadLabel('ord-1', {
        format: 'PDF',
        fileName: 'huge.pdf',
        contentBase64: hugeBase64,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('computes billing weight from volumetric weight when billingWeightKg is omitted', async () => {
    const { svc, prisma } = makeSvc();
    prisma.outboundOrder.findUnique.mockResolvedValue({
      id: 'ord-1',
      orderNo: 'OUT-1',
      warehouseId: 'wh-1',
      status: 'PACKED',
      packageActualWeight: 1,
      packageBillingWeight: 1,
    });
    prisma.outboundOrder.update.mockImplementation((args: any) => args.data);

    const updated: any = await svc.updateWeight('ord-1', {
      actualWeightKg: 1.2,
      lengthCm: 50,
      widthCm: 40,
      heightCm: 20, // volWeight = 40000 / 5000 = 8.0 kg
    });

    expect(updated.packageActualWeight).toBe(1.2);
    expect(updated.packageBillingWeight).toBe(8);
  });

  it('snapshots declaredValue and currency from Product default and honors per-line override', async () => {
    let createdItems: any[] = [];
    const prisma: any = {
      customer: { findUnique: jest.fn().mockResolvedValue({ id: 'cust-1' }) },
      warehouse: { findUnique: jest.fn().mockResolvedValue({ id: 'wh-1' }) },
      product: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'p-1', customerId: 'cust-1', declaredValue: 18.5, currency: 'CAD' },
          { id: 'p-2', customerId: 'cust-1', declaredValue: 10.0, currency: 'USD' },
        ]),
      },
      outboundOrder: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation((args: any) => {
          createdItems = args.data.items.create;
          return { id: 'ord-new', orderNo: args.data.orderNo, items: createdItems };
        }),
      },
    };
    const invTx: any = { record: jest.fn() };
    const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new OutboundOrdersService(prisma, opLog, invTx);

    await svc.create({
      customerId: 'cust-1',
      warehouseId: 'wh-1',
      items: [
        { productId: 'p-1', requiredQty: 2 },
        { productId: 'p-2', requiredQty: 1, declaredValue: 25.0, currency: 'eur' },
      ],
    });

    expect(createdItems).toEqual([
      { productId: 'p-1', requiredQty: 2, declaredValue: 18.5, currency: 'CAD' },
      { productId: 'p-2', requiredQty: 1, declaredValue: 25.0, currency: 'EUR' },
    ]);
  });
});
