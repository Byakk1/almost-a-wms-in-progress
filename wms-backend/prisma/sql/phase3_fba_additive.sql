-- Phase 3 Additive Schema Migration: FBA Dedicated Line (Idempotent, Non-Destructive)
-- Covers: FbaFcAddress, FbaLogisticsProduct, FbaFeeRule, FbaOrder, FbaOrderItem,
--         FbaOrderAllocation, FbaOrderCarton, FbaTransfer, FbaTransferException, FbaChargeRecord

CREATE TABLE IF NOT EXISTS "FbaFcAddress" (
  "id" TEXT NOT NULL,
  "fcCode" TEXT NOT NULL,
  "countryCode" TEXT NOT NULL,
  "provinceState" TEXT NOT NULL,
  "city" TEXT NOT NULL,
  "postalCode" TEXT NOT NULL,
  "addressLine1" TEXT NOT NULL,
  "region" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FbaFcAddress_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "FbaFcAddress_fcCode_key" ON "FbaFcAddress"("fcCode");
CREATE INDEX IF NOT EXISTS "FbaFcAddress_countryCode_isActive_idx" ON "FbaFcAddress"("countryCode", "isActive");

CREATE TABLE IF NOT EXISTS "FbaLogisticsProduct" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "transportMode" TEXT NOT NULL DEFAULT 'TRUCK',
  "countryScope" TEXT,
  "carrierName" TEXT,
  "estimatedDays" INTEGER,
  "maxBoxWeightKg" DECIMAL(8,2),
  "remark" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FbaLogisticsProduct_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "FbaLogisticsProduct_code_key" ON "FbaLogisticsProduct"("code");
CREATE INDEX IF NOT EXISTS "FbaLogisticsProduct_isActive_idx" ON "FbaLogisticsProduct"("isActive");

CREATE TABLE IF NOT EXISTS "FbaFeeRule" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "feeCategory" TEXT NOT NULL DEFAULT 'OTHER',
  "unitType" TEXT NOT NULL DEFAULT 'PER_UNIT',
  "unitPrice" DECIMAL(10,2) NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'CAD',
  "remark" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FbaFeeRule_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "FbaFeeRule_code_key" ON "FbaFeeRule"("code");
CREATE INDEX IF NOT EXISTS "FbaFeeRule_isActive_feeCategory_idx" ON "FbaFeeRule"("isActive", "feeCategory");

CREATE TABLE IF NOT EXISTS "FbaOrder" (
  "id" TEXT NOT NULL,
  "orderNo" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "fcCode" TEXT NOT NULL,
  "amazonShipmentId" TEXT,
  "referenceId" TEXT,
  "logisticsProductCode" TEXT,
  "carrier" TEXT,
  "trackingNo" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "totalQty" INTEGER NOT NULL DEFAULT 0,
  "totalCartons" INTEGER NOT NULL DEFAULT 0,
  "totalActualWeightKg" DECIMAL(10,3) NOT NULL DEFAULT 0,
  "totalChargeWeightKg" DECIMAL(10,3) NOT NULL DEFAULT 0,
  "dispatchedAt" TIMESTAMP(3),
  "remark" TEXT,
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FbaOrder_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "FbaOrder_orderNo_key" ON "FbaOrder"("orderNo");
CREATE INDEX IF NOT EXISTS "FbaOrder_warehouseId_status_idx" ON "FbaOrder"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "FbaOrder_customerId_createdAt_idx" ON "FbaOrder"("customerId", "createdAt");

CREATE TABLE IF NOT EXISTS "FbaOrderItem" (
  "id" TEXT NOT NULL,
  "fbaOrderId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "fnsku" TEXT,
  "requiredQty" INTEGER NOT NULL,
  "pickedQty" INTEGER NOT NULL DEFAULT 0,
  "packedQty" INTEGER NOT NULL DEFAULT 0,
  "labeledQty" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "FbaOrderItem_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "FbaOrderItem_fbaOrderId_idx" ON "FbaOrderItem"("fbaOrderId");
CREATE INDEX IF NOT EXISTS "FbaOrderItem_productId_idx" ON "FbaOrderItem"("productId");

CREATE TABLE IF NOT EXISTS "FbaOrderAllocation" (
  "id" TEXT NOT NULL,
  "fbaOrderItemId" TEXT NOT NULL,
  "inventoryId" TEXT NOT NULL,
  "qty" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FbaOrderAllocation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "FbaOrderAllocation_fbaOrderItemId_idx" ON "FbaOrderAllocation"("fbaOrderItemId");
CREATE INDEX IF NOT EXISTS "FbaOrderAllocation_inventoryId_idx" ON "FbaOrderAllocation"("inventoryId");

CREATE TABLE IF NOT EXISTS "FbaOrderCarton" (
  "id" TEXT NOT NULL,
  "cartonNo" TEXT NOT NULL,
  "fbaOrderId" TEXT NOT NULL,
  "boxLabelCode" TEXT,
  "pieces" INTEGER NOT NULL DEFAULT 1,
  "lengthCm" DECIMAL(8,1) NOT NULL,
  "widthCm" DECIMAL(8,1) NOT NULL,
  "heightCm" DECIMAL(8,1) NOT NULL,
  "actualWeightKg" DECIMAL(10,3) NOT NULL,
  "volWeightKg" DECIMAL(10,3) NOT NULL,
  "chargeWeightKg" DECIMAL(10,3) NOT NULL,
  "remeasuredWeightKg" DECIMAL(10,3),
  "remeasureDeltaKg" DECIMAL(10,3),
  "remeasuredAt" TIMESTAMP(3),
  "isOverweight" BOOLEAN NOT NULL DEFAULT false,
  "isOversize" BOOLEAN NOT NULL DEFAULT false,
  "labelVerified" BOOLEAN NOT NULL DEFAULT false,
  "labeledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FbaOrderCarton_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "FbaOrderCarton_cartonNo_key" ON "FbaOrderCarton"("cartonNo");
CREATE INDEX IF NOT EXISTS "FbaOrderCarton_fbaOrderId_idx" ON "FbaOrderCarton"("fbaOrderId");

CREATE TABLE IF NOT EXISTS "FbaTransfer" (
  "id" TEXT NOT NULL,
  "transferNo" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "fcCode" TEXT NOT NULL,
  "amazonShipmentId" TEXT,
  "logisticsProductCode" TEXT,
  "firstMileTrackingNo" TEXT,
  "lastMileTrackingNo" TEXT,
  "carrier" TEXT,
  "expectedBoxes" INTEGER NOT NULL DEFAULT 1,
  "receivedBoxes" INTEGER NOT NULL DEFAULT 0,
  "packedBoxes" INTEGER NOT NULL DEFAULT 0,
  "labeledBoxes" INTEGER NOT NULL DEFAULT 0,
  "totalWeightKg" DECIMAL(10,3) NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "previousStatus" TEXT,
  "firstMileReceivedAt" TIMESTAMP(3),
  "firstMileDispatchedAt" TIMESTAMP(3),
  "lastMileReceivedAt" TIMESTAMP(3),
  "lastMileDispatchedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "remark" TEXT,
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FbaTransfer_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "FbaTransfer_transferNo_key" ON "FbaTransfer"("transferNo");
CREATE INDEX IF NOT EXISTS "FbaTransfer_warehouseId_status_idx" ON "FbaTransfer"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "FbaTransfer_customerId_createdAt_idx" ON "FbaTransfer"("customerId", "createdAt");

CREATE TABLE IF NOT EXISTS "FbaTransferException" (
  "id" TEXT NOT NULL,
  "exceptionNo" TEXT NOT NULL,
  "transferId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "resolution" TEXT,
  "resolvedBy" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FbaTransferException_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "FbaTransferException_exceptionNo_key" ON "FbaTransferException"("exceptionNo");
CREATE INDEX IF NOT EXISTS "FbaTransferException_transferId_status_idx" ON "FbaTransferException"("transferId", "status");

CREATE TABLE IF NOT EXISTS "FbaChargeRecord" (
  "id" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "fbaOrderId" TEXT,
  "fbaTransferId" TEXT,
  "refNo" TEXT NOT NULL,
  "feeRuleCode" TEXT,
  "feeName" TEXT NOT NULL,
  "qty" INTEGER NOT NULL DEFAULT 1,
  "unitPriceSnapshot" DECIMAL(10,2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'CAD',
  "totalAmount" DECIMAL(10,2) NOT NULL,
  "billable" BOOLEAN NOT NULL DEFAULT true,
  "remark" TEXT,
  "chargedBy" TEXT,
  "chargedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FbaChargeRecord_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "FbaChargeRecord_warehouseId_chargedAt_idx" ON "FbaChargeRecord"("warehouseId", "chargedAt");
CREATE INDEX IF NOT EXISTS "FbaChargeRecord_customerId_chargedAt_idx" ON "FbaChargeRecord"("customerId", "chargedAt");
CREATE INDEX IF NOT EXISTS "FbaChargeRecord_fbaOrderId_idx" ON "FbaChargeRecord"("fbaOrderId");
CREATE INDEX IF NOT EXISTS "FbaChargeRecord_fbaTransferId_idx" ON "FbaChargeRecord"("fbaTransferId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaOrder_warehouseId_fkey') THEN
    ALTER TABLE "FbaOrder" ADD CONSTRAINT "FbaOrder_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaOrder_customerId_fkey') THEN
    ALTER TABLE "FbaOrder" ADD CONSTRAINT "FbaOrder_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaOrderItem_fbaOrderId_fkey') THEN
    ALTER TABLE "FbaOrderItem" ADD CONSTRAINT "FbaOrderItem_fbaOrderId_fkey" FOREIGN KEY ("fbaOrderId") REFERENCES "FbaOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaOrderItem_productId_fkey') THEN
    ALTER TABLE "FbaOrderItem" ADD CONSTRAINT "FbaOrderItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaOrderAllocation_fbaOrderItemId_fkey') THEN
    ALTER TABLE "FbaOrderAllocation" ADD CONSTRAINT "FbaOrderAllocation_fbaOrderItemId_fkey" FOREIGN KEY ("fbaOrderItemId") REFERENCES "FbaOrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaOrderAllocation_inventoryId_fkey') THEN
    ALTER TABLE "FbaOrderAllocation" ADD CONSTRAINT "FbaOrderAllocation_inventoryId_fkey" FOREIGN KEY ("inventoryId") REFERENCES "Inventory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaOrderCarton_fbaOrderId_fkey') THEN
    ALTER TABLE "FbaOrderCarton" ADD CONSTRAINT "FbaOrderCarton_fbaOrderId_fkey" FOREIGN KEY ("fbaOrderId") REFERENCES "FbaOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaTransfer_warehouseId_fkey') THEN
    ALTER TABLE "FbaTransfer" ADD CONSTRAINT "FbaTransfer_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaTransfer_customerId_fkey') THEN
    ALTER TABLE "FbaTransfer" ADD CONSTRAINT "FbaTransfer_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaTransferException_transferId_fkey') THEN
    ALTER TABLE "FbaTransferException" ADD CONSTRAINT "FbaTransferException_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "FbaTransfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaChargeRecord_warehouseId_fkey') THEN
    ALTER TABLE "FbaChargeRecord" ADD CONSTRAINT "FbaChargeRecord_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaChargeRecord_customerId_fkey') THEN
    ALTER TABLE "FbaChargeRecord" ADD CONSTRAINT "FbaChargeRecord_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaChargeRecord_fbaOrderId_fkey') THEN
    ALTER TABLE "FbaChargeRecord" ADD CONSTRAINT "FbaChargeRecord_fbaOrderId_fkey" FOREIGN KEY ("fbaOrderId") REFERENCES "FbaOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FbaChargeRecord_fbaTransferId_fkey') THEN
    ALTER TABLE "FbaChargeRecord" ADD CONSTRAINT "FbaChargeRecord_fbaTransferId_fkey" FOREIGN KEY ("fbaTransferId") REFERENCES "FbaTransfer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Baseline Amazon FC Addresses (7 popular hubs across CA / US / GB / DE / AU)
INSERT INTO "FbaFcAddress" ("id", "fcCode", "countryCode", "provinceState", "city", "postalCode", "addressLine1", "region", "updatedAt")
VALUES
  ('fc_yyz4', 'YYZ4', 'CA', 'ON', 'Brampton', 'L6Y 5Z4', '8050 Heritage Rd', 'NA', NOW()),
  ('fc_yvr2', 'YVR2', 'CA', 'BC', 'Delta', 'V4M 0A6', '450 Derwent Pl', 'NA', NOW()),
  ('fc_ont8', 'ONT8', 'US', 'CA', 'Moreno Valley', '92551', '24300 Nandina Ave', 'NA', NOW()),
  ('fc_lax9', 'LAX9', 'US', 'CA', 'Fontana', '92337', '11263 Oleander Ave', 'NA', NOW()),
  ('fc_lba4', 'LBA4', 'GB', 'SYK', 'Doncaster', 'DN11 0BG', 'Unit 1, IPort Ave', 'EU', NOW()),
  ('fc_dtm2', 'DTM2', 'DE', 'NW', 'Dortmund', '44145', 'Kaltbandstrasse 4', 'EU', NOW()),
  ('fc_bwu2', 'BWU2', 'AU', 'NSW', 'Kemps Creek', '2178', '1049 Mamre Rd', 'APAC', NOW())
ON CONFLICT ("fcCode") DO NOTHING;

-- Baseline FBA VAS Fee Rules
INSERT INTO "FbaFeeRule" ("id", "code", "name", "feeCategory", "unitType", "unitPrice", "currency", "updatedAt")
VALUES
  ('fbafee_fnsku', 'FBA-LABEL-FNSKU', 'FNSKU 商品换标贴标费', 'LABEL_FNSKU', 'PER_UNIT', 0.45, 'CAD', NOW()),
  ('fbafee_carton', 'FBA-LABEL-CARTON', 'Amazon 外箱箱唛贴标费', 'LABEL_CARTON', 'PER_BOX', 1.20, 'CAD', NOW()),
  ('fbafee_remeasure', 'FBA-REMEASURE', 'FBA 装箱称重与复核重测费', 'REMEASURE', 'PER_BOX', 2.00, 'CAD', NOW()),
  ('fbafee_pallet', 'FBA-PALLETIZE', '打托盘与缠绕膜加固费', 'PALLETIZE', 'PER_PALLET', 28.00, 'CAD', NOW()),
  ('fbafee_teamlift', 'FBA-TEAM-LIFT', '超重箱 Team Lift 警示标贴费', 'OTHER', 'PER_BOX', 1.50, 'CAD', NOW())
ON CONFLICT ("code") DO NOTHING;
