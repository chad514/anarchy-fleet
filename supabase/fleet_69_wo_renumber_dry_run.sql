-- fleet_69_wo_renumber_dry_run
-- READ ONLY. Lists old -> new work order numbers. Does not change rows,
-- storage, or the live project. Run against a local copy, never live
-- tzwmnqymsfveqyjsnblm. Run this BEFORE fleet_69; after the migration the
-- Fiesel rows already use FG and Anarchy gaps are already closed.
--
-- Fiesel units: owner_id is not null OR report_separately.
-- Fiesel numbers start at 1 in date order (opened_on, created_at).
-- Anarchy numbers close the gaps those Fiesel rows leave in the shared sequence.

with fiesel as (
  select
    w.id,
    u.unit_number,
    w.opened_on,
    w.log_id,
    coalesce(w.wo_prefix, 'WO') as old_prefix,
    w.wo_number as old_number,
    row_number() over (
      partition by coalesce(u.owner_id::text, 'separate')
      order by w.opened_on, w.created_at, w.wo_number, w.id
    ) as new_number
  from public.work_orders w
  join public.units u on u.id = w.unit_id
  where not w.deleted
    and (u.owner_id is not null or u.report_separately)
),
anarchy as (
  select
    w.id,
    u.unit_number,
    w.opened_on,
    w.log_id,
    coalesce(w.wo_prefix, 'WO') as old_prefix,
    w.wo_number as old_number,
    w.wo_number - (
      select count(*)::int
        from public.work_orders f
        join public.units fu on fu.id = f.unit_id
       where (fu.owner_id is not null or fu.report_separately)
         and coalesce(f.wo_prefix, 'WO') = 'WO'
         and f.wo_number < w.wo_number
    ) as new_number
  from public.work_orders w
  join public.units u on u.id = w.unit_id
  where not w.deleted
    and u.owner_id is null
    and not coalesce(u.report_separately, false)
)
select 'Fiesel' as company, unit_number, opened_on,
       old_prefix || '-' || lpad(old_number::text, 4, '0') as old_number,
       'FG-' || lpad(new_number::text, 4, '0') as new_number,
       id as work_order_id, log_id
  from fiesel
union all
select 'Anarchy', unit_number, opened_on,
       old_prefix || '-' || lpad(old_number::text, 4, '0'),
       'WO-' || lpad(new_number::text, 4, '0'),
       id, log_id
  from anarchy
order by 1, 4, 3;
