# Cherry WMS

**Open-source Cross-Border 3PL Warehouse Management System with Multi-Tenant Customer Billing.**

Cherry WMS is built for overseas fulfillment warehouses and third-party logistics (3PL) operators that manage multiple shipper clients, multi-warehouse inventory, end-to-end fulfillment, and rate-card-driven monthly billing (`wms-backend`: NestJS 11 + Prisma 7 + PostgreSQL; `wms-frontend`: React 19 + Vite 7 + Ant Design 5 + Tailwind 4).

---

## Why Cherry WMS?

Most open-source WMS projects stop at single-tenant stock tracking. Cherry WMS focuses on the **3PL operating loop**:

- **Multi-Warehouse & Multi-Tenant (Shipper) Isolation**: Warehouse-scoped RBAC, tenant-isolated `ck_cust_*` OpenAPI keys & Outbox webhooks, immutable inventory transaction ledger, FIFO allocation with `FOR UPDATE` concurrency guards, and a self-service customer portal (orders, VAS requests, billing, payment notices).
- **Full Fulfillment + Reverse Flow + VAS**: Receiving (with flexible over-receipt quarantine & auto-shortage claims) → Putaway → Wave / Offline PWA PDA 2.0 Picking (`IndexedDB` wave bundle cache, `Idempotency-Key` in-flight lock & FIFO outbox replay) → Multi-Parcel Packing → Order Interception (with best-effort carrier label void) → VAS Work Orders (FNSKU relabel, RMA refurbish, Kitting preserving `inboundDate` & `storageType`) → FBA LPN Pallets/Cartons (182.9 cm height check & daily rent snapshots) → RMA Returns with damaged photo evidence.
- **Carrier & ERP Connectivity**: `CarrierAdapter` v2 with live REST adapters for **Shippo** & **EasyPost** (rate shopping, ZPL/PDF label purchase, BYOA freight exemption, void on intercept, AES-256-GCM encrypted tokens), standard Open ERP Gateway (`/api/v1/open/erp/*` + 1:N `ChannelSkuMapping` bundle explosion), and **Shopify** HMAC webhook ingest + automatic fulfillment tracking push on ship.
- **Rate-Card-Driven 3PL Billing, Cost Reconciliation & Zone Skipping**: Tiered inbound/outbound handling (with `PER_KG`/`PER_ITEM` scaling & extra-pick), configurable DIM weight divisor & exemption ratio, `SELL`/`COST` dual-role rate cards, prepaid wallet hold gate (`ON_HOLD_FUNDS`), daily storage & LPN pallet snapshots, regional tax rules (CA GST/HST, AU/NZ GST, export 0%), **Carrier CSV Bill Auto-Reconciliation & Clawback Engine** (`/finance/carrier-reconcile`), and **Multi-Node Zone Skipping Simulator** (`/logistics/zone-simulator`).

---

## 15-Minute Quick Start (Docker Compose)

> **Prerequisites**: Docker Engine & Docker Compose v2.

```bash
git clone https://github.com/Byakk1/almost-a-wms-in-progress.git cherry-wms
cd cherry-wms
docker compose up --build
```

What this single command does automatically:
1. Starts PostgreSQL 16 (`postgres`).
2. Initializes the schema, baseline dictionaries, sample multi-region warehouses (`WH-CA-TOR`, `WH-CA-VAN`, `WH-AU-MEL`, `WH-AU-SYD`, `WH-NZ-AKL`), sample customers (`CUST001`, `CUST002`), SKUs (`SKU-ALPHA-001`, `SKU-BETA-001`), sample bins (`A-01-01`..`B-01-02`), and synthetic demo rate cards (`DemoExpress` + standard fulfillment/storage cards).
3. Starts the NestJS API on `http://127.0.0.1:3001/api/v1` (Swagger at `http://127.0.0.1:3001/api/docs`) and the React web app on **`http://localhost:8080`**.

### Local Demo Login

| Field | Value |
|---|---|
| URL | `http://localhost:8080` |
| Email | `admin@cherry-wms.local` |
| Password | `CherryDemo123!` |

> **Security notice**: The default credentials and JWT secrets in `docker-compose.yml` are strictly for local evaluation on `127.0.0.1`. For production NAS / single-VPS self-hosting (with auto-generated 256-bit secrets, `SKIP_SEED=true` clean database, and one-command safe upgrades/rollback), use `docker-compose.selfhost.yml` and see [docs/runbooks/self-hosting-nas-vps.md](docs/runbooks/self-hosting-nas-vps.md). For external managed PostgreSQL, see `docker-compose.prod.yml` and [docs/runbooks/cloud-deploy.md](docs/runbooks/cloud-deploy.md).

---

## End-to-End Walkthrough (Receiving → Putaway → Outbound → Billing)

Once logged in on `http://localhost:8080`, you can verify the complete 3PL cycle in ~5 minutes using the pre-seeded demo data:

1. **Receiving**: Go to **Inbound & Stock → Receiving Orders** → create a receipt for warehouse `WH-CA-TOR`, customer `CUST001`, SKU `SKU-ALPHA-001`, qty `10` → scan/receive all 10 units and complete receiving.
2. **Putaway**: Go to **Inbound & Stock → Putaway Orders** → put away the generated task to recommended bin `A-01-01` (or scan the task number in **Workspace → PDA Scan Center**). Verify stock appears in **Inventory Stock** and **Stock Ledger**.
3. **Outbound Fulfillment**: Go to **Customers & Orders → Order Center** → create an outbound order for `WH-CA-TOR`, `CUST001`, SKU `SKU-ALPHA-001`, qty `2`, destination postcode `M5V 1E3`, carrier `DemoExpress`, tracking no `DEMO-TRK-001` → **Allocate** → **Start Picking / Pick / Complete Picking** → **Start Packing / Pack / Complete Packing** (enter actual weight e.g. `0.8` kg) → **Ship**.
4. **3PL Billing**: Go to **Finance → Generate Bills** → select customer `CUST001` and the current month (`YYYY-MM`) → generate the bill. You will see itemized **Inbound Handling**, **Outbound Handling**, **DemoExpress Freight**, and **Tax** calculated from the synthetic demo rate cards.

---

## Local Development (Without Docker)

```bash
# 1. Copy environment template and configure DATABASE_URL, JWT_SECRET, JWT_REFRESH_SECRET,
#    CREDENTIALS_ENCRYPTION_KEY (required for live Shippo/EasyPost/Shopify credentials),
#    BOOTSTRAP_ADMIN_EMAIL, and BOOTSTRAP_ADMIN_PASSWORD
cp wms-backend/.env.example wms-backend/.env

# 2. Install dependencies and generate Prisma client
cd wms-backend && npm install && npx prisma generate

# 3. Bootstrap an empty PostgreSQL database (add --with-demo for sample bins & demo rate cards)
cd ..
node scripts/bootstrap-clean-db.mjs --url "$DATABASE_URL" --allow-prod --with-demo

# 4. Run backend (http://127.0.0.1:3001/api/v1)
cd wms-backend && npm run start:dev

# 5. Run frontend (http://127.0.0.1:5173)
cd wms-frontend && npm install && npm run dev
```

---

## Who This Is For / Not For

**Good fit**
- Small-to-midsize cross-border / overseas 3PL warehouses needing multi-shipper inventory + monthly billing in one self-hosted stack.
- Engineering teams looking for an auditable TypeScript/NestJS/PostgreSQL WMS codebase with explicit state machines and inventory-ledger invariants.

**Not a good fit (or out of scope)**
- Hardware-coupled floor automation out of the box (USB/WebSerial scales, DWS dimensioning machines, real PLC/AGV fleets, CCTV packing video capture, or native Android RF APKs).
- Turnkey marketplace/ERP partner certifications or pre-negotiated carrier discount accounts (Shippo, EasyPost, and Shopify REST adapters are bundled, but operators supply their own API keys, merchant tokens, and carrier contracts).

## Known Limitations

- **Schema evolution uses additive idempotent SQL** (`wms-backend/prisma/sql/`) rather than `prisma migrate dev` to protect self-hosted PostgreSQL deployments without managed PITR. Always run `scripts/bootstrap-clean-db.mjs` for clean installs, or replay `p0_1_*.sql` through `p2_2_*.sql` when upgrading existing databases.
- **Storage billing** relies on daily snapshots (`scripts/take-storage-snapshot.ts` via cron/Task Scheduler, or `SNAPSHOT_JOB=on` in single-instance mode) for both piece-level `Inventory` and FBA `LpnContainer` pallets/cartons.
- **Offline PWA PDA 2.0** currently covers wave-based picking offline replay (`IndexedDB` + `Idempotency-Key`); receiving, blind cycle count, and return QC remain online flows.
- **External carrier/ERP sandboxes**: Shippo/EasyPost REST adapters and Shopify HMAC webhook/fulfillment sync are production-structured but require your own live/sandbox credentials (`CREDENTIALS_ENCRYPTION_KEY` must be ≥ 32 chars).
- **WCS / Enterprise Licensing**: WCS remains an abstract `EquipmentTask` table; the repository ships under **AGPL-3.0-only** without commercial plugins or CLA dual-licensing.

---

## Verification & Quality Gates

```bash
node scripts/check-repo-policy.mjs          # Architecture, security, RBAC & public-repo hygiene guards
cd wms-backend && npx tsc --noEmit && npm test
cd wms-frontend && npm run build
```

## Operational Docs

- NAS / Single-VPS self-hosting & safe upgrades: [docs/runbooks/self-hosting-nas-vps.md](docs/runbooks/self-hosting-nas-vps.md)
- Cloud deployment guide (external PostgreSQL): [docs/runbooks/cloud-deploy.md](docs/runbooks/cloud-deploy.md)
- Database backup & restore runbook: [docs/runbooks/backup-and-restore.md](docs/runbooks/backup-and-restore.md)
- Warehouse floor SOP template: [docs/operations/pilot-sop-and-ownership.md](docs/operations/pilot-sop-and-ownership.md)

## License

Licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0-only)** — see [LICENSE](LICENSE).
