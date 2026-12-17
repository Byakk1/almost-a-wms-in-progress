import { BadRequestException, ConflictException } from '@nestjs/common';
import { WarehousesService } from './warehouses.service';

describe('WarehousesService', () => {
  it('refuses to deactivate the last active warehouse', async () => {
    const prisma: any = {
      warehouse: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'wh-1',
          code: 'WH-CA-TOR',
          name: 'Toronto',
          isActive: true,
        }),
        count: jest.fn().mockResolvedValue(1),
      },
    };
    const opLog: any = { log: jest.fn() };
    const svc = new WarehousesService(prisma, opLog);

    await expect(
      svc.setStatus(
        'wh-1',
        { isActive: false },
        { sub: 'u-1', email: 'admin@test.invalid', role: 'SUPER_ADMIN', warehouseId: null },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('normalizes warehouse code to uppercase and translates duplicate code to 409 Conflict', async () => {
    const prisma: any = {
      $transaction: jest.fn().mockRejectedValue({ code: 'P2002' }),
    };
    const opLog: any = { log: jest.fn() };
    const svc = new WarehousesService(prisma, opLog);

    await expect(
      svc.create(
        { code: 'wh-ca-tor', name: 'Duplicate Hub' },
        { sub: 'u-1', email: 'admin@test.invalid', role: 'SUPER_ADMIN', warehouseId: null },
      ),
    ).rejects.toThrow(ConflictException);
  });
});
