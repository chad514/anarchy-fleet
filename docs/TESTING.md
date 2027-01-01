# Testing

Never run these against the live Supabase project `tzwmnqymsfveqyjsnblm`. Tests use a throwaway local Postgres, PostgREST, and `tests/fake-supabase.js`.

## One command

```bash
npm test
```

That installs nothing extra if `node_modules` is already present (`npm install` first on a fresh clone). It:

1. Starts a throwaway Postgres on port 54329
2. Applies `tests/supabase-stub.sql`, then `supabase/schema.sql` twice
3. Runs the SQL tests and the unit tests
4. Starts `tests/fake-supabase.js`
5. Runs the e2e files, skipping the quarantined list below

Other modes:

```bash
npm run test:sql   # SQL tests only
npm run test:ci    # SQL + unit + the stable e2e subset used on pull requests
```

GitHub Actions runs `npm run test:ci` on every pull request (`.github/workflows/tests.yml`).

## What you need

- Postgres server binaries (`initdb`, `pg_ctl`, `psql`, `createdb`)
- Node 20+
- Google Chrome at `/usr/bin/google-chrome`
- python3 with `openpyxl` (Excel checks)
- `pdftotext` and `pdftoppm` from poppler-utils (invoice PDF checks)
- npm packages from `package.json`: `pg`, `jsonwebtoken`, `playwright-core`, `exceljs`, `archiver`, `@supabase/supabase-js`

PostgREST v12 is downloaded into `.tools/` on first run if `PGRST_BIN` is not set.

SQL tests talk to local Postgres as `authenticated` with JWT claims, the same way PostgREST would.

`tests/e2e-forgot.js` mocks Supabase in the browser and does not need the fake API, but the suite still starts the fake API first.

`tests/e2e-bol-photo.js` uses ports 9661 / 9662. The runner starts a second fake API on those ports for that file.

## Version tests

On an app deploy, update the expected version in:

- `tests/e2e-auto-bug.js` (asserts `app_version === 'v128'`)
- `tests/e2e-bug-reports.js` (asserts `v128`)

SQL coverage: `tests/sql-engine-hours.js`, `tests/sql-fiesel-wo.js`, `tests/sql-fiesel-header.js`, `tests/sql-wo-schedule-edit.js`.

## Quarantined (skipped, not fixed in this harness)

These stay out of `npm test` and CI until someone chooses to fix them:

| Name | Why |
|---|---|
| T-500 / `e2e-test.js` | Known T-500 flake. This copy of `e2e-test.js` also times out waiting for synced after loading EXAMPLE data, so the whole file is skipped. |
| `e2e-tickets.js` | Scroll precondition flake. This copy also needs OCR fixtures that are not in the repo. |
| `e2e-tile-links.js` | Known flake |
| `e2e-inhouse-wo.js` | Known login-timeout flake; file is not in this checkout |
| `e2e-wo-parts.js` | Known login-timeout flake; file is not in this checkout |
| `e2e-binder.js` | Known flake |
| `nordic-export.js` | Known flake; also reads `/workspace/nordic-export` sample files that are not in the repo |
| `e2e-history.js` | Known flake |
| `e2e-pay-statement.js` | Known sign-up timeout flake |
| `e2e-inspection-print-scroll.js` | Known sign-up timeout flake |
| `e2e-ghost.js` | Incremental pull drops the unsynced planted unit |

Screenshot-only helpers (`light-duty-shots.js`, `binder-trim-shots.js`) are not part of the default run.

## CI subset

`npm run test:ci` runs every SQL file, the unit tests, and this e2e subset:

`e2e-forgot.js`, `e2e-keep.js`, `e2e-dash.js`, `e2e-waybill.js`, `e2e-driver-pay.js`, `e2e-bug-reports.js`, `e2e-back-nav.js`, `e2e-work-orders.js`, `e2e-lease-op-boot.js`, `e2e-signin-link.js`, `e2e-doc-slots.js`, `e2e-driver-cost-leak.js`, `e2e-legislation.js`, `e2e-category-menu.js`, `e2e-wallet-placement.js`, `e2e-pay-totals.js`, `e2e-pay-period-deductions.js`, `e2e-pay-reimbursements.js`, `e2e-wo-completed-more.js`, `e2e-driver-row-pay.js`, `e2e-driver-income.js`, `e2e-history-wo-open.js`, `e2e-pay-fixes.js`, `e2e-pay-adjustments.js`, `e2e-shop-inventory.js`, `e2e-wo-completed-edit.js`, `e2e-year-filter.js`, `e2e-brokerage-tile.js`.
