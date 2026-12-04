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
