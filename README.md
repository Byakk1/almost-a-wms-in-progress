# Cherry WMS

**Open-source Cross-Border 3PL & 1PL Warehouse Management System with an Auditable Inventory Ledger, Offline PWA PDA 2.0, Browser Hardware Workbench, and Multi-Tenant Customer Billing.**

[![License: AGPL-3.0-only](https://img.shields.io/badge/License-AGPL--3.0--only-blue.svg)](LICENSE)
[![Stack](https://img.shields.io/badge/Stack-NestJS%2011%20%7C%20React%2019%20%7C%20PostgreSQL%2016-122E8A.svg)](#architecture--api-documentation)
[![Formal Verification](https://img.shields.io/badge/Z3%20SMT-12%2F12%20Invariants%20%7C%2033%20State%20Machines-E6397C.svg)](docs/architecture/state-machines.md)
[![OpenAPI 3.0](https://img.shields.io/badge/OpenAPI%203.0-488%20Paths-16A34A.svg)](docs/api/openapi.yaml)

Cherry WMS runs both **multi-shipper cross-border 3PL fulfillment centers** (dual `SELL`/`COST` rate cards, prepaid wallet holds, daily storage snapshots, carrier bill clawback, and real customer P&L) and **lean self-operated 1PL warehouses** (progressive module switches that hide billing/FBA complexity with zero data loss).

---

## Visual Tour

### Dual-Theme Operations Dashboard (V4.6)

Live KPI hover scrubbing, magnetic 7/30-day throughput combo chart with mode-aware Top-4 breakdown (by shipper in 3PL, by carrier in 1PL), click-to-pin date cross-filtering, interactive 4×10 bin occupancy waffle grid, and keyboard-navigable (`↑`/`↓`/`Enter`/`Esc`) order preview.

| Light Mode (Deep Navy) | Dark Mode (Cherry Pink) |
|---|---|
| ![Cherry WMS Dashboard Light Mode](docs/assets/screenshots/dashboard-light.png) | ![Cherry WMS Dashboard Dark Mode](docs/assets/screenshots/dashboard-dark.png) |

### Floor Hardware Workbench & 3PL Customer P&L

| S7 Pack-by-SKU Station (WebSerial Scale + WebRTC Camera) | 3PL Customer Real Contribution P&L |
|---|---|
| ![Cherry WMS Pack by SKU Hardware Workbench](docs/assets/screenshots/fulfillment-packing.png) | ![Cherry WMS 3PL Customer Contribution P&L](docs/assets/screenshots/billing-pnl.png) |

---

## 3PL Full Suite vs. Lean 1PL Mode

New deployments present a first-login setup card (and an admin switchboard at **Settings → Feature Modules**) backed by three database-persisted module toggles (`billing`, `fbaTransit`, `returnsVas`):

| Mode | Active Modules | Best For |
|---|---|---|
| **Cross-Border 3PL (Default)** | Core WMS + **3PL Billing** + **FBA / Transit** + **Returns / VAS** | Overseas fulfillment warehouses managing multiple shipper clients, rate cards, prepaid wallets, and monthly billing. |
| **Self-Operated 1PL** | Core WMS + **Returns / VAS** (`billing` & `fbaTransit` off) | D2C brands and single-owner warehouses wanting zero rate-card setup: automatically creates & binds an internal `SELF` owner, skips prepaid holds and storage billing jobs, and keeps all historical records read-only if toggled later. |

Modules can only be disabled when zero in-flight documents exist in that domain, enforced server-side by `@RequireModule(...)`.

---

## Production Self-Hosting in 3 Commands (NAS / Single VPS)

> **Prerequisites**: Docker Engine + Docker Compose v2, Node.js 20+ (for the zero-dependency setup & upgrade scripts), 2 vCPU / 4 GB RAM recommended.

```bash
git clone https://github.com/Byakk1/almost-a-wms-in-progress.git cherry-wms
cd cherry-wms

# 1. Generate chmod-600 .env with random 256-bit JWT/AES keys, DB password,
#    one-time initial SUPER_ADMIN password, and SKIP_SEED=true (clean production DB)
node scripts/init-env.mjs --admin-email ops@yourwarehouse.com --timezone America/Toronto

# 2. Launch bundled PostgreSQL 16, clean DB init, backend, frontend & daily pg_dump backups
#    (Pulls prebuilt multi-arch linux/amd64 + linux/arm64 GHCR images; add --build to compile from source)
docker compose -f docker-compose.selfhost.yml --profile backup up -d

# 3. Future upgrades: auto pre-upgrade pg_dump + TOC/SHA-256 check + pull + SQL migrations + health probe
git pull --ff-only && node scripts/safe-upgrade.mjs upgrade
```

If an upgrade ever fails, roll back to the exact verified pre-upgrade database state in one command:

```bash
node scripts/safe-upgrade.mjs rollback --backup backups/upgrades/pre-upgrade-YYYYMMDD-HHMMSS.dump --yes
```

Full NAS / VPS reverse-proxy recipes (Caddy, Cloudflare Tunnel, Synology DSM): **[docs/runbooks/self-hosting-nas-vps.md](docs/runbooks/self-hosting-nas-vps.md)**.

---

## Local 15-Minute Evaluation (With Demo Data)

Want to click through pre-seeded warehouses (`WH-CA-TOR`..`WH-NZ-AKL`), sample customers (`CUST001`, `CUST002`), bins (`A-01-01`..`B-01-02`), and synthetic demo rate cards on `localhost`?

```bash
docker compose up --build
```

Open **`http://localhost:8080`** (Swagger UI at `http://127.0.0.1:3001/api/docs`):

| Field | Value |
|---|---|
| URL | `http://localhost:8080` |
| Email | `admin@cherry-wms.local` |
| Password | `CherryDemo123!` |

> **Security notice**: The defaults in `docker-compose.yml` are strictly for loopback evaluation on `127.0.0.1`. For any persistent or internet-facing installation, use `docker-compose.selfhost.yml` (bundled Postgres) or `docker-compose.prod.yml` (external managed Postgres — see [docs/runbooks/cloud-deploy.md](docs/runbooks/cloud-deploy.md)).

### Day-1 Go-Live Walkthrough

1. **Onboarding Toolkit**: Bulk-import real bins via **Locations CSV** (with Dry-Run preview & downloadable error CSV), load initial stock via **Opening Stock CSV** (idempotent `INBOUND` ledger postings), and print ISO-15417 **Code128B** bin/SKU labels (ZPL / 4×6 / A4 PDF) or the 2-page Demo Test Barcode Sheet.
2. **Inbound → Putaway**: Create an ASN receiving order (supporting container devanning `20GP`/`40HQ`/`45HQ`, over-receipt quarantine, and discrepancy claims) → put away using zone/consolidate/direct-to-pick strategies.
3. **Outbound → Hardware Pack → Ship**: Create or ingest an order → FIFO/FEFO `FOR UPDATE` allocation → Wave / Offline PWA PDA 2.0 picking → S7 Pack-by-SKU with WebSerial USB scale weight-lock, WebRTC photo/video evidence, and Auto-Print → Ship (automatic tracking pushback to Shopify/WooCommerce).
4. **3PL Billing & P&L** *(3PL mode)*: Generate monthly bills in **Finance → Generate Bills** (Metric or Imperial `lb`/`oz`/`cuft`, tiered handling, freight, fuel/ODA surcharges, daily storage & LPN pallet rent, regional tax, EN/ZH commercial PDF & XLSX invoices) → reconcile carrier CSV invoices & inspect **Customer Real Contribution P&L**.

---

## Core Capabilities

- **Immutable Multi-Warehouse Inventory Ledger**: Warehouse-scoped RBAC across 6 roles, scoped `(customerId, sku)` / `(warehouseId, code)` / `(customerId, productId, serialNo)` uniqueness, `FOR UPDATE` concurrent allocation guards, PostgreSQL `CHECK` constraints, append-only `InventoryTransaction` triggers, and **33 Z3-verified state machines**.
- **Full Fulfillment, Reverse Flow & VAS**: ASN receiving & discrepancies, directed putaway, empty pick-bin replenishment with atomic `frozenQty` reservation, scheduled timezone-aware wave templates, order interception (with best-effort carrier label void), RMA returns with damage photo evidence, FBA LPN pallets/cartons, and VAS work orders (relabel, kit, refurbish).
- **Offline PWA PDA 2.0 & Zero-Client Hardware Workbench**: IndexedDB wave cache & `Idempotency-Key` FIFO outbox supporting **offline wave picking, dock receiving, and blind cycle counts** (hiding book qty); browser-native **WebSerial USB scales** (Toledo/Brecknell/Dymo/ASCII + anti-cheat weight lock) and **WebRTC camera** packing photo/10s WebM evidence capture into S3/local storage.
- **Storefront, ERP & Carrier Connectivity**:
  - **Shopify & WooCommerce**: Bi-directional order persistence with cursor-safe incremental polling, HMAC-SHA256 inbound webhooks, 1:N bundle SKU explosion (`ChannelSkuMapping`), warehouse-isolated inventory push, and automatic fulfillment tracking push on ship.
  - **OpenERP Gateway & Connector SDK**: Tenant-scoped `ck_cust_*` OpenAPI endpoints (`/api/v1/open/erp/*`, semi-managed platform labels) plus extensible `@cherry-wms/connector-sdk` (`packages/connector-sdk`) shipping 8 built-in adapters (**Channels:** Amazon SP-API, TikTok Shop, Temu, WooCommerce; **Carriers:** UniUni, GoFo, Australia Post, Royal Mail) — all 8 SDK adapters are currently **Sandbox-Verified / Experimental** (`liveCredentialVerified: false`; Shopify, Shippo, and EasyPost are native backend adapters in `wms-backend/src/`).
  - **Carriers**: Live **Shippo** & **EasyPost** adapters (AES-256-GCM encrypted tokens), **Multi-Account Auto Rate-Shopping** (hazmat/SLA filtering & margin ranking), BYOA freight exemption, **EasyPost signed tracking webhook** (replay window + deterministic dedup + terminal-state guard + `SHIPPED → SIGNED`), and **Multi-Node Zone Skipping Simulator**.
- **Rate-Card-Driven 3PL Billing & Finance**: Dual `SELL`/`COST` rate cards, Metric & Imperial (`PER_LB`, `PER_OZ`, `PER_CUFT_DAY`) billing, prepaid wallet & strict pricing hold gates (`ON_HOLD_FUNDS`, `ON_HOLD_PRICING`), unpriced blocker & Finance-only waiver, daily storage snapshots with gap alerting, carrier CSV bill clawback reconciliation, **Customer Contribution P&L**, **LMS Lite** UPH/LPH leaderboard, and self-service **Customer Portal**.

---

## Architecture & API Documentation

| Resource | Description |
|---|---|
| [Architecture & 33 State Machines](docs/architecture/state-machines.md) | Code-generated Order-Inventory-Billing Mermaid flowchart and all 33 Z3-verified `stateDiagram-v2` diagrams (CI drift-checked). |
| [OpenAPI 3.0 Spec (JSON)](docs/api/openapi.json) / [YAML](docs/api/openapi.yaml) | Static OpenAPI 3.0 export covering all 488 live API paths (CI drift-checked). |
| [NAS / Single-VPS Self-Hosting Guide](docs/runbooks/self-hosting-nas-vps.md) | 5-minute production setup, Caddy / Cloudflare Tunnel / Synology reverse proxy, and verified upgrade/rollback runbook. |
| [Cloud Deployment Guide](docs/runbooks/cloud-deploy.md) | External managed PostgreSQL deployment using `docker-compose.prod.yml`. |
| [Backup & Restore Runbook](docs/runbooks/backup-and-restore.md) | Logical `pg_dump` / `pg_restore`, TOC validation, and storage snapshot gap monitoring. |
| [Warehouse Floor SOP](docs/operations/pilot-sop-and-ownership.md) | Role ownership and floor operating procedures template. |

---

## Local Development (Without Docker)

```bash
# 1. Configure backend environment (or generate via: node scripts/init-env.mjs --out wms-backend/.env --db-host 127.0.0.1)
cp wms-backend/.env.example wms-backend/.env

# 2. Install backend dependencies and generate Prisma client
cd wms-backend && npm install && npx prisma generate

# 3. Bootstrap an empty PostgreSQL database (pass --skip-seed for clean prod, or --with-demo for sample data)
cd ..
node scripts/bootstrap-clean-db.mjs --url "$DATABASE_URL" --allow-prod --with-demo

# 4. Run backend (http://127.0.0.1:3001/api/v1) and frontend (http://127.0.0.1:5173)
cd wms-backend && npm run start:dev
cd wms-frontend && npm install && npm run dev
```

---

## Who This Is For / Scope Boundaries

**Good fit**
- Cross-border / overseas 3PL warehouses needing multi-shipper inventory control, rate-card billing, carrier reconciliation, and customer P&L in one auditable self-hosted stack.
- Self-operated 1PL e-commerce warehouses (Shopify / WooCommerce) wanting a clean, zero-subscription NAS/VPS WMS with offline PWA PDA, USB scale, and packing camera support.
- Engineering teams seeking a strictly typed TypeScript/NestJS/PostgreSQL codebase with formal Z3 invariants, additive SQL migration ledger, and real-Postgres CI concurrency tests.

**Out of scope**
- Physical PLC / sorter / AGV fleet control (WCS is exposed as an abstract `EquipmentTask` state machine for external integration).
- Native Android/iOS RF scanner binaries (floor scanning is delivered as an offline-capable PWA in mobile/desktop browsers).
- Pre-negotiated carrier discount accounts or turnkey marketplace partner certifications (operators supply their own Shippo/EasyPost/Shopify/WooCommerce API credentials).

---

## Verification & Quality Gates

Every push to `main` is verified in GitHub Actions (`.github/workflows/ci.yml`):

```bash
node scripts/check-repo-policy.mjs                          # 28/28 architecture, RBAC, i18n & security guards
node scripts/gen-state-machines-doc.mjs --check             # 33/33 state machine Mermaid doc sync guard
python scripts/formal-verify-invariants.py                  # 12/12 Z3 SMT mathematical invariant proofs
node packages/connector-sdk/scripts/sync-to-backend.mjs --check # Connector SDK <-> backend mirror SHA-256 sync guard
cd wms-backend && npm run docs:openapi:check                # 488-path OpenAPI 3.0 JSON/YAML sync guard
cd wms-backend && npx tsc --noEmit && npm test              # 59 unit & regression suites (368 tests) + fast-check PBT
cd wms-backend && npm run test:integration                  # Real PostgreSQL concurrency & billing ledger suite
cd wms-frontend && npm run lint && npm test && npm run build # ESLint, Vitest & React 19 + Vite 7 bundle check
```

## Contributing & License

- Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and [SECURITY.md](SECURITY.md).
- Licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** — see [LICENSE](LICENSE).
