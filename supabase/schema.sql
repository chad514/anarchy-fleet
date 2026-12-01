-- =====================================================================
-- Anarchy Logistics Ltd · Fleet Manager (shared / offline-sync edition)
-- Supabase database schema. Paste this whole file into the Supabase
-- SQL Editor (Dashboard > SQL Editor > New query) and click "Run".
-- It is safe to run again later: it only creates what is missing and
-- replaces functions, triggers and policies with the current version.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tables
--    Every shared table has:
--      id          uuid made on the phone/computer (so rows can be made offline)
--      deleted     soft delete flag (rows are never really removed, so the
--                  delete can reach every device)
--      updated_at  when the change was made on the device. Used for
--                  last-write-wins: an older change never overwrites a newer one.
--      synced_at   set by the server whenever a row changes. Devices ask for
--                  "everything with synced_at after my last sync".
-- ---------------------------------------------------------------------

create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  email       text,
  full_name   text,
  role        text not null default 'employee' check (role in ('admin', 'employee')),
  active      boolean not null default false,          -- false = waiting for an admin to approve
  deleted     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  synced_at   timestamptz not null default now()
);

-- E-mail addresses an admin has pre-approved. When someone signs up with one
-- of these addresses they become active straight away with the given role.
create table if not exists public.invites (
  email       text primary key check (email = lower(email)),
  full_name   text,
  role        text not null default 'employee' check (role in ('admin', 'employee')),
  invited_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);

create table if not exists public.units (
  id                    uuid primary key default gen_random_uuid(),
  unit_number           text not null,
  type                  text not null default 'truck' check (type in ('truck', 'trailer')),
  make                  text,
  model                 text,
  year                  integer,
  vin                   text,
  plate                 text,
  province              text not null default 'AB',
  status                text not null default 'active' check (status in ('active', 'out_of_service', 'sold')),
  driver_id             uuid references public.profiles (id) on delete set null,
  odometer              integer,
  insurer               text,
  insurance_policy      text,
  insurance_expiry      date,
  registration_expiry   date,
  cvip_inspection_date  date,
  cvip_expiry           date,
  notes                 text,
  deleted               boolean not null default false,
  created_by            uuid default auth.uid(),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  synced_at             timestamptz not null default now()
);

create table if not exists public.maintenance_schedules (
  id              uuid primary key default gen_random_uuid(),
  unit_id         uuid not null references public.units (id) on delete cascade,
  name            text not null,
  interval_km     integer,
  interval_days   integer,
  last_done_date  date,
  last_done_km    integer,
  notes           text,
  deleted         boolean not null default false,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  synced_at       timestamptz not null default now()
);

create table if not exists public.maintenance_logs (
  id           uuid primary key default gen_random_uuid(),
  unit_id      uuid not null references public.units (id) on delete cascade,
  schedule_id  uuid references public.maintenance_schedules (id) on delete set null,
  entry_type   text not null default 'maintenance' check (entry_type in ('maintenance', 'inspection', 'note')),
  date         date not null,
  odometer     integer,
  work_done    text not null,
  cost         numeric(12, 2),
  shop         text,
  deleted      boolean not null default false,
  created_by   uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  synced_at    timestamptz not null default now()
);

-- One row only (id = 'company'): name, colours, logo and reminder windows.
create table if not exists public.settings (
  id             text primary key default 'company' check (id = 'company'),
  company_name   text not null default 'Anarchy Logistics Ltd',
  primary_color  text not null default '#ac322e',
  header_color   text not null default '#2b2b2b',
  logo           text not null default '',   -- '' = built-in logo, 'none' = hidden, otherwise a data: URL or https:// URL (e.g. Supabase Storage)
  logo_mode      text not null default 'header' check (logo_mode in ('header', 'watermark', 'both')),
  window_1_days  integer not null default 30,
  window_2_days  integer not null default 60,
  km_window_1    integer not null default 1000,
  km_window_2    integer not null default 3000,
  deleted        boolean not null default false,
  updated_at     timestamptz not null default now(),
  synced_at      timestamptz not null default now()
);
alter table public.settings add column if not exists hide_no_pretrip boolean not null default false;  -- hide the "No pre-trip today" list
insert into public.settings (id) values ('company') on conflict (id) do nothing;

create index if not exists units_synced_idx      on public.units (synced_at);
create index if not exists schedules_synced_idx  on public.maintenance_schedules (synced_at);
create index if not exists schedules_unit_idx    on public.maintenance_schedules (unit_id);
create index if not exists logs_synced_idx       on public.maintenance_logs (synced_at);
create index if not exists logs_unit_idx         on public.maintenance_logs (unit_id);
create index if not exists profiles_synced_idx   on public.profiles (synced_at);
create index if not exists settings_synced_idx   on public.settings (synced_at);

-- ---------------------------------------------------------------------
-- 2. updated_at / synced_at trigger with last-write-wins
-- ---------------------------------------------------------------------
create or replace function public.fleet_stamp() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    -- Last write wins: if this change was made on a device BEFORE the version
    -- we already have, ignore it (the row is left unchanged).
    if new.updated_at is not null and old.updated_at is not null and new.updated_at < old.updated_at then
      return null;
    end if;
  end if;
  -- Missing or wildly-in-the-future device clocks are replaced by server time.
  if new.updated_at is null or new.updated_at > now() + interval '10 minutes' then
    new.updated_at := now();
  end if;
  new.synced_at := clock_timestamp();
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['profiles', 'units', 'maintenance_schedules', 'maintenance_logs', 'settings'] loop
    execute format('drop trigger if exists fleet_stamp on public.%I', t);
    execute format('create trigger fleet_stamp before insert or update on public.%I for each row execute function public.fleet_stamp()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 3. Who is who
-- ---------------------------------------------------------------------
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active and not deleted);
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active and not deleted and role = 'admin');
$$;

-- New sign-up: the very first account becomes the admin. An address an admin
-- pre-approved (invites) is active right away. Anyone else waits for approval.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  inv public.invites%rowtype;
  no_admin boolean;
begin
  perform pg_advisory_xact_lock(4242);  -- two sign-ups at once cannot both become "first admin"
  select not exists (select 1 from public.profiles where role = 'admin' and active and not deleted) into no_admin;
  select * into inv from public.invites where email = lower(new.email);
  insert into public.profiles (id, email, full_name, role, active)
  values (
    new.id,
    lower(new.email),
    coalesce(nullif(inv.full_name, ''), nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(new.email, '@', 1)),
    case when no_admin then 'admin' else coalesce(inv.role, 'employee') end,
    no_admin or inv.email is not null
  )
  on conflict (id) do nothing;
  if inv.email is not null then
    delete from public.invites where email = inv.email;
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Never lock everyone out: the last active admin cannot be demoted or disabled.
create or replace function public.protect_last_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.role = 'admin' and old.active and not old.deleted
     and (new.role <> 'admin' or not new.active or new.deleted)
     and not exists (select 1 from public.profiles
                     where id <> old.id and role = 'admin' and active and not deleted) then
    raise exception 'You cannot remove the last active admin.' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists protect_last_admin on public.profiles;
create trigger protect_last_admin before update on public.profiles
  for each row execute function public.protect_last_admin();

-- ---------------------------------------------------------------------
-- 4. Side effects done by the server (so they also work for employees,
--    who may only add log entries)
-- ---------------------------------------------------------------------

-- A log entry against a schedule moves that schedule's "last done" forward,
-- and a higher odometer reading updates the unit.
create or replace function public.apply_log_effects() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.deleted then
    return new;
  end if;
  if new.schedule_id is not null then
    update public.maintenance_schedules s set
      last_done_date = case when s.last_done_date is null or new.date >= s.last_done_date then new.date else s.last_done_date end,
      last_done_km   = case when new.odometer is not null and (s.last_done_km is null or new.odometer >= s.last_done_km)
                             and (s.last_done_date is null or new.date >= s.last_done_date)
                            then new.odometer else s.last_done_km end,
      updated_at     = greatest(now(), s.updated_at)
    where s.id = new.schedule_id and s.unit_id = new.unit_id;
  end if;
  if new.odometer is not null then
    update public.units u set odometer = new.odometer, updated_at = greatest(now(), u.updated_at)
    where u.id = new.unit_id and (u.odometer is null or u.odometer < new.odometer);
  end if;
  return new;
end $$;

drop trigger if exists apply_log_effects on public.maintenance_logs;
create trigger apply_log_effects after insert on public.maintenance_logs
  for each row execute function public.apply_log_effects();

-- Soft-deleting a unit also soft-deletes its schedules and log entries.
create or replace function public.cascade_unit_delete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.deleted and not old.deleted then
    update public.maintenance_schedules set deleted = true, updated_at = greatest(now(), updated_at) where unit_id = new.id and not deleted;
    update public.maintenance_logs      set deleted = true, updated_at = greatest(now(), updated_at) where unit_id = new.id and not deleted;
    if to_regclass('public.defects') is not null then
      update public.defects set deleted = true, updated_at = greatest(now(), updated_at) where unit_id = new.id and not deleted;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists cascade_unit_delete on public.units;
create trigger cascade_unit_delete after update of deleted on public.units
  for each row execute function public.cascade_unit_delete();

-- ---------------------------------------------------------------------
-- 5. Row Level Security
--    Signed-in, approved users can read everything.
--    Employees can only ADD log entries (maintenance, inspection, note) as themselves.
--    Admins can do everything.
-- ---------------------------------------------------------------------
alter table public.profiles              enable row level security;
alter table public.invites               enable row level security;
alter table public.units                 enable row level security;
alter table public.maintenance_schedules enable row level security;
alter table public.maintenance_logs      enable row level security;
alter table public.settings              enable row level security;

do $$
declare r record;
begin
  for r in select policyname, tablename from pg_policies
           where schemaname = 'public'
             and tablename in ('profiles', 'invites', 'units', 'maintenance_schedules', 'maintenance_logs', 'settings') loop
    execute format('drop policy if exists %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- profiles: members see everyone; you can always see your own row (to know you are waiting for approval)
create policy profiles_read   on public.profiles for select to authenticated using (public.is_member() or id = (select auth.uid()));
create policy profiles_admin_update on public.profiles for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy profiles_admin_delete on public.profiles for delete to authenticated using (public.is_admin());

create policy invites_admin on public.invites for all to authenticated using (public.is_admin()) with check (public.is_admin());

create policy units_read   on public.units for select to authenticated using (public.is_member());
create policy units_insert on public.units for insert to authenticated with check (public.is_admin());
create policy units_update on public.units for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy units_delete on public.units for delete to authenticated using (public.is_admin());

create policy schedules_read   on public.maintenance_schedules for select to authenticated using (public.is_member());
create policy schedules_insert on public.maintenance_schedules for insert to authenticated with check (public.is_admin());
create policy schedules_update on public.maintenance_schedules for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy schedules_delete on public.maintenance_schedules for delete to authenticated using (public.is_admin());

create policy logs_read   on public.maintenance_logs for select to authenticated using (public.is_member());
create policy logs_insert on public.maintenance_logs for insert to authenticated
  with check (public.is_admin() or (public.is_member() and created_by = (select auth.uid()) and not deleted));
create policy logs_update on public.maintenance_logs for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy logs_delete on public.maintenance_logs for delete to authenticated using (public.is_admin());

create policy settings_read   on public.settings for select to authenticated using (public.is_member());
create policy settings_insert on public.settings for insert to authenticated with check (public.is_admin());
create policy settings_update on public.settings for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- Table privileges (Supabase normally grants these already; repeated here to be explicit).
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.profiles, public.invites, public.units,
  public.maintenance_schedules, public.maintenance_logs, public.settings to authenticated;
revoke all on public.profiles, public.invites, public.units,
  public.maintenance_schedules, public.maintenance_logs, public.settings from anon;
grant execute on function public.is_member(), public.is_admin() to authenticated;

-- =====================================================================
-- 6. Trip inspections (pre-trip / post-trip) and defects
--    Checklist items follow NSC Standard 13, Schedule 1 (as used in Alberta).
-- =====================================================================
create table if not exists public.inspections (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null default 'pre_trip' check (kind in ('pre_trip', 'post_trip')),
  unit_id         uuid not null references public.units (id) on delete cascade,   -- the truck / tractor
  trailer_ids     uuid[] not null default '{}',                                     -- trailers inspected with it
  driver_id       uuid default auth.uid() references public.profiles (id) on delete set null,
  driver_name     text not null,                                                    -- typed name (signature)
  inspected_at    timestamptz not null default now(),
  odometer        integer,
  location        text,
  latitude        double precision,
  longitude       double precision,
  items           jsonb not null default '[]'::jsonb,  -- [{key,label,status: ok|minor|major|na, note, unit_id, photos:[path]}]
  result          text not null default 'ok' check (result in ('ok', 'minor', 'major')),
  certified       boolean not null default false,
  signature_path  text,                                -- drawn signature (PNG) in the inspection-photos bucket
  photo_paths     text[] not null default '{}',
  repair_note     text,                                -- the only thing an admin can add after submit
  deleted         boolean not null default false,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  synced_at       timestamptz not null default now()
);

create table if not exists public.defects (
  id             uuid primary key default gen_random_uuid(),
  inspection_id  uuid references public.inspections (id) on delete cascade,
  unit_id        uuid not null references public.units (id) on delete cascade,
  item_key       text not null,
  item_label     text not null,
  severity       text not null check (severity in ('minor', 'major')),
  note           text,
  photo_paths    text[] not null default '{}',
  status         text not null default 'open' check (status in ('open', 'repaired')),
  reported_by    uuid default auth.uid() references public.profiles (id) on delete set null,
  reported_at    timestamptz not null default now(),
  repaired_at    date,
  repair_note    text,
  repair_cost    numeric(12, 2),
  repaired_by    uuid references public.profiles (id) on delete set null,
  log_id         uuid references public.maintenance_logs (id) on delete set null,  -- maintenance entry made for the repair
  deleted        boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  synced_at      timestamptz not null default now()
);

create index if not exists inspections_synced_idx on public.inspections (synced_at);
create index if not exists inspections_unit_idx   on public.inspections (unit_id, inspected_at);
create index if not exists defects_synced_idx     on public.defects (synced_at);
create index if not exists defects_unit_idx       on public.defects (unit_id, status);

drop trigger if exists fleet_stamp on public.inspections;
create trigger fleet_stamp before insert or update on public.inspections for each row execute function public.fleet_stamp();
drop trigger if exists fleet_stamp on public.defects;
create trigger fleet_stamp before insert or update on public.defects for each row execute function public.fleet_stamp();

-- A submitted inspection can never be changed. Only the admin repair note and the deleted flag can change.
create or replace function public.inspection_lock() returns trigger
language plpgsql set search_path = public as $$
begin
  new.kind := old.kind;            new.unit_id := old.unit_id;         new.trailer_ids := old.trailer_ids;
  new.driver_id := old.driver_id;  new.driver_name := old.driver_name; new.inspected_at := old.inspected_at;
  new.odometer := old.odometer;    new.location := old.location;       new.latitude := old.latitude;
  new.longitude := old.longitude;  new.items := old.items;             new.result := old.result;
  new.certified := old.certified;  new.signature_path := old.signature_path; new.photo_paths := old.photo_paths;
  new.created_at := old.created_at;
  return new;
end $$;
drop trigger if exists inspection_lock on public.inspections;
create trigger inspection_lock before update on public.inspections for each row execute function public.inspection_lock();

-- The odometer from an inspection raises the truck's odometer (drivers cannot edit units themselves).
create or replace function public.apply_inspection_effects() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not new.deleted and new.odometer is not null then
    update public.units u set odometer = new.odometer, updated_at = greatest(now(), u.updated_at)
    where u.id = new.unit_id and (u.odometer is null or u.odometer < new.odometer);
  end if;
  return new;
end $$;
drop trigger if exists apply_inspection_effects on public.inspections;
create trigger apply_inspection_effects after insert on public.inspections
  for each row execute function public.apply_inspection_effects();

alter table public.inspections enable row level security;
alter table public.defects     enable row level security;
do $$
declare r record;
begin
  for r in select policyname, tablename from pg_policies where schemaname = 'public' and tablename in ('inspections', 'defects') loop
    execute format('drop policy if exists %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- Everyone approved can read all inspections and defects (same as units).
-- Drivers can ADD their own signed inspections and open defects; only admins can change or delete them.
create policy inspections_read   on public.inspections for select to authenticated using (public.is_member());
create policy inspections_insert on public.inspections for insert to authenticated
  with check (public.is_admin() or (public.is_member() and driver_id = (select auth.uid()) and certified and not deleted));
create policy inspections_update on public.inspections for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy inspections_delete on public.inspections for delete to authenticated using (public.is_admin());

create policy defects_read   on public.defects for select to authenticated using (public.is_member());
create policy defects_insert on public.defects for insert to authenticated
  with check (public.is_admin() or (public.is_member() and reported_by = (select auth.uid()) and status = 'open' and not deleted));
create policy defects_update on public.defects for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy defects_delete on public.defects for delete to authenticated using (public.is_admin());

grant select, insert, update, delete on public.inspections, public.defects to authenticated;
revoke all on public.inspections, public.defects from anon;

-- ---------------------------------------------------------------------
-- 6b. Driver equipment: the truck and trailers a driver picked for today
--     One row per driver (the app uses the driver's own user id as the row id, so every
--     device of that driver edits the same row). The admin's "assigned driver" on units is separate.
-- ---------------------------------------------------------------------
create table if not exists public.driver_equipment (
  id           uuid primary key default gen_random_uuid(),
  driver_id    uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  truck_id     uuid references public.units (id) on delete set null,
  trailer_ids  uuid[] not null default '{}',
  selected_at  timestamptz not null default now(),
  deleted      boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  synced_at    timestamptz not null default now()
);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'driver_equipment_max_trailers') then
    alter table public.driver_equipment add constraint driver_equipment_max_trailers check (cardinality(trailer_ids) <= 2);
  end if;
end $$;
create unique index if not exists driver_equipment_driver_uidx on public.driver_equipment (driver_id) where not deleted;
create index if not exists driver_equipment_synced_idx on public.driver_equipment (synced_at);
drop trigger if exists fleet_stamp on public.driver_equipment;
create trigger fleet_stamp before insert or update on public.driver_equipment for each row execute function public.fleet_stamp();

alter table public.driver_equipment enable row level security;
do $$
declare r record;
begin
  for r in select policyname from pg_policies where schemaname = 'public' and tablename = 'driver_equipment' loop
    execute format('drop policy if exists %I on public.driver_equipment', r.policyname);
  end loop;
end $$;
-- Everyone approved can see who is running what. Drivers add/change only their own row; admins can do everything.
create policy driver_equipment_read   on public.driver_equipment for select to authenticated using (public.is_member());
create policy driver_equipment_insert on public.driver_equipment for insert to authenticated
  with check (public.is_admin() or (public.is_member() and driver_id = (select auth.uid())));
create policy driver_equipment_update on public.driver_equipment for update to authenticated
  using (public.is_admin() or (public.is_member() and driver_id = (select auth.uid())))
  with check (public.is_admin() or (public.is_member() and driver_id = (select auth.uid())));
create policy driver_equipment_delete on public.driver_equipment for delete to authenticated using (public.is_admin());
grant select, insert, update, delete on public.driver_equipment to authenticated;
revoke all on public.driver_equipment from anon;

-- ---------------------------------------------------------------------
-- 7. Private Storage bucket for defect photos and signatures
--    Files are stored as <inspection id>/<item>-<n>.jpg and <inspection id>/signature.png
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('inspection-photos', 'inspection-photos', false, 5242880, array['image/jpeg', 'image/png'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists fleet_photos_read   on storage.objects;
drop policy if exists fleet_photos_insert on storage.objects;
drop policy if exists fleet_photos_update on storage.objects;
drop policy if exists fleet_photos_delete on storage.objects;
create policy fleet_photos_read   on storage.objects for select to authenticated using (bucket_id = 'inspection-photos' and public.is_member());
create policy fleet_photos_insert on storage.objects for insert to authenticated with check (bucket_id = 'inspection-photos' and public.is_member());
create policy fleet_photos_update on storage.objects for update to authenticated using (bucket_id = 'inspection-photos' and public.is_admin());
create policy fleet_photos_delete on storage.objects for delete to authenticated using (bucket_id = 'inspection-photos' and public.is_admin());

-- ---------------------------------------------------------------------
-- 8. Hardening (Supabase security / performance advisors)
-- ---------------------------------------------------------------------
-- Trigger functions are never meant to be called through the API (/rest/v1/rpc/...).
revoke execute on function public.handle_new_user(), public.protect_last_admin(), public.apply_log_effects(),
  public.cascade_unit_delete(), public.apply_inspection_effects(), public.fleet_stamp(), public.inspection_lock()
  from public, anon, authenticated;
-- The role helpers are used by the security rules of signed-in users only; signed-out visitors don't need them.
revoke execute on function public.is_member(), public.is_admin() from public, anon;
grant execute on function public.is_member(), public.is_admin() to authenticated;

-- Indexes for foreign keys (faster joins and deletes)
create index if not exists defects_inspection_idx        on public.defects (inspection_id);
create index if not exists defects_log_idx               on public.defects (log_id);
create index if not exists defects_reported_by_idx       on public.defects (reported_by);
create index if not exists defects_repaired_by_idx       on public.defects (repaired_by);
create index if not exists driver_equipment_truck_idx    on public.driver_equipment (truck_id);
create index if not exists inspections_driver_idx        on public.inspections (driver_id);
create index if not exists invites_invited_by_idx        on public.invites (invited_by);
create index if not exists logs_created_by_idx           on public.maintenance_logs (created_by);
create index if not exists logs_schedule_idx             on public.maintenance_logs (schedule_id);
create index if not exists units_driver_idx              on public.units (driver_id);

-- Done. Next: Authentication > Providers > Email must be enabled (it is by default).
