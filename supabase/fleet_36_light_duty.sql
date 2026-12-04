-- fleet_36: add a "Light duty" unit group (type = 'light') and move the
-- 2016 GMC Savana, 2024 Chevrolet Silverado 3500 and 1979 Chevrolet K20
-- out of Trucks into that group.
--
-- The Units list, binders overview, dashboard counts and the unit edit
-- form show Light duty as its own section. Light duty binders keep the
-- truck basics (registration, insurance, CVIP) plus trip and driver
-- items; they do not include the NSC 13 schedule or the Safety Fitness
-- Certificate copy. binder_docs rows and storage files are not deleted or
-- updated: any existing uploads stay attached. Pre-trips, tickets and
-- maintenance still treat light duty units as a power unit.
--
-- Idempotent. Only public.units.type changes (three rows named by id).

do $$
declare r record;
begin
  for r in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public' and t.relname = 'units' and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ~* '\mtype\M'
      and pg_get_constraintdef(c.oid) ~* 'truck'
  loop
    execute format('alter table public.units drop constraint if exists %I', r.conname);
  end loop;
  alter table public.units add constraint units_type_check
    check (type in ('truck', 'trailer', 'light'));
end $$;

-- The fleet_stamp trigger sets synced_at so every device picks up the new
-- type on its next sync.
update public.units
   set type = 'light',
       updated_at = now()
 where id in (
   '8fbb0c5a-35fd-4653-91ba-2ce5c74f478d', -- 2016 Savana
   'c924ddd9-eedd-4651-bcd3-9a75cfc98bbc', -- 2024 Silv 3500
   '4579311d-560e-4f01-b8bf-092bbd1aa106'  -- CKJ6257 (1979 K20)
 )
   and type is distinct from 'light';
