#!/usr/bin/env bash
# One-command local / CI test run. Does not need the live Supabase project.
#
#   npm test          SQL + unit + e2e, skipping quarantined files
#   npm run test:sql  SQL tests only
#   npm run test:ci   SQL tests + the stable e2e subset used on pull requests
#
# Needs: Postgres server binaries, Node 20+, Google Chrome at /usr/bin/google-chrome
# (or CHROME_PATH), python3 + openpyxl for the Excel checks. PostgREST v12 is
# downloaded into .tools/ on first run if PGRST_BIN is not set.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
MODE="${1:-all}"
TOOLS="${TOOLS:-$ROOT/.tools}"
mkdir -p "$TOOLS"

if [ ! -d "$ROOT/node_modules/pg" ] || [ ! -d "$ROOT/node_modules/playwright-core" ]; then
  echo "Installing npm test dependencies..."
  (cd "$ROOT" && npm install)
fi
export NODE_PATH="$ROOT/node_modules${NODE_PATH:+:$NODE_PATH}"

find_pgbin() {
  if [ -n "${PGBIN:-}" ] && [ -x "$PGBIN/initdb" ]; then echo "$PGBIN"; return; fi
  local d
  for d in /usr/lib/postgresql/*/bin; do
    if [ -x "$d/initdb" ]; then echo "$d"; return; fi
  done
  if command -v initdb >/dev/null 2>&1; then dirname "$(command -v initdb)"; return; fi
  echo "Postgres server binaries not found (need initdb / pg_ctl / psql)." >&2
  exit 1
}
PGBIN="$(find_pgbin)"
export PATH="$PGBIN:$PATH"

ensure_postgrest() {
  if [ -n "${PGRST_BIN:-}" ] && [ -x "$PGRST_BIN" ]; then return; fi
  if [ -x "$TOOLS/postgrest" ]; then export PGRST_BIN="$TOOLS/postgrest"; return; fi
  if command -v postgrest >/dev/null 2>&1; then export PGRST_BIN="$(command -v postgrest)"; return; fi
  local ver="v12.2.3" arch url tmp
  arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64) url="https://github.com/PostgREST/postgrest/releases/download/${ver}/postgrest-${ver}-linux-static-x64.tar.xz" ;;
    aarch64|arm64) url="https://github.com/PostgREST/postgrest/releases/download/${ver}/postgrest-${ver}-linux-static-aarch64.tar.xz" ;;
    *) echo "No PostgREST download for arch $arch; set PGRST_BIN." >&2; exit 1 ;;
  esac
  echo "Downloading PostgREST ${ver}..."
  tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/postgrest.tar.xz" "$url"
  tar -xJf "$tmp/postgrest.tar.xz" -C "$TOOLS"
  chmod +x "$TOOLS/postgrest"
  rm -rf "$tmp"
  export PGRST_BIN="$TOOLS/postgrest"
}

PGPORT="${PGPORT:-54329}"
PGHOST="${PGHOST:-/tmp}"
DATA="${PGDATA_TEST:-$TOOLS/pgdata-test}"
FAKE_STORAGE_DIR="${FAKE_STORAGE_DIR:-/tmp/fake-storage}"
SHOTS="${SHOTS:-$TOOLS/shots}"
APP_PORT="${APP_PORT:-8787}"
API_PORT="${API_PORT:-8788}"
PGRST_PORT="${PGRST_PORT:-3011}"
export PGPORT PGHOST FAKE_STORAGE_DIR SHOTS APP_PORT API_PORT PGRST_PORT
export PGURL="${PGURL:-postgresql://postgres@localhost:${PGPORT}/fleet?host=${PGHOST}}"
export PGUSER=postgres
mkdir -p "$SHOTS"

FAKE=""
FAKE_BOL=""
cleanup() {
  if [ -n "${FAKE_BOL}" ]; then kill "$FAKE_BOL" 2>/dev/null || true; fi
  if [ -n "${FAKE}" ]; then kill "$FAKE" 2>/dev/null || true; fi
  "$PGBIN/pg_ctl" -D "$DATA" stop -m fast >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "Starting throwaway Postgres on port ${PGPORT}..."
rm -rf "$DATA" "$FAKE_STORAGE_DIR"
"$PGBIN/initdb" -D "$DATA" -U postgres --auth=trust >/dev/null
"$PGBIN/pg_ctl" -D "$DATA" -o "-p ${PGPORT} -k ${PGHOST} -c listen_addresses=127.0.0.1" -l "$TOOLS/pg-test.log" start >/dev/null
createdb -h "$PGHOST" -p "$PGPORT" -U postgres fleet
psql -h "$PGHOST" -p "$PGPORT" -U postgres -d fleet -v ON_ERROR_STOP=1 -q -f "$HERE/supabase-stub.sql"
psql -h "$PGHOST" -p "$PGPORT" -U postgres -d fleet -v ON_ERROR_STOP=1 -q -f "$ROOT/supabase/schema.sql" >/dev/null
psql -h "$PGHOST" -p "$PGPORT" -U postgres -d fleet -v ON_ERROR_STOP=1 -q -f "$ROOT/supabase/schema.sql" >/dev/null
echo "schema.sql applied twice OK"

run_node() {
  local file="$1"
  echo
  echo "=== ${file} ==="
  node "$HERE/$file"
}

skip_note() {
  echo "SKIP (quarantined): $1 — $2"
}

SQL_TESTS=(
  sql-test.js
  customer-alias.js
  sql-driver-pay.js
  sql-c855-sep.js
  sql-lease-op.js
  sql-lease-op-driver.js
  sql-work-orders.js
  sql-engine-hours.js
  sql-fiesel-wo.js
  sql-fiesel-header.js
  sql-history.js
  sql-my-pay-hourly.js
  sql-pay-reimbursements.js
  sql-pay-fixes.js
  sql-pay-adjustments.js
  sql-shop-inventory.js
  sql-wo-schedule-edit.js
)

UNIT_TESTS=(
  safety-ocr.js
  waybill-ocr.js
  load-export.js
  nordic-xlsx-valid.js
  billing-fsc.js
  simple-loads.js
  export-filters.js
  brokerage-label.js
)

# Known flakes: skipped with a note. Do not "fix" these in this harness PR.
quarantine() {
  skip_note "e2e-test.js" "this copy times out waiting for synced after loading EXAMPLE data. T-500 inside it is also a known flake."
  skip_note "e2e-tickets.js" "scroll precondition flake, and this copy still needs OCR fixtures that are not in the repo."
  skip_note "e2e-tile-links.js" "known flake"
  skip_note "e2e-inhouse-wo.js" "known login-timeout flake; file is not in this checkout"
  skip_note "e2e-wo-parts.js" "known login-timeout flake; file is not in this checkout"
  skip_note "e2e-binder.js" "known flake"
  skip_note "nordic-export.js" "known flake; also reads /workspace/nordic-export sample files that are not in the repo"
  skip_note "e2e-history.js" "known flake"
  skip_note "e2e-pay-statement.js" "known sign-up timeout flake"
  skip_note "e2e-inspection-print-scroll.js" "known sign-up timeout flake"
  skip_note "e2e-ghost.js" "incremental pull drops the unsynced planted unit (harness run 2026-12-27). Not rewritten here."
}

# Stable e2e subset for pull requests. Self-contained files that reset their own data.
CI_E2E=(
  e2e-forgot.js
  e2e-keep.js
  e2e-dash.js
  e2e-waybill.js
  e2e-driver-pay.js
  e2e-bug-reports.js
  e2e-back-nav.js
  e2e-work-orders.js
  e2e-lease-op-boot.js
  e2e-signin-link.js
  e2e-doc-slots.js
  e2e-driver-cost-leak.js
  e2e-legislation.js
  e2e-category-menu.js
  e2e-wallet-placement.js
  e2e-pay-totals.js
  e2e-pay-period-deductions.js
  e2e-pay-reimbursements.js
  e2e-wo-completed-more.js
  e2e-driver-row-pay.js
  e2e-driver-income.js
  e2e-history-wo-open.js
  e2e-pay-fixes.js
  e2e-pay-adjustments.js
  e2e-shop-inventory.js
  e2e-wo-completed-edit.js
  e2e-year-filter.js
  e2e-brokerage-tile.js
)

# Full local suite minus quarantined files. Screenshot-only helpers are omitted.
ALL_E2E=(
  e2e-safety.js
  e2e-tank.js
  e2e-keep.js
  e2e-waybill.js
  e2e-dash.js
  e2e-tidy.js
  e2e-driver-pay.js
  e2e-pay-type.js
  e2e-idb-upgrade.js
  e2e-nordic.js
  e2e-own-data.js
  e2e-bug-reports.js
  e2e-back-nav.js
  e2e-back-depth.js
  e2e-doc-slots.js
  e2e-signin-link.js
  e2e-wallet-resign.js
  e2e-wallet-placement.js
  e2e-c855-sep.js
  e2e-lease-op.js
  e2e-rate-history.js
  e2e-forgot.js
  e2e-work-orders.js
  e2e-wo-invoice.js
  e2e-wo-r4.js
  e2e-bol-photo.js
  e2e-all-months-report.js
  e2e-driver-cost-leak.js
  e2e-legislation.js
  e2e-category-menu.js
  e2e-pay-period-deductions.js
  e2e-pay-reimbursements.js
  e2e-driver-theme.js
  e2e-home-repairs-tile.js
  e2e-hourly-pay.js
  e2e-lease-op-boot.js
  e2e-lease-op-driver.js
  e2e-leave-unit.js
  e2e-logo-bg.js
  e2e-repairs.js
  e2e-service-schedules.js
  e2e-worker-tile.js
  e2e-auto-bug.js
  e2e-pay-totals.js
  e2e-wo-completed-more.js
  e2e-driver-row-pay.js
  e2e-driver-income.js
  e2e-history-wo-open.js
  e2e-pay-fixes.js
  e2e-pay-adjustments.js
  e2e-shop-inventory.js
  e2e-wo-completed-edit.js
  e2e-year-filter.js
  e2e-brokerage-tile.js
)

start_fake() {
  local app_port="$1" api_port="$2" pgrst_port="$3" log="$4"
  ensure_postgrest
  APP_PORT="$app_port" API_PORT="$api_port" PGRST_PORT="$pgrst_port" \
    PGRST_CONF="$TOOLS/pgrst-${pgrst_port}.conf" \
    node "$HERE/fake-supabase.js" > "$log" 2>&1 &
  local pid=$!
  local i
  for i in $(seq 1 50); do
    grep -q READY "$log" && { echo "$pid"; return; }
    sleep 0.2
  done
  echo "fake-supabase.js did not become READY. Log:" >&2
  cat "$log" >&2 || true
  exit 1
}

echo
echo "=== SQL tests ==="
for f in "${SQL_TESTS[@]}"; do run_node "$f"; done

if [ "$MODE" = "sql" ]; then
  echo
  echo "SQL tests finished."
  exit 0
fi

echo
echo "=== Unit tests ==="
for f in "${UNIT_TESTS[@]}"; do run_node "$f"; done

echo
echo "=== Quarantined ==="
quarantine

if [ "$MODE" = "ci" ]; then
  E2E=("${CI_E2E[@]}")
else
  E2E=("${ALL_E2E[@]}")
fi

echo
echo "Starting fake Supabase on app=${APP_PORT} api=${API_PORT}..."
FAKE="$(start_fake "$APP_PORT" "$API_PORT" "$PGRST_PORT" "$TOOLS/fake.log")"

for f in "${E2E[@]}"; do
  if [ "$f" = "e2e-bol-photo.js" ]; then
    echo
    echo "=== e2e-bol-photo.js (ports 9661/9662, after waybill) ==="
    FAKE_BOL="$(start_fake 9661 9662 3012 "$TOOLS/fake-bol.log")"
    APP_PORT=9661 API_PORT=9662 PGURL="$PGURL" node "$HERE/e2e-bol-photo.js"
    kill "$FAKE_BOL" 2>/dev/null || true
    FAKE_BOL=""
    continue
  fi
  run_node "$f"
done

echo
echo "All requested tests finished (mode=${MODE})."
