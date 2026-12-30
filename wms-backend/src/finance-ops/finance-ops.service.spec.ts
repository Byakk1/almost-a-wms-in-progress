import { BadRequestException } from '@nestjs/common';
import { ReceivablesService } from './receivables.service';
import { createWithDocNoRetry } from './doc-sequence.util';

describe('ReceivablesService (Phase 4 unit)', () => {
  const makeService = () => {
    const billState = { id: 'bill-1', billNo: 'BIL-1', amount: 100, paidAmount: 0, status: 'unpaid', paidAt: null as Date | null };
    const prisma: any = {
      currency: {
        findMany: jest.fn().mockImplementation(async ({ where }: any) => {
          const all = [
            { code: 'CAD', exchangeRateToBase: 1, isActive: true },
            { code: 'USD', exchangeRateToBase: 1.38, isActive: true },
          ];
          const codes: string[] = where?.code?.in ?? [];
          return all.filter((c) => codes.includes(c.code));
        }),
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
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'cust-1',
          code: 'C001',
          name: 'Demo Customer',
          balance: 100,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      customerTransaction: { create: jest.fn().mockResolvedValue({}) },
      customerBill: {
        findUnique: jest.fn().mockImplementation(async () => ({ ...billState })),
        update: jest.fn().mockImplementation(async ({ data }: any) => {
          Object.assign(billState, data);
          return { ...billState };
        }),
      },
      manualCharge: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: 'mc-1', ...data })),
      },
      paymentNotice: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'pn-1',
          noticeNo: 'PAY-1',
          status: 'VERIFIED',
          remitAmount: 100,
          exchangeRate: 1.38,
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'pn-pending', noticeNo: 'PAY-2', status: 'VERIFIED' }),
      },
      $transaction: jest.fn().mockImplementation(async (fn: any) => fn(prisma)),
    };
    const opLog: any = { log: jest.fn().mockResolvedValue(undefined) };
    return { svc: new ReceivablesService(prisma, opLog), prisma, opLog, billState };
  };

  it('resolves cross-currency FX rate from MasterData Currency table', async () => {
    const { svc } = makeService();
    const rate = await svc.resolveFxRate('USD', 'CAD');
    expect(rate).toBe(1.38);
    expect(await svc.resolveFxRate('CAD', 'CAD')).toBe(1);
  });

  it('fails closed (400) when source or target currency is missing from MasterData', async () => {
    const { svc } = makeService();
    await expect(svc.resolveFxRate('ZZZ', 'CAD')).rejects.toThrow(BadRequestException);
    await expect(svc.resolveFxRate('USD', 'YYY')).rejects.toThrow(BadRequestException);
  });

  it('marks bill partially_paid on partial settlement and paid only when cumulative paidAmount reaches bill.amount', async () => {
    const { svc, prisma, billState } = makeService();
    prisma.paymentNotice.findUnique.mockResolvedValueOnce({
      id: 'pn-part-1',
      noticeNo: 'PAY-261211-0001',
      customerId: 'cust-1',
      billId: 'bill-1',
      remitCurrency: 'CAD',
      remitAmount: 40,
      exchangeRate: 1,
      creditedCurrency: 'CAD',
      creditedAmount: 40,
      settleBill: true,
      status: 'PENDING',
    });

    const r1 = await svc.verifyPaymentNotice('pn-part-1', { settleBill: true });
    expect(r1.billSettled).toBe(false);
    expect(r1.billSettlementStatus).toBe('partially_paid');
    expect(billState.status).toBe('partially_paid');
    expect(billState.paidAmount).toBe(40);
    expect(billState.paidAt).toBeNull();

    // Second payment of 60 settles the bill in full
    prisma.paymentNotice.findUnique.mockResolvedValueOnce({
      id: 'pn-part-2',
      noticeNo: 'PAY-261211-0002',
      customerId: 'cust-1',
      billId: 'bill-1',
      remitCurrency: 'CAD',
      remitAmount: 60,
      exchangeRate: 1,
      creditedCurrency: 'CAD',
      creditedAmount: 60,
      settleBill: true,
      status: 'PENDING',
    });

    const r2 = await svc.verifyPaymentNotice('pn-part-2', { settleBill: true });
    expect(r2.billSettled).toBe(true);
    expect(r2.billSettlementStatus).toBe('paid');
    expect(billState.status).toBe('paid');
    expect(billState.paidAmount).toBe(100);
    expect(billState.paidAt).toBeInstanceOf(Date);
  });

  it('generates sequential doc numbers and retries cleanly on P2002 collision', async () => {
    let calls = 0;
    let latest: string | null = null;
    const created = await createWithDocNoRetry(
      'PAY',
      async () => latest,
      async (docNo) => {
        calls += 1;
        if (calls === 1) {
          latest = docNo;
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }
        return docNo;
      },
    );
    expect(calls).toBe(2);
    expect(created).toMatch(/^PAY-\d{6}-0002$/);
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
