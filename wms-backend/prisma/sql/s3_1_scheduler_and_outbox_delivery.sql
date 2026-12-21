-- Sprint 3 (S3-T1): Durable Postgres JobLock/JobRun scheduler tables,
-- per-subscriber OutboxDelivery fan-out table, and Shopify inventory_item_id/location_id caching.
-- Additive & idempotent; safe to replay.

CREATE TABLE IF NOT EXISTS "OutboxDelivery" (
  "id" TEXT NOT NULL,
  "outboxEventId" TEXT NOT NULL,
  "subscriptionId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "nextRetryAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "httpStatus" INTEGER,
  "lastError" TEXT,
  "deliveredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OutboxDelivery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OutboxDelivery_outboxEventId_fkey" FOREIGN KEY ("outboxEventId") REFERENCES "OutboxEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OutboxDelivery_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "WebhookSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "OutboxDelivery_outboxEventId_subscriptionId_key"
  ON "OutboxDelivery"("outboxEventId", "subscriptionId");
CREATE INDEX IF NOT EXISTS "OutboxDelivery_status_nextRetryAt_idx"
  ON "OutboxDelivery"("status", "nextRetryAt");
CREATE INDEX IF NOT EXISTS "OutboxDelivery_subscriptionId_status_idx"
  ON "OutboxDelivery"("subscriptionId", "status");

-- Lease-based distributed cron lock (PgBouncer transaction-pooling safe; avoids session advisory lock leaks).
CREATE TABLE IF NOT EXISTS "JobLock" (
  "job" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "lockedUntil" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "JobLock_pkey" PRIMARY KEY ("job")
);

CREATE TABLE IF NOT EXISTS "JobRun" (
  "id" TEXT NOT NULL,
  "job" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  "ok" BOOLEAN,
  "detail" TEXT,
  CONSTRAINT "JobRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "JobRun_job_startedAt_idx"
  ON "JobRun"("job", "startedAt");

ALTER TABLE "ErpIntegrationApp"
  ADD COLUMN IF NOT EXISTS "shopifyLocationId" TEXT;

ALTER TABLE "ChannelSkuMapping"
  ADD COLUMN IF NOT EXISTS "externalInventoryItemId" TEXT;
