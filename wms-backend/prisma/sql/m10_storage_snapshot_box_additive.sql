-- M10: storage billing from daily snapshots + boxes created at packing — additive DDL.
--
-- Applied with:  npx prisma db execute --file prisma/sql/m10_storage_snapshot_box_additive.sql
-- Idempotent: a re-run is a no-op. Take a backup first (scripts/backup-db.sh).
-- Mirrors schema.prisma; follows Prisma's DDL naming so a baseline diff is empty.

-- ─── Service line of the stock (一件代发 / FBA转运) ───────────────────────────
-- Chosen on the receiving order; carried to the stock it becomes. Existing
-- receipts default to DROPSHIP. Existing stock stays NULL: nothing records which
-- line it arrived under, and the bill says so instead of guessing a rate.
ALTER TABLE "ReceivingOrder" ADD COLUMN IF NOT EXISTS "storageType" TEXT NOT NULL DEFAULT 'DROPSHIP';
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "storageType" TEXT;

-- ─── Daily snapshot ─────────────────────────────────────────────────────────
-- One run per UTC day; one row per stock row that held anything when it ran.
CREATE TABLE IF NOT EXISTS "InventorySnapshotRun" (
    "snapshotDate" DATE NOT NULL,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventorySnapshotRun_pkey" PRIMARY KEY ("snapshotDate")
);

CREATE TABLE IF NOT EXISTS "InventoryDailySnapshot" (
    "id" TEXT NOT NULL,
    "snapshotDate" DATE NOT NULL,
    "inventoryId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "storageType" TEXT,
    "totalQty" INTEGER NOT NULL,
    "unitVolumeCbm" DECIMAL(16,8),
    "volumeCbm" DECIMAL(16,6),
    "ageDays" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryDailySnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "InventoryDailySnapshot_snapshotDate_inventoryId_key"
    ON "InventoryDailySnapshot"("snapshotDate", "inventoryId");
CREATE INDEX IF NOT EXISTS "InventoryDailySnapshot_customerId_snapshotDate_idx"
    ON "InventoryDailySnapshot"("customerId", "snapshotDate");

-- ─── Box: may belong to an outbound order instead of a transit order ─────────
ALTER TABLE "Box" ALTER COLUMN "transitOrderId" DROP NOT NULL;
ALTER TABLE "Box" ADD COLUMN IF NOT EXISTS "outboundOrderId" TEXT;
CREATE INDEX IF NOT EXISTS "Box_outboundOrderId_idx" ON "Box"("outboundOrderId");

DO $$
BEGIN
    ALTER TABLE "Box" ADD CONSTRAINT "Box_outboundOrderId_fkey"
        FOREIGN KEY ("outboundOrderId") REFERENCES "OutboundOrder"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END
$$;
