#!/usr/bin/env bash
# Cherry WMS cloud deployment controller (stage-only build or full live start).
#
# Usage (from repository root):
#   bash deploy/deploy.sh preflight   # validate env files & secrets (does NOT build or start)
#   bash deploy/deploy.sh build       # preflight + build Docker images ONLY (stays stopped)
#   bash deploy/deploy.sh up          # preflight + build & start stack in background
#   bash deploy/deploy.sh down        # stop stack (preserves Caddy TLS volume)
#   bash deploy/deploy.sh status      # show container health and recent backend logs
#   bash deploy/deploy.sh smoke       # run live health & Swagger-disabled smoke checks

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="$SCRIPT_DIR/docker-compose.cloud.yml"
DEPLOY_ENV="$SCRIPT_DIR/.env"
BACKEND_ENV="$REPO_ROOT/wms-backend/.env"

usage() {
  echo "Usage: bash deploy/deploy.sh <preflight|build|up|down|status|smoke>" >&2
  exit 1
}

read_env_val() {
  local file="$1"
  local key="$2"
  local raw
  raw="$(grep -E "^${key}=" "$file" 2>/dev/null | tail -n 1 | sed -E "s/^${key}=//" || true)"
  raw="${raw%\"}"
  raw="${raw#\"}"
  raw="${raw%\'}"
  raw="${raw#\'}"
  printf '%s' "$raw"
}

compose_cmd() {
  if [ -f "$DEPLOY_ENV" ]; then
    docker compose --env-file "$DEPLOY_ENV" -f "$COMPOSE_FILE" "$@"
  else
    docker compose -f "$COMPOSE_FILE" "$@"
  fi
}

preflight() {
  echo "=== [Preflight] Checking deployment prerequisites ==="
  command -v docker >/dev/null 2>&1 || { echo "[FAIL] docker is not installed." >&2; exit 1; }
  docker compose version >/dev/null 2>&1 || { echo "[FAIL] docker compose v2 plugin is required." >&2; exit 1; }

  [ -f "$BACKEND_ENV" ] || {
    echo "[FAIL] Missing $BACKEND_ENV. Copy wms-backend/.env.example and populate production secrets." >&2
    exit 1
  }

  local db_url jwt_s jwt_r cred_key test_db
  db_url="$(read_env_val "$BACKEND_ENV" "DATABASE_URL")"
  jwt_s="$(read_env_val "$BACKEND_ENV" "JWT_SECRET")"
  jwt_r="$(read_env_val "$BACKEND_ENV" "JWT_REFRESH_SECRET")"
  cred_key="$(read_env_val "$BACKEND_ENV" "CREDENTIALS_ENCRYPTION_KEY")"
  test_db="$(read_env_val "$BACKEND_ENV" "DATABASE_URL_TEST")"

  [ -n "$db_url" ] || { echo "[FAIL] DATABASE_URL is empty in $BACKEND_ENV." >&2; exit 1; }
  [ "${#jwt_s}" -ge 32 ] || { echo "[FAIL] JWT_SECRET must be >= 32 characters." >&2; exit 1; }
  [ "${#jwt_r}" -ge 32 ] || { echo "[FAIL] JWT_REFRESH_SECRET must be >= 32 characters." >&2; exit 1; }
  [ "$jwt_s" != "$jwt_r" ] || { echo "[FAIL] JWT_SECRET and JWT_REFRESH_SECRET must be distinct." >&2; exit 1; }

  if [ "${#cred_key}" -lt 32 ]; then
    echo "[WARN] CREDENTIALS_ENCRYPTION_KEY is missing or < 32 chars in $BACKEND_ENV — required before saving live Shippo/EasyPost/Shopify credentials."
  fi

  if [ -n "$test_db" ]; then
    echo "[WARN] DATABASE_URL_TEST is set in $BACKEND_ENV — remove it on production servers to avoid accidental E2E runs."
  fi

  local site_addr=":80"
  if [ -f "$DEPLOY_ENV" ]; then
    site_addr="$(read_env_val "$DEPLOY_ENV" "SITE_ADDRESS")"
    [ -n "$site_addr" ] || site_addr=":80"
  else
    echo "[INFO] $DEPLOY_ENV not found; using defaults (SITE_ADDRESS=:80, TRUST_PROXY=1, BILLING_TIMEZONE=America/Toronto)."
  fi

  echo "[OK] Preflight passed (SITE_ADDRESS=$site_addr, DATABASE_URL configured, JWT secrets valid)."
}

smoke() {
  local site_addr=":80"
  if [ -f "$DEPLOY_ENV" ]; then
    site_addr="$(read_env_val "$DEPLOY_ENV" "SITE_ADDRESS")"
    [ -n "$site_addr" ] || site_addr=":80"
  fi

  local base_url
  if [ "$site_addr" = ":80" ]; then
    base_url="http://127.0.0.1"
  else
    base_url="https://${site_addr}"
  fi

  echo "=== [Smoke] Probing $base_url ==="
  local health_code docs_code fe_code
  health_code="$(curl -sk -o /tmp/wms_health.out -w '%{http_code}' "${base_url}/api/v1/health?mode=live")"
  docs_code="$(curl -sk -o /dev/null -w '%{http_code}' "${base_url}/api/docs")"
  fe_code="$(curl -sk -o /dev/null -w '%{http_code}' "${base_url}/")"

  echo "  GET /api/v1/health?mode=live -> HTTP $health_code ($(cat /tmp/wms_health.out 2>/dev/null || true))"
  echo "  GET /api/docs                -> HTTP $docs_code (expected 404 in production)"
  echo "  GET /                        -> HTTP $fe_code"

  [ "$health_code" = "200" ] || { echo "[FAIL] Health check did not return 200." >&2; exit 1; }
  [ "$docs_code" = "404" ] || { echo "[WARN] /api/docs returned $docs_code (verify ENABLE_SWAGGER is unset in prod)." >&2; }
  [ "$fe_code" = "200" ] || { echo "[FAIL] Frontend index did not return 200." >&2; exit 1; }
  echo "[OK] Smoke verification passed."
}

cmd="${1:-}"
case "$cmd" in
  preflight)
    preflight
    ;;
  build)
    preflight
    echo "=== [Build] Building images ONLY (containers will NOT be started) ==="
    compose_cmd build
    echo "[OK] Images built and staged. Run 'bash deploy/deploy.sh up' when ready to start."
    ;;
  up)
    preflight
    echo "=== [Up] Building and starting Cherry WMS cloud stack ==="
    compose_cmd up -d --build
    compose_cmd ps
    ;;
  down)
    compose_cmd down
    ;;
  status)
    compose_cmd ps
    echo "=== Recent backend logs (last 40 lines) ==="
    compose_cmd logs --tail=40 backend
    ;;
  smoke)
    smoke
    ;;
  *)
    usage
    ;;
esac
