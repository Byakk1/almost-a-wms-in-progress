-- S2-T1: Evidence & Object Storage Service + OrderLabel S3 Offload Support.
-- Additive, idempotent PostgreSQL DDL (zero Prisma schema-parity drift).

CREATE TABLE IF NOT EXISTS "EvidenceFile" (
  "id"          TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "customerId"  TEXT,
  "entityType"  TEXT NOT NULL,
  "entityId"    TEXT NOT NULL,
  "objectKey"   TEXT NOT NULL,
  "sha256"      TEXT NOT NULL,
  "mediaType"   TEXT NOT NULL,
  "sizeBytes"   INTEGER NOT NULL,
  "fileName"    TEXT,
  "capturedBy"  TEXT,
  "capturedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EvidenceFile_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EvidenceFile_objectKey_key" ON "EvidenceFile"("objectKey");
CREATE INDEX IF NOT EXISTS "EvidenceFile_entityType_entityId_idx" ON "EvidenceFile"("entityType", "entityId");
CREATE INDEX IF NOT EXISTS "EvidenceFile_warehouseId_capturedAt_idx" ON "EvidenceFile"("warehouseId", "capturedAt");
CREATE INDEX IF NOT EXISTS "EvidenceFile_customerId_entityType_idx" ON "EvidenceFile"("customerId", "entityType");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EvidenceFile_warehouseId_fkey') THEN
    ALTER TABLE "EvidenceFile"
      ADD CONSTRAINT "EvidenceFile_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EvidenceFile_customerId_fkey') THEN
    ALTER TABLE "EvidenceFile"
      ADD CONSTRAINT "EvidenceFile_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EvidenceFile_sizeBytes_pos_chk') THEN
    ALTER TABLE "EvidenceFile"
      ADD CONSTRAINT "EvidenceFile_sizeBytes_pos_chk"
      CHECK ("sizeBytes" > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EvidenceFile_sha256_len_chk') THEN
    ALTER TABLE "EvidenceFile"
      ADD CONSTRAINT "EvidenceFile_sha256_len_chk"
      CHECK (length("sha256") = 64);
  END IF;
END $$;

-- OrderLabel dual-read S3 offload support
ALTER TABLE "OrderLabel" ADD COLUMN IF NOT EXISTS "objectKey" TEXT;
ALTER TABLE "OrderLabel" ALTER COLUMN "contentBase64" DROP NOT NULL;
