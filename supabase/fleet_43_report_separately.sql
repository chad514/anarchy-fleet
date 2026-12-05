-- fleet_43_report_separately
-- Approved by Chad 2026-12-05 12:32 (America/Winnipeg) and applied live.
-- Chad (2026-12-05): "keep everything to do with that truck [C855] separate in reporting on my reports like revenue,
-- but leave it so he [Braden Fiesel] can still pull his reports."
--
-- ONLY ADDS one switch on a unit: units.report_separately (default false). A unit with the switch on is left out of the
-- company revenue / ticket totals and shown in its own "<unit> - reported separately" section instead. Nothing is
-- deleted, hidden or moved: tickets, rates, pay, statements, maintenance and everyone's access stay exactly as they are.
-- Units are already admin-only to change (units_update policy), so a driver cannot flip it.
-- No existing function, view or policy is touched. Safe to run twice.

alter table public.units add column if not exists report_separately boolean not null default false;

-- Chad asked for C855 (Braden's truck). The fleet_stamp trigger bumps synced_at so every device picks it up on its next sync.
update public.units
   set report_separately = true,
       updated_at = now()
 where unit_number = 'C855'
   and report_separately is distinct from true;
