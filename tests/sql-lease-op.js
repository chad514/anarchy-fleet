// SQL / RLS test for lease operators (fleet_45). Proves through the database API (role authenticated + JWT claims, as PostgREST runs it) that
// a lease admin (Braden, owner of C855) reads and changes ONLY his own equipment and the loads on it, never another unit or company data,
// that everyone else is unchanged, that his changes are logged and the admin can undo them, and that switching him off puts him back.
// Usage: PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-lease-op.js
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q("truncate public.lease_admin_changes, public.nordic_invoices, public.nordic_month_payments, public.load_ticket_import, public.driver_pay_access, public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_log_costs, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from storage.objects; delete from auth.users");
  const mkUser = async (email, name, id) => (await q("insert into auth.users(" + (id ? 'id, ' : '') + "email, raw_user_meta_data) values (" + (id ? '$3, ' : '') + "$1, jsonb_build_object('full_name', $2::text)) returning id", id ? [email, name, id] : [email, name])).rows[0].id;
  async function as(uid, fn) {
    await q('begin');
    try {
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: 'authenticated' })]); await q('set local role authenticated');
      const r = await fn(); await q('commit'); return r;
    } catch (e) { await q('rollback'); throw e; }
  }
  const rows = (uid, sql, p) => as(uid, () => q(sql, p)).then(r => r.rows);
  const tryAs = async (uid, sql, params) => { try { const r = await as(uid, () => q(sql, params)); return r.rowCount === 0 ? 'nochange' : false; } catch (e) { return e.code || e.message; } };

  const admin = await mkUser('chad@anarchy.test', 'Chad Gross');
  const braden = await mkUser('braden@anarchy.test', 'Braden Fiesel', 'e4e9a7a7-3a73-4dde-8930-cda52a3b3efd');
  const dan = await mkUser('dan@anarchy.test', 'Dan Driver'), kyle = await mkUser('kyle@anarchy.test', 'Kyle Hired');
  await q("update public.profiles set role='employee', active=true where id in ($1,$2,$3)", [braden, dan, kyle]);
  const unit = async (no, type, drv) => (await q("insert into public.units (unit_number, type, make, driver_id, insurance_expiry) values ($1,$2,'Kenworth',$3,'2027-03-01') returning id", [no, type || 'truck', drv || null])).rows[0].id;
  const c855 = await unit('C855', 'truck', braden), c861 = await unit('C861', 'truck', kyle), c852 = await unit('03/C852', 'truck', dan), c856 = await unit('05/C856'), t20 = await unit('T20', 'trailer');
  await q("update public.units set report_separately = true where id = $1", [c855]); // fleet_43, live today

  // ---- the migration: only adds, safe twice, sets the C855 data ----
  const pol = async (where) => (await q("select md5(string_agg(schemaname||tablename||policyname||permissive||coalesce(qual,'')||coalesce(with_check,''), '|' order by schemaname, tablename, policyname)) h from pg_policies where " + where)).rows[0].h;
  const oldNames = "policyname not like '%lease%'";
  const before = await pol(oldNames), fnBefore = (await q("select md5(string_agg(proname||prosrc, '|' order by proname)) h from pg_proc where pronamespace='public'::regnamespace and proname not like '%lease%' and proname not in ('ticket_on_separate_unit', 'load_ticket_guard')")).rows[0].h;
  const guardBefore = fs.readFileSync(path.join(__dirname, 'fixtures', 'load_ticket_guard.live.txt'), 'utf8'); // the function as it is live today (fleet_28 + fleet_39 + later)
  const mig = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_45_lease_operators.sql'), 'utf8');
  await q(mig); await q(mig);
  ok(await pol(oldNames) === before, 'fleet_45 (run twice) leaves every existing policy exactly as it was');
  ok((await q("select md5(string_agg(proname||prosrc, '|' order by proname)) h from pg_proc where pronamespace='public'::regnamespace and proname not like '%lease%' and proname not in ('ticket_on_separate_unit', 'load_ticket_guard')")).rows[0].h === fnBefore, 'fleet_45 changes no existing function except ticket_on_separate_unit (widened)');
  const guardAfter = (await q("select prosrc from pg_proc where proname='load_ticket_guard'")).rows[0].prosrc;
  const gi = guardAfter.indexOf('  -- fleet_45:'), gj = guardAfter.indexOf('  if not public.is_admin() then');
  ok(gi > 0 && guardAfter.slice(0, gi) + guardAfter.slice(gj) === guardBefore, 'load_ticket_guard: the only change is one added lease-admin branch; every other line is exactly as it was');
  ok(!/\b(drop\s+table|drop\s+column|delete\s+from|truncate)\b/i.test(mig.replace(/--.*$/gm, '')), 'fleet_45 has no drop table / drop column / delete / truncate');
  const pb = (await q('select lease_operator, lease_admin from public.profiles where id=$1', [braden])).rows[0];
  ok(pb.lease_operator === true && pb.lease_admin === true, 'the data step marks Braden as a lease operator with lease admin on (Chad approved it)');
  await as(admin, () => q("update public.profiles set lease_admin = false where id = $1", [braden])); // baseline first: switched off, then Chad switches it on below
  ok((await q('select owner_id from public.units where id=$1', [c855])).rows[0].owner_id === braden, 'C855 is owned by Braden');
  await q("update public.units set owner_id=$1 where id=$2", [braden, c861]); // a second Braden truck, driven by Kyle (not flagged report_separately)

  // ---- data ----
  await q("insert into public.lane_rates (customer, from_location, to_location, basis, rate_m3, fsc_type, fsc_value) values ('Kelt Exploration Ltd','A','B','m3',24,'percent',10)");
  const tk = async (drv, no, u) => (await q("insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status) values ($1, current_date, $2, $3, 'Kelt','A','B',10,'submitted') returning id", [drv, no, u])).rows[0].id;
  const tB200 = await tk(braden, 'B-200', c855), tB100 = await tk(braden, 'B-100', c856), tK1 = await tk(kyle, 'K-1', c861), tD1 = await tk(dan, 'D-100', c852), tK0 = await tk(kyle, 'K-0', null);
  for (const t of [tB200, tK1, tD1]) await q("insert into public.load_ticket_rates (id, source, basis, rate_m3, fsc_type, fsc_value) values ($1,'approved','m3',24,'percent',10)", [t]);
  await q("insert into public.driver_pay_settings (driver_id, pay_percent) values ($1, 30), ($2, 25), ($3, 28)", [braden, dan, kyle]);
  const log = async (u, w) => (await q("insert into public.maintenance_logs (unit_id, entry_type, date, work_done) values ($1,'maintenance',current_date,$2) returning id", [u, w])).rows[0].id;
  const lC855 = await log(c855, 'Oil change C855'), lC852 = await log(c852, 'Brakes C852');
  await q("insert into public.maintenance_log_costs (id, cost) values ($1, 300), ($2, 4200)", [lC855, lC852]);
  await q("insert into public.maintenance_schedules (unit_id, name, interval_days) values ($1,'PM-A',90), ($2,'PM-A',90)", [c855, c852]);
  await q("insert into public.defects (unit_id, item_key, item_label, severity, status, reported_by) values ($1,'tires','Tires','minor','open',$3), ($2,'lights','Lights','major','open',$4)", [c855, c852, braden, dan]);
  await q("insert into public.inspections (kind, unit_id, driver_id, driver_name, inspected_at, result, certified) values ('pre_trip',$1,$3,'B',now(),'ok',true), ('pre_trip',$2,$4,'D',now(),'ok',true), ('pre_trip',$5,$3,'B',now(),'ok',true)", [c855, c852, braden, dan, c856]);
  await q("insert into public.binder_docs (unit_id, item_key) values ($1,'registration'), ($2,'registration')", [c855, c852]);
  await q("insert into storage.objects(bucket_id,name,owner,metadata) values ('safety-files',$1,$3,'{}'), ('safety-files',$2,$3,'{}'), ('safety-files',$4,$3,'{}')", ['binder/' + c855 + '/reg.pdf', 'binder/' + c852 + '/reg.pdf', admin, 'logs/' + lC855 + '/inv.pdf']);
  await q("insert into public.nordic_invoices (invoice_no, work_month, unit_id, unit_label, sheet_name, tickets, total_due_submitted) values ('130', to_char(current_date,'YYYY-MM'), $1, '03/C852', 'C852', 1, 4000)", [c852]);

  // ---- before Chad gives lease admin access: Braden is a plain driver, exactly as today ----
  ok((await rows(braden, 'select id from public.units where not deleted')).length === 5, 'lease admin OFF: Braden reads the unit list like every driver (all 5 units, as today)');
  ok((await rows(braden, "select ticket_number from public.load_tickets order by 1")).map(r => r.ticket_number).join() === 'B-100,B-200', 'lease admin OFF: Braden reads only his own tickets');
  const danUnits0 = (await rows(dan, 'select id from public.units')).length;

  // ---- Chad switches lease admin on (profiles stay admin-only to change) ----
  ok(await tryAs(braden, "update public.profiles set lease_admin = true where id = $1", [braden]) === 'nochange', 'Braden cannot give himself lease admin');
  ok(await tryAs(admin, "update public.profiles set lease_admin = true where id = $1", [braden]) === false, 'Chad switches lease admin on for Braden');

  // ---- what Braden reads through the API now: his own equipment only ----
  const bu = (await rows(braden, 'select unit_number from public.units order by 1')).map(r => r.unit_number);
  ok(bu.length === 5, 'the unit list stays readable like for every driver, so the truck picker works on any truck (' + bu.join() + ')');
  ok((await rows(braden, 'select work_done from public.maintenance_logs')).map(r => r.work_done).join() === 'Oil change C855', 'maintenance logs: only C855\'s');
  ok((await rows(braden, 'select cost from public.maintenance_log_costs')).map(r => +r.cost).join() === '300', 'maintenance costs: only his own ($300), not the company\'s $4,200');
  ok((await rows(braden, 'select unit_id from public.maintenance_schedules')).every(r => r.unit_id === c855), 'maintenance schedules: only his units');
  ok((await rows(braden, 'select item_label from public.defects order by 1')).map(r => r.item_label).join() === 'Lights,Tires', 'open defects stay readable like for every driver (the do-not-drive warning on any truck); their repair costs are not (below)');
  ok((await rows(braden, 'select id from public.defect_repair_costs')).length === 0, 'defect repair costs: none of the company\'s');
  const bi = await rows(braden, 'select unit_id from public.inspections order by 1');
  ok(bi.length === 2 && !bi.some(r => r.unit_id === c852), 'inspections: his units, plus his own pre-trip on a company truck (his driver history); none of Dan\'s');
  ok((await rows(braden, 'select unit_id from public.binder_docs')).every(r => r.unit_id === c855), 'binder / document slots: only his units');
  const bf = (await rows(braden, "select name from storage.objects where bucket_id='safety-files' order by 1")).map(r => r.name.split('/')[0] + '/' + (r.name.includes(c855) || r.name.includes(lC855) ? 'his' : 'other'));
  ok(bf.join() === 'binder/his,logs/his', 'files: his binder file and his log attachment only, never 03/C852\'s binder file: ' + bf.join());
  const bt = (await rows(braden, 'select ticket_number from public.load_tickets order by 1')).map(r => r.ticket_number);
  ok(bt.join() === 'B-100,B-200,K-0,K-1', 'loads: his own (B-100, B-200), Kyle\'s load on his truck C861 (K-1) and Kyle\'s no-truck load (K-0, same rule as C855: driver assigned to his unit); never Dan\'s D-100: ' + bt.join());
  ok((await rows(braden, 'select id from public.load_ticket_rates')).map(r => r.id).sort().join() === [tB200, tK1].sort().join(), 'locked rates: only for the loads on his units (B-200, K-1), not D-100');
  const bp = (await rows(braden, 'select full_name from public.profiles order by 1')).map(r => r.full_name);
  ok(bp.join() === 'Braden Fiesel,Kyle Hired', 'profiles: himself and the driver assigned to his unit (Kyle); not Chad, not Dan: ' + bp.join());
  for (const t of ['lane_rates', 'customer_rates', 'customer_axle_rates', 'nordic_invoices', 'nordic_month_payments', 'load_ticket_import', 'driver_pay_access']) {
    ok((await rows(braden, 'select * from public.' + t)).length === 0, 'Braden cannot read ' + t + ' (company rates, FSC, invoices, pay settings)');
  }
  ok((await rows(braden, 'select driver_id from public.driver_pay_settings')).every(r => r.driver_id === braden), "Braden reads only his own pay %, not Kyle's or Dan's");
  const kd = await rows(kyle, 'select ticket_number from public.load_tickets'); ok(kd.map(r => r.ticket_number).sort().join() === 'K-0,K-1', 'Kyle still reads only his own tickets');
  ok((await rows(dan, 'select id from public.units')).length === danUnits0, 'Dan (a company driver) is unchanged: still reads the whole unit list');
  ok((await rows(admin, 'select id from public.units')).length === 5 && (await rows(admin, 'select id from public.maintenance_log_costs')).length === 2, 'Chad still reads everything');

  // ---- what Braden can change: his own equipment only ----
  ok(await tryAs(braden, "update public.units set insurance_expiry = '2027-09-30', plate = 'LEASE1' where id = $1", [c855]) === false, 'Braden can edit C855 (insurance expiry, plate)');
  ok(await tryAs(braden, "update public.units set plate = 'HACK' where id = $1", [c852]) === 'nochange', 'Braden cannot edit company unit 03/C852');
  await as(braden, () => q("update public.units set owner_id = null, driver_id = $2, report_separately = false where id = $1", [c855, dan]));
  const g = (await q('select owner_id, driver_id, report_separately from public.units where id=$1', [c855])).rows[0];
  ok(g.owner_id === braden && g.driver_id === braden && g.report_separately === true, 'Braden cannot change C855\'s owner, assigned driver or report-separately switch (kept as Chad set them)');
  const newLog = (await as(braden, () => q("insert into public.maintenance_logs (unit_id, entry_type, date, work_done, created_by) values ($1,'maintenance',current_date,'Greased C855',$2) returning id", [c855, braden]))).rows[0].id;
  ok(!!newLog, 'Braden adds a maintenance log on C855');
  ok(await tryAs(braden, "insert into public.maintenance_log_costs (id, cost) values ($1, 125)", [newLog]) === false, 'and its cost');
  ok(await tryAs(braden, "insert into public.maintenance_logs (unit_id, entry_type, date, work_done) values ($1,'maintenance',current_date,'x')", [c852]) === '42501', 'Braden cannot add a log on 03/C852');
  ok(await tryAs(braden, "insert into public.maintenance_log_costs (id, cost) values ($1, 1)", [lC852]) === '42501', 'Braden cannot add a cost to a company log');
  ok(await tryAs(braden, "update public.maintenance_log_costs set cost = 1 where id = $1", [lC852]) === 'nochange', 'Braden cannot change a company log cost');
  ok(await tryAs(braden, "update public.defects set status='repaired', repaired_at=current_date, repaired_by=$2, repair_note='new tire' where unit_id = $1 and status='open'", [c855, braden]) === false, 'Braden closes the C855 repair');
  ok(await tryAs(braden, "update public.defects set note='x' where unit_id = $1", [c852]) === '42501', 'Braden cannot edit a company defect (closing an open one as a repaired defect is what any driver can do today, unchanged)');
  ok(await tryAs(braden, "update public.binder_docs set doc_number='REG-855', expires_on='2027-06-01' where unit_id = $1", [c855]) === false, 'Braden updates a C855 document slot');
  // pre-trips and defect reports on ANY truck stay as they are for every driver
  ok(await tryAs(braden, "insert into public.inspections (kind, unit_id, driver_id, driver_name, inspected_at, result, certified) values ('pre_trip',$1,$2,'Braden',now(),'ok',true)", [c852, braden]) === false, 'Braden does a pre-trip on company truck 03/C852 (truck picker unchanged)');
  ok(await tryAs(braden, "insert into public.defects (unit_id, item_key, item_label, severity, status, reported_by) values ($1,'horn','Horn','minor','open',$2)", [c852, braden]) === false, 'and reports a defect on it');
  ok(await tryAs(braden, "insert into public.inspections (kind, unit_id, driver_id, driver_name, inspected_at, result, certified) values ('pre_trip',$1,$2,'Dan',now(),'ok',true)", [c852, dan]) === '42501', 'but not as somebody else');
  // ---- loads: approve and set rates on his own units, enforced in the database ----
  const stat = async id => (await q('select status, approved_by, volume_m3 from public.load_tickets where id=$1', [id])).rows[0];
  ok(await tryAs(braden, "update public.load_tickets set volume_m3 = 99 where id = $1", [tK1]) === '42501', "Braden cannot edit Kyle's load itself (only its status and rate)");
  ok(await tryAs(braden, "update public.load_tickets set status='approved' where id = $1", [tD1]) === 'nochange', "Braden cannot approve Dan's company load");
  ok((await stat(tD1)).status === 'submitted', "Dan's load stays submitted");
  ok(await tryAs(braden, "update public.load_tickets set status='approved' where id = $1", [tK0]) === '23514', 'approving a load with no rate set fails (he cannot read the company rate cards)');
  ok(await tryAs(braden, "insert into public.load_ticket_rates (id, source, basis, rate_m3) values ($1,'override','m3',20)", [tK0]) === false, 'Braden sets a rate on Kyle\'s no-truck load');
  ok(await tryAs(braden, "update public.load_tickets set status='approved' where id = $1", [tK0]) === false, 'and approves it');
  const sK0 = await stat(tK0); ok(sK0.status === 'approved' && sK0.approved_by === braden, 'approved by Braden (who and when are stamped)');
  ok(await tryAs(braden, "update public.load_ticket_rates set rate_m3 = 99 where id = $1", [tK0]) === 'nochange', 'an approved load\'s rate cannot be changed until it is un-approved');
  ok(await tryAs(braden, "update public.load_tickets set status='submitted' where id = $1", [tK0]) === false, 'Braden un-approves it');
  ok((await stat(tK0)).approved_by === null, '(approver cleared)');
  ok(await tryAs(braden, "update public.load_ticket_rates set rate_m3 = 22 where id = $1", [tK0]) === false, 'and changes the rate');
  ok(await tryAs(braden, "update public.load_tickets set status='approved' where id = $1", [tK0]) === false, 'and approves again');
  ok(await tryAs(braden, "insert into public.load_ticket_rates (id, source, basis, rate_m3) values ($1,'override','m3',5)", [tD1]) === '42501', "Braden cannot set a rate on Dan's company load");
  ok(await tryAs(braden, "update public.load_ticket_rates set rate_m3 = 1 where id = $1", [tD1]) === 'nochange', "nor change Dan's locked rate");
  ok(await tryAs(braden, "update public.load_ticket_rates set rate_m3 = 1 where id = $1", [tB100]) === 'nochange', 'nor a rate on his own load on a company truck (B-100): that is company revenue');
  ok(await tryAs(braden, "update public.load_tickets set status='approved' where id = $1", [tB100]) === false && (await stat(tB100)).status === 'submitted', 'his own load on a company truck cannot be approved by him (status stays submitted)');
  const lane = (await q('select id from public.lane_rates limit 1')).rows[0].id;
  ok(await tryAs(braden, "insert into public.load_ticket_rates (id, source, basis, rate_m3, lane_id) values ($1,'override','m3',5,$2)", [tB200, lane]) === '42501', 'a rate cannot point at a company lane');
  ok(await tryAs(braden, "insert into public.load_ticket_rates (id, source, basis, rate_m3) values ($1,'imported','m3',5)", [tB200]) === '42501', 'nor be "imported"');
  ok(await tryAs(braden, "update public.load_tickets set status='approved' where id = $1", [tB200]) === false && (await stat(tB200)).status === 'approved', 'he approves his own load on C855 (B-200, rate already locked)');
  ok(await tryAs(braden, "update public.load_tickets set volume_m3 = 5 where id = $1", [tB200]) === '42501', 'and cannot edit it once approved');
  ok(await tryAs(braden, "update public.load_tickets set status='submitted' where id = $1", [tB200]) === false, '(un-approves it again for the checks below)');
  ok(await tryAs(braden, "update public.load_tickets set volume_m3 = 12 where id = $1", [tB200]) === false && +(await stat(tB200)).volume_m3 === 12, 'he can still edit his own submitted ticket as a driver, exactly as before');
  ok(await tryAs(kyle, "update public.load_tickets set status='approved' where id = $1", [tK1]) === 'nochange' || (await stat(tK1)).status === 'submitted', 'Kyle (a plain driver) still cannot approve');
  const upsert = (id, st, vol) => tryAs(braden, "insert into public.load_tickets (id, driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status, approved_by) select id, driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, $3, $2, case when $2 = 'approved' then $4::uuid end from public.load_tickets where id = $1 on conflict (id) do update set status = excluded.status, approved_by = excluded.approved_by, volume_m3 = excluded.volume_m3", [id, st, vol, braden]);
  ok(await upsert(tK1, 'approved', 10) === false && (await stat(tK1)).approved_by === braden, 'Braden approves Kyle\'s load on C861 the way the app saves it (an upsert; rate already locked)');
  ok(await upsert(tK1, 'approved', 77) === '42501' && +(await stat(tK1)).volume_m3 === 10, 'the same upsert cannot change the load\'s volume');
  ok(await tryAs(braden, "insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, volume_m3, status) values ($1, current_date, 'FAKE', $2, 10, 'approved')", [kyle, c861]) === '42501', 'Braden cannot create a load for another driver, even on his own unit');
  ok(await upsert(tD1, 'approved', 10) !== false && (await stat(tD1)).status === 'submitted', 'nor approve Dan\'s company load');
  const newU = (await as(braden, () => q("insert into public.units (unit_number, type, owner_id) values ('C870','truck', null) returning id, owner_id, report_separately"))).rows[0];
  ok(newU.owner_id === braden && newU.report_separately === true, 'a unit Braden adds is his and reported separately');
  ok(await tryAs(braden, "insert into public.lease_admin_changes (table_name, row_id, action) values ('units', $1, 'update')", [c852]) === '42501', 'Braden cannot write the change log himself');

  // ---- the change log ----
  const log1 = await rows(admin, "select * from public.lease_admin_changes order by changed_at");
  ok(log1.length >= 6 && log1.every(c => c.changed_by === braden && c.changed_by_name === 'Braden Fiesel'), 'every change Braden made is logged with who (' + log1.length + ' entries)');
  const uchg = log1.filter(c => c.table_name === 'units' && c.action === 'update' && c.row_id === c855)[0];
  ok(uchg && uchg.old_row.plate === null && uchg.new_row.plate === 'LEASE1' && !!uchg.changed_at && uchg.unit_id === c855, 'the C855 edit is logged with before (no plate) and after (LEASE1), when, and the unit');
  ok(log1.some(c => c.table_name === 'maintenance_logs' && c.action === 'insert' && c.row_id === newLog) && log1.some(c => c.table_name === 'maintenance_log_costs' && c.unit_id === c855), 'the new log and its cost are logged against C855');
  ok((await rows(braden, 'select id from public.lease_admin_changes')).length === log1.length, 'Braden reads his own change log');
  ok((await rows(dan, 'select id from public.lease_admin_changes')).length === 0, 'Dan reads none of it');
  ok(log1.some(c => c.table_name === 'load_tickets' && c.row_id === tK0 && c.new_row.status === 'approved') && log1.some(c => c.table_name === 'load_ticket_rates' && c.row_id === tK0 && c.action === 'insert'), 'approving a load and setting its rate are in the change log');
  ok(!log1.some(c => c.unit_id === c852 || c.row_id === tD1 || c.row_id === tB100), 'nothing about company truck 03/C852 (his pre-trip, defect report) or company loads is logged as a lease-admin change');
  ok(log1.some(c => c.table_name === 'units' && c.action === 'insert' && c.row_id === newU.id), 'the unit Braden added is logged');
  const n0 = log1.length;
  await as(admin, () => q("update public.units set notes = 'Chad was here' where id = $1", [c855]));
  ok((await q('select count(*)::int n from public.lease_admin_changes')).rows[0].n === n0, "Chad's own edit of Braden's unit is allowed and not logged as a lease-admin change");

  // ---- Chad overrules ----
  ok(await tryAs(braden, 'select public.admin_revert_lease_change($1)', [uchg.id]) === '42501', 'Braden cannot undo changes');
  const rv = (await as(admin, () => q('select public.admin_revert_lease_change($1) j', [uchg.id]))).rows[0].j;
  const u2 = (await q('select plate, insurance_expiry::text, notes from public.units where id=$1', [c855])).rows[0];
  ok(rv.ok && u2.plate === null && u2.insurance_expiry === '2027-03-01', 'Chad undoes Braden\'s C855 edit: plate and insurance expiry are back');
  ok(u2.notes === null, '(the undo restores the whole row as it was before Braden\'s edit)');
  ok((await q('select reverted_at, reverted_by from public.lease_admin_changes where id=$1', [uchg.id])).rows[0].reverted_by === admin, 'the change is marked undone by Chad');
  const ins = log1.filter(c => c.table_name === 'maintenance_logs' && c.action === 'insert' && c.row_id === newLog)[0];
  await as(admin, () => q('select public.admin_revert_lease_change($1)', [ins.id]));
  ok((await q('select deleted from public.maintenance_logs where id=$1', [newLog])).rows[0].deleted === true, 'undoing an added log removes it (soft delete, like the app)');
  ok((await as(admin, () => q('select public.admin_revert_lease_change($1) j', [ins.id]))).rows[0].j.already === true, 'undo twice is harmless');

  const aprv = log1.filter(c => c.table_name === 'load_tickets' && c.row_id === tK0 && c.new_row.status === 'approved').pop();
  await as(admin, () => q('select public.admin_revert_lease_change($1)', [aprv.id]));
  ok((await stat(tK0)).status === 'submitted', 'Chad undoes the approval of K-0');
  const rinsId = (await q("select id from public.lease_admin_changes where table_name='load_ticket_rates' and row_id=$1 and action='insert'", [tK0])).rows[0].id;
  ok(await tryAs(admin, "select public.admin_revert_lease_change($1)", [rinsId]) === false, 'Chad undoes the rate Braden set on K-0 (the approval is already undone)');
  ok((await q('select deleted from public.load_ticket_rates where id=$1', [tK0])).rows[0].deleted === true, '(the rate is removed)');
  const uinsId = (await q("select id from public.lease_admin_changes where table_name='units' and action='insert' and row_id=$1", [newU.id])).rows[0].id;
  await as(admin, () => q('select public.admin_revert_lease_change($1)', [uinsId]));
  ok((await q('select deleted from public.units where id=$1', [newU.id])).rows[0].deleted === true, 'Chad undoes the unit Braden added (removed, soft delete)');
  // ---- pay: a lease operator's unit is not paid by Anarchy (fleet_44 widened) ----
  await q("update public.units set report_separately = false where id = $1", [c861]);
  const kp = (await rows(kyle, 'select ticket_number from public.my_ticket_pay(null, null) order by 1')).map(r => r.ticket_number);
  ok(!kp.includes('K-1'), "Kyle's load on Braden's C861 gets no Anarchy pay line even without the report-separately switch (owned by a lease operator): " + kp.join());
  ok((await rows(dan, 'select ticket_number from public.my_ticket_pay(null, null)')).map(r => r.ticket_number).join() === 'D-100', "Dan's pay is unchanged");

  // ---- anon / helpers ----
  await q('begin'); await q('set local role anon'); let aerr = null; try { await q('select public.is_lease_admin()'); } catch (e) { aerr = e.code; } await q('rollback');
  ok(aerr === '42501', 'anon cannot call the lease helpers');

  // ---- Chad switches lease admin off: Braden is a plain driver again ----
  await as(admin, () => q("update public.profiles set lease_admin = false where id = $1", [braden]));
  ok((await rows(braden, 'select id from public.units')).length === 6, 'lease admin OFF again: Braden reads the full unit list like any driver');
  ok(await tryAs(braden, "update public.load_tickets set status='approved' where id = $1", [tK0]) === 'nochange', 'and can no longer approve loads');
  ok((await rows(braden, 'select ticket_number from public.load_tickets order by 1')).map(r => r.ticket_number).join() === 'B-100,B-200', "and only his own tickets (Kyle's K-1 gone)");
  ok(await tryAs(braden, "update public.units set plate = 'X' where id = $1", [c855]) === 'nochange', 'and can no longer edit C855');
  ok((await rows(braden, 'select cost from public.maintenance_log_costs')).length === 0, 'and no longer reads maintenance costs');

  // This test re-applies fleet_45, whose load_ticket_guard predates the dated rate history, which put the old
  // undated customer-card lookup back and made e2e-rate-history fail later in the same run (Dateco, August).
  // Put the current schema (fleet_46 dated lookup and everything after it) back before later tests run.
  await q(fs.readFileSync(path.join(__dirname, '..', 'supabase', 'schema.sql'), 'utf8'));
  ok((await q("select prosrc from pg_proc where proname='load_ticket_guard'")).rows[0].prosrc.includes('customer_card_on'), 'after this test, load_ticket_guard is back to the current dated-card version (schema.sql re-applied)');

  console.log('\n' + passed + ' checks passed');
  await db.end();
})().catch(e => { console.error(e.message || e); process.exit(1); });
