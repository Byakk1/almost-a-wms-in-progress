-- S1-T1: Scope Product.sku to (customerId, sku) and Location.code to (warehouseId, code).
--
-- Additive + index-swap DDL (idempotent; safe on both clean installs and existing DBs).
-- Preflight aborts before touching any index if duplicate scoped keys exist.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "Product" GROUP BY "customerId", "sku" HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'S1-T1 preflight failed: duplicate ("customerId", "sku") rows exist in "Product"';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Location" GROUP BY "warehouseId", "code" HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'S1-T1 preflight failed: duplicate ("warehouseId", "code") rows exist in "Location"';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "Product_customerId_sku_key"
  ON "Product"("customerId", "sku");

CREATE UNIQUE INDEX IF NOT EXISTS "Location_warehouseId_code_key"
  ON "Location"("warehouseId", "code");

DROP INDEX IF EXISTS "Product_sku_key";
DROP INDEX IF EXISTS "Location_code_key";

CREATE INDEX IF NOT EXISTS "Product_sku_idx"
  ON "Product"("sku");
