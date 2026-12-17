-- fleet_54_log_cost_text_admin_only
-- Bug (Chad, 2026-12-16): "It is showing totals in the driver screen in the notes for repairs."
-- Vendor-invoice text in maintenance_logs.work_done contained dollar amounts, GST, totals and payment details,
-- and every member can read maintenance_logs. Fix: work_done keeps only the description of the work; the full
-- original text (with the costs) is kept in maintenance_log_full_text, which only admins (and a lease operator
-- for his own units, same rule as maintenance_log_costs) can read. A trigger splits every new or changed entry,
-- so entries written by older app versions or by hand stay clean too.

create table if not exists public.maintenance_log_full_text (
  id         uuid primary key references public.maintenance_logs (id) on delete cascade,
  full_text  text not null,          -- work_done exactly as it was written, including costs / payment details
  deleted    boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  synced_at  timestamptz not null default now()
);
create index if not exists log_full_text_synced_idx on public.maintenance_log_full_text (synced_at);
drop trigger if exists fleet_stamp on public.maintenance_log_full_text;
create trigger fleet_stamp before insert or update on public.maintenance_log_full_text
  for each row execute function public.fleet_stamp();

alter table public.maintenance_log_full_text enable row level security;
drop policy if exists log_full_text_select on public.maintenance_log_full_text;
create policy log_full_text_select on public.maintenance_log_full_text for select to authenticated using (public.is_admin());
drop policy if exists log_full_text_insert on public.maintenance_log_full_text;
create policy log_full_text_insert on public.maintenance_log_full_text for insert to authenticated with check (public.is_admin());
drop policy if exists log_full_text_update on public.maintenance_log_full_text;
create policy log_full_text_update on public.maintenance_log_full_text for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists log_full_text_delete on public.maintenance_log_full_text;
create policy log_full_text_delete on public.maintenance_log_full_text for delete to authenticated using (public.is_admin());
drop policy if exists log_full_text_lease_select on public.maintenance_log_full_text;
create policy log_full_text_lease_select on public.maintenance_log_full_text for select to authenticated using (public.lease_log(id));
grant select, insert, update, delete on public.maintenance_log_full_text to authenticated;
revoke all on public.maintenance_log_full_text from anon;

create or replace function public.log_work_is_cost(s text) returns boolean language sql immutable as $$
  select coalesce(s, '') ~ '\$' or coalesce(s, '') ~* '(^|\.\s+|\n\s*)(paid\s*\(|paid\s+\d|paid\s+by\M|payment status|terms:)';
$$;
create or replace function public.log_work_public(t text) returns text language plpgsql immutable as $$
declare ss text[]; s text; out text := ''; started boolean := false; prev_cost boolean := false; is_cost boolean;
begin
  if t is null or not public.log_work_is_cost(t) then return t; end if;
  ss := regexp_split_to_array(btrim(t), E'(?<=\\.)\\s+(?=[A-Z0-9#(])');
  foreach s in array ss loop
    is_cost := started
      or s ~* '^\s*(shop supplies|subtotal|total\M|labou?r \d|travel \d|parts \$|paid\s*\(|paid\s+\d|paid\s+by\M|balance|payment status|terms:)'
      or (prev_cost and s ~* '^\s*(official invoice|payment receipt|source:)');
    if is_cost then started := true; prev_cost := true; continue; end if;
    prev_cost := false;
    s := regexp_replace(s, '\s*\([^()]*\$[^()]*\)', '', 'g');
    s := regexp_replace(s, '\s+at \$[\d,.]+', '', 'g');
    s := regexp_replace(s, '\s*\d+(\.\d+)?\s*@\s*\$[\d,.]+(\s*=\s*\$[\d,.]+)?', '', 'g');
    s := regexp_replace(s, '\s*\$\s*[\d,]*\.?\d+', '', 'g');
    s := regexp_replace(s, '\s*\+\s*labou?r\s*=\s*', '', 'gi');
    s := regexp_replace(s, ';\s*shop supplies\s*$', '.', 'i');
    out := out || case when out = '' then '' else ' ' end || s;
  end loop;
  return btrim(out);
end $$;
revoke all on function public.log_work_is_cost(text) from public, anon;
revoke all on function public.log_work_public(text) from public, anon;

create or replace function public.split_log_cost_text() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if public.log_work_is_cost(new.work_done) then
    insert into public.maintenance_log_full_text (id, full_text) values (new.id, new.work_done)
      on conflict (id) do update set full_text = excluded.full_text, deleted = false, updated_at = now();
    update public.maintenance_logs set work_done = public.log_work_public(new.work_done), updated_at = now() where id = new.id;
  end if;
  return null;
end $$;
revoke all on function public.split_log_cost_text() from public, anon, authenticated;
drop trigger if exists split_log_cost_text on public.maintenance_logs;
create trigger split_log_cost_text after insert or update of work_done on public.maintenance_logs
  for each row execute function public.split_log_cost_text();

-- existing entries: keep the full text, then leave only the work description in work_done
insert into public.maintenance_log_full_text (id, full_text)
  select id, work_done from public.maintenance_logs where public.log_work_is_cost(work_done)
  on conflict (id) do update set full_text = excluded.full_text, deleted = false, updated_at = now();
update public.maintenance_logs set work_done = public.log_work_public(work_done), updated_at = now()
  where public.log_work_is_cost(work_done);
