-- Phase A (P0 Closeout) additive DDL & data hygiene
-- Executed after pre-DDL backup via: npx prisma db execute --file prisma/sql/phase_a_p0_closeout_additive.sql

-- 1. P0-06: Dictionary category ADJUST_REASON (required dropdown for inventory adjustments)
INSERT INTO "Dictionary" ("id", "category", "code", "label", "labelEn", "sortOrder", "isActive", "createdAt", "updatedAt")
VALUES
  ('dict-adj-cycle-count',     'ADJUST_REASON', 'CYCLE_COUNT',     '盘点差异', 'Cycle Count Variance', 10, true, NOW(), NOW()),
  ('dict-adj-damage',          'ADJUST_REASON', 'DAMAGE',          '货物破损', 'Damaged Goods',        20, true, NOW(), NOW()),
  ('dict-adj-found',           'ADJUST_REASON', 'FOUND',           '盘盈找回', 'Found Stock',          30, true, NOW(), NOW()),
  ('dict-adj-lost',            'ADJUST_REASON', 'LOST',            '货物丢失', 'Lost Stock',           40, true, NOW(), NOW()),
  ('dict-adj-receiving-short', 'ADJUST_REASON', 'RECEIVING_SHORT', '上架短少', 'Putaway Shortage',     50, true, NOW(), NOW()),
  ('dict-adj-opening',         'ADJUST_REASON', 'OPENING',         '期初建账', 'Opening Balance',      60, true, NOW(), NOW()),
  ('dict-adj-other',           'ADJUST_REASON', 'OTHER',           '其他原因', 'Other',                99, true, NOW(), NOW())
ON CONFLICT ("category", "code") DO UPDATE SET
  "label"     = EXCLUDED."label",
  "labelEn"   = EXCLUDED."labelEn",
  "sortOrder" = EXCLUDED."sortOrder",
  "isActive"  = true,
  "updatedAt" = NOW();

-- 2. P0-10: Per-warehouse IANA timezone for billing period boundaries
ALTER TABLE "Warehouse" ADD COLUMN IF NOT EXISTS "timezone" TEXT NOT NULL DEFAULT 'UTC';

UPDATE "Warehouse" SET "timezone" = CASE
  WHEN code LIKE 'WH-CA-TOR%' THEN 'America/Toronto'
  WHEN code LIKE 'WH-CA-VAN%' THEN 'America/Vancouver'
  WHEN code LIKE 'WH-AU-MEL%' THEN 'Australia/Melbourne'
  WHEN code LIKE 'WH-AU-SYD%' THEN 'Australia/Sydney'
  WHEN code LIKE 'WH-NZ-AKL%' THEN 'Pacific/Auckland'
  ELSE "timezone"
END;

-- 3. P0-09 / A5: Location pick sequence order
ALTER TABLE "Location" ADD COLUMN IF NOT EXISTS "pickSeq" INTEGER;

-- 4. P0-08 / A5: Remove leftover test inventory on deactivated test warehouses
DELETE FROM "InventoryDailySnapshot"
WHERE "warehouseId" IN (SELECT id FROM "Warehouse" WHERE "isActive" = false AND code IN ('WH-E2E-01', 'WH-OBF-E2E'))
   OR "inventoryId" IN (
     SELECT id FROM "Inventory"
     WHERE "warehouseId" IN (SELECT id FROM "Warehouse" WHERE "isActive" = false AND code IN ('WH-E2E-01', 'WH-OBF-E2E'))
   );

DELETE FROM "OutboundAllocation"
WHERE "inventoryId" IN (
  SELECT id FROM "Inventory"
  WHERE "warehouseId" IN (SELECT id FROM "Warehouse" WHERE "isActive" = false AND code IN ('WH-E2E-01', 'WH-OBF-E2E'))
);

DELETE FROM "InventoryTransaction"
WHERE "warehouseId" IN (SELECT id FROM "Warehouse" WHERE "isActive" = false AND code IN ('WH-E2E-01', 'WH-OBF-E2E'));

DELETE FROM "Inventory"
WHERE "warehouseId" IN (SELECT id FROM "Warehouse" WHERE "isActive" = false AND code IN ('WH-E2E-01', 'WH-OBF-E2E'));
