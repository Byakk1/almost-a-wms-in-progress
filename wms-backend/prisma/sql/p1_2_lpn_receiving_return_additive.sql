-- P1-2: FBA Container-Level Management (LpnContainer + LpnDailySnapshot),
-- Flexible Over-Receipt Quarantine (ReceivingItem.overReceivedQty), and
-- Return Damage Photo Evidence (ReturnOrderItem.photoUrlsJson).
-- Additive, idempotent PostgreSQL DDL.

-- 1. ReceivingItem.overReceivedQty
ALTER TABLE "ReceivingItem" ADD COLUMN IF NOT EXISTS "overReceivedQty" INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReceivingItem_overReceivedQty_nonneg_chk') THEN
    ALTER TABLE "ReceivingItem"
      ADD CONSTRAINT "ReceivingItem_overReceivedQty_nonneg_chk" CHECK ("overReceivedQty" >= 0);
  END IF;
END $$;

-- 2. ReturnOrderItem.photoUrlsJson
ALTER TABLE "ReturnOrderItem" ADD COLUMN IF NOT EXISTS "photoUrlsJson" TEXT;

-- 3. LpnContainer
CREATE TABLE IF NOT EXISTS "LpnContainer" (
  "id" TEXT NOT NULL,
  "lpnCode" TEXT NOT NULL,
  "containerType" TEXT NOT NULL DEFAULT 'PALLET',
  "warehouseId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "locationId" TEXT,
  "fbaTransferId" TEXT,
  "fbaOrderId" TEXT,
  "lengthCm" DECIMAL(8, 1) NOT NULL,
  "widthCm" DECIMAL(8, 1) NOT NULL,
  "heightCm" DECIMAL(8, 1) NOT NULL,
  "volumeCbm" DECIMAL(10, 4) NOT NULL,
  "grossWeightKg" DECIMAL(10, 3) NOT NULL,
  "boxCount" INTEGER NOT NULL DEFAULT 1,
  "storageType" TEXT NOT NULL DEFAULT 'FBA',
  "status" TEXT NOT NULL DEFAULT 'IN_STORAGE',
  "inboundDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dispatchedAt" TIMESTAMP(3),
  "remark" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LpnContainer_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "LpnContainer_lpnCode_key" ON "LpnContainer" ("lpnCode");
CREATE INDEX IF NOT EXISTS "LpnContainer_warehouseId_status_idx" ON "LpnContainer" ("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "LpnContainer_customerId_status_inboundDate_idx" ON "LpnContainer" ("customerId", "status", "inboundDate");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LpnContainer_warehouseId_fkey') THEN
    ALTER TABLE "LpnContainer"
      ADD CONSTRAINT "LpnContainer_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LpnContainer_customerId_fkey') THEN
    ALTER TABLE "LpnContainer"
      ADD CONSTRAINT "LpnContainer_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LpnContainer_locationId_fkey') THEN
    ALTER TABLE "LpnContainer"
      ADD CONSTRAINT "LpnContainer_locationId_fkey"
      FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LpnContainer_status_chk') THEN
    ALTER TABLE "LpnContainer"
      ADD CONSTRAINT "LpnContainer_status_chk"
      CHECK ("status" IN ('IN_STORAGE', 'STAGED', 'DISPATCHED'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LpnContainer_containerType_chk') THEN
    ALTER TABLE "LpnContainer"
      ADD CONSTRAINT "LpnContainer_containerType_chk"
      CHECK ("containerType" IN ('PALLET', 'TRANSIT_CARTON'));
  END IF;
END $$;

-- 4. LpnDailySnapshot (daily FBA pallet / transit carton rent snapshot)
CREATE TABLE IF NOT EXISTS "LpnDailySnapshot" (
  "id" TEXT NOT NULL,
  "snapshotDate" DATE NOT NULL,
  "lpnContainerId" TEXT NOT NULL,
  "lpnCode" TEXT NOT NULL,
  "containerType" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "storageType" TEXT NOT NULL DEFAULT 'FBA',
  "volumeCbm" DECIMAL(10, 4) NOT NULL,
  "boxCount" INTEGER NOT NULL DEFAULT 1,
  "ageDays" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LpnDailySnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "LpnDailySnapshot_snapshotDate_lpnContainerId_key"
  ON "LpnDailySnapshot" ("snapshotDate", "lpnContainerId");
CREATE INDEX IF NOT EXISTS "LpnDailySnapshot_customerId_snapshotDate_idx"
  ON "LpnDailySnapshot" ("customerId", "snapshotDate");
