-- fleet_48_work_orders
-- NOT APPLIED. Sample only (branch sample/work-orders), prepared for Chad's approval.
--
-- ONLY ADDS one table, public.work_orders: a repair/maintenance job started on one unit, with the open defects and
-- due maintenance items picked for it, who is doing it, the costs and photos, and a status open -> completed (or cancelled).
-- Nothing else changes. Completing a work order is done by the app with the tables that already exist:
--   * the picked defects  -> defects.status = 'repaired' (+ repaired_at, repair_note, log_id)
--   * the picked services -> maintenance_schedules.last_done_date / last_done_km (same rule as a maintenance entry)
--   * one maintenance_logs entry (+ maintenance_log_costs for the total), so the unit history stays in one place
-- Office only: the table has dollar amounts, so only an admin can read or write it (drivers get no rows).
-- Safe to run twice.

create table if not exists public.work_orders (
  id            uuid primary key default gen_random_uuid(),
  wo_number     integer,                                                   -- shown as WO-0001; assigned by the app
  unit_id       uuid not null references public.units (id) on delete cascade,
  status        text not null default 'open',
  opened_on     date not null default current_date,
  completed_on  date,
  odometer      integer,
  shop          text,                                                      -- shop / mechanic name, or "In-house"
  notes         text,
  defect_ids    uuid[] not null default '{}',                              -- open defects picked for this job
  schedule_ids  uuid[] not null default '{}',                              -- maintenance schedules picked for this job
  other_items   text[] not null default '{}',                              -- free-text "other" lines
  parts_cost    numeric(12, 2),
  labour_cost   numeric(12, 2),
  file_paths    text[] not null default '{}',                              -- photos / receipts (inspection-photos bucket, repairs/<id>/n.jpg)
  log_id        uuid references public.maintenance_logs (id) on delete set null,   -- history entry made on completion
  created_by    uuid default auth.uid() references public.profiles (id) on delete set null,
  created_by_name text,
  deleted       boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  synced_at     timestamptz not null default now()
);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'work_orders_status_chk') then
    alter table public.work_orders add constraint work_orders_status_chk check (status in ('open', 'completed', 'cancelled'));
  end if;
end $$;

create index if not exists work_orders_synced_idx on public.work_orders (synced_at);
create index if not exists work_orders_unit_idx   on public.work_orders (unit_id);
create index if not exists work_orders_status_idx on public.work_orders (status);
create index if not exists work_orders_log_idx    on public.work_orders (log_id);

drop trigger if exists fleet_stamp on public.work_orders;
create trigger fleet_stamp before insert or update on public.work_orders
  for each row execute function public.fleet_stamp();

alter table public.work_orders enable row level security;

drop policy if exists work_orders_select on public.work_orders;
create policy work_orders_select on public.work_orders for select to authenticated using (public.is_admin());
drop policy if exists work_orders_insert on public.work_orders;
create policy work_orders_insert on public.work_orders for insert to authenticated with check (public.is_admin());
drop policy if exists work_orders_update on public.work_orders;
create policy work_orders_update on public.work_orders for update to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.work_orders from anon, public, authenticated;
grant select, insert, update on public.work_orders to authenticated;   -- no delete: cancel instead (soft delete flag)
