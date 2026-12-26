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
  public.is_admin()
  or (public.is_lease_admin() and id = (select auth.uid()))
  or (public.is_member() and exists (
    select 1 from public.profiles d
     where d.id = (select auth.uid()) and not d.deleted and d.lease_operator_id = lease_company_settings.id
  ))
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
