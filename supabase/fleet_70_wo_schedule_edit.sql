-- fleet_70_wo_schedule_edit
-- NOT APPLIED to the live database. Do not run this on live until Chad approves.
--
-- Chad: "Can you add an edit button to the completed work orders or service
-- schedule if they need to go in and change hours or add something."
--
-- Records who last edited a work order or a maintenance schedule.
-- updated_at already exists on both tables. No prices. Drivers may see who
-- edited and when. Safe to run twice.

alter table public.work_orders add column if not exists updated_by uuid references public.profiles (id) on delete set null;
alter table public.maintenance_schedules add column if not exists updated_by uuid references public.profiles (id) on delete set null;
