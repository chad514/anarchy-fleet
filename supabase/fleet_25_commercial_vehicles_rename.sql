-- Rename required ticket "Load Securement / Weights & Dimensions" to
-- "Commercial Vehicles (Load Securement / Weights & Dimensions)".
-- Idempotent. Rewrites settings.required_tickets and stored ticket types.
-- Also turns imported WorkHub "Commercial Vehicles" training records for
-- Bryce, Braden, Kyle and Chad into that required ticket, and soft-deletes
-- the training row so it is not listed twice.

update public.tickets
   set ticket_type = 'Commercial Vehicles (Load Securement / Weights & Dimensions)',
       updated_at  = now(),
       synced_at   = now()
 where not deleted
   and ticket_type in (
         'Load Securement / Weights & Dimensions',
         'Load Securement (NSC Std 10)',
         'Load Securement',
         'NSC Std 10',
         'NSC Standard 10',
         'Weights & Dimensions',
         'Weights and Dimensions',
         'Commercial Vehicles',
         'Commercial Vehicle',
         'Comercial Vehicles',
         'Comercial Vehicle'
       )
   and ticket_type is distinct from 'Commercial Vehicles (Load Securement / Weights & Dimensions)';

update public.settings
   set required_tickets = (
         select coalesce(array_agg(x.n order by x.ord), '{}'::text[])
           from (
             select min(ord) as ord,
                    case when typ in ('Load Securement / Weights & Dimensions', 'Load Securement (NSC Std 10)', 'Load Securement', 'NSC Std 10', 'NSC Standard 10', 'Weights & Dimensions', 'Weights and Dimensions', 'Commercial Vehicles', 'Commercial Vehicle', 'Comercial Vehicles', 'Comercial Vehicle')
                         then 'Commercial Vehicles (Load Securement / Weights & Dimensions)'
                         else typ end as n
               from unnest(coalesce(required_tickets, '{}'::text[])) with ordinality as u(typ, ord)
              group by 2
           ) x
       ),
       updated_at = now(),
       synced_at  = now()
 where required_tickets is not null
   and required_tickets && array['Load Securement / Weights & Dimensions', 'Load Securement (NSC Std 10)', 'Load Securement', 'NSC Std 10', 'NSC Standard 10', 'Weights & Dimensions', 'Weights and Dimensions', 'Commercial Vehicles', 'Commercial Vehicle', 'Comercial Vehicles', 'Comercial Vehicle']::text[];

-- Convert WorkHub Commercial Vehicles training -> required ticket, then
-- drop the training row. Two statements so the delete can see new tickets.
with src as (
  select r.id, r.worker_id, r.completed_on, r.expires_on, r.notes, r.created_by,
         r.signoff_path, r.signoff_on, r.signoff_label,
         exists (
           select 1 from public.tickets t
            where t.worker_id = r.worker_id
              and not t.deleted
              and t.ticket_type in ('Commercial Vehicles (Load Securement / Weights & Dimensions)', 'Load Securement / Weights & Dimensions', 'Load Securement (NSC Std 10)', 'Load Securement', 'NSC Std 10', 'NSC Standard 10', 'Weights & Dimensions', 'Weights and Dimensions', 'Commercial Vehicles', 'Commercial Vehicle', 'Comercial Vehicles', 'Comercial Vehicle')
         ) as has_ticket
    from public.training_records r
    join public.profiles p on p.id = r.worker_id
   where not r.deleted
     and r.title in ('Commercial Vehicles', 'Commercial Vehicle', 'Comercial Vehicles', 'Comercial Vehicle')
     and lower(p.email) in ('bjweldridge@gmail.com', 'fieselbraden@gmail.com', 'kylemgross@gmail.com', 'chad@justall.ca')
),
ins as (
  insert into public.tickets (
    worker_id, ticket_type, title, issuer, issued_on, expires_on, photo_paths,
    verified, notes, created_by, signoff_path, signoff_on, signoff_label,
    deleted, created_at, updated_at, synced_at
  )
  select s.worker_id, 'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'Commercial Vehicles (Load Securement / Weights & Dimensions)', 'WorkHub',
         s.completed_on, s.expires_on, '{}'::text[],
         false, coalesce(nullif(s.notes, ''), 'from WorkHub online course'),
         s.created_by, s.signoff_path, s.signoff_on, s.signoff_label,
         false, now(), now(), now()
    from src s
   where not s.has_ticket
  returning worker_id
)
update public.training_records r
   set deleted    = true,
       updated_at = now(),
       synced_at  = now()
 where r.id in (
         select src.id from src
          where src.has_ticket
             or src.worker_id in (select ins.worker_id from ins)
       );
