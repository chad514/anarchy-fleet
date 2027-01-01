-- fleet_70_lease_wo_header
-- SAMPLE / NOT APPLIED to the live database. Do not run this on live until Chad approves.
--
-- Lease-operator work orders and schedules use that operator's branding
-- (lease_company_settings: name, logo, address, phone, GST). Membership is
-- units.owner_id or units.report_separately, not a hard-coded unit or profile id.
--
-- Reuses the Dec 26 lease_company_settings row. Adds company_phone (blank until
-- entered). Does not invent an address, phone, GST number, or logo.
-- Members may read branding so a work order / schedule header can show it.
-- Writes stay admin or that lease admin. Drivers still cannot read costs.
-- Safe to run twice.

alter table public.lease_company_settings
  add column if not exists company_phone text not null default '';

drop policy if exists lease_company_settings_select on public.lease_company_settings;
create policy lease_company_settings_select on public.lease_company_settings for select to authenticated using (
  public.is_member()
);
