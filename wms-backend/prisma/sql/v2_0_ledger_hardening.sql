-- PRD-402 (V2.0 Concurrency & Inventory Ledger Hardening) — additive & idempotent

-- 1. Safe non-destructive validation of Inventory_qty_nonneg_chk when zero violating rows exist
DO $$
DECLARE
  bad_count INTEGER := 0;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Inventory_qty_nonneg_chk' AND NOT convalidated
  ) THEN
    SELECT COUNT(*) INTO bad_count
    FROM "Inventory"
    WHERE "availableQty" < 0
       OR "frozenQty" < 0
       OR "totalQty" < 0
       OR "totalQty" <> ("availableQty" + "frozenQty");
    IF bad_count = 0 THEN
      ALTER TABLE "Inventory" VALIDATE CONSTRAINT "Inventory_qty_nonneg_chk";
    ELSE
      RAISE NOTICE 'Skipping Inventory_qty_nonneg_chk VALIDATE: % legacy violating row(s) detected', bad_count;
    END IF;
  END IF;
END $$;

-- 2. Non-unique composite bucket lookup index on Inventory (zero-failure upgrade on legacy DBs)
CREATE INDEX IF NOT EXISTS "Inventory_bucket_lookup_idx"
  ON "Inventory"("warehouseId", "customerId", "productId", "locationId", "inventoryStatus", "storageType", "batchNo", "expiryDate");

-- 3. Inventory.freezeReason to distinguish short-pick freezes from quality/recall/damage holds
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "freezeReason" TEXT;

-- 4. InventoryTransaction.inventoryId for exact per-lot movement attribution in StockCount.approve()
ALTER TABLE "InventoryTransaction" ADD COLUMN IF NOT EXISTS "inventoryId" TEXT;
CREATE INDEX IF NOT EXISTS "InventoryTransaction_inventoryId_createdAt_idx"
  ON "InventoryTransaction"("inventoryId", "createdAt");

-- 5. SecondarySortSlotItem for per-SKU tracking in wave secondary sort wall
CREATE TABLE IF NOT EXISTS "SecondarySortSlotItem" (
  "id" TEXT NOT NULL,
  "slotId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "requiredQty" INTEGER NOT NULL,
  "sortedQty" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SecondarySortSlotItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SecondarySortSlotItem_slotId_fkey"
    FOREIGN KEY ("slotId") REFERENCES "SecondarySortSlot"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SecondarySortSlotItem_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "SecondarySortSlotItem_qty_chk" CHECK ("requiredQty" > 0 AND "sortedQty" >= 0 AND "sortedQty" <= "requiredQty")
);

CREATE UNIQUE INDEX IF NOT EXISTS "SecondarySortSlotItem_slotId_productId_key"
  ON "SecondarySortSlotItem"("slotId", "productId");
CREATE INDEX IF NOT EXISTS "SecondarySortSlotItem_slotId_idx"
  ON "SecondarySortSlotItem"("slotId");
