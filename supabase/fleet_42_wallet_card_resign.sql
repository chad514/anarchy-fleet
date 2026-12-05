-- =====================================================================
-- 42. Wallet cards: signed-but-no-file cards can be signed again, and an
--     admin can reset a card so the driver signs it again.
--     NOT APPLIED on the live project. Idempotent. No data is deleted.
--
--     Why: the card was marked fully_signed but the signed picture or PDF
--     was not in storage, and wallet_card_guard locked the row so the
--     driver could never sign again.
--       1. wallet_signed_file_exists(path): is that object in safety-files?
--       2. wallet_card_guard: a fully_signed card whose signed file is
--          missing in storage is no longer locked (it is treated as
--          unsigned), so the worker can sign it again. A card whose signed
--          file exists is still locked exactly as before.
--       3. wallet_card_reset(card, reason): admin only. Puts the card back
--          to awaiting_driver (the old signed files stay in storage) and
--          writes a 'signature_reset' audit event.
--       4. wallet_card_after: a re-signature writes a new 'driver_signed'
--          audit event (and attaches the new PDF to the ticket / record).
-- =====================================================================

-- audit events: add 'signature_reset'
alter table public.wallet_card_events drop constraint if exists wallet_card_events_event_check;
alter table public.wallet_card_events add constraint wallet_card_events_event_check
  check (event in ('employer_stamped', 'driver_signed', 'signature_reset'));

-- 1. is this file really in storage? (definer so any signed-in user can ask about a path)
create or replace function public.wallet_signed_file_exists(p_path text) returns boolean
language sql stable security definer set search_path = public, storage as $$
  select p_path is not null and exists (
    select 1 from storage.objects o where o.bucket_id = 'safety-files' and o.name = p_path);
$$;
revoke all on function public.wallet_signed_file_exists(text) from public, anon;
grant execute on function public.wallet_signed_file_exists(text) to authenticated;

-- 2. guard: only lock a signature whose signed file actually exists (or when an admin reset is in progress)
create or replace function public.wallet_card_guard() returns trigger
language plpgsql set search_path = public as $$
declare v_reset boolean := coalesce(current_setting('fleet.wallet_reset', true), '') = '1';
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

    if old.status = 'fully_signed' and not v_reset
       and public.wallet_signed_file_exists(old.signed_file_path) then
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

    if new.status = 'fully_signed' and not v_reset then
      if new.driver_signed_by is distinct from new.worker_id
         or new.driver_attested is not true
         or new.driver_signed_at is null
         or new.signed_file_path is null
         or new.sha256 is null then
        raise exception 'wallet card is not fully signed';
      end if;
      -- Only the worker themselves may apply the signature.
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

-- 3. admin: put a card back to "awaiting the driver's signature"
create or replace function public.wallet_card_reset(p_id uuid, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare c public.wallet_cards;
begin
  if not public.is_admin() then raise exception 'admins only'; end if;
  select * into c from public.wallet_cards where id = p_id and not deleted;
  if not found then raise exception 'wallet card not found'; end if;
  perform set_config('fleet.wallet_reset', '1', true);
  update public.wallet_cards
     set status = 'awaiting_driver', driver_signed_by = null, driver_signed_at = null,
         driver_attested = false, signed_file_path = null, sha256 = null
   where id = p_id;
  perform set_config('fleet.wallet_reset', '', true);
  insert into public.wallet_card_events (wallet_card_id, event, actor_id, at, sha256, notes)
  values (p_id, 'signature_reset', (select auth.uid()), now(), c.sha256,
          left('reset so the driver can sign again' || coalesce(' (' || nullif(p_reason, '') || ')', '')
               || '; previous signed file ' || coalesce(c.signed_file_path, 'none') || ' kept in storage', 500));
end $$;
revoke all on function public.wallet_card_reset(uuid, text) from public, anon;
grant execute on function public.wallet_card_reset(uuid, text) to authenticated;

-- 4. audit + attach: also when a card is signed again (new signed file), not only the first time
create or replace function public.wallet_card_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and new.employer_signed_by is not null then
    insert into public.wallet_card_events (wallet_card_id, event, actor_id, at, notes)
    values (new.id, 'employer_stamped', new.employer_signed_by, coalesce(new.employer_signed_at, now()), 'employer line stamped');
  end if;

  if tg_op = 'UPDATE' and new.status = 'fully_signed'
     and (old.status is distinct from 'fully_signed' or old.signed_file_path is distinct from new.signed_file_path) then
    insert into public.wallet_card_events (wallet_card_id, event, actor_id, at, sha256, notes)
    values (new.id, 'driver_signed', new.driver_signed_by, coalesce(new.driver_signed_at, now()), new.sha256,
            case when old.status = 'fully_signed' then 'worker line signed again (previous signed file was missing)' else 'worker line signed' end);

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
