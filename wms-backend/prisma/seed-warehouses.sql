-- Idempotent baseline multi-region sample warehouse catalog.
-- Structured address format `CC/REGION/City` satisfies parseWarehouseAddress() for tax & origin routing.

INSERT INTO "Warehouse" ("id", "code", "name", "address", "timezone", "isActive", "createdAt", "updatedAt")
VALUES
  ('wh_ca_tor', 'WH-CA-TOR', 'Toronto Fulfillment Center',   'CA/ON/Toronto',    'America/Toronto',     true, NOW(), NOW()),
  ('wh_ca_van', 'WH-CA-VAN', 'Vancouver Fulfillment Center', 'CA/BC/Vancouver',  'America/Vancouver',   true, NOW(), NOW()),
  ('wh_au_mel', 'WH-AU-MEL', 'Melbourne Fulfillment Center', 'AU/VIC/Melbourne', 'Australia/Melbourne', true, NOW(), NOW()),
  ('wh_au_syd', 'WH-AU-SYD', 'Sydney Fulfillment Center',    'AU/NSW/Sydney',    'Australia/Sydney',    true, NOW(), NOW()),
  ('wh_nz_akl', 'WH-NZ-AKL', 'Auckland Fulfillment Center',  'NZ/AKL/Auckland',  'Pacific/Auckland',    true, NOW(), NOW())
ON CONFLICT ("code") DO UPDATE SET
  "name" = EXCLUDED."name",
  "address" = COALESCE("Warehouse"."address", EXCLUDED."address"),
  "timezone" = EXCLUDED."timezone",
  "isActive" = true,
  "updatedAt" = NOW();
