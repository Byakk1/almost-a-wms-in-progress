import { ConflictException, NotFoundException } from '@nestjs/common';
import { LogisticsService } from './logistics.service';

describe('LogisticsService', () => {
  it('translates duplicate carrier provider code to 409 Conflict', async () => {
    const prisma: any = {
      $transaction: jest.fn().mockRejectedValue({ code: 'P2002' }),
    };
    const opLog: any = { log: jest.fn() };
    const svc = new LogisticsService(prisma, opLog);

    await expect(svc.createProvider({ code: 'ups', name: 'UPS' })).rejects.toThrow(
      ConflictException,
    );
  });

  it('throws 404 when creating a logistics product for an unknown provider', async () => {
    const prisma: any = {
      carrierProvider: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const opLog: any = { log: jest.fn() };
    const svc = new LogisticsService(prisma, opLog);

    await expect(
      svc.createProduct({ providerId: 'missing', code: 'UPS-GND', name: 'UPS Ground' }),
    ).rejects.toThrow(NotFoundException);
  });
});
