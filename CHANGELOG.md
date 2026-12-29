# Changelog

All notable changes to **Cherry WMS** are documented in this file. This project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.0] - 2026-12-23

First production-ready open-source release of **Cherry WMS** covering both **Cross-Border 3PL** and **Self-Operated 1PL** warehouse operations, verified by 12 Z3 SMT formal invariants, 28 repository policy rules, 59 Jest unit/PBT suites (368 tests), and real PostgreSQL concurrency integration CI.

### Added
- **Progressive 3PL / 1PL Feature Switches (Milestone A.1):**
  - Added database-persisted `SystemModuleConfig` with 3 module toggles (`billing`, `fbaTransit`, `returnsVas`), zero-row Approach A full-feature default, and `@RequireModule(...)` write guards across 19 controllers.
  - Added first-login 2-choice setup card (**Cross-Border 3PL Full** vs. **Self-Operated 1PL Minimal**) and `/settings/modules` switchboard with 16 in-flight document blockers, automatic `SELF` internal owner binding, and `409 Conflict` delete/deactivate protection.
- **Day-1 Onboarding Toolkit (Milestone A.2):**
  - Added Locations CSV bulk import (dry-run preview, formula neutralization, partial-column conditional UPSERT, downloadable error CSV) and Opening Stock CSV bulk import (`Idempotency-Key` + `409` duplicate batch guard posting directly to the immutable `INBOUND` ledger).
  - Added ISO-15417 Code128B vector barcode label generator (ZPL / 4×6 PDF / A4 PDF) and live 2-page Demo Test Barcode Sheet PDF.
- **V4.6 High-Interaction Dual-Theme Dashboard:**
  - Upgraded the Dashboard to live KPI hover scrubbing, magnetic Bar+Line throughput chart with mode-aware Top-4 breakdown (shippers in 3PL, carriers in 1PL), click-to-pin date cross-filtering, interactive 4×10 bin utilization waffle grid, and keyboard-navigable (`↑`/`↓`/`Enter`/`Esc`) lazy order preview while strictly preserving Cherry WMS dual-theme tokens (Light Deep Navy `#122E8A` / Dark Cherry Pink `#E6397C`).
- **Bi-Directional Storefront & Signed Carrier Webhooks (Milestone B.1):**
  - Implemented true idempotent order persistence for WooCommerce (`syncSdkChannelOrders`) with cursor-safety (`lastOrderSyncAt` advances only when `failedCount === 0`), HMAC-SHA256 inbound webhook (`POST /api/v1/connectors/woocommerce/webhooks/orders`), warehouse-isolated inventory pushback, and automatic tracking pushback on ship for both Shopify & WooCommerce.
  - Implemented signed EasyPost tracking webhook (`POST /api/v1/connectors/easypost/webhooks/tracking`) and admin replay (`POST /api/v1/carriers/webhooks/easypost/replay`) with constant-time HMAC, mandatory ±15-minute timestamp window, deterministic SHA-256 fallback deduplication, `SIGNED`/`CANCELLED` terminal-state protection, and `SHIPPED → SIGNED` transition enforcement.
- **NAS / Single-VPS Zero-Anxiety Self-Hosting (Milestone B.2):**
  - Added `SKIP_SEED=true` / `--skip-seed` clean production bootstrap mode to `scripts/bootstrap-clean-db.mjs`.
  - Added zero-dependency `scripts/init-env.mjs` generating `0600` `.env` files with 256-bit random `JWT_SECRET`, `JWT_REFRESH_SECRET`, `CREDENTIALS_ENCRYPTION_KEY`, DB password, and forced-change initial admin password without overwriting existing deployments.
  - Added `scripts/safe-upgrade.mjs` providing streaming pre-upgrade `pg_dump`, TOC + SHA-256 verification, additive SQL migration execution, live health probe, password-redacted errors, and verified one-command `--exit-on-error` rollback (`rollback --backup ... --yes`).
  - Added production-hardened `docker-compose.selfhost.yml` (bundled Postgres 16, fail-fast required secrets, persistent export & evidence volumes, `--profile backup` daily verified dumps) and `docs/runbooks/self-hosting-nas-vps.md`.
- **Open-Source Public Launch Documentation & CI Drift Guards (Milestone C):**
  - Added code-generated `docs/architecture/state-machines.md` (`scripts/gen-state-machines-doc.mjs`) covering the Order-Inventory-Billing architecture and all 33 Z3-verified state machines with CI `--check` drift guard.
  - Added offline static OpenAPI 3.0 exporter (`wms-backend/scripts/export-openapi.ts`) producing deterministic `docs/api/openapi.json` and `docs/api/openapi.yaml` (488 API paths) with CI `--check` drift guard.
  - Overhauled `README.md` with real Light/Dark V4.6 Dashboard, S7 Hardware Packing Workbench, and 3PL Customer P&L screenshots, plus `docs/releases/v1.0.0.md` release notes.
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
- **PRD-313 (Real PostgreSQL CI Integration, Connector SDK & Facade Decomposition):**
  - Added real PostgreSQL `pg-integration` CI job testing schema parity, concurrent `allocate()` anti-oversell locks, and prepaid wallet balance conservation.
  - Extracted `@cherry-wms/connector-sdk` (`packages/connector-sdk`) with SSRF-hardened streaming HTTP client (`redirect: 'manual'`, private IPv4/IPv6 blocking, response byte caps) and 8 built-in adapters — **Channels:** Amazon SP-API, TikTok Shop, Temu, WooCommerce; **Carriers:** UniUni, GoFo, Australia Post, Royal Mail — all explicitly badged **Sandbox-Verified / Experimental** (`liveCredentialVerified: false`). *(Shopify, Shippo, and EasyPost are native backend adapters in `wms-backend/src/`.)*
- **Open-Source Governance Kit:** Added `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CLA.md`, `CHANGELOG.md`, and GitHub Issue/PR templates.

## [0.2.0] - 2026-12-20
- Delivered Sprint 1–3 commercial 3PL roadmap: scoped SKU/bin uniques, FEFO lot capture, inventory DB CHECK & append-only ledger triggers, S3 evidence files, receiving discrepancies, Postgres `JobLock` scheduler, surcharge rules, and bin capacity reservations.
- Registered 31 live state machines in Z3 SMT formal verification CI.

## [0.1.0] - 2026-12-10
- Initial open-source release under `AGPL-3.0-only` with 15-minute Docker Compose quick start, multi-warehouse/multi-shipper RBAC, offline PWA PDA 2.0, Customer Portal, Shippo/EasyPost/Shopify adapters, carrier CSV reconciliation, and Zone Skipping simulator.
