-- Phase 2 Additive Schema Migration (Idempotent, Non-Destructive)
-- Covers: WarehouseZone, LocationTypeConfig, PackagingMaterial, PackagingConsumption,
--         PickCart, ProductSerial, UnclaimedParcel, OdaRemoteArea, GeoRegionAlias,
--         LogisticsRule, Country, Currency, BankAccount, PickupOrder, TransitDispatch
--         + additive nullable columns on Warehouse, OutboundOrder, Box.

-- 1. Additive columns on existing tables
ALTER TABLE "Warehouse" ADD COLUMN IF NOT EXISTS "pickupAddress" TEXT;
ALTER TABLE "OutboundOrder" ADD COLUMN IF NOT EXISTS "isOdaRemote" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "OutboundOrder" ADD COLUMN IF NOT EXISTS "addressCheckStatus" TEXT;
ALTER TABLE "OutboundOrder" ADD COLUMN IF NOT EXISTS "addressCheckNotes" TEXT;
ALTER TABLE "Box" ADD COLUMN IF NOT EXISTS "transitDispatchId" TEXT;

-- 2. WarehouseZone
CREATE TABLE IF NOT EXISTS "WarehouseZone" (
  "id" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "zoneType" TEXT NOT NULL DEFAULT 'STORAGE',
  "temperatureType" TEXT NOT NULL DEFAULT 'AMBIENT',
  "remark" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WarehouseZone_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WarehouseZone_warehouseId_code_key" ON "WarehouseZone"("warehouseId", "code");
CREATE INDEX IF NOT EXISTS "WarehouseZone_warehouseId_zoneType_idx" ON "WarehouseZone"("warehouseId", "zoneType");

-- 3. LocationTypeConfig
CREATE TABLE IF NOT EXISTS "LocationTypeConfig" (
  "id" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "lengthCm" DECIMAL(8,1),
  "widthCm" DECIMAL(8,1),
  "heightCm" DECIMAL(8,1),
  "maxWeightKg" DECIMAL(10,2),
  "maxVolumeCbm" DECIMAL(10,4),
  "allowMixedSku" BOOLEAN NOT NULL DEFAULT true,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LocationTypeConfig_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "LocationTypeConfig_warehouseId_code_key" ON "LocationTypeConfig"("warehouseId", "code");
CREATE INDEX IF NOT EXISTS "LocationTypeConfig_warehouseId_isActive_idx" ON "LocationTypeConfig"("warehouseId", "isActive");

-- 4. PackagingMaterial
CREATE TABLE IF NOT EXISTS "PackagingMaterial" (
  "id" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'CARTON',
  "lengthCm" DECIMAL(8,1),
  "widthCm" DECIMAL(8,1),
  "heightCm" DECIMAL(8,1),
  "unitPrice" DECIMAL(10,2) NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'CAD',
  "stockQty" INTEGER NOT NULL DEFAULT 0,
  "safetyStock" INTEGER NOT NULL DEFAULT 0,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PackagingMaterial_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PackagingMaterial_warehouseId_code_key" ON "PackagingMaterial"("warehouseId", "code");
CREATE INDEX IF NOT EXISTS "PackagingMaterial_warehouseId_isActive_idx" ON "PackagingMaterial"("warehouseId", "isActive");

-- 5. PackagingConsumption
CREATE TABLE IF NOT EXISTS "PackagingConsumption" (
  "id" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "materialId" TEXT NOT NULL,
  "outboundOrderId" TEXT,
  "orderNo" TEXT,
  "qty" INTEGER NOT NULL,
  "unitPriceSnapshot" DECIMAL(10,2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'CAD',
  "totalAmount" DECIMAL(10,2) NOT NULL,
  "billable" BOOLEAN NOT NULL DEFAULT true,
  "remark" TEXT,
  "consumedBy" TEXT,
  "consumedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PackagingConsumption_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "PackagingConsumption_warehouseId_consumedAt_idx" ON "PackagingConsumption"("warehouseId", "consumedAt");
CREATE INDEX IF NOT EXISTS "PackagingConsumption_customerId_consumedAt_idx" ON "PackagingConsumption"("customerId", "consumedAt");
CREATE INDEX IF NOT EXISTS "PackagingConsumption_outboundOrderId_idx" ON "PackagingConsumption"("outboundOrderId");

-- 6. PickCart
CREATE TABLE IF NOT EXISTS "PickCart" (
  "id" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "slotCount" INTEGER NOT NULL DEFAULT 12,
  "status" TEXT NOT NULL DEFAULT 'IDLE',
  "currentWaveId" TEXT,
  "remark" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PickCart_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PickCart_warehouseId_code_key" ON "PickCart"("warehouseId", "code");
CREATE INDEX IF NOT EXISTS "PickCart_warehouseId_status_idx" ON "PickCart"("warehouseId", "status");

-- 7. ProductSerial
CREATE TABLE IF NOT EXISTS "ProductSerial" (
  "id" TEXT NOT NULL,
  "serialNo" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "locationId" TEXT,
  "receivingOrderId" TEXT,
  "outboundOrderId" TEXT,
  "returnOrderId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'IN_STOCK',
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "shippedAt" TIMESTAMP(3),
  "remark" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductSerial_pkey" PRIMARY KEY ("id")
);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'ProductSerial_customerId_productId_serialNo_key'
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS "ProductSerial_serialNo_key" ON "ProductSerial"("serialNo");
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS "ProductSerial_warehouseId_productId_status_idx" ON "ProductSerial"("warehouseId", "productId", "status");
CREATE INDEX IF NOT EXISTS "ProductSerial_customerId_status_idx" ON "ProductSerial"("customerId", "status");
CREATE INDEX IF NOT EXISTS "ProductSerial_outboundOrderId_idx" ON "ProductSerial"("outboundOrderId");
CREATE INDEX IF NOT EXISTS "ProductSerial_receivingOrderId_idx" ON "ProductSerial"("receivingOrderId");

-- 8. UnclaimedParcel
CREATE TABLE IF NOT EXISTS "UnclaimedParcel" (
  "id" TEXT NOT NULL,
  "parcelNo" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "trackingNo" TEXT NOT NULL,
  "carrier" TEXT,
  "weightKg" DECIMAL(10,3),
  "tempLocationCode" TEXT,
  "description" TEXT,
  "photoUrlsJson" TEXT,
  "status" TEXT NOT NULL DEFAULT 'UNCLAIMED',
  "claimedCustomerId" TEXT,
  "claimNote" TEXT,
  "convertedDocType" TEXT,
  "convertedDocId" TEXT,
  "convertedDocNo" TEXT,
  "receivedBy" TEXT,
  "claimedAt" TIMESTAMP(3),
  "resolvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "UnclaimedParcel_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "UnclaimedParcel_parcelNo_key" ON "UnclaimedParcel"("parcelNo");
CREATE INDEX IF NOT EXISTS "UnclaimedParcel_warehouseId_status_idx" ON "UnclaimedParcel"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "UnclaimedParcel_trackingNo_idx" ON "UnclaimedParcel"("trackingNo");
CREATE INDEX IF NOT EXISTS "UnclaimedParcel_claimedCustomerId_idx" ON "UnclaimedParcel"("claimedCustomerId");

-- 9. OdaRemoteArea
CREATE TABLE IF NOT EXISTS "OdaRemoteArea" (
  "id" TEXT NOT NULL,
  "countryCode" TEXT NOT NULL,
  "postalPrefix" TEXT NOT NULL,
  "carrierCode" TEXT NOT NULL DEFAULT '',
  "surchargeAmount" DECIMAL(10,2),
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "regionName" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OdaRemoteArea_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "OdaRemoteArea_countryCode_postalPrefix_carrierCode_key" ON "OdaRemoteArea"("countryCode", "postalPrefix", "carrierCode");
CREATE INDEX IF NOT EXISTS "OdaRemoteArea_countryCode_isActive_idx" ON "OdaRemoteArea"("countryCode", "isActive");

-- 10. GeoRegionAlias
CREATE TABLE IF NOT EXISTS "GeoRegionAlias" (
  "id" TEXT NOT NULL,
  "countryCode" TEXT NOT NULL,
  "canonicalCode" TEXT NOT NULL,
  "aliasName" TEXT NOT NULL,
  "cityName" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GeoRegionAlias_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "GeoRegionAlias_countryCode_aliasName_key" ON "GeoRegionAlias"("countryCode", "aliasName");
CREATE INDEX IF NOT EXISTS "GeoRegionAlias_countryCode_canonicalCode_idx" ON "GeoRegionAlias"("countryCode", "canonicalCode");

-- 11. LogisticsRule
CREATE TABLE IF NOT EXISTS "LogisticsRule" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "priority" INTEGER NOT NULL DEFAULT 100,
  "ruleType" TEXT NOT NULL DEFAULT 'ROUTING',
  "action" TEXT NOT NULL DEFAULT 'ASSIGN_PRODUCT',
  "conditionsJson" TEXT NOT NULL DEFAULT '{}',
  "targetCarrier" TEXT,
  "targetServiceName" TEXT,
  "blockReason" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LogisticsRule_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "LogisticsRule_code_key" ON "LogisticsRule"("code");
CREATE INDEX IF NOT EXISTS "LogisticsRule_isActive_priority_idx" ON "LogisticsRule"("isActive", "priority");

-- 12. Country
CREATE TABLE IF NOT EXISTS "Country" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "iso3" TEXT,
  "nameZh" TEXT NOT NULL,
  "nameEn" TEXT NOT NULL,
  "defaultCurrency" TEXT NOT NULL DEFAULT 'USD',
  "postalRegex" TEXT,
  "region" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Country_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Country_code_key" ON "Country"("code");
CREATE INDEX IF NOT EXISTS "Country_isActive_idx" ON "Country"("isActive");

-- 13. Currency
CREATE TABLE IF NOT EXISTS "Currency" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "symbol" TEXT NOT NULL DEFAULT '$',
  "nameZh" TEXT NOT NULL,
  "nameEn" TEXT NOT NULL,
  "exchangeRateToBase" DECIMAL(12,6) NOT NULL DEFAULT 1,
  "isBase" BOOLEAN NOT NULL DEFAULT false,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Currency_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Currency_code_key" ON "Currency"("code");
CREATE INDEX IF NOT EXISTS "Currency_isActive_idx" ON "Currency"("isActive");

-- 14. BankAccount
CREATE TABLE IF NOT EXISTS "BankAccount" (
  "id" TEXT NOT NULL,
  "accountCode" TEXT NOT NULL,
  "bankName" TEXT NOT NULL,
  "accountName" TEXT NOT NULL,
  "accountNo" TEXT NOT NULL,
  "currencyCode" TEXT NOT NULL DEFAULT 'CAD',
  "countryCode" TEXT NOT NULL DEFAULT 'CA',
  "swiftCode" TEXT,
  "iban" TEXT,
  "routingNo" TEXT,
  "remark" TEXT,
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BankAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "BankAccount_accountCode_key" ON "BankAccount"("accountCode");
CREATE INDEX IF NOT EXISTS "BankAccount_currencyCode_isActive_idx" ON "BankAccount"("currencyCode", "isActive");

-- 15. PickupOrder
CREATE TABLE IF NOT EXISTS "PickupOrder" (
  "id" TEXT NOT NULL,
  "pickupNo" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "contactName" TEXT NOT NULL,
  "contactPhone" TEXT NOT NULL,
  "pickupAddress" TEXT NOT NULL,
  "scheduledDate" DATE NOT NULL,
  "timeSlot" TEXT,
  "expectedBoxes" INTEGER NOT NULL DEFAULT 1,
  "driverName" TEXT,
  "vehicleNo" TEXT,
  "status" TEXT NOT NULL DEFAULT 'REQUESTED',
  "transitOrderId" TEXT,
  "remark" TEXT,
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PickupOrder_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PickupOrder_pickupNo_key" ON "PickupOrder"("pickupNo");
CREATE INDEX IF NOT EXISTS "PickupOrder_warehouseId_status_idx" ON "PickupOrder"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "PickupOrder_customerId_scheduledDate_idx" ON "PickupOrder"("customerId", "scheduledDate");

-- 16. TransitDispatch
CREATE TABLE IF NOT EXISTS "TransitDispatch" (
  "id" TEXT NOT NULL,
  "dispatchNo" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "carrier" TEXT NOT NULL,
  "vehicleNo" TEXT,
  "sealNo" TEXT,
  "destination" TEXT,
  "boxCount" INTEGER NOT NULL DEFAULT 0,
  "totalWeightKg" DECIMAL(10,3) NOT NULL DEFAULT 0,
  "totalChargeWeightKg" DECIMAL(10,3) NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "dispatchedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "remark" TEXT,
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TransitDispatch_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "TransitDispatch_dispatchNo_key" ON "TransitDispatch"("dispatchNo");
CREATE INDEX IF NOT EXISTS "TransitDispatch_warehouseId_status_idx" ON "TransitDispatch"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "Box_transitDispatchId_idx" ON "Box"("transitDispatchId");

-- 17. Foreign keys (guarded idempotently)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WarehouseZone_warehouseId_fkey') THEN
    ALTER TABLE "WarehouseZone" ADD CONSTRAINT "WarehouseZone_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LocationTypeConfig_warehouseId_fkey') THEN
    ALTER TABLE "LocationTypeConfig" ADD CONSTRAINT "LocationTypeConfig_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PackagingMaterial_warehouseId_fkey') THEN
    ALTER TABLE "PackagingMaterial" ADD CONSTRAINT "PackagingMaterial_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PackagingConsumption_warehouseId_fkey') THEN
    ALTER TABLE "PackagingConsumption" ADD CONSTRAINT "PackagingConsumption_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PackagingConsumption_customerId_fkey') THEN
    ALTER TABLE "PackagingConsumption" ADD CONSTRAINT "PackagingConsumption_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PackagingConsumption_materialId_fkey') THEN
    ALTER TABLE "PackagingConsumption" ADD CONSTRAINT "PackagingConsumption_materialId_fkey" FOREIGN KEY ("materialId") REFERENCES "PackagingMaterial"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PackagingConsumption_outboundOrderId_fkey') THEN
    ALTER TABLE "PackagingConsumption" ADD CONSTRAINT "PackagingConsumption_outboundOrderId_fkey" FOREIGN KEY ("outboundOrderId") REFERENCES "OutboundOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PickCart_warehouseId_fkey') THEN
    ALTER TABLE "PickCart" ADD CONSTRAINT "PickCart_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProductSerial_warehouseId_fkey') THEN
    ALTER TABLE "ProductSerial" ADD CONSTRAINT "ProductSerial_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProductSerial_customerId_fkey') THEN
    ALTER TABLE "ProductSerial" ADD CONSTRAINT "ProductSerial_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProductSerial_productId_fkey') THEN
    ALTER TABLE "ProductSerial" ADD CONSTRAINT "ProductSerial_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProductSerial_outboundOrderId_fkey') THEN
    ALTER TABLE "ProductSerial" ADD CONSTRAINT "ProductSerial_outboundOrderId_fkey" FOREIGN KEY ("outboundOrderId") REFERENCES "OutboundOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UnclaimedParcel_warehouseId_fkey') THEN
    ALTER TABLE "UnclaimedParcel" ADD CONSTRAINT "UnclaimedParcel_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UnclaimedParcel_claimedCustomerId_fkey') THEN
    ALTER TABLE "UnclaimedParcel" ADD CONSTRAINT "UnclaimedParcel_claimedCustomerId_fkey" FOREIGN KEY ("claimedCustomerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PickupOrder_warehouseId_fkey') THEN
    ALTER TABLE "PickupOrder" ADD CONSTRAINT "PickupOrder_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PickupOrder_customerId_fkey') THEN
    ALTER TABLE "PickupOrder" ADD CONSTRAINT "PickupOrder_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TransitDispatch_warehouseId_fkey') THEN
    ALTER TABLE "TransitDispatch" ADD CONSTRAINT "TransitDispatch_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Box_transitDispatchId_fkey') THEN
    ALTER TABLE "Box" ADD CONSTRAINT "Box_transitDispatchId_fkey" FOREIGN KEY ("transitDispatchId") REFERENCES "TransitDispatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 18. Seed baseline multi-country master data idempotently
INSERT INTO "Country" ("id", "code", "iso3", "nameZh", "nameEn", "defaultCurrency", "postalRegex", "region", "updatedAt")
VALUES
  ('cntry_ca', 'CA', 'CAN', '加拿大', 'Canada', 'CAD', '^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$', 'NA', NOW()),
  ('cntry_us', 'US', 'USA', '美国', 'United States', 'USD', '^\d{5}(-\d{4})?$', 'NA', NOW()),
  ('cntry_gb', 'GB', 'GBR', '英国', 'United Kingdom', 'GBP', '^[A-Za-z]{1,2}\d[A-Za-z\d]?\s?\d[A-Za-z]{2}$', 'EU', NOW()),
  ('cntry_de', 'DE', 'DEU', '德国', 'Germany', 'EUR', '^\d{5}$', 'EU', NOW()),
  ('cntry_au', 'AU', 'AUS', '澳大利亚', 'Australia', 'AUD', '^\d{4}$', 'APAC', NOW()),
  ('cntry_cn', 'CN', 'CHN', '中国', 'China', 'CNY', '^\d{6}$', 'APAC', NOW())
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "Currency" ("id", "code", "symbol", "nameZh", "nameEn", "exchangeRateToBase", "isBase", "updatedAt")
VALUES
  ('curr_cad', 'CAD', 'CA$', '加元', 'Canadian Dollar', 1.000000, true, NOW()),
  ('curr_usd', 'USD', '$', '美元', 'US Dollar', 1.360000, false, NOW()),
  ('curr_eur', 'EUR', '€', '欧元', 'Euro', 1.480000, false, NOW()),
  ('curr_gbp', 'GBP', '£', '英镑', 'British Pound', 1.720000, false, NOW()),
  ('curr_aud', 'AUD', 'A$', '澳元', 'Australian Dollar', 0.890000, false, NOW()),
  ('curr_cny', 'CNY', '¥', '人民币', 'Chinese Yuan', 0.190000, false, NOW())
ON CONFLICT ("code") DO NOTHING;
