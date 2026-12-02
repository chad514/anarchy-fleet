-- fleet_18_pst_to_cso
-- Rename stored Petroleum Safety Training (PST) certificate types to
-- Common Safety Orientation (CSO). Idempotent. Also rewrites settings.required_tickets
-- if it still lists the old name. Bumps synced_at so devices pick up the new label.
update public.tickets
   set ticket_type = 'Common Safety Orientation (CSO)',
       updated_at = now(),
       synced_at = now()
 where ticket_type in ('Petroleum Safety Training (PST)', 'Petroleum Safety Training', 'PST');

update public.settings
   set required_tickets = (
         select coalesce(array_agg(x.n order by x.ord), '{}'::text[])
           from (
             select min(ord) as ord,
                    case when typ in ('Petroleum Safety Training (PST)', 'Petroleum Safety Training', 'PST')
                         then 'Common Safety Orientation (CSO)'
                         else typ end as n
               from unnest(coalesce(required_tickets, '{}'::text[])) with ordinality as u(typ, ord)
              group by 2
           ) x
       ),
       updated_at = now(),
       synced_at = now()
 where required_tickets is not null
   and required_tickets && array['Petroleum Safety Training (PST)', 'Petroleum Safety Training', 'PST']::text[];
