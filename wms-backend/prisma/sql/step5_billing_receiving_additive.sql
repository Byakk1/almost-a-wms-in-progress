-- Step 5 (Q4 + Q1): ReceivingOrder.completedAt for immutable inbound billing month
-- + Dictionary seeds for Warehouse -> ShippingZone.origin mapping.
-- Applied via: npx prisma db execute --file prisma/sql/step5_billing_receiving_additive.sql

ALTER TABLE "ReceivingOrder" ADD COLUMN IF NOT EXISTS "completedAt" TIMESTAMP(3);

INSERT INTO "Dictionary" ("id", "category", "code", "label", "labelEn", "sortOrder", "isActive", "createdAt", "updatedAt")
VALUES
  ('dict_origin_ca_on', 'SHIPPING_ORIGIN_MAP', 'CA/ON', '多伦多', 'Toronto', 1, true, NOW(), NOW()),
  ('dict_origin_ca_bc', 'SHIPPING_ORIGIN_MAP', 'CA/BC', '温哥华', 'Vancouver', 2, true, NOW(), NOW())
ON CONFLICT ("category", "code") DO NOTHING;
