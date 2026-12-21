// Typed request helpers for /bills, shared by 客户账单管理 (pages/Billing) and
// 月度账单生成 (pages/Fee/BillingGen). Mirrors the E4 contract (PRD §5.2):
// every list call returns the standard ok(data, pagination) envelope, which
// utils/request.ts already unwraps to { code, data, pagination }.
//
// Keep the shapes here in sync with bills.service.ts — they are the only place
// the finance screens learn what a bill looks like, so a field renamed on the
// server shows up as a tsc error rather than an empty column.
import request from '../../utils/request';

export type BillStatus = 'unpaid' | 'partially_paid' | 'paid';

// kind=null is a pre-E4 row; the UI treats it as BASE (PRD §5.1).
export type BillItemKind = 'BASE' | 'SURCHARGE' | 'TAX' | 'UNPRICED' | null;

export interface BillItem {
  id: string;
  feeType: string;
  description: string;
  qty: number | string;
  unitPrice: number | string;
  totalAmount: number | string;
  kind: BillItemKind;
  isProvisional: boolean;
}

export interface Bill {
  id: string;
  billNo: string;
  customerId: string;
  customer?: { code: string; name: string } | null;
  period: string; // 'YYYY-MM'
  amount: number | string; // Prisma Decimal serialises as a string
  paidAmount?: number | string; // Exact settled amount persisted on CustomerBill
  status: BillStatus;
  dueDate: string | null;
  paidAt: string | null;
  isProvisional: boolean;
  warnings: string[] | null;
  taxRegistrationNo: string | null;
  finalizedAt: string | null;
  createdAt: string;
  items?: BillItem[];
}

export interface SourceEvents { outboundOrders: number; receivingOrders: number }

export interface BillDetail extends Bill {
  items: BillItem[];
  sourceEvents?: SourceEvents;
}

export interface GeneratedBill extends BillDetail {
  balanceBefore: number;
  balanceAfter: number;
  warnings: string[];
}

export interface Pagination { page: number; pageSize: number; total: number }

export interface ListEnvelope<T> { code: number; data: T[]; pagination?: Pagination }
export interface OneEnvelope<T> { code: number; data: T }

export interface ListBillsParams {
  customerId?: string;
  period?: string;
  status?: BillStatus;
  isProvisional?: boolean;
  page?: number;
  pageSize?: number;
}

export interface Actual { code: string; amount: number }

export type ConfirmationCode =
  | 'EXPORT_ZERO_RATED'
  | 'TAX_REVIEW_ACCEPTED'
  | 'STORAGE_GAPS_ACCEPTED'
  | 'UNPRICED_WAIVED';

export interface CustomerOption { id: string; code: string; name: string }

// Finalize confirmation checkboxes appear ONLY when the matching warning text is
// present — the API refuses a confirmation nothing asked for, and showing a box
// the user cannot act on would invite blind ticking.
export const CONFIRMATION_TRIGGERS: { code: ConfirmationCode; needle: string; en: string; zh: string }[] = [
  {
    code: 'EXPORT_ZERO_RATED',
    needle: '出口零税率',
    en: 'Reviewed zero-rated export orders (EXPORT_ZERO_RATED)',
    zh: '已复核出口零税率（EXPORT_ZERO_RATED）',
  },
  {
    code: 'TAX_REVIEW_ACCEPTED',
    needle: '无法识别',
    en: 'Confirmed unrecognized destination province left untaxed (TAX_REVIEW_ACCEPTED)',
    zh: '已确认目的地省份无法识别、该单按未计税处理（TAX_REVIEW_ACCEPTED）',
  },
  {
    code: 'STORAGE_GAPS_ACCEPTED',
    needle: '仓储费缺少库存快照',
    en: 'Confirmed missing snapshot days will not accrue storage fees (STORAGE_GAPS_ACCEPTED)',
    zh: '已确认缺少库存快照的日期不计仓储费（STORAGE_GAPS_ACCEPTED）',
  },
  {
    code: 'UNPRICED_WAIVED',
    needle: '__UNPRICED_ITEMS__',
    en: 'Reviewed unpriced items and explicitly waived at 0.00 (UNPRICED_WAIVED, Finance/Admin only)',
    zh: '已复核待核价项目，财务显式豁免按 0 元结账（UNPRICED_WAIVED，仅财务/超管）',
  },
];

export const toNum = (v: number | string | null | undefined): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** Exact unpaid remainder on a bill (full amount if unpaid, amount - paidAmount if partially_paid, 0 if paid). */
export const remainingAmount = (b: Pick<Bill, 'amount' | 'paidAmount' | 'status'> | null | undefined): number => {
  if (!b || b.status === 'paid') return 0;
  const diff = toNum(b.amount) - toNum(b.paidAmount);
  return Math.max(0, Math.round((diff + Number.EPSILON) * 100) / 100);
};

// Two-decimal money text with thousands separators; no currency sign — the bill
// does not carry one (it inherits the rate card's).
export const fmtMoney = (v: number | string | null | undefined): string =>
  toNum(v).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const fmtDay = (v: string | null | undefined): string => (v ? String(v).slice(0, 10) : '—');
export const fmtTime = (v: string | null | undefined): string =>
  (v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—');

export const STATUS_LABEL_MAP: Record<BillStatus, { en: string; zh: string }> = {
  unpaid: { en: 'Unpaid', zh: '待付款' },
  partially_paid: { en: 'Partially Paid', zh: '部分已付' },
  paid: { en: 'Paid', zh: '已结清' },
};
export const STATUS_LABEL: Record<BillStatus, string> = {
  unpaid: STATUS_LABEL_MAP.unpaid.en,
  partially_paid: STATUS_LABEL_MAP.partially_paid.en,
  paid: STATUS_LABEL_MAP.paid.en,
};
export const STATUS_COLOR: Record<BillStatus, string> = {
  unpaid: 'warning',
  partially_paid: 'processing',
  paid: 'success',
};

export const KIND_LABEL_MAP: Record<Exclude<BillItemKind, null>, { en: string; zh: string }> = {
  BASE: { en: 'Base Charge', zh: '基础费用' },
  SURCHARGE: { en: 'Surcharge', zh: '附加费' },
  TAX: { en: 'Tax', zh: '税费' },
  UNPRICED: { en: 'Unpriced (Pending Review)', zh: '待人工核价' },
};
export const KIND_LABEL: Record<Exclude<BillItemKind, null>, string> = {
  BASE: KIND_LABEL_MAP.BASE.en,
  SURCHARGE: KIND_LABEL_MAP.SURCHARGE.en,
  TAX: KIND_LABEL_MAP.TAX.en,
  UNPRICED: KIND_LABEL_MAP.UNPRICED.en,
};
export const KIND_ORDER: Exclude<BillItemKind, null>[] = ['BASE', 'SURCHARGE', 'TAX', 'UNPRICED'];

export const normalizeKind = (k: BillItemKind): Exclude<BillItemKind, null> => k ?? 'BASE';

// ── calls ──────────────────────────────────────────────────────────────

export async function listBills(params: ListBillsParams): Promise<ListEnvelope<Bill>> {
  return request.get('/bills', { params }) as unknown as Promise<ListEnvelope<Bill>>;
}

export async function getBill(id: string): Promise<OneEnvelope<BillDetail>> {
  return request.get(`/bills/${id}`) as unknown as Promise<OneEnvelope<BillDetail>>;
}

export async function generateBill(body: {
  customerId: string;
  period: string;
  actuals?: Actual[];
}): Promise<OneEnvelope<GeneratedBill>> {
  return request.post('/bills/generate', body) as unknown as Promise<OneEnvelope<GeneratedBill>>;
}

export async function finalizeBill(id: string, body: {
  actuals?: Actual[];
  confirmations?: ConfirmationCode[];
}): Promise<OneEnvelope<BillDetail>> {
  return request.post(`/bills/${id}/finalize`, body) as unknown as Promise<OneEnvelope<BillDetail>>;
}

export async function markBillPaid(id: string): Promise<OneEnvelope<Bill>> {
  return request.post(`/bills/${id}/mark-paid`, {}) as unknown as Promise<OneEnvelope<Bill>>;
}

// GET /customers → ok(data[], pagination); the same pageSize=200 the other
// pickers (RateCard/Detail, Fee, AccountFlow) use.
export async function listCustomerOptions(): Promise<CustomerOption[]> {
  const res = await (request.get('/customers', { params: { pageSize: 200 } }) as unknown as Promise<ListEnvelope<any>>);
  // The customers API serialises the DB `code` column as `customerCode`
  // (CustomersService.toApiRow). Reading `c.code` here rendered every picker
  // option as name-only — caught by the E4 browser verification, not by tsc.
  return (res?.data ?? []).map((c: any) => ({ id: c.id, code: c.customerCode ?? c.code ?? '', name: c.name ?? '' }));
}

export interface StorageSnapshotDay {
  date: string;
  taken: boolean;
  rowCount: number | null;
}

export interface StorageSnapshotRunResult {
  snapshotDate: string;
  taken: boolean;
  rowCount: number;
}

export async function listStorageSnapshots(period: string): Promise<OneEnvelope<StorageSnapshotDay[]>> {
  return request.get('/storage-snapshots', { params: { period } }) as unknown as Promise<OneEnvelope<StorageSnapshotDay[]>>;
}

export async function runStorageSnapshot(): Promise<OneEnvelope<StorageSnapshotRunResult>> {
  return request.post('/storage-snapshots/run', {}) as unknown as Promise<OneEnvelope<StorageSnapshotRunResult>>;
}

// The axios interceptor already toasts HTTP errors; this extracts the server's
// own message (e.g. 409 账单已存在) for the places that want to show it inline.
export const errMsg = (e: any, fallback = 'Operation failed'): string =>
  e?.response?.data?.message || e?.message || fallback;

export const httpStatus = (e: any): number | undefined => e?.response?.status;
