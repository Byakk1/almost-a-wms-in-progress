-- P1-3: Carrier Bill CSV Auto-Reconciliation & Clawback Recovery Engine (idempotent additive DDL)
-- Safe to run repeatedly on existing PostgreSQL 16 databases without destructive changes.

CREATE TABLE IF NOT EXISTS "CarrierBillImport" (
  "id"                   TEXT PRIMARY KEY,
  "importNo"             TEXT NOT NULL UNIQUE,
  "carrier"              TEXT NOT NULL,
  "billingPeriod"        TEXT NOT NULL,
  "fileName"             TEXT NOT NULL,
  "currency"             TEXT NOT NULL DEFAULT 'CAD',
  "columnMappingJson"    TEXT,
  "totalRows"            INTEGER NOT NULL DEFAULT 0,
  "totalCarrierCost"     DECIMAL(14, 2) NOT NULL DEFAULT 0,
  "totalCustomerRevenue" DECIMAL(14, 2) NOT NULL DEFAULT 0,
  "totalGrossMargin"     DECIMAL(14, 2) NOT NULL DEFAULT 0,
  "matchedCount"         INTEGER NOT NULL DEFAULT 0,
  "discrepancyCount"     INTEGER NOT NULL DEFAULT 0,
  "ghostLabelCount"      INTEGER NOT NULL DEFAULT 0,
  "byoaSkipCount"        INTEGER NOT NULL DEFAULT 0,
  "clawbackGenerated"    DECIMAL(14, 2) NOT NULL DEFAULT 0,
  "status"               TEXT NOT NULL DEFAULT 'RECONCILED',
  "importedBy"           TEXT,
  "closedBy"             TEXT,
  "closedAt"             TIMESTAMP(3),
  "remark"               TEXT,
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "CarrierBillImport_carrier_billingPeriod_idx"
  ON "CarrierBillImport" ("carrier", "billingPeriod");

CREATE INDEX IF NOT EXISTS "CarrierBillImport_status_createdAt_idx"
  ON "CarrierBillImport" ("status", "createdAt");

CREATE TABLE IF NOT EXISTS "CarrierBillLine" (
  "id"                     TEXT PRIMARY KEY,
  "importId"               TEXT NOT NULL REFERENCES "CarrierBillImport"("id") ON DELETE CASCADE,
  "rowNo"                  INTEGER NOT NULL DEFAULT 1,
  "trackingNo"             TEXT NOT NULL,
  "outboundOrderId"        TEXT,
  "outboundOrderNo"        TEXT,
  "warehouseId"            TEXT,
  "customerId"             TEXT,
  "customerName"           TEXT,
  "isByoa"                 BOOLEAN NOT NULL DEFAULT FALSE,
  "warehouseBilledWtKg"    DECIMAL(10, 3),
  "carrierBilledWtKg"      DECIMAL(10, 3),
  "carrierDimensionsRaw"   TEXT,
  "carrierBaseCost"        DECIMAL(10, 2) NOT NULL DEFAULT 0,
  "carrierFuelCost"        DECIMAL(10, 2) NOT NULL DEFAULT 0,
  "carrierSurchargesCost"  DECIMAL(10, 2) NOT NULL DEFAULT 0,
  "carrierSurchargeCodes"  TEXT,
  "carrierTotalCost"       DECIMAL(10, 2) NOT NULL,
  "expectedCarrierCost"    DECIMAL(10, 2),
  "costVariance"           DECIMAL(10, 2),
  "customerBilledRevenue"  DECIMAL(10, 2),
  "revenueSource"          TEXT,
  "grossMargin"            DECIMAL(10, 2),
  "suggestedClawback"      DECIMAL(10, 2) NOT NULL DEFAULT 0,
  "clawbackBasis"          TEXT,
  "auditFlag"              TEXT NOT NULL DEFAULT 'OK',
  "auditReasonsJson"       TEXT,
  "clawbackManualChargeId" TEXT,
  "clawbackManualChargeNo" TEXT,
  "clawbackAmount"         DECIMAL(10, 2),
  "rawRowJson"             TEXT,
  "createdAt"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "CarrierBillLine_importId_auditFlag_idx"
  ON "CarrierBillLine" ("importId", "auditFlag");

CREATE INDEX IF NOT EXISTS "CarrierBillLine_trackingNo_idx"
  ON "CarrierBillLine" ("trackingNo");

CREATE INDEX IF NOT EXISTS "CarrierBillLine_customerId_idx"
  ON "CarrierBillLine" ("customerId");

CREATE INDEX IF NOT EXISTS "CarrierBillLine_outboundOrderId_idx"
  ON "CarrierBillLine" ("outboundOrderId");
