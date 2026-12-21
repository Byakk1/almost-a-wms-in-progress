# Changelog

All notable changes to **Cherry WMS** are documented in this file. This project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **PRD-301 (Prepaid Pricing Hold & Strict FX Guard):**
  - Added `ON_HOLD_PRICING` to `OutboundOrderStatus` and `OUTBOUND_TRANSITIONS` (formally verified via Z3 SMT).
  - Refactored `estimateOrderFreeze()` to fail closed on missing weight, missing required rate cards, quote-on-request items, or missing cross-currency FX rates (eliminating silent 0-cost bypass and 1:1 FX passthrough).
  - Added `POST /outbound-orders/:id/override-pricing-hold` (`SUPER_ADMIN` / `FINANCE` only) with audit trail and Outbound UI modal.
  - Added pre-ship deferred freight check when carrier was selected after allocation.
- **PRD-302 (Unpriced Billing Blocker & Finance Waiver Workflow):**
  - `UNPRICED` bill lines now force `isProvisional: true` and require either price resolution or explicit `UNPRICED_WAIVED` confirmation restricted to `SUPER_ADMIN` / `FINANCE`.
  - Added structured `unpricedDetails` output across `compute()`, `previewUnbilled()`, and `previewFinalize()`, wired to `BillDetailDrawer`.
- **PRD-303 (Container Devanning, Transit/Pickup Billing & Contract Terms):**
  - Added `arrivalType`, `palletCount`, and `cartonCount` on `ReceivingOrder` supporting `UNLOAD_20GP`, `UNLOAD_40HQ`, `UNLOAD_45HQ`, `UNLOAD_CONTAINER_PALLET`, `INBOUND_PALLET`, `INBOUND_CARTON`, and `CONTAINER_SKU_MIX` with backward-compatible fallback to weight-based `INBOUND_HANDLING`.
  - Wired `TransitOrder` (`TRANSIT_HANDLING`) and `PickupOrder` (`PICKUP_FEE`) into monthly `BillsService`.
  - Added `Customer.minMonthlyCharge` (auto `MIN_MONTHLY_SHORTFALL`), `Customer.freeStorageDays`, and `RateCard.peakSeasonMonths` / `peakMultiplier`.
- **PRD-304 (Metric/Imperial Dual Unit Billing Engine):**
  - Added `unitSystem` (`METRIC` | `IMPERIAL`) on `Warehouse` and `RateCard` (imperial defaults DIM divisor to `139`, metric to `5000`).
  - Added imperial billing units (`PER_LB`, `PER_OZ`, `PER_CUFT_DAY`, `PER_CUFT`) and dimension keys (`WEIGHT_LB`, `WEIGHT_OZ`, `VOLUME_CUFT`) with boundary-snapped conversions (`kgToLb`, `kgToOz`, `cmToInch`, `cbmToCuft`) across `dim-weight.ts`, `RateCardsService`, `BillsService`, and `OutboundOrdersService`.
- **PRD-305 (SQL Migration Ledger & Production Snapshot Alerting):**
  - Added `scripts/migrate-sql.mjs` backed by `_cherry_sql_migrations` (`filename`, `sha256`, `appliedAt`) for safe self-hosted upgrades across additive SQL scripts.
  - Enabled `SNAPSHOT_JOB=on` by default in `docker-compose.prod.yml`, added `storage.snapshot.audit` daily gap-check job with pinned urgent staff `Announcement` + `OPS_ALERT_WEBHOOK_URL` dispatch, Dashboard gap alert banner, and optional `db-backup` container profile.
- **PRD-306 (Semi-Managed Platform Labels, OpenERP 4 APIs & 24h/48h SLA):**
  - Treated `OrderLabel.source === 'PLATFORM_PROVIDED'` as freight/fuel/ODA-exempt in `OutboundOrdersService.estimateOrderFreeze()` and `BillsService` with optional `PLATFORM_LABEL_PRINT_FEE` (`EXTRA` rate card), plus strict pre-ship `trackingNo` match guard.
  - Added 4 OpenERP endpoints (`GET /open/erp/orders/:refOrId`, `POST /open/erp/orders/:refOrId/platform-label`, `POST /open/erp/receiving-orders`, `POST /open/erp/returns`) and `platformChannel` / `shipByDeadlineAt` SLA countdown & urgent filter.
- **PRD-307 (Empty Pick-Bin Replenishment, Putaway Strategies & Wave Automation):**
  - Added `Location.dedicatedCustomerId` / `dedicatedProductId` to close the empty pick-bin replenishment dead zone, atomic `STORAGE` `frozenQty` hard-reservation on replenishment tasks (`reservedInventoryId` / `reservedQty`), wave-release shortfall urgent replenishment (`URGENT_WAVE_SHORTFALL`), and 15-minute `replenishment.scan` scheduled job.
  - Added `PutawayRule.strategy` (`EMPTY_BY_ZONE` | `CONSOLIDATE_SAME_SKU_LOT` | `DIRECT_TO_PICK`), `WaveTemplate` CRUD + UI Drawer + 10-minute timezone-aware cron `wave.auto_dispatch`, and S7 Pack-by-SKU `Auto-Print Label` (Scan-SKU-to-Print).
- **PRD-308 (EN-First / ZH Bilingual UI & Commercial Invoices):**
  - Added `Customer.invoiceLocale` (`en-US` | `zh-CN`, default `en-US`) driving native English/Chinese PDF & XLSX commercial invoice exports with translated fee descriptions.
  - Cleaned leftover bare Chinese UI strings across frontend pages into `tr(en, zh)` and added CI guard Rule 25 (`frontend-pages-bilingual-i18n`) in `scripts/check-repo-policy.mjs`.
- **PRD-309 (Stock-Count Batch Approval, Practical SoD, Scoped Serials & PDA Offline Expansion):**
  - Replaced N+1 `StockCount` approval loop with single `groupBy`, batched zero-variance approvals and unfreezes, and enforced practical SoD on `StockCount` & `RateCard` approvals (blocking non-`SUPER_ADMIN` self-approval, auditing `SUPER_ADMIN` overrides with `sodOverride: true`).
  - Scoped `ProductSerial` uniqueness to `(customerId, productId, serialNo)` for multi-shipper isolation.
  - Extended PDA 2.0 IndexedDB Outbox with offline `RECEIVE` (dock receiving by `receivingNo` or ID) and `STOCK_COUNT` (`POST /stock-counts/:id/pda-blind-count`, strictly hiding book `snapshotQty` and disambiguating multi-batch bins).
- **PRD-310 (Multi-Account Auto Rate-Shopping Engine):**
  - Added `POST /carriers/orders/:id/auto-rate-shop` concurrently querying all active eligible `CarrierAccount`s (BYOA + Warehouse) plus local `COST` shipping `RateCard`s, automatically filtering out battery/hazmat air-prohibited and SLA-violating services, ranking by landed cost with estimated SELL/margin, and supporting 1-click `autoBuy`.
- **PRD-311 (Zero-Client Browser Hardware Workbench — WebSerial Scale & WebRTC Camera):**
  - Added browser-native WebSerial USB scale integration (`webSerialScale.ts`, supporting Toledo/Brecknell/Dymo/ASCII protocols with anti-cheat scale-weight locking) and WebRTC camera packing photo (WebP) / 10-second video clip (WebM) capture into S3 `EvidenceFile` (`PACK`), wired into both `PackPanel` and S7 `PackBySku` plus Customer Portal order packing evidence gallery.
- **PRD-312 (LMS Lite & Customer Real Contribution P&L):**
  - Added `Warehouse.hourlyLaborRate` (default `22.00`), `GET /finance-ops/customer-pnl` (`Revenue - Carrier Cost - Packaging Cost - Labor Cost - Claims`, highlighting loss-making customers), and `GET /finance-ops/lms-leaderboard` (operator UPH / LPH productivity leaderboard) with Finance UI tabs.
- **Open-Source Governance Kit:** Added `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CLA.md`, `CHANGELOG.md`, and GitHub Issue/PR templates.

## [0.2.0] - 2026-12-20
- Delivered Sprint 1–3 commercial 3PL roadmap: scoped SKU/bin uniques, FEFO lot capture, inventory DB CHECK & append-only ledger triggers, S3 evidence files, receiving discrepancies, Postgres `JobLock` scheduler, surcharge rules, and bin capacity reservations.
- Registered 31 live state machines in Z3 SMT formal verification CI.

## [0.1.0] - 2026-12-10
- Initial open-source release under `AGPL-3.0-only` with 15-minute Docker Compose quick start, multi-warehouse/multi-shipper RBAC, offline PWA PDA 2.0, Customer Portal, Shippo/EasyPost/Shopify adapters, carrier CSV reconciliation, and Zone Skipping simulator.
