-- Milestone A (Progressive Disclosure — 3-Module Feature Switch Engine, Approach A):
--   Persists singleton workspace module toggles (billing / fbaTransit / returnsVas),
--   1PL default internal customer binding, and first-login 2-choice setup completion flag.
--   Zero-row default = all 3 modules ON (full 3PL mode, zero breaking change for existing DBs).

CREATE TABLE IF NOT EXISTS "SystemModuleConfig" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "billingEnabled" BOOLEAN NOT NULL DEFAULT true,
  "fbaTransitEnabled" BOOLEAN NOT NULL DEFAULT true,
  "returnsVasEnabled" BOOLEAN NOT NULL DEFAULT true,
  "defaultCustomerId" TEXT,
  "setupCompletedAt" TIMESTAMP(3),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SystemModuleConfig_pkey" PRIMARY KEY ("id")
);
