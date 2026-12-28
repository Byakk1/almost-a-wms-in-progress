-- PRD-401 (V2.0 Zero-Trust Security Hardening) — additive & idempotent
-- 1. Account brute-force lockout counters on User
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "failedLoginAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "lockedUntil" TIMESTAMP(3);

-- 2. Refresh token rotation family ID for replay/reuse detection
ALTER TABLE "RefreshToken" ADD COLUMN IF NOT EXISTS "familyId" TEXT;
CREATE INDEX IF NOT EXISTS "RefreshToken_familyId_idx" ON "RefreshToken"("familyId");

-- 3. Warehouse scope column on OperationLog for multi-warehouse audit isolation
ALTER TABLE "OperationLog" ADD COLUMN IF NOT EXISTS "warehouseId" TEXT;
CREATE INDEX IF NOT EXISTS "OperationLog_warehouseId_createdAt_idx" ON "OperationLog"("warehouseId", "createdAt" DESC);

-- Backfill OperationLog.warehouseId from User.warehouseId where operatorId matches a user
UPDATE "OperationLog" AS ol
SET "warehouseId" = u."warehouseId"
FROM "User" AS u
WHERE ol."warehouseId" IS NULL
  AND ol."operatorId" = u."id"
  AND u."warehouseId" IS NOT NULL;
