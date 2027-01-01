# Architecture

Verified against this tree (`main` at v100). Uncertain items are marked.

## What it is

Static PWA: `index.html`, `css/style.css`, vanilla JS under `js/`, service worker `sw.js`. Data lives in Supabase (Postgres + Auth + Storage). The phone keeps a copy in IndexedDB (`js/sync.js`) and syncs when there is service. Hosted on GitHub Pages.

`js/config.js` points at project `tzwmnqymsfveqyjsnblm`. Agents must not call that live project.

## Modules

Loaded from `index.html`, in order:

| File | Role |
|---|---|
| `js/config.js` | Supabase URL, publishable key, sync interval |
| `js/vendor/supabase.js` | Bundled Supabase client |
| `js/sync.js` | IndexedDB, outbox, pull/push |
| `js/icons.js` | Inline SVG icons |
| `js/safety.js` | Safety and compliance |
| `js/binder.js` | Unit binder / Show inspector |
| `js/ocr.js` | On-device photo reader (Tesseract in `js/vendor/ocr`) |
| `js/tickets.js` | Load tickets, rates UI, driver pay, pay statement |
| `js/nordic-export.js` | Nordic contractor invoice + billing report (admin) |
| `js/timer.js` | Local floating timer (not synced) |
| `js/vendor/pdf-lib.min.js` | PDF generation |
| `js/wallet-cards.js` | WorkHub wallet cards |
| `js/doc-slots.js` | Admin document slots on the unit page |
| `js/rmhistory.js` | Repairs and maintenance history list |
| `js/workorders.js` | Work orders and shop invoices |
| `js/shopinventory.js` | Admin-only shop inventory (parts bought, not on a unit yet) |
| `js/serviceschedules.js` | Schedule 1 / Schedule 2 |
| `js/lease.js` | Lease-operator company admin side |
| `js/app.js` | Screens, routing, settings, users, inspections |

Vendor also includes SheetJS (`xlsx.mini.min.js`) and ExcelJS.

## Sync

Every shared table uses device-made UUIDs, `deleted` (soft delete), `updated_at` (last-write-wins), `synced_at` (pull cursor). `js/sync.js` lists the tables it pulls. Pull-only views include driver pay rate views, `worker_names`, Nordic import tables.

## Roles

`profiles.role` is `admin` or `employee`. First sign-up becomes admin. Others wait for approval unless invited.

Helpers in `schema.sql`:

- `is_member()` — active, not deleted
- `is_admin()` — member with `role = 'admin'`
- `is_lease_admin()` — active employee with `lease_operator` and `lease_admin`

Flags on `profiles` (not extra `role` values):

- **Driver / employee** — own tickets, own equipment pick, own pay. Sees fleet units, schedules, inspections, binders as RLS allows.
- **Admin** — office. Full company data, rates, costs, users, settings.
- **Lease operator** — `lease_operator`. Owns units (`units.owner_id`). Loads on those units are reported separately, get no Anarchy % pay, and stay off the Nordic invoice.
- **Lease admin** — lease operator with `lease_admin`. Limited admin for his own units. Company switcher in `js/app.js`: Anarchy (driver mode) vs his own company (example name in the UI: Fiesel Group). Branding lives in `lease_company_settings`. Changes are logged in `lease_admin_changes`; an admin can undo.
- **Lease op driver** — `lease_operator_id` set. Hired to drive that operator's units. No Anarchy % pay. The lease admin can see those loads on the operator's units.

Admins can switch **View as: Employee** on this device. Real permissions stay admin.

## RLS model

RLS is on. Typical pattern: members read operational rows; admins write units, schedules, settings, rates. Drivers insert their own inspections, tickets, and similar. Cost tables (`maintenance_log_costs`, `defect_repair_costs`, `work_order_costs`) are admin (lease admin: own units). Rate tables (`customer_rates`, `lane_rates`, `customer_axle_rates`, `load_ticket_rates`) are admin-only. Drivers get sanitized pay views (`driver_customer_pay_rates`, `driver_line_haul_lanes`, `driver_ticket_pay`) with no FSC and no m³ rates.

`load_tickets` read: admin, or the ticket's driver, plus lease-admin read of loads on his units.

## Tables

From `supabase/schema.sql` (plus later `fleet_*.sql` folded into that file):

**Core:** `profiles`, `invites`, `units` (optional `engine_hours`), `maintenance_schedules` (optional `interval_hours` / `last_done_hours`), `maintenance_logs` (optional `hours`), `settings`

**Inspections:** `inspections`, `defects`, `driver_equipment`

**Safety:** `worker_records`, `tickets`, `documents`, `bulletins`, `acknowledgements`, `meetings`, `hazard_assessments`, `incidents`, `corrective_actions`, `courses`, `course_keys`, `course_attempts`, `training_records`, `wallet_cards`, `wallet_card_events`

**Binder / docs:** `binder_docs`

**Loads and rates:** `load_tickets`, `customer_rates`, `load_ticket_rates`, `lane_rates`, `lane_location_hints`, `customer_axle_rates`, `load_ticket_import`, `nordic_invoices`, `nordic_month_payments`

**Pay:** `driver_pay_settings`, `driver_pay_access`, `driver_pay_deductions`, `driver_pay_reimbursements`, `pay_billing_discrepancies` (admin-only pending billing adjustments)

**Costs / notes:** `maintenance_log_costs`, `defect_repair_costs`, `work_orders` (optional `hours`, `wo_prefix` WO or FG), `work_order_costs`, `shop_inventory`, `shop_inventory_costs`, `maintenance_log_full_text`, `office_notes_full_text`

**Lease:** `lease_admin_changes`, `lease_company_settings`

**Bugs:** `bug_reports`

View: `worker_names` (id + name for members).

## Storage

Private buckets in `schema.sql`:

- `inspection-photos` — JPEG/PNG, 5 MB. Inspection photos and signatures.
- `safety-files` — JPEG/PNG/PDF, 10 MB. Folders include `docs/`, `binder/`, `loads/`, `logs/` (admin invoices), `inventory/<id>/` (admin shop receipts), `wallet-cards/`, `reimbursements/<driver id>/`, and others listed in `js/sync.js`.
- `bug-reports` — JPEG/PNG, 5 MB. Paths `bugs/<user id>/…`.

Company logo is stored on `settings.logo` as a data URL (or `none` / empty for the built-in image), not as a Storage object. Lease logos are on `lease_company_settings.logo` the same way. Sample `fleet_71` (not applied live) adds `company_phone` and lets members read lease branding so work order and schedule headers can show it.

## Edge functions

Present under `supabase/functions/`:

| Function | In app code | Notes from source comments |
|---|---|---|
| `invite-employee` | `js/app.js` invokes it | Admin invite / copyable sign-in link |
| `delete-employee` | `js/app.js` invokes it | Admin delete login |
| `send-bug-report` | App does not call it | Comment: written, not deployed; email off |
| `send-reset-link` | App uses `resetPasswordForEmail` | Comment: prepared, do not deploy until approved |

Whether invite/delete are deployed on the live project was **not** checked (live project is off limits). Email templates: `supabase/email-templates/`.

## Schema files

`supabase/schema.sql` is the full re-runnable schema. Numbered `supabase/fleet_*.sql` files are incremental migrations. Agents apply schema only to a local database.

Sample migrations in this tree, not applied live: `fleet_68_engine_hours.sql`, `fleet_69_fiesel_wo_numbers.sql`. `fleet_70_wo_schedule_edit.sql` is applied live. Preview the Fiesel / Anarchy number map with `fleet_69_wo_renumber_dry_run.sql`. After a local renumber, regenerate PDFs with `scripts/renumber-wo-pdfs.js` (dry-run default; refuses the live project).
