-- P2-2: Multi-Node Zone Skipping Simulator Report Snapshots (idempotent additive DDL)
-- Safe to run repeatedly on existing PostgreSQL 16 databases without destructive changes.

CREATE TABLE IF NOT EXISTS "ZoneSimulationReport" (
  "id"                   TEXT PRIMARY KEY,
  "reportNo"             TEXT NOT NULL UNIQUE,
  "title"                TEXT NOT NULL,
  "sourceType"           TEXT NOT NULL DEFAULT 'HISTORICAL_ORDERS',
  "customerId"           TEXT,
  "customerName"         TEXT,
  "carrier"              TEXT NOT NULL,
  "cardRole"             TEXT NOT NULL DEFAULT 'SELL',
  "lookbackDays"         INTEGER NOT NULL DEFAULT 90,
  "baselineOrigin"       TEXT NOT NULL,
  "candidateOriginsJson" TEXT NOT NULL,
  "currency"             TEXT NOT NULL DEFAULT 'CAD',
  "fuelRatePct"          DECIMAL(6, 3) NOT NULL DEFAULT 0,
  "extraTransferCost"    DECIMAL(14, 2) NOT NULL DEFAULT 0,
  "orderCount"           INTEGER NOT NULL DEFAULT 0,
  "pricedCount"          INTEGER NOT NULL DEFAULT 0,
  "unpricedCount"        INTEGER NOT NULL DEFAULT 0,
  "baselineTotalCost"    DECIMAL(14, 2) NOT NULL DEFAULT 0,
  "optimizedTotalCost"   DECIMAL(14, 2) NOT NULL DEFAULT 0,
  "grossSavings"         DECIMAL(14, 2) NOT NULL DEFAULT 0,
  "netSavings"           DECIMAL(14, 2) NOT NULL DEFAULT 0,
  "savingsPct"           DECIMAL(6, 2) NOT NULL DEFAULT 0,
  "annualizedNetSavings" DECIMAL(14, 2) NOT NULL DEFAULT 0,
  "resultJson"           TEXT NOT NULL,
  "createdBy"            TEXT,
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS "ZoneSimulationReport_customerId_createdAt_idx"
  ON "ZoneSimulationReport" ("customerId", "createdAt");

CREATE INDEX IF NOT EXISTS "ZoneSimulationReport_carrier_createdAt_idx"
  ON "ZoneSimulationReport" ("carrier", "createdAt");
