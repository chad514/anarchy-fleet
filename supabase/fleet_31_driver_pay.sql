-- fleet_31_driver_pay.sql
-- Driver pay % and line-haul (lane rate × m³ only). FSC and other company $ stay office-only.
-- Applied live as fleet_31_driver_pay. Tests use the same objects in schema.sql.

-- Per-driver pay percent (0–100). Drivers insert/update their own row only;
-- admins can view and edit any driver. Not a profiles column: employees can already
-- read every profile, and a column there would leak other drivers' %.
create table if not exists public.driver_pay_settings (
  id           uuid primary key default gen_random_uuid(),
  driver_id    uuid not null unique references public.profiles (id) on delete cascade,
  pay_percent  numeric(6,2) not null,
  updated_by   uuid references public.profiles (id),
  deleted      boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  synced_at    timestamptz not null default now(),
  constraint driver_pay_settings_pct_ck check (pay_percent >= 0 and pay_percent <= 100)
);

drop trigger if exists fleet_stamp on public.driver_pay_settings;
create trigger fleet_stamp before insert or update on public.driver_pay_settings
  for each row execute function public.fleet_stamp();

alter table public.driver_pay_settings enable row level security;
alter table public.driver_pay_settings force row level security;

drop policy if exists driver_pay_settings_admin_all on public.driver_pay_settings;
drop policy if exists driver_pay_settings_own_read on public.driver_pay_settings;
drop policy if exists driver_pay_settings_own_insert on public.driver_pay_settings;
drop policy if exists driver_pay_settings_own_update on public.driver_pay_settings;
create policy driver_pay_settings_admin_all on public.driver_pay_settings
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());
create policy driver_pay_settings_own_read on public.driver_pay_settings
  for select to authenticated
  using (driver_id = auth.uid() and not deleted);
-- Drivers may set or change only their own pay %. They cannot change another
-- driver's row, and they cannot delete rows.
create policy driver_pay_settings_own_insert on public.driver_pay_settings
  for insert to authenticated
  with check (driver_id = auth.uid() and not deleted);
create policy driver_pay_settings_own_update on public.driver_pay_settings
  for update to authenticated
  using (driver_id = auth.uid())
  with check (driver_id = auth.uid() and not deleted);

grant select, insert, update, delete on public.driver_pay_settings to authenticated;

-- Sanitized lane list for the driver ticket form (offline match). No FSC, no hourly,
-- no notes. Drivers can read company $/m³ for lanes; they cannot read lane_rates,
-- customer_rates, or load_ticket_rates. View is owned by the table owner so it
-- can be selected without opening those tables' RLS.
create or replace view public.driver_line_haul_lanes
  with (security_barrier = true) as
select
  id,
  customer,
  from_location,
  to_location,
  axles,
  basis,
  rate_m3,
  effective_date,
  created_at,
  updated_at,
  synced_at,
  deleted
from public.lane_rates;

grant select on public.driver_line_haul_lanes to authenticated;
revoke insert, update, delete on public.driver_line_haul_lanes from authenticated, anon, public;

-- Pick the same lane the client matcher does: customer alias, loc match, axle
-- lane first, then any-axle lane. Returns rate_m3 only (never FSC).
create or replace function public.match_line_haul_lane(
  p_customer text,
  p_from text,
  p_to text,
  p_axles integer
) returns table (
  id uuid,
  customer text,
  from_location text,
  to_location text,
  axles integer,
  rate_m3 numeric
)
language sql
stable
security definer
set search_path = public
as $$
  with ranked as (
    select
      l.id, l.customer, l.from_location, l.to_location, l.axles, l.rate_m3,
      case
        when coalesce(btrim(l.from_location), '') = '' then 'any'
        when coalesce(btrim(p_from), '') = '' then 'no'
        when public.rate_loc_match(l.from_location, p_from) then 'yes'
        else 'no'
      end as fm,
      case
        when coalesce(btrim(l.to_location), '') = '' then 'any'
        when coalesce(btrim(p_to), '') = '' then 'no'
        when public.rate_loc_match(l.to_location, p_to) then 'yes'
        else 'no'
      end as tm,
      case when l.axles is not null and p_axles is not null and l.axles = p_axles then 1 else 0 end as axle_hit,
      l.effective_date, l.created_at
    from public.lane_rates l
    where not l.deleted
      and public.rate_customer_key(l.customer) = public.rate_customer_key(p_customer)
      and l.rate_m3 is not null
      and (
        (p_axles is not null and l.axles is not null and l.axles = p_axles)
        or (l.axles is null)
      )
  ), scored as (
    select *,
      case
        when fm = 'no' or tm = 'no' then 0
        when fm = 'yes' and tm = 'yes' then 3
        when fm = 'yes' or tm = 'yes' then 2
        else 1
      end as score
    from ranked
  )
  select s.id, s.customer, s.from_location, s.to_location, s.axles, s.rate_m3
  from scored s
  where s.score > 0
  order by s.axle_hit desc, s.score desc, s.effective_date desc nulls last, s.created_at desc nulls last
  limit 1;
$$;

-- Preview line-haul for a lane + volume. No FSC. Authenticated only.
create or replace function public.preview_line_haul(
  p_customer text,
  p_from text,
  p_to text,
  p_axles integer,
  p_volume numeric
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  lane record;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_volume is null or p_volume <= 0 then
    return jsonb_build_object('matched', false);
  end if;
  select * into lane from public.match_line_haul_lane(p_customer, p_from, p_to, p_axles);
  if not found or lane.rate_m3 is null then
    return jsonb_build_object('matched', false);
  end if;
  return jsonb_build_object(
    'matched', true,
    'rate_m3', lane.rate_m3,
    'volume_m3', p_volume,
    'line_haul', round(lane.rate_m3 * p_volume, 2),
    'from_location', lane.from_location,
    'to_location', lane.to_location,
    'customer', lane.customer
  );
end;
$$;

-- Own (or, for admin, a chosen driver's) tickets for one calendar month
-- in America/Edmonton. Line-haul is lane rate × m³ only. FSC is never returned.
create or replace function public.my_ticket_pay(
  p_month text default null,
  p_driver_id uuid default null
) returns table (
  ticket_id uuid,
  ticket_date date,
  ticket_number text,
  customer text,
  from_location text,
  to_location text,
  volume_m3 numeric,
  rate_m3 numeric,
  line_haul numeric,
  pay_percent numeric,
  driver_pay numeric,
  matched boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  target uuid;
  ym text;
  start_d date;
  end_d date;
  pct numeric;
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  target := uid;
  if p_driver_id is not null then
    if p_driver_id is distinct from uid and not public.is_admin() then
      raise exception 'not allowed' using errcode = '42501';
    end if;
    target := p_driver_id;
  end if;
  if p_month is null or btrim(p_month) = '' then
    ym := to_char(timezone('America/Edmonton', now()), 'YYYY-MM');
  else
    ym := p_month;
  end if;
  if ym !~ '^\d{4}-\d{2}$' then
    raise exception 'month must be YYYY-MM';
  end if;
  start_d := (ym || '-01')::date;
  end_d := (start_d + interval '1 month')::date;
  select s.pay_percent into pct
    from public.driver_pay_settings s
    where s.driver_id = target and not s.deleted;
  return query
  with tickets as (
    select t.*
    from public.load_tickets t
    where t.driver_id = target
      and not t.deleted
      and t.ticket_date >= start_d
      and t.ticket_date < end_d
  ), priced as (
    select
      t.id,
      t.ticket_date,
      t.ticket_number,
      t.customer,
      t.from_location,
      t.to_location,
      t.volume_m3,
      case
        when r.lane_id is not null and r.rate_m3 is not null then r.rate_m3
        else m.rate_m3
      end as rate_m3
    from tickets t
    left join public.load_ticket_rates r
      on r.id = t.id and not r.deleted and r.lane_id is not null and r.rate_m3 is not null
    left join lateral public.match_line_haul_lane(t.customer, t.from_location, t.to_location, t.axles) m on true
  )
  select
    p.id,
    p.ticket_date,
    p.ticket_number,
    p.customer,
    p.from_location,
    p.to_location,
    p.volume_m3,
    p.rate_m3,
    case when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0
         then round(p.rate_m3 * p.volume_m3, 2) end,
    pct,
    case when p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0 and pct is not null
         then round(p.rate_m3 * p.volume_m3 * pct / 100.0, 2) end,
    (p.rate_m3 is not null and p.volume_m3 is not null and p.volume_m3 > 0)
  from priced p
  order by p.ticket_date, p.ticket_number, p.id;
end;
$$;

revoke all on function public.match_line_haul_lane(text, text, text, integer) from public, anon;
revoke all on function public.preview_line_haul(text, text, text, integer, numeric) from public, anon;
revoke all on function public.my_ticket_pay(text, uuid) from public, anon;
grant execute on function public.match_line_haul_lane(text, text, text, integer) to authenticated;
grant execute on function public.preview_line_haul(text, text, text, integer, numeric) to authenticated;
grant execute on function public.my_ticket_pay(text, uuid) to authenticated;

-- Default privileges can grant anon table rights on new objects. Existing
-- tables such as lane_rates are authenticated-only; match that here.
-- RLS already blocks anon rows. No data is dropped or altered.
revoke all on public.driver_pay_settings from anon, public;
revoke all on public.driver_line_haul_lanes from anon, public;
grant select, insert, update, delete on public.driver_pay_settings to authenticated;
grant select on public.driver_line_haul_lanes to authenticated;
revoke insert, update, delete on public.driver_line_haul_lanes from authenticated;
