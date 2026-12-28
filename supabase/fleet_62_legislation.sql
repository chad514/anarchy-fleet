-- fleet_62_legislation
-- Safety library: legislation links (official government pages).
-- Adds category 'legislation' and an optional jurisdiction on documents.
-- Does not seed rows. Seed file: supabase/fleet_62_legislation_seed.sql
-- Apply only to a local database. Do not apply to the live project.

alter table public.documents add column if not exists jurisdiction text;

alter table public.documents drop constraint if exists documents_category_check;
alter table public.documents add constraint documents_category_check
  check (category in ('policy', 'procedure', 'sds', 'form', 'other', 'legislation'));

alter table public.documents drop constraint if exists documents_jurisdiction_check;
alter table public.documents add constraint documents_jurisdiction_check
  check (jurisdiction is null or jurisdiction in ('canada', 'alberta', 'bc'));
