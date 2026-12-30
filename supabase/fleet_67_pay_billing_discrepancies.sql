-- fleet_67_pay_billing_discrepancies
-- SAMPLE v117. NOT APPLIED to the live database. Do not run this on live until Chad approves.
-- Name does not collide with fleet_65 (shop inventory) or fleet_66 (pay basis).
--
-- When a client's approved billing comes in lower than the pay base a ticket was paid out on,
-- the office records that approved amount here. The app then shows a pending billing adjustment
-- on the admin driver pay page only. It is not a deduction until an admin approves it.
-- Drivers never read this table (no client billing, no FSC, no client rates).
-- Safe to run twice.

create table if not exists public.pay_billing_discrepancies (
  id                 uuid primary key default gen_random_uuid(),
  driver_id          uuid not null references public.profiles (id) on delete cascade,
  ticket_id          uuid not null references public.load_tickets (id) on delete cascade,
  pay_period_start   date not null,
  paid_base          numeric(12,2) not null,   -- ticket pay base the driver was paid on (pre-FSC)
  approved_billing   numeric(12,2) not null,   -- client's approved billing for that ticket (pre-FSC)
  deduct_amount      numeric(12,2) not null,   -- driver pay subject to approval
  status             text not null default 'pending',
  deduction_id       uuid references public.driver_pay_deductions (id) on delete set null,
  note               text,
  created_by         uuid references public.profiles (id) default auth.uid(),
  reviewed_by        uuid references public.profiles (id),
  reviewed_at        timestamptz,
  deleted            boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  synced_at          timestamptz not null default now(),
  constraint pay_billing_discrepancies_period_ck check (extract(day from pay_period_start) in (1, 16)),
  constraint pay_billing_discrepancies_status_ck check (status in ('pending', 'approved')),
  constraint pay_billing_discrepancies_paid_ck check (paid_base >= 0),
  constraint pay_billing_discrepancies_approved_ck check (approved_billing >= 0),
  constraint pay_billing_discrepancies_deduct_ck check (deduct_amount > 0),
  constraint pay_billing_discrepancies_lower_ck check (approved_billing < paid_base)
);
create index if not exists pay_billing_discrepancies_driver_idx on public.pay_billing_discrepancies (driver_id, pay_period_start);
create index if not exists pay_billing_discrepancies_ticket_idx on public.pay_billing_discrepancies (ticket_id);
create index if not exists pay_billing_discrepancies_synced_idx on public.pay_billing_discrepancies (synced_at);
create unique index if not exists pay_billing_discrepancies_ticket_live_uidx
  on public.pay_billing_discrepancies (ticket_id) where deleted = false;

drop trigger if exists fleet_stamp on public.pay_billing_discrepancies;
create trigger fleet_stamp before insert or update on public.pay_billing_discrepancies
  for each row execute function public.fleet_stamp();

alter table public.pay_billing_discrepancies enable row level security;
alter table public.pay_billing_discrepancies force row level security;
drop policy if exists pay_billing_discrepancies_admin_all on public.pay_billing_discrepancies;
create policy pay_billing_discrepancies_admin_all on public.pay_billing_discrepancies
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.pay_billing_discrepancies from anon, public;
grant select, insert, update, delete on public.pay_billing_discrepancies to authenticated;
