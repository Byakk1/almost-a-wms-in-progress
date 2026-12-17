-- Synthetic demo dataset for local 15-minute evaluation (idempotent).
-- Applied ONLY when passing `--with-demo` to scripts/bootstrap-clean-db.mjs
-- (for example via the root docker-compose.yml quickstart stack).
-- All rate card numbers below are 100% synthetic example prices.

-- 1) Sample locations in Toronto Fulfillment Center (WH-CA-TOR)
INSERT INTO "Location" (
  "id", "code", "warehouseId", "zone", "row", "col", "floor", "pickSeq",
  "locationType", "minQty", "maxQty", "status", "createdAt", "updatedAt"
)
VALUES
  ('demo_loc_a0101', 'A-01-01', 'wh_ca_tor', 'A', '01', 1, 1, 10, 'PICK',    5,  100, 'EMPTY'::"LocationStatus", NOW(), NOW()),
  ('demo_loc_a0102', 'A-01-02', 'wh_ca_tor', 'A', '01', 2, 1, 20, 'PICK',    5,  100, 'EMPTY'::"LocationStatus", NOW(), NOW()),
  ('demo_loc_b0101', 'B-01-01', 'wh_ca_tor', 'B', '01', 1, 1, 30, 'STORAGE', 0,  500, 'EMPTY'::"LocationStatus", NOW(), NOW()),
  ('demo_loc_b0102', 'B-01-02', 'wh_ca_tor', 'B', '01', 2, 1, 40, 'STORAGE', 0,  500, 'EMPTY'::"LocationStatus", NOW(), NOW())
ON CONFLICT ("code") DO UPDATE SET
  "warehouseId"  = EXCLUDED."warehouseId",
  "zone"         = EXCLUDED."zone",
  "pickSeq"      = EXCLUDED."pickSeq",
  "locationType" = EXCLUDED."locationType",
  "updatedAt"    = NOW();

-- 2) Synthetic default Fulfillment rate card (inbound + outbound handling)
INSERT INTO "RateCard" (
  "id", "name", "type", "carrier", "currency", "isDefault",
  "effectiveAt", "expiredAt", "status", "note", "createdAt", "updatedAt"
)
VALUES
  (
    'demo_rc_fulfillment',
    'Demo Standard Fulfillment Card',
    'FULFILLMENT',
    NULL,
    'CAD',
    true,
    '2025-01-01T00:00:00.000Z',
    NULL,
    'ACTIVE',
    'Synthetic example card for local evaluation',
    NOW(),
    NOW()
  ),
  (
    'demo_rc_shipping',
    'DemoExpress Domestic Parcel Card',
    'SHIPPING',
    'DemoExpress',
    'CAD',
    true,
    '2025-01-01T00:00:00.000Z',
    NULL,
    'ACTIVE',
    'Synthetic example carrier card for local evaluation',
    NOW(),
    NOW()
  ),
  (
    'demo_rc_storage',
    'Demo Standard Storage Card',
    'STORAGE',
    NULL,
    'CAD',
    true,
    '2025-01-01T00:00:00.000Z',
    NULL,
    'ACTIVE',
    'Synthetic example storage card for local evaluation',
    NOW(),
    NOW()
  )
ON CONFLICT ("id") DO UPDATE SET
  "name"      = EXCLUDED."name",
  "status"    = 'ACTIVE',
  "isDefault" = true,
  "updatedAt" = NOW();

-- 3) Synthetic rate card tiers
INSERT INTO "RateCardItem" (
  "id", "rateCardId", "itemCode", "itemName", "zone",
  "tierBasis", "rangeStart", "rangeEnd", "chargeUnit", "unitPrice",
  "minFee", "quoteOnRequest", "createdAt", "updatedAt"
)
VALUES
  -- Inbound handling (per receipt by weight)
  ('demo_rci_in_1',  'demo_rc_fulfillment', 'INBOUND_HANDLING',  'Inbound Handling 0-20kg',  NULL, 'WEIGHT_KG', 0,  20,   'PER_ORDER', 1.50, NULL, false, NOW(), NOW()),
  ('demo_rci_in_2',  'demo_rc_fulfillment', 'INBOUND_HANDLING',  'Inbound Handling 20kg+',   NULL, 'WEIGHT_KG', 20, NULL, 'PER_ORDER', 3.00, NULL, false, NOW(), NOW()),
  -- Outbound handling (per order by weight)
  ('demo_rci_out_1', 'demo_rc_fulfillment', 'OUTBOUND_HANDLING', 'Outbound Pick/Pack 0-5kg', NULL, 'WEIGHT_KG', 0,  5,    'PER_ORDER', 2.50, NULL, false, NOW(), NOW()),
  ('demo_rci_out_2', 'demo_rc_fulfillment', 'OUTBOUND_HANDLING', 'Outbound Pick/Pack 5kg+',  NULL, 'WEIGHT_KG', 5,  NULL, 'PER_ORDER', 5.00, NULL, false, NOW(), NOW()),
  -- Shipping freight tiers (DemoExpress)
  ('demo_rci_shp_1', 'demo_rc_shipping',    NULL, 'Zone 1 Parcel 0-2kg',  'ZONE-1', 'WEIGHT_KG', 0,  2,    'PER_ORDER', 8.50,  NULL, false, NOW(), NOW()),
  ('demo_rci_shp_2', 'demo_rc_shipping',    NULL, 'Zone 1 Parcel 2-10kg', 'ZONE-1', 'WEIGHT_KG', 2,  10,   'PER_ORDER', 14.00, NULL, false, NOW(), NOW()),
  ('demo_rci_shp_3', 'demo_rc_shipping',    NULL, 'Zone 1 Parcel 10kg+',  'ZONE-1', 'WEIGHT_KG', 10, NULL, 'PER_ORDER', 24.00, NULL, false, NOW(), NOW()),
  ('demo_rci_shp_4', 'demo_rc_shipping',    NULL, 'Zone 2 Parcel 0-2kg',  'ZONE-2', 'WEIGHT_KG', 0,  2,    'PER_ORDER', 11.50, NULL, false, NOW(), NOW()),
  ('demo_rci_shp_5', 'demo_rc_shipping',    NULL, 'Zone 2 Parcel 2-10kg', 'ZONE-2', 'WEIGHT_KG', 2,  10,   'PER_ORDER', 18.50, NULL, false, NOW(), NOW()),
  ('demo_rci_shp_6', 'demo_rc_shipping',    NULL, 'Zone 2 Parcel 10kg+',  'ZONE-2', 'WEIGHT_KG', 10, NULL, 'PER_ORDER', 30.00, NULL, false, NOW(), NOW()),
  -- Storage tiers (per CBM-day by age)
  ('demo_rci_stg_1', 'demo_rc_storage', 'STORAGE_DROPSHIP', 'Dropship Storage 0-30d',  NULL, 'STORAGE_DAYS', 0,  30,   'PER_CBM_DAY', 0.80, NULL, false, NOW(), NOW()),
  ('demo_rci_stg_2', 'demo_rc_storage', 'STORAGE_DROPSHIP', 'Dropship Storage 30d+',   NULL, 'STORAGE_DAYS', 30, NULL, 'PER_CBM_DAY', 1.20, NULL, false, NOW(), NOW()),
  ('demo_rci_stg_3', 'demo_rc_storage', 'STORAGE_FBA',      'FBA Storage 0-30d',       NULL, 'STORAGE_DAYS', 0,  30,   'PER_CBM_DAY', 0.60, NULL, false, NOW(), NOW()),
  ('demo_rci_stg_4', 'demo_rc_storage', 'STORAGE_FBA',      'FBA Storage 30d+',        NULL, 'STORAGE_DAYS', 30, NULL, 'PER_CBM_DAY', 1.00, NULL, false, NOW(), NOW())
ON CONFLICT ("id") DO UPDATE SET
  "unitPrice" = EXCLUDED."unitPrice",
  "updatedAt" = NOW();

-- 4) Synthetic postal-prefix zones for DemoExpress (covers Toronto M*, Ottawa K*, Montreal H*, Vancouver V*)
INSERT INTO "ShippingZone" ("id", "rateCardId", "origin", "destination", "zone", "createdAt")
VALUES
  ('demo_sz_m', 'demo_rc_shipping', '', 'M', 'ZONE-1', NOW()),
  ('demo_sz_l', 'demo_rc_shipping', '', 'L', 'ZONE-1', NOW()),
  ('demo_sz_k', 'demo_rc_shipping', '', 'K', 'ZONE-1', NOW()),
  ('demo_sz_h', 'demo_rc_shipping', '', 'H', 'ZONE-2', NOW()),
  ('demo_sz_v', 'demo_rc_shipping', '', 'V', 'ZONE-2', NOW()),
  ('demo_sz_t', 'demo_rc_shipping', '', 'T', 'ZONE-2', NOW())
ON CONFLICT ("rateCardId", "origin", "destination") DO UPDATE SET
  "zone" = EXCLUDED."zone";
