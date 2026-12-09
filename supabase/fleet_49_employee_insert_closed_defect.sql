-- fleet_49_employee_insert_closed_defect
-- Fix for bug report befdb6d4 (Kyle, v70, 2026-12-08 ~8:17 PM MT):
-- "The server refused a defects record: new row violates row-level security policy for table defects" (42501).
--
-- Cause: a driver adds a repair on the Repair sheet (queued as an INSERT) and then files it as repaired
-- ("Mark repaired") before that new defect has uploaded. The outbox keeps the item as an INSERT, so the
-- phone sends ONE insert of a defect that is already status = 'repaired'. defects_insert only allowed
-- employees to insert status = 'open', so the server refused it. (The matching maintenance-history entry
-- uploaded fine.)
--
-- Fix: an employee may also insert a defect that is already repaired, but only when
--   - they reported it themselves (reported_by = them), and
--   - they filed the repair themselves (repaired_by = them), with a repair date and what was done,
--   - it is not deleted.
-- That is exactly what they may already do in two steps (insert open, then close it: fleet_38).
-- Open-defect inserts, updates, deletes and reads are unchanged. Costs stay admin-only.
-- Safe to run twice.

drop policy if exists defects_insert on public.defects;
create policy defects_insert on public.defects for insert to authenticated
  with check (
    public.is_admin()
    or (
      public.is_member()
      and reported_by = (select auth.uid())
      and not deleted
      and (
        status = 'open'
        or (
          status = 'repaired'
          and repaired_by = (select auth.uid())
          and repaired_at is not null
          and nullif(btrim(coalesce(repair_note, '')), '') is not null
        )
      )
    )
  );
