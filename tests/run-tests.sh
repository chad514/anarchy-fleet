#!/usr/bin/env bash
# Developer test run (not needed to use the app). Needs: Postgres 17 server binaries, PostgREST v12 binary,
# Node 20+, Google Chrome, and npm packages pg, jsonwebtoken, playwright-core in $NODE_PATH.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; TOOLS="${TOOLS:-/workspace/sync-tools}"
export NODE_PATH="${NODE_PATH:-$TOOLS/node_modules}" PGRST_BIN="${PGRST_BIN:-$TOOLS/postgrest}"
PGBIN=/usr/lib/postgresql/17/bin; DATA="$TOOLS/pgdata-test"
rm -rf "$DATA" "${FAKE_STORAGE_DIR:-/tmp/fake-storage}"; "$PGBIN/initdb" -D "$DATA" -U postgres --auth=trust >/dev/null
"$PGBIN/pg_ctl" -D "$DATA" -o "-p 54329 -k /tmp" -l "$TOOLS/pg-test.log" start >/dev/null
trap '"$PGBIN/pg_ctl" -D "$DATA" stop -m fast >/dev/null || true; if [ -n "${FAKE:-}" ]; then kill "$FAKE" 2>/dev/null || true; fi' EXIT
createdb -h /tmp -p 54329 -U postgres fleet
psql -h /tmp -p 54329 -U postgres -d fleet -v ON_ERROR_STOP=1 -q -f "$HERE/supabase-stub.sql"
psql -h /tmp -p 54329 -U postgres -d fleet -v ON_ERROR_STOP=1 -q -f "$HERE/../supabase/schema.sql" 2>/dev/null
psql -h /tmp -p 54329 -U postgres -d fleet -v ON_ERROR_STOP=1 -q -f "$HERE/../supabase/schema.sql" 2>/dev/null   # re-run must also work
echo "schema.sql applied twice OK"
node "$HERE/sql-test.js"
node "$HERE/customer-alias.js"
node "$HERE/sql-driver-pay.js"
node "$HERE/sql-c855-sep.js"
node "$HERE/sql-lease-op.js"
node "$HERE/sql-work-orders.js"
node "$HERE/safety-ocr.js"
node "$HERE/waybill-ocr.js"
node "$HERE/load-export.js"
node "$HERE/nordic-export.js"
node "$HERE/nordic-xlsx-valid.js"
node "$HERE/fake-supabase.js" > "$TOOLS/fake.log" 2>&1 & FAKE=$!
for i in $(seq 1 50); do grep -q READY "$TOOLS/fake.log" && break; sleep 0.2; done
node "$HERE/e2e-test.js"
node "$HERE/e2e-safety.js"
node "$HERE/e2e-binder.js"
node "$HERE/light-duty-shots.js"
node "$HERE/e2e-tank.js"
node "$HERE/e2e-keep.js"
node "$HERE/e2e-tickets.js"
node "$HERE/e2e-waybill.js"
node "$HERE/e2e-dash.js"
node "$HERE/e2e-tidy.js"
node "$HERE/e2e-driver-pay.js"
node "$HERE/e2e-pay-type.js"
node "$HERE/e2e-idb-upgrade.js"
node "$HERE/e2e-nordic.js"
node "$HERE/e2e-ghost.js"
node "$HERE/e2e-own-data.js"
node "$HERE/e2e-tile-links.js"
node "$HERE/e2e-bug-reports.js"
node "$HERE/e2e-auto-bug.js"
node "$HERE/e2e-back-nav.js"
node "$HERE/e2e-back-depth.js"
node "$HERE/e2e-doc-slots.js"
node "$HERE/e2e-signin-link.js"
node "$HERE/e2e-wallet-resign.js"
node "$HERE/e2e-wallet-placement.js"
node "$HERE/e2e-c855-sep.js"
node "$HERE/e2e-lease-op.js"
node "$HERE/e2e-rate-history.js"
node "$HERE/e2e-forgot.js"
node "$HERE/e2e-work-orders.js"
node "$HERE/e2e-wo-invoice.js"
node "$HERE/e2e-wo-r4.js"
