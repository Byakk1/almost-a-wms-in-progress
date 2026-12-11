-- Cherry WMS — Phase 0 Collaboration Additive DDL (Idempotent, Zero Breaking Changes)
-- Covers:
--   DockAppointment:   Warehouse dock booking calendar (SCHEDULED -> CHECKED_IN -> IN_PROGRESS -> COMPLETED / CANCELLED)
--   MessageThread:     Staff dispatch & team threads (warehouse-scoped or cross-warehouse)
--   MessageThreadRead: Per-user read watermark for accurate unread badge counts
--   TeamMessage:       Individual chat messages within a thread
--
-- Apply to TEST DB first (with DATABASE_URL set to DATABASE_URL_TEST):
--   npx prisma db execute --file prisma/sql/phase0_collab_additive.sql
-- Apply to PROD DB ONLY after backup-db.sh & explicit approval:
--   npx prisma db execute --file prisma/sql/phase0_collab_additive.sql
-- Never run prisma migrate dev / db push.

-- 1. DockAppointment
CREATE TABLE IF NOT EXISTS "DockAppointment" (
  "id"              TEXT NOT NULL,
  "appointmentNo"   TEXT NOT NULL,
  "warehouseId"     TEXT NOT NULL,
  "title"           TEXT NOT NULL,
  "appointmentDate" DATE NOT NULL,
  "timeSlot"        TEXT NOT NULL DEFAULT '09:00-11:00',
  "gate"            TEXT NOT NULL DEFAULT 'Dock A1',
  "kind"            TEXT NOT NULL DEFAULT 'INBOUND',
  "status"          TEXT NOT NULL DEFAULT 'SCHEDULED',
  "ownerUserId"     TEXT,
  "ownerName"       TEXT,
  "refType"         TEXT,
  "refNo"           TEXT,
  "remark"          TEXT,
  "createdBy"       TEXT,
  "checkedInAt"     TIMESTAMP(3),
  "completedAt"     TIMESTAMP(3),
  "cancelledAt"     TIMESTAMP(3),
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DockAppointment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DockAppointment_appointmentNo_key" UNIQUE ("appointmentNo")
);

CREATE INDEX IF NOT EXISTS "DockAppointment_warehouseId_appointmentDate_idx"
  ON "DockAppointment"("warehouseId", "appointmentDate");
CREATE INDEX IF NOT EXISTS "DockAppointment_warehouseId_status_idx"
  ON "DockAppointment"("warehouseId", "status");
CREATE INDEX IF NOT EXISTS "DockAppointment_ownerUserId_idx"
  ON "DockAppointment"("ownerUserId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DockAppointment_warehouseId_fkey') THEN
    ALTER TABLE "DockAppointment" ADD CONSTRAINT "DockAppointment_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DockAppointment_ownerUserId_fkey') THEN
    ALTER TABLE "DockAppointment" ADD CONSTRAINT "DockAppointment_ownerUserId_fkey"
      FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 2. MessageThread
CREATE TABLE IF NOT EXISTS "MessageThread" (
  "id"                 TEXT NOT NULL,
  "warehouseId"        TEXT,
  "title"              TEXT NOT NULL,
  "category"           TEXT NOT NULL DEFAULT 'TEAMS',
  "refType"            TEXT,
  "refNo"              TEXT,
  "createdById"        TEXT,
  "lastMessageAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastMessagePreview" TEXT,
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MessageThread_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "MessageThread_warehouseId_lastMessageAt_idx"
  ON "MessageThread"("warehouseId", "lastMessageAt");
CREATE INDEX IF NOT EXISTS "MessageThread_category_idx"
  ON "MessageThread"("category");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'MessageThread_warehouseId_fkey') THEN
    ALTER TABLE "MessageThread" ADD CONSTRAINT "MessageThread_warehouseId_fkey"
      FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'MessageThread_createdById_fkey') THEN
    ALTER TABLE "MessageThread" ADD CONSTRAINT "MessageThread_createdById_fkey"
      FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 3. MessageThreadRead
CREATE TABLE IF NOT EXISTS "MessageThreadRead" (
  "id"         TEXT NOT NULL,
  "threadId"   TEXT NOT NULL,
  "userId"     TEXT NOT NULL,
  "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MessageThreadRead_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MessageThreadRead_threadId_userId_key" UNIQUE ("threadId", "userId")
);

CREATE INDEX IF NOT EXISTS "MessageThreadRead_userId_idx"
  ON "MessageThreadRead"("userId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'MessageThreadRead_threadId_fkey') THEN
    ALTER TABLE "MessageThreadRead" ADD CONSTRAINT "MessageThreadRead_threadId_fkey"
      FOREIGN KEY ("threadId") REFERENCES "MessageThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'MessageThreadRead_userId_fkey') THEN
    ALTER TABLE "MessageThreadRead" ADD CONSTRAINT "MessageThreadRead_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- 4. TeamMessage
CREATE TABLE IF NOT EXISTS "TeamMessage" (
  "id"         TEXT NOT NULL,
  "threadId"   TEXT NOT NULL,
  "senderId"   TEXT,
  "senderName" TEXT NOT NULL,
  "content"    TEXT NOT NULL,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeamMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "TeamMessage_threadId_createdAt_idx"
  ON "TeamMessage"("threadId", "createdAt");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TeamMessage_threadId_fkey') THEN
    ALTER TABLE "TeamMessage" ADD CONSTRAINT "TeamMessage_threadId_fkey"
      FOREIGN KEY ("threadId") REFERENCES "MessageThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TeamMessage_senderId_fkey') THEN
    ALTER TABLE "TeamMessage" ADD CONSTRAINT "TeamMessage_senderId_fkey"
      FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
