-- fleet_59_driver_pay_deductions
-- SAMPLE v85 (Chad, Dec 21): pay statement GST + deductions. Drivers use a fuel card; the card charges (full amount, GST included)
-- come off their pay for the pay period. A fuel statement that arrives after pay is moved to the next pay period.
--
--   driver_pay_deductions: one deduction per row, tied to the driver and the pay period it comes off
--   (pay_period_start = the 1st for the 1st-15th pay, or the 16th for the 16th-end pay; a whole-month statement takes both).
--   Admin only: full access for admins, no access for drivers (the pay statement is admin-only).
--   deleted / updated_at / synced_at are the app's usual sync columns (soft delete, last-write-wins, pull cursor).
-- Safe to run twice. NOT applied to the live database (sample only).

create table if not exists public.driver_pay_deductions (
  id               uuid primary key default gen_random_uuid(),
  driver_id        uuid not null references public.profiles (id) on delete cascade,
  pay_period_start date not null,
  amount           numeric(12,2) not null,
  type             text not null default 'Fuel card',
  note             text,
  created_by       uuid references public.profiles (id) default auth.uid(),
  deleted          boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  synced_at        timestamptz not null default now(),
  constraint driver_pay_deductions_period_ck check (extract(day from pay_period_start) in (1, 16)),
  constraint driver_pay_deductions_amount_ck check (amount > 0)
);
create index if not exists driver_pay_deductions_driver_idx on public.driver_pay_deductions (driver_id, pay_period_start);
create index if not exists driver_pay_deductions_synced_idx on public.driver_pay_deductions (synced_at);

drop trigger if exists fleet_stamp on public.driver_pay_deductions;
create trigger fleet_stamp before insert or update on public.driver_pay_deductions
  for each row execute function public.fleet_stamp();

alter table public.driver_pay_deductions enable row level security;
alter table public.driver_pay_deductions force row level security;
drop policy if exists driver_pay_deductions_admin_all on public.driver_pay_deductions;
create policy driver_pay_deductions_admin_all on public.driver_pay_deductions
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

revoke all on public.driver_pay_deductions from anon, public;
grant select, insert, update, delete on public.driver_pay_deductions to authenticated;
