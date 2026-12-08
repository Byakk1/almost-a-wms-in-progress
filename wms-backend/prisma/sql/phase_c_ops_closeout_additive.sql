-- Phase C Additive DDL: P1-05 (Post-Ship Exception) + P1-11 (Fulfillment Timestamps) + P1-04 (Returns) + P1-09 (Shipment Manifests)
-- Idempotent: safe to run repeatedly on both production (/postgres) and test (/wms_test).

-- ─── P1-11: Fulfillment & Receiving Timestamps ─────────────────────────────────────────────────────
ALTER TABLE "OutboundOrder"
  ADD COLUMN IF NOT EXISTS "allocatedAt"      TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "pickingStartedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "pickedAt"         TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "packingStartedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "packedAt"         TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "signedAt"         TIMESTAMP(3);

ALTER TABLE "ReceivingOrder"
  ADD COLUMN IF NOT EXISTS "arrivedAt"          TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "putawayCompletedAt" TIMESTAMP(3);

ALTER TABLE "PutawayTask"
  ADD COLUMN IF NOT EXISTS "completedAt" TIMESTAMP(3);

-- ─── P1-05: OutboundException stage & resolution/claim fields ──────────────────────────────────────
ALTER TABLE "OutboundException"
  ADD COLUMN IF NOT EXISTS "stage"            TEXT NOT NULL DEFAULT 'PRE_SHIP',
  ADD COLUMN IF NOT EXISTS "resolutionAction" TEXT,
  ADD COLUMN IF NOT EXISTS "resolution"       TEXT,
  ADD COLUMN IF NOT EXISTS "resolvedAt"       TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "resolvedBy"       TEXT,
  ADD COLUMN IF NOT EXISTS "claimAmount"      DECIMAL(10, 2);

-- ─── P1-04: ReturnOrder & ReturnOrderItem ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "ReturnOrder" (
  "id"              TEXT NOT NULL,
  "returnNo"        TEXT NOT NULL,
  "warehouseId"     TEXT NOT NULL,
  "customerId"      TEXT NOT NULL,
  "outboundOrderId" TEXT,
  "originalOrderNo" TEXT,
  "carrier"         TEXT,
  "trackingNo"      TEXT,
  "reason"          TEXT,
  "status"          TEXT NOT NULL DEFAULT 'EXPECTED',
  "expectedQty"     INTEGER NOT NULL DEFAULT 0,
  "receivedQty"     INTEGER NOT NULL DEFAULT 0,
  "totalWeightKg"   DECIMAL(10, 3),
  "receivedAt"      TIMESTAMP(3),
  "inspectedAt"     TIMESTAMP(3),
  "completedAt"     TIMESTAMP(3),
  "remark"          TEXT,
  "createdBy"       TEXT,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReturnOrder_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ReturnOrder_returnNo_key" UNIQUE ("returnNo"),
  CONSTRAINT "ReturnOrder_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ReturnOrder_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ReturnOrder_outboundOrderId_fkey" FOREIGN KEY ("outboundOrderId") REFERENCES "OutboundOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "ReturnOrder_warehouseId_status_idx" ON "ReturnOrder"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "ReturnOrder_customerId_completedAt_idx" ON "ReturnOrder"("customerId", "completedAt");
CREATE INDEX IF NOT EXISTS "ReturnOrder_trackingNo_idx" ON "ReturnOrder"("trackingNo");
CREATE INDEX IF NOT EXISTS "ReturnOrder_outboundOrderId_idx" ON "ReturnOrder"("outboundOrderId");

CREATE TABLE IF NOT EXISTS "ReturnOrderItem" (
  "id"                TEXT NOT NULL,
  "returnOrderId"     TEXT NOT NULL,
  "productId"         TEXT NOT NULL,
  "expectedQty"       INTEGER NOT NULL,
  "receivedQty"       INTEGER NOT NULL DEFAULT 0,
  "goodQty"           INTEGER NOT NULL DEFAULT 0,
  "damagedQty"        INTEGER NOT NULL DEFAULT 0,
  "scrapQty"          INTEGER NOT NULL DEFAULT 0,
  "goodLocationId"    TEXT,
  "damagedLocationId" TEXT,
  "gradeNote"         TEXT,
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReturnOrderItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ReturnOrderItem_returnOrderId_fkey" FOREIGN KEY ("returnOrderId") REFERENCES "ReturnOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ReturnOrderItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ReturnOrderItem_goodLocationId_fkey" FOREIGN KEY ("goodLocationId") REFERENCES "Location"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ReturnOrderItem_damagedLocationId_fkey" FOREIGN KEY ("damagedLocationId") REFERENCES "Location"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "ReturnOrderItem_returnOrderId_idx" ON "ReturnOrderItem"("returnOrderId");
CREATE INDEX IF NOT EXISTS "ReturnOrderItem_productId_idx" ON "ReturnOrderItem"("productId");

-- ─── P1-09: ShipmentManifest & ShipmentManifestItem ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "ShipmentManifest" (
  "id"            TEXT NOT NULL,
  "manifestNo"    TEXT NOT NULL,
  "warehouseId"   TEXT NOT NULL,
  "carrier"       TEXT NOT NULL,
  "batchLabel"    TEXT,
  "status"        TEXT NOT NULL DEFAULT 'DRAFT',
  "orderCount"    INTEGER NOT NULL DEFAULT 0,
  "boxCount"      INTEGER NOT NULL DEFAULT 0,
  "totalWeightKg" DECIMAL(10, 3) NOT NULL DEFAULT 0,
  "driverName"    TEXT,
  "driverPhone"   TEXT,
  "vehicleNo"     TEXT,
  "handedOverAt"  TIMESTAMP(3),
  "handedOverBy"  TEXT,
  "remark"        TEXT,
  "createdBy"     TEXT,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShipmentManifest_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ShipmentManifest_manifestNo_key" UNIQUE ("manifestNo"),
  CONSTRAINT "ShipmentManifest_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "ShipmentManifest_warehouseId_status_idx" ON "ShipmentManifest"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "ShipmentManifest_carrier_createdAt_idx" ON "ShipmentManifest"("carrier", "createdAt");

CREATE TABLE IF NOT EXISTS "ShipmentManifestItem" (
  "id"              TEXT NOT NULL,
  "manifestId"      TEXT NOT NULL,
  "outboundOrderId" TEXT NOT NULL,
  "orderNo"         TEXT NOT NULL,
  "trackingNo"      TEXT,
  "boxCount"        INTEGER NOT NULL DEFAULT 1,
  "weightKg"        DECIMAL(10, 3) NOT NULL DEFAULT 0,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShipmentManifestItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ShipmentManifestItem_manifestId_outboundOrderId_key" UNIQUE ("manifestId", "outboundOrderId"),
  CONSTRAINT "ShipmentManifestItem_manifestId_fkey" FOREIGN KEY ("manifestId") REFERENCES "ShipmentManifest"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ShipmentManifestItem_outboundOrderId_fkey" FOREIGN KEY ("outboundOrderId") REFERENCES "OutboundOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "ShipmentManifestItem_outboundOrderId_idx" ON "ShipmentManifestItem"("outboundOrderId");
