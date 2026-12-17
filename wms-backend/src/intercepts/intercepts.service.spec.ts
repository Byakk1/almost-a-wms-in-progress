import { BadRequestException, ConflictException } from '@nestjs/common';
import { InterceptsService } from './intercepts.service';
import { StaleStateException } from '../common/stale-state.exception';

describe('InterceptsService', () => {
  const makeMocks = () => {
    const inv = {
      id: 'inv-1',
      warehouseId: 'wh-1',
      customerId: 'cust-1',
      productId: 'prod-1',
      locationId: 'loc-1',
      batchNo: 'B1',
      availableQty: 7,
      frozenQty: 3,
      totalQty: 10,
    };
    const tx: any = {
      outboundOrder: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      waveOrder: { findMany: jest.fn().mockResolvedValue([]), deleteMany: jest.fn() },
      wave: { updateMany: jest.fn() },
      outboundItem: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'oi-1',
            productId: 'prod-1',
            requiredQty: 3,
            pickedQty: 0,
            allocations: [{ id: 'alloc-1', inventoryId: 'inv-1', qty: 3 }],
          },
        ]),
      },
      outboundAllocation: {
        delete: jest.fn().mockResolvedValue({}),
      },
      inventory: {
        updateMany: jest.fn().mockImplementation(async ({ data }) => {
          if (data.frozenQty?.decrement) inv.frozenQty -= data.frozenQty.decrement;
          if (data.availableQty?.increment) inv.availableQty += data.availableQty.increment;
          return { count: 1 };
        }),
        findUniqueOrThrow: jest.fn().mockImplementation(async () => ({ ...inv })),
      },
      box: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      orderIntercept: {
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockImplementation(async ({ data }) => ({
          id: 'ic-1',
          status: 'COMPLETED',
          restocked: data.restocked,
          outboundOrder: { id: 'ord-1', orderNo: 'OUT-1', status: 'CANCELLED', trackingNo: null },
        })),
      },
    };
    const prisma: any = {
      outboundOrder: { findUnique: jest.fn(), findFirst: jest.fn() },
      orderIntercept: { findFirst: jest.fn(), findUnique: jest.fn() },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
    const invTx: any = { record: jest.fn().mockResolvedValue(undefined) };
    const svc = new InterceptsService(prisma, opLog, invTx);
    return { svc, prisma, tx, opLog, invTx, inv };
  };

  it('rejects duplicate active intercept on the same order with 409 Conflict', async () => {
    const { svc, prisma } = makeMocks();
    prisma.outboundOrder.findUnique.mockResolvedValue({
      id: 'ord-1',
      orderNo: 'OUT-1',
      warehouseId: 'wh-1',
      status: 'ALLOCATED',
      trackingNo: null,
      shippedAt: null,
    });
    prisma.orderIntercept.findFirst.mockResolvedValue({ id: 'ic-0', interceptNo: 'IC-261211-0001' });

    await expect(
      svc.create({ outboundOrderId: 'ord-1', reason: 'Customer cancelled' }),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects illegal state transition COMPLETED -> WAREHOUSE_HOLDING with 409 StaleStateException', async () => {
    const { svc, prisma } = makeMocks();
    prisma.orderIntercept.findUnique.mockResolvedValue({
      id: 'ic-1',
      interceptNo: 'IC-261211-0001',
      warehouseId: 'wh-1',
      status: 'COMPLETED',
    });

    await expect(svc.markHolding('ic-1')).rejects.toThrow(StaleStateException);
  });

  it('releases frozen inventory allocations in place and cancels unpicked pre-ship order on complete()', async () => {
    const { svc, tx, invTx, inv } = makeMocks();
    tx.orderIntercept.findUnique.mockResolvedValue({
      id: 'ic-1',
      interceptNo: 'IC-261211-0001',
      warehouseId: 'wh-1',
      interceptType: 'WAREHOUSE_ONLY',
      status: 'WAREHOUSE_HOLDING',
      outboundOrder: {
        id: 'ord-1',
        orderNo: 'OUT-1',
        warehouseId: 'wh-1',
        status: 'ALLOCATED',
        trackingNo: 'TRK-1',
        shippedAt: null,
      },
    });

    const res = await svc.complete('ic-1', { scannedCode: 'OUT-1' });
    expect(tx.inventory.updateMany).toHaveBeenCalledWith({
      where: { id: 'inv-1', frozenQty: { gte: 3 } },
      data: { frozenQty: { decrement: 3 }, availableQty: { increment: 3 } },
    });
    expect(inv.availableQty).toBe(10);
    expect(inv.frozenQty).toBe(0);
    expect(invTx.record).toHaveBeenCalledWith(
      expect.objectContaining({
        warehouseId: 'wh-1',
        productId: 'prod-1',
        type: 'UNFREEZE',
        qtyChange: 3,
        refType: 'ORDER_INTERCEPT',
        refId: 'ic-1',
      }),
      tx,
    );
    expect(tx.outboundOrder.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'ord-1', shippedAt: null }),
        data: expect.objectContaining({ status: 'CANCELLED' }),
      }),
    );
    expect(res.restocked).toBe(true);
  });

  it('rejects mismatched barcode scan on complete()', async () => {
    const { svc, tx } = makeMocks();
    tx.orderIntercept.findUnique.mockResolvedValue({
      id: 'ic-1',
      interceptNo: 'IC-261211-0001',
      warehouseId: 'wh-1',
      interceptType: 'WAREHOUSE_ONLY',
      status: 'WAREHOUSE_HOLDING',
      outboundOrder: {
        id: 'ord-1',
        orderNo: 'OUT-1',
        warehouseId: 'wh-1',
        status: 'ALLOCATED',
        trackingNo: 'TRK-1',
        shippedAt: null,
      },
    });

    await expect(svc.complete('ic-1', { scannedCode: 'WRONG-CODE' })).rejects.toThrow(
      BadRequestException,
    );
  });
});
