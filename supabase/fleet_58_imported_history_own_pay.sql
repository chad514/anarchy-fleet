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
