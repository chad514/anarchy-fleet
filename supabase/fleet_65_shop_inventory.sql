-- fleet_65_shop_inventory
-- SAMPLE: admin-only shop inventory for parts and serviced items bought but not tied to a unit yet.
-- Shop inventory never goes on a work order until it is actually used on a job.
-- Apply only to a local database. Do not apply to the live project.
-- Safe to run twice.
--
-- ONLY ADDS two tables (nothing existing changes):
--   1. public.shop_inventory         item, part number, serial, qty, supplier, invoice, dates,
--                                    location / notes (free text, no prices), status, receipt paths.
--   2. public.shop_inventory_costs   unit_cost, gst, extra_fees, total. Admin-only, same pattern as
--                                    work_order_costs. Drivers never read this table.
-- RLS: company admin only (public.is_admin()). Drivers and lease admins see nothing.
-- Receipts: safety-files inventory/<id>/...  Existing safety-files policies already let only
-- admins read or write a folder that is not docs/, meetings/, or the caller's own uid, so no
-- new storage policy is required.

-- ---------------------------------------------------------------------
-- 1. shop_inventory (admin only; no dollar amounts)
-- ---------------------------------------------------------------------
create table if not exists public.shop_inventory (
  id                     uuid primary key default gen_random_uuid(),
  item                   text not null,
  part_number            text,
  serial                 text,
  qty                    numeric(12, 2) not null default 1,
  supplier               text,
  invoice_number         text,
  purchase_date          date,
  location               text,                                                      -- free text, no prices
  notes                  text,                                                      -- free text, no prices
  status                 text not null default 'in_stock',
  used_on_work_order_id  uuid references public.work_orders (id) on delete set null,
  file_paths             text[] not null default '{}',                              -- receipts: safety-files inventory/<id>/...
  created_by             uuid default auth.uid() references public.profiles (id) on delete set null,
  deleted                boolean not null default false,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  synced_at              timestamptz not null default now()
);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'shop_inventory_status_chk') then
    alter table public.shop_inventory add constraint shop_inventory_status_chk
      check (status in ('in_stock', 'used', 'returned'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'shop_inventory_item_chk') then
    alter table public.shop_inventory add constraint shop_inventory_item_chk
      check (length(trim(item)) > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'shop_inventory_qty_chk') then
    alter table public.shop_inventory add constraint shop_inventory_qty_chk
      check (qty > 0);
  end if;
end $$;

create index if not exists shop_inventory_synced_idx on public.shop_inventory (synced_at);
create index if not exists shop_inventory_status_idx on public.shop_inventory (status);
create index if not exists shop_inventory_wo_idx     on public.shop_inventory (used_on_work_order_id);

drop trigger if exists fleet_stamp on public.shop_inventory;
create trigger fleet_stamp before insert or update on public.shop_inventory
  for each row execute function public.fleet_stamp();

create or replace function public.shop_inventory_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if (select auth.uid()) is not null then new.created_by := auth.uid(); end if;
    return new;
  end if;
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  return new;
end $$;
revoke execute on function public.shop_inventory_guard() from public, anon, authenticated;

drop trigger if exists shop_inventory_guard on public.shop_inventory;
create trigger shop_inventory_guard before insert or update on public.shop_inventory
  for each row execute function public.shop_inventory_guard();

alter table public.shop_inventory enable row level security;

drop policy if exists shop_inventory_select on public.shop_inventory;
drop policy if exists shop_inventory_insert on public.shop_inventory;
drop policy if exists shop_inventory_update on public.shop_inventory;
drop policy if exists shop_inventory_delete on public.shop_inventory;
create policy shop_inventory_select on public.shop_inventory for select to authenticated using (public.is_admin());
create policy shop_inventory_insert on public.shop_inventory for insert to authenticated with check (public.is_admin());
create policy shop_inventory_update on public.shop_inventory for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy shop_inventory_delete on public.shop_inventory for delete to authenticated using (public.is_admin());

revoke all on public.shop_inventory from anon, public, authenticated;
grant select, insert, update, delete on public.shop_inventory to authenticated;

-- ---------------------------------------------------------------------
-- 2. shop_inventory_costs (admin only)
-- ---------------------------------------------------------------------
create table if not exists public.shop_inventory_costs (
  id          uuid primary key references public.shop_inventory (id) on delete cascade,
  unit_cost   numeric(12, 2),
  gst         numeric(12, 2),
  extra_fees  numeric(12, 2),
  total       numeric(12, 2),
  deleted     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  synced_at   timestamptz not null default now()
);
create index if not exists shop_inventory_costs_synced_idx on public.shop_inventory_costs (synced_at);

drop trigger if exists fleet_stamp on public.shop_inventory_costs;
create trigger fleet_stamp before insert or update on public.shop_inventory_costs
  for each row execute function public.fleet_stamp();

create or replace function public.sync_shop_inventory_cost_deleted() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.deleted and (tg_op = 'INSERT' or not old.deleted) then
    update public.shop_inventory_costs
       set deleted = true, updated_at = greatest(now(), updated_at)
     where id = new.id and not deleted;
  end if;
  return new;
end $$;

drop trigger if exists sync_shop_inventory_cost_deleted on public.shop_inventory;
create trigger sync_shop_inventory_cost_deleted after insert or update of deleted on public.shop_inventory
  for each row execute function public.sync_shop_inventory_cost_deleted();

alter table public.shop_inventory_costs enable row level security;

drop policy if exists shop_inventory_costs_select on public.shop_inventory_costs;
drop policy if exists shop_inventory_costs_insert on public.shop_inventory_costs;
drop policy if exists shop_inventory_costs_update on public.shop_inventory_costs;
drop policy if exists shop_inventory_costs_delete on public.shop_inventory_costs;
create policy shop_inventory_costs_select on public.shop_inventory_costs for select to authenticated using (public.is_admin());
create policy shop_inventory_costs_insert on public.shop_inventory_costs for insert to authenticated with check (public.is_admin());
create policy shop_inventory_costs_update on public.shop_inventory_costs for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy shop_inventory_costs_delete on public.shop_inventory_costs for delete to authenticated using (public.is_admin());

revoke all on public.shop_inventory_costs from anon, public, authenticated;
grant select, insert, update, delete on public.shop_inventory_costs to authenticated;
