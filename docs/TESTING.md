# Testing

Docs-only change: tests were **not** run for this PR.

## What the repo intends

`tests/run-tests.sh` describes a local run that needs:

- Postgres 17 binaries
- PostgREST v12
- Node 20+
- Google Chrome
- npm packages `pg`, `jsonwebtoken`, `playwright-core` on `NODE_PATH`
- tools under `/workspace/sync-tools` (override with `TOOLS`)

The script starts a throwaway Postgres on port 54329, applies `tests/supabase-stub.sql` then `supabase/schema.sql` twice, runs SQL tests, starts `tests/fake-supabase.js`, then runs Playwright e2e files.

SQL tests talk to local Postgres as `authenticated` with JWT claims, the same way PostgREST would. They must not use the live project.

`tests/e2e-forgot.js` is the exception in comments: Chrome + `playwright-core`, Supabase mocked in the browser.

There is **no** GitHub Actions workflow in this repo (no `.github/`). Tests do not run automatically on pull requests today.

## What this checkout actually has

Present: `tests/run-tests.sh`, many `tests/e2e-*.js` and `tests/sql-*.js` files, OCR / Nordic helpers, fixtures.

**Missing** (named by `run-tests.sh` or by test file comments, not in the tree):

- `tests/supabase-stub.sql`
- `tests/fake-supabase.js`
- `tests/safety-ocr.js`
- `tests/load-export.js`
- `tests/nordic-export.js`
- `tests/e2e-test.js`
- `tests/e2e-tank.js`
- `tests/e2e-tickets.js`
- `tests/e2e-nordic.js`
- `tests/e2e-signin-link.js`

Because of that, `tests/run-tests.sh` cannot complete as written on this checkout.

Several test files exist but are **not** listed in `run-tests.sh`, including `e2e-history.js`, `e2e-pay-statement.js`, `e2e-service-schedules.js`, `e2e-lease-op-boot.js`, `e2e-lease-op-driver.js`, `sql-history.js`.

`package.json` is not in the repo.

## Version tests

On an app deploy, update the expected version in:

- `tests/e2e-auto-bug.js` (asserts `app_version === 'v100'`)
- `tests/e2e-bug-reports.js` (asserts `v100`; one pass string still says `v94`)

## Known flaky tests

The README and test files in this checkout **do not** name a flaky-test list.

These names were asked about. What the tree shows:

| Name | In this repo? |
|---|---|
| T-500 | Not found |
| `e2e-tile-links` | File exists; `run-tests.sh` runs it. Not labelled flaky. |
| login/sign-up timeouts in `e2e-inhouse-wo` | File **not** in this checkout |
| `e2e-wo-parts` | File **not** in this checkout |
| `e2e-pay-statement` | File exists; not in `run-tests.sh`. Not labelled flaky. |
| `e2e-inspection-print-scroll` | File exists; not in `run-tests.sh`. Not labelled flaky. |
| `e2e-binder` | File exists; `run-tests.sh` runs it. Not labelled flaky. |
| `nordic-export` | `tests/nordic-export.js` is **missing**; `nordic-xlsx-valid.js` exists. Not labelled flaky. |
| `e2e-history` | File exists; not in `run-tests.sh`. Not labelled flaky. |

Treat flakiness as **unverified** until a local run exists.

## How to run (when the harness files are present)

```bash
bash tests/run-tests.sh
```

Individual SQL files expect local Postgres, for example:

```bash
PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-test.js
```

E2e files expect `tests/fake-supabase.js` already running, plus `APP_PORT` / `API_PORT` / `PGPORT` as each file documents.

Never run these against `tzwmnqymsfveqyjsnblm`.
