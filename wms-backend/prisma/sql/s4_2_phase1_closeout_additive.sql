-- Phase 1 Closeout (PRD-308):
--   Add Customer.invoiceLocale ('en-US' | 'zh-CN', default 'en-US') for bilingual PDF/XLSX commercial invoices.

ALTER TABLE "Customer"
  ADD COLUMN IF NOT EXISTS "invoiceLocale" TEXT NOT NULL DEFAULT 'en-US';
