create extension if not exists pgcrypto;

-- Allow an admin to add a worker before their email / login is known.
-- The profile still uses an auth.users row (so existing delete/cascade and
-- RLS keep working) but the email can be empty. Chad can add the email later
-- and use Send sign-in email / Copy sign-in link to create the login.
-- Idempotent.

create unique index if not exists profiles_email_uidx
  on public.profiles (lower(email))
  where email is not null and email <> '' and not deleted;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  inv public.invites%rowtype;
  no_admin boolean;
begin
  perform pg_advisory_xact_lock(4242);
  select not exists (select 1 from public.profiles where role = 'admin' and active and not deleted) into no_admin;
  if new.email is not null then
    select * into inv from public.invites where email = lower(new.email);
  end if;
  insert into public.profiles (id, email, full_name, role, active)
  values (
    new.id,
    lower(new.email),
    coalesce(nullif(inv.full_name, ''), nullif(new.raw_user_meta_data ->> 'full_name', ''), nullif(split_part(new.email, '@', 1), '')),
    case when no_admin then 'admin' else coalesce(inv.role, 'employee') end,
    no_admin or inv.email is not null
  )
  on conflict (id) do update
    set email = coalesce(nullif(lower(excluded.email), ''), public.profiles.email),
        full_name = coalesce(nullif(public.profiles.full_name, ''), excluded.full_name),
        updated_at = now(),
        synced_at = now();
  if inv.email is not null then
    delete from public.invites where email = inv.email;
  end if;
  return new;
end $$;

create or replace function public.admin_create_worker(p_full_name text, p_role text default 'employee')
returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := gen_random_uuid();
  rec public.profiles%rowtype;
  r text := case when p_role = 'admin' then 'admin' else 'employee' end;
begin
  if not public.is_admin() then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
  if p_full_name is null or btrim(p_full_name) = '' then
    raise exception 'A name is required.' using errcode = '22023';
  end if;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    email_change_token_current, email_change_confirm_status,
    is_sso_user, is_anonymous
  ) values (
    '00000000-0000-0000-0000-000000000000',
    uid,
    'authenticated', 'authenticated',
    null,
    crypt(encode(gen_random_bytes(24), 'hex'), gen_salt('bf')),
    null,
    '{"provider":"email","providers":["email"]}'::jsonb,
    jsonb_build_object('full_name', btrim(p_full_name)),
    now(), now(),
    '', '', '', '',
    '', 0,
    false, false
  );

  update public.profiles
     set full_name = btrim(p_full_name),
         role      = r,
         active    = true,
         email     = null,
         updated_at = now(),
         synced_at  = now()
   where id = uid
  returning * into rec;

  if rec.id is null then
    raise exception 'Could not create the worker profile.';
  end if;
  return rec;
end $$;

revoke all on function public.admin_create_worker(text, text) from public, anon;
grant execute on function public.admin_create_worker(text, text) to authenticated;
