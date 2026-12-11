-- Cherry WMS — Phase 1 Outbound Ops, Intercepts, Printing, Exports, Logistics & Sort Wall Additive DDL
-- Idempotent, zero breaking changes.
-- Apply ONLY to DATABASE_URL_TEST first; apply to PROD ONLY after backup-db.sh & explicit approval.
-- Never run prisma migrate dev / db push.

-- 1. OutboundOrder.platformBatchNo
ALTER TABLE "OutboundOrder"
  ADD COLUMN IF NOT EXISTS "platformBatchNo" TEXT;

CREATE INDEX IF NOT EXISTS "OutboundOrder_warehouseId_platformBatchNo_idx"
  ON "OutboundOrder"("warehouseId", "platformBatchNo");

-- 2. OrderIntercept
CREATE TABLE IF NOT EXISTS "OrderIntercept" (
  "id"              TEXT NOT NULL,
  "interceptNo"     TEXT NOT NULL,
  "outboundOrderId" TEXT NOT NULL,
  "warehouseId"     TEXT NOT NULL,
  "interceptType"   TEXT NOT NULL DEFAULT 'WAREHOUSE_ONLY',
  "status"          TEXT NOT NULL DEFAULT 'REQUESTED',
  "reason"          TEXT,
  "logisticsRef"    TEXT,
  "restocked"       BOOLEAN NOT NULL DEFAULT false,
  "requestedBy"     TEXT,
  "completedBy"     TEXT,
  "completedAt"     TIMESTAMP(3),
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderIntercept_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderIntercept_interceptNo_key" UNIQUE ("interceptNo")
);

CREATE INDEX IF NOT EXISTS "OrderIntercept_warehouseId_status_idx" ON "OrderIntercept"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "OrderIntercept_outboundOrderId_idx" ON "OrderIntercept"("outboundOrderId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'OrderIntercept_outboundOrderId_fkey') THEN
    ALTER TABLE "OrderIntercept" ADD CONSTRAINT "OrderIntercept_outboundOrderId_fkey"
      FOREIGN KEY ("outboundOrderId") REFERENCES "OutboundOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'OrderIntercept_warehouseId_fkey') THEN
    ALTER TABLE "OrderIntercept" ADD CONSTRAINT "OrderIntercept_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- 3. OrderLabel
CREATE TABLE IF NOT EXISTS "OrderLabel" (
  "id"              TEXT NOT NULL,
  "outboundOrderId" TEXT NOT NULL,
  "warehouseId"     TEXT NOT NULL,
  "source"          TEXT NOT NULL DEFAULT 'UPLOADED',
  "format"          TEXT NOT NULL DEFAULT 'PDF',
  "fileName"        TEXT NOT NULL,
  "contentBase64"   TEXT NOT NULL,
  "carrier"         TEXT,
  "trackingNo"      TEXT,
  "uploadedBy"      TEXT,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderLabel_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "OrderLabel_outboundOrderId_createdAt_idx" ON "OrderLabel"("outboundOrderId", "createdAt");
CREATE INDEX IF NOT EXISTS "OrderLabel_warehouseId_idx" ON "OrderLabel"("warehouseId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'OrderLabel_outboundOrderId_fkey') THEN
    ALTER TABLE "OrderLabel" ADD CONSTRAINT "OrderLabel_outboundOrderId_fkey"
      FOREIGN KEY ("outboundOrderId") REFERENCES "OutboundOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'OrderLabel_warehouseId_fkey') THEN
    ALTER TABLE "OrderLabel" ADD CONSTRAINT "OrderLabel_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- 4. PrinterProfile
CREATE TABLE IF NOT EXISTS "PrinterProfile" (
  "id"          TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "name"        TEXT NOT NULL,
  "printerType" TEXT NOT NULL DEFAULT 'ZPL',
  "paperSize"   TEXT NOT NULL DEFAULT '4x6',
  "endpoint"    TEXT,
  "isDefault"   BOOLEAN NOT NULL DEFAULT false,
  "isActive"    BOOLEAN NOT NULL DEFAULT true,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PrinterProfile_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PrinterProfile_warehouseId_isActive_idx" ON "PrinterProfile"("warehouseId", "isActive");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PrinterProfile_warehouseId_fkey') THEN
    ALTER TABLE "PrinterProfile" ADD CONSTRAINT "PrinterProfile_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- 5. PrintLog
CREATE TABLE IF NOT EXISTS "PrintLog" (
  "id"           TEXT NOT NULL,
  "warehouseId"  TEXT NOT NULL,
  "docType"      TEXT NOT NULL,
  "entityType"   TEXT NOT NULL,
  "entityId"     TEXT NOT NULL,
  "entityNo"     TEXT,
  "trackingNo"   TEXT,
  "printerName"  TEXT,
  "format"       TEXT NOT NULL DEFAULT 'ZPL',
  "reprintCount" INTEGER NOT NULL DEFAULT 1,
  "reason"       TEXT,
  "printedBy"    TEXT,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PrintLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PrintLog_warehouseId_createdAt_idx" ON "PrintLog"("warehouseId", "createdAt");
CREATE INDEX IF NOT EXISTS "PrintLog_entityType_entityId_docType_idx" ON "PrintLog"("entityType", "entityId", "docType");
CREATE INDEX IF NOT EXISTS "PrintLog_entityNo_idx" ON "PrintLog"("entityNo");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PrintLog_warehouseId_fkey') THEN
    ALTER TABLE "PrintLog" ADD CONSTRAINT "PrintLog_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- 6. OrderExportTemplate
CREATE TABLE IF NOT EXISTS "OrderExportTemplate" (
  "id"          TEXT NOT NULL,
  "name"        TEXT NOT NULL,
  "entityType"  TEXT NOT NULL DEFAULT 'OUTBOUND_ORDER',
  "columnsJson" TEXT NOT NULL,
  "isDefault"   BOOLEAN NOT NULL DEFAULT false,
  "createdBy"   TEXT,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderExportTemplate_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderExportTemplate_name_key" UNIQUE ("name")
);

-- 7. ExportJob
CREATE TABLE IF NOT EXISTS "ExportJob" (
  "id"           TEXT NOT NULL,
  "jobNo"        TEXT NOT NULL,
  "warehouseId"  TEXT,
  "entityType"   TEXT NOT NULL DEFAULT 'OUTBOUND_ORDER',
  "templateId"   TEXT,
  "fileName"     TEXT NOT NULL,
  "status"       TEXT NOT NULL DEFAULT 'PENDING',
  "rowCount"     INTEGER NOT NULL DEFAULT 0,
  "csvContent"   TEXT,
  "errorMessage" TEXT,
  "createdBy"    TEXT,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt"  TIMESTAMP(3),
  CONSTRAINT "ExportJob_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ExportJob_jobNo_key" UNIQUE ("jobNo")
);

CREATE INDEX IF NOT EXISTS "ExportJob_warehouseId_createdAt_idx" ON "ExportJob"("warehouseId", "createdAt");
CREATE INDEX IF NOT EXISTS "ExportJob_createdBy_createdAt_idx" ON "ExportJob"("createdBy", "createdAt");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ExportJob_warehouseId_fkey') THEN
    ALTER TABLE "ExportJob" ADD CONSTRAINT "ExportJob_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 8. CarrierProvider
CREATE TABLE IF NOT EXISTS "CarrierProvider" (
  "id"                TEXT NOT NULL,
  "code"              TEXT NOT NULL,
  "name"              TEXT NOT NULL,
  "adapterType"       TEXT NOT NULL DEFAULT 'SANDBOX',
  "apiBaseUrl"        TEXT,
  "returnAddressJson" TEXT,
  "isActive"          BOOLEAN NOT NULL DEFAULT true,
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CarrierProvider_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CarrierProvider_code_key" UNIQUE ("code")
);

CREATE INDEX IF NOT EXISTS "CarrierProvider_isActive_idx" ON "CarrierProvider"("isActive");

-- 9. LogisticsProduct
CREATE TABLE IF NOT EXISTS "LogisticsProduct" (
  "id"               TEXT NOT NULL,
  "providerId"       TEXT NOT NULL,
  "code"             TEXT NOT NULL,
  "name"             TEXT NOT NULL,
  "countryScope"     TEXT,
  "maxWeightKg"      DECIMAL(10,3),
  "maxLengthCm"      DECIMAL(8,1),
  "labelTemplateZpl" TEXT,
  "isActive"         BOOLEAN NOT NULL DEFAULT true,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LogisticsProduct_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LogisticsProduct_code_key" UNIQUE ("code")
);

CREATE INDEX IF NOT EXISTS "LogisticsProduct_providerId_isActive_idx" ON "LogisticsProduct"("providerId", "isActive");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LogisticsProduct_providerId_fkey') THEN
    ALTER TABLE "LogisticsProduct" ADD CONSTRAINT "LogisticsProduct_providerId_fkey"
      FOREIGN KEY ("providerId") REFERENCES "CarrierProvider"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 10. SecondarySortBatch & SecondarySortSlot
CREATE TABLE IF NOT EXISTS "SecondarySortBatch" (
  "id"          TEXT NOT NULL,
  "batchNo"     TEXT NOT NULL,
  "waveId"      TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "wallCode"    TEXT NOT NULL DEFAULT 'WALL-01',
  "status"      TEXT NOT NULL DEFAULT 'OPEN',
  "createdBy"   TEXT,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SecondarySortBatch_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SecondarySortBatch_batchNo_key" UNIQUE ("batchNo")
);

CREATE INDEX IF NOT EXISTS "SecondarySortBatch_warehouseId_status_idx" ON "SecondarySortBatch"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "SecondarySortBatch_waveId_idx" ON "SecondarySortBatch"("waveId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SecondarySortBatch_waveId_fkey') THEN
    ALTER TABLE "SecondarySortBatch" ADD CONSTRAINT "SecondarySortBatch_waveId_fkey"
      FOREIGN KEY ("waveId") REFERENCES "Wave"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SecondarySortBatch_warehouseId_fkey') THEN
    ALTER TABLE "SecondarySortBatch" ADD CONSTRAINT "SecondarySortBatch_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "SecondarySortSlot" (
  "id"              TEXT NOT NULL,
  "batchId"         TEXT NOT NULL,
  "slotNo"          INTEGER NOT NULL,
  "outboundOrderId" TEXT NOT NULL,
  "orderNo"         TEXT NOT NULL,
  "requiredQty"     INTEGER NOT NULL,
  "sortedQty"       INTEGER NOT NULL DEFAULT 0,
  "status"          TEXT NOT NULL DEFAULT 'PENDING',
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SecondarySortSlot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SecondarySortSlot_batchId_slotNo_key" UNIQUE ("batchId", "slotNo"),
  CONSTRAINT "SecondarySortSlot_batchId_outboundOrderId_key" UNIQUE ("batchId", "outboundOrderId")
);

CREATE INDEX IF NOT EXISTS "SecondarySortSlot_outboundOrderId_idx" ON "SecondarySortSlot"("outboundOrderId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SecondarySortSlot_batchId_fkey') THEN
    ALTER TABLE "SecondarySortSlot" ADD CONSTRAINT "SecondarySortSlot_batchId_fkey"
      FOREIGN KEY ("batchId") REFERENCES "SecondarySortBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SecondarySortSlot_outboundOrderId_fkey') THEN
    ALTER TABLE "SecondarySortSlot" ADD CONSTRAINT "SecondarySortSlot_outboundOrderId_fkey"
      FOREIGN KEY ("outboundOrderId") REFERENCES "OutboundOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
