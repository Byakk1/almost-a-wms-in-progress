# Self-Hosting Cherry WMS on a NAS or Single VPS

This guide gets a **production-hardened, clean-database** Cherry WMS instance running on a Synology / TrueNAS / Unraid NAS or any Linux VPS (2 vCPU, 2–4 GB RAM) in ~5 minutes — with zero hardcoded secrets, zero sample/demo clutter (`SKIP_SEED=true`), automated daily backups, and one-command upgrade & rollback.

---

## Prerequisites

- Docker Engine + Docker Compose v2 (`docker compose version`)
- Node.js 20+ on the host (only needed to run the zero-dependency helper scripts `scripts/init-env.mjs` and `scripts/safe-upgrade.mjs`)
- Recommended sizing: **2 vCPU / 4 GB RAM / 20+ GB SSD**

---

## 1. Clone & Generate Strong Secrets (60 seconds)

```bash
git clone https://github.com/Byakk1/almost-a-wms-in-progress.git cherry-wms
cd cherry-wms

# Generates .env (chmod 600) with random 256-bit JWT/AES keys, DB password,
# one-time initial SUPER_ADMIN password, and SKIP_SEED=true (clean production DB).
node scripts/init-env.mjs \
  --admin-email ops@yourwarehouse.com \
  --timezone America/Toronto \
  --port 8080 \
  --cors-origin https://wms.yourwarehouse.com
```

> **NAS on trusted LAN without a reverse proxy?** Pass `--bind-host 0.0.0.0` (only on a private LAN/VPN, never directly exposed to the public internet without HTTPS).
>
> **Critical backup rule**: Immediately copy `CREDENTIALS_ENCRYPTION_KEY` from `.env` into your password manager. Losing this key prevents decrypting saved carrier (Shippo / EasyPost) and store (Shopify / WooCommerce) credentials after a restore.

`scripts/init-env.mjs` **refuses to overwrite an existing `.env`** unless you explicitly pass `--force`, protecting you from accidental secret rotation.

---

## 2. Launch the Production Stack (Prebuilt Multi-Arch `amd64` + `arm64`)

Prebuilt images are published to GitHub Container Registry (`ghcr.io/byakk1/cherry-wms-{backend,frontend,bootstrap}`) for both **`linux/amd64`** and **`linux/arm64`**, so a 2 GB RAM NAS or VPS starts in ~15 seconds with zero local compilation:

```bash
# Includes PostgreSQL 16, clean DB init (SKIP_SEED=true), backend, frontend,
# and the automated daily pg_dump + SHA-256 backup sidecar (--profile backup).
docker compose -f docker-compose.selfhost.yml --profile backup up -d
```

> **Pinning a version or building from local source?**
> - Pin a specific release in `.env`: `CHERRY_WMS_TAG=1.0.0` (or pass `--image-tag 1.0.0` to `init-env.mjs`).
> - To compile locally from source instead of pulling GHCR images, append `--build` (`up -d --build`).

Verify containers are healthy:

```bash
docker compose -f docker-compose.selfhost.yml ps
curl -fsS "http://127.0.0.1:8080/api/v1/health/live"
curl -fsS "http://127.0.0.1:8080/api/v1/health/ready"
```

Sign in at `http://127.0.0.1:8080` (or your HTTPS domain) with `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` from `.env`. On first login:
1. You will be prompted to change the initial password (`BOOTSTRAP_ADMIN_MUST_CHANGE_PASSWORD=true`).
2. The first-run setup card lets you pick **Cross-Border 3PL (Full Suite)** or **Self-Operated 1PL Warehouse** (automatically hides billing/FBA modules and binds an internal `SELF` owner).
3. Use **Day-1 Onboarding** (`Locations` & `Opening Stock` CSV bulk imports + printable Code128B bin labels) to load your real warehouse in minutes.

---

## 3. HTTPS & Remote Access Recipes

`docker-compose.selfhost.yml` binds the web app to `127.0.0.1:8080` by default so your edge proxy handles TLS cleanly.

### Option A: Caddy (3-line automatic Let's Encrypt HTTPS on a VPS)

```caddyfile
wms.yourwarehouse.com {
    reverse_proxy 127.0.0.1:8080
}
```

### Option B: Cloudflare Tunnel (Best for Warehouse / Home NAS behind CGNAT)

No router port forwarding required:
1. Create a Tunnel in Cloudflare Zero Trust and run `cloudflared` on your NAS.
2. Point your public hostname (e.g. `wms.yourwarehouse.com`) to service `http://127.0.0.1:8080` (or `http://frontend:80` on the same Docker network).
3. Set `EXTRA_CORS_ORIGINS=https://wms.yourwarehouse.com` in `.env` and restart `backend`.

### Option C: Synology DSM Reverse Proxy

Control Panel → Login Portal → Advanced → Reverse Proxy → Create:
- **Source**: `HTTPS`, hostname `wms.yourwarehouse.com`, port `443`
- **Destination**: `HTTP`, hostname `127.0.0.1`, port `8080`

---

## 4. Zero-Anxiety Upgrades & One-Command Rollback

Never upgrade blindly. Always use `scripts/safe-upgrade.mjs`:

```bash
git pull --ff-only

# Preview planned steps without touching DB, containers, or volumes:
node scripts/safe-upgrade.mjs upgrade --dry-run

# Optional standalone verified backup (DB + 12-table TOC + SHA-256 + manifest + evidence tar):
node scripts/safe-upgrade.mjs backup --dry-run --include-evidence
node scripts/safe-upgrade.mjs backup --include-evidence

# Run verified upgrade (pulls prebuilt GHCR images by default; pass --build to compile locally):
#   1) Records pre-upgrade Docker image IDs/digests in <dump>.manifest.json
#   2) Creates custom-format pg_dump in ./backups/upgrades/
#   3) Verifies 12 core tables in TOC + writes & verifies .sha256 sidecar
#   4) Pulls updated GHCR images (or builds locally with --build)
#   5) Applies pending idempotent SQL migrations (scripts/migrate-sql.mjs up)
#   6) Rolls out backend + frontend & probes health endpoint
node scripts/safe-upgrade.mjs upgrade
```

### Rolling Back to a Verified Backup (DB + Container Images)

If anything goes wrong after an upgrade, drill first with `--dry-run`, then restore both the exact pre-upgrade database dump AND recorded pre-upgrade container images in one command (persistent volumes are never removed):

```bash
# Optional standalone integrity check (verifies dump + evidence archive if present in manifest):
node scripts/safe-upgrade.mjs verify-backup \
  --backup backups/upgrades/pre-upgrade-YYYYMMDD-HHMMSS.dump

# Safe non-destructive rollback drill (verifies SHA-256 and prints DB + image rollback plan):
node scripts/safe-upgrade.mjs rollback \
  --backup backups/upgrades/pre-upgrade-YYYYMMDD-HHMMSS.dump \
  --dry-run

# Confirmed rollback (requires explicit --yes; verifies SHA-256 + 12-table TOC BEFORE stopping API):
node scripts/safe-upgrade.mjs rollback \
  --backup backups/upgrades/pre-upgrade-YYYYMMDD-HHMMSS.dump \
  --yes
```

> **Using an external PostgreSQL database (`docker-compose.prod.yml` or bare metal)?**
> Pass `--direct --env-file wms-backend/.env` to `backup`, `upgrade`, and `rollback`.

---

## 5. Scaling Out a Dedicated Worker Process (Zero External Broker)

Small and medium warehouses run cleanly in the default single-container mode (`WORKER_MODE=all`). When export jobs, channel syncs, or daily billing snapshots grow heavy, split background workers into an isolated container with **zero Redis/Kafka/Jaeger dependency** (mutual exclusion is coordinated via PostgreSQL `JobLock` with automatic `TTL/3` lease heartbeats and `FOR UPDATE SKIP LOCKED`):

```bash
# 1. Set WORKER_MODE=api in .env so the HTTP API container focuses solely on interactive traffic
# 2. Launch with the optional worker profile (shares export_data/evidence_data volumes)
docker compose -f docker-compose.selfhost.yml --profile backup --profile worker up -d
```

The standalone worker (`node dist/worker` or `WORKER_MODE=worker`) exposes a loopback-only health endpoint (`http://127.0.0.1:3002/health/ready`) inside the container and runs daily bounded `housekeeping.prune` (5,000-row chunks) to keep `JobRun`, `IdempotencyRecord`, delivered `OutboxDelivery`, and processed `InboundWebhookLog` tables bounded.

---

## 6. Observability, Health Probes & Protected Metrics

- **Liveness & Readiness Probes**:
  - `GET /api/v1/health/live` — fast process check (`status`, `workerMode`, `uptimeSec`).
  - `GET /api/v1/health/ready` — verifies PostgreSQL `SELECT 1` connectivity (`db: "up"`, `dbLatencyMs`); returns HTTP `503` without leaking internal DB errors when degraded.
- **Protected Prometheus `/api/v1/metrics` (and `/api/v1/metrics/json`)**:
  - Never exposed unauthenticated. Requires either an Admin JWT/API Key (`SUPER_ADMIN` / `WAREHOUSE_ADMIN`) OR a constant-time `METRICS_TOKEN` (minimum 16 characters, auto-generated by `scripts/init-env.mjs`) sent via `X-Metrics-Token` or `Authorization: Bearer <METRICS_TOKEN>`.
  - Exports HTTP p50/p95/p99 latency histograms, slow/error counters, DB readiness latency, Outbox/DLQ backlog, ExportJob backlog, active `JobLock` leases, and 24h failed `JobRun` counts.
- **Redacted Trace Logging (`X-Request-Id`)**:
  - Every response echoes a sanitized `X-Request-Id` header. Slow requests (`>= SLOW_REQUEST_MS`, default `500ms`) and 5xx errors emit structured JSON logs with `requestId`, `warehouseId`, and `durationMs` while strictly omitting/redacting `Authorization`, `Cookie`, secrets, query strings, and customer PII.

---

## 7. Backups & Disaster Recovery

- **Daily backups**: With `--profile backup` enabled, `db-backup` writes custom-format dumps + `.sha256` checksums to `./backups/scheduled/` (30-day retention by default via `BACKUP_RETENTION_DAYS`).
- **Off-host copy**: Sync `./backups/` (and your `.env` in encrypted form) off the NAS/VPS using Synology Hyper Backup, `rclone`, or `restic` to S3 / Backblaze B2 / another host.
- **Evidence & exports**: Stored in Docker volumes `evidence_data` (`/app/data/evidence`) and `export_data` (`/app/data/exports`). For large photo/label archives, enable `--profile storage` (MinIO) or configure external S3 credentials.
