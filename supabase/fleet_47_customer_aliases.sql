-- =====================================================================
-- 47. Matcher-only: tickets entered under a short name or abbreviation
--     (Arc, CNRL, Advantage, Alta Gas, Cenovus, Ovintiv, Prairie West,
--     plus the existing Kelt and Whitecap aliases) use the matching
--     rate card. Strips Ltd/Inc/ULC/punctuation and parentheticals so
--     "ARC Resources" matches "ARC Resources Ltd". Does not rename
--     tickets or cards. Idempotent.
-- =====================================================================

create or replace function public.rate_customer_key(s text)
returns text
language sql
immutable
parallel safe
set search_path = public as $$
  select case n
    when 'kelt' then 'kelt exploration'
    when 'whitecap' then 'whitecap resources'
    when 'arc' then 'arc resources'
    when 'cnrl' then 'canadian natural resources'
    when 'advantage' then 'advantage energy'
    when 'cenovus' then 'cenovus energy'
    when 'ovintiv' then 'ovintiv canada'
    when 'prairie west' then 'prairie west ventures'
    when 'alta gas' then 'altagas'
    when 'nuvista' then 'nuvista energy'
    when 'brenntag' then 'brenntag canada'
    when 'pivotal' then 'pivotal energy partners'
    else n
  end
  from (
    select btrim(regexp_replace(
      btrim(regexp_replace(
        btrim(regexp_replace(
          regexp_replace(lower(btrim(coalesce(s, ''))), '\([^)]*\)', ' ', 'g'),
          '[^a-z0-9]+', ' ', 'g'
        )),
        '\m(ltd|limited|inc|incorporated|ulc|llc|corp|corporation|co)\M', ' ', 'g'
      )),
      '\s+', ' ', 'g'
    )) as n
  ) x;
$$;

revoke execute on function public.rate_customer_key(text) from public, anon;
grant execute on function public.rate_customer_key(text) to authenticated;
