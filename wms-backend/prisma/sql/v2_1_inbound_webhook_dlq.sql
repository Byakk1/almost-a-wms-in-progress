-- PRD-405 (V2.1 Live Cross-Border Channel & Regional Carrier Certification) — additive & idempotent

-- Inbound Webhook Dead-Letter Queue (DLQ) for Shopify, WooCommerce, TikTok Shop, Temu, EasyPost & Shippo
CREATE TABLE IF NOT EXISTS "InboundWebhookLog" (
  "id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "externalEventId" TEXT,
  "appId" TEXT,
  "warehouseId" TEXT,
  "customerId" TEXT,
  "signatureValid" BOOLEAN NOT NULL DEFAULT true,
  "status" TEXT NOT NULL DEFAULT 'RECEIVED',
  "payloadJson" JSONB NOT NULL,
  "headersJson" JSONB,
  "errorMessage" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "lastAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InboundWebhookLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "InboundWebhookLog_provider_status_createdAt_idx"
  ON "InboundWebhookLog"("provider", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "InboundWebhookLog_externalEventId_idx"
  ON "InboundWebhookLog"("externalEventId");
CREATE INDEX IF NOT EXISTS "InboundWebhookLog_warehouseId_status_idx"
  ON "InboundWebhookLog"("warehouseId", "status");
