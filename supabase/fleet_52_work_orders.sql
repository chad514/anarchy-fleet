-- fleet_52_work_orders
-- NOT APPLIED. Sample only (branch sample/work-orders-invoice), prepared for Chad's approval.
--
-- Chad 2026-12-08: "Work orders need to be available on both sides driver and admin".
-- Chad 2026-12-15: "make a work order tab that you can select the repairs you are going to do and it make a shop
--                   invoice kinda and file it under repairs and maintenance".
--
-- ONLY ADDS two tables (nothing existing changes):
--   1. public.work_orders        a repair/maintenance job on one unit: the open defects and maintenance items picked for it,
--                                who is doing it, notes, photos, status open -> completed (or cancelled). NO dollar amounts.
--                                Every approved member (drivers included) can read all work orders and start one.
--                                A driver can change only a work order they started themselves, and only while it is open
--                                (edit it, complete it, cancel it). Admins can change any.
--   2. public.work_order_costs   parts and labour for a work order (id = the work order id). Admin-only, the same way
--                                maintenance_log_costs is kept away from drivers. The office can add costs to a work order a
--                                driver completed. Per repair line: part description, qty, unit price and labour hours
--                                (lines jsonb), the shop labour rate used (shop_rate, no default: the office types it) and the
--                                GST rate (5%). parts_cost / labour_cost hold the totals before GST.
-- Shop invoice: when the office completes a work order (or saves costs on one a driver completed) the app makes a PDF shop
-- invoice and files it like the Streamline invoices: one maintenance_logs row for the unit, the total incl. GST in
-- maintenance_log_costs, and the PDF in the private safety-files bucket at logs/<log id>/invoice-WO-0001.pdf
-- (maintenance_logs.file_paths). Only admins can write or read logs/ files (existing policies), so no new storage policy.
-- Completing a work order is done by the app with the tables that already exist:
--   * the picked defects  -> defects.status = 'repaired' (+ repaired_at, repair_note, log_id)   (drivers may close repairs, fleet_38)
--   * the picked services -> maintenance_schedules.last_done_date / last_done_km, done by the server (section 3) because
--                            drivers may not update schedules directly
--   * one maintenance_logs entry (members may add entries), so the unit history stays in one place
-- Safe to run twice.

-- ---------------------------------------------------------------------
-- 1. work_orders
-- ---------------------------------------------------------------------
create table if not exists public.work_orders (
  id            uuid primary key default gen_random_uuid(),
  wo_number     integer,                                                   -- shown as WO-0001 (the app shows the next free number; the server gives the final one, section 3)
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
  file_paths    text[] not null default '{}',                              -- photos / receipts (inspection-photos bucket, repairs/<id>/wo-n.jpg)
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

create index if not exists work_orders_synced_idx     on public.work_orders (synced_at);
create index if not exists work_orders_unit_idx       on public.work_orders (unit_id);
create index if not exists work_orders_status_idx     on public.work_orders (status);
create index if not exists work_orders_log_idx        on public.work_orders (log_id);
create index if not exists work_orders_created_by_idx on public.work_orders (created_by);

drop trigger if exists fleet_stamp on public.work_orders;
create trigger fleet_stamp before insert or update on public.work_orders
  for each row execute function public.fleet_stamp();

alter table public.work_orders enable row level security;

drop policy if exists work_orders_select on public.work_orders;
create policy work_orders_select on public.work_orders for select to authenticated using (public.is_member());
drop policy if exists work_orders_insert on public.work_orders;
create policy work_orders_insert on public.work_orders for insert to authenticated
  with check (public.is_admin() or (public.is_member() and created_by = (select auth.uid()) and status = 'open' and not deleted));
drop policy if exists work_orders_update on public.work_orders;
create policy work_orders_update on public.work_orders for update to authenticated
  using (public.is_admin() or (public.is_member() and created_by = (select auth.uid()) and status = 'open' and not deleted))
  with check (public.is_admin() or (public.is_member() and created_by = (select auth.uid()) and status in ('open', 'completed', 'cancelled') and not deleted));

revoke all on public.work_orders from anon, public, authenticated;
grant select, insert, update on public.work_orders to authenticated;   -- no delete: cancel instead (soft delete flag)

-- ---------------------------------------------------------------------
-- 2. work_order_costs (admin only)
-- ---------------------------------------------------------------------
create table if not exists public.work_order_costs (
  id            uuid primary key references public.work_orders (id) on delete cascade,
  parts_cost    numeric(12, 2),
  labour_cost   numeric(12, 2),
  shop_rate     numeric(10, 2),                                            -- labour $/hour used on this work order (no default)
  gst_rate      numeric(5, 4) not null default 0.05,
  lines         jsonb not null default '[]'::jsonb,                        -- [{key,label,part,qty,price,hours}]
  deleted       boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  synced_at     timestamptz not null default now()
);
alter table public.work_order_costs add column if not exists shop_rate numeric(10, 2);
alter table public.work_order_costs add column if not exists gst_rate numeric(5, 4) not null default 0.05;
alter table public.work_order_costs add column if not exists lines jsonb not null default '[]'::jsonb;
create index if not exists work_order_costs_synced_idx on public.work_order_costs (synced_at);

drop trigger if exists fleet_stamp on public.work_order_costs;
create trigger fleet_stamp before insert or update on public.work_order_costs
  for each row execute function public.fleet_stamp();

-- When a work order is soft-deleted, hide its costs the same way.
create or replace function public.sync_work_order_cost_deleted() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.deleted and (tg_op = 'INSERT' or not old.deleted) then
    update public.work_order_costs
       set deleted = true, updated_at = greatest(now(), updated_at)
     where id = new.id and not deleted;
  end if;
  return new;
end $$;
drop trigger if exists sync_work_order_cost_deleted on public.work_orders;
create trigger sync_work_order_cost_deleted after insert or update of deleted on public.work_orders
  for each row execute function public.sync_work_order_cost_deleted();

alter table public.work_order_costs enable row level security;
drop policy if exists work_order_costs_select on public.work_order_costs;
drop policy if exists work_order_costs_insert on public.work_order_costs;
drop policy if exists work_order_costs_update on public.work_order_costs;
drop policy if exists work_order_costs_delete on public.work_order_costs;
create policy work_order_costs_select on public.work_order_costs for select to authenticated using (public.is_admin());
create policy work_order_costs_insert on public.work_order_costs for insert to authenticated with check (public.is_admin());
create policy work_order_costs_update on public.work_order_costs for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy work_order_costs_delete on public.work_order_costs for delete to authenticated using (public.is_admin());
grant select, insert, update, delete on public.work_order_costs to authenticated;
revoke all on public.work_order_costs from anon;

-- ---------------------------------------------------------------------
-- 3. Server side: final work order number, who opened it stays fixed, and
--    completing resets the picked maintenance items (drivers cannot update schedules themselves)
-- ---------------------------------------------------------------------
create or replace function public.work_order_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtext('work_orders.wo_number'));
    if new.wo_number is null or exists (select 1 from public.work_orders w where w.wo_number = new.wo_number) then
      select coalesce(max(wo_number), 0) + 1 into new.wo_number from public.work_orders;
    end if;
    if (select auth.uid()) is not null then new.created_by := auth.uid(); end if;
    return new;
  end if;
  -- update: the number, who opened it and the unit never change; a finished work order is not reopened by a driver
  new.wo_number := old.wo_number;
  new.created_by := old.created_by;
  new.created_by_name := old.created_by_name;
  new.unit_id := old.unit_id;
  new.created_at := old.created_at;
  return new;
end $$;
revoke execute on function public.work_order_guard() from public, anon, authenticated;

drop trigger if exists work_order_guard on public.work_orders;
create trigger work_order_guard before insert or update on public.work_orders
  for each row execute function public.work_order_guard();

-- Completing: every picked service gets "last done" = completed date (and the odometer), only moved forward,
-- the same rule as a maintenance entry (apply_log_effects). Runs for admins and drivers alike.
create or replace function public.work_order_completed_effects() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status <> 'completed' or new.deleted or (tg_op = 'UPDATE' and old.status = 'completed') then
    return new;
  end if;
  update public.maintenance_schedules s set
    last_done_date = case when s.last_done_date is null or coalesce(new.completed_on, current_date) >= s.last_done_date then coalesce(new.completed_on, current_date) else s.last_done_date end,
    last_done_km   = case when new.odometer is not null and (s.last_done_km is null or new.odometer >= s.last_done_km)
                           and (s.last_done_date is null or coalesce(new.completed_on, current_date) >= s.last_done_date)
                          then new.odometer else s.last_done_km end,
    updated_at     = greatest(now(), s.updated_at)
  where s.id = any (new.schedule_ids) and s.unit_id = new.unit_id and not s.deleted;
  if new.odometer is not null then
    update public.units u set odometer = new.odometer, updated_at = greatest(now(), u.updated_at)
    where u.id = new.unit_id and (u.odometer is null or u.odometer < new.odometer);
  end if;
  return new;
end $$;
revoke execute on function public.work_order_completed_effects() from public, anon, authenticated;

drop trigger if exists work_order_completed_effects on public.work_orders;
create trigger work_order_completed_effects after insert or update on public.work_orders
  for each row execute function public.work_order_completed_effects();
