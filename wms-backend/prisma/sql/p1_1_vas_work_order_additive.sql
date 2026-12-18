-- P1-1: Value-Added Service (VAS) Work Order Engine (FNSKU Relabel / RMA Refurbish / Kitting / Dekitting)
-- Additive, idempotent PostgreSQL DDL

-- 1. VasWorkOrder
CREATE TABLE IF NOT EXISTS "VasWorkOrder" (
  "id" TEXT NOT NULL,
  "vasNo" TEXT NOT NULL,
  "warehouseId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "vasType" TEXT NOT NULL,
  "sourceRefType" TEXT,
  "sourceRefId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "quotedAmount" DECIMAL(10, 2),
  "actualFeeAmount" DECIMAL(10, 2) NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'CAD',
  "laborMinutes" INTEGER NOT NULL DEFAULT 0,
  "evidencePhotosJson" TEXT,
  "operatorId" TEXT,
  "qcBy" TEXT,
  "qcRejectReason" TEXT,
  "completedAt" TIMESTAMP(3),
  "remark" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VasWorkOrder_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "VasWorkOrder_vasNo_key" ON "VasWorkOrder" ("vasNo");
CREATE INDEX IF NOT EXISTS "VasWorkOrder_warehouseId_status_idx" ON "VasWorkOrder" ("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "VasWorkOrder_customerId_completedAt_idx" ON "VasWorkOrder" ("customerId", "completedAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VasWorkOrder_warehouseId_fkey') THEN
    ALTER TABLE "VasWorkOrder"
      ADD CONSTRAINT "VasWorkOrder_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VasWorkOrder_customerId_fkey') THEN
    ALTER TABLE "VasWorkOrder"
      ADD CONSTRAINT "VasWorkOrder_customerId_fkey"
      FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VasWorkOrder_status_chk') THEN
    ALTER TABLE "VasWorkOrder"
      ADD CONSTRAINT "VasWorkOrder_status_chk"
      CHECK ("status" IN ('DRAFT', 'QUOTED_PENDING_CONFIRM', 'MATERIAL_FROZEN', 'IN_PROGRESS', 'QC_REVIEW', 'COMPLETED', 'CANCELLED'));
  END IF;
END $$;

-- 2. VasWorkOrderLine (CONSUME_SOURCE / PRODUCE_TARGET)
CREATE TABLE IF NOT EXISTS "VasWorkOrderLine" (
  "id" TEXT NOT NULL,
  "vasWorkOrderId" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "inventoryId" TEXT,
  "lockedAllocationsJson" TEXT,
  "fromInventoryStatus" TEXT NOT NULL DEFAULT 'QUALIFIED',
  "targetLocationId" TEXT,
  "newFnsku" TEXT,
  "plannedQty" INTEGER NOT NULL,
  "completedQty" INTEGER NOT NULL DEFAULT 0,
  "scrapQty" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "VasWorkOrderLine_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "VasWorkOrderLine_vasWorkOrderId_idx" ON "VasWorkOrderLine" ("vasWorkOrderId");
CREATE INDEX IF NOT EXISTS "VasWorkOrderLine_productId_idx" ON "VasWorkOrderLine" ("productId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VasWorkOrderLine_vasWorkOrderId_fkey') THEN
    ALTER TABLE "VasWorkOrderLine"
      ADD CONSTRAINT "VasWorkOrderLine_vasWorkOrderId_fkey"
      FOREIGN KEY ("vasWorkOrderId") REFERENCES "VasWorkOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VasWorkOrderLine_productId_fkey') THEN
    ALTER TABLE "VasWorkOrderLine"
      ADD CONSTRAINT "VasWorkOrderLine_productId_fkey"
      FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VasWorkOrderLine_targetLocationId_fkey') THEN
    ALTER TABLE "VasWorkOrderLine"
      ADD CONSTRAINT "VasWorkOrderLine_targetLocationId_fkey"
      FOREIGN KEY ("targetLocationId") REFERENCES "Location"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VasWorkOrderLine_direction_chk') THEN
    ALTER TABLE "VasWorkOrderLine"
      ADD CONSTRAINT "VasWorkOrderLine_direction_chk"
      CHECK ("direction" IN ('CONSUME_SOURCE', 'PRODUCE_TARGET'));
  END IF;
END $$;

-- 3. VasWorkOrderFee (billable fee lines auto-rolled into monthly CustomerBill)
CREATE TABLE IF NOT EXISTS "VasWorkOrderFee" (
  "id" TEXT NOT NULL,
  "vasWorkOrderId" TEXT NOT NULL,
  "itemCode" TEXT NOT NULL,
  "feeName" TEXT NOT NULL,
  "qty" DECIMAL(10, 2) NOT NULL,
  "unitPrice" DECIMAL(10, 4) NOT NULL,
  "amount" DECIMAL(10, 2) NOT NULL,
  "billable" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "VasWorkOrderFee_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "VasWorkOrderFee_vasWorkOrderId_idx" ON "VasWorkOrderFee" ("vasWorkOrderId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'VasWorkOrderFee_vasWorkOrderId_fkey') THEN
    ALTER TABLE "VasWorkOrderFee"
      ADD CONSTRAINT "VasWorkOrderFee_vasWorkOrderId_fkey"
      FOREIGN KEY ("vasWorkOrderId") REFERENCES "VasWorkOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
