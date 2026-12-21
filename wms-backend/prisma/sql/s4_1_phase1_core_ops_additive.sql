-- Phase 1 Core Operations (PRD-304 / PRD-306 / PRD-307 / PRD-309):
--   1. PRD-304: Warehouse.unitSystem & RateCard.unitSystem (METRIC | IMPERIAL)
--   2. PRD-306: OutboundOrder.platformChannel & shipByDeadlineAt (24h/48h Semi-Managed SLA)
--   3. PRD-307: Location fixed pick-face binding, ReplenishmentTask source stock reservation,
--               PutawayRule.strategy, and WaveTemplate table
--   4. PRD-309: Scope ProductSerial uniqueness to (customerId, productId, serialNo)

ALTER TABLE "Warehouse"
  ADD COLUMN IF NOT EXISTS "unitSystem" TEXT NOT NULL DEFAULT 'METRIC';

ALTER TABLE "RateCard"
  ADD COLUMN IF NOT EXISTS "unitSystem" TEXT NOT NULL DEFAULT 'METRIC';

ALTER TABLE "OutboundOrder"
  ADD COLUMN IF NOT EXISTS "platformChannel" TEXT,
  ADD COLUMN IF NOT EXISTS "shipByDeadlineAt" TIMESTAMP(3);

ALTER TABLE "Location"
  ADD COLUMN IF NOT EXISTS "dedicatedCustomerId" TEXT,
  ADD COLUMN IF NOT EXISTS "dedicatedProductId" TEXT;

CREATE INDEX IF NOT EXISTS "Location_warehouseId_dedicatedProductId_idx"
  ON "Location"("warehouseId", "dedicatedProductId");

ALTER TABLE "ReplenishmentTask"
  ADD COLUMN IF NOT EXISTS "reservedInventoryId" TEXT,
  ADD COLUMN IF NOT EXISTS "reservedQty" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "PutawayRule"
  ADD COLUMN IF NOT EXISTS "strategy" TEXT NOT NULL DEFAULT 'EMPTY_BY_ZONE';

CREATE TABLE IF NOT EXISTS "WaveTemplate" (
  "id" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "strategy" TEXT NOT NULL DEFAULT 'PICK_AND_PASS',
  "carrier" TEXT,
  "orderShape" TEXT,
  "platformChannel" TEXT,
  "maxOrders" INTEGER NOT NULL DEFAULT 50,
  "cutoffHoursAhead" INTEGER,
  "scheduleCron" TEXT NOT NULL DEFAULT '0 10,14 * * *',
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "lastRunAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WaveTemplate_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WaveTemplate_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "WaveTemplate_warehouseId_isActive_idx"
  ON "WaveTemplate"("warehouseId", "isActive");

-- PRD-309: Scoped ProductSerial unique index (preflight + safe index swap)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "ProductSerial" GROUP BY "customerId", "productId", "serialNo" HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'PRD-309 preflight failed: duplicate ("customerId", "productId", "serialNo") rows exist in "ProductSerial"';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "ProductSerial_customerId_productId_serialNo_key"
  ON "ProductSerial"("customerId", "productId", "serialNo");

DROP INDEX IF EXISTS "ProductSerial_serialNo_key";

CREATE INDEX IF NOT EXISTS "ProductSerial_serialNo_idx"
  ON "ProductSerial"("serialNo");
