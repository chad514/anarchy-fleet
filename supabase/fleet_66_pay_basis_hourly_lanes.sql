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
