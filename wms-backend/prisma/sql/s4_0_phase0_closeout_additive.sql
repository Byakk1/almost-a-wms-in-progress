-- Phase 0 Closeout (PRD-301 / PRD-303 / PRD-305):
--   1. Add ON_HOLD_PRICING to OutboundOrderStatus enum + pricingStatus / pricingSnapshot on OutboundOrder
--   2. Add inbound container/pallet/carton billing dimensions on ReceivingOrder
--   3. Add minMonthlyCharge / freeStorageDays on Customer
--   4. Add peakSeasonMonths / peakMultiplier on RateCard
--   5. Create _cherry_sql_migrations ledger table for idempotent self-hosted upgrades

ALTER TYPE "OutboundOrderStatus" ADD VALUE IF NOT EXISTS 'ON_HOLD_PRICING';

ALTER TABLE "OutboundOrder"
  ADD COLUMN IF NOT EXISTS "pricingStatus" TEXT,
  ADD COLUMN IF NOT EXISTS "pricingSnapshot" JSONB;

ALTER TABLE "ReceivingOrder"
  ADD COLUMN IF NOT EXISTS "arrivalType" TEXT NOT NULL DEFAULT 'PARCEL',
  ADD COLUMN IF NOT EXISTS "palletCount" INTEGER,
  ADD COLUMN IF NOT EXISTS "cartonCount" INTEGER;

ALTER TABLE "Customer"
  ADD COLUMN IF NOT EXISTS "minMonthlyCharge" DECIMAL(14, 2),
  ADD COLUMN IF NOT EXISTS "freeStorageDays" INTEGER;

ALTER TABLE "RateCard"
  ADD COLUMN IF NOT EXISTS "peakSeasonMonths" TEXT,
  ADD COLUMN IF NOT EXISTS "peakMultiplier" DECIMAL(6, 3);

CREATE TABLE IF NOT EXISTS "_cherry_sql_migrations" (
  "filename" TEXT NOT NULL,
  "sha256" TEXT NOT NULL,
  "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "_cherry_sql_migrations_pkey" PRIMARY KEY ("filename")
);
