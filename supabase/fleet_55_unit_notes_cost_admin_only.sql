-- fleet_55_unit_notes_cost_admin_only
-- Chad's bug report "totals in the driver screen in the notes for repairs" also covers unit Notes (and the same fees in the
-- binder document notes). units and binder_docs can be read by every member. Fix, same as fleet_54 for repair notes:
-- the notes keep everything except the dollar amounts (drivers see that); the full original text is kept in
-- office_notes_full_text, which only admins (and a lease operator for his own units) can read. A trigger splits new edits.

create table if not exists public.office_notes_full_text (
  id           uuid primary key default gen_random_uuid(),
  source_table text not null check (source_table in ('units', 'binder_docs')),
  row_id       uuid not null,
  unit_id      uuid,                 -- the unit the note belongs to (lease operator rule)
  full_text    text not null,        -- the notes exactly as written, including the amounts
  deleted      boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  synced_at    timestamptz not null default now(),
  unique (source_table, row_id)
);
create index if not exists office_notes_full_text_synced_idx on public.office_notes_full_text (synced_at);
drop trigger if exists fleet_stamp on public.office_notes_full_text;
create trigger fleet_stamp before insert or update on public.office_notes_full_text
  for each row execute function public.fleet_stamp();

alter table public.office_notes_full_text enable row level security;
drop policy if exists office_notes_select on public.office_notes_full_text;
create policy office_notes_select on public.office_notes_full_text for select to authenticated using (public.is_admin());
drop policy if exists office_notes_lease_select on public.office_notes_full_text;
create policy office_notes_lease_select on public.office_notes_full_text for select to authenticated using (public.lease_unit(unit_id));
grant select on public.office_notes_full_text to authenticated;
revoke insert, update, delete on public.office_notes_full_text from authenticated;
revoke all on public.office_notes_full_text from anon;

-- notes_public: driver-safe copy of a notes field. Keeps every sentence; removes only the dollar amounts and the
-- words that only introduce them ("; fee $204.00", "(value $175,000, ...)", "30 m3 x $41").
create or replace function public.notes_public(t text) returns text language plpgsql immutable as $$
declare s text;
begin
  if t is null or position('$' in t) = 0 then return t; end if;
  s := t;
  s := regexp_replace(s, '\s*\$\s*[\d,]*\.?\d+\s*;\s*', ' ', 'g');                 -- ($500; no separate ...) -> (no separate ...)
  s := regexp_replace(s, '\(\s*value\s*\$\s*[\d,]*\.?\d+\s*,\s*', '(', 'gi');       -- (value $175,000, period ...) -> (period ...)
  s := regexp_replace(s, '\s*;\s*fee\s*\$\s*[\d,]*\.?\d+', '', 'gi');                 -- ...; fee $204.00. -> ....
  s := regexp_replace(s, '(\d)\s*[x×]\s*\$\s*[\d,]*\.?\d+', '\1', 'g');              -- billed 30 m3 x $41 -> billed 30 m3
  s := regexp_replace(s, '\s*\(\s*\$\s*[\d,]*\.?\d+\s*\)', '', 'g');                 -- ($374.04)
  s := regexp_replace(s, '\s*\$\s*[\d,]*\.?\d+', '', 'g');                               -- any remaining amount
  s := regexp_replace(s, '\(\s+', '(', 'g');
  s := regexp_replace(s, '\s*\m(Subtotal|GST|Total)\M\s*,\s*(GST|Total)\M\s*,\s*total\M\s*\.', '', 'gi');   -- "Subtotal, GST, total." left after the amounts
  s := regexp_replace(s, '\(\s*\)', '', 'g');
  s := regexp_replace(s, '\s+([.,;)])', '\1', 'g');
  return s;
end $$;
revoke all on function public.notes_public(text) from public, anon;

create or replace function public.split_notes_cost_text() returns trigger
language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if position('$' in coalesce(new.notes, '')) > 0 then
    if tg_table_name = 'units' then u := new.id; else u := new.unit_id; end if;
    insert into public.office_notes_full_text (source_table, row_id, unit_id, full_text) values (tg_table_name, new.id, u, new.notes)
      on conflict (source_table, row_id) do update set full_text = excluded.full_text, unit_id = excluded.unit_id, deleted = false, updated_at = now();
    if tg_table_name = 'units' then
      update public.units set notes = public.notes_public(new.notes), updated_at = now() where id = new.id;
    else
      update public.binder_docs set notes = public.notes_public(new.notes), updated_at = now() where id = new.id;
    end if;
  end if;
  return null;
end $$;
revoke all on function public.split_notes_cost_text() from public, anon, authenticated;
drop trigger if exists split_notes_cost_text on public.units;
create trigger split_notes_cost_text after insert or update of notes on public.units
  for each row execute function public.split_notes_cost_text();
drop trigger if exists split_notes_cost_text on public.binder_docs;
create trigger split_notes_cost_text after insert or update of notes on public.binder_docs
  for each row execute function public.split_notes_cost_text();

-- existing rows
insert into public.office_notes_full_text (source_table, row_id, unit_id, full_text)
  select 'units', id, id, notes from public.units where position('$' in coalesce(notes, '')) > 0
  on conflict (source_table, row_id) do update set full_text = excluded.full_text, unit_id = excluded.unit_id, deleted = false, updated_at = now();
insert into public.office_notes_full_text (source_table, row_id, unit_id, full_text)
  select 'binder_docs', id, unit_id, notes from public.binder_docs where position('$' in coalesce(notes, '')) > 0
  on conflict (source_table, row_id) do update set full_text = excluded.full_text, unit_id = excluded.unit_id, deleted = false, updated_at = now();
update public.units set notes = public.notes_public(notes), updated_at = now() where position('$' in coalesce(notes, '')) > 0;
update public.binder_docs set notes = public.notes_public(notes), updated_at = now() where position('$' in coalesce(notes, '')) > 0;
