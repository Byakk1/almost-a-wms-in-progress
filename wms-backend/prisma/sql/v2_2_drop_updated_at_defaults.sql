-- DB-3 (V2.2 Schema Parity Alignment) — additive & idempotent
--
-- Aligns the 6 tables introduced in v2.0/v2.1 additive SQL scripts whose
-- CREATE TABLE IF NOT EXISTS statements included `DEFAULT CURRENT_TIMESTAMP`
-- on `"updatedAt"`, whereas Prisma `@updatedAt` specifies no SQL-level DEFAULT.
-- Dropping the SQL DEFAULT only when present eliminates post-upgrade schema
-- parity drift (`check-schema-parity.ts`) for databases upgraded from v1.0.0
-- or v2.1.x while remaining a safe no-op on clean-bootstrapped databases and
-- preserving SHA-256 checksums of all historical SQL scripts.

DO $$
DECLARE
  t TEXT;
  tables TEXT[] := ARRAY[
    'BillDispute',
    'BillingEntity',
    'BoxItem',
    'CreditNote',
    'InboundWebhookLog',
    'SecondarySortSlotItem'
  ];
BEGIN
  FOREACH t IN ARRAY tables LOOP
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = t
        AND column_name = 'updatedAt'
        AND column_default IS NOT NULL
    ) THEN
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN "updatedAt" DROP DEFAULT', t);
    END IF;
  END LOOP;
END $$;
