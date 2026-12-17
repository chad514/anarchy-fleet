-- fleet_54b: only treat payment sentences like 'Paid (confirmed ...)', 'Paid 2026-12-15 ...' or 'Paid by ...' as cost text,
-- so a plain description such as 'Paid shop work' is left alone.
create or replace function public.log_work_is_cost(s text) returns boolean language sql immutable as $$
  select coalesce(s, '') ~ '\$' or coalesce(s, '') ~* '(^|\.\s+|\n\s*)(paid\s*\(|paid\s+\d|paid\s+by\M|payment status|terms:)';
$$;
create or replace function public.log_work_public(t text) returns text language plpgsql immutable as $$
declare ss text[]; s text; out text := ''; started boolean := false; prev_cost boolean := false; is_cost boolean;
begin
  if t is null or not public.log_work_is_cost(t) then return t; end if;
  ss := regexp_split_to_array(btrim(t), E'(?<=\\.)\\s+(?=[A-Z0-9#(])');
  foreach s in array ss loop
    is_cost := started
      or s ~* '^\s*(shop supplies|subtotal|total\M|labou?r \d|travel \d|parts \$|paid\s*\(|paid\s+\d|paid\s+by\M|balance|payment status|terms:)'
      or (prev_cost and s ~* '^\s*(official invoice|payment receipt|source:)');
    if is_cost then started := true; prev_cost := true; continue; end if;
    prev_cost := false;
    s := regexp_replace(s, '\s*\([^()]*\$[^()]*\)', '', 'g');
    s := regexp_replace(s, '\s+at \$[\d,.]+', '', 'g');
    s := regexp_replace(s, '\s*\d+(\.\d+)?\s*@\s*\$[\d,.]+(\s*=\s*\$[\d,.]+)?', '', 'g');
    s := regexp_replace(s, '\s*\$\s*[\d,]*\.?\d+', '', 'g');
    s := regexp_replace(s, '\s*\+\s*labou?r\s*=\s*', '', 'gi');
    s := regexp_replace(s, ';\s*shop supplies\s*$', '.', 'i');
    out := out || case when out = '' then '' else ' ' end || s;
  end loop;
  return btrim(out);
end $$;

