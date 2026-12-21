-- Sprint 3 (S3-T3): Bin capacity linkage (Location -> LocationTypeConfig), PutawayRule effective window,
-- and concurrency-safe LocationReservation using nullable UNIQUE activeLocationLock (zero Prisma parity drift).
-- Additive & idempotent; safe to replay.

ALTER TABLE "Location"
  ADD COLUMN IF NOT EXISTS "locationTypeConfigId" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Location_locationTypeConfigId_fkey'
  ) THEN
    ALTER TABLE "Location"
      ADD CONSTRAINT "Location_locationTypeConfigId_fkey"
      FOREIGN KEY ("locationTypeConfigId") REFERENCES "LocationTypeConfig"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "Location_locationTypeConfigId_idx"
  ON "Location"("locationTypeConfigId");

ALTER TABLE "PutawayRule" ADD COLUMN IF NOT EXISTS "effectiveFrom" TIMESTAMP(3);
ALTER TABLE "PutawayRule" ADD COLUMN IF NOT EXISTS "effectiveTo" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "LocationReservation" (
  "id" TEXT NOT NULL,
  "locationId" TEXT NOT NULL,
  "putawayTaskId" TEXT NOT NULL,
  "activeLocationLock" TEXT,
  "reservedQty" INTEGER NOT NULL,
  "reservedCbm" DECIMAL(10, 4) NOT NULL DEFAULT 0,
  "reservedWeightKg" DECIMAL(10, 3) NOT NULL DEFAULT 0,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LocationReservation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LocationReservation_reservedQty_chk" CHECK ("reservedQty" > 0),
  CONSTRAINT "LocationReservation_status_chk" CHECK ("status" IN ('ACTIVE', 'CONSUMED', 'EXPIRED', 'RELEASED')),
  CONSTRAINT "LocationReservation_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "LocationReservation_putawayTaskId_fkey" FOREIGN KEY ("putawayTaskId") REFERENCES "PutawayTask"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "LocationReservation_putawayTaskId_key"
  ON "LocationReservation"("putawayTaskId");
CREATE UNIQUE INDEX IF NOT EXISTS "LocationReservation_activeLocationLock_key"
  ON "LocationReservation"("activeLocationLock");
CREATE INDEX IF NOT EXISTS "LocationReservation_locationId_status_expiresAt_idx"
  ON "LocationReservation"("locationId", "status", "expiresAt");
