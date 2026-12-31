-- fleet_69_fiesel_wo_numbers
-- NOT APPLIED to the live database. Do not run this on live until Chad approves.
--
-- Fiesel Group work orders (units with owner_id set or report_separately) get
-- their own sequence with prefix FG, starting at 1 in date order.
-- Live sample (do not query live): C855 WO 64 (2026-12-19) -> FG-0001,
-- C855 WO 73 (2026-12-30) -> FG-0002.
--
-- Anarchy keeps prefix WO and closes the gaps Fiesel left in the shared
-- sequence: 65..72 become 64..71, Streamline WO 74 becomes 72. Anarchy's
-- next number is then 73.
--
-- History text, defect repair notes, and PDF path references
-- (logs/<log id>/invoice-WO-####.pdf) are rewritten to the new numbers.
-- This migration does not touch storage.objects or live storage. Regenerate
-- the PDF files with scripts/renumber-wo-pdfs.js (dry-run by default; refuses
-- the live project). Old PDF files may be left unreferenced.
-- Safe to run twice. Preview with supabase/fleet_69_wo_renumber_dry_run.sql.

alter table public.work_orders add column if not exists wo_prefix text not null default 'WO';

-- The guard freezes wo_number on update, so it is off while existing rows move.
alter table public.work_orders disable trigger work_order_guard;

do $$
declare
  r record;
  old_label text;
  new_label text;
  old_file text;
  new_file text;
  pending boolean;
begin
  -- Only remap while Fiesel rows still sit on the shared WO sequence.
  select exists (
    select 1
      from public.work_orders w
      join public.units u on u.id = w.unit_id
     where (u.owner_id is not null or u.report_separately)
       and coalesce(w.wo_prefix, 'WO') = 'WO'
  ) into pending;

  if pending then
    drop table if exists wo_renumber_map;
    create temp table wo_renumber_map (
      id uuid primary key,
      company text not null,
      old_number integer,
      old_prefix text,
      new_number integer not null,
      new_prefix text not null
    );

    insert into wo_renumber_map (id, company, old_number, old_prefix, new_number, new_prefix)
    select w.id, 'fiesel', w.wo_number, coalesce(w.wo_prefix, 'WO'),
           row_number() over (
             partition by coalesce(u.owner_id::text, 'separate')
             order by w.opened_on, w.created_at, w.wo_number, w.id
           ),
           'FG'
      from public.work_orders w
      join public.units u on u.id = w.unit_id
     where u.owner_id is not null or u.report_separately;

    insert into wo_renumber_map (id, company, old_number, old_prefix, new_number, new_prefix)
    select w.id, 'anarchy', w.wo_number, coalesce(w.wo_prefix, 'WO'),
           w.wo_number - (
             select count(*)::int
               from public.work_orders f
               join public.units fu on fu.id = f.unit_id
              where (fu.owner_id is not null or fu.report_separately)
                and coalesce(f.wo_prefix, 'WO') = 'WO'
                and f.wo_number < w.wo_number
           ),
           'WO'
      from public.work_orders w
      join public.units u on u.id = w.unit_id
     where u.owner_id is null
       and not coalesce(u.report_separately, false);

    for r in
      select * from wo_renumber_map
       order by case when company = 'fiesel' then 0 else 1 end, old_number, id
    loop
      old_label := r.old_prefix || '-' || lpad(coalesce(r.old_number, 0)::text, 4, '0');
      new_label := r.new_prefix || '-' || lpad(r.new_number::text, 4, '0');
      old_file := 'invoice-' || old_label;
      new_file := 'invoice-' || new_label;

      if old_label is distinct from new_label then
        update public.work_orders w set
          file_paths = (
            select coalesce(array_agg(replace(p, old_file, new_file) order by ord), '{}')
              from unnest(w.file_paths) with ordinality as t(p, ord)
          ),
          updated_at = greatest(now(), w.updated_at)
        where w.id = r.id;

        update public.maintenance_logs l set
          work_done = replace(l.work_done, old_label, new_label),
          file_paths = (
            select coalesce(array_agg(replace(p, old_file, new_file) order by ord), '{}')
              from unnest(l.file_paths) with ordinality as t(p, ord)
          ),
          updated_at = greatest(now(), l.updated_at)
        where l.unit_id = (select unit_id from public.work_orders where id = r.id)
          and (l.work_done like '%' || old_label || '%'
               or exists (select 1 from unnest(l.file_paths) p where p like '%' || old_file || '%')
               or l.id = (select log_id from public.work_orders where id = r.id));

        if to_regclass('public.maintenance_log_full_text') is not null then
          update public.maintenance_log_full_text f set
            full_text = replace(f.full_text, old_label, new_label),
            updated_at = greatest(now(), f.updated_at)
          where f.full_text like '%' || old_label || '%'
            and f.id in (select log_id from public.work_orders where id = r.id and log_id is not null);
        end if;

        if to_regclass('public.defects') is not null then
          update public.defects d set
            repair_note = replace(d.repair_note, old_label, new_label),
            updated_at = greatest(now(), d.updated_at)
          where d.repair_note like '%' || old_label || '%'
            and d.unit_id = (select unit_id from public.work_orders where id = r.id);
        end if;
      end if;

      update public.work_orders
         set wo_number = r.new_number,
             wo_prefix = r.new_prefix,
             updated_at = greatest(now(), updated_at)
       where id = r.id
         and (wo_number is distinct from r.new_number or coalesce(wo_prefix, 'WO') is distinct from r.new_prefix);
    end loop;
    drop table if exists wo_renumber_map;
  end if;
end $$;

alter table public.work_orders enable trigger work_order_guard;

create or replace function public.work_order_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  owner uuid;
  sep boolean;
  fiesel boolean;
  pref text;
  taken boolean;
begin
  if tg_op = 'INSERT' then
    select u.owner_id, coalesce(u.report_separately, false)
      into owner, sep
      from public.units u where u.id = new.unit_id;
    fiesel := owner is not null or sep;
    pref := case when fiesel then 'FG' else 'WO' end;
    new.wo_prefix := pref;
    perform pg_advisory_xact_lock(hashtext('work_orders.wo_number.' || pref || '.' || coalesce(owner::text, case when sep then 'separate' else 'anarchy' end)));

    if fiesel then
      -- Fiesel / lease series: next number in this owner's series (1 if none yet).
      select coalesce(max(w.wo_number), 0) + 1 into new.wo_number
        from public.work_orders w
        join public.units u on u.id = w.unit_id
       where (u.owner_id is not null or u.report_separately)
         and coalesce(u.owner_id::text, 'separate') = coalesce(owner::text, 'separate');
    else
      if new.wo_number is null then
        taken := true;
      else
        select exists (
          select 1 from public.work_orders w
          join public.units u on u.id = w.unit_id
          where w.wo_number = new.wo_number
            and u.owner_id is null
            and not coalesce(u.report_separately, false)
            and coalesce(w.wo_prefix, 'WO') = 'WO'
        ) into taken;
      end if;
      if taken then
        select coalesce(max(w.wo_number), 0) + 1 into new.wo_number
          from public.work_orders w
          join public.units u on u.id = w.unit_id
         where u.owner_id is null
           and not coalesce(u.report_separately, false)
           and coalesce(w.wo_prefix, 'WO') = 'WO';
      end if;
    end if;

    if (select auth.uid()) is not null then new.created_by := auth.uid(); end if;
    return new;
  end if;
  -- update: the number, prefix, who opened it and the unit never change
  new.wo_number := old.wo_number;
  new.wo_prefix := old.wo_prefix;
  new.created_by := old.created_by;
  new.created_by_name := old.created_by_name;
  new.unit_id := old.unit_id;
  new.created_at := old.created_at;
  return new;
end $$;
revoke execute on function public.work_order_guard() from public, anon, authenticated;
