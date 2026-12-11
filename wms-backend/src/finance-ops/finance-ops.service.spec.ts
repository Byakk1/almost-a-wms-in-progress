import { BadRequestException } from '@nestjs/common';
import { ReceivablesService } from './receivables.service';

describe('ReceivablesService (Phase 4 unit)', () => {
  const makeService = () => {
    const prisma: any = {
      currency: {
        findMany: jest.fn().mockResolvedValue([
          { code: 'CAD', exchangeRateToBase: 1 },
          { code: 'USD', exchangeRateToBase: 1.38 },
        ]),
      },
      customer: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'cust-1',
          code: 'C001',
          name: 'Demo Customer',
          balance: 100,
          creditLimit: 500,
          billingCurrency: 'CAD',
        }),
      },
      manualCharge: {
        create: jest.fn().mockImplementation(async ({ data }) => ({ id: 'mc-1', ...data })),
      },
      paymentNotice: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'pn-1',
          noticeNo: 'PAY-1',
          status: 'VERIFIED',
          remitAmount: 100,
          exchangeRate: 1.38,
        }),
      },
    };
    const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
    return { svc: new ReceivablesService(prisma, opLog), prisma, opLog };
  };

  it('resolves cross-currency FX rate from MasterData Currency table', async () => {
    const { svc } = makeService();
    const rate = await svc.resolveFxRate('USD', 'CAD');
    expect(rate).toBe(1.38);
    expect(await svc.resolveFxRate('CAD', 'CAD')).toBe(1);
  });

  it('rejects zero-amount manual charges', async () => {
    const { svc } = makeService();
    await expect(
      svc.createManualCharge({ customerId: 'cust-1', description: 'Zero fee', amount: 0 }),
    ).rejects.toThrow(BadRequestException);
  });

  it('blocks double verification of already VERIFIED payment notice via assertTransition', async () => {
    const { svc } = makeService();
    await expect(svc.verifyPaymentNotice('pn-1', {})).rejects.toThrow(/已核销入账|状态/);
  });
});
