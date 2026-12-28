-- PRD-407 (V2.1 Commercial 3PL Finance & Billing 2.0) — additive & idempotent

-- 1. Multi-Entity Legal Subsidiaries
CREATE TABLE IF NOT EXISTS "BillingEntity" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "legalName" TEXT NOT NULL,
  "countryCode" TEXT NOT NULL,
  "taxRegNo" TEXT,
  "defaultCurrency" TEXT NOT NULL DEFAULT 'CAD',
  "bankDetailsJson" JSONB,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BillingEntity_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "BillingEntity_code_key" ON "BillingEntity"("code");
CREATE INDEX IF NOT EXISTS "BillingEntity_countryCode_isActive_idx" ON "BillingEntity"("countryCode", "isActive");

-- Link Warehouse to optional BillingEntity
ALTER TABLE "Warehouse" ADD COLUMN IF NOT EXISTS "billingEntityId" TEXT;
CREATE INDEX IF NOT EXISTS "Warehouse_billingEntityId_idx" ON "Warehouse"("billingEntityId");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Warehouse_billingEntityId_fkey'
  ) THEN
    ALTER TABLE "Warehouse"
      ADD CONSTRAINT "Warehouse_billingEntityId_fkey"
      FOREIGN KEY ("billingEntityId") REFERENCES "BillingEntity"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 2. Customer configurable payment terms (Net-7 / Net-15 / Net-30 / Net-45 / Net-60)
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "paymentTermDays" INTEGER NOT NULL DEFAULT 15;

-- 3. CustomerBill additive CreditNote & Accounting Sync fields
ALTER TABLE "CustomerBill" ADD COLUMN IF NOT EXISTS "creditedAmount" DECIMAL(14, 2) NOT NULL DEFAULT 0;
ALTER TABLE "CustomerBill" ADD COLUMN IF NOT EXISTS "billingEntityId" TEXT;
ALTER TABLE "CustomerBill" ADD COLUMN IF NOT EXISTS "accountingProvider" TEXT;
ALTER TABLE "CustomerBill" ADD COLUMN IF NOT EXISTS "externalAccountingId" TEXT;
ALTER TABLE "CustomerBill" ADD COLUMN IF NOT EXISTS "accountingSyncedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "CustomerBill_billingEntityId_idx" ON "CustomerBill"("billingEntityId");
CREATE INDEX IF NOT EXISTS "CustomerBill_status_dueDate_idx" ON "CustomerBill"("status", "dueDate");

-- 4. Formal Credit Notes (immutable ledger credits linked to finalized CustomerBill)
CREATE TABLE IF NOT EXISTS "CreditNote" (
  "id" TEXT NOT NULL,
  "creditNoteNo" TEXT NOT NULL,
  "billId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "billingEntityId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "reason" TEXT NOT NULL,
  "amount" DECIMAL(14, 2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'CAD',
  "appliedAt" TIMESTAMP(3),
  "accountingProvider" TEXT,
  "externalAccountingId" TEXT,
  "accountingSyncedAt" TIMESTAMP(3),
  "createdBy" TEXT,
  "approvedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CreditNote_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CreditNote_billId_fkey"
    FOREIGN KEY ("billId") REFERENCES "CustomerBill"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CreditNote_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "CreditNote_amount_chk" CHECK ("amount" > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "CreditNote_creditNoteNo_key" ON "CreditNote"("creditNoteNo");
CREATE INDEX IF NOT EXISTS "CreditNote_billId_status_idx" ON "CreditNote"("billId", "status");
CREATE INDEX IF NOT EXISTS "CreditNote_customerId_status_idx" ON "CreditNote"("customerId", "status");

-- 5. Customer Portal Invoice Disputes
CREATE TABLE IF NOT EXISTS "BillDispute" (
  "id" TEXT NOT NULL,
  "disputeNo" TEXT NOT NULL,
  "billId" TEXT NOT NULL,
  "billChargeDetailId" TEXT,
  "customerId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "disputedAmount" DECIMAL(14, 2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'CAD',
  "reason" TEXT NOT NULL,
  "evidenceUrlsJson" JSONB,
  "resolutionNote" TEXT,
  "creditNoteId" TEXT,
  "resolvedBy" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BillDispute_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BillDispute_billId_fkey"
    FOREIGN KEY ("billId") REFERENCES "CustomerBill"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BillDispute_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "BillDispute_disputedAmount_chk" CHECK ("disputedAmount" > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "BillDispute_disputeNo_key" ON "BillDispute"("disputeNo");
CREATE INDEX IF NOT EXISTS "BillDispute_billId_status_idx" ON "BillDispute"("billId", "status");
CREATE INDEX IF NOT EXISTS "BillDispute_customerId_status_idx" ON "BillDispute"("customerId", "status");

-- 6. Dated FX Rate History for deterministic historical billing & P&L replay
CREATE TABLE IF NOT EXISTS "CurrencyRateHistory" (
  "id" TEXT NOT NULL,
  "currencyCode" TEXT NOT NULL,
  "effectiveDate" DATE NOT NULL,
  "rateToBase" DECIMAL(12, 6) NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'MANUAL',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CurrencyRateHistory_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CurrencyRateHistory_rateToBase_chk" CHECK ("rateToBase" > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "CurrencyRateHistory_currencyCode_effectiveDate_key"
  ON "CurrencyRateHistory"("currencyCode", "effectiveDate");
CREATE INDEX IF NOT EXISTS "CurrencyRateHistory_currencyCode_effectiveDate_idx"
  ON "CurrencyRateHistory"("currencyCode", "effectiveDate");
