-- ---------------------------------------------------------------------------
-- fleet_17_delete_employee
-- Admins can permanently remove an employee's login and profile. Historical
-- records (tickets, inspections, FLHAs, incidents, sign-offs, logs) are kept
-- and show a stored name. FKs that used to CASCADE or block the delete are
-- SET NULL. The last active admin cannot be deleted (trigger).
-- ---------------------------------------------------------------------------

alter table public.load_tickets add column if not exists driver_name text;
alter table public.load_tickets add column if not exists approved_by_name text;
alter table public.maintenance_logs add column if not exists created_by_name text;
alter table public.defects add column if not exists reported_by_name text;
alter table public.defects add column if not exists repaired_by_name text;
alter table public.tickets add column if not exists worker_name text;
alter table public.incidents add column if not exists reported_by_name text;
alter table public.incidents add column if not exists worker_names text[];
alter table public.training_records add column if not exists worker_name text;
alter table public.course_attempts add column if not exists worker_name text;
alter table public.worker_records add column if not exists worker_name text;

-- Backfill names from the live profile (do not overwrite a name already stored)
update public.load_tickets t
   set driver_name = coalesce(nullif(btrim(t.driver_name), ''), p.full_name, p.email)
  from public.profiles p
 where t.driver_id = p.id and coalesce(nullif(btrim(t.driver_name), ''), '') = '';
update public.load_tickets t
   set approved_by_name = coalesce(nullif(btrim(t.approved_by_name), ''), p.full_name, p.email)
  from public.profiles p
 where t.approved_by = p.id and coalesce(nullif(btrim(t.approved_by_name), ''), '') = '';
update public.maintenance_logs t
   set created_by_name = coalesce(nullif(btrim(t.created_by_name), ''), p.full_name, p.email)
  from public.profiles p
 where t.created_by = p.id and coalesce(nullif(btrim(t.created_by_name), ''), '') = '';
update public.defects t
   set reported_by_name = coalesce(nullif(btrim(t.reported_by_name), ''), p.full_name, p.email)
  from public.profiles p
 where t.reported_by = p.id and coalesce(nullif(btrim(t.reported_by_name), ''), '') = '';
update public.defects t
   set repaired_by_name = coalesce(nullif(btrim(t.repaired_by_name), ''), p.full_name, p.email)
  from public.profiles p
 where t.repaired_by = p.id and coalesce(nullif(btrim(t.repaired_by_name), ''), '') = '';
update public.tickets t
   set worker_name = coalesce(nullif(btrim(t.worker_name), ''), p.full_name, p.email)
  from public.profiles p
 where t.worker_id = p.id and coalesce(nullif(btrim(t.worker_name), ''), '') = '';
update public.incidents t
   set reported_by_name = coalesce(nullif(btrim(t.reported_by_name), ''), p.full_name, p.email)
  from public.profiles p
 where t.reported_by = p.id and coalesce(nullif(btrim(t.reported_by_name), ''), '') = '';
update public.incidents i
   set worker_names = sub.names
  from (
    select i2.id,
           array_agg(coalesce(nullif(btrim(nm.n), ''), nullif(btrim(p.full_name), ''), p.email, '') order by ids.ord) as names
      from public.incidents i2
      cross join unnest(i2.worker_ids) with ordinality as ids(id, ord)
      left join unnest(coalesce(i2.worker_names, array[]::text[])) with ordinality as nm(n, ord) on nm.ord = ids.ord
      left join public.profiles p on p.id = ids.id
     group by i2.id
  ) sub
 where i.id = sub.id
   and i.worker_ids is not null and cardinality(i.worker_ids) > 0
   and (i.worker_names is null or cardinality(i.worker_names) = 0);
update public.training_records t
   set worker_name = coalesce(nullif(btrim(t.worker_name), ''), p.full_name, p.email)
  from public.profiles p
 where t.worker_id = p.id and coalesce(nullif(btrim(t.worker_name), ''), '') = '';
update public.course_attempts t
   set worker_name = coalesce(nullif(btrim(t.worker_name), ''), p.full_name, p.email)
  from public.profiles p
 where t.worker_id = p.id and coalesce(nullif(btrim(t.worker_name), ''), '') = '';
update public.worker_records t
   set worker_name = coalesce(nullif(btrim(t.worker_name), ''), p.full_name, p.email)
  from public.profiles p
 where t.worker_id = p.id and coalesce(nullif(btrim(t.worker_name), ''), '') = '';

-- Point historical FKs at ON DELETE SET NULL and allow the column to be null
do $$
declare
  rec record;
begin
  for rec in
    select * from (values
      ('load_tickets',          'driver_id',    'load_tickets_driver_id_fkey',    true),
      ('acknowledgements',      'worker_id',    'acknowledgements_worker_id_fkey', true),
      ('course_attempts',       'worker_id',    'course_attempts_worker_id_fkey',  true),
      ('hazard_assessments',    'worker_id',    'hazard_assessments_worker_id_fkey', true),
      ('incidents',             'reported_by',  'incidents_reported_by_fkey',     true),
      ('tickets',               'worker_id',    'tickets_worker_id_fkey',         true),
      ('training_records',      'worker_id',    'training_records_worker_id_fkey', true),
      ('worker_records',        'worker_id',    'worker_records_worker_id_fkey',  true),
      ('customer_axle_rates',   'created_by',   'customer_axle_rates_created_by_fkey', false)
    ) as t(tab, col, con, drop_nn)
  loop
    execute format('alter table public.%I drop constraint if exists %I', rec.tab, rec.con);
    if rec.drop_nn then
      execute format('alter table public.%I alter column %I drop not null', rec.tab, rec.col);
    end if;
    execute format(
      'alter table public.%I add constraint %I foreign key (%I) references public.profiles (id) on delete set null',
      rec.tab, rec.con, rec.col
    );
  end loop;
end $$;

-- Before a profile row is removed, stamp names onto history and refuse the last admin
create or replace function public.snapshot_and_guard_profile_delete()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  nm text;
begin
  if old.role = 'admin'
     and not exists (
       select 1 from public.profiles
        where id <> old.id and role = 'admin' and active and not deleted
     ) then
    raise exception 'You cannot remove the last active admin.'
      using errcode = 'P0001';
  end if;

  -- So lock/guard triggers allow SET NULL and name snapshots in this statement
  perform set_config('fleet.deleting_profile', '1', true);

  nm := coalesce(nullif(btrim(old.full_name), ''), old.email, 'Deleted employee');

  -- Stamp names and clear FKs here. Updating a child in a BEFORE DELETE
  -- trigger on profiles leaves a new row version that ON DELETE SET NULL
  -- does not rewrite, so the FK would fail unless we SET NULL ourselves.
  update public.load_tickets
     set driver_name = coalesce(nullif(btrim(driver_name), ''), nm),
         driver_id = null
   where driver_id = old.id;
  update public.load_tickets
     set approved_by_name = coalesce(nullif(btrim(approved_by_name), ''), nm),
         approved_by = null
   where approved_by = old.id;
  update public.maintenance_logs
     set created_by_name = coalesce(nullif(btrim(created_by_name), ''), nm),
         created_by = null
   where created_by = old.id;
  update public.defects
     set reported_by_name = coalesce(nullif(btrim(reported_by_name), ''), nm),
         reported_by = null
   where reported_by = old.id;
  update public.defects
     set repaired_by_name = coalesce(nullif(btrim(repaired_by_name), ''), nm),
         repaired_by = null
   where repaired_by = old.id;
  update public.tickets
     set worker_name = coalesce(nullif(btrim(worker_name), ''), nm),
         worker_id = null
   where worker_id = old.id;
  update public.incidents
     set reported_by_name = coalesce(nullif(btrim(reported_by_name), ''), nm),
         reported_by = null
   where reported_by = old.id;
  update public.incidents i
     set worker_names = (
       select array_agg(
                coalesce(nullif(btrim(nm2.n), ''), case when ids.id = old.id then nm else null end, '')
                order by ids.ord
              )
         from unnest(i.worker_ids) with ordinality as ids(id, ord)
         left join unnest(coalesce(i.worker_names, array[]::text[])) with ordinality as nm2(n, ord)
           on nm2.ord = ids.ord
     )
   where old.id = any (i.worker_ids);
  update public.training_records
     set worker_name = coalesce(nullif(btrim(worker_name), ''), nm),
         worker_id = null
   where worker_id = old.id;
  update public.course_attempts
     set worker_name = coalesce(nullif(btrim(worker_name), ''), nm),
         worker_id = null
   where worker_id = old.id;
  update public.worker_records
     set worker_name = coalesce(nullif(btrim(worker_name), ''), nm),
         worker_id = null
   where worker_id = old.id;
  update public.inspections
     set driver_name = coalesce(nullif(btrim(driver_name), ''), nm),
         driver_id = null
   where driver_id = old.id;
  update public.hazard_assessments
     set signer_name = coalesce(nullif(btrim(signer_name), ''), nm),
         worker_id = null
   where worker_id = old.id;
  update public.acknowledgements
     set signer_name = coalesce(nullif(btrim(signer_name), ''), nm),
         worker_id = null
   where worker_id = old.id;
  update public.meetings
     set leader_name = coalesce(nullif(btrim(leader_name), ''), nm),
         leader_id = null
   where leader_id = old.id;

  return old;
end $$;

drop trigger if exists snapshot_and_guard_profile_delete on public.profiles;
create trigger snapshot_and_guard_profile_delete
  before delete on public.profiles
  for each row execute function public.snapshot_and_guard_profile_delete();

revoke execute on function public.snapshot_and_guard_profile_delete() from public, anon, authenticated;

-- Lock/guard triggers would otherwise undo ON DELETE SET NULL (they copy
-- the old driver/worker id back). Skip them while a profile is being removed
-- (session flag set by snapshot_and_guard_profile_delete).
create or replace function public.inspection_lock() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('fleet.deleting_profile', true), '') = '1' then return new; end if;
  new.kind := old.kind;            new.unit_id := old.unit_id;         new.trailer_ids := old.trailer_ids;
  new.driver_id := old.driver_id;  new.driver_name := old.driver_name; new.inspected_at := old.inspected_at;
  new.odometer := old.odometer;    new.location := old.location;       new.latitude := old.latitude;
  new.longitude := old.longitude;  new.items := old.items;             new.result := old.result;
  new.certified := old.certified;  new.signature_path := old.signature_path; new.photo_paths := old.photo_paths;
  new.created_at := old.created_at;
  return new;
end $$;

create or replace function public.ticket_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('fleet.deleting_profile', true), '') = '1' then return new; end if;
  if not public.is_admin() then
    new.verified := false; new.verified_by := null;
    if tg_op = 'UPDATE' then new.worker_id := old.worker_id; new.created_by := old.created_by; end if;
  end if;
  return new;
end $$;

create or replace function public.corrective_action_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('fleet.deleting_profile', true), '') = '1' then return new; end if;
  if not public.is_admin() then
    if new.status = 'closed' and old.status <> 'closed' then
      raise exception 'Only an admin can close a corrective action' using errcode = '42501';
    end if;
    new.source_type := old.source_type; new.source_id := old.source_id; new.title := old.title;
    new.description := old.description; new.owner_id := old.owner_id;   new.due_date := old.due_date;
    new.priority := old.priority;       new.closed_at := old.closed_at; new.closed_by := old.closed_by;
    new.created_by := old.created_by;   new.deleted := old.deleted;     new.created_at := old.created_at;
  end if;
  return new;
end $$;

create or replace function public.hazard_lock() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('fleet.deleting_profile', true), '') = '1' then return new; end if;
  if not public.is_admin() then
    new.worker_id := old.worker_id; new.done_at := old.done_at; new.job := old.job; new.location := old.location;
    new.latitude := old.latitude;   new.longitude := old.longitude; new.unit_id := old.unit_id; new.hazards := old.hazards;
    new.ppe := old.ppe; new.other_controls := old.other_controls; new.crew := old.crew; new.check_in_plan := old.check_in_plan;
    new.signer_name := old.signer_name; new.signature_path := old.signature_path; new.deleted := old.deleted; new.created_at := old.created_at;
  end if;
  return new;
end $$;

create or replace function public.load_ticket_guard() returns trigger
language plpgsql set search_path = public as $$
declare
  r record;
  ok boolean := false;
begin
  if coalesce(current_setting('fleet.deleting_profile', true), '') = '1' then return new; end if;
  if not public.is_admin() then
    new.status := 'submitted'; new.approved_by := null; new.approved_at := null;
  elsif new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    select basis, rate_m3, rate_hour into r from public.load_ticket_rates where id = new.id and not deleted;
    if not found then
      select basis, rate_m3, rate_hour into r
      from public.lane_rates
      where not deleted
        and customer_key = lower(btrim(coalesce(new.customer, '')))
        and (from_key = '' or (nullif(btrim(coalesce(new.from_location, '')), '') is not null and from_key = lower(btrim(new.from_location))))
        and (to_key   = '' or (nullif(btrim(coalesce(new.to_location, '')),   '') is not null and to_key   = lower(btrim(new.to_location))))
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
        and customer_key = lower(btrim(coalesce(new.customer, '')))
        and (from_key = '' or (nullif(btrim(coalesce(new.from_location, '')), '') is not null and from_key = lower(btrim(new.from_location))))
        and (to_key   = '' or (nullif(btrim(coalesce(new.to_location, '')),   '') is not null and to_key   = lower(btrim(new.to_location))))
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
       where not deleted and customer_key = lower(btrim(new.customer)) and axles = new.axles;
    end if;
    if not found and nullif(btrim(coalesce(new.customer, '')), '') is not null then
      select basis, rate_m3, rate_hour into r from public.customer_rates
       where not deleted and not is_default and customer_key = lower(btrim(new.customer));
    end if;
    if not found then
      select basis, rate_m3, rate_hour into r from public.customer_rates where not deleted and is_default;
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
end $$;
