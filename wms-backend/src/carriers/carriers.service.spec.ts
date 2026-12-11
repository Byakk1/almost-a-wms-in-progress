import { BadRequestException } from '@nestjs/common';
import { CarriersService } from './carriers.service';

describe('CarriersService.importFuelActuals', () => {
  const makeSvc = () => {
    const prisma: any = {
      surcharge: { findUnique: jest.fn() },
      customerBill: { findUnique: jest.fn() },
    };
    const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
    const integrations: any = { enqueueEvent: jest.fn() };
    const billsService: any = {
      previewFinalize: jest.fn(),
      finalize: jest.fn(),
    };
    const svc = new CarriersService(prisma, opLog, integrations, billsService);
    return { svc, prisma, opLog, billsService };
  };

  it('rejects non-PASS_THROUGH surcharge codes', async () => {
    const { svc, prisma } = makeSvc();
    prisma.surcharge.findUnique.mockResolvedValue({ code: 'RESIDENTIAL', calcType: 'FLAT' });

    await expect(
      svc.importFuelActuals({
        surchargeCode: 'RESIDENTIAL',
        dryRun: true,
        rows: [{ billNo: 'BIL-1', fuelAmount: 10 }],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('returns STILL_PROVISIONAL without force-clearing when other confirmations remain pending', async () => {
    const { svc, prisma, billsService } = makeSvc();
    prisma.surcharge.findUnique.mockResolvedValue({ code: 'FUEL_CP', calcType: 'PASS_THROUGH' });
    prisma.customerBill.findUnique.mockResolvedValue({
      id: 'bill-1',
      billNo: 'BIL-2612-001',
      isProvisional: true,
      items: [{ feeType: 'FUEL_CP', kind: 'SURCHARGE', isProvisional: true }],
    });
    billsService.previewFinalize.mockResolvedValue({
      isProvisional: true,
      pendingCodes: [],
      pendingConfirmations: ['TAX_REVIEW_ACCEPTED'],
      blockers: [],
      total: 120,
    });

    const res = await svc.importFuelActuals({
      surchargeCode: 'FUEL_CP',
      dryRun: false,
      applyFinalize: true,
      rows: [{ billNo: 'BIL-2612-001', fuelAmount: 18.5 }],
    });

    expect(billsService.finalize).not.toHaveBeenCalled();
    expect(res.stillProvisionalCount).toBe(1);
    expect(res.results[0].status).toBe('STILL_PROVISIONAL');
    expect(res.results[0].pendingConfirmations).toEqual(['TAX_REVIEW_ACCEPTED']);
  });

  it('finalizes bill via BillsService.finalize when applyFinalize=true and no blockers remain', async () => {
    const { svc, prisma, billsService } = makeSvc();
    prisma.surcharge.findUnique.mockResolvedValue({ code: 'FUEL_CP', calcType: 'PASS_THROUGH' });
    prisma.customerBill.findUnique.mockResolvedValue({
      id: 'bill-2',
      billNo: 'BIL-2612-002',
      isProvisional: true,
      items: [{ feeType: 'FUEL_CP', kind: 'SURCHARGE', isProvisional: true }],
    });
    billsService.previewFinalize.mockResolvedValue({
      isProvisional: false,
      pendingCodes: [],
      pendingConfirmations: [],
      blockers: [],
      total: 145.5,
    });
    billsService.finalize.mockResolvedValue({ id: 'bill-2', amount: 145.5, isProvisional: false });

    const res = await svc.importFuelActuals({
      surchargeCode: 'FUEL_CP',
      dryRun: false,
      applyFinalize: true,
      rows: [{ billNo: 'BIL-2612-002', fuelAmount: 25.5 }],
    });

    expect(billsService.finalize).toHaveBeenCalledWith(
      'bill-2',
      [{ code: 'FUEL_CP', amount: 25.5 }],
      [],
    );
    expect(res.finalizedCount).toBe(1);
    expect(res.results[0].status).toBe('FINALIZED');
    expect(res.results[0].finalizedAmount).toBe(145.5);
  });
});
