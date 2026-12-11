import { BadRequestException, ConflictException } from '@nestjs/common';
import { SerialsService } from './serials.service';

describe('SerialsService', () => {
  const makeSvc = () => {
    const prisma: any = {
      productSerial: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        createMany: jest.fn(),
        count: jest.fn(),
        update: jest.fn(),
      },
      outboundOrder: { findUnique: jest.fn() },
      $transaction: jest.fn((cb: any) => cb(prisma)),
    };
    const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
    return { svc: new SerialsService(prisma, opLog), prisma, opLog };
  };

  it('rejects duplicate serial numbers within the same receiving batch', async () => {
    const { svc, prisma } = makeSvc();
    await expect(
      svc.registerReceivedSerialsInTx(prisma, {
        warehouseId: 'wh-1',
        customerId: 'c-1',
        productId: 'p-1',
        receivingOrderId: 'rec-1',
        serialNos: ['SN-001', 'SN-001'],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects already-registered serial numbers on receive (409)', async () => {
    const { svc, prisma } = makeSvc();
    prisma.productSerial.findMany.mockResolvedValue([{ serialNo: 'SN-EXIST' }]);
    await expect(
      svc.registerReceivedSerialsInTx(prisma, {
        warehouseId: 'wh-1',
        customerId: 'c-1',
        productId: 'p-1',
        receivingOrderId: 'rec-1',
        serialNos: ['SN-EXIST'],
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces state machine on illegal status transitions', async () => {
    const { svc, prisma } = makeSvc();
    prisma.productSerial.findUnique.mockResolvedValue({
      id: 'sn-1',
      serialNo: 'SN-1',
      warehouseId: 'wh-1',
      status: 'SCRAPPED',
    });
    await expect(svc.updateStatus('sn-1', { status: 'IN_STOCK' })).rejects.toThrow();
  });
});
