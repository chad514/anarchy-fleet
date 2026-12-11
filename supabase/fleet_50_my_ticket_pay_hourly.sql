-- fleet_50_my_ticket_pay_hourly
-- Fix for bug report 347118c5 (Chad, v72, 2026-12-11 1:11 PM MT, #/my-pay "Still no rate on my lane").
--
-- Hourly tickets whose hourly rate is saved on the ticket itself (load_ticket_rates, basis 'hourly', usually
-- source 'override', lane_id null) are priced by the office (js hourlyBaseFor reads that row for the admin).
-- Drivers cannot read load_ticket_rates (admin-only), and my_ticket_pay only counted a ticket as matched when it had a
-- per-m3 lane rate and a volume, so those hourly tickets showed "no rate" to drivers.
--
-- 1. my_ticket_pay: same body as fleet_46, plus: when a ticket is not a cube load (no per-m3 rate with a volume) and its
--    saved rate row is basis 'hourly' with an hourly rate, and the ticket has hours, the pay base is
--    hours x that hourly rate + wait hours x wait rate + chain-ups x chain-up charge (wait / chain-up from the saved row,
--    else the customer card in effect on the ticket date), exactly like the office formula. No FSC, no cube.
--    % contract: driver pay = pay base x the driver's %. Hourly pay type unchanged (hours + wait hours) x wage.
--    Imported history, units reported separately (C855) and lease-operator rules are unchanged. Same return columns;
--    rate columns are still only returned while the caller may see rates.
-- 2. driver_ticket_pay: the phone's own-pay view now also carries the caller's own pay rows when "Can see rates" is on
--    (and for an admin looking at their own pay), so the phone can show the driver's own pay for those hourly tickets.
--    Columns unchanged: ticket id, own driver id, date, own driver pay, pay %, matched. No rates, no FSC, no load totals.
-- Nothing in load_tickets / load_ticket_rates is changed.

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
