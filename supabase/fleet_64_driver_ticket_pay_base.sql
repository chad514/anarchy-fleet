-- fleet_64_driver_ticket_pay_base
-- NOT APPLIED to the live database.
--
-- Employee / driver My pay left hourly tickets out of Total. The phone prices cube tickets from lane
-- rates, but hourly tickets whose rate lives on load_ticket_rates (admin-only) fall back to
-- driver_ticket_pay. That view carried own pay only, so month totals added pay and nothing to the
-- pay base. Pay stayed correct; Total, Hourly, Wait, and the pie did not.
--
-- Adds pay_base, cube, hourly, wait, chain to driver_ticket_pay, taken from my_ticket_pay.
-- my_ticket_pay already nulls those amounts when the caller cannot see rates. No client rates,
-- no FSC, no other driver's rows. Own-driver-only RLS / security_barrier behaviour is unchanged.
-- Imported Nordic history rows keep the same extra columns as null (those tickets are not priced here).
-- Safe to run twice.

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
