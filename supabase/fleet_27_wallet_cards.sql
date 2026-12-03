-- =====================================================================
-- 27. WorkHub wallet cards: employer-stamped PDFs awaiting the driver's
--     own signature on the left-hand (worker) line. Audit events are
--     append-only and written by triggers. Signed PDFs live in the
--     private safety-files bucket under wallet-cards/<worker_id>/.
--     Idempotent.
-- =====================================================================

alter table public.training_records add column if not exists file_paths text[] not null default '{}';
alter table public.tickets          add column if not exists file_paths text[] not null default '{}';

create table if not exists public.wallet_cards (
  id                   uuid primary key default gen_random_uuid(),
  worker_id            uuid not null references public.profiles (id) on delete cascade,
  ticket_id            uuid references public.tickets (id) on delete set null,
  training_record_id   uuid references public.training_records (id) on delete set null,
  title                text not null,
  ticket_type          text,
  issuer               text,
  certificate_number   text,
  issued_on            date,
  expires_on           date,
  source               text not null default 'workhub',
  employer_file_path   text,
  signed_file_path     text,
  preview_path         text,
  status               text not null default 'awaiting_driver'
                         check (status in ('awaiting_driver', 'fully_signed')),
  employer_signed_by   uuid references public.profiles (id) on delete set null,
  employer_signed_at   timestamptz,
  driver_signed_by     uuid references public.profiles (id) on delete set null,
  driver_signed_at     timestamptz,
  driver_attested      boolean not null default false,
  sha256               text,
  deleted              boolean not null default false,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  synced_at            timestamptz not null default now(),
  created_by           uuid default auth.uid() references public.profiles (id) on delete set null
);

create table if not exists public.wallet_card_events (
  id             uuid primary key default gen_random_uuid(),
  wallet_card_id uuid not null references public.wallet_cards (id) on delete cascade,
  event          text not null check (event in ('employer_stamped', 'driver_signed')),
  actor_id       uuid references public.profiles (id) on delete set null,
  at             timestamptz not null default now(),
  sha256         text,
  notes          text
);

create index if not exists wallet_cards_synced_idx   on public.wallet_cards (synced_at);
create index if not exists wallet_cards_worker_idx   on public.wallet_cards (worker_id);
create index if not exists wallet_cards_status_idx   on public.wallet_cards (status) where not deleted;
create index if not exists wallet_cards_ticket_idx   on public.wallet_cards (ticket_id);
create index if not exists wallet_cards_training_idx on public.wallet_cards (training_record_id);
create index if not exists wallet_card_events_card_idx on public.wallet_card_events (wallet_card_id, at);

drop trigger if exists fleet_stamp on public.wallet_cards;
create trigger fleet_stamp before insert or update on public.wallet_cards
  for each row execute function public.fleet_stamp();

-- Only the worker (auth.uid() = worker_id) may move a card to fully_signed
-- or write driver signature fields. Admins may load / edit metadata but
-- cannot sign the worker line for someone else. Re-sync of an already
-- signed row is allowed if the signature fields do not change.
create or replace function public.wallet_card_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if not public.is_admin() then
      new.worker_id := old.worker_id;
      new.created_by := old.created_by;
      new.employer_file_path := old.employer_file_path;
      new.employer_signed_by := old.employer_signed_by;
      new.employer_signed_at := old.employer_signed_at;
      new.ticket_id := old.ticket_id;
      new.training_record_id := old.training_record_id;
      new.title := old.title;
      new.ticket_type := old.ticket_type;
      new.certificate_number := old.certificate_number;
      new.source := old.source;
      new.preview_path := old.preview_path;
    end if;

    if old.status = 'fully_signed' then
      -- Keep a completed signature stable (last-write-wins sync must not
      -- overwrite it with an older awaiting_driver copy).
      new.status := 'fully_signed';
      new.driver_signed_by := old.driver_signed_by;
      new.driver_signed_at := old.driver_signed_at;
      new.driver_attested := old.driver_attested;
      new.signed_file_path := old.signed_file_path;
      new.sha256 := old.sha256;
      return new;
    end if;

    if new.status = 'fully_signed' then
      if new.driver_signed_by is distinct from new.worker_id
         or new.driver_attested is not true
         or new.driver_signed_at is null
         or new.signed_file_path is null
         or new.sha256 is null then
        raise exception 'wallet card is not fully signed';
      end if;
      -- Only the worker themselves may apply the first signature.
      if (select auth.uid()) is distinct from new.worker_id then
        raise exception 'only the worker can sign the worker line';
      end if;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists wallet_card_guard on public.wallet_cards;
create trigger wallet_card_guard before insert or update on public.wallet_cards
  for each row execute function public.wallet_card_guard();

-- Append-only audit + attach the signed PDF to the linked ticket / training record.
create or replace function public.wallet_card_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and new.employer_signed_by is not null then
    insert into public.wallet_card_events (wallet_card_id, event, actor_id, at, notes)
    values (new.id, 'employer_stamped', new.employer_signed_by, coalesce(new.employer_signed_at, now()), 'employer line stamped');
  end if;

  if tg_op = 'UPDATE' and new.status = 'fully_signed' and (old.status is distinct from 'fully_signed') then
    insert into public.wallet_card_events (wallet_card_id, event, actor_id, at, sha256, notes)
    values (new.id, 'driver_signed', new.driver_signed_by, coalesce(new.driver_signed_at, now()), new.sha256, 'worker line signed');

    if new.ticket_id is not null and new.signed_file_path is not null then
      update public.tickets
         set file_paths = case
               when new.signed_file_path = any (coalesce(file_paths, '{}')) then file_paths
               else coalesce(file_paths, '{}') || new.signed_file_path
             end,
             updated_at = now(),
             synced_at = now()
       where id = new.ticket_id;
    end if;
    if new.training_record_id is not null and new.signed_file_path is not null then
      update public.training_records
         set file_paths = case
               when new.signed_file_path = any (coalesce(file_paths, '{}')) then file_paths
               else coalesce(file_paths, '{}') || new.signed_file_path
             end,
             updated_at = now(),
             synced_at = now()
       where id = new.training_record_id;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists wallet_card_after on public.wallet_cards;
create trigger wallet_card_after after insert or update on public.wallet_cards
  for each row execute function public.wallet_card_after();

alter table public.wallet_cards enable row level security;
alter table public.wallet_card_events enable row level security;

drop policy if exists wallet_cards_read on public.wallet_cards;
drop policy if exists wallet_cards_insert on public.wallet_cards;
drop policy if exists wallet_cards_update on public.wallet_cards;
drop policy if exists wallet_cards_delete on public.wallet_cards;
create policy wallet_cards_read on public.wallet_cards for select to authenticated
  using (public.is_admin() or (public.is_member() and worker_id = (select auth.uid())));
create policy wallet_cards_insert on public.wallet_cards for insert to authenticated
  with check (public.is_admin());
-- Workers may update only their own awaiting card (the guard enforces the
-- signed-fields contract). Admins may update metadata / pull-sync rows.
create policy wallet_cards_update on public.wallet_cards for update to authenticated
  using (
    public.is_admin()
    or (public.is_member() and worker_id = (select auth.uid()) and not deleted)
  )
  with check (
    public.is_admin()
    or (public.is_member() and worker_id = (select auth.uid()))
  );
create policy wallet_cards_delete on public.wallet_cards for delete to authenticated
  using (public.is_admin());

drop policy if exists wallet_card_events_read on public.wallet_card_events;
drop policy if exists wallet_card_events_insert on public.wallet_card_events;
drop policy if exists wallet_card_events_update on public.wallet_card_events;
drop policy if exists wallet_card_events_delete on public.wallet_card_events;
create policy wallet_card_events_read on public.wallet_card_events for select to authenticated
  using (
    public.is_admin()
    or (public.is_member() and exists (
          select 1 from public.wallet_cards c
           where c.id = wallet_card_id and c.worker_id = (select auth.uid())
        ))
  );
-- No insert/update/delete policies for authenticated: events are trigger-written.

grant select, insert, update, delete on public.wallet_cards to authenticated;
grant select on public.wallet_card_events to authenticated;
revoke all on public.wallet_cards, public.wallet_card_events from anon;
revoke insert, update, delete on public.wallet_card_events from authenticated, anon, public;

revoke execute on function public.wallet_card_guard(), public.wallet_card_after() from public, anon, authenticated;

-- Storage: wallet-cards/<worker_id>/... is readable by that worker and admins;
-- writable by that worker (new signed PDF) and by admins (employer PDF + preview).
drop policy if exists safety_files_read   on storage.objects;
drop policy if exists safety_files_insert on storage.objects;
drop policy if exists safety_files_update on storage.objects;
drop policy if exists safety_files_delete on storage.objects;
create policy safety_files_read on storage.objects for select to authenticated using (
  bucket_id = 'safety-files' and (public.is_admin() or (public.is_member() and (
    split_part(name, '/', 1) in ('docs', 'meetings') or split_part(name, '/', 2) = (select auth.uid())::text))));
create policy safety_files_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'safety-files' and (public.is_admin() or (public.is_member() and (
    split_part(name, '/', 1) = 'meetings' or
    (split_part(name, '/', 1) in ('incidents', 'tickets', 'flha', 'sig', 'wallet-cards') and split_part(name, '/', 2) = (select auth.uid())::text)))));
create policy safety_files_update on storage.objects for update to authenticated using (bucket_id = 'safety-files' and public.is_admin());
create policy safety_files_delete on storage.objects for delete to authenticated using (bucket_id = 'safety-files' and public.is_admin());
