-- =====================================================================
-- 29. Matcher-only alias: tickets entered as "Whitecap" use the existing
--     "Whitecap Resources Inc" card and lanes. Does not rename tickets
--     or cards. Keeps the Kelt alias. Idempotent.
-- =====================================================================

create or replace function public.rate_customer_key(s text)
returns text
language sql
immutable
parallel safe
set search_path = public as $$
  select case lower(btrim(coalesce(s, '')))
    when 'kelt' then 'kelt exploration ltd'
    when 'whitecap' then 'whitecap resources inc'
    else lower(btrim(coalesce(s, '')))
  end;
$$;

revoke execute on function public.rate_customer_key(text) from public, anon;
grant execute on function public.rate_customer_key(text) to authenticated;
