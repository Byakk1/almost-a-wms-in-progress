-- S1-T3 Manual Validation Script (NOT auto-executed by bootstrap-clean-db.mjs).
-- Run ONLY after `GET /api/v1/inventory/reconcile` reports `readyToValidateConstraint: true`
-- (zero legacy rows violating availableQty >= 0, frozenQty >= 0, totalQty = availableQty + frozenQty).
--
-- Usage:
--   npx prisma db execute --file prisma/sql/manual/validate_inventory_qty_chk.sql

ALTER TABLE "Inventory" VALIDATE CONSTRAINT "Inventory_qty_nonneg_chk";
