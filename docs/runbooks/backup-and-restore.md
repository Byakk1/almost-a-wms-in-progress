# Backup & Restore — Cherry WMS Database

This runbook documents logical backup (`pg_dump` custom format) and restore procedures for PostgreSQL deployments that do not have managed point-in-time recovery (PITR).

## What is protected

Your deployment PostgreSQL instance (`DATABASE_URL` in `wms-backend/.env`) holds your operational data, master data, rate cards, inventory, and audit logs. Configure automated daily `pg_dump` backups plus off-host copies before handling live warehouse operations.

## Backup directory

Set `BACKUP_DIR` (defaults to `./backups` inside `wms-backend` or a dedicated mount such as `/var/backups/cherry-wms`) and optionally `OFFSITE_DIR` for off-host replication.

Each run produces `wms-YYYYMMDD-HHMMSS.dump` + a `.sha256` sidecar (custom format, gzip-6, 30-day default retention).

> **Important:** Keep an off-host copy (object storage, separate server, or remote mount). A backup on the same disk protects against accidental `DELETE`, not disk loss.

## Taking a backup

### Recommended: Cross-Platform Verified Backup & Rollback Tool (`scripts/safe-upgrade.mjs`)

Works identically on Linux, macOS, and Windows (Docker Compose or `--direct` PostgreSQL), verifies a 12-table TOC + SHA-256 checksum, records container image digests in `<dump>.manifest.json`, and supports `--dry-run` drills without touching production volumes:

```bash
# Non-destructive drill: preview backup steps
node scripts/safe-upgrade.mjs backup --dry-run

# Take verified backup (add --include-evidence in Compose mode to archive /app/data/evidence)
node scripts/safe-upgrade.mjs backup --include-evidence

# Direct PostgreSQL mode (reads DATABASE_URL from wms-backend/.env — never hardcode credentials)
node scripts/safe-upgrade.mjs backup --direct --env-file wms-backend/.env

# Verify dump + evidence checksums anytime
node scripts/safe-upgrade.mjs verify-backup --backup backups/upgrades/<file>.dump

# Drill rollback plan safely without mutating DB or containers
node scripts/safe-upgrade.mjs rollback --backup backups/upgrades/<file>.dump --dry-run

# Confirmed rollback (explicit --yes required; never wipes persistent Docker volumes)
node scripts/safe-upgrade.mjs rollback --backup backups/upgrades/<file>.dump --yes
```

### Shell Backup Script (`wms-backend/scripts/backup-db.sh`)

```bash
cd wms-backend
BACKUP_DIR=/var/backups/cherry-wms bash scripts/backup-db.sh
BACKUP_DIR=/var/backups/cherry-wms OFFSITE_DIR=/mnt/offsite/cherry-wms bash scripts/backup-db.sh
```

The script verifies that core tables (`RateCardItem`, `ShippingZone`, `OutboundOrder`, `User`) are present in the dump TOC, writes `LAST_FAILURE` on any error, and writes `LAST_SUCCESS` (removing `LAST_FAILURE`) on success. Verify integrity anytime with `sha256sum -c <file>.sha256`.

Requires PostgreSQL client tools (`pg_dump` / `pg_restore`, set `PG_DUMP=/path/to/pg_dump` if not on `PATH`).

## Provisioning a dedicated test DB (`DATABASE_URL_TEST`)

To keep E2E suites isolated from production:

1. Create a blank PostgreSQL database and set `DATABASE_URL_TEST` in `wms-backend/.env`.
   `_test-db-guard.ts` refuses to run if `DATABASE_URL_TEST` is missing or points to the same host + database as `DATABASE_URL`.
2. Initialize schema and baseline seeds using the clean-DB bootstrapper:

```bash
node scripts/bootstrap-clean-db.mjs
```

## Restoring a backup

1. **Stop the API** so no writes occur mid-restore.
2. Create an empty target database (test on a scratch database first).
3. Restore the `public` schema only (skipping provider-internal schemas such as `_analytics`, `auth`, `storage`):

```bash
pg_restore -h <host> -U <user> -d <db> --schema=public --no-owner --no-privileges --jobs=4 <dump>
```

> Note: When restoring a PostgreSQL 17 dump into PostgreSQL 15/16, strip `SET transaction_timeout` if needed:
> `pg_restore -f - <dump> | sed '/^SET transaction_timeout/d' | psql "$TARGET_DATABASE_URL"`

4. Verify row counts across key tables. Do **not** run `prisma migrate dev` or `prisma db push` after restore.
5. Rotate `JWT_SECRET` and `JWT_REFRESH_SECRET` if restoring after a host compromise.

### Partial restore (single table)

```bash
pg_restore --list dump > toc.txt            # locate e.g. "TABLE DATA public RateCardItem"
pg_restore -L toc-subset.txt -d <db> dump   # restore only listed entries
```

## Scheduling

### Linux `cron`

```cron
# Daily DB backup at 03:00
0 3 * * * BACKUP_DIR=/var/backups/cherry-wms OFFSITE_DIR=/mnt/offsite/cherry-wms bash /srv/cherry-wms/wms-backend/scripts/backup-db.sh >> /var/log/cherry-wms-backup.log 2>&1

# Daily storage billing snapshot + 7-day gap check at 00:15
15 0 * * * cd /srv/cherry-wms/wms-backend && npx ts-node scripts/take-storage-snapshot.ts --check-gaps --days=7 >> /var/log/cherry-wms-snapshot.log 2>&1
```

### Windows Task Scheduler

Configure `BACKUP_DIR` / `LOG_DIR` in your environment and point Task Scheduler at `wms-backend\scripts\backup-db.cmd` and `wms-backend\scripts\take-storage-snapshot.cmd` from an Administrator shell.

## Storage daily snapshot monitoring

In production, `SNAPSHOT_JOB` defaults to **`on`** in code (`scheduled-jobs.service.ts` runs daily snapshots & 7-day gap audits whenever `SNAPSHOT_JOB !== 'off'`) and across the production Compose files (`docker-compose.selfhost.yml`, `docker-compose.prod.yml`, `deploy/docker-compose.cloud.yml`). Multi-replica duplication is prevented automatically by PostgreSQL `JobLock` leases. Set `SNAPSHOT_JOB=off` **only** if you replace the built-in scheduler with an external OS cron / Task Scheduler running `take-storage-snapshot.ts` (as shown above).

Exit codes from `npx ts-node scripts/take-storage-snapshot.ts --check-gaps --days=7`:
- `0` — today's snapshot is recorded and no days are missing in the lookback window.
- `2` — one or more calendar days are missing (`[ALERT]` written to stderr).
- `1` — runtime or database error.

HTTP health endpoint (authenticated `SUPER_ADMIN` / `WAREHOUSE_ADMIN` / `FINANCE` or API key):
- `GET /api/v1/storage-snapshots/gaps?days=7`
