// SQL / RLS test for work orders (fleet_48, sample): the migration only ADDS one table and is safe to run twice; only an admin can read or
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

  // the migration alone (as written in supabase/fleet_48_work_orders.sql) is safe to run twice and adds only the table
  const mig = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_48_work_orders.sql'), 'utf8');
  const tablesBefore = (await q("select count(*)::int n from information_schema.tables where table_schema='public'")).rows[0].n;
  await q(mig); await q(mig);
  ok((await q("select count(*)::int n from information_schema.tables where table_schema='public'")).rows[0].n === tablesBefore, 'fleet_48 run twice more adds no further table (schema.sql already includes it)');
  ok(/create table if not exists public\.work_orders/.test(mig) && !/drop table|alter table public\.(units|defects|maintenance)/i.test(mig), 'the migration only creates work_orders (no drops, no change to units / defects / logs)');

  // admin can start, edit and complete
  const wo = (await as(admin, () => q("insert into public.work_orders (wo_number, unit_id, shop, defect_ids, schedule_ids, other_items, parts_cost, labour_cost) values (1, $1, 'Example Shop', array[gen_random_uuid()], '{}', array['wipers'], 100.5, 50) returning *", [unit]))).rows[0];
  ok(wo.status === 'open' && wo.opened_on && Number(wo.parts_cost) === 100.5 && wo.created_by === admin && wo.file_paths.length === 0, 'an admin can start a work order (defaults: open, today, created_by = the admin)');
  await as(admin, () => q("update public.work_orders set status='completed', completed_on=current_date where id=$1", [wo.id]));
  ok((await as(admin, () => q("select status from public.work_orders"))).rows[0].status === 'completed', 'an admin can complete it');
  ok(await fails(admin, "update public.work_orders set status='finished' where id=$1", [wo.id]) === '23514', 'a status other than open / completed / cancelled is refused');
  // a driver gets nothing
  ok((await as(driver, () => q("select * from public.work_orders"))).rowCount === 0, 'a driver reads no work orders');
  ok(await fails(driver, "insert into public.work_orders (unit_id) values ($1)", [unit]) === '42501', 'a driver cannot start one');
  ok(await fails(driver, "update public.work_orders set notes='x' where id=$1", [wo.id]) === 'nochange', 'a driver cannot change one');
  ok(await fails(admin, "delete from public.work_orders where id=$1", [wo.id]) === '42501', 'nobody can hard-delete one (cancel it instead)');
  ok(await fails(null, "select * from public.work_orders") === '42501', 'a signed-out caller is refused');
  console.log('ALL OK', passed); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
