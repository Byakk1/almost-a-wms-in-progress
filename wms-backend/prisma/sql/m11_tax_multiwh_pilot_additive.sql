-- Epic 1: Official CA/AU/NZ 3PL tax configuration
-- Deactivate provincial retail sales taxes (BC PST, MB RST/PST, SK PST) on standalone 3PL warehousing/freight
UPDATE "TaxRate"
SET "isActive" = false,
    "note" = '3PL独立仓储与纯第三方运费免征省税PST/RST，仅收联邦5% GST'
WHERE "id" IN ('TR-CA-BC-PST', 'TR-CA-MB-PST', 'TR-CA-SK-PST');

-- Seed domestic Australia 10% GST (ATO) and New Zealand 15% GST (IRD) for local warehouse fulfillment
INSERT INTO "TaxRate" ("id", "countryCode", "jurisdiction", "taxType", "ratePercent", "effectiveFrom", "effectiveTo", "isActive", "note", "createdAt", "updatedAt")
VALUES
  ('TR-AU-GST', 'AU', 'AU', 'GST', 10.000, '2000-07-01T00:00:00.000Z', NULL, true, 'ATO 澳洲本土3PL仓储与国内货运标准10% GST', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('TR-NZ-GST', 'NZ', 'NZ', 'GST', 15.000, '2010-10-01T00:00:00.000Z', NULL, true, 'IRD 新西兰本土3PL仓储与国内货运标准15% GST', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO UPDATE SET
  "ratePercent" = EXCLUDED."ratePercent",
  "isActive" = true,
  "note" = EXCLUDED."note",
  "updatedAt" = CURRENT_TIMESTAMP;

-- Epic 2 (M11): Reserve User.customerId for future CUSTOMER portal linkage (portal stays closed)
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "customerId" TEXT;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'User_customerId_fkey'
  ) THEN
    ALTER TABLE "User"
      ADD CONSTRAINT "User_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS "User_customerId_idx" ON "User"("customerId");

-- Epic 3 (M9): Deactivate leftover E2E/fixture warehouses so UI dropdowns show only the 8 real warehouses
UPDATE "Warehouse"
SET "isActive" = false
WHERE "code" NOT IN ('AUMEL4', 'AUSYN1', 'AUSYN3', 'CAVAN1', 'CAVAN3', 'CAYYZ2', 'CAYYZ7', 'NZAKL1');
