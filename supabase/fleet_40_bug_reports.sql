-- fleet_40_bug_reports
-- Applied to live on 2026-12-05 with Chad's approval (email left off for now).
--
-- Adds a simple "Report a bug" table and a private screenshot bucket. Only ADDS:
--   1. public.bug_reports             a signed-in user can insert and read their own report;
--                                     an admin can read every report and mark it open or fixed.
--   2. storage bucket bug-reports     private; screenshots live at bugs/<user id>/<report id>.jpg.
-- The send-bug-report edge function (written, NOT deployed, email is off) would email chad@justall.ca after a
-- report is saved. It needs a Resend API key — see the function comments.
-- Safe to run twice.

-- ---------------------------------------------------------------------
-- 1. bug_reports
-- ---------------------------------------------------------------------
create table if not exists public.bug_reports (
  id               uuid primary key default gen_random_uuid(),
  reported_by      uuid not null references public.profiles (id),
  reporter_name    text,
  reporter_email   text,
  title            text,
  what_went_wrong  text not null,
  steps            text,
  page             text,
  app_version      text,
  device           text,
  screenshot_path  text,
  status           text not null default 'open',
  resolved_by      uuid references public.profiles (id),
  resolved_at      timestamptz,
  emailed_at       timestamptz,
  email_error      text,
  deleted          boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  synced_at        timestamptz not null default now()
);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'bug_reports_status_chk') then
    alter table public.bug_reports add constraint bug_reports_status_chk check (status in ('open', 'fixed'));
  end if;
end $$;

create index if not exists bug_reports_synced_idx on public.bug_reports (synced_at);
create index if not exists bug_reports_reported_by_idx on public.bug_reports (reported_by);
create index if not exists bug_reports_status_idx on public.bug_reports (status);

-- Keep the reporter, the write-once fields and emailed_at honest. Admins may only change status.
create or replace function public.bug_report_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('fleet.deleting_profile', true), '') = '1' or (select auth.uid()) is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'INSERT' then
    new.reported_by := auth.uid();
    new.status := 'open';
    new.resolved_by := null;
    new.resolved_at := null;
    new.emailed_at := null;
    new.email_error := null;
    new.deleted := coalesce(new.deleted, false);
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Bug reports cannot be hard-deleted from the app' using errcode = '42501';
  end if;
  -- The edge function (service role, auth.uid() is null) may set emailed_at above.
  -- Signed-in users may not change who sent it, the write-up, or the email flag.
  new.id := old.id;
  new.reported_by := old.reported_by;
  new.reporter_name := old.reporter_name;
  new.reporter_email := old.reporter_email;
  new.title := old.title;
  new.what_went_wrong := old.what_went_wrong;
  new.steps := old.steps;
  new.page := old.page;
  new.app_version := old.app_version;
  new.device := old.device;
  new.screenshot_path := old.screenshot_path;
  new.created_at := old.created_at;
  new.emailed_at := old.emailed_at;
  new.email_error := old.email_error;
  if public.is_admin() then
    if new.status not in ('open', 'fixed') then new.status := old.status; end if;
    if new.status = 'fixed' then
      new.resolved_by := coalesce(new.resolved_by, auth.uid());
      new.resolved_at := coalesce(new.resolved_at, now());
    else
      new.resolved_by := null;
      new.resolved_at := null;
    end if;
    return new;
  end if;
  raise exception 'Only an admin can update a bug report' using errcode = '42501';
end $$;
revoke execute on function public.bug_report_guard() from public, anon, authenticated;

drop trigger if exists fleet_stamp on public.bug_reports;
create trigger fleet_stamp before insert or update on public.bug_reports
  for each row execute function public.fleet_stamp();

drop trigger if exists bug_reports_guard on public.bug_reports;
create trigger bug_reports_guard before insert or update or delete on public.bug_reports
  for each row execute function public.bug_report_guard();

alter table public.bug_reports enable row level security;

drop policy if exists bug_reports_read on public.bug_reports;
create policy bug_reports_read on public.bug_reports for select to authenticated
  using (public.is_admin() or (public.is_member() and reported_by = (select auth.uid())));

drop policy if exists bug_reports_insert on public.bug_reports;
create policy bug_reports_insert on public.bug_reports for insert to authenticated
  with check (public.is_member() and reported_by = (select auth.uid()) and status = 'open' and not deleted);

drop policy if exists bug_reports_update on public.bug_reports;
create policy bug_reports_update on public.bug_reports for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.bug_reports from anon, public, authenticated;
grant select, insert, update on public.bug_reports to authenticated;

-- ---------------------------------------------------------------------
-- 2. private screenshot bucket
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bug-reports', 'bug-reports', false, 5242880, array['image/jpeg', 'image/png'])
on conflict (id) do nothing;

drop policy if exists bug_reports_files_read on storage.objects;
create policy bug_reports_files_read on storage.objects for select to authenticated
  using (
    bucket_id = 'bug-reports'
    and (
      public.is_admin()
      or (public.is_member() and split_part(name, '/', 1) = 'bugs' and split_part(name, '/', 2) = (select auth.uid())::text)
    )
  );

drop policy if exists bug_reports_files_insert on storage.objects;
create policy bug_reports_files_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'bug-reports'
    and public.is_member()
    and split_part(name, '/', 1) = 'bugs'
    and split_part(name, '/', 2) = (select auth.uid())::text
  );

drop policy if exists bug_reports_files_update on storage.objects;
create policy bug_reports_files_update on storage.objects for update to authenticated
  using (bucket_id = 'bug-reports' and public.is_admin());

drop policy if exists bug_reports_files_delete on storage.objects;
create policy bug_reports_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'bug-reports' and public.is_admin());
