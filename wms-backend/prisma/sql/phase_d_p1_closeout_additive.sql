-- Phase D Additive DDL: P1-13 (Product.safetyStock) + P1-10 (OutboundOrder customerRef index + ApiKey table)
-- Idempotent: safe to run repeatedly on both production (/postgres) and test (/wms_test).

ALTER TABLE "Product"
  ADD COLUMN IF NOT EXISTS "safetyStock" INTEGER NOT NULL DEFAULT 0;

-- Regular composite index (NOT unique: production retains 2 legacy duplicate customerRef pairs)
CREATE INDEX IF NOT EXISTS "OutboundOrder_customerId_customerRef_idx"
  ON "OutboundOrder"("customerId", "customerRef");

CREATE TABLE IF NOT EXISTS "ApiKey" (
  "id"          TEXT NOT NULL,
  "name"        TEXT NOT NULL,
  "keyPrefix"   TEXT NOT NULL,
  "keyHash"     TEXT NOT NULL,
  "role"        "Role" NOT NULL DEFAULT 'OPERATOR',
  "warehouseId" TEXT,
  "isActive"    BOOLEAN NOT NULL DEFAULT true,
  "expiresAt"   TIMESTAMP(3),
  "lastUsedAt"  TIMESTAMP(3),
  "createdBy"   TEXT,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ApiKey_keyHash_key" UNIQUE ("keyHash"),
  CONSTRAINT "ApiKey_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "ApiKey_isActive_idx" ON "ApiKey"("isActive");
CREATE INDEX IF NOT EXISTS "ApiKey_warehouseId_idx" ON "ApiKey"("warehouseId");
