-- fleet_23_load_securement_rename
-- Rename required ticket "Load Securement (NSC Std 10)" to
-- "Load Securement / Weights & Dimensions". Idempotent.
-- Also rewrites settings.required_tickets if it still lists the old name.
-- Bumps synced_at so devices pick up the new label.
update public.tickets
   set ticket_type = 'Load Securement / Weights & Dimensions',
       updated_at = now(),
       synced_at = now()
 where ticket_type in (
         'Load Securement (NSC Std 10)',
         'Load Securement',
         'NSC Std 10',
         'NSC Standard 10',
         'Weights & Dimensions',
         'Weights and Dimensions'
       );

update public.settings
   set required_tickets = (
         select coalesce(array_agg(x.n order by x.ord), '{}'::text[])
           from (
             select min(ord) as ord,
                    case when typ in (
                           'Load Securement (NSC Std 10)',
                           'Load Securement',
                           'NSC Std 10',
                           'NSC Standard 10',
                           'Weights & Dimensions',
                           'Weights and Dimensions'
                         )
                         then 'Load Securement / Weights & Dimensions'
                         else typ end as n
               from unnest(coalesce(required_tickets, '{}'::text[])) with ordinality as u(typ, ord)
              group by 2
           ) x
       ),
       updated_at = now(),
       synced_at = now()
 where required_tickets is not null
   and required_tickets && array[
         'Load Securement (NSC Std 10)',
         'Load Securement',
         'NSC Std 10',
         'NSC Standard 10',
         'Weights & Dimensions',
         'Weights and Dimensions'
       ]::text[];
