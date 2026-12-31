// SQL test for optional engine hours (fleet_68, sample). The migration only ADDS
// columns and is safe to run twice. A log or completed work order with hours
// moves the unit engine_hours and a picked schedule's last_done_hours forward.
// Usage: PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-engine-hours.js
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q("truncate public.work_order_costs, public.work_orders, public.defects, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users");
  const mkUser = async (email, name) => (await q("insert into auth.users(email, raw_user_meta_data) values ($1, jsonb_build_object('full_name', $2::text)) returning id", [email, name])).rows[0].id;
  const admin = await mkUser('admin@anarchy.test', 'Example Admin');
  await q("update public.profiles set role='admin', active=true where id=$1", [admin]);
  const unit = (await q("insert into public.units (unit_number, type, odometer, engine_hours) values ('T-101','truck',100000,1200) returning id")).rows[0].id;

  const mig = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_68_engine_hours.sql'), 'utf8');
  await q(mig); await q(mig);
  ok(/add column if not exists engine_hours/.test(mig) && !/drop table|drop column/i.test(mig), 'fleet_68 only adds hour columns (no drops)');
  const cols = (await q("select table_name, column_name from information_schema.columns where table_schema='public' and ((table_name='units' and column_name='engine_hours') or (table_name='maintenance_logs' and column_name='hours') or (table_name='work_orders' and column_name='hours') or (table_name='maintenance_schedules' and column_name in ('interval_hours','last_done_hours')))")).rows;
  ok(cols.length === 5, 'units.engine_hours, logs.hours, work_orders.hours, schedules.interval_hours and last_done_hours exist');

  const sc = (await q("insert into public.maintenance_schedules (unit_id, name, interval_hours, last_done_date, last_done_hours) values ($1, 'Engine oil (hours)', 500, '2026-01-01', 1000) returning id", [unit])).rows[0].id;
  await q("insert into public.maintenance_logs (unit_id, schedule_id, entry_type, date, odometer, hours, work_done) values ($1, $2, 'maintenance', '2026-12-20', 101000, 1300, 'Oil change')", [unit, sc]);
  ok((await q("select engine_hours from public.units where id=$1", [unit])).rows[0].engine_hours === 1300, 'a log with hours moves the unit engine_hours forward');
  ok((await q("select last_done_hours from public.maintenance_schedules where id=$1", [sc])).rows[0].last_done_hours === 1300, 'a log against a schedule moves last_done_hours forward');

  const wo = (await q("insert into public.work_orders (unit_id, schedule_ids, odometer, hours) values ($1, array[$2]::uuid[], 102000, 1400) returning id", [unit, sc])).rows[0].id;
  await q("update public.work_orders set status='completed', completed_on='2026-12-28' where id=$1", [wo]);
  ok((await q("select last_done_hours from public.maintenance_schedules where id=$1", [sc])).rows[0].last_done_hours === 1400, 'completing a work order with hours moves last_done_hours forward');
  ok((await q("select engine_hours from public.units where id=$1", [unit])).rows[0].engine_hours === 1400, 'completing a work order with hours moves the unit engine_hours forward');

  console.log('ALL OK', passed); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
