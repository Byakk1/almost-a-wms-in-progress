-- Additive DDL: persist exact settled amount per CustomerBill (`paidAmount`)
-- so `partially_paid` bills compute remaining receivables relationally instead
-- of matching free-text CustomerTransaction descriptions, and UI KPIs display
-- exact remaining balances.
--
-- Apply to test DB:
--   npx prisma db execute --file prisma/sql/bill_paid_amount_additive.sql
-- (with DATABASE_URL set to DATABASE_URL_TEST)
-- Apply to prod DB (after backup):
--   npx prisma db execute --file prisma/sql/bill_paid_amount_additive.sql

ALTER TABLE "CustomerBill"
  ADD COLUMN IF NOT EXISTS "paidAmount" DECIMAL(65,30) NOT NULL DEFAULT 0;

-- Idempotent backfill: bills already settled before this column existed had
-- their full billed amount collected.
UPDATE "CustomerBill"
SET "paidAmount" = "amount"
WHERE "status" = 'paid' AND "paidAmount" = 0 AND "amount" > 0;
