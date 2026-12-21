-- S1-T3: Inventory DB Guardrails
--   1. Non-negative & conservation CHECK constraint (NOT VALID so legacy data can be audited first)
--   2. Nullable unique sourceKey on InventoryTransaction (zero Prisma schema-parity drift)
--   3. Append-only BEFORE UPDATE OR DELETE trigger on InventoryTransaction (with per-tx test escape hatch)

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Inventory_qty_nonneg_chk') THEN
    ALTER TABLE "Inventory"
      ADD CONSTRAINT "Inventory_qty_nonneg_chk"
      CHECK ("availableQty" >= 0 AND "frozenQty" >= 0 AND "totalQty" = "availableQty" + "frozenQty") NOT VALID;
  END IF;
END $$;

ALTER TABLE "InventoryTransaction" ADD COLUMN IF NOT EXISTS "sourceKey" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "InventoryTransaction_sourceKey_key"
  ON "InventoryTransaction"("sourceKey");

CREATE OR REPLACE FUNCTION inv_tx_append_only() RETURNS trigger AS $$
BEGIN
  -- Test cleanup inside _test-db-guard.ts may opt into DELETE within a single transaction via:
  --   SET LOCAL cherry.allow_ledger_delete = 'on';
  -- Production deployments should additionally REVOKE UPDATE, DELETE ON "InventoryTransaction" FROM app role.
  IF TG_OP = 'DELETE' AND current_setting('cherry.allow_ledger_delete', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'InventoryTransaction is append-only (blocked operation: %)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS inv_tx_no_update ON "InventoryTransaction";
CREATE TRIGGER inv_tx_no_update
  BEFORE UPDATE OR DELETE ON "InventoryTransaction"
  FOR EACH ROW EXECUTE FUNCTION inv_tx_append_only();
