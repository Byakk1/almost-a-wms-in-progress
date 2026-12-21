-- S2-T2: ASN Line Discrepancy Workflow (non-blocking discrepancyStatus; preserves BILLABLE_RECEIVING & putaway rollup).
-- Additive, idempotent PostgreSQL DDL (zero Prisma schema-parity drift).

ALTER TABLE "ReceivingOrder" ADD COLUMN IF NOT EXISTS "blindReceipt" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ReceivingOrder" ADD COLUMN IF NOT EXISTS "containerNo" TEXT;
ALTER TABLE "ReceivingOrder" ADD COLUMN IF NOT EXISTS "sealNo" TEXT;
ALTER TABLE "ReceivingOrder" ADD COLUMN IF NOT EXISTS "externalAsnNo" TEXT;
ALTER TABLE "ReceivingOrder" ADD COLUMN IF NOT EXISTS "discrepancyStatus" TEXT NOT NULL DEFAULT 'NONE';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingOrder_discrepancyStatus_chk') THEN
    ALTER TABLE "ReceivingOrder"
      ADD CONSTRAINT "ReceivingOrder_discrepancyStatus_chk"
      CHECK ("discrepancyStatus" IN ('NONE', 'OPEN', 'RESOLVED'));
  END IF;
END $$;

ALTER TABLE "ReceivingItem" ADD COLUMN IF NOT EXISTS "damagedQty" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ReceivingItem" ADD COLUMN IF NOT EXISTS "isUnplanned" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ReceivingItem" ALTER COLUMN "expectedQty" SET DEFAULT 0;

ALTER TABLE "ReceivingLot" ADD COLUMN IF NOT EXISTS "damagedQty" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ReceivingLot" DROP CONSTRAINT IF EXISTS "ReceivingLot_qty_nonneg_chk";
ALTER TABLE "ReceivingLot" ADD CONSTRAINT "ReceivingLot_qty_nonneg_chk"
  CHECK ("qty" >= 0 AND "overQty" >= 0 AND "damagedQty" >= 0 AND ("qty" + "overQty" + "damagedQty") > 0);

CREATE TABLE IF NOT EXISTS "ReceivingDiscrepancy" (
  "id"               TEXT NOT NULL,
  "discrepancyNo"    TEXT NOT NULL,
  "receivingOrderId" TEXT NOT NULL,
  "receivingItemId"  TEXT,
  "warehouseId"      TEXT NOT NULL,
  "customerId"       TEXT NOT NULL,
  "productId"        TEXT,
  "exceptionCaseId"  TEXT,
  "type"             TEXT NOT NULL,
  "expectedQty"      INTEGER NOT NULL DEFAULT 0,
  "actualQty"        INTEGER NOT NULL DEFAULT 0,
  "affectedQty"      INTEGER NOT NULL,
  "status"           TEXT NOT NULL DEFAULT 'OPEN',
  "customerDecision" TEXT,
  "decidedBy"        TEXT,
  "decidedAt"        TIMESTAMP(3),
  "resolvedBy"       TEXT,
  "resolvedAt"       TIMESTAMP(3),
  "resolutionNote"   TEXT,
  "billableFee"      DECIMAL(10, 2),
  "manualChargeId"   TEXT,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ReceivingDiscrepancy_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ReceivingDiscrepancy_discrepancyNo_key"
  ON "ReceivingDiscrepancy"("discrepancyNo");
CREATE INDEX IF NOT EXISTS "ReceivingDiscrepancy_receivingOrderId_idx"
  ON "ReceivingDiscrepancy"("receivingOrderId");
CREATE INDEX IF NOT EXISTS "ReceivingDiscrepancy_warehouseId_status_idx"
  ON "ReceivingDiscrepancy"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "ReceivingDiscrepancy_customerId_status_idx"
  ON "ReceivingDiscrepancy"("customerId", "status");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingDiscrepancy_receivingOrderId_fkey') THEN
    ALTER TABLE "ReceivingDiscrepancy"
      ADD CONSTRAINT "ReceivingDiscrepancy_receivingOrderId_fkey"
      FOREIGN KEY ("receivingOrderId") REFERENCES "ReceivingOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingDiscrepancy_receivingItemId_fkey') THEN
    ALTER TABLE "ReceivingDiscrepancy"
      ADD CONSTRAINT "ReceivingDiscrepancy_receivingItemId_fkey"
      FOREIGN KEY ("receivingItemId") REFERENCES "ReceivingItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingDiscrepancy_warehouseId_fkey') THEN
    ALTER TABLE "ReceivingDiscrepancy"
      ADD CONSTRAINT "ReceivingDiscrepancy_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingDiscrepancy_customerId_fkey') THEN
    ALTER TABLE "ReceivingDiscrepancy"
      ADD CONSTRAINT "ReceivingDiscrepancy_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingDiscrepancy_productId_fkey') THEN
    ALTER TABLE "ReceivingDiscrepancy"
      ADD CONSTRAINT "ReceivingDiscrepancy_productId_fkey"
      FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingDiscrepancy_type_chk') THEN
    ALTER TABLE "ReceivingDiscrepancy"
      ADD CONSTRAINT "ReceivingDiscrepancy_type_chk"
      CHECK ("type" IN ('SHORTAGE', 'OVERAGE', 'DAMAGED', 'UNEXPECTED_SKU', 'LABEL_MISMATCH', 'EXPIRED'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingDiscrepancy_status_chk') THEN
    ALTER TABLE "ReceivingDiscrepancy"
      ADD CONSTRAINT "ReceivingDiscrepancy_status_chk"
      CHECK ("status" IN ('OPEN', 'WAITING_CUSTOMER', 'APPROVED', 'REJECTED', 'RESOLVED', 'CLOSED'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingDiscrepancy_decision_chk') THEN
    ALTER TABLE "ReceivingDiscrepancy"
      ADD CONSTRAINT "ReceivingDiscrepancy_decision_chk"
      CHECK ("customerDecision" IS NULL OR "customerDecision" IN ('ACCEPT_TO_STOCK', 'RETURN_TO_SUPPLIER', 'SCRAP', 'CLAIM_CARRIER', 'HOLD'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingDiscrepancy_affectedQty_nonneg_chk') THEN
    ALTER TABLE "ReceivingDiscrepancy"
      ADD CONSTRAINT "ReceivingDiscrepancy_affectedQty_nonneg_chk"
      CHECK ("affectedQty" >= 0);
  END IF;
END $$;
