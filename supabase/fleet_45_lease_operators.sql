-- fleet_45_lease_operators
-- Approved by Chad 2026-12-05 (sample reviewed; his answers applied: any truck stays pickable for pre-trips, a lease admin approves loads and sets
-- rates on his own units only, adds his own units, and sees dollar amounts for his units' revenue).
-- Chad: "Braden is a lease op. ... put him as a lease op but be able to separate like you did revenue streams but also as a whole company
-- pull the analytics combined and print or export reports. Also I would like to give him his own admin side to be able to do everything I can
-- but only for his own equipment. I would like to be able to control everything and be able to overrule if needs be."
--
-- ONLY ADDS. Nothing is dropped and no existing policy or column is changed. Two functions get a small addition and behave exactly as before for
-- everyone else: ticket_on_separate_unit (fleet_44) also counts a unit owned by a lease operator as "reported separately" (no Anarchy % pay on it,
-- exactly as C855 is today), and load_ticket_guard gets one branch that only applies to a lease admin acting on a load on his own unit.
--   1. profiles.lease_operator  the admin marks a person as a lease operator (owner-operator who leases onto Anarchy).
--      profiles.lease_admin     the admin gives that lease operator a limited admin side for his own equipment. Off by default; the admin
--                               switches it on and off on the person's page (profiles stay admin-only to change).
--      units.owner_id           the lease operator who owns the unit. Only an admin can set or change it.
--   2. A lease admin (lease_operator AND lease_admin, active, not an admin) gets, through RLS:
--        read + edit: his own units (expiries, plates, notes, ...), their maintenance schedules and logs (with costs), defects / repairs (with
--                     repair costs), pre-trip inspections, binder / document slots and their files; he can add units of his own (auto-owned);
--        loads:       read the load tickets on his units (any driver) with their rates, set a rate on them and approve / un-approve them. Only the
--                     status and the rate can change, never the ticket itself, and only for loads on his own units (enforced here, not in the app);
--        read only:   the profiles of the drivers assigned to his units.
--      He is LIMITED (restrictive read policies that only apply to a lease admin) to his own equipment for maintenance, schedules, inspections,
--      binder docs and files. Units and open defects stay readable like for every driver, so the truck picker and the do-not-drive warning
--      work on any truck. Company rates, FSC tables, Nordic invoices, other drivers' pay and all company totals stay admin-only as before.
--      He cannot change a unit's owner, assigned driver or "report separately" switch.
--   3. Every change a lease admin makes to those tables (including approving a load and setting its rate) is written to public.lease_admin_changes (who, when, table, row, before, after).
--      Only an admin reads all of it; the admin can revert a change with admin_revert_lease_change(id). Admins keep full access to everything.
-- Safe to run twice.

alter table public.profiles add column if not exists lease_operator boolean not null default false;
alter table public.profiles add column if not exists lease_admin    boolean not null default false;
alter table public.units    add column if not exists owner_id uuid references public.profiles(id);
create index if not exists units_owner_idx on public.units(owner_id) where owner_id is not null;

-- ---------- helpers ----------
create or replace function public.is_lease_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active and not deleted and role <> 'admin' and lease_operator and lease_admin);
$$;
-- a unit the calling lease admin owns
create or replace function public.lease_unit(u uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select u is not null and public.is_lease_admin()
     and exists (select 1 from public.units x where x.id = u and x.owner_id = auth.uid() and not x.deleted);
$$;
-- what a lease admin may still read: his own units plus a unit he is assigned to drive (his normal driver views)
create or replace function public.lease_sees_unit(u uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.lease_unit(u) or (u is not null and public.unit_is_mine(u));
$$;
-- a load on one of his units: the truck is his, or no truck and the driver is assigned to one of his units (same rule as fleet_43)
create or replace function public.lease_ticket(p_unit uuid, p_driver uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_lease_admin() and (
    (p_unit is not null and exists (select 1 from public.units x where x.id = p_unit and x.owner_id = auth.uid() and not x.deleted))
    or (p_unit is null and p_driver is not null and exists (select 1 from public.units x where x.owner_id = auth.uid() and not x.deleted and x.driver_id = p_driver)));
$$;
-- a driver assigned to one of his units
create or replace function public.lease_driver(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p is not null and public.is_lease_admin()
     and exists (select 1 from public.units x where x.owner_id = auth.uid() and not x.deleted and x.driver_id = p);
$$;
create or replace function public.lease_log(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.maintenance_logs l where l.id = p and public.lease_unit(l.unit_id));
$$;
create or replace function public.lease_defect(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.defects d where d.id = p and public.lease_unit(d.unit_id));
$$;
create or replace function public.lease_folder(folder text) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  if folder is null or folder !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then return false; end if;
  return public.lease_sees_unit(folder::uuid);
end $$;
create or replace function public.lease_log_folder(folder text) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  if folder is null or folder !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then return false; end if;
  return public.lease_log(folder::uuid);
end $$;
revoke all on function public.is_lease_admin(), public.lease_unit(uuid), public.lease_sees_unit(uuid), public.lease_ticket(uuid, uuid), public.lease_driver(uuid),
  public.lease_log(uuid), public.lease_defect(uuid), public.lease_folder(text), public.lease_log_folder(text) from public, anon;
grant execute on function public.is_lease_admin(), public.lease_unit(uuid), public.lease_sees_unit(uuid), public.lease_ticket(uuid, uuid), public.lease_driver(uuid),
  public.lease_log(uuid), public.lease_defect(uuid), public.lease_folder(text), public.lease_log_folder(text) to authenticated;

-- ---------- a unit owned by a lease operator is reported separately and not paid by Anarchy (widens fleet_44) ----------
create or replace function public.ticket_on_separate_unit(p_unit uuid, p_driver uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.units u
     where not u.deleted
       and (u.report_separately or exists (select 1 from public.profiles o where o.id = u.owner_id and o.lease_operator))
       and ((p_unit is not null and u.id = p_unit)
         or (p_unit is null and p_driver is not null and u.driver_id = p_driver)));
$$;

-- ---------- 2. what a lease admin may do (permissive: only ADDS to what everyone already has) ----------
drop policy if exists units_lease_insert on public.units;
create policy units_lease_insert on public.units for insert to authenticated with check (public.is_lease_admin() and owner_id = auth.uid());
drop policy if exists units_lease_update on public.units;
create policy units_lease_update on public.units for update to authenticated using (public.lease_unit(id)) with check (public.is_lease_admin() and owner_id = auth.uid());

drop policy if exists schedules_lease_insert on public.maintenance_schedules;
create policy schedules_lease_insert on public.maintenance_schedules for insert to authenticated with check (public.lease_unit(unit_id));
drop policy if exists schedules_lease_update on public.maintenance_schedules;
create policy schedules_lease_update on public.maintenance_schedules for update to authenticated using (public.lease_unit(unit_id)) with check (public.lease_unit(unit_id));

drop policy if exists logs_lease_insert on public.maintenance_logs;
create policy logs_lease_insert on public.maintenance_logs for insert to authenticated with check (public.lease_unit(unit_id));
drop policy if exists logs_lease_update on public.maintenance_logs;
create policy logs_lease_update on public.maintenance_logs for update to authenticated using (public.lease_unit(unit_id)) with check (public.lease_unit(unit_id));

drop policy if exists log_costs_lease_select on public.maintenance_log_costs;
create policy log_costs_lease_select on public.maintenance_log_costs for select to authenticated using (public.lease_log(id));
drop policy if exists log_costs_lease_insert on public.maintenance_log_costs;
create policy log_costs_lease_insert on public.maintenance_log_costs for insert to authenticated with check (public.lease_log(id));
drop policy if exists log_costs_lease_update on public.maintenance_log_costs;
create policy log_costs_lease_update on public.maintenance_log_costs for update to authenticated using (public.lease_log(id)) with check (public.lease_log(id));

drop policy if exists defects_lease_update on public.defects;
create policy defects_lease_update on public.defects for update to authenticated using (public.lease_unit(unit_id)) with check (public.lease_unit(unit_id));
drop policy if exists defect_costs_lease_select on public.defect_repair_costs;
create policy defect_costs_lease_select on public.defect_repair_costs for select to authenticated using (public.lease_defect(id));
drop policy if exists defect_costs_lease_insert on public.defect_repair_costs;
create policy defect_costs_lease_insert on public.defect_repair_costs for insert to authenticated with check (public.lease_defect(id));
drop policy if exists defect_costs_lease_update on public.defect_repair_costs;
create policy defect_costs_lease_update on public.defect_repair_costs for update to authenticated using (public.lease_defect(id)) with check (public.lease_defect(id));

drop policy if exists inspections_lease_update on public.inspections;
create policy inspections_lease_update on public.inspections for update to authenticated using (public.lease_unit(unit_id)) with check (public.lease_unit(unit_id));

drop policy if exists binder_docs_lease_insert on public.binder_docs;
create policy binder_docs_lease_insert on public.binder_docs for insert to authenticated with check (public.lease_unit(unit_id));
drop policy if exists binder_docs_lease_update on public.binder_docs;
create policy binder_docs_lease_update on public.binder_docs for update to authenticated using (public.lease_unit(unit_id)) with check (public.lease_unit(unit_id));

drop policy if exists load_tickets_lease_read on public.load_tickets;
create policy load_tickets_lease_read on public.load_tickets for select to authenticated using (public.lease_ticket(unit_id, driver_id));
drop policy if exists load_ticket_rates_lease_read on public.load_ticket_rates;
create policy load_ticket_rates_lease_read on public.load_ticket_rates for select to authenticated
  using (exists (select 1 from public.load_tickets t where t.id = load_ticket_rates.id and not t.deleted and public.lease_ticket(t.unit_id, t.driver_id)));
grant select on public.load_ticket_rates to authenticated;

drop policy if exists profiles_lease_read on public.profiles;
create policy profiles_lease_read on public.profiles for select to authenticated using (public.lease_driver(id));

-- approving a load and setting its rate, on his own units only (the trigger below limits the change to the status)
create or replace function public.lease_ticket_id(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_lease_admin() and exists (select 1 from public.load_tickets t where t.id = p and not t.deleted and public.lease_ticket(t.unit_id, t.driver_id));
$$;
-- ... and a rate can only be changed while the load is not approved (un-approve it first; both steps are logged)
create or replace function public.lease_ticket_open(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.lease_ticket_id(p) and exists (select 1 from public.load_tickets t where t.id = p and t.status = 'submitted');
$$;
revoke all on function public.lease_ticket_id(uuid), public.lease_ticket_open(uuid) from public, anon;
grant execute on function public.lease_ticket_id(uuid), public.lease_ticket_open(uuid) to authenticated;
-- the app saves with insert ... on conflict do update, and Postgres checks the insert policy first: this passes only for a load that already exists on his unit
-- (a brand new load, or one on anyone else's unit, still fails), and the trigger then limits the change to the status
drop policy if exists load_tickets_lease_insert on public.load_tickets;
create policy load_tickets_lease_insert on public.load_tickets for insert to authenticated with check (public.lease_ticket_id(id));
drop policy if exists load_tickets_lease_update on public.load_tickets;
create policy load_tickets_lease_update on public.load_tickets for update to authenticated
  using (public.lease_ticket(unit_id, driver_id)) with check (public.lease_ticket(unit_id, driver_id));
drop policy if exists load_ticket_rates_lease_insert on public.load_ticket_rates;
create policy load_ticket_rates_lease_insert on public.load_ticket_rates for insert to authenticated
  with check (source in ('override', 'approved') and lane_id is null and public.lease_ticket_open(id));
drop policy if exists load_ticket_rates_lease_update on public.load_ticket_rates;
create policy load_ticket_rates_lease_update on public.load_ticket_rates for update to authenticated
  using (public.lease_ticket_open(id)) with check (source in ('override', 'approved') and lane_id is null and public.lease_ticket_open(id));
grant insert, update on public.load_ticket_rates to authenticated;

-- ---------- 2b. ... and nothing else: restrictive read policies that only bite for a lease admin ----------
-- (units and defects are NOT limited: every driver reads them, and the truck picker and its do-not-drive warning must work on any truck)
drop policy if exists schedules_lease_only on public.maintenance_schedules;
create policy schedules_lease_only on public.maintenance_schedules as restrictive for select to authenticated using (not public.is_lease_admin() or public.lease_sees_unit(unit_id));
drop policy if exists logs_lease_only on public.maintenance_logs;
create policy logs_lease_only on public.maintenance_logs as restrictive for select to authenticated using (not public.is_lease_admin() or public.lease_sees_unit(unit_id));
drop policy if exists inspections_lease_only on public.inspections;
create policy inspections_lease_only on public.inspections as restrictive for select to authenticated using (not public.is_lease_admin() or public.lease_sees_unit(unit_id) or driver_id = auth.uid());
drop policy if exists binder_docs_lease_only on public.binder_docs;
create policy binder_docs_lease_only on public.binder_docs as restrictive for select to authenticated using (not public.is_lease_admin() or public.lease_sees_unit(unit_id));
drop policy if exists driver_equipment_lease_only on public.driver_equipment;
create policy driver_equipment_lease_only on public.driver_equipment as restrictive for select to authenticated using (not public.is_lease_admin() or driver_id = auth.uid() or public.lease_driver(driver_id));

-- ... and he adds maintenance logs only on equipment he may see; pre-trips and defect reports on ANY truck stay as they are for every driver
drop policy if exists logs_lease_only_insert on public.maintenance_logs;
create policy logs_lease_only_insert on public.maintenance_logs as restrictive for insert to authenticated with check (not public.is_lease_admin() or public.lease_sees_unit(unit_id));

-- files: binder/<unit id>/... and logs/<log id>/... in the safety-files bucket
drop policy if exists binder_files_lease_only on storage.objects;
create policy binder_files_lease_only on storage.objects as restrictive for select to authenticated using (
  not (bucket_id = 'safety-files' and split_part(name, '/', 1) = 'binder') or not public.is_lease_admin() or public.lease_folder(split_part(name, '/', 2)));
drop policy if exists binder_files_lease_insert on storage.objects;
create policy binder_files_lease_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'safety-files' and split_part(name, '/', 1) = 'binder' and public.lease_folder(split_part(name, '/', 2)));
drop policy if exists log_files_lease_read on storage.objects;
create policy log_files_lease_read on storage.objects for select to authenticated using (
  bucket_id = 'safety-files' and split_part(name, '/', 1) = 'logs' and public.lease_log_folder(split_part(name, '/', 2)));
drop policy if exists log_files_lease_insert on storage.objects;
create policy log_files_lease_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'safety-files' and split_part(name, '/', 1) = 'logs' and public.lease_log_folder(split_part(name, '/', 2)));

-- a lease admin cannot change who owns a unit, who drives it, or the "report separately" switch; a unit he adds is his
create or replace function public.units_lease_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_admin() or not public.is_lease_admin() then return new; end if;
  if tg_op = 'INSERT' then
    new.owner_id := auth.uid(); new.driver_id := null; new.report_separately := true;
  else
    new.owner_id := old.owner_id; new.driver_id := old.driver_id; new.report_separately := old.report_separately;
  end if;
  return new;
end $$;
drop trigger if exists units_lease_guard on public.units;
create trigger units_lease_guard before insert or update on public.units for each row execute function public.units_lease_guard();

-- ---------- a lease admin can approve loads on his own units (everything else in this function is unchanged) ----------
CREATE OR REPLACE FUNCTION public.load_ticket_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  r record;
  ok boolean := false;
begin
  if coalesce(current_setting('fleet.deleting_profile', true), '') = '1' then return new; end if;
  -- fleet_45: an upsert (the app saves with insert ... on conflict do update) of a load that already exists on his own unit: leave the proposed row alone here,
  -- the update branch below then allows only a status change and decides it
  if tg_op = 'INSERT' and public.is_lease_admin() and exists (select 1 from public.load_tickets x where x.id = new.id and public.lease_ticket(x.unit_id, x.driver_id)) then
    return new;
  end if;
  -- fleet_45: a lease admin approving / un-approving a load on his own unit, using the rate set on that load (not the company rate cards, which he cannot read)
  if tg_op = 'UPDATE' and public.is_lease_admin() and public.lease_ticket(old.unit_id, old.driver_id) then
    if (to_jsonb(new) - 'status' - 'approved_by' - 'approved_at' - 'updated_at' - 'synced_at') is distinct from (to_jsonb(old) - 'status' - 'approved_by' - 'approved_at' - 'updated_at' - 'synced_at') then
      if not (old.driver_id is not distinct from auth.uid() and old.status = 'submitted') then   -- his own submitted ticket stays editable as a driver, below
        raise exception 'A lease admin can approve loads and set their rates, not edit them' using errcode = '42501';
      end if;
    elsif new.status = 'approved' then
      if old.status is distinct from 'approved' then
        select basis, rate_m3, rate_hour into r from public.load_ticket_rates where id = new.id and not deleted;
        if found then
          if r.basis = 'm3' then ok := r.rate_m3 is not null;
          elsif r.basis = 'hourly' then ok := r.rate_hour is not null;
          else ok := r.rate_m3 is not null or r.rate_hour is not null;
          end if;
        end if;
        if not ok then raise exception 'A rate must be set before this load can be approved' using errcode = '23514'; end if;
        new.approved_by := auth.uid(); new.approved_at := now();
      end if;
      return new;
    else
      new.status := 'submitted'; new.approved_by := null; new.approved_at := null;
      return new;
    end if;
  end if;
  if not public.is_admin() then
    new.status := 'submitted'; new.approved_by := null; new.approved_at := null;
  elsif new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    select basis, rate_m3, rate_hour into r from public.load_ticket_rates where id = new.id and not deleted;
    if not found then
      select basis, rate_m3, rate_hour into r
      from public.lane_rates
      where not deleted
        and public.rate_customer_key(customer) = public.rate_customer_key(new.customer)
        and (from_key = '' or (nullif(btrim(coalesce(new.from_location, '')), '') is not null and public.rate_loc_match(from_location, new.from_location)))
        and (to_key   = '' or (nullif(btrim(coalesce(new.to_location, '')),   '') is not null and public.rate_loc_match(to_location, new.to_location)))
        and new.axles is not null and axles = new.axles
      order by
        (case
           when from_key <> '' and to_key <> '' then 3
           when from_key <> '' or  to_key <> '' then 2
           else 1 end) desc,
        effective_date desc nulls last,
        created_at desc
      limit 1;
    end if;
    if not found then
      select basis, rate_m3, rate_hour into r
      from public.lane_rates
      where not deleted
        and public.rate_customer_key(customer) = public.rate_customer_key(new.customer)
        and (from_key = '' or (nullif(btrim(coalesce(new.from_location, '')), '') is not null and public.rate_loc_match(from_location, new.from_location)))
        and (to_key   = '' or (nullif(btrim(coalesce(new.to_location, '')),   '') is not null and public.rate_loc_match(to_location, new.to_location)))
        and axles is null
      order by
        (case
           when from_key <> '' and to_key <> '' then 3
           when from_key <> '' or  to_key <> '' then 2
           else 1 end) desc,
        effective_date desc nulls last,
        created_at desc
      limit 1;
    end if;
    if not found and new.axles is not null and nullif(btrim(coalesce(new.customer, '')), '') is not null then
      select basis, rate_m3, rate_hour into r from public.customer_axle_rates
       where not deleted and public.rate_customer_key(customer) = public.rate_customer_key(new.customer) and axles = new.axles;
    end if;
    if not found and nullif(btrim(coalesce(new.customer, '')), '') is not null then
      select basis, rate_m3, rate_hour into r from public.customer_rates
       where not deleted and not is_default and public.rate_customer_key(customer) = public.rate_customer_key(new.customer);
    end if;
    if not found then
      select basis, rate_m3, rate_hour into r from public.customer_rates where not deleted and is_default;
      if found then
        -- There is no default per-m³ rate. A default hourly rate may still approve.
        r.rate_m3 := null;
        if r.basis = 'm3' then r.basis := 'both'; end if;
      end if;
    end if;
    if found then
      if r.basis = 'm3' then ok := r.rate_m3 is not null;
      elsif r.basis = 'hourly' then ok := r.rate_hour is not null;
      else ok := r.rate_m3 is not null or r.rate_hour is not null;
      end if;
    end if;
    if not ok then
      raise exception 'A rate must be set before this ticket can be approved (customer: %)', coalesce(nullif(btrim(new.customer), ''), 'none')
        using errcode = '23514';
    end if;
    new.approved_by := coalesce(new.approved_by, auth.uid()); new.approved_at := coalesce(new.approved_at, now());
  elsif new.status = 'submitted' then
    new.approved_by := null; new.approved_at := null;
  end if;
  return new;
end $function$;
revoke execute on function public.load_ticket_guard() from public, anon, authenticated;

-- ---------- 3. change log: who changed what, and when, so the admin can review and overrule ----------
create table if not exists public.lease_admin_changes (
  id            uuid primary key default gen_random_uuid(),
  changed_at    timestamptz not null default now(),
  changed_by    uuid references public.profiles(id),
  changed_by_name text,
  table_name    text not null,
  row_id        uuid not null,
  unit_id       uuid,
  action        text not null check (action in ('insert', 'update')),
  old_row       jsonb,
  new_row       jsonb,
  reverted_at   timestamptz,
  reverted_by   uuid references public.profiles(id)
);
create index if not exists lease_admin_changes_at_idx on public.lease_admin_changes(changed_at desc);
alter table public.lease_admin_changes enable row level security;
drop policy if exists lease_changes_admin_read on public.lease_admin_changes;
create policy lease_changes_admin_read on public.lease_admin_changes for select to authenticated using (public.is_admin());
drop policy if exists lease_changes_own_read on public.lease_admin_changes;
create policy lease_changes_own_read on public.lease_admin_changes for select to authenticated using (changed_by = auth.uid());
revoke all on public.lease_admin_changes from anon, authenticated;
grant select on public.lease_admin_changes to authenticated;   -- written only by the trigger below, never by a client

create or replace function public.lease_audit() returns trigger
language plpgsql security definer set search_path = public as $$
declare j jsonb := to_jsonb(new); u uuid;
begin
  if not public.is_lease_admin() then return null; end if;
  u := case when tg_table_name = 'units' then new.id
            when tg_table_name = 'maintenance_log_costs' then (select l.unit_id from public.maintenance_logs l where l.id = new.id)
            when tg_table_name = 'defect_repair_costs' then (select d.unit_id from public.defects d where d.id = new.id)
            when tg_table_name = 'load_ticket_rates' then (select t.unit_id from public.load_tickets t where t.id = new.id)
            else nullif(j ->> 'unit_id', '') ::uuid end;
  -- his own pre-trips, defect reports and odometer updates on other trucks, and the load tickets he submits as a driver, are his normal driver work, not admin changes
  if tg_table_name in ('inspections', 'defects', 'units') and not public.lease_unit(u) then return null; end if;
  if tg_table_name = 'load_tickets' and tg_op = 'INSERT' then return null; end if;
  if tg_op = 'UPDATE' and (to_jsonb(old) - 'updated_at' - 'synced_at') = (j - 'updated_at' - 'synced_at') then return null; end if;
  insert into public.lease_admin_changes (changed_by, changed_by_name, table_name, row_id, unit_id, action, old_row, new_row)
  values (auth.uid(), (select full_name from public.profiles where id = auth.uid()), tg_table_name, new.id, u, lower(tg_op),
          case when tg_op = 'UPDATE' then to_jsonb(old) end, j);
  return null;
end $$;
do $$ declare t text; begin
  foreach t in array array['units', 'maintenance_schedules', 'maintenance_logs', 'maintenance_log_costs', 'defects', 'defect_repair_costs', 'inspections', 'binder_docs', 'load_tickets', 'load_ticket_rates'] loop
    execute format('drop trigger if exists zz_lease_audit on public.%I', t);
    execute format('create trigger zz_lease_audit after insert or update on public.%I for each row execute function public.lease_audit()', t);
  end loop;
end $$;

-- the admin overrules: put the row back the way it was (an edit) or remove what was added (soft delete). Logged on the change itself.
create or replace function public.admin_revert_lease_change(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.lease_admin_changes; cols text;
begin
  if not public.is_admin() then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into c from public.lease_admin_changes where id = p_id for update;
  if not found then raise exception 'change not found'; end if;
  if c.reverted_at is not null then return jsonb_build_object('ok', true, 'already', true); end if;
  if c.table_name not in ('units', 'maintenance_schedules', 'maintenance_logs', 'maintenance_log_costs', 'defects', 'defect_repair_costs', 'inspections', 'binder_docs', 'load_tickets', 'load_ticket_rates') then
    raise exception 'cannot revert %', c.table_name;
  end if;
  if c.table_name = 'load_ticket_rates' and c.action = 'insert' and exists (select 1 from public.load_tickets t where t.id = c.row_id and t.status = 'approved') then
    raise exception 'Undo the approval of that load first' using errcode = '23514';
  end if;
  if c.action = 'insert' then
    execute format('update public.%I set deleted = true, updated_at = now() where id = $1', c.table_name) using c.row_id;
  else
    select string_agg(format('%I', a.attname), ', ') into cols
      from pg_attribute a
     where a.attrelid = ('public.' || c.table_name)::regclass and a.attnum > 0 and not a.attisdropped
       and a.attname not in ('id', 'created_at', 'updated_at', 'synced_at') and c.old_row ? a.attname;
    execute format('update public.%1$I t set (%2$s) = (select %2$s from jsonb_populate_record(null::public.%1$I, $1)), updated_at = now() where t.id = $2', c.table_name, cols)
      using c.old_row, c.row_id;
  end if;
  update public.lease_admin_changes set reverted_at = now(), reverted_by = auth.uid() where id = p_id;
  return jsonb_build_object('ok', true, 'table', c.table_name, 'row_id', c.row_id);
end $$;
revoke all on function public.admin_revert_lease_change(uuid) from public, anon;
grant execute on function public.admin_revert_lease_change(uuid) to authenticated;
revoke all on function public.lease_audit(), public.units_lease_guard() from public, anon, authenticated;

-- ---------- C855: Braden Fiesel is the lease operator who owns it (data; skipped where that profile does not exist) ----------
update public.profiles set lease_operator = true, updated_at = now()
 where id = 'e4e9a7a7-3a73-4dde-8930-cda52a3b3efd' and not lease_operator;
update public.units set owner_id = 'e4e9a7a7-3a73-4dde-8930-cda52a3b3efd', updated_at = now()
 where unit_number = 'C855' and owner_id is distinct from 'e4e9a7a7-3a73-4dde-8930-cda52a3b3efd'
   and exists (select 1 from public.profiles p where p.id = 'e4e9a7a7-3a73-4dde-8930-cda52a3b3efd');
-- Chad approved switching lease admin on for Braden (he can switch it off again on Braden's Users page).
update public.profiles set lease_admin = true, updated_at = now()
 where id = 'e4e9a7a7-3a73-4dde-8930-cda52a3b3efd' and lease_operator and not lease_admin;
