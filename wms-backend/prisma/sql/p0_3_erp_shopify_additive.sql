-- P0-3: Cross-Border ERP / Shopify Integration Apps & Channel SKU Bundle Mappings (additive, idempotent)

-- 1. ErpIntegrationApp: Shopify / Lingxing / Dianxiaomi / Temu / TikTok / Custom ERP connector registry
CREATE TABLE IF NOT EXISTS "ErpIntegrationApp" (
  "id" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "defaultWarehouseId" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "shopDomainOrAppId" TEXT NOT NULL,
  "encryptedCredentials" TEXT,
  "credentialHint" TEXT,
  "webhookSecretEncrypted" TEXT,
  "webhookSecretHint" TEXT,
  "syncOrdersEnabled" BOOLEAN NOT NULL DEFAULT true,
  "syncStockEnabled" BOOLEAN NOT NULL DEFAULT true,
  "lastOrderSyncAt" TIMESTAMP(3),
  "lastStockSyncAt" TIMESTAMP(3),
  "lastError" TEXT,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ErpIntegrationApp_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ErpIntegrationApp_customerId_platform_shopDomainOrAppId_key"
  ON "ErpIntegrationApp" ("customerId", "platform", "shopDomainOrAppId");
CREATE INDEX IF NOT EXISTS "ErpIntegrationApp_platform_shopDomainOrAppId_status_idx"
  ON "ErpIntegrationApp" ("platform", "shopDomainOrAppId", "status");
CREATE INDEX IF NOT EXISTS "ErpIntegrationApp_customerId_status_idx"
  ON "ErpIntegrationApp" ("customerId", "status");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ErpIntegrationApp_customerId_fkey') THEN
    ALTER TABLE "ErpIntegrationApp"
      ADD CONSTRAINT "ErpIntegrationApp_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ErpIntegrationApp_defaultWarehouseId_fkey') THEN
    ALTER TABLE "ErpIntegrationApp"
      ADD CONSTRAINT "ErpIntegrationApp_defaultWarehouseId_fkey"
      FOREIGN KEY ("defaultWarehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ErpIntegrationApp_status_chk') THEN
    ALTER TABLE "ErpIntegrationApp"
      ADD CONSTRAINT "ErpIntegrationApp_status_chk"
      CHECK ("status" IN ('ACTIVE', 'AUTH_EXPIRED', 'PAUSED'));
  END IF;
END $$;

-- 2. ChannelSkuMapping: 1:1 MSKU aliases & 1:N composite bundle explosion
CREATE TABLE IF NOT EXISTS "ChannelSkuMapping" (
  "id" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "platform" TEXT NOT NULL DEFAULT 'ALL',
  "externalSkuCode" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "bundleMultiplier" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ChannelSkuMapping_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ChannelSkuMapping_customerId_platform_externalSkuCode_productId_key"
  ON "ChannelSkuMapping" ("customerId", "platform", "externalSkuCode", "productId");
CREATE INDEX IF NOT EXISTS "ChannelSkuMapping_customerId_externalSkuCode_idx"
  ON "ChannelSkuMapping" ("customerId", "externalSkuCode");
CREATE INDEX IF NOT EXISTS "ChannelSkuMapping_productId_idx"
  ON "ChannelSkuMapping" ("productId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChannelSkuMapping_customerId_fkey') THEN
    ALTER TABLE "ChannelSkuMapping"
      ADD CONSTRAINT "ChannelSkuMapping_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChannelSkuMapping_productId_fkey') THEN
    ALTER TABLE "ChannelSkuMapping"
      ADD CONSTRAINT "ChannelSkuMapping_productId_fkey"
      FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ChannelSkuMapping_bundleMultiplier_pos_chk') THEN
    ALTER TABLE "ChannelSkuMapping"
      ADD CONSTRAINT "ChannelSkuMapping_bundleMultiplier_pos_chk"
      CHECK ("bundleMultiplier" >= 1);
  END IF;
END $$;
