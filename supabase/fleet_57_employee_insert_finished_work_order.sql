-- fleet_57_employee_insert_finished_work_order
-- Fix for bug report 468f25d1 (Kyle, v82, 2026-12-19 2:25 PM MT):
-- "The server refused a work_orders record: new row violates row-level security policy for table work_orders" (42501).
--
-- Cause: a driver starts a work order (queued as an INSERT) and then completes it (or cancels it) before that new
-- work order has uploaded. The outbox keeps the item as an INSERT, so the phone sends ONE insert of a work order
-- that is already status = 'completed' (or 'cancelled'). work_orders_insert only allowed employees to insert
-- status = 'open', so the server refused it. (The matching maintenance-history entry uploaded fine.)
-- Same pattern as bug befdb6d4 / fleet_49 (defects).
--
-- Fix: an employee may also insert their OWN work order (created_by = them, forced by work_order_guard) that is
-- already completed or cancelled, as long as it is not deleted. That is exactly what they may already do in two
-- steps (insert open, then complete/cancel: the update WITH CHECK already allows those statuses).
-- Open inserts, updates, selects and work_order_costs (admin-only) are unchanged.
-- Safe to run twice.

drop policy if exists work_orders_insert on public.work_orders;
create policy work_orders_insert on public.work_orders for insert to authenticated
  with check (public.is_admin() or (public.is_member() and created_by = (select auth.uid()) and status in ('open', 'completed', 'cancelled') and not deleted));
