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
  type                  text not null default 'truck' check (type in ('truck', 'trailer', 'light')),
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
  shop         text,
  file_paths   text[] not null default '{}',  -- admin-only invoice/PDF attachments (storage: logs/<log id>/)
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
  if new.email is not null then
    select * into inv from public.invites where email = lower(new.email);
  end if;
  insert into public.profiles (id, email, full_name, role, active)
  values (
    new.id,
    lower(new.email),
    coalesce(nullif(inv.full_name, ''), nullif(new.raw_user_meta_data ->> 'full_name', ''), nullif(split_part(new.email, '@', 1), '')),
    case when no_admin then 'admin' else coalesce(inv.role, 'employee') end,
    no_admin or inv.email is not null
  )
  on conflict (id) do update
    set email = coalesce(nullif(lower(excluded.email), ''), public.profiles.email),
        full_name = coalesce(nullif(public.profiles.full_name, ''), excluded.full_name),
        updated_at = now(),
        synced_at = now();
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
-- (fleet_49 below lets an employee also insert a defect they reported and already filed as repaired)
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

-- =====================================================================
-- 9. Safety & compliance (workers): worker records, tickets, policies /
--    procedures / SDS library with read-and-sign, bulletins, safety
--    meetings, hazard assessments (FLHA), incidents, corrective actions,
--    training courses with quizzes and completion records.
--    Same sync rules as above: client-made UUIDs, soft delete, synced_at.
-- =====================================================================
alter table public.settings add column if not exists required_tickets text[];   -- ticket types every worker must hold (e.g. TDG, WHMIS 2015, Hours of Service (HOS))

-- One row per worker (the app uses the worker's own user id as the row id).
create table if not exists public.worker_records (
  id                 uuid primary key default gen_random_uuid(),
  worker_id          uuid not null references public.profiles (id) on delete cascade,
  position           text,
  phone              text,
  emergency_contact  text,
  emergency_phone    text,
  hire_date          date,
  licence_number     text,
  licence_class      text,
  licence_province   text not null default 'AB',
  licence_expiry     date,
  air_brake          boolean not null default false,
  medical_expiry     date,
  abstract_date      date,           -- date of the last driver's abstract on file (reviewed yearly)
  notes              text,
  deleted            boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  synced_at          timestamptz not null default now()
);
create unique index if not exists worker_records_worker_uidx on public.worker_records (worker_id) where not deleted;

-- Tickets / certificates (TDG, WHMIS 2015, H2S Alive, First Aid, CSO ...)
create table if not exists public.tickets (
  id            uuid primary key default gen_random_uuid(),
  worker_id     uuid not null references public.profiles (id) on delete cascade,
  ticket_type   text not null,
  title         text,
  issuer        text,
  ticket_number text,
  issued_on     date,
  expires_on    date,
  photo_paths   text[] not null default '{}',
  verified      boolean not null default false,   -- an admin checked the card / certificate
  verified_by   uuid references public.profiles (id) on delete set null,
  notes         text,
  created_by    uuid default auth.uid() references public.profiles (id) on delete set null,
  deleted       boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  synced_at     timestamptz not null default now()
);

-- Policies, safe job procedures, SDS sheets and other documents.
create table if not exists public.documents (
  id                uuid primary key default gen_random_uuid(),
  category          text not null default 'policy' check (category in ('policy', 'procedure', 'sds', 'form', 'other', 'legislation')),
  title             text not null,
  code              text,
  body              text,
  file_path         text,           -- PDF in the private "safety-files" bucket
  link_url          text,
  version           integer not null default 1 check (version > 0),
  revised_on        date,
  published         boolean not null default false,
  requires_signoff  boolean not null default false,
  audience          text not null default 'all' check (audience in ('all', 'employee', 'admin', 'selected')),
  assigned_to       uuid[] not null default '{}',
  product           text,           -- SDS: product name
  supplier          text,           -- SDS: supplier / manufacturer
  sds_revision      date,           -- SDS: revision date printed on the sheet
  jurisdiction      text,           -- legislation: canada / alberta / bc
  created_by        uuid default auth.uid() references public.profiles (id) on delete set null,
  deleted           boolean not null default false,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  synced_at         timestamptz not null default now()
);

create table if not exists public.bulletins (
  id               uuid primary key default gen_random_uuid(),
  title            text not null,
  body             text,
  priority         text not null default 'info' check (priority in ('info', 'important', 'urgent')),
  published        boolean not null default false,
  published_at     timestamptz,
  expires_on       date,
  requires_ack     boolean not null default true,
  audience         text not null default 'all' check (audience in ('all', 'employee', 'admin', 'selected')),
  assigned_to      uuid[] not null default '{}',
  attachment_path  text,
  created_by       uuid default auth.uid() references public.profiles (id) on delete set null,
  deleted          boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  synced_at        timestamptz not null default now()
);

-- Read-and-sign of a document version, or acknowledgement of a bulletin.
create table if not exists public.acknowledgements (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('document', 'bulletin')),
  item_id         uuid not null,
  version         integer not null default 1,
  worker_id       uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  signer_name     text,
  signed_at       timestamptz not null default now(),
  signature_path  text,
  deleted         boolean not null default false,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  synced_at       timestamptz not null default now()
);
create unique index if not exists acknowledgements_once_uidx on public.acknowledgements (kind, item_id, version, worker_id) where not deleted;

-- Safety meetings / toolbox talks. attendees = [{worker_id, name, signature_path, signed_at}]
create table if not exists public.meetings (
  id                 uuid primary key default gen_random_uuid(),
  meeting_type       text not null default 'toolbox' check (meeting_type in ('toolbox', 'safety_meeting', 'orientation', 'other')),
  held_at            timestamptz not null default now(),
  topic              text not null,
  location           text,
  leader_id          uuid references public.profiles (id) on delete set null,
  leader_name        text,
  notes              text,
  hazards_discussed  text,
  attachment_paths   text[] not null default '{}',
  attendees          jsonb not null default '[]',
  created_by         uuid default auth.uid() references public.profiles (id) on delete set null,
  deleted            boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  synced_at          timestamptz not null default now()
);

-- Field-level hazard assessments. hazards = [{key, label, control}]
create table if not exists public.hazard_assessments (
  id              uuid primary key default gen_random_uuid(),
  worker_id       uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  done_at         timestamptz not null default now(),
  job             text not null,
  location        text,
  latitude        double precision,
  longitude       double precision,
  unit_id         uuid references public.units (id) on delete set null,
  hazards         jsonb not null default '[]',
  ppe             text[] not null default '{}',
  other_controls  text,
  crew            text,
  check_in_plan   text,
  signer_name     text,
  signature_path  text,
  status          text not null default 'open' check (status in ('open', 'closed')),
  closed_at       timestamptz,
  close_note      text,
  deleted         boolean not null default false,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  synced_at       timestamptz not null default now()
);

create table if not exists public.incidents (
  id                    uuid primary key default gen_random_uuid(),
  reported_by           uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  reported_at           timestamptz not null default now(),
  occurred_at           timestamptz not null,
  incident_type         text not null default 'near_miss' check (incident_type in ('injury', 'near_miss', 'vehicle_collision', 'property_damage', 'spill', 'fire', 'other')),
  location              text,
  latitude              double precision,
  longitude             double precision,
  unit_id               uuid references public.units (id) on delete set null,
  worker_ids            uuid[] not null default '{}',
  other_people          text,
  description           text not null,
  injury                boolean not null default false,
  injury_detail         text,
  treatment             text not null default 'none' check (treatment in ('none', 'first_aid', 'medical_aid', 'lost_time', 'fatality')),
  immediate_actions     text,
  witnesses             text,
  photo_paths           text[] not null default '{}',
  status                text not null default 'reported' check (status in ('reported', 'investigating', 'closed')),
  severity              text check (severity in ('low', 'medium', 'high', 'critical')),
  investigated_by       uuid references public.profiles (id) on delete set null,
  root_cause            text,
  contributing_factors  text,
  investigation_notes   text,
  ohs_reportable        boolean not null default false,
  wcb_reported          boolean not null default false,
  closed_at             timestamptz,
  closed_by             uuid references public.profiles (id) on delete set null,
  deleted               boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  synced_at             timestamptz not null default now()
);

create table if not exists public.corrective_actions (
  id               uuid primary key default gen_random_uuid(),
  source_type      text not null default 'other' check (source_type in ('incident', 'inspection', 'hazard', 'meeting', 'audit', 'other')),
  source_id        uuid,
  title            text not null,
  description      text,
  owner_id         uuid references public.profiles (id) on delete set null,
  due_date         date,
  priority         text not null default 'medium' check (priority in ('low', 'medium', 'high')),
  status           text not null default 'open' check (status in ('open', 'in_progress', 'done', 'closed')),
  completed_at     timestamptz,
  completion_note  text,
  closed_at        timestamptz,
  closed_by        uuid references public.profiles (id) on delete set null,
  created_by       uuid default auth.uid() references public.profiles (id) on delete set null,
  deleted          boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  synced_at        timestamptz not null default now()
);

-- Training courses. questions = [{q, options: [..]}]; the right answers live in course_keys (admins only).
create table if not exists public.courses (
  id               uuid primary key default gen_random_uuid(),
  title            text not null,
  description      text,
  content          text,
  link_url         text,
  file_path        text,
  questions        jsonb not null default '[]',
  pass_mark        integer not null default 80 check (pass_mark between 0 and 100),
  renewal_months   integer check (renewal_months is null or renewal_months > 0),
  required         boolean not null default false,
  audience         text not null default 'all' check (audience in ('all', 'employee', 'admin', 'selected')),
  assigned_to      uuid[] not null default '{}',
  published        boolean not null default false,
  version          integer not null default 1 check (version > 0),
  created_by       uuid default auth.uid() references public.profiles (id) on delete set null,
  deleted          boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  synced_at        timestamptz not null default now()
);
create table if not exists public.course_keys (
  id          uuid primary key references public.courses (id) on delete cascade,   -- = course id
  answers     integer[] not null default '{}',
  deleted     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  synced_at   timestamptz not null default now()
);
create table if not exists public.course_attempts (
  id            uuid primary key default gen_random_uuid(),
  course_id     uuid not null references public.courses (id) on delete cascade,
  version       integer not null default 1,
  worker_id     uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  answers       integer[] not null default '{}',
  submitted_at  timestamptz not null default now(),
  score         integer,          -- set by the server
  passed        boolean,          -- set by the server
  deleted       boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  synced_at     timestamptz not null default now()
);
create table if not exists public.training_records (
  id            uuid primary key default gen_random_uuid(),
  worker_id     uuid not null references public.profiles (id) on delete cascade,
  course_id     uuid references public.courses (id) on delete set null,
  title         text not null,
  completed_on  date not null,
  expires_on    date,
  score         integer,
  attempt_id    uuid references public.course_attempts (id) on delete set null,
  source        text not null default 'manual' check (source in ('course', 'manual')),
  notes         text,
  created_by    uuid default auth.uid() references public.profiles (id) on delete set null,
  deleted       boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  synced_at     timestamptz not null default now()
);
create unique index if not exists training_records_attempt_uidx on public.training_records (attempt_id) where attempt_id is not null;

-- sync cursor + foreign-key indexes
create index if not exists worker_records_synced_idx      on public.worker_records (synced_at);
create index if not exists tickets_synced_idx             on public.tickets (synced_at);
create index if not exists tickets_worker_idx             on public.tickets (worker_id);
create index if not exists tickets_verified_by_idx        on public.tickets (verified_by);
create index if not exists tickets_created_by_idx         on public.tickets (created_by);
create index if not exists documents_synced_idx           on public.documents (synced_at);
create index if not exists documents_created_by_idx       on public.documents (created_by);
create index if not exists bulletins_synced_idx           on public.bulletins (synced_at);
create index if not exists bulletins_created_by_idx       on public.bulletins (created_by);
create index if not exists acknowledgements_synced_idx    on public.acknowledgements (synced_at);
create index if not exists acknowledgements_worker_idx    on public.acknowledgements (worker_id);
create index if not exists meetings_synced_idx            on public.meetings (synced_at);
create index if not exists meetings_leader_idx            on public.meetings (leader_id);
create index if not exists meetings_created_by_idx        on public.meetings (created_by);
create index if not exists hazard_assessments_synced_idx  on public.hazard_assessments (synced_at);
create index if not exists hazard_assessments_worker_idx  on public.hazard_assessments (worker_id);
create index if not exists hazard_assessments_unit_idx    on public.hazard_assessments (unit_id);
create index if not exists incidents_synced_idx           on public.incidents (synced_at);
create index if not exists incidents_reported_by_idx      on public.incidents (reported_by);
create index if not exists incidents_unit_idx             on public.incidents (unit_id);
create index if not exists incidents_investigated_by_idx  on public.incidents (investigated_by);
create index if not exists incidents_closed_by_idx        on public.incidents (closed_by);
create index if not exists corrective_actions_synced_idx  on public.corrective_actions (synced_at);
create index if not exists corrective_actions_owner_idx   on public.corrective_actions (owner_id);
create index if not exists corrective_actions_closed_by_idx  on public.corrective_actions (closed_by);
create index if not exists corrective_actions_created_by_idx on public.corrective_actions (created_by);
create index if not exists courses_synced_idx             on public.courses (synced_at);
create index if not exists courses_created_by_idx         on public.courses (created_by);
create index if not exists course_keys_synced_idx         on public.course_keys (synced_at);
create index if not exists course_attempts_synced_idx     on public.course_attempts (synced_at);
create index if not exists course_attempts_course_idx     on public.course_attempts (course_id);
create index if not exists course_attempts_worker_idx     on public.course_attempts (worker_id);
create index if not exists training_records_synced_idx    on public.training_records (synced_at);
create index if not exists training_records_worker_idx    on public.training_records (worker_id);
create index if not exists training_records_course_idx    on public.training_records (course_id);
create index if not exists training_records_created_by_idx on public.training_records (created_by);

do $$
declare t text;
begin
  foreach t in array array['worker_records', 'tickets', 'documents', 'bulletins', 'acknowledgements', 'meetings', 'hazard_assessments',
                           'incidents', 'corrective_actions', 'courses', 'course_keys', 'course_attempts', 'training_records'] loop
    execute format('drop trigger if exists fleet_stamp on public.%I', t);
    execute format('create trigger fleet_stamp before insert or update on public.%I for each row execute function public.fleet_stamp()', t);
  end loop;
end $$;

-- ---- server-side rules (so they also hold if someone calls the API directly) ----
-- Only admins can mark a ticket as verified; a worker's own change clears the check.
create or replace function public.ticket_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if not public.is_admin() then
    new.verified := false; new.verified_by := null;
    if tg_op = 'UPDATE' then new.worker_id := old.worker_id; new.created_by := old.created_by; end if;
  end if;
  return new;
end $$;
drop trigger if exists ticket_guard on public.tickets;
create trigger ticket_guard before insert or update on public.tickets for each row execute function public.ticket_guard();

-- A worker's incident report starts as "reported"; only admins fill in the investigation.
create or replace function public.incident_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if not public.is_admin() then
    new.status := 'reported'; new.severity := null; new.investigated_by := null; new.root_cause := null;
    new.contributing_factors := null; new.investigation_notes := null; new.ohs_reportable := false;
    new.wcb_reported := false; new.closed_at := null; new.closed_by := null;
  end if;
  return new;
end $$;
drop trigger if exists incident_guard on public.incidents;
create trigger incident_guard before insert on public.incidents for each row execute function public.incident_guard();

-- The person a corrective action is assigned to may only move it along (open / in progress / done)
-- and add a completion note. Closing (verifying) it is for admins.
create or replace function public.corrective_action_guard() returns trigger
language plpgsql set search_path = public as $$
begin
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
drop trigger if exists corrective_action_guard on public.corrective_actions;
create trigger corrective_action_guard before update on public.corrective_actions for each row execute function public.corrective_action_guard();

-- A signed hazard assessment can only be closed out by its author afterwards.
create or replace function public.hazard_lock() returns trigger
language plpgsql set search_path = public as $$
begin
  if not public.is_admin() then
    new.worker_id := old.worker_id; new.done_at := old.done_at; new.job := old.job; new.location := old.location;
    new.latitude := old.latitude;   new.longitude := old.longitude; new.unit_id := old.unit_id; new.hazards := old.hazards;
    new.ppe := old.ppe; new.other_controls := old.other_controls; new.crew := old.crew; new.check_in_plan := old.check_in_plan;
    new.signer_name := old.signer_name; new.signature_path := old.signature_path; new.deleted := old.deleted; new.created_at := old.created_at;
  end if;
  return new;
end $$;
drop trigger if exists hazard_lock on public.hazard_assessments;
create trigger hazard_lock before update on public.hazard_assessments for each row execute function public.hazard_lock();

-- Quiz marking happens on the server (workers never download the answer key).
create or replace function public.grade_attempt() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  c public.courses%rowtype;
  k integer[];
  n integer; right_answers integer := 0; i integer;
begin
  select * into c from public.courses where id = new.course_id;
  select answers into k from public.course_keys where id = new.course_id and not deleted;
  n := jsonb_array_length(coalesce(c.questions, '[]'::jsonb));
  if n = 0 then
    new.score := 100;
  else
    for i in 1 .. n loop
      if k is not null and coalesce(array_length(new.answers, 1), 0) >= i and new.answers[i] is not distinct from k[i] then right_answers := right_answers + 1; end if;
    end loop;
    new.score := round(100.0 * right_answers / n);
  end if;
  new.passed := c.id is not null and new.score >= coalesce(c.pass_mark, 80);
  new.version := coalesce(c.version, new.version);
  return new;
end $$;
drop trigger if exists grade_attempt on public.course_attempts;
create trigger grade_attempt before insert on public.course_attempts for each row execute function public.grade_attempt();

-- A passed quiz issues the completion record (with its renewal date).
create or replace function public.issue_completion() returns trigger
language plpgsql security definer set search_path = public as $$
declare c public.courses%rowtype; done date;
begin
  if new.passed and not new.deleted then
    select * into c from public.courses where id = new.course_id;
    done := (new.submitted_at at time zone 'America/Edmonton')::date;
    insert into public.training_records (worker_id, course_id, title, completed_on, expires_on, score, attempt_id, source, created_by)
    values (new.worker_id, new.course_id, c.title, done,
            case when c.renewal_months is null then null else (done + make_interval(months => c.renewal_months))::date end,
            new.score, new.id, 'course', new.worker_id)
    on conflict do nothing;
  end if;
  return new;
end $$;
drop trigger if exists issue_completion on public.course_attempts;
create trigger issue_completion after insert on public.course_attempts for each row execute function public.issue_completion();

-- ---- Row Level Security for the safety & compliance tables ----
--  * everyone approved reads published content (documents, bulletins, courses) and all meetings
--  * workers read their own records (worker record, tickets, sign-offs, FLHAs, incidents they reported,
--    corrective actions assigned to them, quiz attempts, training records); admins read everything
--  * workers can create their own FLHAs, incidents, signatures, quiz attempts and acknowledgements
--  * admins can do everything
do $$
declare t text;
begin
  foreach t in array array['worker_records', 'tickets', 'documents', 'bulletins', 'acknowledgements', 'meetings', 'hazard_assessments',
                           'incidents', 'corrective_actions', 'courses', 'course_keys', 'course_attempts', 'training_records'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;
do $$
declare r record;
begin
  for r in select policyname, tablename from pg_policies where schemaname = 'public'
           and tablename in ('worker_records', 'tickets', 'documents', 'bulletins', 'acknowledgements', 'meetings', 'hazard_assessments',
                             'incidents', 'corrective_actions', 'courses', 'course_keys', 'course_attempts', 'training_records') loop
    execute format('drop policy if exists %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;

-- worker records: own row or admin
create policy worker_records_read   on public.worker_records for select to authenticated
  using (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
create policy worker_records_insert on public.worker_records for insert to authenticated
  with check (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
create policy worker_records_update on public.worker_records for update to authenticated
  using (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())))
  with check (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
create policy worker_records_delete on public.worker_records for delete to authenticated using (public.is_admin());

-- tickets: workers add and update their own (an admin verifies them)
create policy tickets_read   on public.tickets for select to authenticated
  using (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
create policy tickets_insert on public.tickets for insert to authenticated
  with check (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
create policy tickets_update on public.tickets for update to authenticated
  using (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())))
  with check (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
create policy tickets_delete on public.tickets for delete to authenticated using (public.is_admin());

-- published library content
create policy documents_read  on public.documents for select to authenticated using (public.is_admin() or (public.is_member() and published));
create policy documents_admin_insert on public.documents for insert to authenticated with check (public.is_admin());
create policy documents_admin_update on public.documents for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy documents_admin_delete on public.documents for delete to authenticated using (public.is_admin());

create policy bulletins_read  on public.bulletins for select to authenticated using (public.is_admin() or (public.is_member() and published));
create policy bulletins_admin_insert on public.bulletins for insert to authenticated with check (public.is_admin());
create policy bulletins_admin_update on public.bulletins for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy bulletins_admin_delete on public.bulletins for delete to authenticated using (public.is_admin());

create policy courses_read  on public.courses for select to authenticated using (public.is_admin() or (public.is_member() and published));
create policy courses_admin_insert on public.courses for insert to authenticated with check (public.is_admin());
create policy courses_admin_update on public.courses for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy courses_admin_delete on public.courses for delete to authenticated using (public.is_admin());

create policy course_keys_admin_read   on public.course_keys for select to authenticated using (public.is_admin());
create policy course_keys_admin_insert on public.course_keys for insert to authenticated with check (public.is_admin());
create policy course_keys_admin_update on public.course_keys for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy course_keys_admin_delete on public.course_keys for delete to authenticated using (public.is_admin());

-- signatures / acknowledgements: add your own, never change them
create policy acknowledgements_read   on public.acknowledgements for select to authenticated
  using (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
create policy acknowledgements_insert on public.acknowledgements for insert to authenticated
  with check (public.is_admin() or (public.is_member() and worker_id = (select auth.uid()) and not deleted));
create policy acknowledgements_update on public.acknowledgements for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy acknowledgements_delete on public.acknowledgements for delete to authenticated using (public.is_admin());

-- meetings: anyone approved can run a toolbox talk and see the records; the person who started it can update it (sign-ins)
create policy meetings_read   on public.meetings for select to authenticated using (public.is_member());
create policy meetings_insert on public.meetings for insert to authenticated
  with check (public.is_admin() or (public.is_member() and created_by = (select auth.uid())));
create policy meetings_update on public.meetings for update to authenticated
  using (public.is_admin() or (public.is_member() and created_by = (select auth.uid())))
  with check (public.is_admin() or (public.is_member() and created_by = (select auth.uid())));
create policy meetings_delete on public.meetings for delete to authenticated using (public.is_admin());

-- hazard assessments: your own (close-out only after signing, see hazard_lock)
create policy hazard_assessments_read   on public.hazard_assessments for select to authenticated
  using (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
create policy hazard_assessments_insert on public.hazard_assessments for insert to authenticated
  with check (public.is_admin() or (public.is_member() and worker_id = (select auth.uid()) and not deleted));
create policy hazard_assessments_update on public.hazard_assessments for update to authenticated
  using (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())))
  with check (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
create policy hazard_assessments_delete on public.hazard_assessments for delete to authenticated using (public.is_admin());

-- incidents: report your own; admins investigate
create policy incidents_read   on public.incidents for select to authenticated
  using (public.is_admin() or (public.is_member() and reported_by = (select auth.uid())));
create policy incidents_insert on public.incidents for insert to authenticated
  with check (public.is_admin() or (public.is_member() and reported_by = (select auth.uid()) and not deleted));
create policy incidents_update on public.incidents for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy incidents_delete on public.incidents for delete to authenticated using (public.is_admin());

-- corrective actions: admins assign; the owner sees and progresses their own
create policy corrective_actions_read   on public.corrective_actions for select to authenticated
  using (public.is_admin() or (public.is_member() and owner_id = (select auth.uid())));
create policy corrective_actions_insert on public.corrective_actions for insert to authenticated with check (public.is_admin());
create policy corrective_actions_update on public.corrective_actions for update to authenticated
  using (public.is_admin() or (public.is_member() and owner_id = (select auth.uid())))
  with check (public.is_admin() or (public.is_member() and owner_id = (select auth.uid())));
create policy corrective_actions_delete on public.corrective_actions for delete to authenticated using (public.is_admin());

-- quiz attempts: add your own (the server marks them); training records come from passed quizzes or an admin
create policy course_attempts_read   on public.course_attempts for select to authenticated
  using (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
create policy course_attempts_insert on public.course_attempts for insert to authenticated
  with check (public.is_admin() or (public.is_member() and worker_id = (select auth.uid()) and not deleted));
create policy course_attempts_update on public.course_attempts for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy course_attempts_delete on public.course_attempts for delete to authenticated using (public.is_admin());

create policy training_records_read   on public.training_records for select to authenticated
  using (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
create policy training_records_insert on public.training_records for insert to authenticated with check (public.is_admin());
create policy training_records_update on public.training_records for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy training_records_delete on public.training_records for delete to authenticated using (public.is_admin());

grant select, insert, update, delete on public.worker_records, public.tickets, public.documents, public.bulletins, public.acknowledgements,
  public.meetings, public.hazard_assessments, public.incidents, public.corrective_actions, public.courses, public.course_keys,
  public.course_attempts, public.training_records to authenticated;
revoke all on public.worker_records, public.tickets, public.documents, public.bulletins, public.acknowledgements,
  public.meetings, public.hazard_assessments, public.incidents, public.corrective_actions, public.courses, public.course_keys,
  public.course_attempts, public.training_records from anon;

revoke execute on function public.ticket_guard(), public.incident_guard(), public.corrective_action_guard(), public.hazard_lock(),
  public.grade_attempt(), public.issue_completion() from public, anon, authenticated;

-- ---- Private Storage bucket for safety files (10 MB, photos and PDFs) ----
--  docs/<id>/...                 policies, SDS, course and bulletin PDFs (admins upload, everyone approved reads)
--  meetings/<meeting id>/...     meeting attachments and sign-in signatures (everyone approved)
--  incidents|tickets|flha|sig|wallet-cards/<user id>/...   a worker's own files (that worker and admins)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('safety-files', 'safety-files', false, 10485760, array['image/jpeg', 'image/png', 'application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists safety_files_read   on storage.objects;
drop policy if exists safety_files_insert on storage.objects;
drop policy if exists safety_files_update on storage.objects;
drop policy if exists safety_files_delete on storage.objects;
create policy safety_files_read on storage.objects for select to authenticated using (
  bucket_id = 'safety-files' and (public.is_admin() or (public.is_member() and (
    split_part(name, '/', 1) in ('docs', 'meetings') or split_part(name, '/', 2) = (select auth.uid())::text))));
create policy safety_files_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'safety-files' and (public.is_admin() or (public.is_member() and (
    split_part(name, '/', 1) = 'meetings' or
    (split_part(name, '/', 1) in ('incidents', 'tickets', 'flha', 'sig', 'wallet-cards', 'reimbursements') and split_part(name, '/', 2) = (select auth.uid())::text)))));
create policy safety_files_update on storage.objects for update to authenticated using (bucket_id = 'safety-files' and public.is_admin());
create policy safety_files_delete on storage.objects for delete to authenticated using (bucket_id = 'safety-files' and public.is_admin());

-- =====================================================================
-- 10. Truck & trailer binder (paperwork carried in / kept for each unit)
--     One row per unit + checklist item (the app makes the row id from the
--     unit id + item key, so two phones filling the same item offline merge
--     into one row). Files live in the private "safety-files" bucket under
--     binder/<unit id>/...
-- =====================================================================
alter table public.units add column if not exists crosses_us       boolean;   -- null = use the company default (settings.binder_defaults)
alter table public.units add column if not exists extra_provincial boolean;   -- runs outside Alberta (IRP / IFTA / federal ELD rules)
alter table public.units add column if not exists hauls_dg         boolean;   -- carries dangerous goods (TDG)
alter table public.units add column if not exists leased           boolean;   -- leased / owner-operator unit
alter table public.units add column if not exists oversize         boolean;   -- runs on oversize / overweight permits
alter table public.settings add column if not exists binder_defaults jsonb not null default '{}'::jsonb;

create table if not exists public.binder_docs (
  id          uuid primary key default gen_random_uuid(),
  unit_id     uuid not null references public.units (id) on delete cascade,
  item_key    text not null check (item_key ~ '^[a-z0-9_]{1,40}$'),
  file_paths  text[] not null default '{}',
  doc_number  text,
  expires_on  date,
  in_vehicle  boolean not null default false,   -- paper copy confirmed in the unit's binder
  na          boolean not null default false,   -- admin: not needed for this unit
  notes       text,
  created_by  uuid default auth.uid() references public.profiles (id) on delete set null,
  deleted     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  synced_at   timestamptz not null default now()
);
create unique index if not exists binder_docs_item_uidx on public.binder_docs (unit_id, item_key) where not deleted;
create index if not exists binder_docs_synced_idx on public.binder_docs (synced_at);
create index if not exists binder_docs_created_by_idx on public.binder_docs (created_by);
drop trigger if exists fleet_stamp on public.binder_docs;
create trigger fleet_stamp before insert or update on public.binder_docs for each row execute function public.fleet_stamp();

-- true when the signed-in driver has this unit picked (truck or trailer) or is its assigned driver
create or replace function public.unit_is_mine(u uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.driver_equipment e where e.driver_id = auth.uid() and not e.deleted and (e.truck_id = u or u = any (e.trailer_ids)))
      or exists (select 1 from public.units x where x.id = u and x.driver_id = auth.uid() and not x.deleted);
$$;
-- same check for a storage path folder name (text that may not be a uuid)
create or replace function public.unit_folder_is_mine(folder text) returns boolean
language plpgsql stable security definer set search_path = public as $$
begin
  if folder is null or folder !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return false;
  end if;
  return public.unit_is_mine(folder::uuid);
end $$;
revoke execute on function public.unit_is_mine(uuid), public.unit_folder_is_mine(text) from public, anon;
grant execute on function public.unit_is_mine(uuid), public.unit_folder_is_mine(text) to authenticated;

-- soft-deleting a unit also soft-deletes its binder rows
create or replace function public.cascade_unit_binder() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.deleted and not old.deleted then
    update public.binder_docs set deleted = true, updated_at = greatest(now(), updated_at) where unit_id = new.id and not deleted;
  end if;
  return new;
end $$;
drop trigger if exists cascade_unit_binder on public.units;
create trigger cascade_unit_binder after update of deleted on public.units
  for each row execute function public.cascade_unit_binder();
revoke execute on function public.cascade_unit_binder() from public, anon, authenticated;

alter table public.binder_docs enable row level security;
do $$
declare r record;
begin
  for r in select policyname from pg_policies where schemaname = 'public' and tablename = 'binder_docs' loop
    execute format('drop policy if exists %I on public.binder_docs', r.policyname);
  end loop;
end $$;
-- everyone approved can read (so a driver who swaps trucks has the papers); drivers add / update papers
-- for units they picked or are assigned (never marking items N/A); admins do everything
create policy binder_docs_read   on public.binder_docs for select to authenticated using (public.is_member());
create policy binder_docs_insert on public.binder_docs for insert to authenticated
  with check (public.is_admin() or (public.is_member() and public.unit_is_mine(unit_id) and not na and not deleted));
create policy binder_docs_update on public.binder_docs for update to authenticated
  using (public.is_admin() or (public.is_member() and public.unit_is_mine(unit_id)))
  with check (public.is_admin() or (public.is_member() and public.unit_is_mine(unit_id) and not na and not deleted));
create policy binder_docs_delete on public.binder_docs for delete to authenticated using (public.is_admin());
grant select, insert, update, delete on public.binder_docs to authenticated;
revoke all on public.binder_docs from anon;

-- binder files: binder/<unit id>/<item>-....  Everyone approved reads; admins and the unit's driver upload.
drop policy if exists binder_files_read   on storage.objects;
drop policy if exists binder_files_insert on storage.objects;
create policy binder_files_read on storage.objects for select to authenticated using (
  bucket_id = 'safety-files' and split_part(name, '/', 1) = 'binder' and public.is_member());
create policy binder_files_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'safety-files' and split_part(name, '/', 1) = 'binder' and (public.is_admin() or (public.is_member() and public.unit_folder_is_mine(split_part(name, '/', 2)))));

-- maintenance log attachments: logs/<log id>/....  Admins only (invoices can show dollar amounts).
drop policy if exists log_files_read   on storage.objects;
drop policy if exists log_files_insert on storage.objects;
create policy log_files_read on storage.objects for select to authenticated using (
  bucket_id = 'safety-files' and split_part(name, '/', 1) = 'logs' and public.is_admin());
create policy log_files_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'safety-files' and split_part(name, '/', 1) = 'logs' and public.is_admin());

-- 11. Tank trailer periodic tests (CSA B620 / TDG Part 5 / 49 CFR 180.407: V K I P UC) and hose certificates
--     Stored as binder_docs rows: item_key tank_v / tank_k / tank_i / tank_p / tank_uc, and hose_<id> (one row per hose).
--     next due (expires_on) = done_on + interval_months, worked out by the app.
alter table public.units add column if not exists tank_trailer boolean;   -- null/false = not a tank trailer
alter table public.units add column if not exists tank_spec    text;      -- e.g. TC406, TC407, TC412, TC331, MC306
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'units_tank_spec_len') then
    alter table public.units add constraint units_tank_spec_len check (tank_spec is null or char_length(tank_spec) <= 40);
  end if;
end $$;
alter table public.binder_docs add column if not exists done_on         date;   -- date the test / inspection / hose test was done
alter table public.binder_docs add column if not exists interval_months integer; -- per trailer; null = default for the tank spec
alter table public.binder_docs add column if not exists facility_reg    text;   -- test facility registration number (TC / DOT)
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'binder_docs_interval_chk') then
    alter table public.binder_docs add constraint binder_docs_interval_chk check (interval_months is null or interval_months between 1 and 240);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'binder_docs_facility_len') then
    alter table public.binder_docs add constraint binder_docs_facility_len check (facility_reg is null or char_length(facility_reg) <= 40);
  end if;
end $$;

-- =====================================================================
-- 12. Load tickets (field / truck tickets) — one row per paper ticket a driver hauls.
--     Drivers add and edit only their own tickets (until the office approves them);
--     admins see every unit and driver. Paper-ticket photos: safety-files bucket, loads/<driver id>/...
--     Volumes in cubic metres (m³). No rates or billing here on purpose.
-- =====================================================================
create table if not exists public.load_tickets (
  id            uuid primary key default gen_random_uuid(),
  driver_id     uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  ticket_date   date not null default current_date,
  ticket_number text,                                                    -- number printed on the paper ticket
  unit_id       uuid references public.units (id) on delete set null,   -- truck
  trailer_id    uuid references public.units (id) on delete set null,   -- tank / vac trailer (optional)
  customer      text,                                                    -- operator / customer
  po_afe        text,                                                    -- customer reference: PO, AFE or cost centre
  from_location text,                                                    -- pickup: LSD, lease, battery, tank
  to_location   text,                                                    -- delivery: disposal / facility, LSD
  product       text,                                                    -- produced water, fresh water, crude ...
  volume_m3     numeric(10,2),
  loads         integer not null default 1,
  start_time    time,   -- unused (kept for existing rows; tickets no longer collect start/end)
  end_time      time,
  hours         numeric(6,2),
  notes         text,
  photo_paths   text[] not null default '{}',
  status        text not null default 'submitted',
  approved_by   uuid references public.profiles (id) on delete set null,
  approved_at   timestamptz,
  created_by    uuid default auth.uid() references public.profiles (id) on delete set null,
  deleted       boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  synced_at     timestamptz not null default now(),
  constraint load_tickets_status_chk check (status in ('submitted', 'approved')),
  constraint load_tickets_volume_chk check (volume_m3 is null or (volume_m3 >= 0 and volume_m3 <= 1000)),
  constraint load_tickets_loads_chk  check (loads between 0 and 50),
  constraint load_tickets_hours_chk  check (hours is null or (hours >= 0 and hours <= 48)),
  constraint load_tickets_text_chk   check (char_length(coalesce(ticket_number, '')) <= 60 and char_length(coalesce(customer, '')) <= 120
    and char_length(coalesce(po_afe, '')) <= 60 and char_length(coalesce(from_location, '')) <= 160 and char_length(coalesce(to_location, '')) <= 160
    and char_length(coalesce(product, '')) <= 80 and char_length(coalesce(notes, '')) <= 2000)
);
create index if not exists load_tickets_synced_idx on public.load_tickets (synced_at);
create index if not exists load_tickets_driver_idx on public.load_tickets (driver_id, ticket_date);
create index if not exists load_tickets_unit_idx   on public.load_tickets (unit_id, ticket_date);
create index if not exists load_tickets_trailer_idx on public.load_tickets (trailer_id);
create index if not exists load_tickets_approved_by_idx on public.load_tickets (approved_by);
create index if not exists load_tickets_created_by_idx on public.load_tickets (created_by);
drop trigger if exists fleet_stamp on public.load_tickets;
create trigger fleet_stamp before insert or update on public.load_tickets for each row execute function public.fleet_stamp();

-- only the office approves: a driver's insert or edit is always "submitted"
-- A ticket can only be approved when a main charge rate applies: special rates on the ticket,
-- else the customer's rate row, else the default row. Volume billing needs $/m³, hourly needs $/hour,
-- both needs at least one of those. Wait and chain-up rates alone are not enough.
create or replace function public.load_ticket_guard() returns trigger
language plpgsql set search_path = public as $$
declare
  r record;
  ok boolean := false;
begin
  if not public.is_admin() then
    new.status := 'submitted'; new.approved_by := null; new.approved_at := null;
  elsif new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    select basis, rate_m3, rate_hour into r from public.load_ticket_rates where id = new.id and not deleted;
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


drop trigger if exists load_ticket_guard on public.load_tickets;
create trigger load_ticket_guard before insert or update on public.load_tickets for each row execute function public.load_ticket_guard();
revoke execute on function public.load_ticket_guard() from public, anon, authenticated;

alter table public.load_tickets enable row level security;
drop policy if exists load_tickets_read   on public.load_tickets;
drop policy if exists load_tickets_insert on public.load_tickets;
drop policy if exists load_tickets_update on public.load_tickets;
drop policy if exists load_tickets_delete on public.load_tickets;
create policy load_tickets_read   on public.load_tickets for select to authenticated
  using (public.is_admin() or (public.is_member() and driver_id = (select auth.uid())));
create policy load_tickets_insert on public.load_tickets for insert to authenticated
  with check (public.is_admin() or (public.is_member() and driver_id = (select auth.uid())));
create policy load_tickets_update on public.load_tickets for update to authenticated
  using (public.is_admin() or (public.is_member() and driver_id = (select auth.uid()) and status = 'submitted'))
  with check (public.is_admin() or (public.is_member() and driver_id = (select auth.uid())));
create policy load_tickets_delete on public.load_tickets for delete to authenticated using (public.is_admin());
grant select, insert, update, delete on public.load_tickets to authenticated;
revoke all on public.load_tickets from anon;

-- paper-ticket photos: loads/<driver id>/...  (reading is covered by safety_files_read: own folder or admin)
drop policy if exists load_files_insert on storage.objects;
create policy load_files_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'safety-files' and split_part(name, '/', 1) = 'loads' and (public.is_admin() or (public.is_member() and split_part(name, '/', 2) = (select auth.uid())::text)));

-- =====================================================================
-- 13. Load ticket rates and dollar amounts (admin only; drivers never read these tables)
--     customer_rates: one row per customer (matched to the ticket's customer text, trimmed + case-insensitive)
--                     and one default row (is_default) used when a customer has no row of its own.
--     load_ticket_rates: one row per ticket (id = ticket id) holding the rates that ticket is charged at:
--                     source 'override' (admin typed them) or 'approved' (copied when the ticket was approved).
--     Dollar amounts are worked out in the admin's app from the ticket + these rates; nothing is stored on load_tickets.
-- =====================================================================
alter table public.load_tickets add column if not exists wait_hours numeric(6,2);
alter table public.load_tickets add column if not exists chain_ups  integer not null default 0;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'load_tickets_wait_chk') then
    alter table public.load_tickets add constraint load_tickets_wait_chk check (wait_hours is null or (wait_hours >= 0 and wait_hours <= 48));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'load_tickets_chain_chk') then
    alter table public.load_tickets add constraint load_tickets_chain_chk check (chain_ups between 0 and 20);
  end if;
end $$;

create table if not exists public.customer_rates (
  id             uuid primary key default gen_random_uuid(),
  customer       text,                                                       -- null for the default row
  customer_key   text generated always as (lower(btrim(coalesce(customer, '')))) stored,
  is_default     boolean not null default false,
  basis          text not null default 'both',                               -- m3 = volume only, hourly = hours only, both = each rate that is set
  rate_m3        numeric(10,2),                                              -- $ per m³
  rate_hour      numeric(10,2),                                              -- $ per hour worked
  rate_wait      numeric(10,2),                                              -- $ per wait hour
  chainup_charge numeric(10,2),                                              -- $ per chain-up
  notes          text,
  deleted        boolean not null default false,
  created_by     uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  synced_at      timestamptz not null default now(),
  constraint customer_rates_basis_chk check (basis in ('m3', 'hourly', 'both')),
  constraint customer_rates_name_chk  check (is_default or char_length(btrim(coalesce(customer, ''))) between 1 and 120),
  constraint customer_rates_money_chk check (coalesce(rate_m3, 0) between 0 and 100000 and coalesce(rate_hour, 0) between 0 and 100000
    and coalesce(rate_wait, 0) between 0 and 100000 and coalesce(chainup_charge, 0) between 0 and 100000),
  constraint customer_rates_notes_chk check (char_length(coalesce(notes, '')) <= 500)
);
do $$ begin -- fleet_46 (dated rate history) replaces this with customer_rates_key_date_uidx; a re-run must not bring the one-card rule back
  if to_regclass('public.customer_rates_key_date_uidx') is null then
    create unique index if not exists customer_rates_key_uidx on public.customer_rates ((case when is_default then '' else customer_key end)) where not deleted;
  end if;
end $$;
create index if not exists customer_rates_synced_idx on public.customer_rates (synced_at);
create index if not exists customer_rates_created_by_idx on public.customer_rates (created_by);

create table if not exists public.load_ticket_rates (
  id             uuid primary key references public.load_tickets (id) on delete cascade,
  source         text not null default 'approved',
  basis          text not null default 'both',
  rate_m3        numeric(10,2),
  rate_hour      numeric(10,2),
  rate_wait      numeric(10,2),
  chainup_charge numeric(10,2),
  deleted        boolean not null default false,
  created_by     uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  synced_at      timestamptz not null default now(),
  constraint load_ticket_rates_source_chk check (source in ('override', 'approved')),
  constraint load_ticket_rates_basis_chk  check (basis in ('m3', 'hourly', 'both')),
  constraint load_ticket_rates_money_chk  check (coalesce(rate_m3, 0) between 0 and 100000 and coalesce(rate_hour, 0) between 0 and 100000
    and coalesce(rate_wait, 0) between 0 and 100000 and coalesce(chainup_charge, 0) between 0 and 100000)
);
create index if not exists load_ticket_rates_synced_idx on public.load_ticket_rates (synced_at);
create index if not exists load_ticket_rates_created_by_idx on public.load_ticket_rates (created_by);

drop trigger if exists fleet_stamp on public.customer_rates;
create trigger fleet_stamp before insert or update on public.customer_rates for each row execute function public.fleet_stamp();
drop trigger if exists fleet_stamp on public.load_ticket_rates;
create trigger fleet_stamp before insert or update on public.load_ticket_rates for each row execute function public.fleet_stamp();

alter table public.customer_rates enable row level security;
alter table public.load_ticket_rates enable row level security;
do $$ declare r record; begin
  for r in select policyname, tablename from pg_policies where schemaname = 'public' and tablename in ('customer_rates', 'load_ticket_rates') loop
    execute format('drop policy if exists %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;
create policy customer_rates_admin on public.customer_rates for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy load_ticket_rates_admin on public.load_ticket_rates for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.customer_rates, public.load_ticket_rates to authenticated;
revoke all on public.customer_rates, public.load_ticket_rates from anon;

-- Fuel surcharge, other charges, and rate-sheet metadata (admin-only tables).
-- FSC: none, % of line-haul (volume $ + hourly $), $ per hour, or $ per m³.
-- other_charges: jsonb array of {name, amount, unit: flat|hour|m3|ticket, auto: boolean}.
-- confidence: known (from a rate sheet) or unknown (entered by hand until a sheet is on file).
alter table public.customer_rates add column if not exists fsc_type      text not null default 'none';
alter table public.customer_rates add column if not exists fsc_value     numeric(10,2);
alter table public.customer_rates add column if not exists fsc_effective date;
alter table public.customer_rates add column if not exists other_charges jsonb not null default '[]'::jsonb;
alter table public.customer_rates add column if not exists effective_date date;
alter table public.customer_rates add column if not exists source        text;
alter table public.customer_rates add column if not exists confidence    text not null default 'known';

alter table public.load_ticket_rates add column if not exists fsc_type      text not null default 'none';
alter table public.load_ticket_rates add column if not exists fsc_value     numeric(10,2);
alter table public.load_ticket_rates add column if not exists fsc_effective date;
alter table public.load_ticket_rates add column if not exists other_charges jsonb not null default '[]'::jsonb;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'customer_rates_fsc_type_chk') then
    alter table public.customer_rates add constraint customer_rates_fsc_type_chk check (fsc_type in ('none', 'percent', 'hour', 'm3'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'customer_rates_fsc_val_chk') then
    alter table public.customer_rates add constraint customer_rates_fsc_val_chk check (fsc_value is null or fsc_value between 0 and 100000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'customer_rates_conf_chk') then
    alter table public.customer_rates add constraint customer_rates_conf_chk check (confidence in ('known', 'unknown'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'customer_rates_source_len') then
    alter table public.customer_rates add constraint customer_rates_source_len check (char_length(coalesce(source, '')) <= 200);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'customer_rates_oc_chk') then
    alter table public.customer_rates add constraint customer_rates_oc_chk check (jsonb_typeof(other_charges) = 'array');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'load_ticket_rates_fsc_type_chk') then
    alter table public.load_ticket_rates add constraint load_ticket_rates_fsc_type_chk check (fsc_type in ('none', 'percent', 'hour', 'm3'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'load_ticket_rates_fsc_val_chk') then
    alter table public.load_ticket_rates add constraint load_ticket_rates_fsc_val_chk check (fsc_value is null or fsc_value between 0 and 100000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'load_ticket_rates_oc_chk') then
    alter table public.load_ticket_rates add constraint load_ticket_rates_oc_chk check (jsonb_typeof(other_charges) = 'array');
  end if;
end $$;


-- Done. Next: Authentication > Providers > Email must be enabled (it is by default).

-- =====================================================================
--     Lane rates (fleet_15): per-customer from/to with own billing basis
-- =====================================================================
-- Lane rates: per-customer from/to locations with their own billing basis (volume / hourly / both),
-- optional FSC override, and admin-only dollars. Either location may be blank (= any).
-- A member-readable hints table copies only customer + locations (no $) so drivers can get
-- From/To suggestions that match the office names.

create table if not exists public.lane_rates (
  id             uuid primary key default gen_random_uuid(),
  customer       text not null,
  customer_key   text generated always as (lower(btrim(customer))) stored,
  from_location  text,
  to_location    text,
  from_key       text generated always as (lower(btrim(coalesce(from_location, '')))) stored,
  to_key         text generated always as (lower(btrim(coalesce(to_location, '')))) stored,
  basis          text not null default 'both',
  rate_m3        numeric(10,2),
  rate_hour      numeric(10,2),
  fsc_type       text,
  fsc_value      numeric(10,2),
  fsc_effective  date,
  effective_date date,
  source         text,
  notes          text,
  confidence     text not null default 'known',
  deleted        boolean not null default false,
  created_by     uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  synced_at      timestamptz not null default now(),
  constraint lane_rates_name_chk  check (char_length(btrim(customer)) between 1 and 120),
  constraint lane_rates_loc_len   check (char_length(coalesce(from_location, '')) <= 200 and char_length(coalesce(to_location, '')) <= 200),
  constraint lane_rates_basis_chk check (basis in ('m3', 'hourly', 'both')),
  constraint lane_rates_money_chk check (coalesce(rate_m3, 0) between 0 and 100000 and coalesce(rate_hour, 0) between 0 and 100000),
  constraint lane_rates_fsc_type_chk check (fsc_type is null or fsc_type in ('none', 'percent', 'hour', 'm3')),
  constraint lane_rates_fsc_val_chk  check (fsc_value is null or fsc_value between 0 and 100000),
  constraint lane_rates_conf_chk  check (confidence in ('known', 'unknown')),
  constraint lane_rates_source_len check (char_length(coalesce(source, '')) <= 200),
  constraint lane_rates_notes_chk check (char_length(coalesce(notes, '')) <= 500)
);
create unique index if not exists lane_rates_key_uidx on public.lane_rates (customer_key, from_key, to_key) where not deleted;
create index if not exists lane_rates_synced_idx on public.lane_rates (synced_at);
create index if not exists lane_rates_cust_idx on public.lane_rates (customer_key) where not deleted;

create table if not exists public.lane_location_hints (
  id             uuid primary key,
  customer       text not null,
  from_location  text,
  to_location    text,
  deleted        boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  synced_at      timestamptz not null default now()
);
create index if not exists lane_location_hints_synced_idx on public.lane_location_hints (synced_at);

create or replace function public.lane_hints_sync() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    update public.lane_location_hints set deleted = true, updated_at = now(), synced_at = now() where id = old.id;
    return old;
  end if;
  insert into public.lane_location_hints (id, customer, from_location, to_location, deleted, created_at, updated_at, synced_at)
  values (new.id, new.customer, new.from_location, new.to_location, new.deleted, new.created_at, new.updated_at, new.synced_at)
  on conflict (id) do update set
    customer = excluded.customer, from_location = excluded.from_location, to_location = excluded.to_location,
    deleted = excluded.deleted, updated_at = excluded.updated_at, synced_at = excluded.synced_at;
  return new;
end $$;
drop trigger if exists lane_hints_sync on public.lane_rates;
create trigger lane_hints_sync after insert or update or delete on public.lane_rates
  for each row execute function public.lane_hints_sync();
revoke all on function public.lane_hints_sync() from public, anon, authenticated;

drop trigger if exists fleet_stamp on public.lane_rates;
create trigger fleet_stamp before insert or update on public.lane_rates for each row execute function public.fleet_stamp();

alter table public.lane_rates enable row level security;
alter table public.lane_location_hints enable row level security;
drop policy if exists lane_rates_admin on public.lane_rates;
create policy lane_rates_admin on public.lane_rates for all to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists lane_hints_read on public.lane_location_hints;
create policy lane_hints_read on public.lane_location_hints for select to authenticated
  using (public.is_admin() or public.is_member());
grant select, insert, update, delete on public.lane_rates to authenticated;
grant select on public.lane_location_hints to authenticated;
revoke all on public.lane_rates, public.lane_location_hints from anon;

-- Snapshot the lane used on a ticket (id + from/to as they were).
alter table public.load_ticket_rates add column if not exists lane_id   uuid references public.lane_rates (id) on delete set null;
alter table public.load_ticket_rates add column if not exists lane_from text;
alter table public.load_ticket_rates add column if not exists lane_to   text;
do $$ begin
  if exists (select 1 from pg_constraint where conname = 'load_ticket_rates_source_chk') then
    alter table public.load_ticket_rates drop constraint load_ticket_rates_source_chk;
  end if;
  alter table public.load_ticket_rates add constraint load_ticket_rates_source_chk
    check (source in ('override', 'approved', 'lane'));
end $$;

-- Approval requires a main rate from: ticket rates, else a matching lane (lane basis), else the customer/default card.
create or replace function public.load_ticket_guard() returns trigger
language plpgsql set search_path = public as $$
declare
  r record;
  ok boolean := false;
begin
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
      order by
        (case
           when from_key <> '' and to_key <> '' then 3
           when from_key <> '' or  to_key <> '' then 2
           else 1 end) desc,
        effective_date desc nulls last,
        created_at desc
      limit 1;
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
revoke execute on function public.load_ticket_guard() from public, anon, authenticated;

-- Owner: Whitecap to 5-9 is m³ ($41 from the existing card); other Whitecap work is hourly ($205).
-- Only runs when a Whitecap card already exists (live data). Tests create their own lanes.
do $$
declare
begin
  update public.customer_rates
     set basis = 'hourly',
         rate_m3 = null,
         notes = left(
           'Owner: work to 5-9 bills per m³ ($41, see that lane); all other Whitecap work is hourly ($205). CONFLICT: hourly $205 (from 2026-01-15); also $200 from 2025-10-25, still billed through Sep 2026 — confirm. Wait $150 (all customers), chain-up $100. FSC 8% of line-haul, Sep 2026 (latest in fsc-whitecap.csv; Nordic emails a % each month). Blank/unknown: min hrs, travel/standby, washout, after-hours, H2S/sour.',
           500)
   where not deleted and customer_key = 'whitecap resources inc';
  if found then
    insert into public.lane_rates (
      customer, from_location, to_location, basis, rate_m3, rate_hour,
      effective_date, source, notes, confidence, created_by, deleted
    )
    select
      cr.customer, null, '5-9', 'm3', 41, null,
      coalesce(cr.effective_date, '2025-10-01'),
      'Owner: Whitecap to 5-9 is m³; $41/m³ from the Whitecap rate card',
      'Owner stated Whitecap to 5-9 is the volume rate. $41/m³ taken from the existing Whitecap card (invoice-observed Oct 2025–Sep 2026). From-location is any.',
      'known', cr.created_by, false
    from public.customer_rates cr
    where not cr.deleted and cr.customer_key = 'whitecap resources inc'
      and not exists (
        select 1 from public.lane_rates l
        where not l.deleted and l.customer_key = 'whitecap resources inc' and l.from_key = '' and l.to_key = '5-9'
      );
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- fleet_16_axle_rates
-- Axle counts on units and tickets; per-axle customer rates; optional axles
-- on a lane (null = any). Matching: lane+axles > lane any > customer+axles >
-- customer card > Default. Wait / chain-up / other stay on the customer card.
-- ---------------------------------------------------------------------------
alter table public.units add column if not exists axles integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'units_axles_chk') then
    alter table public.units add constraint units_axles_chk check (axles is null or axles between 1 and 20);
  end if;
end $$;

alter table public.settings add column if not exists axle_options integer[];
update public.settings set axle_options = '{6,7,8}' where axle_options is null;

alter table public.load_tickets add column if not exists axles integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'load_tickets_axles_chk') then
    alter table public.load_tickets add constraint load_tickets_axles_chk check (axles is null or axles between 1 and 20);
  end if;
end $$;

alter table public.load_ticket_rates add column if not exists axles integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'load_ticket_rates_axles_chk') then
    alter table public.load_ticket_rates add constraint load_ticket_rates_axles_chk check (axles is null or axles between 1 and 20);
  end if;
end $$;

alter table public.lane_rates add column if not exists axles integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'lane_rates_axles_chk') then
    alter table public.lane_rates add constraint lane_rates_axles_chk check (axles is null or axles between 1 and 20);
  end if;
end $$;
drop index if exists public.lane_rates_key_uidx;
create unique index if not exists lane_rates_key_uidx on public.lane_rates (customer_key, from_key, to_key, coalesce(axles, 0)) where not deleted;

create table if not exists public.customer_axle_rates (
  id            uuid primary key default gen_random_uuid(),
  customer      text not null,
  customer_key  text generated always as (lower(btrim(customer))) stored,
  axles         integer not null,
  basis         text not null default 'both',
  rate_m3       numeric(12, 2),
  rate_hour     numeric(12, 2),
  fsc_type      text,
  fsc_value     numeric(12, 2),
  fsc_effective date,
  effective_date date,
  source        text,
  notes         text,
  confidence    text not null default 'known',
  created_by    uuid references public.profiles (id),
  deleted       boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  synced_at     timestamptz,
  constraint customer_axle_rates_name_chk  check (char_length(btrim(customer)) between 1 and 120),
  constraint customer_axle_rates_axles_chk check (axles between 1 and 20),
  constraint customer_axle_rates_basis_chk check (basis in ('m3', 'hourly', 'both')),
  constraint customer_axle_rates_money_chk check (coalesce(rate_m3, 0) between 0 and 100000 and coalesce(rate_hour, 0) between 0 and 100000),
  constraint customer_axle_rates_fsc_type_chk check (fsc_type is null or fsc_type in ('none', 'percent', 'hour', 'm3')),
  constraint customer_axle_rates_fsc_val_chk  check (fsc_value is null or fsc_value between 0 and 100000),
  constraint customer_axle_rates_conf_chk  check (confidence in ('known', 'unknown')),
  constraint customer_axle_rates_source_len check (char_length(coalesce(source, '')) <= 200),
  constraint customer_axle_rates_notes_chk check (char_length(coalesce(notes, '')) <= 500)
);
create unique index if not exists customer_axle_rates_key_uidx on public.customer_axle_rates (customer_key, axles) where not deleted;
create index if not exists customer_axle_rates_synced_idx on public.customer_axle_rates (synced_at);
drop trigger if exists fleet_stamp on public.customer_axle_rates;
create trigger fleet_stamp before insert or update on public.customer_axle_rates for each row execute function public.fleet_stamp();
alter table public.customer_axle_rates enable row level security;
drop policy if exists customer_axle_rates_admin on public.customer_axle_rates;
create policy customer_axle_rates_admin on public.customer_axle_rates for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.customer_axle_rates to authenticated;
revoke all on public.customer_axle_rates from anon;

-- Approval: ticket rates, else lane+axles, else lane any-axles, else customer axle row, else customer card, else Default.
create or replace function public.load_ticket_guard() returns trigger
language plpgsql set search_path = public as $$
declare
  r record;
  ok boolean := false;
begin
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
revoke execute on function public.load_ticket_guard() from public, anon, authenticated;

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
alter table public.maintenance_logs add column if not exists file_paths text[] not null default '{}';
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

-- ---------------------------------------------------------------------------
-- fleet_18_pst_to_cso
-- ---------------------------------------------------------------------------
-- fleet_18_pst_to_cso
-- Rename stored Petroleum Safety Training (PST) certificate types to
-- Common Safety Orientation (CSO). Idempotent. Also rewrites settings.required_tickets
-- if it still lists the old name. Bumps synced_at so devices pick up the new label.
update public.tickets
   set ticket_type = 'Common Safety Orientation (CSO)',
       updated_at = now(),
       synced_at = now()
 where ticket_type in ('Petroleum Safety Training (PST)', 'Petroleum Safety Training', 'PST');

update public.settings
   set required_tickets = (
         select coalesce(array_agg(x.n order by x.ord), '{}'::text[])
           from (
             select min(ord) as ord,
                    case when typ in ('Petroleum Safety Training (PST)', 'Petroleum Safety Training', 'PST')
                         then 'Common Safety Orientation (CSO)'
                         else typ end as n
               from unnest(coalesce(required_tickets, '{}'::text[])) with ordinality as u(typ, ord)
              group by 2
           ) x
       ),
       updated_at = now(),
       synced_at = now()
 where required_tickets is not null
   and required_tickets && array['Petroleum Safety Training (PST)', 'Petroleum Safety Training', 'PST']::text[];

-- ---------------------------------------------------------------------------
-- fleet_19_hos_required
-- ---------------------------------------------------------------------------
-- fleet_19_hos_required
-- Add Hours of Service (HOS) as a required safety ticket type.
-- Idempotent: appends to settings.required_tickets only if it is not already listed.
-- Bumps synced_at so devices pick up the change.
update public.settings
   set required_tickets = coalesce(required_tickets, '{}'::text[]) || array['Hours of Service (HOS)']::text[],
       updated_at = now(),
       synced_at = now()
 where not (coalesce(required_tickets, '{}'::text[]) @> array['Hours of Service (HOS)']::text[]);

-- ---------------------------------------------------------------------------
-- fleet_21_log_costs_admin
-- ---------------------------------------------------------------------------
-- fleet_21_log_costs_admin
-- Dollar amounts on maintenance logs are not on maintenance_logs (members
-- could read cost through logs_read). They live in maintenance_log_costs,
-- which only admins can select, insert, update, or delete.
create table if not exists public.maintenance_log_costs (
  id         uuid primary key references public.maintenance_logs (id) on delete cascade,
  cost       numeric(12, 2) not null,
  deleted    boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  synced_at  timestamptz not null default now()
);
create index if not exists log_costs_synced_idx on public.maintenance_log_costs (synced_at);

drop trigger if exists fleet_stamp on public.maintenance_log_costs;
create trigger fleet_stamp before insert or update on public.maintenance_log_costs
  for each row execute function public.fleet_stamp();

-- When a log is soft-deleted, hide its cost the same way.
create or replace function public.sync_log_cost_deleted() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.deleted and (tg_op = 'INSERT' or not old.deleted) then
    update public.maintenance_log_costs
       set deleted = true, updated_at = greatest(now(), updated_at)
     where id = new.id and not deleted;
  end if;
  return new;
end $$;
drop trigger if exists sync_log_cost_deleted on public.maintenance_logs;
create trigger sync_log_cost_deleted after insert or update of deleted on public.maintenance_logs
  for each row execute function public.sync_log_cost_deleted();

alter table public.maintenance_log_costs enable row level security;
drop policy if exists log_costs_select on public.maintenance_log_costs;
drop policy if exists log_costs_insert on public.maintenance_log_costs;
drop policy if exists log_costs_update on public.maintenance_log_costs;
drop policy if exists log_costs_delete on public.maintenance_log_costs;
create policy log_costs_select on public.maintenance_log_costs for select to authenticated
  using (public.is_admin());
create policy log_costs_insert on public.maintenance_log_costs for insert to authenticated
  with check (public.is_admin());
create policy log_costs_update on public.maintenance_log_costs for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy log_costs_delete on public.maintenance_log_costs for delete to authenticated
  using (public.is_admin());
grant select, insert, update, delete on public.maintenance_log_costs to authenticated;
revoke all on public.maintenance_log_costs from anon;

-- Move any existing cost values, then drop the column so SELECT * cannot return it.
do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'maintenance_logs' and column_name = 'cost'
  ) then
    insert into public.maintenance_log_costs (id, cost, deleted, created_at, updated_at, synced_at)
    select id, cost, deleted, created_at, updated_at, clock_timestamp()
      from public.maintenance_logs
     where cost is not null
    on conflict (id) do nothing;
    alter table public.maintenance_logs drop column cost;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- fleet_22_defect_repair_costs
-- ---------------------------------------------------------------------------
-- fleet_22_defect_repair_costs
-- Dollar amounts on defect repairs are not on defects (members could read
-- repair_cost through defects_read). They live in defect_repair_costs,
-- which only admins can select, insert, update, or delete.
create table if not exists public.defect_repair_costs (
  id         uuid primary key references public.defects (id) on delete cascade,
  cost       numeric(12, 2) not null,
  deleted    boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  synced_at  timestamptz not null default now()
);
create index if not exists defect_repair_costs_synced_idx on public.defect_repair_costs (synced_at);

drop trigger if exists fleet_stamp on public.defect_repair_costs;
create trigger fleet_stamp before insert or update on public.defect_repair_costs
  for each row execute function public.fleet_stamp();

create or replace function public.sync_defect_repair_cost_deleted() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.deleted and (tg_op = 'INSERT' or not old.deleted) then
    update public.defect_repair_costs
       set deleted = true, updated_at = greatest(now(), updated_at)
     where id = new.id and not deleted;
  end if;
  return new;
end $$;
drop trigger if exists sync_defect_repair_cost_deleted on public.defects;
create trigger sync_defect_repair_cost_deleted after insert or update of deleted on public.defects
  for each row execute function public.sync_defect_repair_cost_deleted();

alter table public.defect_repair_costs enable row level security;
drop policy if exists defect_repair_costs_select on public.defect_repair_costs;
drop policy if exists defect_repair_costs_insert on public.defect_repair_costs;
drop policy if exists defect_repair_costs_update on public.defect_repair_costs;
drop policy if exists defect_repair_costs_delete on public.defect_repair_costs;
create policy defect_repair_costs_select on public.defect_repair_costs for select to authenticated
  using (public.is_admin());
create policy defect_repair_costs_insert on public.defect_repair_costs for insert to authenticated
  with check (public.is_admin());
create policy defect_repair_costs_update on public.defect_repair_costs for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy defect_repair_costs_delete on public.defect_repair_costs for delete to authenticated
  using (public.is_admin());
grant select, insert, update, delete on public.defect_repair_costs to authenticated;
revoke all on public.defect_repair_costs from anon;

do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'defects' and column_name = 'repair_cost'
  ) then
    insert into public.defect_repair_costs (id, cost, deleted, created_at, updated_at, synced_at)
    select id, repair_cost, deleted, created_at, updated_at, clock_timestamp()
      from public.defects
     where repair_cost is not null
    on conflict (id) do nothing;
    alter table public.defects drop column repair_cost;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- fleet_23_load_securement_rename
-- ---------------------------------------------------------------------------
-- fleet_23_load_securement_rename
-- Rename required ticket "Load Securement (NSC Std 10)" to
-- "Load Securement / Weights & Dimensions". Idempotent.
-- Also rewrites settings.required_tickets if it still lists the old name.
-- Bumps synced_at so devices pick up the new label.
update public.tickets
   set ticket_type = 'Load Securement / Weights & Dimensions',
       updated_at = now(),
       synced_at = now()
 where ticket_type in (
         'Load Securement (NSC Std 10)',
         'Load Securement',
         'NSC Std 10',
         'NSC Standard 10',
         'Weights & Dimensions',
         'Weights and Dimensions'
       );

update public.settings
   set required_tickets = (
         select coalesce(array_agg(x.n order by x.ord), '{}'::text[])
           from (
             select min(ord) as ord,
                    case when typ in (
                           'Load Securement (NSC Std 10)',
                           'Load Securement',
                           'NSC Std 10',
                           'NSC Standard 10',
                           'Weights & Dimensions',
                           'Weights and Dimensions'
                         )
                         then 'Load Securement / Weights & Dimensions'
                         else typ end as n
               from unnest(coalesce(required_tickets, '{}'::text[])) with ordinality as u(typ, ord)
              group by 2
           ) x
       ),
       updated_at = now(),
       synced_at = now()
 where required_tickets is not null
   and required_tickets && array[
         'Load Securement (NSC Std 10)',
         'Load Securement',
         'NSC Std 10',
         'NSC Standard 10',
         'Weights & Dimensions',
         'Weights and Dimensions'
       ]::text[];


-- =====================================================================
-- 24. Supervisor sign-off on tickets and training records
--     Image lives in the private safety-files bucket under signoffs/.
--     Separate from tickets.verified (admin checked the original card).
-- =====================================================================
alter table public.tickets add column if not exists signoff_path text;
alter table public.tickets add column if not exists signoff_on date;
alter table public.tickets add column if not exists signoff_label text;
alter table public.training_records add column if not exists signoff_path text;
alter table public.training_records add column if not exists signoff_on date;
alter table public.training_records add column if not exists signoff_label text;


-- =====================================================================
-- 25. Rename required Load Securement ticket to Commercial Vehicles
--     (Load Securement / Weights & Dimensions). Convert WorkHub
--     Commercial Vehicles training for Bryce, Braden, Kyle and Chad.
-- =====================================================================
-- Rename required ticket "Load Securement / Weights & Dimensions" to
-- "Commercial Vehicles (Load Securement / Weights & Dimensions)".
-- Idempotent. Rewrites settings.required_tickets and stored ticket types.
-- Also turns imported WorkHub "Commercial Vehicles" training records for
-- Bryce, Braden, Kyle and Chad into that required ticket, and soft-deletes
-- the training row so it is not listed twice.

update public.tickets
   set ticket_type = 'Commercial Vehicles (Load Securement / Weights & Dimensions)',
       updated_at  = now(),
       synced_at   = now()
 where not deleted
   and ticket_type in (
         'Load Securement / Weights & Dimensions',
         'Load Securement (NSC Std 10)',
         'Load Securement',
         'NSC Std 10',
         'NSC Standard 10',
         'Weights & Dimensions',
         'Weights and Dimensions',
         'Commercial Vehicles',
         'Commercial Vehicle',
         'Comercial Vehicles',
         'Comercial Vehicle'
       )
   and ticket_type is distinct from 'Commercial Vehicles (Load Securement / Weights & Dimensions)';

update public.settings
   set required_tickets = (
         select coalesce(array_agg(x.n order by x.ord), '{}'::text[])
           from (
             select min(ord) as ord,
                    case when typ in ('Load Securement / Weights & Dimensions', 'Load Securement (NSC Std 10)', 'Load Securement', 'NSC Std 10', 'NSC Standard 10', 'Weights & Dimensions', 'Weights and Dimensions', 'Commercial Vehicles', 'Commercial Vehicle', 'Comercial Vehicles', 'Comercial Vehicle')
                         then 'Commercial Vehicles (Load Securement / Weights & Dimensions)'
                         else typ end as n
               from unnest(coalesce(required_tickets, '{}'::text[])) with ordinality as u(typ, ord)
              group by 2
           ) x
       ),
       updated_at = now(),
       synced_at  = now()
 where required_tickets is not null
   and required_tickets && array['Load Securement / Weights & Dimensions', 'Load Securement (NSC Std 10)', 'Load Securement', 'NSC Std 10', 'NSC Standard 10', 'Weights & Dimensions', 'Weights and Dimensions', 'Commercial Vehicles', 'Commercial Vehicle', 'Comercial Vehicles', 'Comercial Vehicle']::text[];

-- Convert WorkHub Commercial Vehicles training -> required ticket, then
-- drop the training row. Two statements so the delete can see new tickets.
with src as (
  select r.id, r.worker_id, r.completed_on, r.expires_on, r.notes, r.created_by,
         r.signoff_path, r.signoff_on, r.signoff_label,
         exists (
           select 1 from public.tickets t
            where t.worker_id = r.worker_id
              and not t.deleted
              and t.ticket_type in ('Commercial Vehicles (Load Securement / Weights & Dimensions)', 'Load Securement / Weights & Dimensions', 'Load Securement (NSC Std 10)', 'Load Securement', 'NSC Std 10', 'NSC Standard 10', 'Weights & Dimensions', 'Weights and Dimensions', 'Commercial Vehicles', 'Commercial Vehicle', 'Comercial Vehicles', 'Comercial Vehicle')
         ) as has_ticket
    from public.training_records r
    join public.profiles p on p.id = r.worker_id
   where not r.deleted
     and r.title in ('Commercial Vehicles', 'Commercial Vehicle', 'Comercial Vehicles', 'Comercial Vehicle')
     and lower(p.email) in ('bjweldridge@gmail.com', 'fieselbraden@gmail.com', 'kylemgross@gmail.com', 'chad@justall.ca')
),
ins as (
  insert into public.tickets (
    worker_id, ticket_type, title, issuer, issued_on, expires_on, photo_paths,
    verified, notes, created_by, signoff_path, signoff_on, signoff_label,
    deleted, created_at, updated_at, synced_at
  )
  select s.worker_id, 'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'WorkHub',
         s.completed_on, s.expires_on, '{}'::text[],
         false, coalesce(nullif(s.notes, ''), 'from WorkHub online course'),
         s.created_by, s.signoff_path, s.signoff_on, s.signoff_label,
         false, now(), now(), now()
    from src s
   where not s.has_ticket
  returning worker_id
)
update public.training_records r
   set deleted    = true,
       updated_at = now(),
       synced_at  = now()
 where r.id in (
         select src.id from src
          where src.has_ticket
             or src.worker_id in (select ins.worker_id from ins)
       );


-- =====================================================================
-- 26. Workers can be added before their email / login is known
-- =====================================================================
-- Allow an admin to add a worker before their email / login is known.
-- The profile still uses an auth.users row (so existing delete/cascade and
-- RLS keep working) but the email can be empty. Chad can add the email later
-- and use Send sign-in email / Copy sign-in link to create the login.
-- Idempotent.

create extension if not exists pgcrypto;

create unique index if not exists profiles_email_uidx
  on public.profiles (lower(email))
  where email is not null and email <> '' and not deleted;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  inv public.invites%rowtype;
  no_admin boolean;
begin
  perform pg_advisory_xact_lock(4242);
  select not exists (select 1 from public.profiles where role = 'admin' and active and not deleted) into no_admin;
  if new.email is not null then
    select * into inv from public.invites where email = lower(new.email);
  end if;
  insert into public.profiles (id, email, full_name, role, active)
  values (
    new.id,
    lower(new.email),
    coalesce(nullif(inv.full_name, ''), nullif(new.raw_user_meta_data ->> 'full_name', ''), nullif(split_part(new.email, '@', 1), '')),
    case when no_admin then 'admin' else coalesce(inv.role, 'employee') end,
    no_admin or inv.email is not null
  )
  on conflict (id) do update
    set email = coalesce(nullif(lower(excluded.email), ''), public.profiles.email),
        full_name = coalesce(nullif(public.profiles.full_name, ''), excluded.full_name),
        updated_at = now(),
        synced_at = now();
  if inv.email is not null then
    delete from public.invites where email = inv.email;
  end if;
  return new;
end $$;

create or replace function public.admin_create_worker(p_full_name text, p_role text default 'employee')
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := gen_random_uuid();
  rec public.profiles%rowtype;
  r text := case when p_role = 'admin' then 'admin' else 'employee' end;
begin
  if not public.is_admin() then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  if p_full_name is null or btrim(p_full_name) = '' then
    raise exception 'A name is required.' using errcode = '22023';
  end if;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    email_change_token_current, email_change_confirm_status,
    is_sso_user, is_anonymous
  ) values (
    '00000000-0000-0000-0000-000000000000',
    uid,
    'authenticated', 'authenticated',
    null,
    crypt(encode(gen_random_bytes(24), 'hex'), gen_salt('bf')),
    null,
    '{"provider":"email","providers":["email"]}'::jsonb,
    jsonb_build_object('full_name', btrim(p_full_name)),
    now(), now(),
    '', '', '', '',
    '', 0,
    false, false
  );

  update public.profiles
     set full_name = btrim(p_full_name),
         role      = r,
         active    = true,
         email     = null,
         updated_at = now(),
         synced_at  = now()
   where id = uid
  returning * into rec;

  if rec.id is null then
    raise exception 'Could not create the worker profile.';
  end if;
  return rec;
end $$;

revoke all on function public.admin_create_worker(text, text) from public, anon;
grant execute on function public.admin_create_worker(text, text) to authenticated;

-- =====================================================================
-- 27. WorkHub wallet cards: employer-stamped PDFs awaiting the driver's
--     own signature on the left-hand (worker) line. Audit events are
--     append-only and written by triggers. Signed PDFs live in the
--     private safety-files bucket under wallet-cards/<worker_id>/.
--     Idempotent.
-- =====================================================================

alter table public.training_records add column if not exists file_paths text[] not null default '{}';
alter table public.tickets          add column if not exists file_paths text[] not null default '{}';

create table if not exists public.wallet_cards (
  id                   uuid primary key default gen_random_uuid(),
  worker_id            uuid not null references public.profiles (id) on delete cascade,
  ticket_id            uuid references public.tickets (id) on delete set null,
  training_record_id   uuid references public.training_records (id) on delete set null,
  title                text not null,
  ticket_type          text,
  issuer               text,
  certificate_number   text,
  issued_on            date,
  expires_on           date,
  source               text not null default 'workhub',
  employer_file_path   text,
  signed_file_path     text,
  preview_path         text,
  status               text not null default 'awaiting_driver'
                         check (status in ('awaiting_driver', 'fully_signed')),
  employer_signed_by   uuid references public.profiles (id) on delete set null,
  employer_signed_at   timestamptz,
  driver_signed_by     uuid references public.profiles (id) on delete set null,
  driver_signed_at     timestamptz,
  driver_attested      boolean not null default false,
  sha256               text,
  deleted              boolean not null default false,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  synced_at            timestamptz not null default now(),
  created_by           uuid default auth.uid() references public.profiles (id) on delete set null
);

create table if not exists public.wallet_card_events (
  id             uuid primary key default gen_random_uuid(),
  wallet_card_id uuid not null references public.wallet_cards (id) on delete cascade,
  event          text not null check (event in ('employer_stamped', 'driver_signed')),
  actor_id       uuid references public.profiles (id) on delete set null,
  at             timestamptz not null default now(),
  sha256         text,
  notes          text
);

create index if not exists wallet_cards_synced_idx   on public.wallet_cards (synced_at);
create index if not exists wallet_cards_worker_idx   on public.wallet_cards (worker_id);
create index if not exists wallet_cards_status_idx   on public.wallet_cards (status) where not deleted;
create index if not exists wallet_cards_ticket_idx   on public.wallet_cards (ticket_id);
create index if not exists wallet_cards_training_idx on public.wallet_cards (training_record_id);
create index if not exists wallet_card_events_card_idx on public.wallet_card_events (wallet_card_id, at);

drop trigger if exists fleet_stamp on public.wallet_cards;
create trigger fleet_stamp before insert or update on public.wallet_cards
  for each row execute function public.fleet_stamp();

-- Only the worker (auth.uid() = worker_id) may move a card to fully_signed
-- or write driver signature fields. Admins may load / edit metadata but
-- cannot sign the worker line for someone else. Re-sync of an already
-- signed row is allowed if the signature fields do not change.
create or replace function public.wallet_card_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if not public.is_admin() then
      new.worker_id := old.worker_id;
      new.created_by := old.created_by;
      new.employer_file_path := old.employer_file_path;
      new.employer_signed_by := old.employer_signed_by;
      new.employer_signed_at := old.employer_signed_at;
      new.ticket_id := old.ticket_id;
      new.training_record_id := old.training_record_id;
      new.title := old.title;
      new.ticket_type := old.ticket_type;
      new.certificate_number := old.certificate_number;
      new.source := old.source;
      new.preview_path := old.preview_path;
    end if;

    if old.status = 'fully_signed' then
      -- Keep a completed signature stable (last-write-wins sync must not
      -- overwrite it with an older awaiting_driver copy).
      new.status := 'fully_signed';
      new.driver_signed_by := old.driver_signed_by;
      new.driver_signed_at := old.driver_signed_at;
      new.driver_attested := old.driver_attested;
      new.signed_file_path := old.signed_file_path;
      new.sha256 := old.sha256;
      return new;
    end if;

    if new.status = 'fully_signed' then
      if new.driver_signed_by is distinct from new.worker_id
         or new.driver_attested is not true
         or new.driver_signed_at is null
         or new.signed_file_path is null
         or new.sha256 is null then
        raise exception 'wallet card is not fully signed';
      end if;
      -- Only the worker themselves may apply the first signature.
      if (select auth.uid()) is distinct from new.worker_id then
        raise exception 'only the worker can sign the worker line';
      end if;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists wallet_card_guard on public.wallet_cards;
create trigger wallet_card_guard before insert or update on public.wallet_cards
  for each row execute function public.wallet_card_guard();

-- Append-only audit + attach the signed PDF to the linked ticket / training record.
create or replace function public.wallet_card_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and new.employer_signed_by is not null then
    insert into public.wallet_card_events (wallet_card_id, event, actor_id, at, notes)
    values (new.id, 'employer_stamped', new.employer_signed_by, coalesce(new.employer_signed_at, now()), 'employer line stamped');
  end if;

  if tg_op = 'UPDATE' and new.status = 'fully_signed' and (old.status is distinct from 'fully_signed') then
    insert into public.wallet_card_events (wallet_card_id, event, actor_id, at, sha256, notes)
    values (new.id, 'driver_signed', new.driver_signed_by, coalesce(new.driver_signed_at, now()), new.sha256, 'worker line signed');

    if new.ticket_id is not null and new.signed_file_path is not null then
      update public.tickets
         set file_paths = case
               when new.signed_file_path = any (coalesce(file_paths, '{}')) then file_paths
               else coalesce(file_paths, '{}') || new.signed_file_path
             end,
             updated_at = now(),
             synced_at = now()
       where id = new.ticket_id;
    end if;
    if new.training_record_id is not null and new.signed_file_path is not null then
      update public.training_records
         set file_paths = case
               when new.signed_file_path = any (coalesce(file_paths, '{}')) then file_paths
               else coalesce(file_paths, '{}') || new.signed_file_path
             end,
             updated_at = now(),
             synced_at = now()
       where id = new.training_record_id;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists wallet_card_after on public.wallet_cards;
create trigger wallet_card_after after insert or update on public.wallet_cards
  for each row execute function public.wallet_card_after();

alter table public.wallet_cards enable row level security;
alter table public.wallet_card_events enable row level security;

drop policy if exists wallet_cards_read on public.wallet_cards;
drop policy if exists wallet_cards_insert on public.wallet_cards;
drop policy if exists wallet_cards_update on public.wallet_cards;
drop policy if exists wallet_cards_delete on public.wallet_cards;
create policy wallet_cards_read on public.wallet_cards for select to authenticated
  using (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
-- Admin-only for new cards. Members may "insert" only when the row already
-- exists and is theirs: the live PWA syncs a signature with upsert
-- (INSERT … ON CONFLICT DO UPDATE), which requires an INSERT WITH CHECK.
-- wallet_card_is_mine is SECURITY DEFINER so the policy does not recurse.
create or replace function public.wallet_card_is_mine(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.wallet_cards
    where id = p_id
      and worker_id = (select auth.uid())
      and not deleted
  );
$$;
revoke all on function public.wallet_card_is_mine(uuid) from public;
grant execute on function public.wallet_card_is_mine(uuid) to authenticated;
create policy wallet_cards_insert on public.wallet_cards for insert to authenticated
  with check (
    public.is_admin()
    or (
      public.is_member()
      and worker_id = (select auth.uid())
      and public.wallet_card_is_mine(id)
    )
  );
-- Workers may update only their own awaiting card (the guard enforces the
-- signed-fields contract). Admins may update metadata / pull-sync rows.
create policy wallet_cards_update on public.wallet_cards for update to authenticated
  using (
    public.is_admin()
    or (public.is_member() and worker_id = (select auth.uid()) and not deleted)
  )
  with check (
    public.is_admin()
    or (public.is_member() and worker_id = (select auth.uid()))
  );
create policy wallet_cards_delete on public.wallet_cards for delete to authenticated
  using (public.is_admin());

drop policy if exists wallet_card_events_read on public.wallet_card_events;
drop policy if exists wallet_card_events_insert on public.wallet_card_events;
drop policy if exists wallet_card_events_update on public.wallet_card_events;
drop policy if exists wallet_card_events_delete on public.wallet_card_events;
create policy wallet_card_events_read on public.wallet_card_events for select to authenticated
  using (
    public.is_admin()
    or (public.is_member() and exists (
          select 1 from public.wallet_cards c
           where c.id = wallet_card_id and c.worker_id = (select auth.uid())
        ))
  );
-- No insert/update/delete policies for authenticated: events are trigger-written.

grant select, insert, update, delete on public.wallet_cards to authenticated;
grant select on public.wallet_card_events to authenticated;
revoke all on public.wallet_cards, public.wallet_card_events from anon;
revoke insert, update, delete on public.wallet_card_events from authenticated, anon, public;

revoke execute on function public.wallet_card_guard(), public.wallet_card_after() from public, anon, authenticated;

-- Storage: wallet-cards/<worker_id>/... is readable by that worker and admins;
-- writable by that worker (new signed PDF) and by admins (employer PDF + preview).
drop policy if exists safety_files_read   on storage.objects;
drop policy if exists safety_files_insert on storage.objects;
drop policy if exists safety_files_update on storage.objects;
drop policy if exists safety_files_delete on storage.objects;
create policy safety_files_read on storage.objects for select to authenticated using (
  bucket_id = 'safety-files' and (public.is_admin() or (public.is_member() and (
    split_part(name, '/', 1) in ('docs', 'meetings') or split_part(name, '/', 2) = (select auth.uid())::text))));
create policy safety_files_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'safety-files' and (public.is_admin() or (public.is_member() and (
    split_part(name, '/', 1) = 'meetings' or
    (split_part(name, '/', 1) in ('incidents', 'tickets', 'flha', 'sig', 'wallet-cards', 'reimbursements') and split_part(name, '/', 2) = (select auth.uid())::text)))));
create policy safety_files_update on storage.objects for update to authenticated using (bucket_id = 'safety-files' and public.is_admin());
create policy safety_files_delete on storage.objects for delete to authenticated using (bucket_id = 'safety-files' and public.is_admin());

-- =====================================================================
-- 28. Kelt rate matching: pad LSDs (including short forms like 11-31 / 1-14), and treat ticket customer
--     "Kelt" as the existing "Kelt Exploration Ltd" card in the matcher
--     only. Does not rename tickets or cards. Also: there is no default
--     per-m³ rate (default hourly / wait / chain-up may still apply).
--     Idempotent.
-- =====================================================================

create or replace function public.rate_loc_parts(s text)
returns text[]
language plpgsql
immutable
parallel safe
set search_path = public as $$
declare
  t text := lower(regexp_replace(btrim(coalesce(s, '')), '\s+', '', 'g'));
  mer text := '';
  body text := t;
  m text[];
  parts text[];
  widths int[] := array[2, 2, 3, 2];
  i int;
  out text[] := '{}';
begin
  if t = '' then return null; end if;
  m := regexp_match(t, '^(.+)w([1-6])$');
  if m is not null then
    body := rtrim(m[1], '-');
    mer := 'w' || m[2];
  end if;
  parts := array_remove(string_to_array(body, '-'), '');
  if parts is null or array_length(parts, 1) is null or array_length(parts, 1) > 4 then
    return null;
  end if;
  for i in 1..array_length(parts, 1) loop
    if parts[i] !~ '^\d{1,3}$' then return null; end if;
    out := out || lpad(parts[i], widths[i], '0');
  end loop;
  if mer <> '' then out := out || mer; end if;
  return out;
end $$;

create or replace function public.rate_loc_key(s text)
returns text
language plpgsql
immutable
parallel safe
set search_path = public as $$
declare
  p text[] := public.rate_loc_parts(s);
  mer text;
  lastn int;
begin
  if p is null then return lower(btrim(coalesce(s, ''))); end if;
  lastn := array_length(p, 1);
  if p[lastn] ~ '^w[1-6]$' then
    mer := p[lastn];
    if lastn = 1 then return mer; end if;
    return array_to_string(p[1:lastn-1], '-') || mer;
  end if;
  return array_to_string(p, '-');
end $$;

create or replace function public.rate_loc_match(a text, b text)
returns boolean
language plpgsql
immutable
parallel safe
set search_path = public as $$
declare
  pa text[] := public.rate_loc_parts(a);
  pb text[] := public.rate_loc_parts(b);
  a_mer text := '';
  b_mer text := '';
  a_n text[];
  b_n text[];
  na int;
  nb int;
  n int;
  i int;
begin
  if pa is null or pb is null then
    return public.rate_loc_key(a) = public.rate_loc_key(b);
  end if;
  na := array_length(pa, 1); nb := array_length(pb, 1);
  if pa[na] ~ '^w[1-6]$' then a_mer := pa[na]; a_n := pa[1:na-1]; else a_n := pa; end if;
  if pb[nb] ~ '^w[1-6]$' then b_mer := pb[nb]; b_n := pb[1:nb-1]; else b_n := pb; end if;
  if a_mer <> '' and b_mer <> '' and a_mer <> b_mer then return false; end if;
  n := least(coalesce(array_length(a_n, 1), 0), coalesce(array_length(b_n, 1), 0));
  if n < 1 then return false; end if;
  for i in 1..n loop
    if a_n[i] <> b_n[i] then return false; end if;
  end loop;
  return true;
end $$;


create or replace function public.rate_customer_key(s text)
returns text
language sql
immutable
parallel safe
set search_path = public as $$
  select case n
    when 'kelt' then 'kelt exploration'
    when 'whitecap' then 'whitecap resources'
    when 'arc' then 'arc resources'
    when 'cnrl' then 'canadian natural resources'
    when 'advantage' then 'advantage energy'
    when 'cenovus' then 'cenovus energy'
    when 'ovintiv' then 'ovintiv canada'
    when 'prairie west' then 'prairie west ventures'
    when 'alta gas' then 'altagas'
    when 'nuvista' then 'nuvista energy'
    when 'brenntag' then 'brenntag canada'
    when 'pivotal' then 'pivotal energy partners'
    else n
  end
  from (
    select btrim(regexp_replace(
      btrim(regexp_replace(
        btrim(regexp_replace(
          regexp_replace(lower(btrim(coalesce(s, ''))), '\([^)]*\)', ' ', 'g'),
          '[^a-z0-9]+', ' ', 'g'
        )),
        '\m(ltd|limited|inc|incorporated|ulc|llc|corp|corporation|co)\M', ' ', 'g'
      )),
      '\s+', ' ', 'g'
    )) as n
  ) x;
$$;

revoke execute on function public.rate_loc_parts(text), public.rate_loc_key(text), public.rate_loc_match(text, text), public.rate_customer_key(text) from public, anon;
grant execute on function public.rate_loc_parts(text), public.rate_loc_key(text), public.rate_loc_match(text, text), public.rate_customer_key(text) to authenticated;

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
end $$;

-- ---- driver pay (fleet_31; same objects as supabase/fleet_31_driver_pay.sql) ----
-- fleet_31_driver_pay.sql
-- Driver pay % and line-haul (lane rate × m³ only). FSC and other company $ stay office-only.
-- NOT APPLIED TO LIVE. Prepared for a later approved apply. Tests use the same objects in schema.sql.

-- Per-driver pay percent (0–100). Not a profiles column: employees can already
-- read every profile, and a column there would leak other drivers' %.
create table if not exists public.driver_pay_settings (
  id           uuid primary key default gen_random_uuid(),
  driver_id    uuid not null unique references public.profiles (id) on delete cascade,
  pay_percent  numeric(6,2) not null,
  updated_by   uuid references public.profiles (id),
  deleted      boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  synced_at    timestamptz not null default now(),
  constraint driver_pay_settings_pct_ck check (pay_percent >= 0 and pay_percent <= 100)
);

drop trigger if exists fleet_stamp on public.driver_pay_settings;
create trigger fleet_stamp before insert or update on public.driver_pay_settings
  for each row execute function public.fleet_stamp();

alter table public.driver_pay_settings enable row level security;
alter table public.driver_pay_settings force row level security;

drop policy if exists driver_pay_settings_admin_all on public.driver_pay_settings;
drop policy if exists driver_pay_settings_own_read on public.driver_pay_settings;
drop policy if exists driver_pay_settings_own_insert on public.driver_pay_settings;
drop policy if exists driver_pay_settings_own_update on public.driver_pay_settings;
create policy driver_pay_settings_admin_all on public.driver_pay_settings
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
create policy driver_pay_settings_own_read on public.driver_pay_settings
  for select to authenticated
  using (driver_id = auth.uid() and not deleted);
-- Drivers may set or change only their own pay %. They cannot change another
-- driver's row, and they cannot delete rows.
create policy driver_pay_settings_own_insert on public.driver_pay_settings
  for insert to authenticated
  with check (driver_id = auth.uid() and not deleted);
create policy driver_pay_settings_own_update on public.driver_pay_settings
  for update to authenticated
  using (driver_id = auth.uid())
  with check (driver_id = auth.uid() and not deleted);

grant select, insert, update, delete on public.driver_pay_settings to authenticated;

-- Sanitized lane list for the driver ticket form (offline match). No FSC, no hourly,
-- no notes. Drivers can read company $/m³ for lanes; they cannot read lane_rates,
-- customer_rates, or load_ticket_rates. View is owned by the table owner so it
-- can be selected without opening those tables' RLS.
create or replace view public.driver_line_haul_lanes
  with (security_barrier = true) as
select
  id,
  customer,
  from_location,
  to_location,
  axles,
  basis,
  rate_m3,
  effective_date,
  created_at,
  updated_at,
  synced_at,
  deleted,
  rate_hour
from public.lane_rates;

grant select on public.driver_line_haul_lanes to authenticated;
revoke insert, update, delete on public.driver_line_haul_lanes from authenticated, anon, public;

-- ---- fleet_32_driver_pay_components (not applied live yet; included so local tests have it) ----
-- fleet_32_driver_pay_components.sql
-- When a ticket matches a cube (per m³) lane, driver pay base is
--   cube (lane rate × m³)
--   + hourly (lane rate_hour if set, else the customer or default card)
--   + wait (customer or default card rate_wait × wait hours)
--   + chain-ups (customer or default card chainup_charge × chain-ups)
-- summing only components that are present on the ticket (qty > 0 and a rate exists).
-- FSC and other charges stay office-only and are never returned.
-- This file is the next live migration; do not apply it until Chad approves.
-- Tests use the same objects in schema.sql.

-- Lane form matching may now also see the lane's hourly rate (still no FSC).
-- rate_hour is appended so CREATE OR REPLACE can add it to the existing view.
create or replace view public.driver_line_haul_lanes
  with (security_barrier = true) as
select
  id,
  customer,
  from_location,
  to_location,
  axles,
  basis,
  rate_m3,
  effective_date,
  created_at,
  updated_at,
  synced_at,
  deleted,
  rate_hour
from public.lane_rates;

grant select on public.driver_line_haul_lanes to authenticated;
revoke insert, update, delete on public.driver_line_haul_lanes from authenticated, anon, public;

-- Sanitized customer / default extras for offline pay: hourly, wait, chain-up only.
-- No FSC, no other charges, no per-m³ (a default or card m³ must never price a ticket).
drop view if exists public.driver_customer_pay_rates; -- fleet_46 appends effective_date; a re-run recreates the view
create or replace view public.driver_customer_pay_rates
  with (security_barrier = true) as
select
  id,
  customer,
  is_default,
  rate_hour,
  rate_wait,
  chainup_charge,
  created_at,
  updated_at,
  synced_at,
  deleted
from public.customer_rates;

grant select on public.driver_customer_pay_rates to authenticated;
revoke insert, update, delete on public.driver_customer_pay_rates from authenticated, anon, public;
revoke all on public.driver_customer_pay_rates from anon, public;

-- Own customer card first, else the default card. Never returns FSC or m³.
create or replace function public.driver_pay_card_rates(p_customer text)
returns table (rate_hour numeric, rate_wait numeric, chainup_charge numeric)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return query
  select c.rate_hour, c.rate_wait, c.chainup_charge
  from public.customer_rates c
  where not c.deleted
    and not c.is_default
    and public.rate_customer_key(c.customer) = public.rate_customer_key(p_customer)
  limit 1;
  if found then
    return;
  end if;
  return query
  select c.rate_hour, c.rate_wait, c.chainup_charge
  from public.customer_rates c
  where not c.deleted and c.is_default
  limit 1;
end;
$$;

revoke all on function public.driver_pay_card_rates(text) from public, anon, authenticated;

-- Recreate the matcher so it can also return the lane hourly rate (return type change).
drop function if exists public.match_line_haul_lane(text, text, text, integer);
create function public.match_line_haul_lane(
  p_customer text,
  p_from text,
  p_to text,
  p_axles integer
) returns table (
  id uuid,
  customer text,
  from_location text,
  to_location text,
  axles integer,
  rate_m3 numeric,
  rate_hour numeric
)
language sql
stable
security definer
set search_path = public
as $$
  with ranked as (
    select
      l.id, l.customer, l.from_location, l.to_location, l.axles, l.rate_m3, l.rate_hour,
      case
        when coalesce(btrim(l.from_location), '') = '' then 'any'
        when coalesce(btrim(p_from), '') = '' then 'no'
        when public.rate_loc_match(l.from_location, p_from) then 'yes'
        else 'no'
      end as fm,
      case
        when coalesce(btrim(l.to_location), '') = '' then 'any'
        when coalesce(btrim(p_to), '') = '' then 'no'
        when public.rate_loc_match(l.to_location, p_to) then 'yes'
        else 'no'
      end as tm,
      case when l.axles is not null and p_axles is not null and l.axles = p_axles then 1 else 0 end as axle_hit,
      l.effective_date, l.created_at
    from public.lane_rates l
    where not l.deleted
      and public.rate_customer_key(l.customer) = public.rate_customer_key(p_customer)
      and l.rate_m3 is not null
      and (
        (p_axles is not null and l.axles is not null and l.axles = p_axles)
        or (l.axles is null)
      )
  ), scored as (
    select *,
      case
        when fm = 'no' or tm = 'no' then 0
        when fm = 'yes' and tm = 'yes' then 3
        when fm = 'yes' or tm = 'yes' then 2
        else 1
      end as score
    from ranked
  )
  select s.id, s.customer, s.from_location, s.to_location, s.axles, s.rate_m3, s.rate_hour
  from scored s
  where s.score > 0
  order by s.axle_hit desc, s.score desc, s.effective_date desc nulls last, s.created_at desc nulls last
  limit 1;
$$;

-- Optional hours / wait / chain-ups; 5-argument calls still work (defaults null).
drop function if exists public.preview_line_haul(text, text, text, integer, numeric);
drop function if exists public.preview_line_haul(text, text, text, integer, numeric, numeric, numeric, numeric);
create function public.preview_line_haul(
  p_customer text,
  p_from text,
  p_to text,
  p_axles integer,
  p_volume numeric,
  p_hours numeric default null,
  p_wait_hours numeric default null,
  p_chain_ups numeric default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  lane record;
  card record;
  cube numeric := 0;
  hour_rate numeric;
  wait_rate numeric;
  chain_rate numeric;
  hourly numeric := null;
  wait_amt numeric := null;
  chain_amt numeric := null;
  base numeric := 0;
  out jsonb;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_volume is null or p_volume <= 0 then
    return jsonb_build_object('matched', false);
  end if;
  select * into lane from public.match_line_haul_lane(p_customer, p_from, p_to, p_axles);
  if not found or lane.rate_m3 is null then
    return jsonb_build_object('matched', false);
  end if;
  select * into card from public.driver_pay_card_rates(p_customer);
  cube := round(lane.rate_m3 * p_volume, 2);
  base := cube;
  hour_rate := coalesce(lane.rate_hour, card.rate_hour);
  wait_rate := card.rate_wait;
  chain_rate := card.chainup_charge;
  if hour_rate is not null and p_hours is not null and p_hours > 0 then
    hourly := round(hour_rate * p_hours, 2);
    base := base + hourly;
  else
    hour_rate := null;
  end if;
  if wait_rate is not null and p_wait_hours is not null and p_wait_hours > 0 then
    wait_amt := round(wait_rate * p_wait_hours, 2);
    base := base + wait_amt;
  else
    wait_rate := null;
  end if;
  if chain_rate is not null and p_chain_ups is not null and p_chain_ups > 0 then
    chain_amt := round(chain_rate * p_chain_ups, 2);
    base := base + chain_amt;
  else
    chain_rate := null;
  end if;
  out := jsonb_build_object(
    'matched', true,
    'rate_m3', lane.rate_m3,
    'volume_m3', p_volume,
    'line_haul', cube,
    'pay_base', base,
    'from_location', lane.from_location,
    'to_location', lane.to_location,
    'customer', lane.customer
  );
  if hourly is not null then
    out := out || jsonb_build_object('hours', p_hours, 'rate_hour', hour_rate, 'hourly', hourly);
  end if;
  if wait_amt is not null then
    out := out || jsonb_build_object('wait_hours', p_wait_hours, 'rate_wait', wait_rate, 'wait', wait_amt);
  end if;
  if chain_amt is not null then
    out := out || jsonb_build_object('chain_ups', p_chain_ups, 'chainup_charge', chain_rate, 'chain', chain_amt);
  end if;
  return out;
end;
$$;

-- Return type change: add component columns. line_haul stays the cube amount;
-- pay_base is the sum used for driver pay. No FSC / ticket-total / cost columns.
drop view if exists public.driver_ticket_pay; -- fleet_37 view that depends on my_ticket_pay (recreated by the fleet_37 part below)
drop function if exists public.my_ticket_pay(text, uuid);
create function public.my_ticket_pay(
  p_month text default null,
  p_driver_id uuid default null
) returns table (
  ticket_id uuid,
  ticket_date date,
  ticket_number text,
  customer text,
  from_location text,
  to_location text,
  volume_m3 numeric,
  rate_m3 numeric,
  line_haul numeric,
  hours numeric,
  rate_hour numeric,
  hourly numeric,
  wait_hours numeric,
  rate_wait numeric,
  wait numeric,
  chain_ups numeric,
  chainup_charge numeric,
  chain numeric,
  pay_base numeric,
  pay_percent numeric,
  driver_pay numeric,
  matched boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  target uuid;
  ym text;
  start_d date;
  end_d date;
  pct numeric;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  target := uid;
  if p_driver_id is not null then
    if p_driver_id is distinct from uid and not public.is_admin() then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    target := p_driver_id;
  end if;
  if p_month is null or btrim(p_month) = '' then
    ym := to_char(timezone('America/Edmonton', now()), 'YYYY-MM');
  else
    ym := p_month;
  end if;
  if ym !~ '^\d{4}-\d{2}$' then
    raise exception 'month must be YYYY-MM';
  end if;
  start_d := (ym || '-01')::date;
  end_d := (start_d + interval '1 month')::date;
  select s.pay_percent into pct
    from public.driver_pay_settings s
    where s.driver_id = target and not s.deleted;
  return query
  with tickets as (
    select t.*
    from public.load_tickets t
    where t.driver_id = target
      and not t.deleted
      and t.ticket_date >= start_d
      and t.ticket_date < end_d
  ), priced as (
    select
      t.id,
      t.ticket_date,
      t.ticket_number,
      t.customer,
      t.from_location,
      t.to_location,
      t.volume_m3,
      t.hours,
      t.wait_hours,
      t.chain_ups,
      case
        when r.lane_id is not null and r.rate_m3 is not null then r.rate_m3
        else m.rate_m3
      end as rate_m3,
      case
        when t.hours is not null and t.hours > 0
          then coalesce(r.rate_hour, m.rate_hour, c.rate_hour)
      end as rate_hour,
      case
        when t.wait_hours is not null and t.wait_hours > 0
          then coalesce(r.rate_wait, c.rate_wait)
      end as rate_wait,
      case
        when t.chain_ups is not null and t.chain_ups > 0
          then coalesce(r.chainup_charge, c.chainup_charge)
      end as chainup_charge
    from tickets t
    left join public.load_ticket_rates r
      on r.id = t.id and not r.deleted
    left join lateral public.match_line_haul_lane(t.customer, t.from_location, t.to_location, t.axles) m on true
    left join lateral public.driver_pay_card_rates(t.customer) c on true
  )
  select
    p.id,
    p.ticket_date,
    p.ticket_number,
    p.customer,
    p.from_location,
    p.to_location,
    p.volume_m3,
    p.rate_m3,
    case when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0
         then round(p.rate_m3 * p.volume_m3, 2) end,
    case when p.rate_hour is not null then p.hours end,
    p.rate_hour,
    case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end,
    case when p.rate_wait is not null then p.wait_hours end,
    p.rate_wait,
    case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end,
    case when p.chainup_charge is not null then p.chain_ups::numeric end,
    p.chainup_charge,
    case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end,
    case when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0 then
      round(p.rate_m3 * p.volume_m3, 2)
      + coalesce(case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end, 0)
      + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
      + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
    end,
    pct,
    case when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0 and pct is not null then
      round((
        round(p.rate_m3 * p.volume_m3, 2)
        + coalesce(case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end, 0)
        + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
        + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
      ) * pct / 100.0, 2)
    end,
    (p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0)
  from priced p
  order by p.ticket_date, p.ticket_number, p.id;
end;
$$;

revoke all on function public.match_line_haul_lane(text, text, text, integer) from public, anon;
revoke all on function public.preview_line_haul(text, text, text, integer, numeric, numeric, numeric, numeric) from public, anon;
revoke all on function public.my_ticket_pay(text, uuid) from public, anon;
grant execute on function public.match_line_haul_lane(text, text, text, integer) to authenticated;
grant execute on function public.preview_line_haul(text, text, text, integer, numeric, numeric, numeric, numeric) to authenticated;
grant execute on function public.my_ticket_pay(text, uuid) to authenticated;

revoke all on public.driver_line_haul_lanes from anon, public;
revoke all on public.driver_customer_pay_rates from anon, public;
grant select on public.driver_line_haul_lanes to authenticated;
grant select on public.driver_customer_pay_rates to authenticated;
revoke insert, update, delete on public.driver_line_haul_lanes from authenticated;
revoke insert, update, delete on public.driver_customer_pay_rates from authenticated;

revoke all on public.driver_pay_settings from anon, public;
grant select, insert, update, delete on public.driver_pay_settings to authenticated;

-- Re-assert pay-settings grants (unchanged by this migration).
revoke all on public.driver_pay_settings from anon, public;
grant select, insert, update, delete on public.driver_pay_settings to authenticated;

-- Default privileges can leave TRUNCATE/REFERENCES/TRIGGER/MAINTAIN on new views.
-- RLS does not cover TRUNCATE. Authenticated should only SELECT these sanitized views.
-- No data is dropped or altered.
revoke all on public.driver_line_haul_lanes from anon, public, authenticated;
revoke all on public.driver_customer_pay_rates from anon, public, authenticated;
grant select on public.driver_line_haul_lanes to authenticated;
grant select on public.driver_customer_pay_rates to authenticated;
revoke insert, update, delete, truncate on public.driver_line_haul_lanes from authenticated;
revoke insert, update, delete, truncate on public.driver_customer_pay_rates from authenticated;

-- ---- fleet_35_employee_own_data ----
-- fleet_35: employees see their own personal records, not other drivers'
-- tickets, pay, or personal files. Revised after Chad (pt131u): "Let them still
-- see pre trip, who's in a truck, every meeting with attendees."
--
-- Approved by Chad (2026-12-03) and applied with the MCP apply_migration. Safe to run twice.
--
-- PostgreSQL row-level security cannot hide columns, only rows. So this
-- migration does not let an employee SELECT * FROM profiles for other people
-- (that would include email and role). A names-only view, worker_names (over a
-- small security-definer function), lets a member read every worker's id and full name — and the flags the
-- screens need (active, deleted, plus updated_at / synced_at so phones
-- stay in sync) — without email, role or any other profile field.
--
-- What this migration changes (admins keep full access everywhere):
--   1. profiles             employee reads only their own row (email, role, …)
--   2. worker_names (new)   every member can read id + full name of everyone
--   3. documents, bulletins, courses
--                           employee reads published rows for 'all' / 'employee',
--                           or 'selected' rows that name them
--
-- Left as they are today (Chad, pt131u):
--   inspections / pre-trips     every member can read every inspection
--   driver_equipment            every member can see who is in which truck
--   meetings + attendees        every member can read every meeting
--   storage                     inspection-photos and safety-files/meetings/*
--                               stay readable by every member
--   defects, maintenance_logs   stay shared (do-not-drive + unit history),
--                               including the name of who reported / entered them
--   units, binder_docs, binder files, settings, published policies / SDS,
--   lane_location_hints, and the driver rate views (no FSC, no company totals)
--
-- Already own-rows-only (no change):
--   tickets, load_tickets, worker_records, training_records, wallet_cards,
--   acknowledgements, course_attempts, hazard_assessments, incidents,
--   corrective_actions, driver_pay_settings, my_ticket_pay(), and
--   safety-files/<tickets|wallet-cards|flha|incidents|sig|loads>/<own uid>/

-- ---------------------------------------------------------------------
-- 1. profiles: own row only (admins still see everyone)
-- ---------------------------------------------------------------------
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated
  using (public.is_admin() or id = (select auth.uid()));

-- ---------------------------------------------------------------------
-- 2. names-only directory (id + full name; no email, role, or other fields)
--    Postgres cannot attach RLS to a view, and a plain view owned by the
--    table owner would also be readable by a pending (not-yet-approved) user.
--    A SECURITY DEFINER function enforces is_member() (or own row), and the
--    view is only a PostgREST-friendly skin over that function so sync can
--    SELECT it like any other table.
-- ---------------------------------------------------------------------
create or replace function public.worker_names_rows()
returns table (
  id uuid,
  full_name text,
  active boolean,
  deleted boolean,
  updated_at timestamptz,
  synced_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.full_name, p.active, p.deleted, p.updated_at, p.synced_at
    from public.profiles p
   where public.is_admin()
      or public.is_member()
      or p.id = auth.uid();
$$;

revoke all on function public.worker_names_rows() from public, anon;
grant execute on function public.worker_names_rows() to authenticated;

-- security_invoker: the view itself holds no privileges (so the Supabase linter does not flag it as a
-- SECURITY DEFINER view); the only elevated step is the function above, which returns id + name only.
create or replace view public.worker_names
  with (security_barrier = true, security_invoker = true) as
select id, full_name, active, deleted, updated_at, synced_at
  from public.worker_names_rows();

revoke all on public.worker_names from anon, public, authenticated;
grant select on public.worker_names to authenticated;
revoke insert, update, delete, truncate on public.worker_names from authenticated, anon, public;

-- ---------------------------------------------------------------------
-- 3. audience rules, enforced by the database and not only by the screen
-- ---------------------------------------------------------------------
drop policy if exists documents_read on public.documents;
create policy documents_read on public.documents for select to authenticated using (
  public.is_admin() or (public.is_member() and published and (
    audience in ('all', 'employee') or (audience = 'selected' and (select auth.uid()) = any (assigned_to)))));

drop policy if exists bulletins_read on public.bulletins;
create policy bulletins_read on public.bulletins for select to authenticated using (
  public.is_admin() or (public.is_member() and published and (
    audience in ('all', 'employee') or (audience = 'selected' and (select auth.uid()) = any (assigned_to)))));

drop policy if exists courses_read on public.courses;
create policy courses_read on public.courses for select to authenticated using (
  public.is_admin() or (public.is_member() and published and (
    audience in ('all', 'employee') or (audience = 'selected' and (select auth.uid()) = any (assigned_to)))));

-- ---- fleet_36_light_duty ----
-- Adds type = 'light' (Light duty) alongside truck and trailer. The three
-- live unit updates are only in supabase/fleet_36_light_duty.sql, so re-running
-- schema.sql never changes existing unit rows.
do $$
declare r record;
begin
  for r in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public' and t.relname = 'units' and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ~* '\mtype\M'
      and pg_get_constraintdef(c.oid) ~* 'truck'
  loop
    execute format('alter table public.units drop constraint if exists %I', r.conname);
  end loop;
  alter table public.units add constraint units_type_check
    check (type in ('truck', 'trailer', 'light'));
end $$;

-- ---- fleet_37_pay_type_and_rates_access (also in supabase/fleet_37_pay_type_and_rates_access.sql) ----
-- fleet_37: per-employee "Can see rates" switch and Pay type (% contract or Hourly).
-- Chad (pt134u): "a button on the admin side that will allow me to turn on and off the employee being able
-- to see rates. And have a choice to select on admin if they are % contract based or an hourly employee."
--
-- Approved by Chad; applied via the Supabase MCP. Safe to run twice. Defaults keep today's behaviour: no row = rates visible, % contract.
--
-- Where the new fields live: a NEW table, driver_pay_access, that only admins can write. It is
-- deliberately not a column on driver_pay_settings, because that table lets a driver update their own
-- row (they set their own pay %), and it is not a profiles column (fleet_35 keeps profiles own-row-only
-- for employees, but a column there would still be one policy slip away from other people's pay).
-- A driver can read their own row (so the phone knows what to show) and cannot insert, update or delete.
--
--   1. driver_pay_access        can_see_rates (default true), pay_type 'percent' | 'hourly' (default
--                               'percent'), hourly_wage (only used for hourly). Admin write, own read.
--   2. can_see_rates()          true for admins, and for any employee whose switch is not off. Not
--                               executable by app users (only by the views and functions below).
--   3. driver_line_haul_lanes, driver_customer_pay_rates
--                               return no rows while the switch is off.
--   4. match_line_haul_lane, preview_line_haul
--                               return nothing / matched=false while the switch is off.
--   5. my_ticket_pay            rates off: every rate and rate-based amount column (rate_m3, line_haul,
--                               rate/amount for hours, wait and chain-ups, pay_base) comes back null, but the
--                               driver's OWN pay (driver_pay, pay_percent) is still calculated and returned,
--                               along with the ticket list, hours and m3. Hourly: driver_pay = (hours + wait
--                               hours) x hourly_wage, with pay_percent null. Adds pay_type, hourly_wage,
--                               paid_hours columns. A % contract driver with rates on is unchanged.
--   6. driver_ticket_pay         own tickets + the pay my_ticket_pay worked out, pull-only for the phone, only while
--                               rates are off (the phone has no rates to work pay out from then).
--   7. match_line_haul_lane_core  the ungated lane matcher, used only inside my_ticket_pay (not executable by
--                               app users) so pay can be worked out while rates are hidden.
--
-- Chad (pt135u): "let percent drivers still see their own pay when rates are off". So rates off hides the
-- rates, not the driver's pay. (Known: pay and the pay percent are both visible, so the load value is
-- derivable from them. That is the trade-off Chad chose.)

-- ---------------------------------------------------------------------
-- 1. the access table (admin write only)
-- ---------------------------------------------------------------------
create table if not exists public.driver_pay_access (
  id             uuid primary key default gen_random_uuid(),
  driver_id      uuid not null unique references public.profiles (id) on delete cascade,
  can_see_rates  boolean not null default true,
  pay_type       text not null default 'percent',
  hourly_wage    numeric(8,2),
  updated_by     uuid references public.profiles (id),
  deleted        boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  synced_at      timestamptz not null default now(),
  constraint driver_pay_access_type_ck check (pay_type in ('percent', 'hourly')),
  constraint driver_pay_access_wage_ck check (hourly_wage is null or (hourly_wage >= 0 and hourly_wage <= 1000))
);

drop trigger if exists fleet_stamp on public.driver_pay_access;
create trigger fleet_stamp before insert or update on public.driver_pay_access
  for each row execute function public.fleet_stamp();

alter table public.driver_pay_access enable row level security;
alter table public.driver_pay_access force row level security;

drop policy if exists driver_pay_access_admin_all on public.driver_pay_access;
drop policy if exists driver_pay_access_own_read on public.driver_pay_access;
create policy driver_pay_access_admin_all on public.driver_pay_access
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
create policy driver_pay_access_own_read on public.driver_pay_access
  for select to authenticated
  using (driver_id = (select auth.uid()) and not deleted);

revoke all on public.driver_pay_access from anon, public;
grant select, insert, update, delete on public.driver_pay_access to authenticated;

-- ---------------------------------------------------------------------
-- 2. the switch, as a function the views and functions below can call
-- ---------------------------------------------------------------------
create or replace function public.can_see_rates()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_admin()
      or not exists (
        select 1 from public.driver_pay_access a
         where a.driver_id = auth.uid() and not a.deleted and not a.can_see_rates);
$$;

revoke all on function public.can_see_rates() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. the two driver rate views: empty while the switch is off
--    (the test is written out here instead of calling can_see_rates(): Postgres checks the
--    caller's EXECUTE right on functions used inside a view, and can_see_rates() is deliberately
--    not executable by app users, which keeps it out of the Security Advisor's warnings)
-- ---------------------------------------------------------------------
create or replace view public.driver_line_haul_lanes
  with (security_barrier = true) as
select
  id,
  customer,
  from_location,
  to_location,
  axles,
  basis,
  rate_m3,
  effective_date,
  created_at,
  updated_at,
  synced_at,
  deleted,
  rate_hour
from public.lane_rates
where public.is_admin()
   or not exists (
     select 1 from public.driver_pay_access a
      where a.driver_id = auth.uid() and not a.deleted and not a.can_see_rates);

drop view if exists public.driver_customer_pay_rates; -- fleet_46 appends effective_date; a re-run recreates the view
create or replace view public.driver_customer_pay_rates
  with (security_barrier = true) as
select
  id,
  customer,
  is_default,
  rate_hour,
  rate_wait,
  chainup_charge,
  created_at,
  updated_at,
  synced_at,
  deleted
from public.customer_rates
where public.is_admin()
   or not exists (
     select 1 from public.driver_pay_access a
      where a.driver_id = auth.uid() and not a.deleted and not a.can_see_rates);

revoke all on public.driver_line_haul_lanes from anon, public, authenticated;
revoke all on public.driver_customer_pay_rates from anon, public, authenticated;
grant select on public.driver_line_haul_lanes to authenticated;
grant select on public.driver_customer_pay_rates to authenticated;

-- ---------------------------------------------------------------------
-- 4. lane matcher and preview: nothing while the switch is off
-- ---------------------------------------------------------------------
create or replace function public.match_line_haul_lane_core(
  p_customer text,
  p_from text,
  p_to text,
  p_axles integer
) returns table (
  id uuid,
  customer text,
  from_location text,
  to_location text,
  axles integer,
  rate_m3 numeric,
  rate_hour numeric
)
language sql
stable
security definer
set search_path = public
as $$
  with ranked as (
    select
      l.id, l.customer, l.from_location, l.to_location, l.axles, l.rate_m3, l.rate_hour,
      case
        when coalesce(btrim(l.from_location), '') = '' then 'any'
        when coalesce(btrim(p_from), '') = '' then 'no'
        when public.rate_loc_match(l.from_location, p_from) then 'yes'
        else 'no'
      end as fm,
      case
        when coalesce(btrim(l.to_location), '') = '' then 'any'
        when coalesce(btrim(p_to), '') = '' then 'no'
        when public.rate_loc_match(l.to_location, p_to) then 'yes'
        else 'no'
      end as tm,
      case when l.axles is not null and p_axles is not null and l.axles = p_axles then 1 else 0 end as axle_hit,
      l.effective_date, l.created_at
    from public.lane_rates l
    where not l.deleted
      and public.rate_customer_key(l.customer) = public.rate_customer_key(p_customer)
      and l.rate_m3 is not null
      and (
        (p_axles is not null and l.axles is not null and l.axles = p_axles)
        or (l.axles is null)
      )
  ), scored as (
    select *,
      case
        when fm = 'no' or tm = 'no' then 0
        when fm = 'yes' and tm = 'yes' then 3
        when fm = 'yes' or tm = 'yes' then 2
        else 1
      end as score
    from ranked
  )
  select s.id, s.customer, s.from_location, s.to_location, s.axles, s.rate_m3, s.rate_hour
  from scored s
  where s.score > 0
  order by s.axle_hit desc, s.score desc, s.effective_date desc nulls last, s.created_at desc nulls last
  limit 1;
$$;

create or replace function public.match_line_haul_lane(
  p_customer text,
  p_from text,
  p_to text,
  p_axles integer
) returns table (
  id uuid,
  customer text,
  from_location text,
  to_location text,
  axles integer,
  rate_m3 numeric,
  rate_hour numeric
)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, c.customer, c.from_location, c.to_location, c.axles, c.rate_m3, c.rate_hour
  from public.match_line_haul_lane_core(p_customer, p_from, p_to, p_axles) c
  where public.can_see_rates();
$$;

-- the core matcher is only for my_ticket_pay (own pay needs the lane even when rates are hidden)
revoke all on function public.match_line_haul_lane_core(text, text, text, integer) from public, anon, authenticated;

create or replace function public.preview_line_haul(
  p_customer text,
  p_from text,
  p_to text,
  p_axles integer,
  p_volume numeric,
  p_hours numeric default null,
  p_wait_hours numeric default null,
  p_chain_ups numeric default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  lane record;
  card record;
  cube numeric := 0;
  hour_rate numeric;
  wait_rate numeric;
  chain_rate numeric;
  hourly numeric := null;
  wait_amt numeric := null;
  chain_amt numeric := null;
  base numeric := 0;
  out jsonb;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not public.can_see_rates() then
    return jsonb_build_object('matched', false);
  end if;
  if p_volume is null or p_volume <= 0 then
    return jsonb_build_object('matched', false);
  end if;
  select * into lane from public.match_line_haul_lane(p_customer, p_from, p_to, p_axles);
  if not found or lane.rate_m3 is null then
    return jsonb_build_object('matched', false);
  end if;
  select * into card from public.driver_pay_card_rates(p_customer);
  cube := round(lane.rate_m3 * p_volume, 2);
  base := cube;
  hour_rate := coalesce(lane.rate_hour, card.rate_hour);
  wait_rate := card.rate_wait;
  chain_rate := card.chainup_charge;
  if hour_rate is not null and p_hours is not null and p_hours > 0 then
    hourly := round(hour_rate * p_hours, 2);
    base := base + hourly;
  else
    hour_rate := null;
  end if;
  if wait_rate is not null and p_wait_hours is not null and p_wait_hours > 0 then
    wait_amt := round(wait_rate * p_wait_hours, 2);
    base := base + wait_amt;
  else
    wait_rate := null;
  end if;
  if chain_rate is not null and p_chain_ups is not null and p_chain_ups > 0 then
    chain_amt := round(chain_rate * p_chain_ups, 2);
    base := base + chain_amt;
  else
    chain_rate := null;
  end if;
  out := jsonb_build_object(
    'matched', true,
    'rate_m3', lane.rate_m3,
    'volume_m3', p_volume,
    'line_haul', cube,
    'pay_base', base,
    'from_location', lane.from_location,
    'to_location', lane.to_location,
    'customer', lane.customer
  );
  if hourly is not null then
    out := out || jsonb_build_object('hours', p_hours, 'rate_hour', hour_rate, 'hourly', hourly);
  end if;
  if wait_amt is not null then
    out := out || jsonb_build_object('wait_hours', p_wait_hours, 'rate_wait', wait_rate, 'wait', wait_amt);
  end if;
  if chain_amt is not null then
    out := out || jsonb_build_object('chain_ups', p_chain_ups, 'chainup_charge', chain_rate, 'chain', chain_amt);
  end if;
  return out;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. my statement: rates-off hides every rate and rate-based amount but keeps the driver's own pay; hourly pays hours x wage
-- ---------------------------------------------------------------------
drop view if exists public.driver_ticket_pay; -- depends on my_ticket_pay; recreated in section 6 below
drop function if exists public.my_ticket_pay(text, uuid);
create function public.my_ticket_pay(
  p_month text default null,
  p_driver_id uuid default null
) returns table (
  ticket_id uuid,
  ticket_date date,
  ticket_number text,
  customer text,
  from_location text,
  to_location text,
  volume_m3 numeric,
  rate_m3 numeric,
  line_haul numeric,
  hours numeric,
  rate_hour numeric,
  hourly numeric,
  wait_hours numeric,
  rate_wait numeric,
  wait numeric,
  chain_ups numeric,
  chainup_charge numeric,
  chain numeric,
  pay_base numeric,
  pay_percent numeric,
  driver_pay numeric,
  matched boolean,
  pay_type text,
  hourly_wage numeric,
  paid_hours numeric
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  target uuid;
  ym text;
  start_d date;
  end_d date;
  pct numeric;
  ptype text := 'percent';
  wage numeric;
  rates_ok boolean;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  target := uid;
  if p_driver_id is not null then
    if p_driver_id is distinct from uid and not public.is_admin() then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    target := p_driver_id;
  end if;
  if p_month is null or btrim(p_month) = '' then
    ym := to_char(timezone('America/Edmonton', now()), 'YYYY-MM');
  else
    ym := p_month;
  end if;
  if ym !~ '^\d{4}-\d{2}$' then
    raise exception 'month must be YYYY-MM';
  end if;
  start_d := (ym || '-01')::date;
  end_d := (start_d + interval '1 month')::date;
  rates_ok := public.can_see_rates();
  select s.pay_percent into pct
    from public.driver_pay_settings s
    where s.driver_id = target and not s.deleted;
  select a.pay_type, a.hourly_wage into ptype, wage
    from public.driver_pay_access a
    where a.driver_id = target and not a.deleted;
  ptype := coalesce(ptype, 'percent');
  if ptype = 'hourly' then pct := null; end if;
  return query
  with tickets as (
    select t.*
    from public.load_tickets t
    where t.driver_id = target
      and not t.deleted
      and t.ticket_date >= start_d
      and t.ticket_date < end_d
  ), priced as (
    select
      t.id,
      t.ticket_date,
      t.ticket_number,
      t.customer,
      t.from_location,
      t.to_location,
      t.volume_m3,
      t.hours,
      t.wait_hours,
      t.chain_ups,
      case
        when r.lane_id is not null and r.rate_m3 is not null then r.rate_m3
        else m.rate_m3
      end as rate_m3,
      case
        when t.hours is not null and t.hours > 0
          then coalesce(r.rate_hour, m.rate_hour, c.rate_hour)
      end as rate_hour,
      case
        when t.wait_hours is not null and t.wait_hours > 0
          then coalesce(r.rate_wait, c.rate_wait)
      end as rate_wait,
      case
        when t.chain_ups is not null and t.chain_ups > 0
          then coalesce(r.chainup_charge, c.chainup_charge)
      end as chainup_charge
    from tickets t
    left join public.load_ticket_rates r
      on r.id = t.id and not r.deleted
    left join lateral public.match_line_haul_lane_core(t.customer, t.from_location, t.to_location, t.axles) m on true
    left join lateral public.driver_pay_card_rates(t.customer) c on true
  )
  select
    p.id,
    p.ticket_date,
    p.ticket_number,
    p.customer,
    p.from_location,
    p.to_location,
    p.volume_m3,
    case when rates_ok then p.rate_m3 end,
    case when rates_ok and p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0
         then round(p.rate_m3 * p.volume_m3, 2) end,
    case when p.rate_hour is not null then p.hours end,
    case when rates_ok then p.rate_hour end,
    case when rates_ok and p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end,
    case when p.rate_wait is not null then p.wait_hours end,
    case when rates_ok then p.rate_wait end,
    case when rates_ok and p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end,
    case when p.chainup_charge is not null then p.chain_ups::numeric end,
    case when rates_ok then p.chainup_charge end,
    case when rates_ok and p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end,
    case when not rates_ok then null
    when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0 then
      round(p.rate_m3 * p.volume_m3, 2)
      + coalesce(case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end, 0)
      + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
      + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
    end,
    pct,
    case when ptype = 'hourly' then
      case when wage is not null then round((coalesce(p.hours, 0) + coalesce(p.wait_hours, 0)) * wage, 2) end
    when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0 and pct is not null then
      round((
        round(p.rate_m3 * p.volume_m3, 2)
        + coalesce(case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end, 0)
        + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
        + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
      ) * pct / 100.0, 2)
    end,
    (p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0),
    ptype,
    case when ptype = 'hourly' then wage end,
    case when ptype = 'hourly' then round(coalesce(p.hours, 0) + coalesce(p.wait_hours, 0), 2) end
  from priced p
  order by p.ticket_date, p.ticket_number, p.id;
end;
$$;

revoke all on function public.match_line_haul_lane(text, text, text, integer) from public, anon;
revoke all on function public.preview_line_haul(text, text, text, integer, numeric, numeric, numeric, numeric) from public, anon;
revoke all on function public.my_ticket_pay(text, uuid) from public, anon;
grant execute on function public.match_line_haul_lane(text, text, text, integer) to authenticated;
grant execute on function public.preview_line_haul(text, text, text, integer, numeric, numeric, numeric, numeric) to authenticated;
grant execute on function public.my_ticket_pay(text, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 6. own pay per ticket for the phone, only while the switch is off
--    The phone works pay out from the lane rates it holds. With rates off it holds none, so it pulls
--    this view instead: the caller's own tickets and the pay my_ticket_pay worked out for them (no
--    rates, no load value). Empty for admins and for anyone whose switch is on (the phone does the
--    math itself there). Pull-only, own rows only.
-- ---------------------------------------------------------------------
create or replace view public.driver_ticket_pay
  with (security_barrier = true) as
select
  p.ticket_id                 as id,
  auth.uid()                  as driver_id,
  p.ticket_date,
  p.driver_pay,
  p.pay_percent,
  p.matched,
  false                       as deleted,
  now()                       as created_at,
  now()                       as updated_at,
  now()                       as synced_at
from (
  select distinct to_char(t.ticket_date, 'YYYY-MM') as ym
  from public.load_tickets t
  where t.driver_id = auth.uid() and not t.deleted
) m
cross join lateral public.my_ticket_pay(m.ym) p
where not public.is_admin()
  and exists (
    select 1 from public.driver_pay_access a
     where a.driver_id = auth.uid() and not a.deleted and not a.can_see_rates);

revoke all on public.driver_ticket_pay from anon, public, authenticated;
grant select on public.driver_ticket_pay to authenticated;

-- ---- fleet_38_employee_close_repairs (also in supabase/fleet_38_employee_close_repairs.sql) ----
-- fleet_38_employee_close_repairs
-- Approved by Chad (2026-12-04): "Put it live and let drivers close repairs too".
--
-- Employees (any approved member) may now file an OPEN defect as repaired from the Repairs needed page.
-- ONLY that: the row must go open -> repaired, with repaired_by = themselves, a repair date and a note.
-- Nothing else on the row can change (unit, description, severity, photos, who reported it, deleted),
-- they cannot reopen it and they cannot delete it. Admins are unchanged. Cost columns stay admin-only
-- (defect_repair_costs / maintenance_log_costs are not touched). The matching maintenance-history entry
-- is already allowed for members (logs_insert: created_by = themselves).
-- Safe to run twice.

drop policy if exists defects_update on public.defects;
create policy defects_update on public.defects for update to authenticated
  using (public.is_admin() or (public.is_member() and status = 'open' and not deleted))
  with check (public.is_admin() or (public.is_member() and status = 'repaired' and repaired_by = (select auth.uid()) and not deleted));

create or replace function public.defect_member_close_lock() returns trigger
language plpgsql set search_path = public as $$
begin
  if (select auth.uid()) is null or public.is_admin() then return new; end if;   -- server-side work and admins: no limit
  if old.status <> 'open' or new.status <> 'repaired' or new.repaired_by is distinct from (select auth.uid())
     or new.repaired_at is null or nullif(btrim(coalesce(new.repair_note, '')), '') is null then
    raise exception 'A repair can only be filed once, by you, with the date and what was done' using errcode = '42501';
  end if;
  -- everything else stays as it was
  new.inspection_id := old.inspection_id; new.unit_id := old.unit_id;       new.item_key := old.item_key;
  new.item_label := old.item_label;       new.severity := old.severity;     new.note := old.note;
  new.photo_paths := old.photo_paths;     new.reported_by := old.reported_by; new.reported_at := old.reported_at;
  new.deleted := old.deleted;             new.created_at := old.created_at;
  -- the maintenance entry may only be one of their own on the same unit
  if new.log_id is distinct from old.log_id and not exists (
       select 1 from public.maintenance_logs l where l.id = new.log_id and l.unit_id = old.unit_id and l.created_by = (select auth.uid())) then
    new.log_id := old.log_id;
  end if;
  return new;
end $$;
drop trigger if exists defect_member_close_lock on public.defects;
create trigger defect_member_close_lock before update on public.defects
  for each row execute function public.defect_member_close_lock();

-- ---- fleet_39_nordic_history (also in supabase/fleet_39_nordic_history.sql) ----
-- fleet_39_nordic_history
-- NOT APPLIED. Prepared for Chad's approval (preview only).
--
-- Look-back history of Anarchy's 2026 Nordic tickets and billing (Jan-Oct 2026, 1,794 tickets), loaded by the
-- separate import script (server side, not by the app). Only ADDS:
--   1. load_tickets.source            'app' (everything today) or 'nordic_import' (history). History rows are approved,
--                                     carry their own rate (load_ticket_rates, source 'imported') and are locked:
--                                     nobody can edit them from the app, an admin may only soft-delete one.
--   2. load_ticket_import             admin-only: per-ticket billing detail (invoice #, FSC, paid status, flags, source row).
--   3. nordic_invoices                admin-only: one row per Nordic unit invoice (totals as submitted + Nordic's approved total).
--   4. nordic_month_payments          admin-only: Nordic pays one EFT per month, so paid status lives here.
--   5. my_ticket_pay / driver_ticket_pay re-created with ONE extra filter (source = 'app') so history is never priced
--      with today's lane rates or today's pay % / wage. Everything else in them is fleet_37 unchanged.
-- Drivers keep reading only their OWN load_tickets rows (RLS unchanged). They cannot read tables 2-4 or any rate.
-- Safe to run twice.

-- ---------------------------------------------------------------------
-- 1. load_tickets.source
-- ---------------------------------------------------------------------
alter table public.load_tickets add column if not exists source text not null default 'app';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'load_tickets_source_chk') then
    alter table public.load_tickets add constraint load_tickets_source_chk check (source in ('app', 'nordic_import'));
  end if;
end $$;

alter table public.load_ticket_rates drop constraint if exists load_ticket_rates_source_chk;
alter table public.load_ticket_rates add constraint load_ticket_rates_source_chk check (source in ('override', 'approved', 'imported'));

-- Server-side work (the import, migrations: auth.uid() is null) may write history. Anyone signed in to the app may not:
--   * a new ticket from the app is always source 'app'
--   * an imported ticket cannot be edited by anyone; an admin may only soft-delete it (deleted = true) or delete it
create or replace function public.load_ticket_history_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('fleet.deleting_profile', true), '') = '1' or (select auth.uid()) is null then
    if tg_op = 'DELETE' then return old; end if;
    if new.source = 'nordic_import' then
      new.status := 'approved'; new.approved_at := coalesce(new.approved_at, now());
    end if;
    return new;
  end if;
  if tg_op = 'INSERT' then new.source := 'app'; return new; end if;
  if old.source = 'app' then
    if tg_op = 'UPDATE' then new.source := 'app'; end if;
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    if public.is_admin() then return old; end if;
    raise exception 'Imported history cannot be deleted' using errcode = '42501';
  end if;
  if public.is_admin() and (to_jsonb(new) - 'deleted' - 'updated_at' - 'synced_at') = (to_jsonb(old) - 'deleted' - 'updated_at' - 'synced_at') then
    return new;
  end if;
  raise exception 'Imported history is locked and cannot be edited' using errcode = '42501';
end $$;
revoke execute on function public.load_ticket_history_guard() from public, anon, authenticated;
-- named to fire after load_ticket_guard (alphabetical), so history keeps the approved status the guard would reset
drop trigger if exists load_tickets_history_guard on public.load_tickets;
create trigger load_tickets_history_guard before insert or update or delete on public.load_tickets
  for each row execute function public.load_ticket_history_guard();

-- the rate row an imported ticket carries is locked the same way
create or replace function public.load_ticket_rates_history_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('fleet.deleting_profile', true), '') = '1' or (select auth.uid()) is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'INSERT' then
    if new.source = 'imported' then raise exception 'Imported rates cannot be created from the app' using errcode = '42501'; end if;
    return new;
  end if;
  if old.source <> 'imported' then
    if tg_op = 'UPDATE' and new.source = 'imported' then raise exception 'Imported rates cannot be created from the app' using errcode = '42501'; end if;
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    if public.is_admin() then return old; end if;
    raise exception 'Imported rates cannot be deleted' using errcode = '42501';
  end if;
  if public.is_admin() and (to_jsonb(new) - 'deleted' - 'updated_at' - 'synced_at') = (to_jsonb(old) - 'deleted' - 'updated_at' - 'synced_at') then
    return new;
  end if;
  raise exception 'Imported rates are locked and cannot be edited' using errcode = '42501';
end $$;
revoke execute on function public.load_ticket_rates_history_guard() from public, anon, authenticated;
drop trigger if exists load_ticket_rates_history_guard on public.load_ticket_rates;
create trigger load_ticket_rates_history_guard before insert or update or delete on public.load_ticket_rates
  for each row execute function public.load_ticket_rates_history_guard();

-- ---------------------------------------------------------------------
-- 2-4. admin-only billing tables (pull-only for the admin's app; written by the import script only)
-- ---------------------------------------------------------------------
create table if not exists public.load_ticket_import (
  id             uuid primary key references public.load_tickets (id) on delete cascade,
  import_ref     text,            -- workbook file | sheet | rows
  work_month     text,            -- 'YYYY-MM' of the Nordic workbook
  sheet_name     text,
  invoice_no     text,
  driver_text    text,            -- driver exactly as the workbook spells it
  unit_text      text,
  rate_unit      text,            -- m3 | hour | m3+hour | blank (inferred from the rate, see flags)
  line_amount    numeric(12,2),
  wait_amount    numeric(12,2),
  chain_up_amount numeric(12,2),
  fsc_base       numeric(12,2),
  fsc_pct        numeric(6,2),    -- only where Anarchy typed one into the workbook; never estimated
  fsc_amount     numeric(12,2),
  billing_status text,            -- paid | no_stub_found  (month level, see nordic_month_payments)
  paid_date      date,
  flags          text,
  deleted        boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  synced_at      timestamptz not null default now()
);
create index if not exists load_ticket_import_synced_idx on public.load_ticket_import (synced_at);
create index if not exists load_ticket_import_month_idx  on public.load_ticket_import (work_month);

create table if not exists public.nordic_invoices (
  id             uuid primary key default gen_random_uuid(),
  invoice_no     text,            -- blank for the one Aug invoice that exists only on Nordic's approved copy
  work_month     text not null,
  unit_id        uuid references public.units (id) on delete set null,
  unit_label     text,            -- blank when the sheet is not a unit (July 'Nordic Trailer Loads') or February (no workbook)
  sheet_name     text,
  invoice_date   date,
  drivers        text,
  tickets        integer,
  volume_m3      numeric(12,2),
  hours          numeric(12,2),
  gross_lines    numeric(12,2),
  wait_amount    numeric(12,2),
  chain_ups      numeric(12,2),
  fsc_base       numeric(12,2),
  fsc_amount_known numeric(12,2),
  subject_to_brokerage numeric(12,2),
  brokerage_rate numeric(6,4),
  brokerage_amount numeric(12,2),
  subtotal       numeric(12,2),
  gst            numeric(12,2),
  total_due_submitted numeric(12,2),   -- what Anarchy submitted
  nordic_approved_total numeric(12,2), -- total on Nordic's approved copy (OCR)
  data_source    text not null default 'workbook',   -- workbook | nordic_approved_copy_ocr
  flags          text,
  deleted        boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  synced_at      timestamptz not null default now()
);
create index if not exists nordic_invoices_synced_idx on public.nordic_invoices (synced_at);
create index if not exists nordic_invoices_month_idx  on public.nordic_invoices (work_month);
create index if not exists nordic_invoices_unit_idx   on public.nordic_invoices (unit_id);

create table if not exists public.nordic_month_payments (
  id             uuid primary key default gen_random_uuid(),
  work_month     text not null unique,
  payment_status text not null default 'no_stub_found',   -- paid | no_stub_found
  paid_date      date,
  eft_amount     numeric(12,2),   -- the one EFT Nordic pays for the whole month, net of its month-end invoice
  deposit_nos    text,
  stub_files     text,
  month_submitted_total numeric(12,2),
  month_end_invoice_ref   text,
  month_end_invoice_total numeric(12,2),
  check_note     text,
  note           text,
  deleted        boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  synced_at      timestamptz not null default now()
);
create index if not exists nordic_month_payments_synced_idx on public.nordic_month_payments (synced_at);

do $$
declare t text;
begin
  foreach t in array array['load_ticket_import', 'nordic_invoices', 'nordic_month_payments'] loop
    execute format('drop trigger if exists fleet_stamp on public.%I', t);
    execute format('create trigger fleet_stamp before insert or update on public.%I for each row execute function public.fleet_stamp()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_admin_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_admin())', t || '_admin_read', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 5. fleet_37 sections 5 and 6, unchanged except the two "source = 'app'" filters
-- ---------------------------------------------------------------------
-- ---------------------------------------------------------------------
-- 5. my statement: rates-off hides every rate and rate-based amount but keeps the driver's own pay; hourly pays hours x wage
-- ---------------------------------------------------------------------
drop view if exists public.driver_ticket_pay; -- depends on my_ticket_pay; recreated in section 6 below
drop function if exists public.my_ticket_pay(text, uuid);
create function public.my_ticket_pay(
  p_month text default null,
  p_driver_id uuid default null
) returns table (
  ticket_id uuid,
  ticket_date date,
  ticket_number text,
  customer text,
  from_location text,
  to_location text,
  volume_m3 numeric,
  rate_m3 numeric,
  line_haul numeric,
  hours numeric,
  rate_hour numeric,
  hourly numeric,
  wait_hours numeric,
  rate_wait numeric,
  wait numeric,
  chain_ups numeric,
  chainup_charge numeric,
  chain numeric,
  pay_base numeric,
  pay_percent numeric,
  driver_pay numeric,
  matched boolean,
  pay_type text,
  hourly_wage numeric,
  paid_hours numeric
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  target uuid;
  ym text;
  start_d date;
  end_d date;
  pct numeric;
  ptype text := 'percent';
  wage numeric;
  rates_ok boolean;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  target := uid;
  if p_driver_id is not null then
    if p_driver_id is distinct from uid and not public.is_admin() then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    target := p_driver_id;
  end if;
  if p_month is null or btrim(p_month) = '' then
    ym := to_char(timezone('America/Edmonton', now()), 'YYYY-MM');
  else
    ym := p_month;
  end if;
  if ym !~ '^\d{4}-\d{2}$' then
    raise exception 'month must be YYYY-MM';
  end if;
  start_d := (ym || '-01')::date;
  end_d := (start_d + interval '1 month')::date;
  rates_ok := public.can_see_rates();
  select s.pay_percent into pct
    from public.driver_pay_settings s
    where s.driver_id = target and not s.deleted;
  select a.pay_type, a.hourly_wage into ptype, wage
    from public.driver_pay_access a
    where a.driver_id = target and not a.deleted;
  ptype := coalesce(ptype, 'percent');
  if ptype = 'hourly' then pct := null; end if;
  return query
  with tickets as (
    select t.*
    from public.load_tickets t
    where t.driver_id = target
      and not t.deleted
      and t.source = 'app'            -- fleet_39: imported Nordic history is not priced here
      and t.ticket_date >= start_d
      and t.ticket_date < end_d
  ), priced as (
    select
      t.id,
      t.ticket_date,
      t.ticket_number,
      t.customer,
      t.from_location,
      t.to_location,
      t.volume_m3,
      t.hours,
      t.wait_hours,
      t.chain_ups,
      case
        when r.lane_id is not null and r.rate_m3 is not null then r.rate_m3
        else m.rate_m3
      end as rate_m3,
      case
        when t.hours is not null and t.hours > 0
          then coalesce(r.rate_hour, m.rate_hour, c.rate_hour)
      end as rate_hour,
      case
        when t.wait_hours is not null and t.wait_hours > 0
          then coalesce(r.rate_wait, c.rate_wait)
      end as rate_wait,
      case
        when t.chain_ups is not null and t.chain_ups > 0
          then coalesce(r.chainup_charge, c.chainup_charge)
      end as chainup_charge
    from tickets t
    left join public.load_ticket_rates r
      on r.id = t.id and not r.deleted
    left join lateral public.match_line_haul_lane_core(t.customer, t.from_location, t.to_location, t.axles) m on true
    left join lateral public.driver_pay_card_rates(t.customer) c on true
  )
  select
    p.id,
    p.ticket_date,
    p.ticket_number,
    p.customer,
    p.from_location,
    p.to_location,
    p.volume_m3,
    case when rates_ok then p.rate_m3 end,
    case when rates_ok and p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0
         then round(p.rate_m3 * p.volume_m3, 2) end,
    case when p.rate_hour is not null then p.hours end,
    case when rates_ok then p.rate_hour end,
    case when rates_ok and p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end,
    case when p.rate_wait is not null then p.wait_hours end,
    case when rates_ok then p.rate_wait end,
    case when rates_ok and p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end,
    case when p.chainup_charge is not null then p.chain_ups::numeric end,
    case when rates_ok then p.chainup_charge end,
    case when rates_ok and p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end,
    case when not rates_ok then null
    when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0 then
      round(p.rate_m3 * p.volume_m3, 2)
      + coalesce(case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end, 0)
      + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
      + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
    end,
    pct,
    case when ptype = 'hourly' then
      case when wage is not null then round((coalesce(p.hours, 0) + coalesce(p.wait_hours, 0)) * wage, 2) end
    when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0 and pct is not null then
      round((
        round(p.rate_m3 * p.volume_m3, 2)
        + coalesce(case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end, 0)
        + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
        + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
      ) * pct / 100.0, 2)
    end,
    (p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0),
    ptype,
    case when ptype = 'hourly' then wage end,
    case when ptype = 'hourly' then round(coalesce(p.hours, 0) + coalesce(p.wait_hours, 0), 2) end
  from priced p
  order by p.ticket_date, p.ticket_number, p.id;
end;
$$;

revoke all on function public.match_line_haul_lane(text, text, text, integer) from public, anon;
revoke all on function public.preview_line_haul(text, text, text, integer, numeric, numeric, numeric, numeric) from public, anon;
revoke all on function public.my_ticket_pay(text, uuid) from public, anon;
grant execute on function public.match_line_haul_lane(text, text, text, integer) to authenticated;
grant execute on function public.preview_line_haul(text, text, text, integer, numeric, numeric, numeric, numeric) to authenticated;
grant execute on function public.my_ticket_pay(text, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 6. own pay per ticket for the phone, only while the switch is off
--    The phone works pay out from the lane rates it holds. With rates off it holds none, so it pulls
--    this view instead: the caller's own tickets and the pay my_ticket_pay worked out for them (no
--    rates, no load value). Empty for admins and for anyone whose switch is on (the phone does the
--    math itself there). Pull-only, own rows only.
-- ---------------------------------------------------------------------
create or replace view public.driver_ticket_pay
  with (security_barrier = true) as
select
  p.ticket_id                 as id,
  auth.uid()                  as driver_id,
  p.ticket_date,
  p.driver_pay,
  p.pay_percent,
  p.matched,
  false                       as deleted,
  now()                       as created_at,
  now()                       as updated_at,
  now()                       as synced_at
from (
  select distinct to_char(t.ticket_date, 'YYYY-MM') as ym
  from public.load_tickets t
  where t.driver_id = auth.uid() and not t.deleted and t.source = 'app'
) m
cross join lateral public.my_ticket_pay(m.ym) p
where not public.is_admin()
  and exists (
    select 1 from public.driver_pay_access a
     where a.driver_id = auth.uid() and not a.deleted and not a.can_see_rates);

revoke all on public.driver_ticket_pay from anon, public, authenticated;
grant select on public.driver_ticket_pay to authenticated;

-- ---------------------------------------------------------------------
-- ---- fleet_40_bug_reports (also in supabase/fleet_40_bug_reports.sql) ----
-- Applied to live 2026-12-05 (email off).
-- ---------------------------------------------------------------------
-- fleet_40_bug_reports
-- Applied to live on 2026-12-05 with Chad's approval (email left off for now).
--
-- Adds a simple "Report a bug" table and a private screenshot bucket. Only ADDS:
--   1. public.bug_reports             a signed-in user can insert and read their own report;
--                                     an admin can read every report and mark it open or fixed.
--   2. storage bucket bug-reports     private; screenshots live at bugs/<user id>/<report id>.jpg.
-- The send-bug-report edge function (written, NOT deployed, email is off) would email chad@justall.ca after a
-- report is saved. It needs a Resend API key — see the function comments.
-- Safe to run twice.

-- ---------------------------------------------------------------------
-- 1. bug_reports
-- ---------------------------------------------------------------------
create table if not exists public.bug_reports (
  id               uuid primary key default gen_random_uuid(),
  reported_by      uuid not null references public.profiles (id),
  reporter_name    text,
  reporter_email   text,
  title            text,
  what_went_wrong  text not null,
  steps            text,
  page             text,
  app_version      text,
  device           text,
  screenshot_path  text,
  status           text not null default 'open',
  resolved_by      uuid references public.profiles (id),
  resolved_at      timestamptz,
  emailed_at       timestamptz,
  email_error      text,
  deleted          boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  synced_at        timestamptz not null default now()
);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'bug_reports_status_chk') then
    alter table public.bug_reports add constraint bug_reports_status_chk check (status in ('open', 'fixed'));
  end if;
end $$;

create index if not exists bug_reports_synced_idx on public.bug_reports (synced_at);
create index if not exists bug_reports_reported_by_idx on public.bug_reports (reported_by);
create index if not exists bug_reports_status_idx on public.bug_reports (status);

-- Keep the reporter, the write-once fields and emailed_at honest. Admins may only change status.
create or replace function public.bug_report_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('fleet.deleting_profile', true), '') = '1' or (select auth.uid()) is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'INSERT' then
    new.reported_by := auth.uid();
    new.status := 'open';
    new.resolved_by := null;
    new.resolved_at := null;
    new.emailed_at := null;
    new.email_error := null;
    new.deleted := coalesce(new.deleted, false);
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Bug reports cannot be hard-deleted from the app' using errcode = '42501';
  end if;
  -- The edge function (service role, auth.uid() is null) may set emailed_at above.
  -- Signed-in users may not change who sent it, the write-up, or the email flag.
  new.id := old.id;
  new.reported_by := old.reported_by;
  new.reporter_name := old.reporter_name;
  new.reporter_email := old.reporter_email;
  new.title := old.title;
  new.what_went_wrong := old.what_went_wrong;
  new.steps := old.steps;
  new.page := old.page;
  new.app_version := old.app_version;
  new.device := old.device;
  new.screenshot_path := old.screenshot_path;
  new.created_at := old.created_at;
  new.emailed_at := old.emailed_at;
  new.email_error := old.email_error;
  if public.is_admin() then
    if new.status not in ('open', 'fixed') then new.status := old.status; end if;
    if new.status = 'fixed' then
      new.resolved_by := coalesce(new.resolved_by, auth.uid());
      new.resolved_at := coalesce(new.resolved_at, now());
    else
      new.resolved_by := null;
      new.resolved_at := null;
    end if;
    return new;
  end if;
  raise exception 'Only an admin can update a bug report' using errcode = '42501';
end $$;
revoke execute on function public.bug_report_guard() from public, anon, authenticated;

drop trigger if exists fleet_stamp on public.bug_reports;
create trigger fleet_stamp before insert or update on public.bug_reports
  for each row execute function public.fleet_stamp();

drop trigger if exists bug_reports_guard on public.bug_reports;
create trigger bug_reports_guard before insert or update or delete on public.bug_reports
  for each row execute function public.bug_report_guard();

alter table public.bug_reports enable row level security;

drop policy if exists bug_reports_read on public.bug_reports;
create policy bug_reports_read on public.bug_reports for select to authenticated
  using (public.is_admin() or (public.is_member() and reported_by = (select auth.uid())));

drop policy if exists bug_reports_insert on public.bug_reports;
create policy bug_reports_insert on public.bug_reports for insert to authenticated
  with check (public.is_member() and reported_by = (select auth.uid()) and status = 'open' and not deleted);

drop policy if exists bug_reports_update on public.bug_reports;
create policy bug_reports_update on public.bug_reports for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.bug_reports from anon, public, authenticated;
grant select, insert, update on public.bug_reports to authenticated;

-- ---------------------------------------------------------------------
-- 2. private screenshot bucket
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bug-reports', 'bug-reports', false, 5242880, array['image/jpeg', 'image/png'])
on conflict (id) do nothing;

drop policy if exists bug_reports_files_read on storage.objects;
create policy bug_reports_files_read on storage.objects for select to authenticated
  using (
    bucket_id = 'bug-reports'
    and (
      public.is_admin()
      or (public.is_member() and split_part(name, '/', 1) = 'bugs' and split_part(name, '/', 2) = (select auth.uid())::text)
    )
  );

drop policy if exists bug_reports_files_insert on storage.objects;
create policy bug_reports_files_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'bug-reports'
    and public.is_member()
    and split_part(name, '/', 1) = 'bugs'
    and split_part(name, '/', 2) = (select auth.uid())::text
  );

drop policy if exists bug_reports_files_update on storage.objects;
create policy bug_reports_files_update on storage.objects for update to authenticated
  using (bucket_id = 'bug-reports' and public.is_admin());

drop policy if exists bug_reports_files_delete on storage.objects;
create policy bug_reports_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'bug-reports' and public.is_admin());


-- ---- fleet_42_wallet_card_resign (also in supabase/fleet_42_wallet_card_resign.sql) ----
-- ==============================================================-- 42. Wallet cards: signed-but-no-file cards can be signed again, and an
--     admin can reset a card so the driver signs it again.
--     NOT APPLIED on the live project. Idempotent. No data is deleted.
--
--     Why: the card was marked fully_signed but the signed picture or PDF
--     was not in storage, and wallet_card_guard locked the row so the
--     driver could never sign again.
--       1. wallet_signed_file_exists(path): is that object in safety-files?
--       2. wallet_card_guard: a fully_signed card whose signed file is
--          missing in storage is no longer locked (it is treated as
--          unsigned), so the worker can sign it again. A card whose signed
--          file exists is still locked exactly as before.
--       3. wallet_card_reset(card, reason): admin only. Puts the card back
--          to awaiting_driver (the old signed files stay in storage) and
--          writes a 'signature_reset' audit event.
--       4. wallet_card_after: a re-signature writes a new 'driver_signed'
--          audit event (and attaches the new PDF to the ticket / record).
-- =====================================================================

-- audit events: add 'signature_reset'
alter table public.wallet_card_events drop constraint if exists wallet_card_events_event_check;
alter table public.wallet_card_events add constraint wallet_card_events_event_check
  check (event in ('employer_stamped', 'driver_signed', 'signature_reset'));

-- 1. is this file really in storage? (definer so any signed-in user can ask about a path)
create or replace function public.wallet_signed_file_exists(p_path text) returns boolean
language sql stable security definer set search_path = public, storage as $$
  select p_path is not null and exists (
    select 1 from storage.objects o where o.bucket_id = 'safety-files' and o.name = p_path);
$$;
revoke all on function public.wallet_signed_file_exists(text) from public, anon;
grant execute on function public.wallet_signed_file_exists(text) to authenticated;

-- 2. guard: only lock a signature whose signed file actually exists (or when an admin reset is in progress)
create or replace function public.wallet_card_guard() returns trigger
language plpgsql set search_path = public as $$
declare v_reset boolean := coalesce(current_setting('fleet.wallet_reset', true), '') = '1';
begin
  if tg_op = 'UPDATE' then
    if not public.is_admin() then
      new.worker_id := old.worker_id;
      new.created_by := old.created_by;
      new.employer_file_path := old.employer_file_path;
      new.employer_signed_by := old.employer_signed_by;
      new.employer_signed_at := old.employer_signed_at;
      new.ticket_id := old.ticket_id;
      new.training_record_id := old.training_record_id;
      new.title := old.title;
      new.ticket_type := old.ticket_type;
      new.certificate_number := old.certificate_number;
      new.source := old.source;
      new.preview_path := old.preview_path;
    end if;

    if old.status = 'fully_signed' and not v_reset
       and public.wallet_signed_file_exists(old.signed_file_path) then
      -- Keep a completed signature stable (last-write-wins sync must not
      -- overwrite it with an older awaiting_driver copy).
      new.status := 'fully_signed';
      new.driver_signed_by := old.driver_signed_by;
      new.driver_signed_at := old.driver_signed_at;
      new.driver_attested := old.driver_attested;
      new.signed_file_path := old.signed_file_path;
      new.sha256 := old.sha256;
      return new;
    end if;

    if new.status = 'fully_signed' and not v_reset then
      if new.driver_signed_by is distinct from new.worker_id
         or new.driver_attested is not true
         or new.driver_signed_at is null
         or new.signed_file_path is null
         or new.sha256 is null then
        raise exception 'wallet card is not fully signed';
      end if;
      -- Only the worker themselves may apply the signature.
      if (select auth.uid()) is distinct from new.worker_id then
        raise exception 'only the worker can sign the worker line';
      end if;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists wallet_card_guard on public.wallet_cards;
create trigger wallet_card_guard before insert or update on public.wallet_cards
  for each row execute function public.wallet_card_guard();

-- 3. admin: put a card back to "awaiting the driver's signature"
create or replace function public.wallet_card_reset(p_id uuid, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare c public.wallet_cards;
begin
  if not public.is_admin() then raise exception 'admins only'; end if;
  select * into c from public.wallet_cards where id = p_id and not deleted;
  if not found then raise exception 'wallet card not found'; end if;
  perform set_config('fleet.wallet_reset', '1', true);
  update public.wallet_cards
     set status = 'awaiting_driver', driver_signed_by = null, driver_signed_at = null,
         driver_attested = false, signed_file_path = null, sha256 = null
   where id = p_id;
  perform set_config('fleet.wallet_reset', '', true);
  insert into public.wallet_card_events (wallet_card_id, event, actor_id, at, sha256, notes)
  values (p_id, 'signature_reset', (select auth.uid()), now(), c.sha256,
          left('reset so the driver can sign again' || coalesce(' (' || nullif(p_reason, '') || ')', '')
               || '; previous signed file ' || coalesce(c.signed_file_path, 'none') || ' kept in storage', 500));
end $$;
revoke all on function public.wallet_card_reset(uuid, text) from public, anon;
grant execute on function public.wallet_card_reset(uuid, text) to authenticated;

-- 4. audit + attach: also when a card is signed again (new signed file), not only the first time
create or replace function public.wallet_card_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and new.employer_signed_by is not null then
    insert into public.wallet_card_events (wallet_card_id, event, actor_id, at, notes)
    values (new.id, 'employer_stamped', new.employer_signed_by, coalesce(new.employer_signed_at, now()), 'employer line stamped');
  end if;

  if tg_op = 'UPDATE' and new.status = 'fully_signed'
     and (old.status is distinct from 'fully_signed' or old.signed_file_path is distinct from new.signed_file_path) then
    insert into public.wallet_card_events (wallet_card_id, event, actor_id, at, sha256, notes)
    values (new.id, 'driver_signed', new.driver_signed_by, coalesce(new.driver_signed_at, now()), new.sha256,
            case when old.status = 'fully_signed' then 'worker line signed again (previous signed file was missing)' else 'worker line signed' end);

    if new.ticket_id is not null and new.signed_file_path is not null then
      update public.tickets
         set file_paths = case
               when new.signed_file_path = any (coalesce(file_paths, '{}')) then file_paths
               else coalesce(file_paths, '{}') || new.signed_file_path
             end,
             updated_at = now(),
             synced_at = now()
       where id = new.ticket_id;
    end if;
    if new.training_record_id is not null and new.signed_file_path is not null then
      update public.training_records
         set file_paths = case
               when new.signed_file_path = any (coalesce(file_paths, '{}')) then file_paths
               else coalesce(file_paths, '{}') || new.signed_file_path
             end,
             updated_at = now(),
             synced_at = now()
       where id = new.training_record_id;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists wallet_card_after on public.wallet_cards;
create trigger wallet_card_after after insert or update on public.wallet_cards
  for each row execute function public.wallet_card_after();
-- ---- fleet_43_report_separately (also in supabase/fleet_43_report_separately.sql) ----
-- A unit with report_separately = true is kept out of the company revenue / ticket totals and reported on its own
-- (the live switch on C855 is set only in fleet_43_report_separately.sql, like fleet_36).
alter table public.units add column if not exists report_separately boolean not null default false;

-- ---- fleet_44_separate_unit_no_pay (also in supabase/fleet_44_separate_unit_no_pay.sql; the C855 driver assignment is only in that file) ----
-- fleet_44_separate_unit_no_pay
-- Approved by Chad 2026-12-05 12:32 (America/Winnipeg) and applied live with fleet_43.
-- Chad: "Do NOT pay Braden % on C855 loads, because C855 loads aren't paid by Anarchy" and "Assign Braden Fiesel as C855's driver".
--
-- ONLY ADDS one filter. A load on a unit reported separately (units.report_separately, fleet_43) is left out of my_ticket_pay(), the server-side
-- pay worker that feeds driver_ticket_pay while an employee's "Can see rates" is off, so no % or hourly pay line is worked out for it. Nothing is
-- deleted: the ticket, its photos and the driver's access to it are untouched, and the app still lists it for the driver and in their reports.
-- The function body is the fleet_39 version with that one extra line; same arguments, same columns, same grants (create or replace).
-- Then C855's assigned driver is set to Braden Fiesel (a data step; skipped on any database that has no such profile). Safe to run twice.

create or replace function public.ticket_on_separate_unit(p_unit uuid, p_driver uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.units u
     where u.report_separately and not u.deleted
       and ((p_unit is not null and u.id = p_unit)
         or (p_unit is null and p_driver is not null and u.driver_id = p_driver)));
$$;
revoke all on function public.ticket_on_separate_unit(uuid, uuid) from public, anon;
grant execute on function public.ticket_on_separate_unit(uuid, uuid) to authenticated;

create or replace function public.my_ticket_pay(
  p_month text default null,
  p_driver_id uuid default null
) returns table (
  ticket_id uuid,
  ticket_date date,
  ticket_number text,
  customer text,
  from_location text,
  to_location text,
  volume_m3 numeric,
  rate_m3 numeric,
  line_haul numeric,
  hours numeric,
  rate_hour numeric,
  hourly numeric,
  wait_hours numeric,
  rate_wait numeric,
  wait numeric,
  chain_ups numeric,
  chainup_charge numeric,
  chain numeric,
  pay_base numeric,
  pay_percent numeric,
  driver_pay numeric,
  matched boolean,
  pay_type text,
  hourly_wage numeric,
  paid_hours numeric
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  target uuid;
  ym text;
  start_d date;
  end_d date;
  pct numeric;
  ptype text := 'percent';
  wage numeric;
  rates_ok boolean;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  target := uid;
  if p_driver_id is not null then
    if p_driver_id is distinct from uid and not public.is_admin() then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    target := p_driver_id;
  end if;
  if p_month is null or btrim(p_month) = '' then
    ym := to_char(timezone('America/Edmonton', now()), 'YYYY-MM');
  else
    ym := p_month;
  end if;
  if ym !~ '^\d{4}-\d{2}$' then
    raise exception 'month must be YYYY-MM';
  end if;
  start_d := (ym || '-01')::date;
  end_d := (start_d + interval '1 month')::date;
  rates_ok := public.can_see_rates();
  select s.pay_percent into pct
    from public.driver_pay_settings s
    where s.driver_id = target and not s.deleted;
  select a.pay_type, a.hourly_wage into ptype, wage
    from public.driver_pay_access a
    where a.driver_id = target and not a.deleted;
  ptype := coalesce(ptype, 'percent');
  if ptype = 'hourly' then pct := null; end if;
  return query
  with tickets as (
    select t.*
    from public.load_tickets t
    where t.driver_id = target
      and not t.deleted
      and t.source = 'app'            -- fleet_39: imported Nordic history is not priced here
      and not public.ticket_on_separate_unit(t.unit_id, t.driver_id)   -- fleet_44: loads on a unit reported separately (C855) are not paid by Anarchy
      and t.ticket_date >= start_d
      and t.ticket_date < end_d
  ), priced as (
    select
      t.id,
      t.ticket_date,
      t.ticket_number,
      t.customer,
      t.from_location,
      t.to_location,
      t.volume_m3,
      t.hours,
      t.wait_hours,
      t.chain_ups,
      case
        when r.lane_id is not null and r.rate_m3 is not null then r.rate_m3
        else m.rate_m3
      end as rate_m3,
      case
        when t.hours is not null and t.hours > 0
          then coalesce(r.rate_hour, m.rate_hour, c.rate_hour)
      end as rate_hour,
      case
        when t.wait_hours is not null and t.wait_hours > 0
          then coalesce(r.rate_wait, c.rate_wait)
      end as rate_wait,
      case
        when t.chain_ups is not null and t.chain_ups > 0
          then coalesce(r.chainup_charge, c.chainup_charge)
      end as chainup_charge
    from tickets t
    left join public.load_ticket_rates r
      on r.id = t.id and not r.deleted
    left join lateral public.match_line_haul_lane_core(t.customer, t.from_location, t.to_location, t.axles) m on true
    left join lateral public.driver_pay_card_rates(t.customer) c on true
  )
  select
    p.id,
    p.ticket_date,
    p.ticket_number,
    p.customer,
    p.from_location,
    p.to_location,
    p.volume_m3,
    case when rates_ok then p.rate_m3 end,
    case when rates_ok and p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0
         then round(p.rate_m3 * p.volume_m3, 2) end,
    case when p.rate_hour is not null then p.hours end,
    case when rates_ok then p.rate_hour end,
    case when rates_ok and p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end,
    case when p.rate_wait is not null then p.wait_hours end,
    case when rates_ok then p.rate_wait end,
    case when rates_ok and p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end,
    case when p.chainup_charge is not null then p.chain_ups::numeric end,
    case when rates_ok then p.chainup_charge end,
    case when rates_ok and p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end,
    case when not rates_ok then null
    when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0 then
      round(p.rate_m3 * p.volume_m3, 2)
      + coalesce(case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end, 0)
      + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
      + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
    end,
    pct,
    case when ptype = 'hourly' then
      case when wage is not null then round((coalesce(p.hours, 0) + coalesce(p.wait_hours, 0)) * wage, 2) end
    when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0 and pct is not null then
      round((
        round(p.rate_m3 * p.volume_m3, 2)
        + coalesce(case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end, 0)
        + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
        + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
      ) * pct / 100.0, 2)
    end,
    (p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0),
    ptype,
    case when ptype = 'hourly' then wage end,
    case when ptype = 'hourly' then round(coalesce(p.hours, 0) + coalesce(p.wait_hours, 0), 2) end
  from priced p
  order by p.ticket_date, p.ticket_number, p.id;
end;
$$;

-- ---- fleet_45_lease_operators (also in supabase/fleet_45_lease_operators.sql; the C855 owner / Braden lease-operator data step is only in that file) ----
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

-- fleet_46_rate_history
-- Applied live 2026-12-06 (Chad approved). Dated rate history for customer rate cards.
-- Chad 2026-12-06: "Yes build a dated rate history"; approved after the sample screenshots.
--
-- ONLY ADDS. A customer may now have several rate cards, one per "Rates effective date" (customer_rates.effective_date,
-- which already exists). A load is priced with the card in effect on its ticket date: the latest effective_date on or
-- before the ticket date (a blank date = from the start); a load dated before every card uses the earliest card.
-- With one card per customer (every customer today) nothing changes.
--   1. customer_rates_key_uidx (one card per customer) is replaced by customer_rates_key_date_uidx (one card per customer
--      per effective date). The Default row stays one row (customer_rates_default_uidx).
--   2. customer_card_on(customer, date): the card in effect on a date (used by the approval check).
--   3. load_ticket_guard: the approval check reads the dated card (fleet_45 body, one select changed).
--   4. driver_pay_card_rates_on(customer, date) + my_ticket_pay uses it (fleet_44 body, one join changed), so a driver's
--      own pay (when "Can see rates" is off) uses the hourly / wait / chain-up rates in effect on the ticket date.
--      driver_pay_card_rates(customer) keeps its signature and returns the card in effect today.
--   5. driver_customer_pay_rates view gains effective_date (last column) so the phone can pick the dated card too.
--      Still no FSC, no m³, no notes / source (sql-driver-pay checks this).
-- Approved / invoiced / paid loads keep their locked rates in load_ticket_rates; this changes none of them.
-- Lanes and per-axle rates are not dated by this migration. Safe to run twice.

-- 1. one card per customer per effective date
do $$ begin
  if to_regclass('public.customer_rates_key_date_uidx') is null then
    create unique index customer_rates_key_date_uidx on public.customer_rates
      ((case when is_default then '' else customer_key end), coalesce(effective_date, '0001-01-01'::date)) where not deleted;
  end if;
  if to_regclass('public.customer_rates_default_uidx') is null then
    create unique index customer_rates_default_uidx on public.customer_rates ((is_default)) where is_default and not deleted;
  end if;
end $$;
drop index if exists public.customer_rates_key_uidx;
create index if not exists customer_rates_key_eff_idx on public.customer_rates (customer_key, effective_date) where not deleted;

-- 2. the card in effect on a date (invoker rights: admins read every card, others read none through RLS)
create or replace function public.customer_card_on(p_customer text, p_date date)
returns setof public.customer_rates
language sql stable set search_path = public as $$
  select c.*
    from public.customer_rates c
   where not c.deleted and not c.is_default
     and public.rate_customer_key(c.customer) = public.rate_customer_key(p_customer)
   order by (coalesce(c.effective_date, '-infinity'::date) <= coalesce(p_date, current_date)) desc,
            case when coalesce(c.effective_date, '-infinity'::date) <= coalesce(p_date, current_date) then c.effective_date end desc nulls last,
            c.effective_date asc nulls first,
            c.created_at
   limit 1;
$$;
revoke all on function public.customer_card_on(text, date) from public, anon;
grant execute on function public.customer_card_on(text, date) to authenticated;

-- 3. approval check uses the card in effect on the ticket date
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
      -- fleet_46: the customer card in effect on the ticket date (dated rate history)
      select basis, rate_m3, rate_hour into r from public.customer_card_on(new.customer, new.ticket_date);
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

-- 4. driver pay: hourly / wait / chain-up from the card in effect on the ticket date. Never FSC or m³.
create or replace function public.driver_pay_card_rates_on(p_customer text, p_date date)
returns table (rate_hour numeric, rate_wait numeric, chainup_charge numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  return query
  select c.rate_hour, c.rate_wait, c.chainup_charge
    from public.customer_rates c
   where not c.deleted and not c.is_default
     and public.rate_customer_key(c.customer) = public.rate_customer_key(p_customer)
   order by (coalesce(c.effective_date, '-infinity'::date) <= coalesce(p_date, current_date)) desc,
            case when coalesce(c.effective_date, '-infinity'::date) <= coalesce(p_date, current_date) then c.effective_date end desc nulls last,
            c.effective_date asc nulls first,
            c.created_at
   limit 1;
  if found then return; end if;
  return query
  select c.rate_hour, c.rate_wait, c.chainup_charge from public.customer_rates c where not c.deleted and c.is_default limit 1;
end;
$$;
revoke all on function public.driver_pay_card_rates_on(text, date) from public, anon, authenticated;

-- same signature as before; now the card in effect today when a customer has dated cards
create or replace function public.driver_pay_card_rates(p_customer text)
returns table (rate_hour numeric, rate_wait numeric, chainup_charge numeric)
language sql stable security definer set search_path = public as $$
  select * from public.driver_pay_card_rates_on(p_customer, current_date);
$$;
revoke all on function public.driver_pay_card_rates(text) from public, anon, authenticated;

-- my_ticket_pay: fleet_44 body with one change (the card join passes the ticket date)
create or replace function public.my_ticket_pay(
  p_month text default null,
  p_driver_id uuid default null
) returns table (
  ticket_id uuid,
  ticket_date date,
  ticket_number text,
  customer text,
  from_location text,
  to_location text,
  volume_m3 numeric,
  rate_m3 numeric,
  line_haul numeric,
  hours numeric,
  rate_hour numeric,
  hourly numeric,
  wait_hours numeric,
  rate_wait numeric,
  wait numeric,
  chain_ups numeric,
  chainup_charge numeric,
  chain numeric,
  pay_base numeric,
  pay_percent numeric,
  driver_pay numeric,
  matched boolean,
  pay_type text,
  hourly_wage numeric,
  paid_hours numeric
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  target uuid;
  ym text;
  start_d date;
  end_d date;
  pct numeric;
  ptype text := 'percent';
  wage numeric;
  rates_ok boolean;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  target := uid;
  if p_driver_id is not null then
    if p_driver_id is distinct from uid and not public.is_admin() then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    target := p_driver_id;
  end if;
  if p_month is null or btrim(p_month) = '' then
    ym := to_char(timezone('America/Edmonton', now()), 'YYYY-MM');
  else
    ym := p_month;
  end if;
  if ym !~ '^\d{4}-\d{2}$' then
    raise exception 'month must be YYYY-MM';
  end if;
  start_d := (ym || '-01')::date;
  end_d := (start_d + interval '1 month')::date;
  rates_ok := public.can_see_rates();
  select s.pay_percent into pct
    from public.driver_pay_settings s
    where s.driver_id = target and not s.deleted;
  select a.pay_type, a.hourly_wage into ptype, wage
    from public.driver_pay_access a
    where a.driver_id = target and not a.deleted;
  ptype := coalesce(ptype, 'percent');
  if ptype = 'hourly' then pct := null; end if;
  return query
  with tickets as (
    select t.*
    from public.load_tickets t
    where t.driver_id = target
      and not t.deleted
      and t.source = 'app'            -- fleet_39: imported Nordic history is not priced here
      and not public.ticket_on_separate_unit(t.unit_id, t.driver_id)   -- fleet_44: loads on a unit reported separately (C855) are not paid by Anarchy
      and t.ticket_date >= start_d
      and t.ticket_date < end_d
  ), priced as (
    select
      t.id,
      t.ticket_date,
      t.ticket_number,
      t.customer,
      t.from_location,
      t.to_location,
      t.volume_m3,
      t.hours,
      t.wait_hours,
      t.chain_ups,
      case
        when r.lane_id is not null and r.rate_m3 is not null then r.rate_m3
        else m.rate_m3
      end as rate_m3,
      case
        when t.hours is not null and t.hours > 0
          then coalesce(r.rate_hour, m.rate_hour, c.rate_hour)
      end as rate_hour,
      case
        when t.wait_hours is not null and t.wait_hours > 0
          then coalesce(r.rate_wait, c.rate_wait)
      end as rate_wait,
      case
        when t.chain_ups is not null and t.chain_ups > 0
          then coalesce(r.chainup_charge, c.chainup_charge)
      end as chainup_charge
    from tickets t
    left join public.load_ticket_rates r
      on r.id = t.id and not r.deleted
    left join lateral public.match_line_haul_lane_core(t.customer, t.from_location, t.to_location, t.axles) m on true
    left join lateral public.driver_pay_card_rates_on(t.customer, t.ticket_date) c on true   -- fleet_46: card in effect on the ticket date
  )
  select
    p.id,
    p.ticket_date,
    p.ticket_number,
    p.customer,
    p.from_location,
    p.to_location,
    p.volume_m3,
    case when rates_ok then p.rate_m3 end,
    case when rates_ok and p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0
         then round(p.rate_m3 * p.volume_m3, 2) end,
    case when p.rate_hour is not null then p.hours end,
    case when rates_ok then p.rate_hour end,
    case when rates_ok and p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end,
    case when p.rate_wait is not null then p.wait_hours end,
    case when rates_ok then p.rate_wait end,
    case when rates_ok and p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end,
    case when p.chainup_charge is not null then p.chain_ups::numeric end,
    case when rates_ok then p.chainup_charge end,
    case when rates_ok and p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end,
    case when not rates_ok then null
    when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0 then
      round(p.rate_m3 * p.volume_m3, 2)
      + coalesce(case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end, 0)
      + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
      + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
    end,
    pct,
    case when ptype = 'hourly' then
      case when wage is not null then round((coalesce(p.hours, 0) + coalesce(p.wait_hours, 0)) * wage, 2) end
    when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0 and pct is not null then
      round((
        round(p.rate_m3 * p.volume_m3, 2)
        + coalesce(case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end, 0)
        + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
        + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
      ) * pct / 100.0, 2)
    end,
    (p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0),
    ptype,
    case when ptype = 'hourly' then wage end,
    case when ptype = 'hourly' then round(coalesce(p.hours, 0) + coalesce(p.wait_hours, 0), 2) end
  from priced p
  order by p.ticket_date, p.ticket_number, p.id;
end;
$$;

-- 5. the phone's customer pay view gets effective_date (appended last; same rows, same filter as fleet_37)
create or replace view public.driver_customer_pay_rates
  with (security_barrier = true) as
select
  id,
  customer,
  is_default,
  rate_hour,
  rate_wait,
  chainup_charge,
  created_at,
  updated_at,
  synced_at,
  deleted,
  effective_date
from public.customer_rates
where public.is_admin()
   or not exists (
     select 1 from public.driver_pay_access a
      where a.driver_id = auth.uid() and not a.deleted and not a.can_see_rates);
revoke all on public.driver_customer_pay_rates from anon, public, authenticated;
grant select on public.driver_customer_pay_rates to authenticated;

-- fleet_49_employee_insert_closed_defect
-- Fix for bug report befdb6d4 (Kyle, v70, 2026-12-08 ~8:17 PM MT):
-- "The server refused a defects record: new row violates row-level security policy for table defects" (42501).
--
-- Cause: a driver adds a repair on the Repair sheet (queued as an INSERT) and then files it as repaired
-- ("Mark repaired") before that new defect has uploaded. The outbox keeps the item as an INSERT, so the
-- phone sends ONE insert of a defect that is already status = 'repaired'. defects_insert only allowed
-- employees to insert status = 'open', so the server refused it. (The matching maintenance-history entry
-- uploaded fine.)
--
-- Fix: an employee may also insert a defect that is already repaired, but only when
--   - they reported it themselves (reported_by = them), and
--   - they filed the repair themselves (repaired_by = them), with a repair date and what was done,
--   - it is not deleted.
-- That is exactly what they may already do in two steps (insert open, then close it: fleet_38).
-- Open-defect inserts, updates, deletes and reads are unchanged. Costs stay admin-only.
-- Safe to run twice.

drop policy if exists defects_insert on public.defects;
create policy defects_insert on public.defects for insert to authenticated
  with check (
    public.is_admin()
    or (
      public.is_member()
      and reported_by = (select auth.uid())
      and not deleted
      and (
        status = 'open'
        or (
          status = 'repaired'
          and repaired_by = (select auth.uid())
          and repaired_at is not null
          and nullif(btrim(coalesce(repair_note, '')), '') is not null
        )
      )
    )
  );

-- ===== fleet_51_leave_unit =====
-- fleet_51_leave_unit.sql  (Leave unit, approved)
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
-- ---- fleet_50_my_ticket_pay_hourly (also in supabase/fleet_50_my_ticket_pay_hourly.sql) ----
create or replace function public.my_ticket_pay(
  p_month text default null,
  p_driver_id uuid default null
) returns table (
  ticket_id uuid,
  ticket_date date,
  ticket_number text,
  customer text,
  from_location text,
  to_location text,
  volume_m3 numeric,
  rate_m3 numeric,
  line_haul numeric,
  hours numeric,
  rate_hour numeric,
  hourly numeric,
  wait_hours numeric,
  rate_wait numeric,
  wait numeric,
  chain_ups numeric,
  chainup_charge numeric,
  chain numeric,
  pay_base numeric,
  pay_percent numeric,
  driver_pay numeric,
  matched boolean,
  pay_type text,
  hourly_wage numeric,
  paid_hours numeric
) language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  target uuid;
  ym text;
  start_d date;
  end_d date;
  pct numeric;
  ptype text := 'percent';
  wage numeric;
  rates_ok boolean;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  target := uid;
  if p_driver_id is not null then
    if p_driver_id is distinct from uid and not public.is_admin() then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    target := p_driver_id;
  end if;
  if p_month is null or btrim(p_month) = '' then
    ym := to_char(timezone('America/Edmonton', now()), 'YYYY-MM');
  else
    ym := p_month;
  end if;
  if ym !~ '^\d{4}-\d{2}$' then
    raise exception 'month must be YYYY-MM';
  end if;
  start_d := (ym || '-01')::date;
  end_d := (start_d + interval '1 month')::date;
  rates_ok := public.can_see_rates();
  select s.pay_percent into pct
    from public.driver_pay_settings s
    where s.driver_id = target and not s.deleted;
  select a.pay_type, a.hourly_wage into ptype, wage
    from public.driver_pay_access a
    where a.driver_id = target and not a.deleted;
  ptype := coalesce(ptype, 'percent');
  if ptype = 'hourly' then pct := null; end if;
  return query
  with tickets as (
    select t.*
    from public.load_tickets t
    where t.driver_id = target
      and not t.deleted
      and t.source = 'app'            -- fleet_39: imported Nordic history is not priced here
      and not public.ticket_on_separate_unit(t.unit_id, t.driver_id)   -- fleet_44: loads on a unit reported separately (C855) are not paid by Anarchy
      and t.ticket_date >= start_d
      and t.ticket_date < end_d
  ), priced as (
    select
      t.id,
      t.ticket_date,
      t.ticket_number,
      t.customer,
      t.from_location,
      t.to_location,
      t.volume_m3,
      t.hours,
      t.wait_hours,
      t.chain_ups,
      case
        when r.lane_id is not null and r.rate_m3 is not null then r.rate_m3
        else m.rate_m3
      end as rate_m3,
      case
        when t.hours is not null and t.hours > 0
          then coalesce(r.rate_hour, m.rate_hour, c.rate_hour)
      end as rate_hour,
      case
        when t.wait_hours is not null and t.wait_hours > 0
          then coalesce(r.rate_wait, c.rate_wait)
      end as rate_wait,
      case
        when t.chain_ups is not null and t.chain_ups > 0
          then coalesce(r.chainup_charge, c.chainup_charge)
      end as chainup_charge,
      -- fleet_50: hourly rate saved on the ticket itself (special / locked hourly rates)
      (r.basis = 'hourly' and r.rate_hour is not null and r.rate_hour > 0
        and t.hours is not null and t.hours > 0) as hourly_own
    from tickets t
    left join public.load_ticket_rates r
      on r.id = t.id and not r.deleted
    left join lateral public.match_line_haul_lane_core(t.customer, t.from_location, t.to_location, t.axles) m on true
    left join lateral public.driver_pay_card_rates_on(t.customer, t.ticket_date) c on true   -- fleet_46: card in effect on the ticket date
  ), flagged as (
    select p.*,
      (p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0) as cube_ok,
      (not (p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0) and coalesce(p.hourly_own, false)) as hourly_ok
    from priced p
  )
  select
    p.id,
    p.ticket_date,
    p.ticket_number,
    p.customer,
    p.from_location,
    p.to_location,
    p.volume_m3,
    case when rates_ok then p.rate_m3 end,
    case when rates_ok and p.cube_ok
         then round(p.rate_m3 * p.volume_m3, 2) end,
    case when p.rate_hour is not null then p.hours end,
    case when rates_ok then p.rate_hour end,
    case when rates_ok and p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end,
    case when p.rate_wait is not null then p.wait_hours end,
    case when rates_ok then p.rate_wait end,
    case when rates_ok and p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end,
    case when p.chainup_charge is not null then p.chain_ups::numeric end,
    case when rates_ok then p.chainup_charge end,
    case when rates_ok and p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end,
    case when not rates_ok then null
    when p.cube_ok or p.hourly_ok then
      coalesce(case when p.cube_ok then round(p.rate_m3 * p.volume_m3, 2) end, 0)
      + coalesce(case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end, 0)
      + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
      + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
    end,
    pct,
    case when ptype = 'hourly' then
      case when wage is not null then round((coalesce(p.hours, 0) + coalesce(p.wait_hours, 0)) * wage, 2) end
    when (p.cube_ok or p.hourly_ok) and pct is not null then
      round((
        coalesce(case when p.cube_ok then round(p.rate_m3 * p.volume_m3, 2) end, 0)
        + coalesce(case when p.rate_hour is not null then round(p.rate_hour * p.hours, 2) end, 0)
        + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
        + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
      ) * pct / 100.0, 2)
    end,
    (p.cube_ok or p.hourly_ok),
    ptype,
    case when ptype = 'hourly' then wage end,
    case when ptype = 'hourly' then round(coalesce(p.hours, 0) + coalesce(p.wait_hours, 0), 2) end
  from flagged p
  order by p.ticket_date, p.ticket_number, p.id;
end;
$$;
revoke all on function public.my_ticket_pay(text, uuid) from public, anon;
grant execute on function public.my_ticket_pay(text, uuid) to authenticated;

-- driver_ticket_pay: own pay per ticket for the phone. fleet_50 drops the "only while Can see rates is off" and
-- "not an admin" filters: every signed-in person gets their OWN rows only (driver_id = auth.uid(), my_ticket_pay() defaults
-- to the caller). Still no rate, load value, FSC or cost columns.
create or replace view public.driver_ticket_pay
  with (security_barrier = true) as
select
  p.ticket_id                 as id,
  auth.uid()                  as driver_id,
  p.ticket_date,
  p.driver_pay,
  p.pay_percent,
  p.matched,
  false                       as deleted,
  now()                       as created_at,
  now()                       as updated_at,
  now()                       as synced_at
from (
  select distinct to_char(t.ticket_date, 'YYYY-MM') as ym
  from public.load_tickets t
  where t.driver_id = auth.uid() and not t.deleted and t.source = 'app'
) m
cross join lateral public.my_ticket_pay(m.ym) p;

revoke all on public.driver_ticket_pay from anon, public, authenticated;
grant select on public.driver_ticket_pay to authenticated;

-- ---- fleet_52_work_orders (also in supabase/fleet_52_work_orders.sql) ----
-- fleet_52_work_orders
-- Approved by Chad 2026-12-16 ("Put it live").
--
-- Chad 2026-12-08: "Work orders need to be available on both sides driver and admin".
-- Chad 2026-12-15: "make a work order tab that you can select the repairs you are going to do and it make a shop
--                   invoice kinda and file it under repairs and maintenance".
--
-- ONLY ADDS two tables (nothing existing changes):
--   1. public.work_orders        a repair/maintenance job on one unit: the open defects and maintenance items picked for it,
--                                who is doing it, notes, photos, status open -> completed (or cancelled). NO dollar amounts.
--                                Every approved member (drivers included) can read all work orders and start one.
--                                A driver can change only a work order they started themselves, and only while it is open
--                                (edit it, complete it, cancel it). Admins can change any.
--   2. public.work_order_costs   parts and labour for a work order (id = the work order id). Admin-only, the same way
--                                maintenance_log_costs is kept away from drivers. The office can add costs to a work order a
--                                driver completed. Per repair line: part description, qty, unit price and labour hours
--                                (lines jsonb), the shop labour rate used (shop_rate, no default: the office types it) and the
--                                GST rate (5%). parts_cost / labour_cost hold the totals before GST.
-- Shop invoice: when the office completes a work order (or saves costs on one a driver completed) the app makes a PDF shop
-- invoice and files it like the Streamline invoices: one maintenance_logs row for the unit, the total incl. GST in
-- maintenance_log_costs, and the PDF in the private safety-files bucket at logs/<log id>/invoice-WO-0001.pdf
-- (maintenance_logs.file_paths). Only admins can write or read logs/ files (existing policies), so no new storage policy.
-- Completing a work order is done by the app with the tables that already exist:
--   * the picked defects  -> defects.status = 'repaired' (+ repaired_at, repair_note, log_id)   (drivers may close repairs, fleet_38)
--   * the picked services -> maintenance_schedules.last_done_date / last_done_km, done by the server (section 3) because
--                            drivers may not update schedules directly
--   * one maintenance_logs entry (members may add entries), so the unit history stays in one place
-- Safe to run twice.

-- ---------------------------------------------------------------------
-- 1. work_orders
-- ---------------------------------------------------------------------
create table if not exists public.work_orders (
  id            uuid primary key default gen_random_uuid(),
  wo_number     integer,                                                   -- shown as WO-0001 (the app shows the next free number; the server gives the final one, section 3)
  unit_id       uuid not null references public.units (id) on delete cascade,
  status        text not null default 'open',
  opened_on     date not null default current_date,
  completed_on  date,
  odometer      integer,
  shop          text,                                                      -- shop / mechanic name, or "In-house"
  notes         text,
  defect_ids    uuid[] not null default '{}',                              -- open defects picked for this job
  schedule_ids  uuid[] not null default '{}',                              -- maintenance schedules picked for this job
  other_items   text[] not null default '{}',                              -- free-text "other" lines
  file_paths    text[] not null default '{}',                              -- photos / receipts (inspection-photos bucket, repairs/<id>/wo-n.jpg)
  log_id        uuid references public.maintenance_logs (id) on delete set null,   -- history entry made on completion
  created_by    uuid default auth.uid() references public.profiles (id) on delete set null,
  created_by_name text,
  deleted       boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  synced_at     timestamptz not null default now()
);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'work_orders_status_chk') then
    alter table public.work_orders add constraint work_orders_status_chk check (status in ('open', 'completed', 'cancelled'));
  end if;
end $$;

create index if not exists work_orders_synced_idx     on public.work_orders (synced_at);
create index if not exists work_orders_unit_idx       on public.work_orders (unit_id);
create index if not exists work_orders_status_idx     on public.work_orders (status);
create index if not exists work_orders_log_idx        on public.work_orders (log_id);
create index if not exists work_orders_created_by_idx on public.work_orders (created_by);

drop trigger if exists fleet_stamp on public.work_orders;
create trigger fleet_stamp before insert or update on public.work_orders
  for each row execute function public.fleet_stamp();

alter table public.work_orders enable row level security;

drop policy if exists work_orders_select on public.work_orders;
create policy work_orders_select on public.work_orders for select to authenticated using (public.is_member());
drop policy if exists work_orders_insert on public.work_orders;
create policy work_orders_insert on public.work_orders for insert to authenticated
  with check (public.is_admin() or (public.is_member() and created_by = (select auth.uid()) and status in ('open', 'completed', 'cancelled') and not deleted));   -- fleet_57: a driver's new work order completed/cancelled before upload
drop policy if exists work_orders_update on public.work_orders;
create policy work_orders_update on public.work_orders for update to authenticated
  using (public.is_admin() or (public.is_member() and created_by = (select auth.uid()) and status = 'open' and not deleted))
  with check (public.is_admin() or (public.is_member() and created_by = (select auth.uid()) and status in ('open', 'completed', 'cancelled') and not deleted));

revoke all on public.work_orders from anon, public, authenticated;
grant select, insert, update on public.work_orders to authenticated;   -- no delete: cancel instead (soft delete flag)

-- ---------------------------------------------------------------------
-- 2. work_order_costs (admin only)
-- ---------------------------------------------------------------------
create table if not exists public.work_order_costs (
  id            uuid primary key references public.work_orders (id) on delete cascade,
  parts_cost    numeric(12, 2),
  labour_cost   numeric(12, 2),
  shop_rate     numeric(10, 2),                                            -- labour $/hour used on this work order (no default)
  gst_rate      numeric(5, 4) not null default 0.05,
  lines         jsonb not null default '[]'::jsonb,                        -- [{key,label,part,qty,price,hours}]
  deleted       boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  synced_at     timestamptz not null default now()
);
alter table public.work_order_costs add column if not exists shop_rate numeric(10, 2);
alter table public.work_order_costs add column if not exists gst_rate numeric(5, 4) not null default 0.05;
alter table public.work_order_costs add column if not exists lines jsonb not null default '[]'::jsonb;
create index if not exists work_order_costs_synced_idx on public.work_order_costs (synced_at);

drop trigger if exists fleet_stamp on public.work_order_costs;
create trigger fleet_stamp before insert or update on public.work_order_costs
  for each row execute function public.fleet_stamp();

-- When a work order is soft-deleted, hide its costs the same way.
create or replace function public.sync_work_order_cost_deleted() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.deleted and (tg_op = 'INSERT' or not old.deleted) then
    update public.work_order_costs
       set deleted = true, updated_at = greatest(now(), updated_at)
     where id = new.id and not deleted;
  end if;
  return new;
end $$;
drop trigger if exists sync_work_order_cost_deleted on public.work_orders;
create trigger sync_work_order_cost_deleted after insert or update of deleted on public.work_orders
  for each row execute function public.sync_work_order_cost_deleted();

alter table public.work_order_costs enable row level security;
drop policy if exists work_order_costs_select on public.work_order_costs;
drop policy if exists work_order_costs_insert on public.work_order_costs;
drop policy if exists work_order_costs_update on public.work_order_costs;
drop policy if exists work_order_costs_delete on public.work_order_costs;
create policy work_order_costs_select on public.work_order_costs for select to authenticated using (public.is_admin());
create policy work_order_costs_insert on public.work_order_costs for insert to authenticated with check (public.is_admin());
create policy work_order_costs_update on public.work_order_costs for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy work_order_costs_delete on public.work_order_costs for delete to authenticated using (public.is_admin());
grant select, insert, update, delete on public.work_order_costs to authenticated;
revoke all on public.work_order_costs from anon;

-- ---------------------------------------------------------------------
-- 3. Server side: final work order number, who opened it stays fixed, and
--    completing resets the picked maintenance items (drivers cannot update schedules themselves)
-- ---------------------------------------------------------------------
create or replace function public.work_order_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtext('work_orders.wo_number'));
    if new.wo_number is null or exists (select 1 from public.work_orders w where w.wo_number = new.wo_number) then
      select coalesce(max(wo_number), 0) + 1 into new.wo_number from public.work_orders;
    end if;
    if (select auth.uid()) is not null then new.created_by := auth.uid(); end if;
    return new;
  end if;
  -- update: the number, who opened it and the unit never change; a finished work order is not reopened by a driver
  new.wo_number := old.wo_number;
  new.created_by := old.created_by;
  new.created_by_name := old.created_by_name;
  new.unit_id := old.unit_id;
  new.created_at := old.created_at;
  return new;
end $$;
revoke execute on function public.work_order_guard() from public, anon, authenticated;

drop trigger if exists work_order_guard on public.work_orders;
create trigger work_order_guard before insert or update on public.work_orders
  for each row execute function public.work_order_guard();

-- Completing: every picked service gets "last done" = completed date (and the odometer), only moved forward,
-- the same rule as a maintenance entry (apply_log_effects). Runs for admins and drivers alike.
create or replace function public.work_order_completed_effects() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status <> 'completed' or new.deleted or (tg_op = 'UPDATE' and old.status = 'completed') then
    return new;
  end if;
  update public.maintenance_schedules s set
    last_done_date = case when s.last_done_date is null or coalesce(new.completed_on, current_date) >= s.last_done_date then coalesce(new.completed_on, current_date) else s.last_done_date end,
    last_done_km   = case when new.odometer is not null and (s.last_done_km is null or new.odometer >= s.last_done_km)
                           and (s.last_done_date is null or coalesce(new.completed_on, current_date) >= s.last_done_date)
                          then new.odometer else s.last_done_km end,
    updated_at     = greatest(now(), s.updated_at)
  where s.id = any (new.schedule_ids) and s.unit_id = new.unit_id and not s.deleted;
  if new.odometer is not null then
    update public.units u set odometer = new.odometer, updated_at = greatest(now(), u.updated_at)
    where u.id = new.unit_id and (u.odometer is null or u.odometer < new.odometer);
  end if;
  return new;
end $$;
revoke execute on function public.work_order_completed_effects() from public, anon, authenticated;

drop trigger if exists work_order_completed_effects on public.work_orders;
create trigger work_order_completed_effects after insert or update on public.work_orders
  for each row execute function public.work_order_completed_effects();

-- ---- fleet_53_company_invoice_details (also in supabase/fleet_53_company_invoice_details.sql) ----
-- fleet_53_company_invoice_details
-- Approved by Chad 2026-12-16 ("Put it live").
--
-- Chad 2026-12-15: add the GST number and company address (Settings, admin only) and print them on the
-- work-order shop invoice header.
--
-- ONLY ADDS two optional columns to public.settings (nothing else changes; settings stays readable by members
-- and writable by admins, as before):
--   gst_number       the company's GST / business number, as it should be printed
--   company_address  the company's mailing address (one or more lines)
--
-- Pre-fill (only from Anarchy Logistics Ltd's own invoices):
--   GST / business number  729736512 RT0001                      -- the normal order; the Nordic invoices print it after "GST:" (cell G5) as "RT0001729736512" on Anarchy's
--                                                                contractor invoices to Nordic Energy, e.g.
--                                                                /workspace/nordic-export/templates/2026-10 ContractorInvoice_AnarchyLogisticsLtd_.xlsx
--   company address        9716 62 Ave, Grande Prairie, AB, T8W 2J4  -- same invoices (cell B3), and the Nordic payment
--                                                                advice /workspace/nordic-pdfs/ANARCHY.pdf page 1
-- Filled in only where the column is still empty, so a value the office typed is never overwritten.
-- Safe to run twice.

alter table public.settings add column if not exists gst_number text;
alter table public.settings add column if not exists company_address text;

update public.settings set gst_number = '729736512 RT0001'
 where id = 'company' and (gst_number is null or btrim(gst_number) = '');

update public.settings set company_address = E'9716 62 Ave\nGrande Prairie, AB, T8W 2J4'
 where id = 'company' and (company_address is null or btrim(company_address) = '');

-- ===== fleet_54_log_cost_text_admin_only =====
-- fleet_54_log_cost_text_admin_only
-- Bug (Chad, 2026-12-16): "It is showing totals in the driver screen in the notes for repairs."
-- Vendor-invoice text in maintenance_logs.work_done contained dollar amounts, GST, totals and payment details,
-- and every member can read maintenance_logs. Fix: work_done keeps only the description of the work; the full
-- original text (with the costs) is kept in maintenance_log_full_text, which only admins (and a lease operator
-- for his own units, same rule as maintenance_log_costs) can read. A trigger splits every new or changed entry,
-- so entries written by older app versions or by hand stay clean too.

create table if not exists public.maintenance_log_full_text (
  id         uuid primary key references public.maintenance_logs (id) on delete cascade,
  full_text  text not null,          -- work_done exactly as it was written, including costs / payment details
  deleted    boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  synced_at  timestamptz not null default now()
);
create index if not exists log_full_text_synced_idx on public.maintenance_log_full_text (synced_at);
drop trigger if exists fleet_stamp on public.maintenance_log_full_text;
create trigger fleet_stamp before insert or update on public.maintenance_log_full_text
  for each row execute function public.fleet_stamp();

alter table public.maintenance_log_full_text enable row level security;
drop policy if exists log_full_text_select on public.maintenance_log_full_text;
create policy log_full_text_select on public.maintenance_log_full_text for select to authenticated using (public.is_admin());
drop policy if exists log_full_text_insert on public.maintenance_log_full_text;
create policy log_full_text_insert on public.maintenance_log_full_text for insert to authenticated with check (public.is_admin());
drop policy if exists log_full_text_update on public.maintenance_log_full_text;
create policy log_full_text_update on public.maintenance_log_full_text for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists log_full_text_delete on public.maintenance_log_full_text;
create policy log_full_text_delete on public.maintenance_log_full_text for delete to authenticated using (public.is_admin());
drop policy if exists log_full_text_lease_select on public.maintenance_log_full_text;
create policy log_full_text_lease_select on public.maintenance_log_full_text for select to authenticated using (public.lease_log(id));
grant select, insert, update, delete on public.maintenance_log_full_text to authenticated;
revoke all on public.maintenance_log_full_text from anon;

create or replace function public.log_work_is_cost(s text) returns boolean language sql immutable as $$
  select coalesce(s, '') ~ '\$' or coalesce(s, '') ~* '(^|\.\s+|\n\s*)(paid\s*\(|paid\s+\d|paid\s+by\M|payment status|terms:)';
$$;
create or replace function public.log_work_public(t text) returns text language plpgsql immutable as $$
declare ss text[]; s text; out text := ''; started boolean := false; prev_cost boolean := false; is_cost boolean;
begin
  if t is null or not public.log_work_is_cost(t) then return t; end if;
  ss := regexp_split_to_array(btrim(t), E'(?<=\\.)\\s+(?=[A-Z0-9#(])');
  foreach s in array ss loop
    is_cost := started
      or s ~* '^\s*(shop supplies|subtotal|total\M|labou?r \d|travel \d|parts \$|paid\s*\(|paid\s+\d|paid\s+by\M|balance|payment status|terms:)'
      or (prev_cost and s ~* '^\s*(official invoice|payment receipt|source:)');
    if is_cost then started := true; prev_cost := true; continue; end if;
    prev_cost := false;
    s := regexp_replace(s, '\s*\([^()]*\$[^()]*\)', '', 'g');
    s := regexp_replace(s, '\s+at \$[\d,.]+', '', 'g');
    s := regexp_replace(s, '\s*\d+(\.\d+)?\s*@\s*\$[\d,.]+(\s*=\s*\$[\d,.]+)?', '', 'g');
    s := regexp_replace(s, '\s*\$\s*[\d,]*\.?\d+', '', 'g');
    s := regexp_replace(s, '\s*\+\s*labou?r\s*=\s*', '', 'gi');
    s := regexp_replace(s, ';\s*shop supplies\s*$', '.', 'i');
    out := out || case when out = '' then '' else ' ' end || s;
  end loop;
  return btrim(out);
end $$;
revoke all on function public.log_work_is_cost(text) from public, anon;
revoke all on function public.log_work_public(text) from public, anon;

create or replace function public.split_log_cost_text() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if public.log_work_is_cost(new.work_done) then
    insert into public.maintenance_log_full_text (id, full_text) values (new.id, new.work_done)
      on conflict (id) do update set full_text = excluded.full_text, deleted = false, updated_at = now();
    update public.maintenance_logs set work_done = public.log_work_public(new.work_done), updated_at = now() where id = new.id;
  end if;
  return null;
end $$;
revoke all on function public.split_log_cost_text() from public, anon, authenticated;
drop trigger if exists split_log_cost_text on public.maintenance_logs;
create trigger split_log_cost_text after insert or update of work_done on public.maintenance_logs
  for each row execute function public.split_log_cost_text();

-- existing entries: keep the full text, then leave only the work description in work_done
insert into public.maintenance_log_full_text (id, full_text)
  select id, work_done from public.maintenance_logs where public.log_work_is_cost(work_done)
  on conflict (id) do update set full_text = excluded.full_text, deleted = false, updated_at = now();
update public.maintenance_logs set work_done = public.log_work_public(work_done), updated_at = now()
  where public.log_work_is_cost(work_done);

-- ===== fleet_54b_paid_sentence_rule =====
-- fleet_54b: only treat payment sentences like 'Paid (confirmed ...)', 'Paid 2026-12-15 ...' or 'Paid by ...' as cost text,
-- so a plain description such as 'Paid shop work' is left alone.
create or replace function public.log_work_is_cost(s text) returns boolean language sql immutable as $$
  select coalesce(s, '') ~ '\$' or coalesce(s, '') ~* '(^|\.\s+|\n\s*)(paid\s*\(|paid\s+\d|paid\s+by\M|payment status|terms:)';
$$;
create or replace function public.log_work_public(t text) returns text language plpgsql immutable as $$
declare ss text[]; s text; out text := ''; started boolean := false; prev_cost boolean := false; is_cost boolean;
begin
  if t is null or not public.log_work_is_cost(t) then return t; end if;
  ss := regexp_split_to_array(btrim(t), E'(?<=\\.)\\s+(?=[A-Z0-9#(])');
  foreach s in array ss loop
    is_cost := started
      or s ~* '^\s*(shop supplies|subtotal|total\M|labou?r \d|travel \d|parts \$|paid\s*\(|paid\s+\d|paid\s+by\M|balance|payment status|terms:)'
      or (prev_cost and s ~* '^\s*(official invoice|payment receipt|source:)');
    if is_cost then started := true; prev_cost := true; continue; end if;
    prev_cost := false;
    s := regexp_replace(s, '\s*\([^()]*\$[^()]*\)', '', 'g');
    s := regexp_replace(s, '\s+at \$[\d,.]+', '', 'g');
    s := regexp_replace(s, '\s*\d+(\.\d+)?\s*@\s*\$[\d,.]+(\s*=\s*\$[\d,.]+)?', '', 'g');
    s := regexp_replace(s, '\s*\$\s*[\d,]*\.?\d+', '', 'g');
    s := regexp_replace(s, '\s*\+\s*labou?r\s*=\s*', '', 'gi');
    s := regexp_replace(s, ';\s*shop supplies\s*$', '.', 'i');
    out := out || case when out = '' then '' else ' ' end || s;
  end loop;
  return btrim(out);
end $$;


-- ===== fleet_55_unit_notes_cost_admin_only =====
-- fleet_55_unit_notes_cost_admin_only
-- Chad's bug report "totals in the driver screen in the notes for repairs" also covers unit Notes (and the same fees in the
-- binder document notes). units and binder_docs can be read by every member. Fix, same as fleet_54 for repair notes:
-- the notes keep everything except the dollar amounts (drivers see that); the full original text is kept in
-- office_notes_full_text, which only admins (and a lease operator for his own units) can read. A trigger splits new edits.

create table if not exists public.office_notes_full_text (
  id           uuid primary key default gen_random_uuid(),
  source_table text not null check (source_table in ('units', 'binder_docs')),
  row_id       uuid not null,
  unit_id      uuid,                 -- the unit the note belongs to (lease operator rule)
  full_text    text not null,        -- the notes exactly as written, including the amounts
  deleted      boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  synced_at    timestamptz not null default now(),
  unique (source_table, row_id)
);
create index if not exists office_notes_full_text_synced_idx on public.office_notes_full_text (synced_at);
drop trigger if exists fleet_stamp on public.office_notes_full_text;
create trigger fleet_stamp before insert or update on public.office_notes_full_text
  for each row execute function public.fleet_stamp();

alter table public.office_notes_full_text enable row level security;
drop policy if exists office_notes_select on public.office_notes_full_text;
create policy office_notes_select on public.office_notes_full_text for select to authenticated using (public.is_admin());
drop policy if exists office_notes_lease_select on public.office_notes_full_text;
create policy office_notes_lease_select on public.office_notes_full_text for select to authenticated using (public.lease_unit(unit_id));
grant select on public.office_notes_full_text to authenticated;
revoke insert, update, delete on public.office_notes_full_text from authenticated;
revoke all on public.office_notes_full_text from anon;

-- notes_public: driver-safe copy of a notes field. Keeps every sentence; removes only the dollar amounts and the
-- words that only introduce them ("; fee $204.00", "(value $175,000, ...)", "30 m3 x $41").
create or replace function public.notes_public(t text) returns text language plpgsql immutable as $$
declare s text;
begin
  if t is null or position('$' in t) = 0 then return t; end if;
  s := t;
  s := regexp_replace(s, '\s*\$\s*[\d,]*\.?\d+\s*;\s*', ' ', 'g');                 -- ($500; no separate ...) -> (no separate ...)
  s := regexp_replace(s, '\(\s*value\s*\$\s*[\d,]*\.?\d+\s*,\s*', '(', 'gi');       -- (value $175,000, period ...) -> (period ...)
  s := regexp_replace(s, '\s*;\s*fee\s*\$\s*[\d,]*\.?\d+', '', 'gi');                 -- ...; fee $204.00. -> ....
  s := regexp_replace(s, '(\d)\s*[x×]\s*\$\s*[\d,]*\.?\d+', '\1', 'g');              -- billed 30 m3 x $41 -> billed 30 m3
  s := regexp_replace(s, '\s*\(\s*\$\s*[\d,]*\.?\d+\s*\)', '', 'g');                 -- ($374.04)
  s := regexp_replace(s, '\s*\$\s*[\d,]*\.?\d+', '', 'g');                               -- any remaining amount
  s := regexp_replace(s, '\(\s+', '(', 'g');
  s := regexp_replace(s, '\s*\m(Subtotal|GST|Total)\M\s*,\s*(GST|Total)\M\s*,\s*total\M\s*\.', '', 'gi');   -- "Subtotal, GST, total." left after the amounts
  s := regexp_replace(s, '\(\s*\)', '', 'g');
  s := regexp_replace(s, '\s+([.,;)])', '\1', 'g');
  return s;
end $$;
revoke all on function public.notes_public(text) from public, anon;

create or replace function public.split_notes_cost_text() returns trigger
language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if position('$' in coalesce(new.notes, '')) > 0 then
    if tg_table_name = 'units' then u := new.id; else u := new.unit_id; end if;
    insert into public.office_notes_full_text (source_table, row_id, unit_id, full_text) values (tg_table_name, new.id, u, new.notes)
      on conflict (source_table, row_id) do update set full_text = excluded.full_text, unit_id = excluded.unit_id, deleted = false, updated_at = now();
    if tg_table_name = 'units' then
      update public.units set notes = public.notes_public(new.notes), updated_at = now() where id = new.id;
    else
      update public.binder_docs set notes = public.notes_public(new.notes), updated_at = now() where id = new.id;
    end if;
  end if;
  return null;
end $$;
revoke all on function public.split_notes_cost_text() from public, anon, authenticated;
drop trigger if exists split_notes_cost_text on public.units;
create trigger split_notes_cost_text after insert or update of notes on public.units
  for each row execute function public.split_notes_cost_text();
drop trigger if exists split_notes_cost_text on public.binder_docs;
create trigger split_notes_cost_text after insert or update of notes on public.binder_docs
  for each row execute function public.split_notes_cost_text();

-- existing rows
insert into public.office_notes_full_text (source_table, row_id, unit_id, full_text)
  select 'units', id, id, notes from public.units where position('$' in coalesce(notes, '')) > 0
  on conflict (source_table, row_id) do update set full_text = excluded.full_text, unit_id = excluded.unit_id, deleted = false, updated_at = now();
insert into public.office_notes_full_text (source_table, row_id, unit_id, full_text)
  select 'binder_docs', id, unit_id, notes from public.binder_docs where position('$' in coalesce(notes, '')) > 0
  on conflict (source_table, row_id) do update set full_text = excluded.full_text, unit_id = excluded.unit_id, deleted = false, updated_at = now();
update public.units set notes = public.notes_public(notes), updated_at = now() where position('$' in coalesce(notes, '')) > 0;
update public.binder_docs set notes = public.notes_public(notes), updated_at = now() where position('$' in coalesce(notes, '')) > 0;

-- ===== fleet_56_service_schedules =====
-- fleet_56_service_schedules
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

-- ---- fleet_58_imported_history_own_pay (also in supabase/fleet_58_imported_history_own_pay.sql; SAMPLE, not applied live) ----
-- fleet_58_imported_history_own_pay
-- SAMPLE ONLY (branch sample/loads-driver-filter). NOT APPLIED to the live database.
--
-- Chad, Dec 20 2026: the driver's "Earned this year" tile on Loads should include all pay for the year, including the
-- imported Jan-Oct 2026 Nordic history. Imported tickets (load_tickets.source = 'nordic_import') are skipped by
-- my_ticket_pay / driver_ticket_pay (fleet_39 filter source = 'app') and by the app's payFor. Their saved amounts are in
-- load_ticket_import (admin-only) and load_ticket_rates (admin-only), which drivers cannot read.
--
-- Adds, without changing any ticket, rate, price or approval:
--   1. my_imported_ticket_pay(): SECURITY DEFINER. Returns ONLY the caller's own imported tickets (driver_id = auth.uid()):
--      ticket id, date, the caller's own pay, pay %, matched. No rates, no amounts, no FSC, no other drivers.
--      % contract: own pay = (line_amount + wait_amount + chain_up_amount as saved on the Nordic workbook) x the driver's %.
--                  line_amount is the ticket's line haul (m3 and/or hourly, dual-basis tickets included) without FSC.
--                  A ticket with no saved line amount, or a 0.00 line with no rate entered, is not matched (not priced yet).
--      Hourly:     own pay = (hours + wait hours) x the hourly wage, like app tickets.
--      Units reported separately (C855) / lease-operator units are left out, as for app tickets.
--   2. driver_ticket_pay (the phone's own-pay view) also carries those imported rows, same columns as before.
-- Safe to run twice.

create or replace function public.my_imported_ticket_pay()
returns table (
  ticket_id uuid,
  ticket_date date,
  driver_pay numeric,
  pay_percent numeric,
  matched boolean
) language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  pct numeric;
  ptype text := 'percent';
  wage numeric;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select s.pay_percent into pct
    from public.driver_pay_settings s
    where s.driver_id = uid and not s.deleted;
  select a.pay_type, a.hourly_wage into ptype, wage
    from public.driver_pay_access a
    where a.driver_id = uid and not a.deleted;
  ptype := coalesce(ptype, 'percent');
  if ptype = 'hourly' then pct := null; end if;
  return query
  select
    t.id,
    t.ticket_date,
    case when ptype = 'hourly' then
      case when wage is not null then round((coalesce(t.hours, 0) + coalesce(t.wait_hours, 0)) * wage, 2) end
    when i.line_amount is not null and i.line_amount > 0 and pct is not null then
      round((i.line_amount + coalesce(i.wait_amount, 0) + coalesce(i.chain_up_amount, 0)) * pct / 100.0, 2)
    end,
    pct,
    case when ptype = 'hourly' then wage is not null
         else (i.line_amount is not null and i.line_amount > 0 and pct is not null) end
  from public.load_tickets t
  left join public.load_ticket_import i on i.id = t.id and not i.deleted
  where t.driver_id = uid
    and not t.deleted
    and t.source = 'nordic_import'
    and not public.ticket_on_separate_unit(t.unit_id, t.driver_id);
end;
$$;
revoke all on function public.my_imported_ticket_pay() from public, anon;
grant execute on function public.my_imported_ticket_pay() to authenticated;

-- driver_ticket_pay: fleet_50 body, plus the caller's own imported history rows (own pay only).
create or replace view public.driver_ticket_pay
  with (security_barrier = true) as
select
  p.ticket_id                 as id,
  auth.uid()                  as driver_id,
  p.ticket_date,
  p.driver_pay,
  p.pay_percent,
  p.matched,
  false                       as deleted,
  now()                       as created_at,
  now()                       as updated_at,
  now()                       as synced_at
from (
  select distinct to_char(t.ticket_date, 'YYYY-MM') as ym
  from public.load_tickets t
  where t.driver_id = auth.uid() and not t.deleted and t.source = 'app'
) m
cross join lateral public.my_ticket_pay(m.ym) p
union all
select
  h.ticket_id,
  auth.uid(),
  h.ticket_date,
  h.driver_pay,
  h.pay_percent,
  h.matched,
  false,
  now(),
  now(),
  now()
from public.my_imported_ticket_pay() h;

revoke all on public.driver_ticket_pay from anon, public, authenticated;
grant select on public.driver_ticket_pay to authenticated;

-- ===== fleet_59_driver_pay_deductions =====
-- fleet_59_driver_pay_deductions
-- SAMPLE v85 (Chad, Dec 21): pay statement GST + deductions. Drivers use a fuel card; the card charges (full amount, GST included)
-- come off their pay for the pay period. A fuel statement that arrives after pay is moved to the next pay period.
--
--   driver_pay_deductions: one deduction per row, tied to the driver and the pay period it comes off
--   (pay_period_start = the 1st for the 1st-15th pay, or the 16th for the 16th-end pay; a whole-month statement takes both).
--   Admin only: full access for admins, no access for drivers (the pay statement is admin-only).
--   deleted / updated_at / synced_at are the app's usual sync columns (soft delete, last-write-wins, pull cursor).
-- Safe to run twice. NOT applied to the live database (sample only).

create table if not exists public.driver_pay_deductions (
  id               uuid primary key default gen_random_uuid(),
  driver_id        uuid not null references public.profiles (id) on delete cascade,
  pay_period_start date not null,
  amount           numeric(12,2) not null,
  type             text not null default 'Fuel card',
  note             text,
  created_by       uuid references public.profiles (id) default auth.uid(),
  deleted          boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  synced_at        timestamptz not null default now(),
  constraint driver_pay_deductions_period_ck check (extract(day from pay_period_start) in (1, 16)),
  constraint driver_pay_deductions_amount_ck check (amount > 0)
);
create index if not exists driver_pay_deductions_driver_idx on public.driver_pay_deductions (driver_id, pay_period_start);
create index if not exists driver_pay_deductions_synced_idx on public.driver_pay_deductions (synced_at);

drop trigger if exists fleet_stamp on public.driver_pay_deductions;
create trigger fleet_stamp before insert or update on public.driver_pay_deductions
  for each row execute function public.fleet_stamp();

alter table public.driver_pay_deductions enable row level security;
alter table public.driver_pay_deductions force row level security;
drop policy if exists driver_pay_deductions_admin_all on public.driver_pay_deductions;
create policy driver_pay_deductions_admin_all on public.driver_pay_deductions
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.driver_pay_deductions from anon, public;
grant select, insert, update, delete on public.driver_pay_deductions to authenticated;

-- ---- fleet_60_lease_op_driver (also in supabase/fleet_60_lease_op_driver.sql) ----
-- fleet_60_lease_op_driver
-- SAMPLE (not live yet):
--   1. Lease op driver (profiles.lease_operator_id): hired by a lease operator, gets no Anarchy % pay,
--      loads count under the owning lease operator and are visible to that lease operator's admin side.
--   2. Lease company settings (public.lease_company_settings): a lease admin's own company name, logo,
--      colors, address and GST # for his switched-in company admin side, statements and invoices.
--      Readable and editable by the lease admin (his own row) and by Anarchy admins.
-- Safe to run twice.

alter table public.profiles
  add column if not exists lease_operator_id uuid references public.profiles(id) on delete set null;

create index if not exists profiles_lease_op_idx
  on public.profiles (lease_operator_id) where lease_operator_id is not null;

-- Helper: true when p_driver is a hired lease op driver (linked to an active lease operator)
create or replace function public.is_lease_op_driver(p_driver uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_driver is not null and exists (
    select 1
      from public.profiles d
      join public.profiles o on o.id = d.lease_operator_id
     where d.id = p_driver
       and not d.deleted
       and o.lease_operator
       and not o.deleted
  );
$$;
revoke all on function public.is_lease_op_driver(uuid) from public, anon;
grant execute on function public.is_lease_op_driver(uuid) to authenticated;

-- Pay rule (widens fleet_44 / fleet_45):
--   - A load on an Anarchy unit driven by a lease operator gets normal Anarchy driver pay (returns false).
--   - A load on a separate or lease-operator-owned unit gets no Anarchy pay (returns true).
--   - A load driven by a hired lease op driver gets no Anarchy pay (returns true).
create or replace function public.ticket_on_separate_unit(p_unit uuid, p_driver uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_lease_op_driver(p_driver)
      or exists (
        select 1 from public.units u
         where not u.deleted
           and (u.report_separately or exists (select 1 from public.profiles o where o.id = u.owner_id and o.lease_operator and not o.deleted))
           and ((p_unit is not null and u.id = p_unit)
             or (p_unit is null and p_driver is not null and u.driver_id = p_driver))
      );
$$;

-- A driver the calling lease admin may see: assigned to one of his units OR hired as his lease op driver
create or replace function public.lease_driver(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p is not null and public.is_lease_admin() and (
    exists (select 1 from public.units x where x.owner_id = auth.uid() and not x.deleted and x.driver_id = p)
    or exists (select 1 from public.profiles d where d.id = p and not d.deleted and d.lease_operator_id = auth.uid())
  );
$$;

-- A load the calling lease admin sees on "Loads & revenue":
--   - Any load on a unit he owns (any driver), OR
--   - A no-truck load driven by a driver assigned to one of his units or hired as his lease op driver.
--   Loads on Anarchy's units are never included here.
create or replace function public.lease_ticket(p_unit uuid, p_driver uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_lease_admin() and (
    (p_unit is not null and exists (select 1 from public.units x where x.id = p_unit and x.owner_id = auth.uid() and not x.deleted))
    or (p_unit is null and p_driver is not null and (
      exists (select 1 from public.units x where x.owner_id = auth.uid() and not x.deleted and x.driver_id = p_driver)
      or exists (select 1 from public.profiles d where d.id = p_driver and not d.deleted and d.lease_operator_id = auth.uid())
    ))
  );
$$;

-- ---------- Lease company branding & settings (one row per lease operator, PK = profiles.id) ----------
create table if not exists public.lease_company_settings (
  id              uuid primary key references public.profiles(id) on delete cascade,
  company_name    text not null default '',
  logo            text not null default '',
  primary_color   text not null default '#2563eb',
  header_color    text not null default '#1e293b',
  gst_number      text not null default '',
  company_address text not null default '',
  company_phone   text not null default '',
  deleted         boolean not null default false,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  synced_at       timestamptz not null default now()
);
create index if not exists lease_company_settings_synced_idx on public.lease_company_settings (synced_at);

drop trigger if exists fleet_stamp on public.lease_company_settings;
create trigger fleet_stamp before insert or update on public.lease_company_settings
  for each row execute function public.fleet_stamp();

alter table public.lease_company_settings enable row level security;

drop policy if exists lease_company_settings_select on public.lease_company_settings;
create policy lease_company_settings_select on public.lease_company_settings for select to authenticated using (
  public.is_member()
);

drop policy if exists lease_company_settings_insert on public.lease_company_settings;
create policy lease_company_settings_insert on public.lease_company_settings for insert to authenticated with check (
  public.is_admin() or (public.is_lease_admin() and id = (select auth.uid()))
);

drop policy if exists lease_company_settings_update on public.lease_company_settings;
create policy lease_company_settings_update on public.lease_company_settings for update to authenticated
  using (public.is_admin() or (public.is_lease_admin() and id = (select auth.uid())))
  with check (public.is_admin() or (public.is_lease_admin() and id = (select auth.uid())));

drop policy if exists lease_company_settings_delete on public.lease_company_settings;
create policy lease_company_settings_delete on public.lease_company_settings for delete to authenticated using (
  public.is_admin()
);

grant select, insert, update, delete on public.lease_company_settings to authenticated;
revoke all on public.lease_company_settings from anon;

-- ---- fleet_61_lease_op_maintenance (also in supabase/fleet_61_lease_op_maintenance.sql) ----
-- fleet_61_lease_op_maintenance
-- Allows a lease admin to manage work orders and work order costs on his own units (never Anarchy's).
-- Strictly additive; no DROP or DELETE statements.

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'work_orders' and policyname = 'work_orders_lease_insert') then
    create policy work_orders_lease_insert on public.work_orders for insert to authenticated
      with check (public.is_lease_admin() and public.lease_unit(unit_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'work_orders' and policyname = 'work_orders_lease_update') then
    create policy work_orders_lease_update on public.work_orders for update to authenticated
      using (public.is_lease_admin() and public.lease_unit(unit_id))
      with check (public.is_lease_admin() and public.lease_unit(unit_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'work_order_costs' and policyname = 'work_order_costs_lease_select') then
    create policy work_order_costs_lease_select on public.work_order_costs for select to authenticated
      using (public.is_lease_admin() and exists (select 1 from public.work_orders w where w.id = work_order_costs.id and public.lease_unit(w.unit_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'work_order_costs' and policyname = 'work_order_costs_lease_insert') then
    create policy work_order_costs_lease_insert on public.work_order_costs for insert to authenticated
      with check (public.is_lease_admin() and exists (select 1 from public.work_orders w where w.id = work_order_costs.id and public.lease_unit(w.unit_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'work_order_costs' and policyname = 'work_order_costs_lease_update') then
    create policy work_order_costs_lease_update on public.work_order_costs for update to authenticated
      using (public.is_lease_admin() and exists (select 1 from public.work_orders w where w.id = work_order_costs.id and public.lease_unit(w.unit_id)))
      with check (public.is_lease_admin() and exists (select 1 from public.work_orders w where w.id = work_order_costs.id and public.lease_unit(w.unit_id)));
  end if;
end $$;

-- ---- fleet_62_legislation (also in supabase/fleet_62_legislation.sql) ----
-- Safety library: legislation links. Seed rows live in fleet_62_legislation_seed.sql and are not applied here.

alter table public.documents add column if not exists jurisdiction text;

alter table public.documents drop constraint if exists documents_category_check;
alter table public.documents add constraint documents_category_check
  check (category in ('policy', 'procedure', 'sds', 'form', 'other', 'legislation'));

alter table public.documents drop constraint if exists documents_jurisdiction_check;
alter table public.documents add constraint documents_jurisdiction_check
  check (jurisdiction is null or jurisdiction in ('canada', 'alberta', 'bc'));

-- ---- fleet_63_driver_pay_reimbursements (also in supabase/fleet_63_driver_pay_reimbursements.sql) ----
-- fleet_63_driver_pay_reimbursements
-- SAMPLE: drivers can read their own fuel-card deductions and open their own pay statement.
-- Reimbursements: a driver submits a receipt (photo or PDF). Admin approves or rejects.
-- Approved amounts are added to that driver's pay statement for the pay period.
-- Approved by Chad (Dec 30, 2026) to go live.
-- Safe to run twice.

-- Drivers may SELECT only their own deduction rows. Insert / update / delete stay admin-only.
drop policy if exists driver_pay_deductions_own_select on public.driver_pay_deductions;
create policy driver_pay_deductions_own_select on public.driver_pay_deductions
  for select to authenticated
  using (public.is_member() and driver_id = (select auth.uid()));

create table if not exists public.driver_pay_reimbursements (
  id               uuid primary key default gen_random_uuid(),
  driver_id        uuid not null references public.profiles (id) on delete cascade,
  receipt_date     date not null,
  pay_period_start date not null,
  description      text not null,
  amount           numeric(12,2) not null,
  receipt_path     text,
  status           text not null default 'pending',
  reviewed_by      uuid references public.profiles (id),
  reviewed_at      timestamptz,
  created_by       uuid references public.profiles (id) default auth.uid(),
  deleted          boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  synced_at        timestamptz not null default now(),
  constraint driver_pay_reimbursements_period_ck check (extract(day from pay_period_start) in (1, 16)),
  constraint driver_pay_reimbursements_amount_ck check (amount > 0),
  constraint driver_pay_reimbursements_status_ck check (status in ('pending', 'approved', 'rejected')),
  constraint driver_pay_reimbursements_desc_ck check (length(trim(description)) > 0)
);
create index if not exists driver_pay_reimbursements_driver_idx on public.driver_pay_reimbursements (driver_id, pay_period_start);
create index if not exists driver_pay_reimbursements_synced_idx on public.driver_pay_reimbursements (synced_at);

create or replace function public.driver_pay_reimbursement_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if not public.is_admin() then
      raise exception 'only an admin can delete a reimbursement';
    end if;
    return old;
  end if;
  if new.pay_period_start is null and new.receipt_date is not null then
    new.pay_period_start := case when extract(day from new.receipt_date) <= 15
      then date_trunc('month', new.receipt_date)::date
      else (date_trunc('month', new.receipt_date) + interval '15 days')::date end;
  end if;
  if not public.is_admin() then
    if tg_op = 'UPDATE' then
      raise exception 'only an admin can change a reimbursement';
    end if;
    if new.driver_id is distinct from (select auth.uid()) then
      raise exception 'drivers can only add their own reimbursements';
    end if;
    new.status := 'pending';
    new.reviewed_by := null;
    new.reviewed_at := null;
    new.created_by := (select auth.uid());
  end if;
  if new.receipt_path is not null and new.receipt_path <> ''
     and new.receipt_path not like ('reimbursements/' || new.driver_id::text || '/%') then
    raise exception 'receipt path must be reimbursements/<driver id>/…';
  end if;
  return new;
end $$;

drop trigger if exists driver_pay_reimbursement_guard on public.driver_pay_reimbursements;
create trigger driver_pay_reimbursement_guard
  before insert or update or delete on public.driver_pay_reimbursements
  for each row execute function public.driver_pay_reimbursement_guard();

drop trigger if exists fleet_stamp on public.driver_pay_reimbursements;
create trigger fleet_stamp before insert or update on public.driver_pay_reimbursements
  for each row execute function public.fleet_stamp();

alter table public.driver_pay_reimbursements enable row level security;
alter table public.driver_pay_reimbursements force row level security;

drop policy if exists driver_pay_reimbursements_admin_all on public.driver_pay_reimbursements;
create policy driver_pay_reimbursements_admin_all on public.driver_pay_reimbursements
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists driver_pay_reimbursements_own_select on public.driver_pay_reimbursements;
create policy driver_pay_reimbursements_own_select on public.driver_pay_reimbursements
  for select to authenticated
  using (public.is_member() and driver_id = (select auth.uid()));

drop policy if exists driver_pay_reimbursements_own_insert on public.driver_pay_reimbursements;
create policy driver_pay_reimbursements_own_insert on public.driver_pay_reimbursements
  for insert to authenticated
  with check (public.is_member() and driver_id = (select auth.uid()) and status = 'pending');

revoke all on public.driver_pay_reimbursements from anon, public;
grant select, insert, update, delete on public.driver_pay_reimbursements to authenticated;

-- Receipts: safety-files/reimbursements/<driver id>/...  that driver and admins only.
drop policy if exists safety_files_insert on storage.objects;
create policy safety_files_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'safety-files' and (public.is_admin() or (public.is_member() and (
    split_part(name, '/', 1) = 'meetings' or
    (split_part(name, '/', 1) in ('incidents', 'tickets', 'flha', 'sig', 'wallet-cards', 'loads', 'reimbursements')
      and split_part(name, '/', 2) = (select auth.uid())::text)))));

-- ---- fleet_64_driver_ticket_pay_base (also in supabase/fleet_64_driver_ticket_pay_base.sql) ----
-- Own-pay view also carries pay_base / cube / hourly / wait / chain from my_ticket_pay (nulled when rates are hidden).
-- No client rates, no FSC. Own-driver-only behaviour unchanged.

create or replace view public.driver_ticket_pay
  with (security_barrier = true) as
select
  p.ticket_id                 as id,
  auth.uid()                  as driver_id,
  p.ticket_date,
  p.driver_pay,
  p.pay_percent,
  p.matched,
  false                       as deleted,
  now()                       as created_at,
  now()                       as updated_at,
  now()                       as synced_at,
  p.pay_base,
  p.line_haul                 as cube,
  p.hourly,
  p.wait,
  p.chain
from (
  select distinct to_char(t.ticket_date, 'YYYY-MM') as ym
  from public.load_tickets t
  where t.driver_id = auth.uid() and not t.deleted and t.source = 'app'
) m
cross join lateral public.my_ticket_pay(m.ym) p
union all
select
  h.ticket_id,
  auth.uid(),
  h.ticket_date,
  h.driver_pay,
  h.pay_percent,
  h.matched,
  false,
  now(),
  now(),
  now(),
  null::numeric,
  null::numeric,
  null::numeric,
  null::numeric,
  null::numeric
from public.my_imported_ticket_pay() h;

revoke all on public.driver_ticket_pay from anon, public, authenticated;
grant select on public.driver_ticket_pay to authenticated;


-- ---- fleet_66_pay_basis_hourly_lanes (also in supabase/fleet_66_pay_basis_hourly_lanes.sql) ----
-- NOT APPLIED live. Pay respects basis; hourly tickets fall back to axle/card; lanes dated; no lane FSC.

-- fleet_66_pay_basis_hourly_lanes
-- NOT APPLIED to the live database. Do not run this on live until Chad approves.
--
-- Driver pay bugs:
--   1. An m³ lane (basis 'm3') with hours on the ticket added hours × card.rate_hour on top of cube.
--      Respect basis: m3 never adds hourly, hourly never adds cube.
--   2. Hourly tickets with no lane only priced from load_ticket_rates override/approved basis 'hourly'.
--      Fall back to the axle row / dated customer card, and treat basis 'both' with a null rate_m3 as hourly.
--   3. (app) period pay is rounded once from the period pay base.
--   4. Lane match ignored effective_date vs ticket date. There is no lane-level FSC.
--
-- Pay base is line-haul + wait + chain-up. FSC and other_charges stay out. Stored approved/override
-- rates on the ticket win; otherwise the same live match the office uses (lane, axle, dated card).
-- Drivers still never receive FSC or client m³ rates. Safe to run twice.

-- Lane match: skip a lane whose effective_date is after the ticket date (blank date = from the start).
-- Keep the original 4-argument signatures so schema.sql can be re-applied. Dated lookup is a new name.
drop function if exists public.match_line_haul_lane(text, text, text, integer, date);
drop function if exists public.match_line_haul_lane_core(text, text, text, integer, date);

create or replace function public.match_line_haul_lane_core_on(
  p_customer text,
  p_from text,
  p_to text,
  p_axles integer,
  p_date date
) returns table (
  id uuid,
  customer text,
  from_location text,
  to_location text,
  axles integer,
  rate_m3 numeric,
  rate_hour numeric
)
language sql
stable
security definer
set search_path = public
as $$
  with ranked as (
    select
      l.id, l.customer, l.from_location, l.to_location, l.axles, l.rate_m3, l.rate_hour,
      case
        when coalesce(btrim(l.from_location), '') = '' then 'any'
        when coalesce(btrim(p_from), '') = '' then 'no'
        when public.rate_loc_match(l.from_location, p_from) then 'yes'
        else 'no'
      end as fm,
      case
        when coalesce(btrim(l.to_location), '') = '' then 'any'
        when coalesce(btrim(p_to), '') = '' then 'no'
        when public.rate_loc_match(l.to_location, p_to) then 'yes'
        else 'no'
      end as tm,
      case when l.axles is not null and p_axles is not null and l.axles = p_axles then 1 else 0 end as axle_hit,
      l.effective_date, l.created_at
    from public.lane_rates l
    where not l.deleted
      and public.rate_customer_key(l.customer) = public.rate_customer_key(p_customer)
      and (l.rate_m3 is not null or l.rate_hour is not null)
      and (l.effective_date is null or l.effective_date <= coalesce(p_date, current_date))
      and (
        (p_axles is not null and l.axles is not null and l.axles = p_axles)
        or (l.axles is null)
      )
  ), scored as (
    select *,
      case
        when fm = 'no' or tm = 'no' then 0
        when fm = 'yes' and tm = 'yes' then 3
        when fm = 'yes' or tm = 'yes' then 2
        else 1
      end as score
    from ranked
  )
  select s.id, s.customer, s.from_location, s.to_location, s.axles, s.rate_m3, s.rate_hour
  from scored s
  where s.score > 0
  order by s.axle_hit desc, s.score desc, s.effective_date desc nulls last, s.created_at desc nulls last
  limit 1;
$$;

create or replace function public.match_line_haul_lane_core(
  p_customer text,
  p_from text,
  p_to text,
  p_axles integer
) returns table (
  id uuid,
  customer text,
  from_location text,
  to_location text,
  axles integer,
  rate_m3 numeric,
  rate_hour numeric
)
language sql
stable
security definer
set search_path = public
as $$
  select * from public.match_line_haul_lane_core_on(p_customer, p_from, p_to, p_axles, current_date);
$$;

create or replace function public.match_line_haul_lane(
  p_customer text,
  p_from text,
  p_to text,
  p_axles integer
) returns table (
  id uuid,
  customer text,
  from_location text,
  to_location text,
  axles integer,
  rate_m3 numeric,
  rate_hour numeric
)
language sql
stable
security definer
set search_path = public
as $$
  select c.id, c.customer, c.from_location, c.to_location, c.axles, c.rate_m3, c.rate_hour
  from public.match_line_haul_lane_core(p_customer, p_from, p_to, p_axles) c
  where public.can_see_rates();
$$;

revoke all on function public.match_line_haul_lane_core_on(text, text, text, integer, date) from public, anon, authenticated;
revoke all on function public.match_line_haul_lane_core(text, text, text, integer) from public, anon, authenticated;
revoke all on function public.match_line_haul_lane(text, text, text, integer) from public, anon;
grant execute on function public.match_line_haul_lane(text, text, text, integer) to authenticated;

-- preview: m³ lanes do not add hourly; hourly lanes do not add cube
create or replace function public.preview_line_haul(
  p_customer text,
  p_from text,
  p_to text,
  p_axles integer,
  p_volume numeric,
  p_hours numeric default null,
  p_wait_hours numeric default null,
  p_chain_ups numeric default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  lane record;
  lane_basis text;
  card record;
  cube numeric := 0;
  hour_rate numeric;
  wait_rate numeric;
  chain_rate numeric;
  hourly numeric := null;
  wait_amt numeric := null;
  chain_amt numeric := null;
  base numeric := 0;
  out jsonb;
  cube_ok boolean := false;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not public.can_see_rates() then
    return jsonb_build_object('matched', false);
  end if;
  select * into lane from public.match_line_haul_lane(p_customer, p_from, p_to, p_axles);
  if not found then
    return jsonb_build_object('matched', false);
  end if;
  select l.basis into lane_basis from public.lane_rates l where l.id = lane.id;
  lane_basis := coalesce(lane_basis, 'both');
  select * into card from public.driver_pay_card_rates(p_customer);
  if lane_basis <> 'hourly' and lane.rate_m3 is not null and p_volume is not null and p_volume > 0 then
    cube := round(lane.rate_m3 * p_volume, 2);
    cube_ok := true;
    base := cube;
  end if;
  hour_rate := case when lane_basis = 'm3' then null else coalesce(lane.rate_hour, card.rate_hour) end;
  wait_rate := card.rate_wait;
  chain_rate := card.chainup_charge;
  if hour_rate is not null and p_hours is not null and p_hours > 0 then
    hourly := round(hour_rate * p_hours, 2);
    base := base + hourly;
  else
    hour_rate := null;
  end if;
  if not cube_ok and hourly is null then
    return jsonb_build_object('matched', false);
  end if;
  if wait_rate is not null and p_wait_hours is not null and p_wait_hours > 0 then
    wait_amt := round(wait_rate * p_wait_hours, 2);
    base := base + wait_amt;
  else
    wait_rate := null;
  end if;
  if chain_rate is not null and p_chain_ups is not null and p_chain_ups > 0 then
    chain_amt := round(chain_rate * p_chain_ups, 2);
    base := base + chain_amt;
  else
    chain_rate := null;
  end if;
  out := jsonb_build_object(
    'matched', true,
    'rate_m3', case when cube_ok then lane.rate_m3 end,
    'volume_m3', p_volume,
    'line_haul', case when cube_ok then cube end,
    'pay_base', base,
    'from_location', lane.from_location,
    'to_location', lane.to_location,
    'customer', lane.customer
  );
  if hourly is not null then
    out := out || jsonb_build_object('hours', p_hours, 'rate_hour', hour_rate, 'hourly', hourly);
  end if;
  if wait_amt is not null then
    out := out || jsonb_build_object('wait_hours', p_wait_hours, 'rate_wait', wait_rate, 'wait', wait_amt);
  end if;
  if chain_amt is not null then
    out := out || jsonb_build_object('chain_ups', p_chain_ups, 'chainup_charge', chain_rate, 'chain', chain_amt);
  end if;
  return out;
end;
$$;

create or replace function public.my_ticket_pay(
  p_month text default null,
  p_driver_id uuid default null
) returns table (
  ticket_id uuid,
  ticket_date date,
  ticket_number text,
  customer text,
  from_location text,
  to_location text,
  volume_m3 numeric,
  rate_m3 numeric,
  line_haul numeric,
  hours numeric,
  rate_hour numeric,
  hourly numeric,
  wait_hours numeric,
  rate_wait numeric,
  wait numeric,
  chain_ups numeric,
  chainup_charge numeric,
  chain numeric,
  pay_base numeric,
  pay_percent numeric,
  driver_pay numeric,
  matched boolean,
  pay_type text,
  hourly_wage numeric,
  paid_hours numeric
) language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  target uuid;
  ym text;
  start_d date;
  end_d date;
  pct numeric;
  ptype text := 'percent';
  wage numeric;
  rates_ok boolean;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  target := uid;
  if p_driver_id is not null then
    if p_driver_id is distinct from uid and not public.is_admin() then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    target := p_driver_id;
  end if;
  if p_month is null or btrim(p_month) = '' then
    ym := to_char(timezone('America/Edmonton', now()), 'YYYY-MM');
  else
    ym := p_month;
  end if;
  if ym !~ '^\d{4}-\d{2}$' then
    raise exception 'month must be YYYY-MM';
  end if;
  start_d := (ym || '-01')::date;
  end_d := (start_d + interval '1 month')::date;
  rates_ok := public.can_see_rates();
  select s.pay_percent into pct
    from public.driver_pay_settings s
    where s.driver_id = target and not s.deleted;
  select a.pay_type, a.hourly_wage into ptype, wage
    from public.driver_pay_access a
    where a.driver_id = target and not a.deleted;
  ptype := coalesce(ptype, 'percent');
  if ptype = 'hourly' then pct := null; end if;
  return query
  with tickets as (
    select t.*
    from public.load_tickets t
    where t.driver_id = target
      and not t.deleted
      and t.source = 'app'
      and not public.ticket_on_separate_unit(t.unit_id, t.driver_id)
      and t.ticket_date >= start_d
      and t.ticket_date < end_d
  ), priced as (
    select
      t.id,
      t.ticket_date,
      t.ticket_number,
      t.customer,
      t.from_location,
      t.to_location,
      t.volume_m3,
      t.hours,
      t.wait_hours,
      t.chain_ups,
      coalesce(
        case when r.id is not null and r.source in ('override', 'approved', 'imported') then r.basis end,
        ml.basis, ax.basis, card.basis, 'both'
      ) as basis,
      case
        when coalesce(
          case when r.id is not null and r.source in ('override', 'approved', 'imported') then r.basis end,
          ml.basis, ax.basis, card.basis, 'both'
        ) = 'hourly' then null
        when r.id is not null and r.source in ('override', 'approved', 'imported') then r.rate_m3
        else coalesce(m.rate_m3, ax.rate_m3, case when card.id is not null then card.rate_m3 end)
      end as rate_m3,
      case
        when t.hours is null or t.hours <= 0 then null
        when coalesce(
          case when r.id is not null and r.source in ('override', 'approved', 'imported') then r.basis end,
          ml.basis, ax.basis, card.basis, 'both'
        ) = 'm3' then null
        when r.id is not null and r.source in ('override', 'approved', 'imported') then r.rate_hour
        else coalesce(m.rate_hour, ax.rate_hour, c.rate_hour)
      end as rate_hour,
      case
        when t.wait_hours is not null and t.wait_hours > 0
          then coalesce(
            case when r.id is not null and r.source in ('override', 'approved', 'imported') then r.rate_wait end,
            c.rate_wait)
      end as rate_wait,
      case
        when t.chain_ups is not null and t.chain_ups > 0
          then coalesce(
            case when r.id is not null and r.source in ('override', 'approved', 'imported') then r.chainup_charge end,
            c.chainup_charge)
      end as chainup_charge
    from tickets t
    left join public.load_ticket_rates r
      on r.id = t.id and not r.deleted
    left join lateral public.match_line_haul_lane_core_on(t.customer, t.from_location, t.to_location, t.axles, t.ticket_date) m on true
    left join public.lane_rates ml on ml.id = m.id
    left join lateral (
      select a.*
      from public.customer_axle_rates a
      where not a.deleted
        and public.rate_customer_key(a.customer) = public.rate_customer_key(t.customer)
        and t.axles is not null and a.axles = t.axles
      limit 1
    ) ax on true
    left join lateral public.driver_pay_card_rates_on(t.customer, t.ticket_date) c on true
    left join lateral public.customer_card_on(t.customer, t.ticket_date) card on true
  ), flagged as (
    select p.*,
      (p.basis <> 'hourly' and p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0) as cube_ok,
      (p.basis <> 'm3' and p.rate_hour is not null and p.hours is not null and p.hours > 0) as hourly_ok
    from priced p
  )
  select
    p.id,
    p.ticket_date,
    p.ticket_number,
    p.customer,
    p.from_location,
    p.to_location,
    p.volume_m3,
    case when rates_ok then p.rate_m3 end,
    case when rates_ok and p.cube_ok
         then round(p.rate_m3 * p.volume_m3, 2) end,
    case when p.hourly_ok then p.hours end,
    case when rates_ok and p.hourly_ok then p.rate_hour end,
    case when rates_ok and p.hourly_ok then round(p.rate_hour * p.hours, 2) end,
    case when p.rate_wait is not null then p.wait_hours end,
    case when rates_ok then p.rate_wait end,
    case when rates_ok and p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end,
    case when p.chainup_charge is not null then p.chain_ups::numeric end,
    case when rates_ok then p.chainup_charge end,
    case when rates_ok and p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end,
    case when not rates_ok then null
    when p.cube_ok or p.hourly_ok then
      coalesce(case when p.cube_ok then round(p.rate_m3 * p.volume_m3, 2) end, 0)
      + coalesce(case when p.hourly_ok then round(p.rate_hour * p.hours, 2) end, 0)
      + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
      + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
    end,
    pct,
    case when ptype = 'hourly' then
      case when wage is not null then round((coalesce(p.hours, 0) + coalesce(p.wait_hours, 0)) * wage, 2) end
    when (p.cube_ok or p.hourly_ok) and pct is not null then
      round((
        coalesce(case when p.cube_ok then round(p.rate_m3 * p.volume_m3, 2) end, 0)
        + coalesce(case when p.hourly_ok then round(p.rate_hour * p.hours, 2) end, 0)
        + coalesce(case when p.rate_wait is not null then round(p.rate_wait * p.wait_hours, 2) end, 0)
        + coalesce(case when p.chainup_charge is not null then round(p.chainup_charge * p.chain_ups, 2) end, 0)
      ) * pct / 100.0, 2)
    end,
    (p.cube_ok or p.hourly_ok),
    ptype,
    case when ptype = 'hourly' then wage end,
    case when ptype = 'hourly' then round(coalesce(p.hours, 0) + coalesce(p.wait_hours, 0), 2) end
  from flagged p
  order by p.ticket_date, p.ticket_number, p.id;
end;
$$;
revoke all on function public.my_ticket_pay(text, uuid) from public, anon;
grant execute on function public.my_ticket_pay(text, uuid) to authenticated;

-- ---- fleet_68_engine_hours (also in supabase/fleet_68_engine_hours.sql) ----
-- NOT APPLIED live. Optional engine hours on units, logs, work orders, and schedules.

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

-- ---- fleet_69_fiesel_wo_numbers (also in supabase/fleet_69_fiesel_wo_numbers.sql) ----
-- NOT APPLIED live. Fiesel FG sequence from 1; Anarchy closes the gaps Fiesel left.

-- fleet_69_fiesel_wo_numbers
-- NOT APPLIED to the live database. Do not run this on live until Chad approves.
--
-- Fiesel Group work orders (units with owner_id set or report_separately) get
-- their own sequence with prefix FG, starting at 1 in date order.
-- Live sample (do not query live): C855 WO 64 (2026-12-19) -> FG-0001,
-- C855 WO 73 (2026-12-30) -> FG-0002.
--
-- Anarchy keeps prefix WO and closes the gaps Fiesel left in the shared
-- sequence: 65..72 become 64..71, Streamline WO 74 becomes 72. Anarchy's
-- next number is then 73.
--
-- History text, defect repair notes, and PDF path references
-- (logs/<log id>/invoice-WO-####.pdf) are rewritten to the new numbers.
-- This migration does not touch storage.objects or live storage. Regenerate
-- the PDF files with scripts/renumber-wo-pdfs.js (dry-run by default; refuses
-- the live project). Old PDF files may be left unreferenced.
-- Safe to run twice. Preview with supabase/fleet_69_wo_renumber_dry_run.sql.

alter table public.work_orders add column if not exists wo_prefix text not null default 'WO';

-- The guard freezes wo_number on update, so it is off while existing rows move.
alter table public.work_orders disable trigger work_order_guard;

do $$
declare
  r record;
  old_label text;
  new_label text;
  old_file text;
  new_file text;
  pending boolean;
begin
  -- Only remap while Fiesel rows still sit on the shared WO sequence.
  select exists (
    select 1
      from public.work_orders w
      join public.units u on u.id = w.unit_id
     where (u.owner_id is not null or u.report_separately)
       and coalesce(w.wo_prefix, 'WO') = 'WO'
  ) into pending;

  if pending then
    drop table if exists wo_renumber_map;
    create temp table wo_renumber_map (
      id uuid primary key,
      company text not null,
      old_number integer,
      old_prefix text,
      new_number integer not null,
      new_prefix text not null
    );

    insert into wo_renumber_map (id, company, old_number, old_prefix, new_number, new_prefix)
    select w.id, 'fiesel', w.wo_number, coalesce(w.wo_prefix, 'WO'),
           row_number() over (
             partition by coalesce(u.owner_id::text, 'separate')
             order by w.opened_on, w.created_at, w.wo_number, w.id
           ),
           'FG'
      from public.work_orders w
      join public.units u on u.id = w.unit_id
     where u.owner_id is not null or u.report_separately;

    insert into wo_renumber_map (id, company, old_number, old_prefix, new_number, new_prefix)
    select w.id, 'anarchy', w.wo_number, coalesce(w.wo_prefix, 'WO'),
           w.wo_number - (
             select count(*)::int
               from public.work_orders f
               join public.units fu on fu.id = f.unit_id
              where (fu.owner_id is not null or fu.report_separately)
                and coalesce(f.wo_prefix, 'WO') = 'WO'
                and f.wo_number < w.wo_number
           ),
           'WO'
      from public.work_orders w
      join public.units u on u.id = w.unit_id
     where u.owner_id is null
       and not coalesce(u.report_separately, false);

    for r in
      select * from wo_renumber_map
       order by case when company = 'fiesel' then 0 else 1 end, old_number, id
    loop
      old_label := r.old_prefix || '-' || lpad(coalesce(r.old_number, 0)::text, 4, '0');
      new_label := r.new_prefix || '-' || lpad(r.new_number::text, 4, '0');
      old_file := 'invoice-' || old_label;
      new_file := 'invoice-' || new_label;

      if old_label is distinct from new_label then
        update public.work_orders w set
          file_paths = (
            select coalesce(array_agg(replace(p, old_file, new_file) order by ord), '{}')
              from unnest(w.file_paths) with ordinality as t(p, ord)
          ),
          updated_at = greatest(now(), w.updated_at)
        where w.id = r.id;

        update public.maintenance_logs l set
          work_done = replace(l.work_done, old_label, new_label),
          file_paths = (
            select coalesce(array_agg(replace(p, old_file, new_file) order by ord), '{}')
              from unnest(l.file_paths) with ordinality as t(p, ord)
          ),
          updated_at = greatest(now(), l.updated_at)
        where l.unit_id = (select unit_id from public.work_orders where id = r.id)
          and (l.work_done like '%' || old_label || '%'
               or exists (select 1 from unnest(l.file_paths) p where p like '%' || old_file || '%')
               or l.id = (select log_id from public.work_orders where id = r.id));

        if to_regclass('public.maintenance_log_full_text') is not null then
          update public.maintenance_log_full_text f set
            full_text = replace(f.full_text, old_label, new_label),
            updated_at = greatest(now(), f.updated_at)
          where f.full_text like '%' || old_label || '%'
            and f.id in (select log_id from public.work_orders where id = r.id and log_id is not null);
        end if;

        if to_regclass('public.defects') is not null then
          update public.defects d set
            repair_note = replace(d.repair_note, old_label, new_label),
            updated_at = greatest(now(), d.updated_at)
          where d.repair_note like '%' || old_label || '%'
            and d.unit_id = (select unit_id from public.work_orders where id = r.id);
        end if;
      end if;

      update public.work_orders
         set wo_number = r.new_number,
             wo_prefix = r.new_prefix,
             updated_at = greatest(now(), updated_at)
       where id = r.id
         and (wo_number is distinct from r.new_number or coalesce(wo_prefix, 'WO') is distinct from r.new_prefix);
    end loop;
    drop table if exists wo_renumber_map;
  end if;
end $$;

alter table public.work_orders enable trigger work_order_guard;

create or replace function public.work_order_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  owner uuid;
  sep boolean;
  fiesel boolean;
  pref text;
  taken boolean;
begin
  if tg_op = 'INSERT' then
    select u.owner_id, coalesce(u.report_separately, false)
      into owner, sep
      from public.units u where u.id = new.unit_id;
    fiesel := owner is not null or sep;
    pref := case when fiesel then 'FG' else 'WO' end;
    new.wo_prefix := pref;
    perform pg_advisory_xact_lock(hashtext('work_orders.wo_number.' || pref || '.' || coalesce(owner::text, case when sep then 'separate' else 'anarchy' end)));

    if fiesel then
      -- Fiesel / lease series: next number in this owner's series (1 if none yet).
      select coalesce(max(w.wo_number), 0) + 1 into new.wo_number
        from public.work_orders w
        join public.units u on u.id = w.unit_id
       where (u.owner_id is not null or u.report_separately)
         and coalesce(u.owner_id::text, 'separate') = coalesce(owner::text, 'separate');
    else
      if new.wo_number is null then
        taken := true;
      else
        select exists (
          select 1 from public.work_orders w
          join public.units u on u.id = w.unit_id
          where w.wo_number = new.wo_number
            and u.owner_id is null
            and not coalesce(u.report_separately, false)
            and coalesce(w.wo_prefix, 'WO') = 'WO'
        ) into taken;
      end if;
      if taken then
        select coalesce(max(w.wo_number), 0) + 1 into new.wo_number
          from public.work_orders w
          join public.units u on u.id = w.unit_id
         where u.owner_id is null
           and not coalesce(u.report_separately, false)
           and coalesce(w.wo_prefix, 'WO') = 'WO';
      end if;
    end if;

    if (select auth.uid()) is not null then new.created_by := auth.uid(); end if;
    return new;
  end if;
  -- update: the number, prefix, who opened it and the unit never change
  new.wo_number := old.wo_number;
  new.wo_prefix := old.wo_prefix;
  new.created_by := old.created_by;
  new.created_by_name := old.created_by_name;
  new.unit_id := old.unit_id;
  new.created_at := old.created_at;
  return new;
end $$;
revoke execute on function public.work_order_guard() from public, anon, authenticated;

-- ---- fleet_67_pay_billing_discrepancies (also in supabase/fleet_67_pay_billing_discrepancies.sql) ----
-- Admin-only pending billing adjustments. Drivers never read this table.

-- fleet_67_pay_billing_discrepancies
-- v118. Approved by Chad (Dec 30, 2026) to go live.
-- Name does not collide with fleet_65 (shop inventory) or fleet_66 (pay basis).
--
-- When a client's approved billing comes in lower than the pay base a ticket was paid out on,
-- the office records that approved amount here. The app then shows a pending billing adjustment
-- on the admin driver pay page only. It is not a deduction until an admin approves it.
-- Drivers never read this table (no client billing, no FSC, no client rates).
-- Safe to run twice.

create table if not exists public.pay_billing_discrepancies (
  id                 uuid primary key default gen_random_uuid(),
  driver_id          uuid not null references public.profiles (id) on delete cascade,
  ticket_id          uuid not null references public.load_tickets (id) on delete cascade,
  pay_period_start   date not null,
  paid_base          numeric(12,2) not null,   -- ticket pay base the driver was paid on (pre-FSC)
  approved_billing   numeric(12,2) not null,   -- client's approved billing for that ticket (pre-FSC)
  deduct_amount      numeric(12,2) not null,   -- driver pay subject to approval
  status             text not null default 'pending',
  deduction_id       uuid references public.driver_pay_deductions (id) on delete set null,
  note               text,
  created_by         uuid references public.profiles (id) default auth.uid(),
  reviewed_by        uuid references public.profiles (id),
  reviewed_at        timestamptz,
  deleted            boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  synced_at          timestamptz not null default now(),
  constraint pay_billing_discrepancies_period_ck check (extract(day from pay_period_start) in (1, 16)),
  constraint pay_billing_discrepancies_status_ck check (status in ('pending', 'approved')),
  constraint pay_billing_discrepancies_paid_ck check (paid_base >= 0),
  constraint pay_billing_discrepancies_approved_ck check (approved_billing >= 0),
  constraint pay_billing_discrepancies_deduct_ck check (deduct_amount > 0),
  constraint pay_billing_discrepancies_lower_ck check (approved_billing < paid_base)
);
create index if not exists pay_billing_discrepancies_driver_idx on public.pay_billing_discrepancies (driver_id, pay_period_start);
create index if not exists pay_billing_discrepancies_ticket_idx on public.pay_billing_discrepancies (ticket_id);
create index if not exists pay_billing_discrepancies_synced_idx on public.pay_billing_discrepancies (synced_at);
create unique index if not exists pay_billing_discrepancies_ticket_live_uidx
  on public.pay_billing_discrepancies (ticket_id) where deleted = false;

drop trigger if exists fleet_stamp on public.pay_billing_discrepancies;
create trigger fleet_stamp before insert or update on public.pay_billing_discrepancies
  for each row execute function public.fleet_stamp();

alter table public.pay_billing_discrepancies enable row level security;
alter table public.pay_billing_discrepancies force row level security;
drop policy if exists pay_billing_discrepancies_admin_all on public.pay_billing_discrepancies;
create policy pay_billing_discrepancies_admin_all on public.pay_billing_discrepancies
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.pay_billing_discrepancies from anon, public;
grant select, insert, update, delete on public.pay_billing_discrepancies to authenticated;
-- ---- fleet_65_shop_inventory (also in supabase/fleet_65_shop_inventory.sql) ----
-- fleet_65_shop_inventory
-- admin-only shop inventory for parts and serviced items bought but not tied to a unit yet.
-- Shop inventory never goes on a work order until it is actually used on a job.
-- Approved by Chad (Dec 30, 2026) to go live.
-- Safe to run twice.
--
-- ONLY ADDS two tables (nothing existing changes):
--   1. public.shop_inventory         item, part number, serial, qty, supplier, invoice, dates,
--                                    location / notes (free text, no prices), status, receipt paths.
--   2. public.shop_inventory_costs   unit_cost, gst, extra_fees, total. Admin-only, same pattern as
--                                    work_order_costs. Drivers never read this table.
-- RLS: company admin only (public.is_admin()). Drivers and lease admins see nothing.
-- Receipts: safety-files inventory/<id>/...  Existing safety-files policies already let only
-- admins read or write a folder that is not docs/, meetings/, or the caller's own uid, so no
-- new storage policy is required.

-- ---------------------------------------------------------------------
-- 1. shop_inventory (admin only; no dollar amounts)
-- ---------------------------------------------------------------------
create table if not exists public.shop_inventory (
  id                     uuid primary key default gen_random_uuid(),
  item                   text not null,
  part_number            text,
  serial                 text,
  qty                    numeric(12, 2) not null default 1,
  supplier               text,
  invoice_number         text,
  purchase_date          date,
  location               text,                                                      -- free text, no prices
  notes                  text,                                                      -- free text, no prices
  status                 text not null default 'in_stock',
  used_on_work_order_id  uuid references public.work_orders (id) on delete set null,
  file_paths             text[] not null default '{}',                              -- receipts: safety-files inventory/<id>/...
  created_by             uuid default auth.uid() references public.profiles (id) on delete set null,
  deleted                boolean not null default false,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  synced_at              timestamptz not null default now()
);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'shop_inventory_status_chk') then
    alter table public.shop_inventory add constraint shop_inventory_status_chk
      check (status in ('in_stock', 'used', 'returned'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'shop_inventory_item_chk') then
    alter table public.shop_inventory add constraint shop_inventory_item_chk
      check (length(trim(item)) > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'shop_inventory_qty_chk') then
    alter table public.shop_inventory add constraint shop_inventory_qty_chk
      check (qty > 0);
  end if;
end $$;

create index if not exists shop_inventory_synced_idx on public.shop_inventory (synced_at);
create index if not exists shop_inventory_status_idx on public.shop_inventory (status);
create index if not exists shop_inventory_wo_idx     on public.shop_inventory (used_on_work_order_id);

drop trigger if exists fleet_stamp on public.shop_inventory;
create trigger fleet_stamp before insert or update on public.shop_inventory
  for each row execute function public.fleet_stamp();

create or replace function public.shop_inventory_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if (select auth.uid()) is not null then new.created_by := auth.uid(); end if;
    return new;
  end if;
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  return new;
end $$;
revoke execute on function public.shop_inventory_guard() from public, anon, authenticated;

drop trigger if exists shop_inventory_guard on public.shop_inventory;
create trigger shop_inventory_guard before insert or update on public.shop_inventory
  for each row execute function public.shop_inventory_guard();

alter table public.shop_inventory enable row level security;

drop policy if exists shop_inventory_select on public.shop_inventory;
drop policy if exists shop_inventory_insert on public.shop_inventory;
drop policy if exists shop_inventory_update on public.shop_inventory;
drop policy if exists shop_inventory_delete on public.shop_inventory;
create policy shop_inventory_select on public.shop_inventory for select to authenticated using (public.is_admin());
create policy shop_inventory_insert on public.shop_inventory for insert to authenticated with check (public.is_admin());
create policy shop_inventory_update on public.shop_inventory for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy shop_inventory_delete on public.shop_inventory for delete to authenticated using (public.is_admin());

revoke all on public.shop_inventory from anon, public, authenticated;
grant select, insert, update, delete on public.shop_inventory to authenticated;

-- ---------------------------------------------------------------------
-- 2. shop_inventory_costs (admin only)
-- ---------------------------------------------------------------------
create table if not exists public.shop_inventory_costs (
  id          uuid primary key references public.shop_inventory (id) on delete cascade,
  unit_cost   numeric(12, 2),
  gst         numeric(12, 2),
  extra_fees  numeric(12, 2),
  total       numeric(12, 2),
  deleted     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  synced_at   timestamptz not null default now()
);
create index if not exists shop_inventory_costs_synced_idx on public.shop_inventory_costs (synced_at);

drop trigger if exists fleet_stamp on public.shop_inventory_costs;
create trigger fleet_stamp before insert or update on public.shop_inventory_costs
  for each row execute function public.fleet_stamp();

create or replace function public.sync_shop_inventory_cost_deleted() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.deleted and (tg_op = 'INSERT' or not old.deleted) then
    update public.shop_inventory_costs
       set deleted = true, updated_at = greatest(now(), updated_at)
     where id = new.id and not deleted;
  end if;
  return new;
end $$;

drop trigger if exists sync_shop_inventory_cost_deleted on public.shop_inventory;
create trigger sync_shop_inventory_cost_deleted after insert or update of deleted on public.shop_inventory
  for each row execute function public.sync_shop_inventory_cost_deleted();

alter table public.shop_inventory_costs enable row level security;

drop policy if exists shop_inventory_costs_select on public.shop_inventory_costs;
drop policy if exists shop_inventory_costs_insert on public.shop_inventory_costs;
drop policy if exists shop_inventory_costs_update on public.shop_inventory_costs;
drop policy if exists shop_inventory_costs_delete on public.shop_inventory_costs;
create policy shop_inventory_costs_select on public.shop_inventory_costs for select to authenticated using (public.is_admin());
create policy shop_inventory_costs_insert on public.shop_inventory_costs for insert to authenticated with check (public.is_admin());
create policy shop_inventory_costs_update on public.shop_inventory_costs for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy shop_inventory_costs_delete on public.shop_inventory_costs for delete to authenticated using (public.is_admin());

revoke all on public.shop_inventory_costs from anon, public, authenticated;
grant select, insert, update, delete on public.shop_inventory_costs to authenticated;

-- ---- fleet_70_wo_schedule_edit (also in supabase/fleet_70_wo_schedule_edit.sql) ----
-- NOT APPLIED live. Who last edited a work order or a maintenance schedule.

-- fleet_70_wo_schedule_edit
-- NOT APPLIED to the live database. Do not run this on live until Chad approves.
--
-- Chad: "Can you add an edit button to the completed work orders or service
-- schedule if they need to go in and change hours or add something."
--
-- Records who last edited a work order or a maintenance schedule.
-- updated_at already exists on both tables. No prices. Drivers may see who
-- edited and when. Safe to run twice.

alter table public.work_orders add column if not exists updated_by uuid references public.profiles (id) on delete set null;
alter table public.maintenance_schedules add column if not exists updated_by uuid references public.profiles (id) on delete set null;

-- ---- fleet_71_lease_wo_header (also in supabase/fleet_71_lease_wo_header.sql) ----
-- SAMPLE / NOT APPLIED live. Lease WO / schedule headers use lease_company_settings.
-- Adds company_phone (blank until entered). Members may read branding.

alter table public.lease_company_settings
  add column if not exists company_phone text not null default '';

drop policy if exists lease_company_settings_select on public.lease_company_settings;
create policy lease_company_settings_select on public.lease_company_settings for select to authenticated using (
  public.is_member()
);
