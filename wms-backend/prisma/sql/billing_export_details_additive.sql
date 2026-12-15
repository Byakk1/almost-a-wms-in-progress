-- Cherry WMS — Batch 3 Billing Export Details & Bill Currency Snapshot Additive DDL
-- Idempotent, zero breaking changes.
-- Apply ONLY to DATABASE_URL_TEST first; apply to PROD ONLY after backup & explicit approval.
-- Never run prisma migrate dev / db push.

ALTER TABLE "CustomerBill"
  ADD COLUMN IF NOT EXISTS "currency" TEXT NOT NULL DEFAULT 'CAD';

CREATE TABLE IF NOT EXISTS "BillChargeDetail" (
  "id"          TEXT NOT NULL,
  "billId"      TEXT NOT NULL,
  "sourceType"  TEXT NOT NULL,
  "sourceId"    TEXT NOT NULL,
  "sourceNo"    TEXT,
  "feeType"     TEXT NOT NULL,
  "kind"        TEXT NOT NULL DEFAULT 'BASE',
  "description" TEXT,
  "eventDate"   TIMESTAMP(3),
  "quantity"    DECIMAL(14, 4),
  "unit"        TEXT,
  "unitPrice"   DECIMAL(14, 4),
  "amount"      DECIMAL(14, 2) NOT NULL,
  "currency"    TEXT NOT NULL DEFAULT 'CAD',
  "meta"        JSONB,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BillChargeDetail_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BillChargeDetail_billId_fkey" FOREIGN KEY ("billId")
    REFERENCES "CustomerBill"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "BillChargeDetail_billId_feeType_idx"
  ON "BillChargeDetail" ("billId", "feeType");

CREATE INDEX IF NOT EXISTS "BillChargeDetail_billId_sourceType_idx"
  ON "BillChargeDetail" ("billId", "sourceType");

CREATE INDEX IF NOT EXISTS "BillChargeDetail_sourceType_sourceId_idx"
  ON "BillChargeDetail" ("sourceType", "sourceId");
