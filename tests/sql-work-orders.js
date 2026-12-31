// SQL / RLS test for work orders + shop invoice lines (fleet_52, sample): the migration only ADDS two tables and is safe to run twice; only an admin can read or
// write it (it carries dollar amounts); a driver and a signed-out caller get nothing; status is limited to open / completed / cancelled.
// Usage: PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-work-orders.js
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q("truncate public.work_orders, public.defects, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users");
  async function as(uid, fn) {
    await q('begin');
    try {
      if (uid) { await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: 'authenticated' })]); await q('set local role authenticated'); }
      else { await q("select set_config('request.jwt.claims', '{\"role\":\"anon\"}', true)"); await q('set local role anon'); }
      const r = await fn(); await q('commit'); return r;
    } catch (e) { await q('rollback'); throw e; }
  }
  const fails = async (uid, sql, params) => { try { const r = await as(uid, () => q(sql, params)); return r.rowCount === 0 ? 'nochange' : false; } catch (e) { return e.code || e.message; } };
  const mkUser = async (email, name) => (await q("insert into auth.users(email, raw_user_meta_data) values ($1, jsonb_build_object('full_name', $2::text)) returning id", [email, name])).rows[0].id;
  const admin = await mkUser('admin@anarchy.test', 'Example Admin'), driver = await mkUser('driver@anarchy.test', 'Example Driver');
  await q("update public.profiles set role='admin', active=true where id=$1", [admin]); await q("update public.profiles set role='employee', active=true where id=$1", [driver]);
  const unit = (await q("insert into public.units (unit_number, type) values ('T-101','truck') returning id")).rows[0].id;

  // the migration alone (as written in supabase/fleet_52_work_orders.sql) is safe to run twice and adds only the table
  const mig = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_52_work_orders.sql'), 'utf8');
  const tablesBefore = (await q("select count(*)::int n from information_schema.tables where table_schema='public'")).rows[0].n;
  const polSnap = async () => JSON.stringify((await q("select tablename, policyname, cmd, roles::text, qual, with_check from pg_policies where tablename in ('load_ticket_rates','maintenance_logs','maintenance_log_costs') or (schemaname='storage') order by 1,2")).rows);
  const polBefore = await polSnap();
  await q(mig); await q(mig);
  // fleet_52 recreates the old global work_order_guard; put the per-company guard back.
  const mig69 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_69_fiesel_wo_numbers.sql'), 'utf8');
  await q(mig69); await q(mig69);
  ok(await polSnap() === polBefore && !/load_ticket_rates|storage\.objects|create policy[^;]*maintenance_log/i.test(mig), 'the migration leaves load_ticket_rates (admin-only), maintenance_logs / maintenance_log_costs and the storage policies exactly as they were');
  ok((await q("select count(*)::int n from information_schema.tables where table_schema='public'")).rows[0].n === tablesBefore, 'fleet_52 run twice more adds no further table (schema.sql already includes it)');
  ok(/create table if not exists public\.work_orders/.test(mig) && !/drop table|alter table public\.(units|defects|maintenance)/i.test(mig), 'the migration only creates work_orders (no drops, no change to units / defects / logs)');

  // admin and driver can both start; costs live in a separate admin-only table
  ok(!(await q("select 1 from information_schema.columns where table_schema='public' and table_name='work_orders' and column_name in ('parts_cost','labour_cost')")).rowCount, 'work_orders itself has NO cost columns (a driver reading it cannot see money)');
  ok((await q("select count(*)::int n from information_schema.tables where table_schema='public' and table_name='work_order_costs'")).rows[0].n === 1, 'work_order_costs exists');
  const wo = (await as(admin, () => q("insert into public.work_orders (wo_number, unit_id, shop, other_items) values (1, $1, 'Example Shop', array['wipers']) returning *", [unit]))).rows[0];
  ok(wo.status === 'open' && wo.opened_on && wo.created_by === admin && wo.file_paths.length === 0, 'an admin can start a work order (defaults: open, today, created_by = the admin)');
  await as(admin, () => q("insert into public.work_order_costs (id, parts_cost, labour_cost) values ($1, 100.5, 50)", [wo.id]));
  ok(Number((await as(admin, () => q("select parts_cost from public.work_order_costs where id=$1", [wo.id]))).rows[0].parts_cost) === 100.5, 'an admin can record costs');

  // driver: start, read, edit own, complete own
  const d1 = (await as(driver, () => q("insert into public.work_orders (unit_id, shop, other_items, created_by) values ($1, 'In-house', array['washer fluid'], $2) returning *", [unit, driver]))).rows[0];
  ok(d1.status === 'open' && d1.created_by === driver && d1.wo_number === 2, 'a driver can start a work order; the server numbers it WO-0002');
  ok((await as(driver, () => q("select * from public.work_orders"))).rowCount === 2, 'a driver can read all work orders (the admin\'s too)');
  await as(driver, () => q("update public.work_orders set notes='edited by driver' where id=$1", [d1.id]));
  ok((await q("select notes from public.work_orders where id=$1", [d1.id])).rows[0].notes === 'edited by driver', 'a driver can edit their own open work order');
  await as(driver, () => q("update public.work_orders set status='completed', completed_on=current_date where id=$1", [d1.id]));
  ok((await q("select status from public.work_orders where id=$1", [d1.id])).rows[0].status === 'completed', 'a driver can complete their own work order');
  ok(await fails(driver, "update public.work_orders set notes='again' where id=$1", [d1.id]) === 'nochange', 'a driver cannot change a work order once it is completed');

  // driver cannot touch someone else's / admin's
  const adm2 = (await as(admin, () => q("insert into public.work_orders (unit_id) values ($1) returning id", [unit]))).rows[0].id;
  ok(await fails(driver, "update public.work_orders set notes='x' where id=$1", [adm2]) === 'nochange', 'a driver cannot change a work order the office started');
  ok(await fails(driver, "update public.work_orders set status='completed' where id=$1", [adm2]) === 'nochange', 'a driver cannot complete a work order the office started');
  const other = await mkUser('other@anarchy.test', 'Other Driver'); await q("update public.profiles set role='employee', active=true where id=$1", [other]);
  const spoof = (await as(other, () => q("insert into public.work_orders (unit_id, created_by) values ($1, $2) returning created_by", [unit, driver]))).rows[0];
  ok(spoof.created_by === other, 'a work order is always recorded as opened by the person who saved it (a spoofed created_by is replaced)');
  ok(await fails(driver, "update public.work_orders set created_by=$2 where id=$1", [adm2, driver]) === 'nochange' || (await q("select created_by from public.work_orders where id=$1", [adm2])).rows[0].created_by === admin, 'created_by cannot be taken over');

  // costs: driver blocked at the DB
  ok((await as(driver, () => q("select * from public.work_order_costs"))).rowCount === 0, 'a driver reads no work order costs');
  ok(await fails(driver, "insert into public.work_order_costs (id, parts_cost) values ($1, 5)", [d1.id]) === '42501', 'a driver cannot add costs');
  ok(await fails(driver, "update public.work_order_costs set parts_cost=1 where id=$1", [wo.id]) === 'nochange', 'a driver cannot change costs');
  ok(await fails(null, "select * from public.work_order_costs") === '42501', 'a signed-out caller cannot read costs');
  // office adds costs to a driver-completed work order afterwards
  await as(admin, () => q("insert into public.work_order_costs (id, parts_cost, labour_cost) values ($1, 20, 30)", [d1.id]));
  ok(Number((await as(admin, () => q("select labour_cost from public.work_order_costs where id=$1", [d1.id]))).rows[0].labour_cost) === 30, 'the office can add costs to a work order a driver completed');

  // shop invoice lines (admin-only, like the totals)
  const cols = (await q("select column_name, column_default from information_schema.columns where table_schema='public' and table_name='work_order_costs' and column_name in ('lines','shop_rate','gst_rate')")).rows;
  ok(cols.length === 3 && /0\.05/.test(cols.find(c => c.column_name === 'gst_rate').column_default) && cols.find(c => c.column_name === 'shop_rate').column_default == null, 'work_order_costs has lines, shop_rate (no default rate) and gst_rate (5%)');
  await as(admin, () => q("update public.work_order_costs set lines=$2::jsonb, shop_rate=120 where id=$1", [d1.id, JSON.stringify([{ key: 'o:washer fluid', label: 'washer fluid', part: 'Washer fluid (example)', qty: 2, price: 10, hours: 0.25 }])]));
  ok((await as(admin, () => q("select lines from public.work_order_costs where id=$1", [d1.id]))).rows[0].lines[0].qty === 2, 'the office can save priced repair lines');
  ok((await as(driver, () => q("select * from public.work_order_costs where id=$1", [d1.id]))).rowCount === 0, 'a driver cannot read the priced lines or the labour rate');
  // the invoice PDF goes to safety-files logs/<log id>/ — office only (existing storage policies)
  const sp = 'logs/00000000-0000-4000-8000-000000000001/invoice-WO-0002.pdf';
  ok(await fails(driver, "insert into storage.objects (bucket_id, name) values ('safety-files', $1)", [sp]) === '42501', 'a driver cannot upload into safety-files logs/');
  await as(admin, () => q("insert into storage.objects (bucket_id, name) values ('safety-files', $1)", [sp]));
  ok((await as(driver, () => q("select 1 from storage.objects where bucket_id='safety-files' and name=$1", [sp]))).rowCount === 0 && (await as(admin, () => q("select 1 from storage.objects where bucket_id='safety-files' and name=$1", [sp]))).rowCount === 1, 'the office can file an invoice PDF under logs/; a driver cannot see it');
  await q("delete from storage.objects where name=$1", [sp]);

  // numbering: two devices both proposing the same number -> the server gives the second one the next free number
  const dup = (await as(driver, () => q("insert into public.work_orders (unit_id, wo_number) values ($1, 2) returning wo_number", [unit]))).rows[0].wo_number;
  ok(dup !== 2 && dup > 3, 'a duplicate proposed number is renumbered by the server (got ' + dup + ')');

  // completing resets the picked services on the server (drivers may not update schedules directly)
  const sc1 = (await q("insert into public.maintenance_schedules (unit_id, name, interval_days, last_done_date) values ($1, 'PM-A', 90, '2026-01-01') returning id", [unit])).rows[0].id;
  const sc2 = (await q("insert into public.maintenance_schedules (unit_id, name, interval_days, last_done_date) values ($1, 'PM-B', 180, '2026-01-01') returning id", [unit])).rows[0].id;
  const sc3 = (await q("insert into public.maintenance_schedules (unit_id, name, interval_days, last_done_date) values ($1, 'Not picked', 180, '2026-01-01') returning id", [unit])).rows[0].id;
  const dw = (await as(driver, () => q("insert into public.work_orders (unit_id, schedule_ids, odometer) values ($1, array[$2,$3]::uuid[], 5000) returning id", [unit, sc1, sc2]))).rows[0].id;
  await as(driver, () => q("update public.work_orders set status='completed', completed_on='2026-12-08' where id=$1", [dw]));
  const sd = async id => (await q("select last_done_date::text d, last_done_km k from public.maintenance_schedules where id=$1", [id])).rows[0];
  ok((await sd(sc1)).d === '2026-12-08' && (await sd(sc2)).d === '2026-12-08' && (await sd(sc1)).k === 5000, 'when a driver completes a work order the server resets every picked service (last done = completed date, km = odometer)');
  ok((await sd(sc3)).d === '2026-01-01', 'a service that was not picked is untouched');

  ok(await fails(admin, "update public.work_orders set status='finished' where id=$1", [wo.id]) === '23514', 'a status other than open / completed / cancelled is refused');
  ok(await fails(admin, "delete from public.work_orders where id=$1", [wo.id]) === '42501', 'nobody can hard-delete a work order (cancel it instead)');
  ok(await fails(null, "select * from public.work_orders") === '42501', 'a signed-out caller is refused');
  console.log('ALL OK', passed); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
