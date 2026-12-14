-- Idempotent baseline pilot warehouse catalog (sanitized structured region/city prefixes only;
-- no private street addresses are stored in this public repository).
-- Structured address format `CC/REGION/City` satisfies parseWarehouseAddress() for tax & origin routing.

INSERT INTO "Warehouse" ("id", "code", "name", "address", "timezone", "isActive", "createdAt", "updatedAt")
VALUES
  ('wh_aumel4', 'AUMEL4', 'Melbourne Warehouse 4', 'AU/VIC/Melbourne', 'Australia/Melbourne', true, NOW(), NOW()),
  ('wh_ausyn1', 'AUSYN1', 'Sydney Warehouse 1',    'AU/NSW/Sydney',    'Australia/Sydney',    true, NOW(), NOW()),
  ('wh_ausyn3', 'AUSYN3', 'Sydney Warehouse 3',    'AU/NSW/Sydney',    'Australia/Sydney',    true, NOW(), NOW()),
  ('wh_cavan1', 'CAVAN1', 'Vancouver Warehouse 1', 'CA/BC/Vancouver',  'America/Vancouver',   true, NOW(), NOW()),
  ('wh_cavan3', 'CAVAN3', 'Vancouver Warehouse 3', 'CA/BC/Vancouver',  'America/Vancouver',   true, NOW(), NOW()),
  ('wh_cayyz2', 'CAYYZ2', 'Toronto Warehouse 2',   'CA/ON/Toronto',    'America/Toronto',     true, NOW(), NOW()),
  ('wh_cayyz7', 'CAYYZ7', 'Toronto Warehouse 7',   'CA/ON/Toronto',    'America/Toronto',     true, NOW(), NOW()),
  ('wh_nzakl1', 'NZAKL1', 'Auckland Warehouse 1',  'NZ/AKL/Auckland',  'Pacific/Auckland',    true, NOW(), NOW())
ON CONFLICT ("code") DO UPDATE SET
  "name" = EXCLUDED."name",
  "address" = COALESCE("Warehouse"."address", EXCLUDED."address"),
  "timezone" = EXCLUDED."timezone",
  "isActive" = true,
  "updatedAt" = NOW();
