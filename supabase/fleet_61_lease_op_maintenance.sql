-- fleet_61_lease_op_maintenance
-- Allows a lease admin to manage work orders and work order costs on his own units (never Anarchy's).
-- Strictly additive; no DROP or DELETE statements.

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'work_orders' and policyname = 'work_orders_lease_insert') then
    create policy work_orders_lease_insert on public.work_orders for insert to authenticated
      with check (public.is_lease_admin() and public.lease_unit(unit_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'work_orders' and policyname = 'work_orders_lease_update') then
    create policy work_orders_lease_update on public.work_orders for update to authenticated
      using (public.is_lease_admin() and public.lease_unit(unit_id))
      with check (public.is_lease_admin() and public.lease_unit(unit_id));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'work_order_costs' and policyname = 'work_order_costs_lease_select') then
    create policy work_order_costs_lease_select on public.work_order_costs for select to authenticated
      using (public.is_lease_admin() and exists (select 1 from public.work_orders w where w.id = work_order_costs.id and public.lease_unit(w.unit_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'work_order_costs' and policyname = 'work_order_costs_lease_insert') then
    create policy work_order_costs_lease_insert on public.work_order_costs for insert to authenticated
      with check (public.is_lease_admin() and exists (select 1 from public.work_orders w where w.id = work_order_costs.id and public.lease_unit(w.unit_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'work_order_costs' and policyname = 'work_order_costs_lease_update') then
    create policy work_order_costs_lease_update on public.work_order_costs for update to authenticated
      using (public.is_lease_admin() and exists (select 1 from public.work_orders w where w.id = work_order_costs.id and public.lease_unit(w.unit_id)))
      with check (public.is_lease_admin() and exists (select 1 from public.work_orders w where w.id = work_order_costs.id and public.lease_unit(w.unit_id)));
  end if;
end $$;
