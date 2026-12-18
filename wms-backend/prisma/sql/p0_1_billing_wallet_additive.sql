-- P0-1: Billing accuracy, configurable DIM weight, and prepaid wallet hold gate (additive, idempotent)

-- 1. OutboundOrderStatus: add ON_HOLD_FUNDS for insufficient-funds hold before inventory allocation
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'OutboundOrderStatus') THEN
    ALTER TYPE "OutboundOrderStatus" ADD VALUE IF NOT EXISTS 'ON_HOLD_FUNDS';
  END IF;
END $$;

-- 2. Customer: frozenBalance, customDimDivisor, enforcePrepaidHold
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "frozenBalance" DECIMAL(14, 2) NOT NULL DEFAULT 0;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "customDimDivisor" INTEGER;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "enforcePrepaidHold" BOOLEAN NOT NULL DEFAULT true;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Customer_frozenBalance_nonneg_chk') THEN
    ALTER TABLE "Customer"
      ADD CONSTRAINT "Customer_frozenBalance_nonneg_chk" CHECK ("frozenBalance" >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Customer_customDimDivisor_pos_chk') THEN
    ALTER TABLE "Customer"
      ADD CONSTRAINT "Customer_customDimDivisor_pos_chk" CHECK ("customDimDivisor" IS NULL OR "customDimDivisor" > 0);
  END IF;
END $$;

-- 3. OutboundOrder: estimatedFreezeAmount, freezeCurrency, freezeReleasedAt
ALTER TABLE "OutboundOrder" ADD COLUMN IF NOT EXISTS "estimatedFreezeAmount" DECIMAL(10, 2) NOT NULL DEFAULT 0;
ALTER TABLE "OutboundOrder" ADD COLUMN IF NOT EXISTS "freezeCurrency" TEXT;
ALTER TABLE "OutboundOrder" ADD COLUMN IF NOT EXISTS "freezeReleasedAt" TIMESTAMP(3);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'OutboundOrder_estimatedFreezeAmount_nonneg_chk') THEN
    ALTER TABLE "OutboundOrder"
      ADD CONSTRAINT "OutboundOrder_estimatedFreezeAmount_nonneg_chk" CHECK ("estimatedFreezeAmount" >= 0);
  END IF;
END $$;

-- 4. RateCard: cardRole (SELL | COST), dimDivisor, dimExemptionRatio
ALTER TABLE "RateCard" ADD COLUMN IF NOT EXISTS "cardRole" TEXT NOT NULL DEFAULT 'SELL';
ALTER TABLE "RateCard" ADD COLUMN IF NOT EXISTS "dimDivisor" INTEGER NOT NULL DEFAULT 5000;
ALTER TABLE "RateCard" ADD COLUMN IF NOT EXISTS "dimExemptionRatio" DECIMAL(4, 2);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RateCard_cardRole_chk') THEN
    ALTER TABLE "RateCard"
      ADD CONSTRAINT "RateCard_cardRole_chk" CHECK ("cardRole" IN ('SELL', 'COST'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RateCard_dimDivisor_pos_chk') THEN
    ALTER TABLE "RateCard"
      ADD CONSTRAINT "RateCard_dimDivisor_pos_chk" CHECK ("dimDivisor" > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RateCard_dimExemptionRatio_pos_chk') THEN
    ALTER TABLE "RateCard"
      ADD CONSTRAINT "RateCard_dimExemptionRatio_pos_chk" CHECK ("dimExemptionRatio" IS NULL OR "dimExemptionRatio" >= 1);
  END IF;
END $$;
