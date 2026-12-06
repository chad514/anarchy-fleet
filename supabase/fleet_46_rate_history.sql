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
