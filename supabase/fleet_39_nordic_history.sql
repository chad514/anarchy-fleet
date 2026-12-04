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
