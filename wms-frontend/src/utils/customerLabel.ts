/**
 * PRD-404: Safe customer code & label formatter.
 * CustomersService list API returns `customerCode`, while nested Prisma relations (e.g. bill.customer)
 * return `code`. Using this helper guarantees `undefined · Name` never appears anywhere in the UI.
 */
export interface CustomerLike {
  customerCode?: string | null;
  code?: string | null;
  name?: string | null;
}

export function getCustomerCode(c?: CustomerLike | null): string {
  const raw = c?.customerCode ?? c?.code ?? '';
  return typeof raw === 'string' ? raw.trim() : '';
}

export function formatCustomerLabel(c?: CustomerLike | null, fallback = '—'): string {
  if (!c) return fallback;
  const code = getCustomerCode(c);
  const name = typeof c.name === 'string' ? c.name.trim() : '';
  if (code && name) return `${code} · ${name}`;
  if (name) return name;
  if (code) return code;
  return fallback;
}
