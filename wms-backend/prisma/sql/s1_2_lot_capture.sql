-- S1-T2: End-to-end Lot & Expiry Capture (Receiving -> Putaway -> Inventory -> FEFO).
-- Additive, idempotent PostgreSQL DDL.

-- 1. Product expiry control & minimum remaining shelf life
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "isExpiryControlled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "minShelfLifeDays" INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Product_minShelfLifeDays_nonneg_chk') THEN
    ALTER TABLE "Product"
      ADD CONSTRAINT "Product_minShelfLifeDays_nonneg_chk"
      CHECK ("minShelfLifeDays" IS NULL OR "minShelfLifeDays" >= 0);
  END IF;
END $$;

-- 2. ReceivingItem latest lot/expiry snapshot fields
ALTER TABLE "ReceivingItem" ADD COLUMN IF NOT EXISTS "lotNo" TEXT;
ALTER TABLE "ReceivingItem" ADD COLUMN IF NOT EXISTS "expiryDate" TIMESTAMP(3);

-- 3. ReceivingLot: per-lot breakdown for each ReceivingItem (Prisma-native composite unique key)
CREATE TABLE IF NOT EXISTS "ReceivingLot" (
  "id"              TEXT NOT NULL,
  "receivingItemId" TEXT NOT NULL,
  "lotNo"           TEXT NOT NULL DEFAULT '',
  "expiryKey"       TEXT NOT NULL DEFAULT '',
  "expiryDate"      TIMESTAMP(3),
  "qty"             INTEGER NOT NULL DEFAULT 0,
  "overQty"         INTEGER NOT NULL DEFAULT 0,
  "isExpired"       BOOLEAN NOT NULL DEFAULT false,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ReceivingLot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ReceivingLot_receivingItemId_lotNo_expiryKey_key"
  ON "ReceivingLot"("receivingItemId", "lotNo", "expiryKey");

CREATE INDEX IF NOT EXISTS "ReceivingLot_receivingItemId_idx"
  ON "ReceivingLot"("receivingItemId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingLot_receivingItemId_fkey') THEN
    ALTER TABLE "ReceivingLot"
      ADD CONSTRAINT "ReceivingLot_receivingItemId_fkey"
      FOREIGN KEY ("receivingItemId") REFERENCES "ReceivingItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingLot_qty_nonneg_chk') THEN
    ALTER TABLE "ReceivingLot"
      ADD CONSTRAINT "ReceivingLot_qty_nonneg_chk"
      CHECK ("qty" >= 0 AND "overQty" >= 0 AND ("qty" + "overQty") > 0);
  END IF;
END $$;

-- 4. PutawayTask carries expiryDate from ReceivingLot into Inventory on putaway
ALTER TABLE "PutawayTask" ADD COLUMN IF NOT EXISTS "expiryDate" TIMESTAMP(3);
