-- fleet_38_employee_close_repairs
-- Approved by Chad (2026-12-04): "Put it live and let drivers close repairs too".
--
-- Employees (any approved member) may now file an OPEN defect as repaired from the Repairs needed page.
-- ONLY that: the row must go open -> repaired, with repaired_by = themselves, a repair date and a note.
-- Nothing else on the row can change (unit, description, severity, photos, who reported it, deleted),
-- they cannot reopen it and they cannot delete it. Admins are unchanged. Cost columns stay admin-only
-- (defect_repair_costs / maintenance_log_costs are not touched). The matching maintenance-history entry
-- is already allowed for members (logs_insert: created_by = themselves).
-- Safe to run twice.

drop policy if exists defects_update on public.defects;
create policy defects_update on public.defects for update to authenticated
  using (public.is_admin() or (public.is_member() and status = 'open' and not deleted))
  with check (public.is_admin() or (public.is_member() and status = 'repaired' and repaired_by = (select auth.uid()) and not deleted));

create or replace function public.defect_member_close_lock() returns trigger
language plpgsql set search_path = public as $$
begin
  if (select auth.uid()) is null or public.is_admin() then return new; end if;   -- server-side work and admins: no limit
  if old.status <> 'open' or new.status <> 'repaired' or new.repaired_by is distinct from (select auth.uid())
     or new.repaired_at is null or nullif(btrim(coalesce(new.repair_note, '')), '') is null then
    raise exception 'A repair can only be filed once, by you, with the date and what was done' using errcode = '42501';
  end if;
  -- everything else stays as it was
  new.inspection_id := old.inspection_id; new.unit_id := old.unit_id;       new.item_key := old.item_key;
  new.item_label := old.item_label;       new.severity := old.severity;     new.note := old.note;
  new.photo_paths := old.photo_paths;     new.reported_by := old.reported_by; new.reported_at := old.reported_at;
  new.deleted := old.deleted;             new.created_at := old.created_at;
  -- the maintenance entry may only be one of their own on the same unit
  if new.log_id is distinct from old.log_id and not exists (
       select 1 from public.maintenance_logs l where l.id = new.log_id and l.unit_id = old.unit_id and l.created_by = (select auth.uid())) then
    new.log_id := old.log_id;
  end if;
  return new;
end $$;
drop trigger if exists defect_member_close_lock on public.defects;
create trigger defect_member_close_lock before update on public.defects
  for each row execute function public.defect_member_close_lock();
