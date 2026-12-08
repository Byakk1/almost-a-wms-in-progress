-- Cherry WMS — P2 Evolution Additive DDL (Idempotent, Zero Breaking Changes)
-- Covers:
--   P2-08: User.mustChangePassword + OperationLog tamper-evident hash chain (prevHash, entryHash)
--   P2-06: Location.locationType (PICK|STORAGE), minQty, maxQty + ReplenishmentTask
--   P2-02: IdempotencyRecord, WebhookSubscription, OutboxEvent
--   P2-07: EquipmentTask (WCS/AGV task orchestration)
--
-- Apply to BOTH PROD (after backup-db.sh) and TEST via prisma db execute / psql.
-- Never run prisma migrate dev / db push.

-- 1. P2-08: User forced password change flag
ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;

-- 2. P2-08: OperationLog tamper-evident hash chain columns
ALTER TABLE "OperationLog"
  ADD COLUMN IF NOT EXISTS "prevHash" TEXT,
  ADD COLUMN IF NOT EXISTS "entryHash" TEXT;

CREATE INDEX IF NOT EXISTS "OperationLog_entryHash_idx" ON "OperationLog"("entryHash");

-- 3. P2-06: Location pick/storage tiering & replenishment thresholds
ALTER TABLE "Location"
  ADD COLUMN IF NOT EXISTS "locationType" TEXT NOT NULL DEFAULT 'STORAGE',
  ADD COLUMN IF NOT EXISTS "minQty" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "maxQty" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "Location_warehouseId_locationType_idx" ON "Location"("warehouseId", "locationType");

CREATE TABLE IF NOT EXISTS "ReplenishmentTask" (
  "id"             TEXT NOT NULL,
  "taskNo"         TEXT NOT NULL,
  "warehouseId"    TEXT NOT NULL,
  "productId"      TEXT NOT NULL,
  "customerId"     TEXT NOT NULL,
  "fromLocationId" TEXT NOT NULL,
  "toLocationId"   TEXT NOT NULL,
  "requestedQty"   INTEGER NOT NULL,
  "movedQty"       INTEGER NOT NULL DEFAULT 0,
  "status"         TEXT NOT NULL DEFAULT 'PENDING',
  "triggerReason"  TEXT,
  "operatorId"     TEXT,
  "completedAt"    TIMESTAMP(3),
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReplenishmentTask_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ReplenishmentTask_taskNo_key" UNIQUE ("taskNo")
);

CREATE INDEX IF NOT EXISTS "ReplenishmentTask_warehouseId_status_idx" ON "ReplenishmentTask"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "ReplenishmentTask_toLocationId_idx" ON "ReplenishmentTask"("toLocationId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReplenishmentTask_warehouseId_fkey') THEN
    ALTER TABLE "ReplenishmentTask" ADD CONSTRAINT "ReplenishmentTask_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReplenishmentTask_productId_fkey') THEN
    ALTER TABLE "ReplenishmentTask" ADD CONSTRAINT "ReplenishmentTask_productId_fkey"
      FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReplenishmentTask_customerId_fkey') THEN
    ALTER TABLE "ReplenishmentTask" ADD CONSTRAINT "ReplenishmentTask_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReplenishmentTask_fromLocationId_fkey') THEN
    ALTER TABLE "ReplenishmentTask" ADD CONSTRAINT "ReplenishmentTask_fromLocationId_fkey"
      FOREIGN KEY ("fromLocationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReplenishmentTask_toLocationId_fkey') THEN
    ALTER TABLE "ReplenishmentTask" ADD CONSTRAINT "ReplenishmentTask_toLocationId_fkey"
      FOREIGN KEY ("toLocationId") REFERENCES "Location"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- 4. P2-02: Global IdempotencyRecord
CREATE TABLE IF NOT EXISTS "IdempotencyRecord" (
  "id"             TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "actorScope"     TEXT NOT NULL,
  "method"         TEXT NOT NULL,
  "path"           TEXT NOT NULL,
  "requestHash"    TEXT NOT NULL,
  "statusCode"     INTEGER NOT NULL,
  "responseBody"   TEXT NOT NULL,
  "expiresAt"      TIMESTAMP(3) NOT NULL,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "IdempotencyRecord_unique_key" UNIQUE ("idempotencyKey", "actorScope", "method", "path")
);

CREATE INDEX IF NOT EXISTS "IdempotencyRecord_expiresAt_idx" ON "IdempotencyRecord"("expiresAt");

-- 5. P2-02: WebhookSubscription & Transactional OutboxEvent
CREATE TABLE IF NOT EXISTS "WebhookSubscription" (
  "id"          TEXT NOT NULL,
  "name"        TEXT NOT NULL,
  "url"         TEXT NOT NULL,
  "secret"      TEXT NOT NULL,
  "events"      TEXT NOT NULL DEFAULT '*',
  "warehouseId" TEXT,
  "isActive"    BOOLEAN NOT NULL DEFAULT true,
  "createdBy"   TEXT,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WebhookSubscription_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "WebhookSubscription_isActive_idx" ON "WebhookSubscription"("isActive");

CREATE TABLE IF NOT EXISTS "OutboxEvent" (
  "id"          TEXT NOT NULL,
  "eventType"   TEXT NOT NULL,
  "entityType"  TEXT NOT NULL,
  "entityId"    TEXT NOT NULL,
  "warehouseId" TEXT,
  "payload"     TEXT NOT NULL,
  "status"      TEXT NOT NULL DEFAULT 'PENDING',
  "attempts"    INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "nextRetryAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError"   TEXT,
  "deliveredAt" TIMESTAMP(3),
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "OutboxEvent_status_nextRetryAt_idx" ON "OutboxEvent"("status", "nextRetryAt");
CREATE INDEX IF NOT EXISTS "OutboxEvent_entityType_entityId_idx" ON "OutboxEvent"("entityType", "entityId");

-- 6. P2-07: WCS / AGV EquipmentTask abstraction
CREATE TABLE IF NOT EXISTS "EquipmentTask" (
  "id"               TEXT NOT NULL,
  "taskNo"           TEXT NOT NULL,
  "warehouseId"      TEXT NOT NULL,
  "equipmentType"    TEXT NOT NULL DEFAULT 'AGV',
  "taskType"         TEXT NOT NULL,
  "refType"          TEXT,
  "refId"            TEXT,
  "refNo"            TEXT,
  "fromLocationCode" TEXT,
  "toLocationCode"   TEXT,
  "sku"              TEXT,
  "qty"              INTEGER NOT NULL DEFAULT 0,
  "status"           TEXT NOT NULL DEFAULT 'PENDING',
  "externalTaskId"   TEXT,
  "timeoutAt"        TIMESTAMP(3),
  "dispatchedAt"     TIMESTAMP(3),
  "ackedAt"          TIMESTAMP(3),
  "completedAt"      TIMESTAMP(3),
  "compensatedAt"    TIMESTAMP(3),
  "compensationNote" TEXT,
  "lastError"        TEXT,
  "payload"          TEXT,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EquipmentTask_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EquipmentTask_taskNo_key" UNIQUE ("taskNo")
);

CREATE INDEX IF NOT EXISTS "EquipmentTask_warehouseId_status_idx" ON "EquipmentTask"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "EquipmentTask_status_timeoutAt_idx" ON "EquipmentTask"("status", "timeoutAt");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EquipmentTask_warehouseId_fkey') THEN
    ALTER TABLE "EquipmentTask" ADD CONSTRAINT "EquipmentTask_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
