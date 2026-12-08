#!/usr/bin/env bash
# Cherry WMS — logical backup of the shared Postgres (pg_dump custom format).
#
# Why this exists: the deployment DB is a self-hosted Supabase with NO managed
# PITR and, until 2026-10-30, no backup of any kind. It holds the only copy of the
# imported commercial rate cards (8k items / 15k zones) and customer data.
#
# Usage:   bash scripts/backup-db.sh                 # dump to E:/wms-backups
#          BACKUP_DIR=/path OFFSITE_DIR=/other/path bash scripts/backup-db.sh
# Restore: see docs/runbooks/backup-and-restore.md
#
# Reads DATABASE_URL from wms-backend/.env (never from the repo).
set -euo pipefail
SECONDS=0

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
env_file="$here/../.env"
backup_dir="${BACKUP_DIR:-/e/wms-backups}"
offsite_dir="${OFFSITE_DIR:-}"
pg_dump_bin="${PG_DUMP:-/d/Postgres/bin/pg_dump.exe}"
keep_days="${KEEP_DAYS:-30}"

on_err() {
  local line="$1"
  mkdir -p "$backup_dir" 2>/dev/null || true
  printf '%s FAILED at line %s (%ss)\n' "$(date -Iseconds)" "$line" "$SECONDS" > "$backup_dir/LAST_FAILURE" 2>/dev/null || true
  echo "FAIL backup-db.sh at line $line" >&2
}
trap 'on_err $LINENO' ERR

[ -f "$env_file" ] || { echo "no .env at $env_file" >&2; exit 1; }
conn="$(grep -E '^DATABASE_URL=' "$env_file" | sed 's/^DATABASE_URL=//; s/^"//; s/"$//')"
[ -n "$conn" ] || { echo "DATABASE_URL missing in .env" >&2; exit 1; }
[ -x "$pg_dump_bin" ] || { echo "pg_dump not found at $pg_dump_bin (set PG_DUMP)" >&2; exit 1; }

mkdir -p "$backup_dir"
stamp="$(date +%Y%m%d-%H%M%S)"
out="$backup_dir/wms-$stamp.dump"

# --format=custom: compressed, selectively restorable with pg_restore.
# --no-owner/--no-privileges: the target may not have the Supabase roles.
"$pg_dump_bin" --format=custom --compress=6 --no-owner --no-privileges \
  --file="$out" "$conn"

# Integrity: the TOC must list the core business & auth tables.
"$pg_dump_bin" --version >/dev/null
toc="$("${pg_dump_bin%pg_dump.exe}pg_restore.exe" --list "$out")"
for t in RateCardItem ShippingZone OutboundOrder User; do
  grep -q "TABLE DATA public $t " <<<"$toc" || { echo "dump missing table $t" >&2; exit 1; }
done

sha256sum "$out" > "$out.sha256"
size="$(stat -c %s "$out")"

if [ -n "$offsite_dir" ]; then
  mkdir -p "$offsite_dir"
  cp -f "$out" "$out.sha256" "$offsite_dir/"
  (cd "$offsite_dir" && sha256sum -c "$(basename "$out").sha256" >/dev/null)
  find "$offsite_dir" -name 'wms-*.dump' -mtime +"$keep_days" -print -delete
  find "$offsite_dir" -name 'wms-*.dump.sha256' -mtime +"$keep_days" -print -delete
fi

rm -f "$backup_dir/LAST_FAILURE"
printf '%s %s (%s bytes, %ss)\n' "$(date -Iseconds)" "$out" "$size" "$SECONDS" > "$backup_dir/LAST_SUCCESS"
echo "OK $out ($size bytes, ${SECONDS}s)"

# Retention: delete dumps older than KEEP_DAYS (keep the sidecar in sync).
find "$backup_dir" -name 'wms-*.dump' -mtime +"$keep_days" -print -delete
find "$backup_dir" -name 'wms-*.dump.sha256' -mtime +"$keep_days" -print -delete
