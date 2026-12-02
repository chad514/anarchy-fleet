-- =====================================================================
-- 24. Supervisor sign-off on tickets and training records
--     Image lives in the private safety-files bucket under signoffs/.
--     Separate from tickets.verified (admin checked the original card).
-- =====================================================================
alter table public.tickets add column if not exists signoff_path text;
alter table public.tickets add column if not exists signoff_on date;
alter table public.tickets add column if not exists signoff_label text;
alter table public.training_records add column if not exists signoff_path text;
alter table public.training_records add column if not exists signoff_on date;
alter table public.training_records add column if not exists signoff_label text;

