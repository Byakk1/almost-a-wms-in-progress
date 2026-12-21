-- Phase 2 Commercial Moat (PRD-312):
--   Add Warehouse.hourlyLaborRate (default 22.00) for LMS Lite & Customer Real Contribution P&L.

ALTER TABLE "Warehouse"
  ADD COLUMN IF NOT EXISTS "hourlyLaborRate" DECIMAL(10, 2) NOT NULL DEFAULT 22.00;
