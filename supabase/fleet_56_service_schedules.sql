-- fleet_56_service_schedules  (SAMPLE - not applied to the live database)
-- Schedule 1 (oil change & grease) and Schedule 2 (grease) service schedules, built on the existing maintenance_schedules table.
--   maintenance_schedules.schedule_kind   's1' / 's2' marks a Schedule 1 / Schedule 2 row (null = an ordinary schedule, as before)
--   maintenance_schedules.interval_months  interval in months (existing schedules keep interval_days)
--   settings.service_schedules             editable checklist items + default intervals per unit type (no costs)
--   work_orders.service_checklist          the checklist snapshot + ticks of the service(s) on that work order (no costs)
-- No reminders: Schedule 1 / 2 rows are left out of the reminders / dashboard Maintenance list by the app (Chad 2026-12-16).

alter table public.maintenance_schedules add column if not exists schedule_kind text;
alter table public.maintenance_schedules add column if not exists interval_months integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'maintenance_schedules_kind_chk') then
    alter table public.maintenance_schedules add constraint maintenance_schedules_kind_chk
      check (schedule_kind is null or schedule_kind in ('s1', 's2'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'maintenance_schedules_months_chk') then
    alter table public.maintenance_schedules add constraint maintenance_schedules_months_chk
      check (interval_months is null or (interval_months >= 1 and interval_months <= 120));
  end if;
end $$;
create unique index if not exists schedules_unit_kind_uidx on public.maintenance_schedules (unit_id, schedule_kind)
  where schedule_kind is not null and not deleted;

alter table public.settings add column if not exists service_schedules jsonb not null default '{}'::jsonb;
alter table public.work_orders add column if not exists service_checklist jsonb not null default '[]'::jsonb;
