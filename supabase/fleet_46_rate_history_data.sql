-- fleet_46_rate_history_data
-- NOT RUN YET. Live data step for the dated rate history (run only after Chad has seen the preview below and says go; fleet_46_rate_history.sql is already applied live).
-- Chad 2026-12-06: rates are "whatever is the latest" billed, "per month". These are the month rates decided that day:
--   Whitecap  hourly $205 (card from 2025-10-01, so $205 covers June-July), $200 from 2026-08-01; wait $155 in July only (2026-07-01), $150 again from 2026-08-01
--   Ovintiv   wait $150 before, $165 from 2026-05-01
--   CNRL      chain-up $0 before, $100 from 2026-09-01
--   Cenovus   hourly $205 from 2026-08-01 (one card; its start date moves from 2026-08-28 to 2026-08-01; no billed load was at $215)
--   Advantage chain-up $150 (card from 2025-12-20, so $150 covers August-September), $100 from 2026-10-01
-- Each live card today already holds the LATEST value (set 2026-12-06 00:46 America/Regina), and that update also moved their start dates
-- to 2026-10-01 (Cenovus 2026-09-01). This step gives each existing card back its original start date and the value billed before the
-- new date, and adds a dated card with the latest value on its start date. Every other field (billing, $/m³, FSC, other charges,
-- source, confidence) is copied from the existing card. The cards are found by id, so the date they hold today does not matter.
-- Approved / invoiced / paid loads keep their locked rates (load_ticket_rates) and are not touched. Loads not approved yet are priced by
-- the card in effect on their ticket date; run the preview query first and list any that change for Chad before running the rest.
-- Safe to run twice (each insert is skipped when that customer already has a card on that date).

-- PREVIEW (read only): open loads dated before a new card's start date, which would move back to the earlier value.
select t.ticket_date, t.ticket_number, t.customer, t.hours, t.wait_hours, t.chain_ups, r.source as rate_source
  from public.load_tickets t
  left join public.load_ticket_rates r on r.id = t.id and not r.deleted
 where not t.deleted and t.status <> 'approved' and t.source = 'app'
   and coalesce(r.source, '') not in ('approved', 'override', 'imported')
   and ((public.rate_customer_key(t.customer) = 'whitecap resources inc' and t.ticket_date < '2026-08-01')
     or (public.rate_customer_key(t.customer) = 'ovintiv canada ulc' and t.ticket_date < '2026-05-01')
     or (public.rate_customer_key(t.customer) = 'canadian natural resources ltd (cnrl)' and t.ticket_date < '2026-09-01')
     or (public.rate_customer_key(t.customer) = 'advantage energy ltd' and t.ticket_date < '2026-10-01'))
 order by t.ticket_date;

begin;
do $$ begin
  if to_regclass('public.customer_rates_key_date_uidx') is null then
    raise exception 'Run fleet_46_rate_history.sql first (one card per customer is still enforced).';
  end if;
end $$;

-- the existing cards go back to their original start date and the value billed before the new dated card
update public.customer_rates set effective_date = '2025-10-01', rate_hour = 205, rate_wait = 150 where id = '1609601b-f584-4107-9747-cf057ac646a0' and not deleted;  -- Whitecap
update public.customer_rates set effective_date = '2026-02-09', rate_wait = 150                 where id = '3f135dd9-4ff6-4e69-ba5a-a3169e10433c' and not deleted;  -- Ovintiv
update public.customer_rates set effective_date = '2026-04-01', chainup_charge = 0              where id = '7e5373d4-bae3-46ac-aa29-8fd764431516' and not deleted;  -- CNRL
update public.customer_rates set effective_date = '2025-12-20', chainup_charge = 150            where id = 'b0b5baba-2ca9-4df0-bec1-eadfcd5be91e' and not deleted;  -- Advantage
update public.customer_rates set effective_date = '2026-08-01'                                  where id = 'dd5610a0-e2c4-4a34-a180-c7d35cf61153' and not deleted and rate_hour = 205; -- Cenovus (one card, $205)

-- new dated cards: a copy of the existing card with the new start date and the changed rate
create temporary table fleet46_new (base_id uuid, eff date, rate_hour numeric, rate_wait numeric, chainup_charge numeric, src text) on commit drop;
insert into fleet46_new values
  ('1609601b-f584-4107-9747-cf057ac646a0', '2026-07-01', 205, 155, null, 'Chad 2026-12-06: July billed wait $155'),
  ('1609601b-f584-4107-9747-cf057ac646a0', '2026-08-01', 200, 150, null, 'Chad 2026-12-06: hourly $200 billed from August; wait $150'),
  ('3f135dd9-4ff6-4e69-ba5a-a3169e10433c', '2026-05-01', null, 165, null, 'Chad 2026-12-06: wait $165 billed from May 2026'),
  ('7e5373d4-bae3-46ac-aa29-8fd764431516', '2026-09-01', null, null, 100, 'Chad 2026-12-06: chain-up $100 billed from September'),
  ('b0b5baba-2ca9-4df0-bec1-eadfcd5be91e', '2026-10-01', null, null, 100, 'Chad 2026-12-06: chain-up $100 billed from October');

insert into public.customer_rates (customer, is_default, basis, rate_m3, rate_hour, rate_wait, chainup_charge, fsc_type, fsc_value, fsc_effective,
                                   other_charges, effective_date, source, confidence, notes, created_by, deleted)
select c.customer, false, c.basis, c.rate_m3,
       coalesce(n.rate_hour, c.rate_hour), coalesce(n.rate_wait, c.rate_wait), coalesce(n.chainup_charge, c.chainup_charge),
       c.fsc_type, c.fsc_value, c.fsc_effective, c.other_charges, n.eff, n.src, c.confidence,
       'Dated card from ' || n.eff || ' (copied from the ' || coalesce(c.effective_date::text, 'first') || ' card).', c.created_by, false
  from fleet46_new n
  join public.customer_rates c on c.id = n.base_id and not c.deleted
 where not exists (select 1 from public.customer_rates x where not x.deleted and not x.is_default
                    and x.customer_key = c.customer_key and x.effective_date = n.eff);

-- result
select customer, effective_date, basis, rate_m3, rate_hour, rate_wait, chainup_charge, fsc_type, fsc_value
  from public.customer_rates
 where not deleted and customer_key in ('whitecap resources inc', 'ovintiv canada ulc', 'canadian natural resources ltd (cnrl)', 'advantage energy ltd', 'cenovus energy inc')
 order by customer, effective_date;
commit;
