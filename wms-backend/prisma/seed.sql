-- Baseline seed for Customers & Products (idempotent).
-- NOTE: Initial SUPER_ADMIN creation is handled safely at API startup via
-- BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD (only when zero SUPER_ADMIN
-- accounts exist; never overwrites an existing administrator's password).

-- 1) Customers
INSERT INTO "Customer" (
  "id", "code", "name", "contactName", "phone", "email",
  "settlementType", "creditLimit", "balance", "status", "createdAt", "updatedAt"
)
VALUES
(
  'seed_customer_001',
  'CUST001',
  'Shenzhen Alpha Trading',
  'Alice',
  '13800000001',
  'alice@alpha.example.com',
  'credit',
  50000,
  12000,
  'ACTIVE'::"CustomerStatus",
  NOW(),
  NOW()
),
(
  'seed_customer_002',
  'CUST002',
  'Guangzhou Beta E-commerce',
  'Bob',
  '13800000002',
  'bob@beta.example.com',
  'prepaid',
  20000,
  5000,
  'ACTIVE'::"CustomerStatus",
  NOW(),
  NOW()
)
ON CONFLICT ("code") DO UPDATE SET
  "name" = EXCLUDED."name",
  "contactName" = EXCLUDED."contactName",
  "phone" = EXCLUDED."phone",
  "email" = EXCLUDED."email",
  "settlementType" = EXCLUDED."settlementType",
  "creditLimit" = EXCLUDED."creditLimit",
  "balance" = EXCLUDED."balance",
  "status" = EXCLUDED."status",
  "updatedAt" = NOW();

-- 2) Products
INSERT INTO "Product" (
  "id", "sku", "name", "customerId", "unit",
  "weight", "weightUnit", "length", "width", "height", "dimensionUnit",
  "createdAt", "updatedAt"
)
VALUES
(
  'seed_product_001',
  'SKU-ALPHA-001',
  'Wireless Mouse',
  (SELECT "id" FROM "Customer" WHERE "code" = 'CUST001'),
  'pcs',
  0.350, 'kg', 15.0, 10.0, 6.0, 'cm',
  NOW(),
  NOW()
),
(
  'seed_product_002',
  'SKU-BETA-001',
  'USB-C Cable',
  (SELECT "id" FROM "Customer" WHERE "code" = 'CUST002'),
  'pcs',
  0.150, 'kg', 12.0, 8.0, 3.0, 'cm',
  NOW(),
  NOW()
)
ON CONFLICT DO NOTHING;

-- Backfill baseline product dimensions/weights if missing on existing rows (index-agnostic).
UPDATE "Product"
SET
  "weight" = COALESCE("weight", 0.350),
  "length" = COALESCE("length", 15.0),
  "width"  = COALESCE("width", 10.0),
  "height" = COALESCE("height", 6.0),
  "updatedAt" = NOW()
WHERE "sku" = 'SKU-ALPHA-001'
  AND "customerId" = (SELECT "id" FROM "Customer" WHERE "code" = 'CUST001');

UPDATE "Product"
SET
  "weight" = COALESCE("weight", 0.150),
  "length" = COALESCE("length", 12.0),
  "width"  = COALESCE("width", 8.0),
  "height" = COALESCE("height", 3.0),
  "updatedAt" = NOW()
WHERE "sku" = 'SKU-BETA-001'
  AND "customerId" = (SELECT "id" FROM "Customer" WHERE "code" = 'CUST002');
