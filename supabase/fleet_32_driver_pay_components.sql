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
