import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { safeExternalFetch } from '../common/safe-http.util';
import { isUniqueViolation } from '../common/doc-no';
import {
  CreateBillingEntityDto,
  RunArDunningDto,
  SyncAccountingDto,
  SyncFxFeedDto,
  UpdateBillingEntityDto,
} from './dto/global-finance.dto';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round6 = (n: number) => Math.round((n + Number.EPSILON) * 1_000_000) / 1_000_000;

const ECB_DAILY_XML_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';

/** Deterministic baseline rates relative to CAD base when offline/sandbox feed runs. */
const DEFAULT_SANDBOX_FX_RATES: Record<string, number> = {
  CAD: 1.0,
  USD: 1.385,
  EUR: 1.495,
  GBP: 1.755,
  AUD: 0.905,
  CNY: 0.192,
  JPY: 0.0091,
};

@Injectable()
export class GlobalFinanceService {
  private readonly logger = new Logger(GlobalFinanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    @Optional() private readonly integrations?: IntegrationsService,
  ) {}

  // ─── 1. Multi-Entity Legal Subsidiaries (BillingEntity) ──────────────

  async listBillingEntities() {
    return this.prisma.billingEntity.findMany({
      include: {
        warehouses: { select: { id: true, code: true, name: true } },
      },
      orderBy: { code: 'asc' },
    });
  }

  async createBillingEntity(dto: CreateBillingEntityDto, operatorId?: string) {
    try {
      const created = await this.prisma.billingEntity.create({
        data: {
          code: dto.code.trim().toUpperCase(),
          legalName: dto.legalName.trim(),
          countryCode: dto.countryCode.trim().toUpperCase(),
          taxRegNo: dto.taxRegNo?.trim() || null,
          defaultCurrency: (dto.defaultCurrency || 'CAD').trim().toUpperCase(),
          bankDetailsJson: (dto.bankDetailsJson ?? undefined) as any,
        },
      });
      await this.opLog.log({
        entityType: 'BillingEntity',
        entityId: created.id,
        action: 'CREATE',
        afterData: created,
        description: `创建结算法人实体 ${created.code}（${created.legalName} / ${created.countryCode}）`,
        operatorId,
      });
      return created;
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw new ConflictException(`法人实体编码 ${dto.code} 已存在`);
      }
      throw e;
    }
  }

  async updateBillingEntity(id: string, dto: UpdateBillingEntityDto, operatorId?: string) {
    const existing = await this.prisma.billingEntity.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('结算法人实体不存在');
    const updated = await this.prisma.billingEntity.update({
      where: { id },
      data: {
        ...(dto.legalName !== undefined ? { legalName: dto.legalName.trim() } : {}),
        ...(dto.taxRegNo !== undefined ? { taxRegNo: dto.taxRegNo?.trim() || null } : {}),
        ...(dto.defaultCurrency !== undefined ? { defaultCurrency: dto.defaultCurrency.trim().toUpperCase() } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.bankDetailsJson !== undefined ? { bankDetailsJson: dto.bankDetailsJson as any } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'BillingEntity',
      entityId: id,
      action: 'UPDATE',
      beforeData: existing,
      afterData: updated,
      description: `更新结算法人实体 ${updated.code}`,
      operatorId,
    });
    return updated;
  }

  // ─── 2. AR Aging Report (Current | 1-30 | 31-60 | 61-90 | 90+) ──────

  async getArAging(asOfIso?: string) {
    const asOf = asOfIso ? new Date(asOfIso) : new Date();
    if (Number.isNaN(asOf.getTime())) {
      throw new BadRequestException('asOf 日期格式无效');
    }

    const openBills = await this.prisma.customerBill.findMany({
      where: { status: { in: ['unpaid', 'partially_paid'] } },
      include: {
        customer: {
          select: {
            id: true,
            code: true,
            name: true,
            billingCurrency: true,
            paymentTermDays: true,
            enforcePrepaidHold: true,
          },
        },
      },
      orderBy: [{ dueDate: 'asc' }, { period: 'asc' }],
    });

    type BucketRow = {
      customerId: string;
      customerCode: string;
      customerName: string;
      currency: string;
      paymentTermDays: number;
      enforcePrepaidHold: boolean;
      current: number;
      days1To30: number;
      days31To60: number;
      days61To90: number;
      days90Plus: number;
      totalOutstanding: number;
      overdueBillCount: number;
      maxDaysPastDue: number;
    };

    const byCustomer = new Map<string, BucketRow>();
    const totals = {
      current: 0,
      days1To30: 0,
      days31To60: 0,
      days61To90: 0,
      days90Plus: 0,
      totalOutstanding: 0,
      openBillCount: 0,
      overdueBillCount: 0,
    };

    const msPerDay = 24 * 60 * 60 * 1000;
    for (const bill of openBills) {
      const outstanding = round2(
        Math.max(
          0,
          Number(bill.amount) - Number(bill.paidAmount ?? 0) - Number((bill as any).creditedAmount ?? 0),
        ),
      );
      if (outstanding <= 0) continue;

      const due = bill.dueDate ?? bill.createdAt;
      const daysPastDue = Math.floor((asOf.getTime() - due.getTime()) / msPerDay);

      let row = byCustomer.get(bill.customerId);
      if (!row) {
        row = {
          customerId: bill.customerId,
          customerCode: bill.customer?.code ?? bill.customerId,
          customerName: bill.customer?.name ?? 'Unknown',
          currency: bill.currency || bill.customer?.billingCurrency || 'CAD',
          paymentTermDays: Number((bill.customer as any)?.paymentTermDays ?? 15),
          enforcePrepaidHold: Boolean(bill.customer?.enforcePrepaidHold),
          current: 0,
          days1To30: 0,
          days31To60: 0,
          days61To90: 0,
          days90Plus: 0,
          totalOutstanding: 0,
          overdueBillCount: 0,
          maxDaysPastDue: 0,
        };
        byCustomer.set(bill.customerId, row);
      }

      if (daysPastDue <= 0) {
        row.current = round2(row.current + outstanding);
        totals.current = round2(totals.current + outstanding);
      } else if (daysPastDue <= 30) {
        row.days1To30 = round2(row.days1To30 + outstanding);
        totals.days1To30 = round2(totals.days1To30 + outstanding);
      } else if (daysPastDue <= 60) {
        row.days31To60 = round2(row.days31To60 + outstanding);
        totals.days31To60 = round2(totals.days31To60 + outstanding);
      } else if (daysPastDue <= 90) {
        row.days61To90 = round2(row.days61To90 + outstanding);
        totals.days61To90 = round2(totals.days61To90 + outstanding);
      } else {
        row.days90Plus = round2(row.days90Plus + outstanding);
        totals.days90Plus = round2(totals.days90Plus + outstanding);
      }

      row.totalOutstanding = round2(row.totalOutstanding + outstanding);
      totals.totalOutstanding = round2(totals.totalOutstanding + outstanding);
      totals.openBillCount += 1;
      if (daysPastDue > 0) {
        row.overdueBillCount += 1;
        row.maxDaysPastDue = Math.max(row.maxDaysPastDue, daysPastDue);
        totals.overdueBillCount += 1;
      }
    }

    const customers = [...byCustomer.values()].sort((a, b) => b.totalOutstanding - a.totalOutstanding);
    return {
      asOf: asOf.toISOString(),
      summary: totals,
      customers,
    };
  }

  // ─── 3. Automated AR Dunning & Overdue Hold Escalation ───────────────

  async runArDunning(dto: RunArDunningDto = {}, operatorId?: string) {
    const overdueDays = Math.max(1, Math.trunc(Number(dto.overdueDays ?? process.env.AR_DUNNING_OVERDUE_DAYS ?? 7)));
    const holdDays = Math.max(overdueDays, Math.trunc(Number(dto.holdDays ?? process.env.AR_DUNNING_HOLD_DAYS ?? 30)));
    const dryRun = Boolean(dto.dryRun);

    const aging = await this.getArAging();
    const reminded: Array<{ customerId: string; customerCode: string; maxDaysPastDue: number; totalOutstanding: number; holdEnabled: boolean }> = [];
    let holdActivatedCount = 0;

    for (const c of aging.customers) {
      if (c.maxDaysPastDue < overdueDays) continue;
      const shouldEnableHold = c.maxDaysPastDue >= holdDays && !c.enforcePrepaidHold;

      if (!dryRun) {
        if (shouldEnableHold) {
          await this.prisma.customer.update({
            where: { id: c.customerId },
            data: { enforcePrepaidHold: true },
          });
          holdActivatedCount += 1;
        }
        await this.integrations?.enqueueEvent({
          eventType: 'AR_DUNNING_REMINDER',
          entityType: 'CUSTOMER',
          entityId: c.customerId,
          customerId: c.customerId,
          payload: {
            customerCode: c.customerCode,
            customerName: c.customerName,
            currency: c.currency,
            totalOutstanding: c.totalOutstanding,
            maxDaysPastDue: c.maxDaysPastDue,
            holdEnabled: shouldEnableHold,
          },
        });
        await this.opLog.log({
          entityType: 'Customer',
          entityId: c.customerId,
          action: shouldEnableHold ? 'AR_DUNNING_HOLD_ENABLED' : 'AR_DUNNING_REMINDER',
          afterData: {
            maxDaysPastDue: c.maxDaysPastDue,
            totalOutstanding: c.totalOutstanding,
            holdEnabled: shouldEnableHold,
          },
          description: `AR 逾期催收（${c.customerCode}，最长逾期 ${c.maxDaysPastDue} 天，欠款 ${c.totalOutstanding} ${c.currency}${shouldEnableHold ? '，已自动开启预付费冻结闸门' : ''}）`,
          operatorId: operatorId || 'cron:ar.dunning',
        });
      }

      reminded.push({
        customerId: c.customerId,
        customerCode: c.customerCode,
        maxDaysPastDue: c.maxDaysPastDue,
        totalOutstanding: c.totalOutstanding,
        holdEnabled: shouldEnableHold,
      });
    }

    return {
      dryRun,
      overdueDays,
      holdDays,
      remindedCount: reminded.length,
      holdActivatedCount,
      reminded,
    };
  }

  // ─── 4. Accounting Connectors (QuickBooks Online, Xero, GL Journal) ──

  async syncBillToAccounting(billId: string, dto: SyncAccountingDto, operatorId?: string) {
    const bill = await this.prisma.customerBill.findUnique({
      where: { id: billId },
      include: {
        customer: { select: { id: true, code: true, name: true, email: true } },
        items: true,
      },
    });
    if (!bill) throw new NotFoundException('账单不存在');

    // Idempotency guard: never create duplicate invoices in QBO / Xero on retry
    if (
      (bill as any).externalAccountingId &&
      (bill as any).accountingProvider === dto.provider
    ) {
      return {
        synced: true,
        alreadySynced: true,
        provider: dto.provider,
        billId: bill.id,
        billNo: bill.billNo,
        externalAccountingId: (bill as any).externalAccountingId,
        accountingSyncedAt: (bill as any).accountingSyncedAt,
      };
    }

    let externalId: string;
    let mode: 'LIVE' | 'SANDBOX' = 'SANDBOX';

    if (
      dto.provider === 'QUICKBOOKS_ONLINE' &&
      process.env.QBO_ACCESS_TOKEN?.trim() &&
      process.env.QBO_REALM_ID?.trim()
    ) {
      const realm = encodeURIComponent(process.env.QBO_REALM_ID.trim());
      const baseUrl = (process.env.QBO_API_BASE_URL?.trim() || 'https://quickbooks.api.intuit.com').replace(/\/+$/, '');
      const resp = await safeExternalFetch(
        `${baseUrl}/v3/company/${realm}/invoice`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.QBO_ACCESS_TOKEN.trim()}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            DocNumber: bill.billNo,
            TxnDate: bill.createdAt.toISOString().slice(0, 10),
            DueDate: (bill.dueDate ?? bill.createdAt).toISOString().slice(0, 10),
            CurrencyRef: { value: bill.currency || 'CAD' },
            Line: (bill.items ?? []).map((it) => ({
              DetailType: 'SalesItemLineDetail',
              Amount: round2(Number(it.totalAmount)),
              Description: it.description || it.feeType,
              SalesItemLineDetail: { Qty: Number(it.qty), UnitPrice: Number(it.unitPrice) },
            })),
          }),
        },
        { allowedHostSuffixes: ['intuit.com'] },
      );
      if (!resp.ok) {
        throw new BadRequestException(`QuickBooks Online 同步失败 (HTTP ${resp.status})`);
      }
      const json = (await resp.json()) as { Invoice?: { Id?: string } };
      externalId = String(json?.Invoice?.Id ?? `QBO-${bill.billNo}`);
      mode = 'LIVE';
    } else if (
      dto.provider === 'XERO' &&
      process.env.XERO_ACCESS_TOKEN?.trim() &&
      process.env.XERO_TENANT_ID?.trim()
    ) {
      const resp = await safeExternalFetch(
        'https://api.xero.com/api.xro/2.0/Invoices',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.XERO_ACCESS_TOKEN.trim()}`,
            'Xero-tenant-id': process.env.XERO_TENANT_ID.trim(),
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            Invoices: [
              {
                Type: 'ACCREC',
                InvoiceNumber: bill.billNo,
                Contact: { Name: bill.customer?.name || bill.customerId },
                CurrencyCode: bill.currency || 'CAD',
                Date: bill.createdAt.toISOString().slice(0, 10),
                DueDate: (bill.dueDate ?? bill.createdAt).toISOString().slice(0, 10),
                Status: 'AUTHORISED',
                LineItems: (bill.items ?? []).map((it) => ({
                  Description: it.description || it.feeType,
                  Quantity: Number(it.qty),
                  UnitAmount: Number(it.unitPrice),
                  AccountCode: it.kind === 'TAX' ? '2100' : '4000',
                })),
              },
            ],
          }),
        },
        { allowedHostSuffixes: ['xero.com'] },
      );
      if (!resp.ok) {
        throw new BadRequestException(`Xero 同步失败 (HTTP ${resp.status})`);
      }
      const json = (await resp.json()) as { Invoices?: Array<{ InvoiceID?: string }> };
      externalId = String(json?.Invoices?.[0]?.InvoiceID ?? `XERO-${bill.billNo}`);
      mode = 'LIVE';
    } else {
      const digest = createHash('sha256')
        .update(`${dto.provider}|${bill.id}|${bill.billNo}`)
        .digest('hex')
        .slice(0, 10)
        .toUpperCase();
      const tag = dto.provider === 'QUICKBOOKS_ONLINE' ? 'QBO' : dto.provider === 'XERO' ? 'XERO' : 'GL';
      externalId = `${tag}-SB-${digest}`;
    }

    const syncedAt = new Date();
    await this.prisma.customerBill.update({
      where: { id: bill.id },
      data: {
        accountingProvider: dto.provider,
        externalAccountingId: externalId,
        accountingSyncedAt: syncedAt,
      },
    });

    await this.opLog.log({
      entityType: 'CustomerBill',
      entityId: bill.id,
      action: 'ACCOUNTING_SYNC',
      afterData: { provider: dto.provider, mode, externalAccountingId: externalId, billNo: bill.billNo },
      description: `已同步账单 ${bill.billNo} 至 ${dto.provider}（${mode}，外部单号 ${externalId}）`,
      operatorId,
    });

    return {
      synced: true,
      alreadySynced: false,
      mode,
      provider: dto.provider,
      billId: bill.id,
      billNo: bill.billNo,
      externalAccountingId: externalId,
      accountingSyncedAt: syncedAt,
    };
  }

  /**
   * Generates balanced double-entry GL journal entries (Debit === Credit per document)
   * covering CustomerBills and APPLIED CreditNotes for ERP accounting import.
   */
  async exportGlJournal(params?: { period?: string }) {
    const period = params?.period?.trim();
    const bills = await this.prisma.customerBill.findMany({
      where: period ? { period } : undefined,
      include: {
        customer: { select: { code: true, name: true } },
        items: true,
        creditNotes: { where: { status: 'APPLIED' } },
      },
      orderBy: [{ period: 'desc' }, { billNo: 'asc' }],
      take: 200,
    });

    const entries: Array<{
      date: string;
      journalRef: string;
      customerCode: string;
      accountCode: string;
      accountName: string;
      debit: number;
      credit: number;
      currency: string;
      memo: string;
    }> = [];

    for (const b of bills) {
      const date = b.createdAt.toISOString().slice(0, 10);
      const total = round2(Number(b.amount));
      const taxTotal = round2(
        (b.items ?? [])
          .filter((i) => i.kind === 'TAX')
          .reduce((s, i) => s + Number(i.totalAmount), 0),
      );
      const revenueTotal = round2(total - taxTotal);
      const cCode = b.customer?.code ?? b.customerId;

      if (total > 0) {
        entries.push({
          date,
          journalRef: b.billNo,
          customerCode: cCode,
          accountCode: '1200',
          accountName: 'Accounts Receivable',
          debit: total,
          credit: 0,
          currency: b.currency,
          memo: `Invoice ${b.billNo} (${b.period})`,
        });
        if (revenueTotal !== 0) {
          entries.push({
            date,
            journalRef: b.billNo,
            customerCode: cCode,
            accountCode: '4000',
            accountName: '3PL Fulfillment & Storage Revenue',
            debit: 0,
            credit: revenueTotal,
            currency: b.currency,
            memo: `Revenue ${b.billNo}`,
          });
        }
        if (taxTotal !== 0) {
          entries.push({
            date,
            journalRef: b.billNo,
            customerCode: cCode,
            accountCode: '2100',
            accountName: 'Sales Tax / VAT / GST Payable',
            debit: 0,
            credit: taxTotal,
            currency: b.currency,
            memo: `Tax ${b.billNo}`,
          });
        }
      }

      for (const cn of b.creditNotes ?? []) {
        const cnAmt = round2(Number(cn.amount));
        const cnDate = (cn.appliedAt ?? cn.createdAt).toISOString().slice(0, 10);
        entries.push(
          {
            date: cnDate,
            journalRef: cn.creditNoteNo,
            customerCode: cCode,
            accountCode: '4100',
            accountName: 'Billing Adjustments & Credit Notes',
            debit: cnAmt,
            credit: 0,
            currency: cn.currency,
            memo: `Credit Note ${cn.creditNoteNo} -> ${b.billNo}`,
          },
          {
            date: cnDate,
            journalRef: cn.creditNoteNo,
            customerCode: cCode,
            accountCode: '1200',
            accountName: 'Accounts Receivable',
            debit: 0,
            credit: cnAmt,
            currency: cn.currency,
            memo: `Credit Note AR Reduction ${cn.creditNoteNo}`,
          },
        );
      }
    }

    const totalDebit = round2(entries.reduce((s, e) => s + e.debit, 0));
    const totalCredit = round2(entries.reduce((s, e) => s + e.credit, 0));
    const csvLines = [
      'Date,JournalRef,CustomerCode,AccountCode,AccountName,Debit,Credit,Currency,Memo',
      ...entries.map((e) =>
        [
          e.date,
          e.journalRef,
          e.customerCode,
          e.accountCode,
          `"${e.accountName.replace(/"/g, '""')}"`,
          e.debit.toFixed(2),
          e.credit.toFixed(2),
          e.currency,
          `"${e.memo.replace(/"/g, '""')}"`,
        ].join(','),
      ),
    ];

    return {
      period: period ?? 'ALL',
      billCount: bills.length,
      entryCount: entries.length,
      totalDebit,
      totalCredit,
      balanced: Math.abs(totalDebit - totalCredit) < 0.01,
      entries,
      csv: csvLines.join('\n'),
    };
  }

  // ─── 5. Automated FX Rate Feed & Historical CurrencyRateHistory ──────

  async listFxRateHistory(params?: { currencyCode?: string; limit?: number }) {
    const take = Math.min(200, Math.max(1, Number(params?.limit) || 60));
    return this.prisma.currencyRateHistory.findMany({
      where: params?.currencyCode
        ? { currencyCode: params.currencyCode.trim().toUpperCase() }
        : undefined,
      orderBy: [{ effectiveDate: 'desc' }, { currencyCode: 'asc' }],
      take,
    });
  }

  async syncFxRatesFromFeed(dto: SyncFxFeedDto = {}, operatorId?: string) {
    const source = dto.source ?? 'ECB';
    const dateStr = dto.effectiveDate?.trim() || new Date().toISOString().slice(0, 10);
    const effectiveDate = new Date(`${dateStr}T00:00:00.000Z`);
    if (Number.isNaN(effectiveDate.getTime())) {
      throw new BadRequestException('effectiveDate 日期格式应为 YYYY-MM-DD');
    }

    let ratesToBase: Record<string, number> = { ...DEFAULT_SANDBOX_FX_RATES };
    let mode: 'LIVE' | 'SANDBOX' | 'MANUAL' = 'SANDBOX';

    if (dto.rates && Object.keys(dto.rates).length > 0) {
      ratesToBase = {};
      for (const [code, val] of Object.entries(dto.rates)) {
        const n = Number(val);
        if (Number.isFinite(n) && n > 0) {
          ratesToBase[code.trim().toUpperCase()] = round6(n);
        }
      }
      mode = 'MANUAL';
    } else if (source === 'ECB' && process.env.FX_LIVE_FEED === 'true') {
      try {
        const resp = await safeExternalFetch(
          ECB_DAILY_XML_URL,
          { method: 'GET', headers: { Accept: 'application/xml,text/xml' } },
          { allowedHostSuffixes: ['ecb.europa.eu'], timeoutMs: 10_000 },
        );
        if (resp.ok) {
          const xml = await resp.text();
          const eurRates: Record<string, number> = { EUR: 1 };
          const re = /currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]/g;
          let m: RegExpExecArray | null;
          while ((m = re.exec(xml)) !== null) {
            const v = Number(m[2]);
            if (Number.isFinite(v) && v > 0) eurRates[m[1]] = v;
          }
          const baseCode = (process.env.BASE_CURRENCY || 'CAD').toUpperCase();
          const eurPerBase = eurRates[baseCode];
          if (eurPerBase && eurPerBase > 0) {
            const converted: Record<string, number> = { [baseCode]: 1 };
            for (const [code, eurToCcy] of Object.entries(eurRates)) {
              // 1 unit of `code` in `baseCode` = eurPerBase / eurToCcy
              converted[code] = round6(eurPerBase / eurToCcy);
            }
            ratesToBase = converted;
            mode = 'LIVE';
          }
        }
      } catch (err) {
        this.logger.warn(`ECB live FX fetch failed, falling back to baseline rates: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    let upserted = 0;
    for (const [currencyCode, rateToBase] of Object.entries(ratesToBase)) {
      if (!Number.isFinite(rateToBase) || rateToBase <= 0) continue;
      await this.prisma.currencyRateHistory.upsert({
        where: { currencyCode_effectiveDate: { currencyCode, effectiveDate } },
        update: { rateToBase, source },
        create: { currencyCode, effectiveDate, rateToBase, source },
      });
      if (this.prisma.currency?.updateMany) {
        await this.prisma.currency
          .updateMany({
            where: { code: currencyCode, isActive: true },
            data: { exchangeRateToBase: rateToBase },
          })
          .catch(() => undefined);
      }
      upserted += 1;
    }

    await this.opLog.log({
      entityType: 'CurrencyRateHistory',
      entityId: `${source}:${dateStr}`,
      action: 'FX_SYNC',
      afterData: { source, mode, effectiveDate: dateStr, upserted },
      description: `汇率快照同步完成（${source} / ${mode}，日期 ${dateStr}，更新 ${upserted} 个币种）`,
      operatorId: operatorId || 'cron:fx.sync',
    });

    return {
      source,
      mode,
      effectiveDate: dateStr,
      upserted,
      rates: ratesToBase,
    };
  }
}
