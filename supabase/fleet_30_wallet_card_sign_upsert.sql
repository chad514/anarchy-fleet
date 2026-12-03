-- fleet_30: let a worker upsert (sign) their own existing wallet card.
-- Do not apply on the live project until Chad approves.
--
-- Why: the PWA default save path is PostgREST upsert
-- (INSERT … ON CONFLICT (id) DO UPDATE). wallet_cards_insert was admin-only,
-- so a non-admin signing their own card got:
--   403 "new row violates row-level security policy for table wallet_cards"
-- The UPDATE policy already allows a member to update their own row; the
-- guard still blocks signing someone else's card, forging events, or
-- changing employer fields. Admins can still insert new cards as before.
-- Employees still cannot create a new wallet_cards row.
--
-- wallet_card_is_mine is SECURITY DEFINER so the INSERT policy can see
-- whether the id already exists without RLS recursion on wallet_cards.

create or replace function public.wallet_card_is_mine(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.wallet_cards
    where id = p_id
      and worker_id = (select auth.uid())
      and not deleted
  );
$$;
revoke all on function public.wallet_card_is_mine(uuid) from public;
grant execute on function public.wallet_card_is_mine(uuid) to authenticated;

drop policy if exists wallet_cards_insert on public.wallet_cards;
create policy wallet_cards_insert on public.wallet_cards for insert to authenticated
  with check (
    public.is_admin()
    or (
      public.is_member()
      and worker_id = (select auth.uid())
      and public.wallet_card_is_mine(id)
    )
  );
