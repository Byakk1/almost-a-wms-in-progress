-- P0-2: Multi-tenant CustomerScoped API Keys / Webhooks / Outbox + CarrierAccount & OrderLabel v2 (additive, idempotent)

-- 1. ApiKey: customerId scoping for CUSTOMER-role ck_cust_* machine keys
ALTER TABLE "ApiKey" ADD COLUMN IF NOT EXISTS "customerId" TEXT;
CREATE INDEX IF NOT EXISTS "ApiKey_customerId_isActive_idx" ON "ApiKey" ("customerId", "isActive");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ApiKey_customerId_fkey') THEN
    ALTER TABLE "ApiKey"
      ADD CONSTRAINT "ApiKey_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 2. WebhookSubscription: customerId tenant isolation
ALTER TABLE "WebhookSubscription" ADD COLUMN IF NOT EXISTS "customerId" TEXT;
CREATE INDEX IF NOT EXISTS "WebhookSubscription_customerId_isActive_idx" ON "WebhookSubscription" ("customerId", "isActive");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WebhookSubscription_customerId_fkey') THEN
    ALTER TABLE "WebhookSubscription"
      ADD CONSTRAINT "WebhookSubscription_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 3. OutboxEvent: customerId tenant tagging
ALTER TABLE "OutboxEvent" ADD COLUMN IF NOT EXISTS "customerId" TEXT;
CREATE INDEX IF NOT EXISTS "OutboxEvent_customerId_status_nextRetryAt_idx" ON "OutboxEvent" ("customerId", "status", "nextRetryAt");

-- 4. CarrierAccount: multi-carrier aggregator & BYOA account pool
CREATE TABLE IF NOT EXISTS "CarrierAccount" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "adapterType" TEXT NOT NULL DEFAULT 'SANDBOX',
  "ownerType" TEXT NOT NULL DEFAULT 'WAREHOUSE',
  "warehouseId" TEXT,
  "customerId" TEXT,
  "carrierCode" TEXT NOT NULL DEFAULT 'ALL',
  "encryptedApiToken" TEXT,
  "tokenHint" TEXT,
  "externalAccountId" TEXT,
  "apiBaseUrl" TEXT,
  "labelFormat" TEXT NOT NULL DEFAULT 'ZPL',
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CarrierAccount_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CarrierAccount_code_key" ON "CarrierAccount" ("code");
CREATE INDEX IF NOT EXISTS "CarrierAccount_warehouseId_carrierCode_isActive_idx" ON "CarrierAccount" ("warehouseId", "carrierCode", "isActive");
CREATE INDEX IF NOT EXISTS "CarrierAccount_customerId_isActive_idx" ON "CarrierAccount" ("customerId", "isActive");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CarrierAccount_warehouseId_fkey') THEN
    ALTER TABLE "CarrierAccount"
      ADD CONSTRAINT "CarrierAccount_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CarrierAccount_customerId_fkey') THEN
    ALTER TABLE "CarrierAccount"
      ADD CONSTRAINT "CarrierAccount_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CarrierAccount_adapterType_chk') THEN
    ALTER TABLE "CarrierAccount"
      ADD CONSTRAINT "CarrierAccount_adapterType_chk"
      CHECK ("adapterType" IN ('SANDBOX', 'SHIPPO', 'EASYPOST'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CarrierAccount_ownerType_chk') THEN
    ALTER TABLE "CarrierAccount"
      ADD CONSTRAINT "CarrierAccount_ownerType_chk"
      CHECK ("ownerType" IN ('WAREHOUSE', 'CUSTOMER'));
  END IF;
END $$;

-- 5. OrderLabel: aggregator metadata, carrier quoted cost & void lifecycle
ALTER TABLE "OrderLabel" ADD COLUMN IF NOT EXISTS "carrierAccountId" TEXT;
ALTER TABLE "OrderLabel" ADD COLUMN IF NOT EXISTS "serviceLevel" TEXT;
ALTER TABLE "OrderLabel" ADD COLUMN IF NOT EXISTS "externalShipmentId" TEXT;
ALTER TABLE "OrderLabel" ADD COLUMN IF NOT EXISTS "externalRateId" TEXT;
ALTER TABLE "OrderLabel" ADD COLUMN IF NOT EXISTS "carrierQuotedCost" DECIMAL(10, 2);
ALTER TABLE "OrderLabel" ADD COLUMN IF NOT EXISTS "costCurrency" TEXT;
ALTER TABLE "OrderLabel" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE "OrderLabel" ADD COLUMN IF NOT EXISTS "voidedAt" TIMESTAMP(3);
ALTER TABLE "OrderLabel" ADD COLUMN IF NOT EXISTS "voidError" TEXT;

CREATE INDEX IF NOT EXISTS "OrderLabel_outboundOrderId_status_idx" ON "OrderLabel" ("outboundOrderId", "status");
CREATE INDEX IF NOT EXISTS "OrderLabel_carrierAccountId_idx" ON "OrderLabel" ("carrierAccountId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'OrderLabel_carrierAccountId_fkey') THEN
    ALTER TABLE "OrderLabel"
      ADD CONSTRAINT "OrderLabel_carrierAccountId_fkey"
      FOREIGN KEY ("carrierAccountId") REFERENCES "CarrierAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'OrderLabel_status_chk') THEN
    ALTER TABLE "OrderLabel"
      ADD CONSTRAINT "OrderLabel_status_chk"
      CHECK ("status" IN ('ACTIVE', 'VOID_REQUESTED', 'VOIDED', 'REFUNDED', 'VOID_FAILED'));
  END IF;
END $$;
