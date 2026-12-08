-- Phase B (P1-01 Stock Count Module) additive DDL
-- Applied cleanly to BOTH production (DATABASE_URL) and test (DATABASE_URL_TEST).

CREATE TABLE IF NOT EXISTS "StockCount" (
  "id"           TEXT PRIMARY KEY,
  "countNo"      TEXT NOT NULL UNIQUE,
  "warehouseId"  TEXT NOT NULL REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "type"         TEXT NOT NULL DEFAULT 'CYCLE',
  "blind"        BOOLEAN NOT NULL DEFAULT true,
  "isOpening"    BOOLEAN NOT NULL DEFAULT false,
  "status"       TEXT NOT NULL DEFAULT 'DRAFT',
  "thresholdPct" DOUBLE PRECISION NOT NULL DEFAULT 5,
  "scopeNote"    TEXT,
  "startedAt"    TIMESTAMP(3),
  "submittedAt"  TIMESTAMP(3),
  "approvedAt"   TIMESTAMP(3),
  "approvedBy"   TEXT,
  "createdBy"    TEXT,
  "remark"       TEXT,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "StockCount_warehouseId_status_idx" ON "StockCount" ("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "StockCount_createdAt_idx" ON "StockCount" ("createdAt");

CREATE TABLE IF NOT EXISTS "StockCountLine" (
  "id"                 TEXT PRIMARY KEY,
  "stockCountId"       TEXT NOT NULL REFERENCES "StockCount"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "inventoryId"        TEXT REFERENCES "Inventory"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "locationId"         TEXT NOT NULL REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "productId"          TEXT NOT NULL REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "customerId"         TEXT NOT NULL REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "batchNo"            TEXT,
  "snapshotQty"        INTEGER NOT NULL DEFAULT 0,
  "countedQty"         INTEGER,
  "recountQty"         INTEGER,
  "finalQty"           INTEGER,
  "movementSinceStart" INTEGER NOT NULL DEFAULT 0,
  "varianceQty"        INTEGER,
  "status"             TEXT NOT NULL DEFAULT 'PENDING',
  "countedBy"          TEXT,
  "countedAt"          TIMESTAMP(3),
  "recountedBy"        TEXT,
  "recountedAt"        TIMESTAMP(3),
  "note"               TEXT,
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "StockCountLine_stockCountId_idx" ON "StockCountLine" ("stockCountId");
CREATE INDEX IF NOT EXISTS "StockCountLine_locationId_productId_idx" ON "StockCountLine" ("locationId", "productId");
