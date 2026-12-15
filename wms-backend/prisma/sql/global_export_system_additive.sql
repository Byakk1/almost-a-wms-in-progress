-- Cherry WMS — Batch 1 Global Export & Task Center Additive DDL
-- Idempotent, zero breaking changes.
-- Apply ONLY to DATABASE_URL_TEST first; apply to PROD ONLY after backup & explicit approval.
-- Never run prisma migrate dev / db push.

ALTER TABLE "ExportJob"
  ADD COLUMN IF NOT EXISTS "jobCategory"   TEXT NOT NULL DEFAULT 'EXPORT',
  ADD COLUMN IF NOT EXISTS "visibility"    TEXT NOT NULL DEFAULT 'STAFF',
  ADD COLUMN IF NOT EXISTS "actorRole"     TEXT,
  ADD COLUMN IF NOT EXISTS "customerId"    TEXT,
  ADD COLUMN IF NOT EXISTS "fileFormat"    TEXT NOT NULL DEFAULT 'CSV',
  ADD COLUMN IF NOT EXISTS "payloadJson"   TEXT,
  ADD COLUMN IF NOT EXISTS "totalMatched"  INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "storageKey"    TEXT,
  ADD COLUMN IF NOT EXISTS "fileSizeBytes" INTEGER,
  ADD COLUMN IF NOT EXISTS "startedAt"     TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "expiresAt"     TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "ExportJob_visibility_customerId_createdAt_idx"
  ON "ExportJob" ("visibility", "customerId", "createdAt");

CREATE INDEX IF NOT EXISTS "ExportJob_status_startedAt_idx"
  ON "ExportJob" ("status", "startedAt");

CREATE INDEX IF NOT EXISTS "ExportJob_status_expiresAt_idx"
  ON "ExportJob" ("status", "expiresAt");
