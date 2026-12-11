-- fleet_50_leave_unit.sql  — SAMPLE (not applied to the live database)
-- "Leave unit": a driver can take themselves off a unit the office assigned to them
-- (units.driver_id = them). Drivers cannot update public.units (units_update is admin-only),
-- so this is done by one small function that can change nothing else:
--   * only the signed-in, active member's own assignment (driver_id = auth.uid())
--   * only sets driver_id to null (plus updated_at); every other unit field stays as it is
--   * does nothing if the unit is assigned to someone else, to nobody, or is deleted
--   * an older "leave" made offline does not undo a newer office change (same last-write-wins
--     rule as fleet_stamp: skipped when p_left_at is before the unit's updated_at)
-- The driver's own "My equipment today" pick (driver_equipment) is cleared by the app itself;
-- drivers may already change only their own row there.
-- Safe to run twice.

create or replace function public.leave_unit(p_unit_id uuid, p_left_at timestamptz default null)
returns boolean
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); n int;
begin
  if uid is null or not public.is_member() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.units
     set driver_id = null, updated_at = now()
   where id = p_unit_id
     and driver_id = uid
     and not deleted
     and (p_left_at is null or updated_at is null or updated_at <= p_left_at);
  get diagnostics n = row_count;
  return n > 0;
end $$;

-- units_lease_guard keeps a lease admin from changing driver_id on his own units. A lease admin is
-- also a driver, so let through exactly one change: clearing his OWN driver_id and nothing else.
create or replace function public.units_lease_guard()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_admin() or not public.is_lease_admin() then return new; end if;
  if tg_op = 'INSERT' then
    new.owner_id := auth.uid(); new.driver_id := null; new.report_separately := true;
  else
    if old.driver_id = auth.uid() and new.driver_id is null
       and (to_jsonb(new) - 'driver_id' - 'updated_at' - 'synced_at') = (to_jsonb(old) - 'driver_id' - 'updated_at' - 'synced_at') then
      return new;
    end if;
    new.owner_id := old.owner_id; new.driver_id := old.driver_id; new.report_separately := old.report_separately;
  end if;
  return new;
end $$;

revoke all on function public.leave_unit(uuid, timestamptz) from public, anon;
grant execute on function public.leave_unit(uuid, timestamptz) to authenticated;
