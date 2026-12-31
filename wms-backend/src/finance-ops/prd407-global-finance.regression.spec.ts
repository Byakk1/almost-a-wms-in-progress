import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { normalizeDestination, EU_VAT_COUNTRIES } from '../common/destination';
import { StaleStateException } from '../common/stale-state.exception';
import * as stateMachine from '../common/state-machine';
import { BillsChargeEngineService } from '../bills/bills-charge-engine.service';
import { BillsService } from '../bills/bills.service';
import { CreditNotesService } from './credit-notes.service';
import { GlobalFinanceService } from './global-finance.service';
import { ReceivablesService } from './receivables.service';

describe('PRD-407 Commercial 3PL Finance & Billing 2.0 Regressions', () => {
  // ─── 1. Global Tax Destination Normalization (US Nexus / EU VAT / UK / AU / CA) ──

  it('normalizeDestination resolves US domestic state nexus vs export, EU VAT, UK, AU, and CA provinces', () => {
    // US domestic warehouse -> state-level nexus
    expect(normalizeDestination('US', 'California', 'US')).toEqual({ countryCode: 'US', jurisdiction: 'CA' });
    expect(normalizeDestination('USA', 'New York', 'US')).toEqual({ countryCode: 'US', jurisdiction: 'NY' });
    // CA warehouse exporting to US -> country-level export row (backwards compatible)
    expect(normalizeDestination('US', 'California', 'CA')).toEqual({ countryCode: 'US', jurisdiction: 'US' });
    // EU / UK / AU / CA
    expect(normalizeDestination('Germany', 'Berlin', 'DE')).toEqual({ countryCode: 'DE', jurisdiction: 'DE' });
    expect(normalizeDestination('Netherlands', 'Noord-Holland', 'NL')).toEqual({ countryCode: 'NL', jurisdiction: 'NL' });
    expect(normalizeDestination('UK', 'London', 'GB')).toEqual({ countryCode: 'GB', jurisdiction: 'GB' });
    expect(normalizeDestination('AU', 'NSW', 'AU')).toEqual({ countryCode: 'AU', jurisdiction: 'AU' });
    expect(normalizeDestination('CA', 'Ontario', 'CA')).toEqual({ countryCode: 'CA', jurisdiction: 'ON' });
    expect(EU_VAT_COUNTRIES.has('DE')).toBe(true);
    expect(EU_VAT_COUNTRIES.has('NL')).toBe(true);
  });

  // ─── 2. Event-Date Rate-Card & Tax-Rate Resolution (Mid-Month Switch) ──

  it('BillsChargeEngineService prices mid-month rate-card & tax-rate switches at each order shippedAt timestamp', async () => {
    const prisma = {
      surcharge: { findMany: jest.fn().mockResolvedValue([]) },
      taxRate: {
        findMany: jest.fn().mockResolvedValue([
          // Mid-month tax switch on Dec 15: 10% -> 15%
          {
            countryCode: 'CA',
            jurisdiction: 'ON',
            taxType: 'HST',
            ratePercent: 10,
            effectiveFrom: new Date('2026-01-01T00:00:00Z'),
            effectiveTo: new Date('2026-12-15T00:00:00Z'),
          },
          {
            countryCode: 'CA',
            jurisdiction: 'ON',
            taxType: 'HST',
            ratePercent: 15,
            effectiveFrom: new Date('2026-12-15T00:00:00Z'),
            effectiveTo: null,
          },
        ]),
      },
      dictionary: { findMany: jest.fn().mockResolvedValue([]) },
      outboundOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ord-early',
            orderNo: 'OB-DEC10',
            status: 'SHIPPED',
            shippedAt: new Date('2026-12-10T12:00:00Z'),
            packageActualWeight: 2,
            packageBillingWeight: 2,
            carrier: 'UPS',
            recipientCountry: 'CA',
            recipientProvince: 'ON',
            recipientZip: 'M5V 2T6',
            multiPackage: false,
            boxes: [],
            labels: [],
            items: [{ shippedQty: 1 }],
            warehouse: { code: 'YYZ1', address: 'CA/ON/Toronto//Dock1///M5V', timezone: 'UTC', unitSystem: 'METRIC' },
          },
          {
            id: 'ord-late',
            orderNo: 'OB-DEC20',
            status: 'SHIPPED',
            shippedAt: new Date('2026-12-20T12:00:00Z'),
            packageActualWeight: 2,
            packageBillingWeight: 2,
            carrier: 'UPS',
            recipientCountry: 'CA',
            recipientProvince: 'ON',
            recipientZip: 'M5V 2T6',
            multiPackage: false,
            boxes: [],
            labels: [],
            items: [{ shippedQty: 1 }],
            warehouse: { code: 'YYZ1', address: 'CA/ON/Toronto//Dock1///M5V', timezone: 'UTC', unitSystem: 'METRIC' },
          },
        ]),
      },
      receivingOrder: { findMany: jest.fn().mockResolvedValue([]) },
      returnOrder: { findMany: jest.fn().mockResolvedValue([]) },
      packagingConsumption: { findMany: jest.fn().mockResolvedValue([]) },
      fbaChargeRecord: { findMany: jest.fn().mockResolvedValue([]) },
      manualCharge: { findMany: jest.fn().mockResolvedValue([]) },
      fuelSurchargeRate: { findMany: jest.fn().mockResolvedValue([]) },
      odaRemoteArea: { findMany: jest.fn().mockResolvedValue([]) },
      currency: { findMany: jest.fn().mockResolvedValue([{ code: 'CAD', exchangeRateToBase: 1, isActive: true }]) },
      customer: { findUnique: jest.fn().mockResolvedValue({ id: 'c1', customDimDivisor: null, freeStorageDays: 0, minMonthlyCharge: null }) },
      vasWorkOrder: { findMany: jest.fn().mockResolvedValue([]) },
      transitOrder: { findMany: jest.fn().mockResolvedValue([]) },
      pickupOrder: { findMany: jest.fn().mockResolvedValue([]) },
    };

    const quoteCalls: Array<{ type: string; at: string }> = [];
    const quoteHelper = {
      periodBounds: () => ({
        utcFrom: new Date('2026-12-01T00:00:00Z'),
        utcTo: new Date('2027-01-01T00:00:00Z'),
        queryFrom: new Date('2026-11-30T00:00:00Z'),
        queryTo: new Date('2027-01-02T00:00:00Z'),
      }),
      resolveEventTz: () => 'UTC',
      chargeableWeight: () => ({ chargeableWeightKg: 2, dimDivisor: 5000, dimExempted: false }),
      tryQuoteScaled: jest.fn(async (req: any) => {
        quoteCalls.push({ type: req.type, at: req.at });
        const isV2 = new Date(req.at) >= new Date('2026-12-15T00:00:00Z');
        if (req.type === 'FULFILLMENT') {
          return { amount: isV2 ? 20 : 10, currency: 'CAD', card: isV2 ? 'CARD_V2' : 'CARD_V1' };
        }
        return { amount: isV2 ? 30 : 10, currency: 'CAD', card: isV2 ? 'SHIP_V2' : 'SHIP_V1' };
      }),
      tryQuoteOptionalExtraPick: jest.fn().mockResolvedValue(null),
      resolveDimPolicy: jest.fn().mockResolvedValue({ dimDivisor: 5000, dimExemptionRatio: null }),
    };

    const engine = new BillsChargeEngineService(
      prisma as any,
      { resolveDimPolicy: jest.fn().mockResolvedValue({ dimDivisor: 5000, dimExemptionRatio: null }) } as any,
      quoteHelper as any,
    );

    const res = await engine.compute('c1', '2026-12', [], [], undefined, 'CAD', async () => ({
      groups: [],
      gapDays: [],
      pendingDays: [],
      cbmDays: new Map(),
      notes: [],
      totalCbmDays: 0,
      snapshotDays: 0,
      warnings: [],
    }));
    // Dec 10 order: $10 handling + $10 shipping = $20 base @ 10% HST = $2.00 tax
    // Dec 20 order: $20 handling + $30 shipping = $50 base @ 15% HST = $7.50 tax
    // Total = $70 base + $9.50 tax = $79.50
    expect(quoteCalls.some((c) => c.at.startsWith('2026-12-10'))).toBe(true);
    expect(quoteCalls.some((c) => c.at.startsWith('2026-12-20'))).toBe(true);
    expect(res.total).toBe(79.5);
  });

  // ─── 3. Formal CreditNote Lifecycle, Over-Credit Guard & Immutability ──

  it('CreditNotesService enforces DRAFT->APPROVED->APPLIED, guards over-crediting, prevents double-apply, and preserves Σ ledger == balance', async () => {
    const billState: any = {
      id: 'bill-1',
      billNo: 'BILL-202612-001',
      customerId: 'c1',
      amount: 100,
      paidAmount: 0,
      creditedAmount: 0,
      currency: 'CAD',
      status: 'unpaid',
      customer: { id: 'c1', code: 'C1', name: 'Acme' },
    };
    const custState = { id: 'c1', balance: -100 };
    const cnMap = new Map<string, any>();
    const ledgerRows: any[] = [];

    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      customerBill: {
        findUnique: jest.fn(async () => ({ ...billState })),
        update: jest.fn(async ({ data }) => {
          Object.assign(billState, data);
          return { ...billState };
        }),
      },
      creditNote: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }) => {
          const row = { id: `cn-${cnMap.size + 1}`, ...data };
          cnMap.set(row.id, row);
          return row;
        }),
        findUnique: jest.fn(async ({ where }) => {
          const r = cnMap.get(where.id);
          return r ? { ...r } : null;
        }),
        updateMany: jest.fn(async ({ where, data }) => {
          const r = cnMap.get(where.id);
          if (!r || r.status !== where.status) return { count: 0 };
          Object.assign(r, data);
          return { count: 1 };
        }),
      },
      customer: {
        update: jest.fn(async ({ data }) => {
          custState.balance += data.balance.increment;
          return { ...custState };
        }),
      },
      customerTransaction: {
        create: jest.fn(async ({ data }) => {
          ledgerRows.push(data);
          return data;
        }),
      },
    };
    tx.$transaction = jest.fn(async (fn) => fn(tx));

    const svc = new CreditNotesService(tx, { log: jest.fn() } as any);

    // Reject over-credit (> bill.amount)
    await expect(
      svc.createCreditNote({ billId: 'bill-1', amount: 150, reason: 'Too large' }, 'fin1'),
    ).rejects.toThrow(BadRequestException);

    // Create -> Approve -> Apply $100 credit note
    const cn = await svc.createCreditNote({ billId: 'bill-1', amount: 100, reason: 'Service SLA refund' }, 'fin1');
    expect(cn.status).toBe('DRAFT');

    await svc.approveCreditNote(cn.id, 'fin-mgr');
    const applied = await svc.applyCreditNote(cn.id, 'fin-mgr');

    expect(applied.status).toBe('APPLIED');
    expect(applied.billStatus).toBe('paid');
    expect(billState.amount).toBe(100); // finalized bill.amount remains immutable
    expect(billState.creditedAmount).toBe(100);
    expect(custState.balance).toBe(0);
    expect(ledgerRows).toHaveLength(1);
    expect(ledgerRows[0]).toEqual(
      expect.objectContaining({ type: 'credit_note', amount: 100, balanceBefore: -100, balanceAfter: 0 }),
    );

    // Double-apply blocked by CREDIT_NOTE_TRANSITIONS
    await expect(svc.applyCreditNote(cn.id, 'fin-mgr')).rejects.toThrow(StaleStateException);
  });

  // ─── 4. Customer Portal BillDispute Tenant Isolation & Credit Spawn ───

  it('CreditNotesService isolates Portal disputes by customerId and spawns linked CreditNote on RESOLVED_CREDITED', async () => {
    const disputes = new Map<string, any>();
    const createdCns: any[] = [];
    const bill = { id: 'bill-2', billNo: 'BILL-202612-002', customerId: 'cust-A', amount: 200, creditedAmount: 0, currency: 'USD' };
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      customerBill: { findUnique: jest.fn(async () => bill) },
      billDispute: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }) => {
          const row = { id: 'dsp-1', ...data };
          disputes.set(row.id, row);
          return row;
        }),
        findUnique: jest.fn(async ({ where }) => {
          const r = disputes.get(where.id);
          return r ? { ...r, bill } : null;
        }),
        updateMany: jest.fn(async ({ where, data }) => {
          const r = disputes.get(where.id);
          if (!r || r.status !== where.status) return { count: 0 };
          Object.assign(r, data);
          return { count: 1 };
        }),
      },
      creditNote: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }) => {
          const row = { id: 'cn-from-dsp', ...data };
          createdCns.push(row);
          return row;
        }),
      },
    };
    tx.$transaction = jest.fn(async (fn) => fn(tx));

    const svc = new CreditNotesService(tx, { log: jest.fn() } as any);

    // Cross-tenant portal submission blocked
    await expect(
      svc.createBillDispute(
        { billId: 'bill-2', disputedAmount: 25, reason: 'Wrong box weight' },
        { portalCustomerId: 'cust-B' },
      ),
    ).rejects.toThrow(NotFoundException);

    // Owner submits -> finance reviews -> resolves to DRAFT credit note (SoD-safe default)
    const dsp = await svc.createBillDispute(
      { billId: 'bill-2', disputedAmount: 25, reason: 'Wrong box weight' },
      { portalCustomerId: 'cust-A', operatorId: 'portal-user-1' },
    );
    await svc.reviewBillDispute(dsp.id, 'fin-1');
    const resolved = await svc.resolveBillDispute(
      dsp.id,
      { outcome: 'RESOLVED_CREDITED', approvedCreditAmount: 20, resolutionNote: 'Confirmed scale photo' },
      'fin-1',
      'FINANCE',
    );
    expect(resolved.status).toBe('RESOLVED_CREDITED');
    expect(resolved.creditNoteId).toBe('cn-from-dsp');
    expect(createdCns[0]).toEqual(expect.objectContaining({ status: 'DRAFT', amount: 20, approvedBy: null }));
  });

  // ─── 5. AR Aging Buckets, Dunning Hold Escalation, QBO/Xero Idempotency & GL Balance ─

  it('GlobalFinanceService computes exact AR Aging buckets, triggers overdue hold, syncs QBO idempotently, exports balanced GL, and syncs FX history', async () => {
    const now = new Date('2026-12-28T00:00:00Z');
    const daysAgo = (d: number) => new Date(now.getTime() - d * 86400_000);
    const syncedBillState: any = {
      id: 'bill-qbo',
      billNo: 'BILL-202611-001',
      period: '2026-11',
      customerId: 'c1',
      amount: 113,
      paidAmount: 0,
      creditedAmount: 0,
      currency: 'CAD',
      createdAt: daysAgo(45),
      dueDate: daysAgo(35),
      accountingProvider: null,
      externalAccountingId: null,
      accountingSyncedAt: null,
      customer: { id: 'c1', code: 'ACME', name: 'Acme', email: 'ap@acme.test', billingCurrency: 'CAD', paymentTermDays: 15, enforcePrepaidHold: false },
      items: [
        { feeType: 'SHIPPING', kind: 'BASE', description: 'Shipping', qty: 1, unitPrice: 100, totalAmount: 100 },
        { feeType: 'HST', kind: 'TAX', description: 'ON HST 13%', qty: 1, unitPrice: 13, totalAmount: 13 },
      ],
      creditNotes: [{ creditNoteNo: 'CN-261228-0001', amount: 10, currency: 'CAD', appliedAt: now, createdAt: now }],
    };

    const custUpdated: any[] = [];
    const fxUpserts: any[] = [];
    const prisma: any = {
      customerBill: {
        findMany: jest.fn(async () => [
          {
            ...syncedBillState,
            dueDate: daysAgo(-5), // Current (not due yet): 113
          },
          {
            ...syncedBillState,
            id: 'bill-over35',
            amount: 200,
            paidAmount: 50,
            creditedAmount: 10, // Net open = 140, 35 days overdue -> days31To60
            dueDate: daysAgo(35),
          },
        ]),
        findUnique: jest.fn(async () => ({ ...syncedBillState })),
        update: jest.fn(async ({ data }) => {
          Object.assign(syncedBillState, data);
          return syncedBillState;
        }),
      },
      customer: {
        update: jest.fn(async (args) => {
          custUpdated.push(args);
          return {};
        }),
      },
      currencyRateHistory: {
        upsert: jest.fn(async (args) => {
          fxUpserts.push(args);
          return args.create;
        }),
      },
      currency: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };

    const enqueueEvent = jest.fn().mockResolvedValue({});
    const svc = new GlobalFinanceService(prisma, { log: jest.fn() } as any, { enqueueEvent } as any);

    // 1. AR Aging buckets
    const aging = await svc.getArAging(now.toISOString());
    expect(aging.summary.current).toBe(113);
    expect(aging.summary.days31To60).toBe(140);
    expect(aging.summary.totalOutstanding).toBe(253);

    // 2. AR Dunning enables enforcePrepaidHold when overdue >= 30d
    const dunning = await svc.runArDunning({ overdueDays: 7, holdDays: 30, dryRun: false }, 'cron');
    expect(dunning.remindedCount).toBe(1);
    expect(dunning.holdActivatedCount).toBe(1);
    expect(custUpdated[0]).toEqual({ where: { id: 'c1' }, data: { enforcePrepaidHold: true } });
    expect(enqueueEvent).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'AR_DUNNING_REMINDER' }));

    // 3. Idempotent QuickBooks Online sync (retry returns alreadySynced: true with same externalAccountingId)
    const firstSync = await svc.syncBillToAccounting('bill-qbo', { provider: 'QUICKBOOKS_ONLINE' }, 'fin1');
    expect(firstSync.synced).toBe(true);
    expect(firstSync.alreadySynced).toBe(false);
    const secondSync = await svc.syncBillToAccounting('bill-qbo', { provider: 'QUICKBOOKS_ONLINE' }, 'fin1');
    expect(secondSync.alreadySynced).toBe(true);
    expect(secondSync.externalAccountingId).toBe(firstSync.externalAccountingId);

    // 4. Balanced double-entry GL Journal export
    const gl = await svc.exportGlJournal({ period: '2026-11' });
    expect(gl.balanced).toBe(true);
    expect(gl.totalDebit).toBe(gl.totalCredit);
    expect(gl.csv).toContain('Accounts Receivable');

    // 5. Automated FX feed upserts dated CurrencyRateHistory
    const fx = await svc.syncFxRatesFromFeed({ source: 'ECB', effectiveDate: '2026-12-28' }, 'cron:fx.sync');
    expect(fx.upserted).toBeGreaterThanOrEqual(5);
    expect(fxUpserts.length).toBe(fx.upserted);
  });

  // ─── 6. Review Regressions: markPaid/verifyPaymentNotice creditedAmount & Practical SoD ──

  it('[P0] BillsService.markPaid() deducts bill.creditedAmount so credited bills never over-credit Customer.balance', async () => {
    const billState: any = {
      id: 'bill-cn-paid',
      billNo: 'BILL-202612-800',
      period: '2026-12',
      customerId: 'c1',
      currency: 'CAD',
      amount: 1000,
      paidAmount: 0,
      creditedAmount: 200,
      status: 'unpaid',
      isProvisional: false,
      items: [],
      customer: { code: 'C1', name: 'Acme' },
    };
    let custBalance = -800; // -1000 bill + 200 applied CreditNote
    const txLogs: any[] = [];
    const prisma: any = {
      customerBill: {
        findUnique: jest.fn(async () => ({ ...billState })),
        findUniqueOrThrow: jest.fn(async () => ({ ...billState })),
        updateMany: jest.fn(async ({ data }) => {
          Object.assign(billState, data);
          return { count: 1 };
        }),
        update: jest.fn(async ({ data }) => {
          Object.assign(billState, data);
          return { ...billState };
        }),
      },
      customer: {
        update: jest.fn(async ({ data }) => {
          custBalance += data.balance.increment;
          return { balance: new Prisma.Decimal(custBalance) };
        }),
      },
      customerTransaction: {
        create: jest.fn(async ({ data }) => {
          txLogs.push(data);
          return data;
        }),
      },
    };
    prisma.$transaction = jest.fn(async (fn) => fn(prisma));

    const billsSvc = new BillsService(
      prisma,
      {} as any,
      { log: jest.fn() } as any,
      {} as any,
    );

    const settled = await billsSvc.markPaid('bill-cn-paid', 'fin1');
    expect(settled.paidDelta).toBe(800);
    expect(billState.paidAmount).toBe(800);
    expect(billState.paidAmount + billState.creditedAmount).toBe(1000);
    expect(custBalance).toBe(0); // Exact zero — no phantom +200
    expect(txLogs).toHaveLength(1);
    expect(txLogs[0].amount).toBe(800);
  });

  it('[P1] ReceivablesService.verifyPaymentNotice() settles credited bill cleanly to paid when remaining net payable is remitted', async () => {
    const billState: any = {
      id: 'bill-cn-remit',
      billNo: 'BILL-202612-801',
      period: '2026-12',
      customerId: 'c1',
      amount: 1000,
      paidAmount: 0,
      creditedAmount: 200,
      status: 'unpaid',
    };
    const noticeState: any = {
      id: 'pn-800',
      noticeNo: 'PAY-261228-0001',
      customerId: 'c1',
      billId: 'bill-cn-remit',
      remitCurrency: 'CAD',
      remitAmount: 800,
      exchangeRate: 1,
      creditedCurrency: 'CAD',
      creditedAmount: 800,
      settleBill: true,
      status: 'PENDING',
      customer: { id: 'c1', code: 'C1', name: 'Acme', balance: -800 },
      bill: billState,
    };
    let custBalance = -800;
    const tx: any = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      paymentNotice: {
        findUnique: jest.fn(async () => ({ ...noticeState })),
        findUniqueOrThrow: jest.fn(async () => ({ ...noticeState })),
        updateMany: jest.fn(async ({ data }) => {
          Object.assign(noticeState, data);
          return { count: 1 };
        }),
      },
      customer: {
        update: jest.fn(async ({ data }) => {
          custBalance += data.balance.increment;
          return { id: 'c1', balance: custBalance };
        }),
      },
      customerTransaction: { create: jest.fn().mockResolvedValue({}) },
      customerBill: {
        findUnique: jest.fn(async () => ({ ...billState })),
        update: jest.fn(async ({ data }) => {
          Object.assign(billState, data);
          return { ...billState };
        }),
      },
    };
    tx.$transaction = jest.fn(async (fn) => fn(tx));

    const recSvc = new ReceivablesService(tx, { log: jest.fn() } as any);
    const res = await recSvc.verifyPaymentNotice('pn-800', {}, 'fin-verifier');
    expect(billState.status).toBe('paid');
    expect(billState.paidAmount).toBe(800);
    expect(custBalance).toBe(0);
    expect(res).toBeDefined();
  });

  it('[P1] CreditNotesService.approveCreditNote() enforces Practical SoD (blocks FINANCE self-approval, audits SUPER_ADMIN override)', async () => {
    const cnRow: any = {
      id: 'cn-sod-1',
      creditNoteNo: 'CN-261228-0009',
      status: 'DRAFT',
      createdBy: 'user-fin-a',
    };
    const opLog = { log: jest.fn() };
    const prisma: any = {
      creditNote: {
        findUnique: jest.fn(async () => ({ ...cnRow })),
        updateMany: jest.fn(async ({ where, data }) => {
          if (cnRow.status !== where.status) return { count: 0 };
          Object.assign(cnRow, data);
          return { count: 1 };
        }),
      },
    };
    const svc = new CreditNotesService(prisma, opLog as any);

    // Same FINANCE user blocked
    await expect(
      svc.approveCreditNote('cn-sod-1', 'user-fin-a', 'FINANCE'),
    ).rejects.toThrow(ForbiddenException);
    expect(cnRow.status).toBe('DRAFT');

    // SUPER_ADMIN self-approval succeeds and records sodOverride: true
    const approved = await svc.approveCreditNote('cn-sod-1', 'user-fin-a', 'SUPER_ADMIN');
    expect(approved?.status).toBe('APPROVED');
    expect(opLog.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'APPROVE',
        afterData: expect.objectContaining({ sodOverride: true }),
      }),
    );
  });

  // ─── 7. F-02 (v2.1.1): Dispute autoApproveCreditNote SoD & State-Machine Guard ──

  describe('F-02: CreditNotesService.resolveBillDispute() SoD & assertTransition() enforcement', () => {
    function buildDisputeHarness() {
      const bill = {
        id: 'bill-f02',
        billNo: 'BILL-202612-902',
        customerId: 'cust-A',
        amount: 300,
        creditedAmount: 0,
        currency: 'USD',
      };
      const dispute: any = {
        id: 'dsp-f02',
        disputeNo: 'DSP-261229-0001',
        billId: bill.id,
        customerId: bill.customerId,
        status: 'UNDER_REVIEW',
        disputedAmount: 50,
        currency: 'USD',
        reason: 'Overcharged dim weight',
      };
      const cnRows = new Map<string, any>();
      const createSnapshots: any[] = [];
      const opLog = { log: jest.fn() };

      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        billDispute: {
          findUnique: jest.fn(async () => ({ ...dispute, bill })),
          updateMany: jest.fn(async ({ where, data }: any) => {
            if (dispute.status !== where.status) return { count: 0 };
            Object.assign(dispute, data);
            return { count: 1 };
          }),
        },
        creditNote: {
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn(async ({ data }: any) => {
            const row = { id: `cn-f02-${cnRows.size + 1}`, ...data };
            createSnapshots.push({ ...row });
            cnRows.set(row.id, row);
            return { ...row };
          }),
          updateMany: jest.fn(async ({ where, data }: any) => {
            const r = cnRows.get(where.id);
            if (!r || r.status !== where.status) return { count: 0 };
            Object.assign(r, data);
            return { count: 1 };
          }),
        },
      };
      tx.$transaction = jest.fn(async (fn: any) => fn(tx));
      const svc = new CreditNotesService(tx, opLog as any);
      return { svc, tx, dispute, cnRows, createSnapshots, opLog };
    }

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('rejects non-SUPER_ADMIN (FINANCE) with autoApproveCreditNote: true using ForbiddenException', async () => {
      const { svc, cnRows, dispute } = buildDisputeHarness();
      await expect(
        svc.resolveBillDispute(
          'dsp-f02',
          { outcome: 'RESOLVED_CREDITED', approvedCreditAmount: 40, autoApproveCreditNote: true },
          'fin-1',
          'FINANCE',
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(cnRows.size).toBe(0);
      expect(dispute.status).toBe('UNDER_REVIEW');
    });

    it('creates DRAFT CreditNote with approvedBy=null for FINANCE when autoApproveCreditNote is not set', async () => {
      const { svc, tx, cnRows, createSnapshots, opLog } = buildDisputeHarness();
      const res = await svc.resolveBillDispute(
        'dsp-f02',
        { outcome: 'RESOLVED_CREDITED', approvedCreditAmount: 40, resolutionNote: 'Verified weight photo' },
        'fin-1',
        'FINANCE',
      );
      expect(res.status).toBe('RESOLVED_CREDITED');
      expect(createSnapshots).toHaveLength(1);
      expect(createSnapshots[0]).toEqual(expect.objectContaining({ status: 'DRAFT', approvedBy: null, amount: 40 }));
      expect(cnRows.get(res.creditNoteId!)?.status).toBe('DRAFT');
      expect(tx.creditNote.updateMany).not.toHaveBeenCalled();
      expect(opLog.log).toHaveBeenCalledWith(
        expect.objectContaining({ entityType: 'CreditNote', action: 'CREATE' }),
        tx,
      );
    });

    it('creates DRAFT first, invokes assertTransition(DRAFT->APPROVED), updates to APPROVED, and logs sodOverride: true in the same $transaction for SUPER_ADMIN', async () => {
      const { svc, tx, cnRows, createSnapshots, opLog } = buildDisputeHarness();
      const transitionSpy = jest.spyOn(stateMachine, 'assertTransition');

      const res = await svc.resolveBillDispute(
        'dsp-f02',
        { outcome: 'RESOLVED_CREDITED', approvedCreditAmount: 40, autoApproveCreditNote: true, resolutionNote: 'Executive fast-track' },
        'sa-1',
        'SUPER_ADMIN',
      );

      expect(res.status).toBe('RESOLVED_CREDITED');
      // Initially created in DRAFT with approvedBy: null
      expect(createSnapshots[0]).toEqual(expect.objectContaining({ status: 'DRAFT', approvedBy: null }));
      // Transitioned via assertTransition('DRAFT', 'APPROVED', CREDIT_NOTE_TRANSITIONS, '贷项通知单')
      expect(transitionSpy).toHaveBeenCalledWith(
        'DRAFT',
        'APPROVED',
        stateMachine.CREDIT_NOTE_TRANSITIONS,
        '贷项通知单',
      );
      // Persisted state is now APPROVED with approvedBy = operatorId
      expect(cnRows.get(res.creditNoteId!)).toEqual(
        expect.objectContaining({ status: 'APPROVED', approvedBy: 'sa-1' }),
      );
      // Audited with sodOverride: true inside the same tx
      expect(opLog.log).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: 'CreditNote',
          entityId: res.creditNoteId,
          action: 'APPROVE',
          afterData: expect.objectContaining({ status: 'APPROVED', sodOverride: true }),
        }),
        tx,
      );
    });
  });

  // ─── 8. P0 Financial Hardening (DP-7 / Z3 I12): Provisional Bill Guard & Receivables SoD ──

  describe('P0 Financial Hardening: Provisional-bill CreditNote guard & ReceivablesService SoD', () => {
    it('rejects createCreditNote, applyCreditNote, and resolveBillDispute(RESOLVED_CREDITED) when bill.isProvisional === true', async () => {
      const provisionalBill: any = {
        id: 'bill-prov-1',
        billNo: 'BILL-202612-PROV1',
        customerId: 'cust-1',
        amount: 1000,
        paidAmount: 0,
        creditedAmount: 0,
        currency: 'CAD',
        status: 'unpaid',
        isProvisional: true,
        customer: { id: 'cust-1', code: 'C1', name: 'Acme' },
      };
      const approvedCnOnProv: any = {
        id: 'cn-prov-1',
        creditNoteNo: 'CN-261230-0001',
        billId: provisionalBill.id,
        customerId: provisionalBill.customerId,
        status: 'APPROVED',
        amount: 500,
        currency: 'CAD',
        reason: 'Pre-existing CN on provisional bill',
      };
      const openDisputeOnProv: any = {
        id: 'dsp-prov-1',
        disputeNo: 'DSP-261230-0001',
        billId: provisionalBill.id,
        customerId: provisionalBill.customerId,
        status: 'UNDER_REVIEW',
        disputedAmount: 500,
        currency: 'CAD',
        reason: 'Provisional dispute',
        bill: provisionalBill,
      };

      const tx: any = {
        $executeRaw: jest.fn().mockResolvedValue(1),
        customerBill: {
          findUnique: jest.fn().mockResolvedValue(provisionalBill),
          update: jest.fn(),
        },
        creditNote: {
          findFirst: jest.fn().mockResolvedValue(null),
          findUnique: jest.fn().mockResolvedValue(approvedCnOnProv),
          create: jest.fn(),
          updateMany: jest.fn(),
        },
        billDispute: {
          findUnique: jest.fn().mockResolvedValue(openDisputeOnProv),
          updateMany: jest.fn(),
        },
        customer: { update: jest.fn() },
        customerTransaction: { create: jest.fn() },
      };
      tx.$transaction = jest.fn(async (fn: any) => fn(tx));

      const svc = new CreditNotesService(tx, { log: jest.fn() } as any);

      // 1. createCreditNote rejects provisional bill
      await expect(
        svc.createCreditNote({ billId: provisionalBill.id, amount: 500, reason: 'Adjust provisional' }, 'fin-a'),
      ).rejects.toThrow(BadRequestException);
      expect(tx.creditNote.create).not.toHaveBeenCalled();

      // 2. applyCreditNote rejects provisional bill (defense-in-depth)
      await expect(svc.applyCreditNote(approvedCnOnProv.id, 'fin-b')).rejects.toThrow(BadRequestException);
      expect(tx.creditNote.updateMany).not.toHaveBeenCalled();
      expect(tx.customer.update).not.toHaveBeenCalled();

      // 3. resolveBillDispute(RESOLVED_CREDITED) rejects provisional bill
      await expect(
        svc.resolveBillDispute(
          openDisputeOnProv.id,
          { outcome: 'RESOLVED_CREDITED', approvedCreditAmount: 500 },
          'fin-b',
          'FINANCE',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(tx.creditNote.create).not.toHaveBeenCalled();
      expect(tx.billDispute.updateMany).not.toHaveBeenCalled();
    });

    it('ReceivablesService.verifyPaymentNotice() enforces SoD (blocks FINANCE self-verify, audits SUPER_ADMIN override, allows 2nd FINANCE, allows submitter self-reject)', async () => {
      const buildNoticeHarness = () => {
        const notice: any = {
          id: 'pn-sod-1',
          noticeNo: 'PAY-261230-0001',
          customerId: 'c1',
          billId: null,
          remitCurrency: 'CAD',
          remitAmount: 500,
          exchangeRate: 1,
          creditedCurrency: 'CAD',
          creditedAmount: 500,
          settleBill: false,
          status: 'PENDING',
          submittedBy: 'fin-a',
          customer: { id: 'c1', code: 'C1', name: 'Acme', balance: -500 },
          bill: null,
        };
        let balance = -500;
        const opLog = { log: jest.fn() };
        const tx: any = {
          $executeRaw: jest.fn().mockResolvedValue(1),
          paymentNotice: {
            findUnique: jest.fn(async () => ({ ...notice })),
            findUniqueOrThrow: jest.fn(async () => ({ ...notice })),
            updateMany: jest.fn(async ({ where, data }: any) => {
              if (notice.status !== where.status) return { count: 0 };
              Object.assign(notice, data);
              return { count: 1 };
            }),
          },
          customer: {
            update: jest.fn(async ({ data }: any) => {
              balance += data.balance.increment;
              return { id: 'c1', balance };
            }),
          },
          customerTransaction: { create: jest.fn().mockResolvedValue({}) },
        };
        tx.$transaction = jest.fn(async (fn: any) => fn(tx));
        return { svc: new ReceivablesService(tx, opLog as any), tx, opLog, notice, getBalance: () => balance };
      };

      // (a) Non-SUPER_ADMIN FINANCE self-verification blocked (403)
      const h1 = buildNoticeHarness();
      await expect(h1.svc.verifyPaymentNotice('pn-sod-1', {}, 'fin-a', 'FINANCE')).rejects.toThrow(
        ForbiddenException,
      );
      expect(h1.notice.status).toBe('PENDING');
      expect(h1.getBalance()).toBe(-500);

      // (b) SUPER_ADMIN self-override succeeds and logs sodOverride: true inside tx
      const h2 = buildNoticeHarness();
      const saRes = await h2.svc.verifyPaymentNotice('pn-sod-1', {}, 'fin-a', 'SUPER_ADMIN');
      expect(saRes.status).toBe('VERIFIED');
      expect(h2.getBalance()).toBe(0);
      expect(h2.opLog.log).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: 'PaymentNotice',
          action: 'VERIFY',
          afterData: expect.objectContaining({ sodOverride: true }),
          description: expect.stringContaining('SUPER_ADMIN SoD'),
          operatorId: 'fin-a',
        }),
        h2.tx,
      );

      // (c) Second distinct FINANCE user verifies cleanly without sodOverride
      const h3 = buildNoticeHarness();
      const fin2Res = await h3.svc.verifyPaymentNotice('pn-sod-1', {}, 'fin-b', 'FINANCE');
      expect(fin2Res.status).toBe('VERIFIED');
      expect(h3.getBalance()).toBe(0);
      const loggedAfter = (h3.opLog.log.mock.calls[0][0] as { afterData: Record<string, unknown> }).afterData;
      expect(loggedAfter.sodOverride).toBeUndefined();

      // (d) Submitter self-rejection allowed (withdraw mistake)
      const h4 = buildNoticeHarness();
      const rejRes = await h4.svc.rejectPaymentNotice('pn-sod-1', 'Entered wrong amount', 'fin-a');
      expect(rejRes.status).toBe('REJECTED');
    });

    it('ReceivablesService.approveCreditApplication() enforces SoD (blocks FINANCE self-approve, audits SUPER_ADMIN override, allows 2nd FINANCE, allows submitter self-reject)', async () => {
      const buildCreditHarness = () => {
        const app: any = {
          id: 'ca-sod-1',
          applicationNo: 'CR-261230-0001',
          customerId: 'c1',
          currentLimit: 1000,
          requestedLimit: 50000,
          reason: 'Peak season',
          status: 'PENDING',
          submittedBy: 'fin-a',
          customer: { id: 'c1', code: 'C1', name: 'Acme', creditLimit: 1000, balance: 0 },
        };
        let creditLimit = 1000;
        const opLog = { log: jest.fn() };
        const tx: any = {
          creditLimitApplication: {
            findUnique: jest.fn(async () => ({ ...app })),
            findUniqueOrThrow: jest.fn(async () => ({ ...app })),
            updateMany: jest.fn(async ({ where, data }: any) => {
              if (app.status !== where.status) return { count: 0 };
              Object.assign(app, data);
              return { count: 1 };
            }),
          },
          customer: {
            update: jest.fn(async ({ data }: any) => {
              creditLimit = Number(data.creditLimit);
              return { id: 'c1', creditLimit };
            }),
          },
        };
        tx.$transaction = jest.fn(async (fn: any) => fn(tx));
        return { svc: new ReceivablesService(tx, opLog as any), tx, opLog, app, getLimit: () => creditLimit };
      };

      // (a) Non-SUPER_ADMIN FINANCE self-approval blocked (403)
      const h1 = buildCreditHarness();
      await expect(
        h1.svc.approveCreditApplication('ca-sod-1', { reviewNote: 'self' }, 'fin-a', 'FINANCE'),
      ).rejects.toThrow(ForbiddenException);
      expect(h1.app.status).toBe('PENDING');
      expect(h1.getLimit()).toBe(1000);

      // (b) SUPER_ADMIN self-override succeeds and logs sodOverride: true inside tx
      const h2 = buildCreditHarness();
      const saRes = await h2.svc.approveCreditApplication('ca-sod-1', { reviewNote: 'override' }, 'fin-a', 'SUPER_ADMIN');
      expect(saRes.status).toBe('APPROVED');
      expect(h2.getLimit()).toBe(50000);
      expect(h2.opLog.log).toHaveBeenCalledWith(
        expect.objectContaining({
          entityType: 'CreditLimitApplication',
          action: 'APPROVE',
          afterData: expect.objectContaining({ creditLimit: 50000, sodOverride: true }),
          description: expect.stringContaining('SUPER_ADMIN SoD'),
          operatorId: 'fin-a',
        }),
        h2.tx,
      );

      // (c) Second distinct FINANCE user approves cleanly without sodOverride
      const h3 = buildCreditHarness();
      const fin2Res = await h3.svc.approveCreditApplication('ca-sod-1', { reviewNote: 'ok' }, 'fin-b', 'FINANCE');
      expect(fin2Res.status).toBe('APPROVED');
      expect(h3.getLimit()).toBe(50000);
      const loggedAfter = (h3.opLog.log.mock.calls[0][0] as { afterData: Record<string, unknown> }).afterData;
      expect(loggedAfter.sodOverride).toBeUndefined();

      // (d) Submitter self-rejection allowed (withdraw mistake)
      const h4 = buildCreditHarness();
      const rejRes = await h4.svc.rejectCreditApplication('ca-sod-1', 'Withdrawn', 'fin-a');
      expect(rejRes.status).toBe('REJECTED');
    });
  });
});
