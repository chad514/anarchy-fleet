-- =====================================================================
-- 28. Kelt rate matching: pad LSDs (including short forms like 11-31 / 1-14), and treat ticket customer
--     "Kelt" as the existing "Kelt Exploration Ltd" card in the matcher
--     only. Does not rename tickets or cards. Also: there is no default
--     per-m³ rate (default hourly / wait / chain-up may still apply).
--     Idempotent.
-- =====================================================================

create or replace function public.rate_loc_parts(s text)
returns text[]
language plpgsql
immutable
parallel safe
set search_path = public as $$
declare
  t text := lower(regexp_replace(btrim(coalesce(s, '')), '\s+', '', 'g'));
  mer text := '';
  body text := t;
  m text[];
  parts text[];
  widths int[] := array[2, 2, 3, 2];
  i int;
  out text[] := '{}';
begin
  if t = '' then return null; end if;
  m := regexp_match(t, '^(.+)w([1-6])$');
  if m is not null then
    body := rtrim(m[1], '-');
    mer := 'w' || m[2];
  end if;
  parts := array_remove(string_to_array(body, '-'), '');
  if parts is null or array_length(parts, 1) is null or array_length(parts, 1) > 4 then
    return null;
  end if;
  for i in 1..array_length(parts, 1) loop
    if parts[i] !~ '^\d{1,3}$' then return null; end if;
    out := out || lpad(parts[i], widths[i], '0');
  end loop;
  if mer <> '' then out := out || mer; end if;
  return out;
end $$;

create or replace function public.rate_loc_key(s text)
returns text
language plpgsql
immutable
parallel safe
set search_path = public as $$
declare
  p text[] := public.rate_loc_parts(s);
  mer text;
  lastn int;
begin
  if p is null then return lower(btrim(coalesce(s, ''))); end if;
  lastn := array_length(p, 1);
  if p[lastn] ~ '^w[1-6]$' then
    mer := p[lastn];
    if lastn = 1 then return mer; end if;
    return array_to_string(p[1:lastn-1], '-') || mer;
  end if;
  return array_to_string(p, '-');
end $$;

create or replace function public.rate_loc_match(a text, b text)
returns boolean
language plpgsql
immutable
parallel safe
set search_path = public as $$
declare
  pa text[] := public.rate_loc_parts(a);
  pb text[] := public.rate_loc_parts(b);
  a_mer text := '';
  b_mer text := '';
  a_n text[];
  b_n text[];
  na int;
  nb int;
  n int;
  i int;
begin
  if pa is null or pb is null then
    return public.rate_loc_key(a) = public.rate_loc_key(b);
  end if;
  na := array_length(pa, 1); nb := array_length(pb, 1);
  if pa[na] ~ '^w[1-6]$' then a_mer := pa[na]; a_n := pa[1:na-1]; else a_n := pa; end if;
  if pb[nb] ~ '^w[1-6]$' then b_mer := pb[nb]; b_n := pb[1:nb-1]; else b_n := pb; end if;
  if a_mer <> '' and b_mer <> '' and a_mer <> b_mer then return false; end if;
  n := least(coalesce(array_length(a_n, 1), 0), coalesce(array_length(b_n, 1), 0));
  if n < 1 then return false; end if;
  for i in 1..n loop
    if a_n[i] <> b_n[i] then return false; end if;
  end loop;
  return true;
end $$;


create or replace function public.rate_customer_key(s text)
returns text
language sql
immutable
parallel safe
set search_path = public as $$
  select case lower(btrim(coalesce(s, '')))
    when 'kelt' then 'kelt exploration ltd'
    else lower(btrim(coalesce(s, '')))
  end;
$$;

revoke execute on function public.rate_loc_parts(text), public.rate_loc_key(text), public.rate_loc_match(text, text), public.rate_customer_key(text) from public, anon;
grant execute on function public.rate_loc_parts(text), public.rate_loc_key(text), public.rate_loc_match(text, text), public.rate_customer_key(text) to authenticated;

create or replace function public.load_ticket_guard() returns trigger
language plpgsql set search_path = public as $$
declare
  r record;
  ok boolean := false;
begin
  if coalesce(current_setting('fleet.deleting_profile', true), '') = '1' then return new; end if;
  if not public.is_admin() then
    new.status := 'submitted'; new.approved_by := null; new.approved_at := null;
  elsif new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    select basis, rate_m3, rate_hour into r from public.load_ticket_rates where id = new.id and not deleted;
    if not found then
      select basis, rate_m3, rate_hour into r
      from public.lane_rates
      where not deleted
        and public.rate_customer_key(customer) = public.rate_customer_key(new.customer)
        and (from_key = '' or (nullif(btrim(coalesce(new.from_location, '')), '') is not null and public.rate_loc_match(from_location, new.from_location)))
        and (to_key   = '' or (nullif(btrim(coalesce(new.to_location, '')),   '') is not null and public.rate_loc_match(to_location, new.to_location)))
        and new.axles is not null and axles = new.axles
      order by
        (case
           when from_key <> '' and to_key <> '' then 3
           when from_key <> '' or  to_key <> '' then 2
           else 1 end) desc,
        effective_date desc nulls last,
        created_at desc
      limit 1;
    end if;
    if not found then
      select basis, rate_m3, rate_hour into r
      from public.lane_rates
      where not deleted
        and public.rate_customer_key(customer) = public.rate_customer_key(new.customer)
        and (from_key = '' or (nullif(btrim(coalesce(new.from_location, '')), '') is not null and public.rate_loc_match(from_location, new.from_location)))
        and (to_key   = '' or (nullif(btrim(coalesce(new.to_location, '')),   '') is not null and public.rate_loc_match(to_location, new.to_location)))
        and axles is null
      order by
        (case
           when from_key <> '' and to_key <> '' then 3
           when from_key <> '' or  to_key <> '' then 2
           else 1 end) desc,
        effective_date desc nulls last,
        created_at desc
      limit 1;
    end if;
    if not found and new.axles is not null and nullif(btrim(coalesce(new.customer, '')), '') is not null then
      select basis, rate_m3, rate_hour into r from public.customer_axle_rates
       where not deleted and public.rate_customer_key(customer) = public.rate_customer_key(new.customer) and axles = new.axles;
    end if;
    if not found and nullif(btrim(coalesce(new.customer, '')), '') is not null then
      select basis, rate_m3, rate_hour into r from public.customer_rates
       where not deleted and not is_default and public.rate_customer_key(customer) = public.rate_customer_key(new.customer);
    end if;
    if not found then
      select basis, rate_m3, rate_hour into r from public.customer_rates where not deleted and is_default;
      if found then
        -- There is no default per-m³ rate. A default hourly rate may still approve.
        r.rate_m3 := null;
        if r.basis = 'm3' then r.basis := 'both'; end if;
      end if;
    end if;
    if found then
      if r.basis = 'm3' then ok := r.rate_m3 is not null;
      elsif r.basis = 'hourly' then ok := r.rate_hour is not null;
      else ok := r.rate_m3 is not null or r.rate_hour is not null;
      end if;
    end if;
    if not ok then
      raise exception 'A rate must be set before this ticket can be approved (customer: %)', coalesce(nullif(btrim(new.customer), ''), 'none')
        using errcode = '23514';
    end if;
    new.approved_by := coalesce(new.approved_by, auth.uid()); new.approved_at := coalesce(new.approved_at, now());
  elsif new.status = 'submitted' then
    new.approved_by := null; new.approved_at := null;
  end if;
  return new;
end $$;
