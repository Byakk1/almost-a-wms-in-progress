-- v0.2 Reverse-Flow Putaway Support — additive idempotent DDL.
-- Allows PutawayTask to originate from cancelled/intercepted picked/packed
-- outbound orders (sourceType = 'RETURN_TO_STOCK') while preserving original
-- storageType, inboundDate, and batchNo so storage age never resets.

ALTER TABLE "PutawayTask" ALTER COLUMN "receivingOrderId" DROP NOT NULL;

ALTER TABLE "PutawayTask" ADD COLUMN IF NOT EXISTS "outboundOrderId" TEXT;
ALTER TABLE "PutawayTask" ADD COLUMN IF NOT EXISTS "sourceType" TEXT NOT NULL DEFAULT 'RECEIVING';
ALTER TABLE "PutawayTask" ADD COLUMN IF NOT EXISTS "storageType" TEXT;
ALTER TABLE "PutawayTask" ADD COLUMN IF NOT EXISTS "originInboundDate" TIMESTAMP(3);
ALTER TABLE "PutawayTask" ADD COLUMN IF NOT EXISTS "originBatchNo" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'PutawayTask_outboundOrderId_fkey'
  ) THEN
    ALTER TABLE "PutawayTask"
      ADD CONSTRAINT "PutawayTask_outboundOrderId_fkey"
      FOREIGN KEY ("outboundOrderId") REFERENCES "OutboundOrder"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "PutawayTask_outboundOrderId_idx" ON "PutawayTask"("outboundOrderId");
CREATE INDEX IF NOT EXISTS "PutawayTask_sourceType_status_idx" ON "PutawayTask"("sourceType", "status");
