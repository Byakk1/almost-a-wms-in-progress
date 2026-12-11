import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DockAppointmentsService } from './dock-appointments.service';
import { StaleStateException } from '../common/stale-state.exception';

describe('DockAppointmentsService', () => {
  const makeMocks = () => {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      dockAppointment: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
    };
    const prisma: any = {
      warehouse: { findFirst: jest.fn().mockResolvedValue({ id: 'wh-1' }) },
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: 'u-1', name: 'Alice', isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: 'u-1', name: 'Alice', role: 'OPERATOR', warehouseId: 'wh-1' }]),
      },
      dockAppointment: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
      },
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new DockAppointmentsService(prisma, opLog);
    return { svc, prisma, tx, opLog };
  };

  it('rejects invalid calendar dates like 2026-02-31', async () => {
    const { svc } = makeMocks();
    await expect(
      svc.create(
        {
          warehouseId: 'wh-1',
          title: 'Bad Date Test',
          appointmentDate: '2026-02-31',
          kind: 'INBOUND',
        },
        { sub: 'u-1', email: 'a@test.invalid', role: 'SUPER_ADMIN', warehouseId: null },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects illegal state transition COMPLETED -> CHECKED_IN with 409 StaleStateException', async () => {
    const { svc, prisma } = makeMocks();
    prisma.dockAppointment.findUnique.mockResolvedValue({
      id: 'dk-1',
      appointmentNo: 'DK-261210-0001',
      warehouseId: 'wh-1',
      status: 'COMPLETED',
    });
    await expect(
      svc.transitionStatus(
        'dk-1',
        { status: 'CHECKED_IN' },
        { sub: 'u-1', email: 'a@test.invalid', role: 'SUPER_ADMIN', warehouseId: null },
      ),
    ).rejects.toThrow(StaleStateException);
  });

  it('blocks OPERATOR from cancelling a dock appointment (403 Forbidden)', async () => {
    const { svc, prisma } = makeMocks();
    prisma.dockAppointment.findUnique.mockResolvedValue({
      id: 'dk-1',
      appointmentNo: 'DK-261210-0001',
      warehouseId: 'wh-1',
      status: 'SCHEDULED',
    });
    await expect(
      svc.transitionStatus(
        'dk-1',
        { status: 'CANCELLED' },
        { sub: 'u-2', email: 'op@test.invalid', role: 'OPERATOR', warehouseId: 'wh-1' },
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
