-- Phase 4 Additive DDL: Finance Closeout (M6.1-M6.7), Org Departments (M8.3), Announcements (M1.4) & Whitelabel Branding (M8.5)
-- Strictly idempotent. Never drops or truncates existing data.

-- 1. Department (must exist before User/Customer FK columns)
CREATE TABLE IF NOT EXISTS "Department" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "parentId" TEXT,
  "managerId" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Department_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Department_code_key" ON "Department"("code");
CREATE INDEX IF NOT EXISTS "Department_parentId_idx" ON "Department"("parentId");
CREATE INDEX IF NOT EXISTS "Department_isActive_idx" ON "Department"("isActive");

-- 2. Additive columns on existing tables
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "departmentId" TEXT;
CREATE INDEX IF NOT EXISTS "User_departmentId_idx" ON "User"("departmentId");

ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "billingCurrency" TEXT NOT NULL DEFAULT 'CAD';
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "salesOwnerId" TEXT;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "departmentId" TEXT;
CREATE INDEX IF NOT EXISTS "Customer_salesOwnerId_idx" ON "Customer"("salesOwnerId");
CREATE INDEX IF NOT EXISTS "Customer_departmentId_idx" ON "Customer"("departmentId");

ALTER TABLE "CustomerTransaction" ADD COLUMN IF NOT EXISTS "currency" TEXT;
ALTER TABLE "CustomerTransaction" ADD COLUMN IF NOT EXISTS "balanceBefore" DECIMAL(14,2);
ALTER TABLE "CustomerTransaction" ADD COLUMN IF NOT EXISTS "balanceAfter" DECIMAL(14,2);
ALTER TABLE "CustomerTransaction" ADD COLUMN IF NOT EXISTS "refType" TEXT;
ALTER TABLE "CustomerTransaction" ADD COLUMN IF NOT EXISTS "refId" TEXT;
ALTER TABLE "CustomerTransaction" ADD COLUMN IF NOT EXISTS "operatorId" TEXT;
CREATE INDEX IF NOT EXISTS "CustomerTransaction_customerId_createdAt_idx" ON "CustomerTransaction"("customerId", "createdAt");

ALTER TABLE "RateCard" ADD COLUMN IF NOT EXISTS "reviewNote" TEXT;
ALTER TABLE "RateCard" ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3);
ALTER TABLE "RateCard" ADD COLUMN IF NOT EXISTS "submittedBy" TEXT;
ALTER TABLE "RateCard" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "RateCard" ADD COLUMN IF NOT EXISTS "reviewedBy" TEXT;

-- 3. Finance Templates: ZoneScheme, WeightBandTemplate, FuelSurchargeRate, PricePackage, FreightQuote, BillTemplate
CREATE TABLE IF NOT EXISTS "ZoneScheme" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "carrier" TEXT,
  "countryCode" TEXT NOT NULL DEFAULT 'CA',
  "remark" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ZoneScheme_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ZoneScheme_code_key" ON "ZoneScheme"("code");
CREATE INDEX IF NOT EXISTS "ZoneScheme_isActive_idx" ON "ZoneScheme"("isActive");

CREATE TABLE IF NOT EXISTS "ZoneSchemeEntry" (
  "id" TEXT NOT NULL,
  "schemeId" TEXT NOT NULL,
  "origin" TEXT NOT NULL DEFAULT '',
  "destination" TEXT NOT NULL,
  "zone" TEXT NOT NULL,
  CONSTRAINT "ZoneSchemeEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ZoneSchemeEntry_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "ZoneScheme"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ZoneSchemeEntry_schemeId_origin_destination_key" ON "ZoneSchemeEntry"("schemeId", "origin", "destination");
CREATE INDEX IF NOT EXISTS "ZoneSchemeEntry_schemeId_idx" ON "ZoneSchemeEntry"("schemeId");

CREATE TABLE IF NOT EXISTS "WeightBandTemplate" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "chargeUnit" TEXT NOT NULL DEFAULT 'PER_ORDER',
  "remark" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WeightBandTemplate_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WeightBandTemplate_code_key" ON "WeightBandTemplate"("code");
CREATE INDEX IF NOT EXISTS "WeightBandTemplate_isActive_idx" ON "WeightBandTemplate"("isActive");

CREATE TABLE IF NOT EXISTS "WeightBandEntry" (
  "id" TEXT NOT NULL,
  "templateId" TEXT NOT NULL,
  "rangeStart" DECIMAL(12,6) NOT NULL,
  "rangeEnd" DECIMAL(12,6),
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "WeightBandEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WeightBandEntry_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "WeightBandTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "WeightBandEntry_templateId_sortOrder_idx" ON "WeightBandEntry"("templateId", "sortOrder");

CREATE TABLE IF NOT EXISTS "FuelSurchargeRate" (
  "id" TEXT NOT NULL,
  "carrier" TEXT NOT NULL,
  "serviceCode" TEXT,
  "ratePct" DECIMAL(6,3) NOT NULL,
  "effectiveFrom" TIMESTAMP(3) NOT NULL,
  "effectiveTo" TIMESTAMP(3),
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FuelSurchargeRate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "FuelSurchargeRate_carrier_effectiveFrom_isActive_idx" ON "FuelSurchargeRate"("carrier", "effectiveFrom", "isActive");

CREATE TABLE IF NOT EXISTS "PricePackage" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "defaultDiscountRatio" DECIMAL(4,3) NOT NULL DEFAULT 1.000,
  "rateCardIdsJson" TEXT NOT NULL DEFAULT '[]',
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PricePackage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PricePackage_code_key" ON "PricePackage"("code");
CREATE INDEX IF NOT EXISTS "PricePackage_isActive_idx" ON "PricePackage"("isActive");

CREATE TABLE IF NOT EXISTS "FreightQuote" (
  "id" TEXT NOT NULL,
  "quoteNo" TEXT NOT NULL,
  "customerId" TEXT,
  "warehouseId" TEXT,
  "carrier" TEXT NOT NULL,
  "destination" TEXT NOT NULL,
  "weightKg" DECIMAL(10,3) NOT NULL,
  "dimensionsJson" TEXT,
  "baseAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "fuelRatePct" DECIMAL(6,3) NOT NULL DEFAULT 0,
  "fuelAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "totalAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'CAD',
  "breakdownJson" TEXT,
  "validUntil" TIMESTAMP(3),
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "remark" TEXT,
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FreightQuote_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FreightQuote_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "FreightQuote_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "FreightQuote_quoteNo_key" ON "FreightQuote"("quoteNo");
CREATE INDEX IF NOT EXISTS "FreightQuote_customerId_createdAt_idx" ON "FreightQuote"("customerId", "createdAt");
CREATE INDEX IF NOT EXISTS "FreightQuote_status_idx" ON "FreightQuote"("status");

CREATE TABLE IF NOT EXISTS "BillTemplate" (
  "id" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "headerTitle" TEXT NOT NULL DEFAULT 'Monthly Logistics Statement',
  "bankAccountId" TEXT,
  "paymentTerms" TEXT NOT NULL DEFAULT 'Net 15 Days',
  "footerNote" TEXT,
  "showLogo" BOOLEAN NOT NULL DEFAULT true,
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BillTemplate_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BillTemplate_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "BankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "BillTemplate_code_key" ON "BillTemplate"("code");

-- 4. Receivables: PaymentNotice, CurrencyExchangeRecord, ManualCharge, CreditLimitApplication
CREATE TABLE IF NOT EXISTS "PaymentNotice" (
  "id" TEXT NOT NULL,
  "noticeNo" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "billId" TEXT,
  "bankAccountId" TEXT,
  "remitCurrency" TEXT NOT NULL DEFAULT 'CAD',
  "remitAmount" DECIMAL(14,2) NOT NULL,
  "exchangeRate" DECIMAL(12,6) NOT NULL DEFAULT 1,
  "creditedCurrency" TEXT NOT NULL DEFAULT 'CAD',
  "creditedAmount" DECIMAL(14,2) NOT NULL,
  "referenceNo" TEXT,
  "proofUrl" TEXT,
  "settleBill" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "submittedBy" TEXT,
  "verifiedBy" TEXT,
  "verifiedAt" TIMESTAMP(3),
  "rejectReason" TEXT,
  "remark" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentNotice_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PaymentNotice_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PaymentNotice_billId_fkey" FOREIGN KEY ("billId") REFERENCES "CustomerBill"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "PaymentNotice_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "BankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "PaymentNotice_noticeNo_key" ON "PaymentNotice"("noticeNo");
CREATE INDEX IF NOT EXISTS "PaymentNotice_customerId_status_idx" ON "PaymentNotice"("customerId", "status");
CREATE INDEX IF NOT EXISTS "PaymentNotice_status_createdAt_idx" ON "PaymentNotice"("status", "createdAt");

CREATE TABLE IF NOT EXISTS "CurrencyExchangeRecord" (
  "id" TEXT NOT NULL,
  "exchangeNo" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "paymentNoticeId" TEXT,
  "fromCurrency" TEXT NOT NULL,
  "fromAmount" DECIMAL(14,2) NOT NULL,
  "toCurrency" TEXT NOT NULL,
  "toAmount" DECIMAL(14,2) NOT NULL,
  "exchangeRate" DECIMAL(12,6) NOT NULL,
  "operatorId" TEXT,
  "remark" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CurrencyExchangeRecord_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CurrencyExchangeRecord_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CurrencyExchangeRecord_paymentNoticeId_fkey" FOREIGN KEY ("paymentNoticeId") REFERENCES "PaymentNotice"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "CurrencyExchangeRecord_exchangeNo_key" ON "CurrencyExchangeRecord"("exchangeNo");
CREATE INDEX IF NOT EXISTS "CurrencyExchangeRecord_customerId_createdAt_idx" ON "CurrencyExchangeRecord"("customerId", "createdAt");

CREATE TABLE IF NOT EXISTS "ManualCharge" (
  "id" TEXT NOT NULL,
  "chargeNo" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "warehouseId" TEXT,
  "chargeType" TEXT NOT NULL DEFAULT 'OTHER',
  "description" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'CAD',
  "taxable" BOOLEAN NOT NULL DEFAULT true,
  "chargeDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "billId" TEXT,
  "remark" TEXT,
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ManualCharge_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ManualCharge_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ManualCharge_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ManualCharge_billId_fkey" FOREIGN KEY ("billId") REFERENCES "CustomerBill"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ManualCharge_chargeNo_key" ON "ManualCharge"("chargeNo");
CREATE INDEX IF NOT EXISTS "ManualCharge_customerId_chargeDate_status_idx" ON "ManualCharge"("customerId", "chargeDate", "status");
CREATE INDEX IF NOT EXISTS "ManualCharge_status_idx" ON "ManualCharge"("status");

CREATE TABLE IF NOT EXISTS "CreditLimitApplication" (
  "id" TEXT NOT NULL,
  "applicationNo" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "currentLimit" DECIMAL(14,2) NOT NULL,
  "requestedLimit" DECIMAL(14,2) NOT NULL,
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "submittedBy" TEXT,
  "reviewedBy" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "reviewNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CreditLimitApplication_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CreditLimitApplication_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "CreditLimitApplication_applicationNo_key" ON "CreditLimitApplication"("applicationNo");
CREATE INDEX IF NOT EXISTS "CreditLimitApplication_customerId_status_idx" ON "CreditLimitApplication"("customerId", "status");
CREATE INDEX IF NOT EXISTS "CreditLimitApplication_status_createdAt_idx" ON "CreditLimitApplication"("status", "createdAt");

-- 5. Announcements & SystemBranding
CREATE TABLE IF NOT EXISTS "Announcement" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'SYSTEM',
  "audience" TEXT NOT NULL DEFAULT 'ALL',
  "priority" TEXT NOT NULL DEFAULT 'NORMAL',
  "isPinned" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "publishedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Announcement_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "Announcement_status_audience_isPinned_idx" ON "Announcement"("status", "audience", "isPinned");
CREATE INDEX IF NOT EXISTS "Announcement_publishedAt_idx" ON "Announcement"("publishedAt");

CREATE TABLE IF NOT EXISTS "AnnouncementRead" (
  "id" TEXT NOT NULL,
  "announcementId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AnnouncementRead_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AnnouncementRead_announcementId_fkey" FOREIGN KEY ("announcementId") REFERENCES "Announcement"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "AnnouncementRead_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "AnnouncementRead_announcementId_userId_key" ON "AnnouncementRead"("announcementId", "userId");
CREATE INDEX IF NOT EXISTS "AnnouncementRead_userId_idx" ON "AnnouncementRead"("userId");

CREATE TABLE IF NOT EXISTS "SystemBranding" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "brandName" TEXT NOT NULL DEFAULT 'Cherry WMS',
  "brandSubtitle" TEXT NOT NULL DEFAULT 'Global 3PL Fulfillment & Warehouse OS',
  "logoUrl" TEXT,
  "faviconUrl" TEXT,
  "primaryColor" TEXT NOT NULL DEFAULT '#2563EB',
  "loginHeadline" TEXT NOT NULL DEFAULT 'Cherry WMS Enterprise',
  "loginSubtitle" TEXT NOT NULL DEFAULT 'Sign in to access your fulfillment operations',
  "invoiceFooter" TEXT NOT NULL DEFAULT 'Thank you for partnering with Cherry Logistics.',
  "supportEmail" TEXT,
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SystemBranding_pkey" PRIMARY KEY ("id")
);

-- 6. Safe FK constraints for Department links (idempotent via DO block)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Department_parentId_fkey') THEN
    ALTER TABLE "Department" ADD CONSTRAINT "Department_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Department"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Department_managerId_fkey') THEN
    ALTER TABLE "Department" ADD CONSTRAINT "Department_managerId_fkey" FOREIGN KEY ("managerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'User_departmentId_fkey') THEN
    ALTER TABLE "User" ADD CONSTRAINT "User_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Customer_salesOwnerId_fkey') THEN
    ALTER TABLE "Customer" ADD CONSTRAINT "Customer_salesOwnerId_fkey" FOREIGN KEY ("salesOwnerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Customer_departmentId_fkey') THEN
    ALTER TABLE "Customer" ADD CONSTRAINT "Customer_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- 7. Baseline seeds (idempotent)
INSERT INTO "SystemBranding" ("id", "brandName", "brandSubtitle", "primaryColor", "loginHeadline", "loginSubtitle", "invoiceFooter", "updatedAt")
VALUES ('default', 'Cherry WMS', 'Global 3PL Fulfillment & Warehouse OS', '#2563EB', 'Cherry WMS Enterprise', 'Sign in to access your fulfillment operations', 'Thank you for partnering with Cherry Logistics.', NOW())
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "Department" ("id", "code", "name", "sortOrder", "updatedAt")
VALUES
  ('dept_ops', 'OPS', 'Warehouse Operations / 仓储运营部', 10, NOW()),
  ('dept_sales', 'SALES', 'Sales & Account Management / 销售客户部', 20, NOW()),
  ('dept_cs', 'CS', 'Customer Service / 客服支持部', 30, NOW()),
  ('dept_fin', 'FIN', 'Finance & Billing / 财务结算部', 40, NOW())
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "BillTemplate" ("id", "code", "name", "headerTitle", "paymentTerms", "footerNote", "showLogo", "isDefault", "updatedAt")
VALUES ('bt_default', 'DEFAULT_MONTHLY', 'Standard Monthly Statement / 标准月结账单模板', 'Monthly Logistics & Fulfillment Statement', 'Net 15 Days', 'Please include the Bill No. in your wire or e-Transfer reference.', true, true, NOW())
ON CONFLICT ("code") DO NOTHING;
