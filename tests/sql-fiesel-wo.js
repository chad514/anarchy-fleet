// SQL test for Fiesel Group work-order numbers (fleet_69, sample).
// Fiesel membership is units.owner_id or units.report_separately, not a hard-coded id.
// C855 WO 64 (2026-12-19) -> FG-0001, C855 WO 73 (2026-12-30) -> FG-0002.
// Anarchy closes the gaps: 65..72 become 64..71, Streamline 74 becomes 72.
// Next Anarchy number is 73. PDF path references follow the new numbers.
// The migration does not rename storage.objects. Safe to run twice.
// Usage: PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-fiesel-wo.js
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q("truncate public.work_order_costs, public.work_orders, public.defects, public.maintenance_log_full_text, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from storage.objects; delete from auth.users");
  const mkUser = async (email, name, id) => (await q("insert into auth.users(" + (id ? 'id, ' : '') + "email, raw_user_meta_data) values (" + (id ? '$3, ' : '') + "$1, jsonb_build_object('full_name', $2::text)) returning id", id ? [email, name, id] : [email, name])).rows[0].id;
  const admin = await mkUser('chad@anarchy.test', 'Chad Gross');
  const braden = await mkUser('braden@anarchy.test', 'Braden Fiesel', 'e4e9a7a7-3a73-4dde-8930-cda52a3b3efd');
  await q("update public.profiles set role='admin', active=true where id=$1", [admin]);
  await q("update public.profiles set role='employee', active=true, lease_operator=true, lease_admin=true where id=$1", [braden]);
  const unit01 = (await q("insert into public.units (unit_number, type) values ('01','truck') returning id")).rows[0].id;
  const anarchy = (await q("insert into public.units (unit_number, type) values ('T-101','truck') returning id")).rows[0].id;
  const c855 = (await q("insert into public.units (unit_number, type, owner_id, report_separately) values ('C855','truck',$1,true) returning id", [braden])).rows[0].id;

  await q('alter table public.work_orders disable trigger work_order_guard');
  async function wo(unit, n, opened, items, logId) {
    return (await q("insert into public.work_orders (wo_number, wo_prefix, unit_id, status, opened_on, completed_on, other_items, log_id, created_by, created_by_name) values ($1,'WO',$2,$3,$4,$5,$6,$7,$8,'Chad Gross') returning id",
      [n, unit, logId ? 'completed' : 'open', opened, logId ? opened : null, items, logId || null, admin])).rows[0].id;
  }
  async function logWithPdf(unit, date, n) {
    const id = (await q("insert into public.maintenance_logs (unit_id, entry_type, date, work_done) values ($1,'maintenance',$2,$3) returning id", [unit, date, 'WO-' + String(n).padStart(4, '0') + ' — sample'])).rows[0].id;
    const pdf = 'logs/' + id + '/invoice-WO-' + String(n).padStart(4, '0') + '.pdf';
    await q("update public.maintenance_logs set file_paths = array[$2] where id=$1", [id, pdf]);
    await q("insert into storage.objects (bucket_id, name) values ('safety-files', $1)", [pdf]);
    await q("insert into public.maintenance_log_full_text (id, full_text) values ($1, $2)", [id, 'WO-' + String(n).padStart(4, '0') + ' — sample $10']);
    return { id, pdf };
  }

  const f64log = await logWithPdf(c855, '2026-12-19', 64);
  const f73log = await logWithPdf(c855, '2026-12-30', 73);
  const a65log = await logWithPdf(anarchy, '2026-12-20', 65);
  const a74log = await logWithPdf(unit01, '2026-12-22', 74);
  const f64 = await wo(c855, 64, '2026-12-19', ['fiesel-64'], f64log.id);
  await q("update public.work_orders set file_paths = array[$2] where id=$1", [f64, f64log.pdf]);
  const f73 = await wo(c855, 73, '2026-12-30', ['fiesel-73'], f73log.id);
  await q("update public.work_orders set file_paths = array[$2] where id=$1", [f73, f73log.pdf]);
  await wo(anarchy, 63, '2026-12-18', ['keep-63']);
  const a65 = await wo(anarchy, 65, '2026-12-20', ['gap-65'], a65log.id);
  await q("update public.work_orders set file_paths = array[$2] where id=$1", [a65, a65log.pdf]);
  await wo(anarchy, 66, '2026-12-20', ['gap-66']);
  await wo(anarchy, 67, '2026-12-21', ['gap-67']);
  await wo(anarchy, 68, '2026-12-21', ['gap-68']);
  await wo(anarchy, 69, '2026-12-21', ['gap-69']);
  await wo(anarchy, 70, '2026-12-21', ['gap-70']);
  await wo(anarchy, 71, '2026-12-21', ['gap-71']);
  await wo(anarchy, 72, '2026-12-21', ['gap-72']);
  const a74 = await wo(unit01, 74, '2026-12-22', ['Streamline'], a74log.id);
  await q("update public.work_orders set file_paths = array[$2] where id=$1", [a74, a74log.pdf]);
  await q('alter table public.work_orders enable trigger work_order_guard');

  const dry = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_69_wo_renumber_dry_run.sql'), 'utf8');
  const preview = (await q(dry)).rows;
  const map = {};
  preview.forEach(r => { map[r.old_number] = r.new_number; });
  ok(map['WO-0064'] === 'FG-0001' && map['WO-0073'] === 'FG-0002', 'dry-run lists Fiesel 64 -> FG-0001 and 73 -> FG-0002');
  ok(map['WO-0063'] === 'WO-0063' && map['WO-0065'] === 'WO-0064' && map['WO-0072'] === 'WO-0071' && map['WO-0074'] === 'WO-0072', 'dry-run lists Anarchy gap close: 63 stays, 65->64, 72->71, 74->72');

  const mig = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_69_fiesel_wo_numbers.sql'), 'utf8');
  await q(mig); await q(mig);
  ok(/NOT APPLIED/.test(mig) && !/drop table public/i.test(mig) && !/\b(update|insert|delete)\s+storage\.objects\b/i.test(mig), 'fleet_69 is marked not applied live, drops no public table, and does not write storage.objects');

  const f = (await q("select wo_number, wo_prefix from public.work_orders where id=$1", [f64])).rows[0];
  const f2 = (await q("select wo_number, wo_prefix from public.work_orders where id=$1", [f73])).rows[0];
  ok(f.wo_number === 1 && f.wo_prefix === 'FG', 'C855 WO 64 becomes Fiesel #1 (FG-0001)');
  ok(f2.wo_number === 2 && f2.wo_prefix === 'FG', 'C855 WO 73 becomes Fiesel #2 (FG-0002)');
  const nums = (await q("select wo_number from public.work_orders w join public.units u on u.id=w.unit_id where u.owner_id is null and not u.report_separately order by wo_number")).rows.map(r => r.wo_number);
  ok(nums.join() === '63,64,65,66,67,68,69,70,71,72', 'Anarchy numbers close the Fiesel gaps (got ' + nums.join() + ')');
  ok((await q("select wo_number, wo_prefix from public.work_orders where id=$1", [a74])).rows[0].wo_number === 72, 'Streamline WO 74 on unit 01 becomes WO-0072');

  const log64 = (await q("select work_done, file_paths from public.maintenance_logs where id=$1", [f64log.id])).rows[0];
  ok(/FG-0001/.test(log64.work_done) && log64.file_paths[0] === 'logs/' + f64log.id + '/invoice-FG-0001.pdf', 'Fiesel 64 history text and PDF path become FG-0001');
  ok((await q("select file_paths from public.work_orders where id=$1", [f64])).rows[0].file_paths[0] === 'logs/' + f64log.id + '/invoice-FG-0001.pdf', 'work_orders.file_paths follows FG-0001');
  const log74 = (await q("select work_done, file_paths from public.maintenance_logs where id=$1", [a74log.id])).rows[0];
  ok(/WO-0072/.test(log74.work_done) && log74.file_paths[0] === 'logs/' + a74log.id + '/invoice-WO-0072.pdf', 'Streamline history text and PDF path become WO-0072');
  ok((await q("select 1 from storage.objects where name=$1", [f64log.pdf])).rowCount === 1, 'migration leaves the old storage.objects name in place (PDF regen is a separate local script)');

  const nextA = (await q("insert into public.work_orders (unit_id, wo_number, other_items) values ($1, 73, array['next']) returning wo_number, wo_prefix", [anarchy])).rows[0];
  ok(nextA.wo_number === 73 && nextA.wo_prefix === 'WO', 'Anarchy next number is WO-0073');
  const nextF = (await q("insert into public.work_orders (unit_id, wo_number, other_items) values ($1, 73, array['fiesel next']) returning wo_number, wo_prefix", [c855])).rows[0];
  ok(nextF.wo_number === 3 && nextF.wo_prefix === 'FG', 'the next Fiesel work order continues at FG-0003');

  await q(mig);
  ok((await q("select wo_number from public.work_orders where id=$1", [f64])).rows[0].wo_number === 1, 'running fleet_69 again leaves FG-0001 unchanged');
  ok((await q("select wo_number from public.work_orders where id=$1", [a74])).rows[0].wo_number === 72, 'running fleet_69 again leaves Streamline at WO-0072');

  console.log('ALL OK', passed); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
