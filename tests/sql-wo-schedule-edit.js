// SQL / RLS for completed work order + schedule edits (fleet_70, sample).
// Adds updated_by only. Admin can correct a completed work order; a driver cannot.
// Usage: PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-wo-schedule-edit.js
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q("truncate public.work_order_costs, public.work_orders, public.defects, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users");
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
  await q("update public.profiles set role='admin', active=true where id=$1", [admin]);
  await q("update public.profiles set role='employee', active=true where id=$1", [driver]);
  const unit = (await q("insert into public.units (unit_number, type, odometer, engine_hours) values ('EX-T1','truck',100000,4200) returning id")).rows[0].id;

  const mig = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_70_wo_schedule_edit.sql'), 'utf8');
  await q(mig); await q(mig);
  ok(/add column if not exists updated_by/.test(mig) && !/drop table|drop column/i.test(mig), 'fleet_70 only adds updated_by (no drops)');
  const cols = (await q("select table_name from information_schema.columns where table_schema='public' and column_name='updated_by' and table_name in ('work_orders','maintenance_schedules')")).rows;
  ok(cols.length === 2, 'work_orders.updated_by and maintenance_schedules.updated_by exist');

  const wo = (await as(admin, () => q("insert into public.work_orders (unit_id, status, completed_on, odometer, hours, other_items, notes) values ($1, 'completed', '2026-12-20', 104500, 4250, array['Oil & filter change'], 'example note') returning *", [unit]))).rows[0];
  ok(wo.status === 'completed' && wo.wo_number != null, 'admin can insert a completed example work order');
  await as(admin, () => q("update public.work_orders set hours=4280, notes='hours corrected', updated_by=$2 where id=$1", [wo.id, admin]));
  const edited = (await q("select status, wo_number, hours, notes, updated_by from public.work_orders where id=$1", [wo.id])).rows[0];
  ok(edited.status === 'completed' && edited.wo_number === wo.wo_number && edited.hours === 4280 && edited.updated_by === admin, 'admin can correct hours on a completed work order and keep the number and completed status');
  ok(await fails(driver, "update public.work_orders set hours=1 where id=$1", [wo.id]) === 'nochange', 'a driver cannot change a completed work order');
  ok((await as(driver, () => q("select notes, hours from public.work_orders where id=$1", [wo.id]))).rows[0].hours === 4280, 'a driver can still read the completed work order hours');
  ok(!(await q("select 1 from information_schema.columns where table_schema='public' and table_name='work_orders' and column_name in ('parts_cost','labour_cost')")).rowCount, 'work_orders still has no cost columns');

  const sc = (await q("insert into public.maintenance_schedules (unit_id, name, schedule_kind, interval_km, interval_months, interval_hours, last_done_date, last_done_km, last_done_hours) values ($1, 'Schedule 1 — Oil change & grease', 's1', 25000, 6, 300, '2026-12-20', 104500, 4250) returning id", [unit])).rows[0].id;
  await as(admin, () => q("update public.maintenance_schedules set last_done_hours=4280, interval_hours=300, updated_by=$2 where id=$1", [sc, admin]));
  const sch = (await q("select last_done_hours, updated_by from public.maintenance_schedules where id=$1", [sc])).rows[0];
  ok(sch.last_done_hours === 4280 && sch.updated_by === admin, 'admin can correct last-done hours on a schedule');
  ok(await fails(driver, "update public.maintenance_schedules set last_done_hours=1 where id=$1", [sc]) === 'nochange', 'a driver cannot edit a schedule');

  console.log('ALL OK', passed); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
