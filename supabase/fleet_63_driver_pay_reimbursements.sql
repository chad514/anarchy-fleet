-- fleet_63_driver_pay_reimbursements
-- SAMPLE: drivers can read their own fuel-card deductions and open their own pay statement.
-- Reimbursements: a driver submits a receipt (photo or PDF). Admin approves or rejects.
-- Approved amounts are added to that driver's pay statement for the pay period.
-- Apply only to a local database. Do not apply to the live project.
-- Safe to run twice.

-- Drivers may SELECT only their own deduction rows. Insert / update / delete stay admin-only.
drop policy if exists driver_pay_deductions_own_select on public.driver_pay_deductions;
create policy driver_pay_deductions_own_select on public.driver_pay_deductions
  for select to authenticated
  using (public.is_member() and driver_id = (select auth.uid()));

create table if not exists public.driver_pay_reimbursements (
  id               uuid primary key default gen_random_uuid(),
  driver_id        uuid not null references public.profiles (id) on delete cascade,
  receipt_date     date not null,
  pay_period_start date not null,
  description      text not null,
  amount           numeric(12,2) not null,
  receipt_path     text,
  status           text not null default 'pending',
  reviewed_by      uuid references public.profiles (id),
  reviewed_at      timestamptz,
  created_by       uuid references public.profiles (id) default auth.uid(),
  deleted          boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  synced_at        timestamptz not null default now(),
  constraint driver_pay_reimbursements_period_ck check (extract(day from pay_period_start) in (1, 16)),
  constraint driver_pay_reimbursements_amount_ck check (amount > 0),
  constraint driver_pay_reimbursements_status_ck check (status in ('pending', 'approved', 'rejected')),
  constraint driver_pay_reimbursements_desc_ck check (length(trim(description)) > 0)
);
create index if not exists driver_pay_reimbursements_driver_idx on public.driver_pay_reimbursements (driver_id, pay_period_start);
create index if not exists driver_pay_reimbursements_synced_idx on public.driver_pay_reimbursements (synced_at);

create or replace function public.driver_pay_reimbursement_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if not public.is_admin() then
      raise exception 'only an admin can delete a reimbursement';
    end if;
    return old;
  end if;
  if new.pay_period_start is null and new.receipt_date is not null then
    new.pay_period_start := case when extract(day from new.receipt_date) <= 15
      then date_trunc('month', new.receipt_date)::date
      else (date_trunc('month', new.receipt_date) + interval '15 days')::date end;
  end if;
  if not public.is_admin() then
    if tg_op = 'UPDATE' then
      raise exception 'only an admin can change a reimbursement';
    end if;
    if new.driver_id is distinct from (select auth.uid()) then
      raise exception 'drivers can only add their own reimbursements';
    end if;
    new.status := 'pending';
    new.reviewed_by := null;
    new.reviewed_at := null;
    new.created_by := (select auth.uid());
  end if;
  if new.receipt_path is not null and new.receipt_path <> ''
     and new.receipt_path not like ('reimbursements/' || new.driver_id::text || '/%') then
    raise exception 'receipt path must be reimbursements/<driver id>/…';
  end if;
  return new;
end $$;

drop trigger if exists driver_pay_reimbursement_guard on public.driver_pay_reimbursements;
create trigger driver_pay_reimbursement_guard
  before insert or update or delete on public.driver_pay_reimbursements
  for each row execute function public.driver_pay_reimbursement_guard();

drop trigger if exists fleet_stamp on public.driver_pay_reimbursements;
create trigger fleet_stamp before insert or update on public.driver_pay_reimbursements
  for each row execute function public.fleet_stamp();

alter table public.driver_pay_reimbursements enable row level security;
alter table public.driver_pay_reimbursements force row level security;

drop policy if exists driver_pay_reimbursements_admin_all on public.driver_pay_reimbursements;
create policy driver_pay_reimbursements_admin_all on public.driver_pay_reimbursements
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists driver_pay_reimbursements_own_select on public.driver_pay_reimbursements;
create policy driver_pay_reimbursements_own_select on public.driver_pay_reimbursements
  for select to authenticated
  using (public.is_member() and driver_id = (select auth.uid()));

drop policy if exists driver_pay_reimbursements_own_insert on public.driver_pay_reimbursements;
create policy driver_pay_reimbursements_own_insert on public.driver_pay_reimbursements
  for insert to authenticated
  with check (public.is_member() and driver_id = (select auth.uid()) and status = 'pending');

revoke all on public.driver_pay_reimbursements from anon, public;
grant select, insert, update, delete on public.driver_pay_reimbursements to authenticated;

-- Receipts: safety-files/reimbursements/<driver id>/...  that driver and admins only.
drop policy if exists safety_files_insert on storage.objects;
create policy safety_files_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'safety-files' and (public.is_admin() or (public.is_member() and (
    split_part(name, '/', 1) = 'meetings' or
    (split_part(name, '/', 1) in ('incidents', 'tickets', 'flha', 'sig', 'wallet-cards', 'loads', 'reimbursements')
      and split_part(name, '/', 2) = (select auth.uid())::text)))));
