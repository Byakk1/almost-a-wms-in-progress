-- Cherry WMS — M1 Batch Label Export Additive DDL
-- Idempotent, zero breaking changes.
-- Apply ONLY to DATABASE_URL_TEST first; apply to PROD ONLY after approval.
-- Never run prisma migrate dev / db push.

ALTER TABLE "ExportJob"
  ADD COLUMN IF NOT EXISTS "resultJson" TEXT;
