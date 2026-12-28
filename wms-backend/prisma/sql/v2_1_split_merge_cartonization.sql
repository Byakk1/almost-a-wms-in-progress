-- PRD-406 (V2.1 Smart Order Split/Merge, Partial Allocation & 3D Cartonization) — additive & idempotent

-- 1. OutboundOrder split/merge lineage & consolidated channel order references
ALTER TABLE "OutboundOrder" ADD COLUMN IF NOT EXISTS "parentOrderId" TEXT;
ALTER TABLE "OutboundOrder" ADD COLUMN IF NOT EXISTS "splitIndex" INTEGER;
ALTER TABLE "OutboundOrder" ADD COLUMN IF NOT EXISTS "mergedIntoOrderId" TEXT;
ALTER TABLE "OutboundOrder" ADD COLUMN IF NOT EXISTS "sourceChannelOrderIds" JSONB;

CREATE INDEX IF NOT EXISTS "OutboundOrder_parentOrderId_idx" ON "OutboundOrder"("parentOrderId");
CREATE INDEX IF NOT EXISTS "OutboundOrder_mergedIntoOrderId_idx" ON "OutboundOrder"("mergedIntoOrderId");

-- 2. PackagingMaterial inner dimensions & weight limits for deterministic 3D cartonization
ALTER TABLE "PackagingMaterial" ADD COLUMN IF NOT EXISTS "innerLengthCm" DECIMAL(8, 1);
ALTER TABLE "PackagingMaterial" ADD COLUMN IF NOT EXISTS "innerWidthCm" DECIMAL(8, 1);
ALTER TABLE "PackagingMaterial" ADD COLUMN IF NOT EXISTS "innerHeightCm" DECIMAL(8, 1);
ALTER TABLE "PackagingMaterial" ADD COLUMN IF NOT EXISTS "maxWeightKg" DECIMAL(10, 3);
ALTER TABLE "PackagingMaterial" ADD COLUMN IF NOT EXISTS "tareWeightKg" DECIMAL(10, 3);

-- 3. Box per-parcel label binding (prevents multi-parcel ship() tracking overwrite)
ALTER TABLE "Box" ADD COLUMN IF NOT EXISTS "orderLabelId" TEXT;
CREATE INDEX IF NOT EXISTS "Box_orderLabelId_idx" ON "Box"("orderLabelId");

-- 4. BoxItem per-box SKU manifest for true multi-parcel packing
CREATE TABLE IF NOT EXISTS "BoxItem" (
  "id" TEXT NOT NULL,
  "boxId" TEXT NOT NULL,
  "outboundItemId" TEXT,
  "productId" TEXT NOT NULL,
  "qty" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BoxItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BoxItem_boxId_fkey"
    FOREIGN KEY ("boxId") REFERENCES "Box"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "BoxItem_qty_chk" CHECK ("qty" > 0)
);

CREATE INDEX IF NOT EXISTS "BoxItem_boxId_idx" ON "BoxItem"("boxId");
CREATE INDEX IF NOT EXISTS "BoxItem_outboundItemId_idx" ON "BoxItem"("outboundItemId");
