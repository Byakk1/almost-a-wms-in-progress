-- Sprint 3 (S3-T2): Rule-driven Surcharges with per-customer scope override (code, customerScope).
-- Drops global Surcharge_code_key so customer-specific rules can override global rules with the same code.
-- Additive & idempotent; safe to replay.

ALTER TABLE "Surcharge" ADD COLUMN IF NOT EXISTS "conditionsJson" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "Surcharge" ADD COLUMN IF NOT EXISTS "customerId" TEXT;
ALTER TABLE "Surcharge" ADD COLUMN IF NOT EXISTS "customerScope" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Surcharge" ADD COLUMN IF NOT EXISTS "priority" INTEGER NOT NULL DEFAULT 100;
ALTER TABLE "Surcharge" ADD COLUMN IF NOT EXISTS "perUnit" TEXT NOT NULL DEFAULT 'ORDER';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Surcharge_perUnit_chk'
  ) THEN
    ALTER TABLE "Surcharge"
      ADD CONSTRAINT "Surcharge_perUnit_chk"
      CHECK ("perUnit" IN ('ORDER', 'PARCEL', 'ITEM', 'KG'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Surcharge_customerId_fkey'
  ) THEN
    ALTER TABLE "Surcharge"
      ADD CONSTRAINT "Surcharge_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

UPDATE "Surcharge"
SET "customerScope" = COALESCE("customerId", '')
WHERE "customerScope" = '' AND "customerId" IS NOT NULL;

DROP INDEX IF EXISTS "Surcharge_code_key";
CREATE UNIQUE INDEX IF NOT EXISTS "Surcharge_code_customerScope_key"
  ON "Surcharge"("code", "customerScope");
CREATE INDEX IF NOT EXISTS "Surcharge_customerId_isActive_idx"
  ON "Surcharge"("customerId", "isActive");
