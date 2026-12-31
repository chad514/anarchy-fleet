-- fleet_68_engine_hours
-- NOT APPLIED to the live database. Do not run this on live until Chad approves.
--
-- Chad: "In our maintenance can you add an hours line by odometer".
-- Optional engine hours sit beside odometer on maintenance logs, work orders,
-- and the unit. Schedules may also be due by hours (whichever of km / date / hours
-- comes first). Drivers may see hours (no pricing). Safe to run twice.

alter table public.units add column if not exists engine_hours integer;
alter table public.maintenance_logs add column if not exists hours integer;
alter table public.work_orders add column if not exists hours integer;
alter table public.maintenance_schedules add column if not exists interval_hours integer;
alter table public.maintenance_schedules add column if not exists last_done_hours integer;

-- A log entry against a schedule moves that schedule's "last done" forward,
-- and a higher odometer or engine-hours reading updates the unit.
create or replace function public.apply_log_effects() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.deleted then
    return new;
  end if;
  if new.schedule_id is not null then
    update public.maintenance_schedules s set
      last_done_date  = case when s.last_done_date is null or new.date >= s.last_done_date then new.date else s.last_done_date end,
      last_done_km    = case when new.odometer is not null and (s.last_done_km is null or new.odometer >= s.last_done_km)
                              and (s.last_done_date is null or new.date >= s.last_done_date)
                             then new.odometer else s.last_done_km end,
      last_done_hours = case when new.hours is not null and (s.last_done_hours is null or new.hours >= s.last_done_hours)
                              and (s.last_done_date is null or new.date >= s.last_done_date)
                             then new.hours else s.last_done_hours end,
      updated_at      = greatest(now(), s.updated_at)
    where s.id = new.schedule_id and s.unit_id = new.unit_id;
  end if;
  if new.odometer is not null then
    update public.units u set odometer = new.odometer, updated_at = greatest(now(), u.updated_at)
    where u.id = new.unit_id and (u.odometer is null or u.odometer < new.odometer);
  end if;
  if new.hours is not null then
    update public.units u set engine_hours = new.hours, updated_at = greatest(now(), u.updated_at)
    where u.id = new.unit_id and (u.engine_hours is null or u.engine_hours < new.hours);
  end if;
  return new;
end $$;

-- Completing: every picked service gets "last done" = completed date (and the odometer / hours),
-- only moved forward, the same rule as a maintenance entry (apply_log_effects).
create or replace function public.work_order_completed_effects() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status <> 'completed' or new.deleted or (tg_op = 'UPDATE' and old.status = 'completed') then
    return new;
  end if;
  update public.maintenance_schedules s set
    last_done_date  = case when s.last_done_date is null or coalesce(new.completed_on, current_date) >= s.last_done_date then coalesce(new.completed_on, current_date) else s.last_done_date end,
    last_done_km    = case when new.odometer is not null and (s.last_done_km is null or new.odometer >= s.last_done_km)
                            and (s.last_done_date is null or coalesce(new.completed_on, current_date) >= s.last_done_date)
                           then new.odometer else s.last_done_km end,
    last_done_hours = case when new.hours is not null and (s.last_done_hours is null or new.hours >= s.last_done_hours)
                            and (s.last_done_date is null or coalesce(new.completed_on, current_date) >= s.last_done_date)
                           then new.hours else s.last_done_hours end,
    updated_at      = greatest(now(), s.updated_at)
  where s.id = any (new.schedule_ids) and s.unit_id = new.unit_id and not s.deleted;
  if new.odometer is not null then
    update public.units u set odometer = new.odometer, updated_at = greatest(now(), u.updated_at)
    where u.id = new.unit_id and (u.odometer is null or u.odometer < new.odometer);
  end if;
  if new.hours is not null then
    update public.units u set engine_hours = new.hours, updated_at = greatest(now(), u.updated_at)
    where u.id = new.unit_id and (u.engine_hours is null or u.engine_hours < new.hours);
  end if;
  return new;
end $$;
