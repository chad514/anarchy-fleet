# Agent notes — Anarchy Fleet

Vanilla-JS PWA for Anarchy Logistics Ltd (Chad Gross, Grande Prairie, Alberta). Live: https://chad514.github.io/anarchy-fleet/ from `main`. Current app version in this tree: `v100` (`js/app.js` `APP_VERSION`, `sw.js` `fleet-sync-v100`).

Read `docs/ARCHITECTURE.md`, `docs/BUSINESS_RULES.md`, and `docs/TESTING.md` before changing behaviour.

## How to work here

- Open a pull request. Never merge. Merging to `main` deploys live to drivers.
- Never touch the live Supabase project (`tzwmnqymsfveqyjsnblm`), its storage, or its edge functions. Never sign in as real users. Test only against local Postgres / PostgREST or the repo's local fake harness.
- No secrets in the repo. `js/config.js` may hold the project URL and the publishable (public) key. Never add a `service_role` / secret key.
- Keep the app simple. Fleet of fewer than 5 workers, Alberta trucking. Chad does not want over-engineering.
- Default model is `grok-4.7`. Do not switch models silently. Log model and why in `docs/MODEL_LOG.md`.

## Driver pay privacy

Drivers see only their own rates and pay. They never see FSC, client rates, costs (repairs / shop), or deductions.

- `load_ticket_rates` and `driver_pay_deductions` are admin-only.
- Ticket notes, `units.notes`, and `binder_docs.notes` are visible to drivers. Never put pricing there.
- Dollar amounts on unit notes and binder notes are stripped for drivers (`office_notes_full_text` keeps the office copy). Still do not write prices into those fields.

## Version bumps

Every deploy that changes a shipped app file bumps:

- `sw.js` cache name `fleet-sync-vNN`
- `APP_VERSION` in `js/app.js` (`vNN`)
- version assertions in `tests/e2e-auto-bug.js` and `tests/e2e-bug-reports.js`

Docs-only changes do not bump the version.

## Tests

See `docs/TESTING.md`. `tests/run-tests.sh` is the intended full run, but this checkout is missing several files that script names (including `tests/fake-supabase.js`). Do not point tests at the live project.
