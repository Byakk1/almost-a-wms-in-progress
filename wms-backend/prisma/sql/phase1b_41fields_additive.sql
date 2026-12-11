-- Cherry WMS — Phase 1B 41-Field Closeout Additive DDL (Idempotent, Zero Breaking Changes)
-- Adds:
--   Product.externalSkuId      — external ERP / channel SKU ID (never expose internal CUID)
--   OutboundItem.shippedQty    — actual shipped quantity per line item
--   OutboundItem.declaredValue — per-order-line customs declared value snapshot
--   OutboundItem.currency      — per-order-line customs currency snapshot
--
-- Apply ONLY to DATABASE_URL_TEST first; apply to PROD ONLY after backup-db.sh & explicit approval.
-- Never run prisma migrate dev / db push.

ALTER TABLE "Product"
  ADD COLUMN IF NOT EXISTS "externalSkuId" TEXT;

CREATE INDEX IF NOT EXISTS "Product_externalSkuId_idx" ON "Product"("externalSkuId");

ALTER TABLE "OutboundItem"
  ADD COLUMN IF NOT EXISTS "shippedQty" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "declaredValue" DECIMAL(10,2),
  ADD COLUMN IF NOT EXISTS "currency" TEXT;

-- Idempotent backfill: for already shipped/signed orders where shippedQty is still 0,
-- set shippedQty = packedQty (or requiredQty if packedQty is 0).
UPDATE "OutboundItem" oi
SET "shippedQty" = CASE WHEN oi."packedQty" > 0 THEN oi."packedQty" ELSE oi."requiredQty" END
FROM "OutboundOrder" o
WHERE oi."outboundOrderId" = o."id"
  AND o."status" IN ('SHIPPED', 'SIGNED')
  AND oi."shippedQty" = 0;
