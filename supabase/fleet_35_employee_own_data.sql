-- fleet_35: employees see their own personal records, not other drivers'
-- tickets, pay, or personal files. Revised after Chad (pt131u): "Let them still
-- see pre trip, who's in a truck, every meeting with attendees."
--
-- Approved by Chad (2026-12-03) and applied with the MCP apply_migration. Safe to run twice.
--
-- PostgreSQL row-level security cannot hide columns, only rows. So this
-- migration does not let an employee SELECT * FROM profiles for other people
-- (that would include email and role). A names-only view, worker_names (over a
-- small security-definer function), lets a member read every worker's id and full name — and the flags the
-- screens need (active, deleted, plus updated_at / synced_at so phones
-- stay in sync) — without email, role or any other profile field.
--
-- What this migration changes (admins keep full access everywhere):
--   1. profiles             employee reads only their own row (email, role, …)
--   2. worker_names (new)   every member can read id + full name of everyone
--   3. documents, bulletins, courses
--                           employee reads published rows for 'all' / 'employee',
--                           or 'selected' rows that name them
--
-- Left as they are today (Chad, pt131u):
--   inspections / pre-trips     every member can read every inspection
--   driver_equipment            every member can see who is in which truck
--   meetings + attendees        every member can read every meeting
--   storage                     inspection-photos and safety-files/meetings/*
--                               stay readable by every member
--   defects, maintenance_logs   stay shared (do-not-drive + unit history),
--                               including the name of who reported / entered them
--   units, binder_docs, binder files, settings, published policies / SDS,
--   lane_location_hints, and the driver rate views (no FSC, no company totals)
--
-- Already own-rows-only (no change):
--   tickets, load_tickets, worker_records, training_records, wallet_cards,
--   acknowledgements, course_attempts, hazard_assessments, incidents,
--   corrective_actions, driver_pay_settings, my_ticket_pay(), and
--   safety-files/<tickets|wallet-cards|flha|incidents|sig|loads>/<own uid>/

-- ---------------------------------------------------------------------
-- 1. profiles: own row only (admins still see everyone)
-- ---------------------------------------------------------------------
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated
  using (public.is_admin() or id = (select auth.uid()));

-- ---------------------------------------------------------------------
-- 2. names-only directory (id + full name; no email, role, or other fields)
--    Postgres cannot attach RLS to a view, and a plain view owned by the
--    table owner would also be readable by a pending (not-yet-approved) user.
--    A SECURITY DEFINER function enforces is_member() (or own row), and the
--    view is only a PostgREST-friendly skin over that function so sync can
--    SELECT it like any other table.
-- ---------------------------------------------------------------------
create or replace function public.worker_names_rows()
returns table (
  id uuid,
  full_name text,
  active boolean,
  deleted boolean,
  updated_at timestamptz,
  synced_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select p.id, p.full_name, p.active, p.deleted, p.updated_at, p.synced_at
    from public.profiles p
   where public.is_admin()
      or public.is_member()
      or p.id = auth.uid();
$$;

revoke all on function public.worker_names_rows() from public, anon;
grant execute on function public.worker_names_rows() to authenticated;

-- security_invoker: the view itself holds no privileges (so the Supabase linter does not flag it as a
-- SECURITY DEFINER view); the only elevated step is the function above, which returns id + name only.
create or replace view public.worker_names
  with (security_barrier = true, security_invoker = true) as
select id, full_name, active, deleted, updated_at, synced_at
  from public.worker_names_rows();

revoke all on public.worker_names from anon, public, authenticated;
grant select on public.worker_names to authenticated;
revoke insert, update, delete, truncate on public.worker_names from authenticated, anon, public;

-- ---------------------------------------------------------------------
-- 3. audience rules, enforced by the database and not only by the screen
-- ---------------------------------------------------------------------
drop policy if exists documents_read on public.documents;
create policy documents_read on public.documents for select to authenticated using (
  public.is_admin() or (public.is_member() and published and (
    audience in ('all', 'employee') or (audience = 'selected' and (select auth.uid()) = any (assigned_to)))));

drop policy if exists bulletins_read on public.bulletins;
create policy bulletins_read on public.bulletins for select to authenticated using (
  public.is_admin() or (public.is_member() and published and (
    audience in ('all', 'employee') or (audience = 'selected' and (select auth.uid()) = any (assigned_to)))));

drop policy if exists courses_read on public.courses;
create policy courses_read on public.courses for select to authenticated using (
  public.is_admin() or (public.is_member() and published and (
    audience in ('all', 'employee') or (audience = 'selected' and (select auth.uid()) = any (assigned_to)))));
