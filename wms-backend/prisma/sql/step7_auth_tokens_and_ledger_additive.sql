-- Step 7 (Q4): DB-backed refresh tokens + JWT tokenVersion for immediate revocation on password change/reset
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "tokenVersion" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "RefreshToken" (
  "id" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "RefreshToken_tokenHash_key" ON "RefreshToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "RefreshToken_userId_idx" ON "RefreshToken"("userId");
CREATE INDEX IF NOT EXISTS "RefreshToken_expiresAt_idx" ON "RefreshToken"("expiresAt");

-- Step 7 (Q3): Idempotent opening_balance ledger rows for legacy seed customers CUST001 / CUST002
INSERT INTO "CustomerTransaction" ("id", "customerId", "type", "amount", "description", "createdAt")
SELECT
  'opening-' || c."code",
  c."id",
  'opening_balance',
  c."balance",
  '期初余额入账（初始化平账）',
  CURRENT_TIMESTAMP
FROM "Customer" c
WHERE c."code" IN ('CUST001', 'CUST002')
  AND c."balance" <> 0
  AND NOT EXISTS (
    SELECT 1 FROM "CustomerTransaction" t WHERE t."customerId" = c."id"
  );
