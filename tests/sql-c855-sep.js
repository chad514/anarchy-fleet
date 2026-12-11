// SQL / RLS test for "report a unit separately" (fleet_43): the switch only ADDS a column, only an admin can set it, the migration is
// safe to run twice and changes no policy, and a driver such as Braden still reads exactly his own loads, rates, pay and nothing of
// anyone else's or the company's (no FSC, no company totals, no other drivers).
// Usage: PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-c855-sep.js
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q("truncate public.nordic_invoices, public.nordic_month_payments, public.load_ticket_import, public.driver_pay_access, public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users");
  const mkUser = async (email, name) => (await q("insert into auth.users(email, raw_user_meta_data) values ($1, jsonb_build_object('full_name', $2::text)) returning id", [email, name])).rows[0].id;
  async function as(uid, fn) {
    await q('begin');
    try {
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: 'authenticated' })]); await q('set local role authenticated');
      const r = await fn(); await q('commit'); return r;
    } catch (e) { await q('rollback'); throw e; }
  }
  const tryAs = async (uid, sql, params) => { try { const r = await as(uid, () => q(sql, params)); return r.rowCount === 0 ? 'nochange' : false; } catch (e) { return e.code || e.message; } };

  const admin = await mkUser('chad@anarchy.test', 'Chad Gross');
  const braden = await mkUser('braden@anarchy.test', 'Braden Fiesel');
  const dan = await mkUser('dan@anarchy.test', 'Dan Driver');
  await q("update public.profiles set role='employee', active=true where id in ($1,$2)", [braden, dan]);
  const unit = async (no, extra) => (await q("insert into public.units (unit_number, type, make, leased) values ($1,'truck','Kenworth',$2) returning id", [no, !!extra])).rows[0].id;
  const c855 = await unit('C855', true), c852 = await unit('03/C852'), c856 = await unit('05/C856', true);

  ok((await q("select count(*) n from public.units where report_separately")).rows[0].n === '0', 'a new column defaults to off: no unit is reported separately until someone switches it on');

  // the migration: sets only C855, safe to run twice, touches no policy
  const pol = async () => (await q("select md5(string_agg(schemaname||tablename||policyname||coalesce(qual,'')||coalesce(with_check,''), '|' order by schemaname, tablename, policyname)) h from pg_policies")).rows[0].h;
  const before = await pol();
  const mig = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_43_report_separately.sql'), 'utf8');
  await q(mig); await q(mig);
  ok(await pol() === before, 'fleet_43 (run twice) changes no policy');
  const flagged = (await q("select unit_number from public.units where report_separately order by 1")).rows.map(r => r.unit_number);
  ok(flagged.length === 1 && flagged[0] === 'C855', 'fleet_43 switches on C855 and nothing else: ' + flagged.join(','));
  ok(!/\b(drop|delete|truncate)\b/i.test(mig.replace(/--.*$/gm, '')), 'the migration has no drop / delete / truncate');

  // data: Braden drives C855 (and once C856, and a no-truck ticket); Dan drives 03/C852
  await as(admin, () => q("insert into public.lane_rates (customer, from_location, to_location, basis, rate_m3, fsc_type, fsc_value) values ('Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6','m3',24,'percent',10)"));
  const tk = (drv, no, unitId, m3) => q("insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, product, volume_m3, status) values ($1, current_date, $2, $3, 'Kelt', '11-31-073-08W6', '01-14-072-08W6', 'Produced water', $4, 'submitted')", [drv, no, unitId, m3]);
  await tk(braden, 'B-200', c855, 40); await tk(braden, 'B-201', c855, 10); await tk(braden, 'B-300', null, 5); await tk(braden, 'B-100', c856, 12);
  await tk(dan, 'D-100', c852, 28);
  await q("insert into public.driver_pay_settings (driver_id, pay_percent) values ($1, 30), ($2, 25)", [braden, dan]);

  // Braden, through the API: his own tickets (all four, including the C855 ones), none of Dan's
  const mine = (await as(braden, () => q('select ticket_number, unit_id from public.load_tickets where not deleted order by ticket_number'))).rows;
  ok(mine.map(r => r.ticket_number).join() === 'B-100,B-200,B-201,B-300', "Braden still reads all of his own tickets, including the C855 ones: " + mine.map(r => r.ticket_number).join());
  ok(!mine.some(r => r.ticket_number === 'D-100'), "Braden never reads another driver's ticket");
  const dans = (await as(dan, () => q('select ticket_number from public.load_tickets where not deleted'))).rows.map(r => r.ticket_number);
  ok(dans.join() === 'D-100', "Dan reads only his own ticket, never Braden's C855 loads: " + dans.join());
  // rates, FSC and company data stay hidden from a driver
  for (const t of ['lane_rates', 'customer_rates', 'customer_axle_rates', 'load_ticket_rates', 'nordic_invoices', 'nordic_month_payments', 'load_ticket_import', 'maintenance_log_costs', 'defect_repair_costs']) {
    ok((await as(braden, () => q('select * from public.' + t))).rowCount === 0, 'Braden cannot read ' + t);
  }
  const lanes = (await as(braden, () => q('select * from public.driver_line_haul_lanes'))).rows;
  ok(lanes.length === 1 && Number(lanes[0].rate_m3) === 24 && lanes[0].fsc_type === undefined && lanes[0].fsc_value === undefined, 'Braden reads his line-haul $/m³ (24) with no FSC field');
  const pay = (await as(braden, () => q('select pay_percent from public.driver_pay_settings'))).rows;
  ok(pay.length === 1 && Number(pay[0].pay_percent) === 30, "Braden reads his own pay % only (30), not Dan's");
  const prev = (await as(braden, () => q("select public.preview_line_haul('Kelt','11-31-073-08W6','01-14-072-08W6', null, 40) as j"))).rows[0].j;
  ok(prev.matched === true && Number(prev.line_haul) === 960 && !('fsc' in prev) && !('total' in prev), 'Braden rate preview on a C855-size load: $960 line-haul, no FSC or total');

  // the switch: Braden (and any driver) cannot flip it; the admin can
  ok(await tryAs(braden, "update public.units set report_separately = false where id = $1", [c855]) === 'nochange', 'Braden cannot switch C855 back on the company totals');
  ok(await tryAs(dan, "update public.units set report_separately = true where id = $1", [c852]) === 'nochange', 'another driver cannot switch a unit to separate');
  ok(await tryAs(admin, "update public.units set report_separately = true where id = $1", [c856]) === false, 'an admin can switch a unit on');
  ok(await tryAs(admin, "update public.units set report_separately = false where id = $1", [c856]) === false, 'an admin can switch a unit off');
  ok((await q("select report_separately r from public.units where id=$1", [c855])).rows[0].r === true, 'C855 is still separate after the failed driver attempts');
  // admin sees everything as before
  ok((await as(admin, () => q('select 1 from public.load_tickets where not deleted'))).rowCount === 5, 'admin still reads all 5 tickets');

  // ===== fleet_44: loads on a unit reported separately are not paid by Anarchy, so my_ticket_pay (the server pay worker) leaves them out =====
  const LIVE_BRADEN = 'e4e9a7a7-3a73-4dde-8930-cda52a3b3efd';
  const pay0 = (await as(braden, () => q('select ticket_number from public.my_ticket_pay(null, null) order by ticket_number'))).rows.map(r => r.ticket_number);
  const mig44 = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_44_separate_unit_no_pay.sql'), 'utf8');
  const polB = await pol();
  await q(mig44); await q(mig44);
  ok(await pol() === polB, 'fleet_44 (run twice) changes no policy');
  ok(!/\b(drop|delete|truncate)\b/i.test(mig44.replace(/--.*$/gm, '')), 'fleet_44 has no drop / delete / truncate');
  ok((await q("select driver_id from public.units where id=$1", [c855])).rows[0].driver_id === null, 'the C855 driver step does nothing on a database without that profile');
  await q("insert into auth.users(id, email, raw_user_meta_data) values ($1, 'braden-live@anarchy.test', jsonb_build_object('full_name','Braden Live'))", [LIVE_BRADEN]);
  await q(mig44);
  ok((await q("select driver_id from public.units where id=$1", [c855])).rows[0].driver_id === LIVE_BRADEN, 'fleet_44 makes Braden (e4e9a7a7…) the assigned driver of C855');
  ok((await q("select count(*) n from public.units where driver_id=$1", [LIVE_BRADEN])).rows[0].n === '1', 'and of no other unit');
  const pay1 = (await as(braden, () => q('select ticket_number, driver_pay from public.my_ticket_pay(null, null) order by ticket_number'))).rows;
  ok(pay1.map(r => r.ticket_number).join() === 'B-100,B-300', 'my_ticket_pay: Braden is paid on B-100 and the no-truck B-300 (C855 driver is someone else here); C855 loads B-200 and B-201 get no pay line (' + pay1.map(r => r.ticket_number).join() + ')');
  ok(pay0.length >= 2, 'sanity: the pay worker returns tickets at all (' + pay0.length + ')');
  await q("update public.units set driver_id=$1 where id=$2", [braden, c855]);
  const pay2 = (await as(braden, () => q('select ticket_number, driver_pay from public.my_ticket_pay(null, null) order by ticket_number'))).rows;
  ok(pay2.map(r => r.ticket_number).join() === 'B-100' && Number(pay2[0].driver_pay) === 86.4, 'with Braden as C855 driver his no-truck B-300 is unpaid too; B-100 is still $288 × 30% = $86.40');
  ok((await as(dan, () => q('select ticket_number from public.my_ticket_pay(null, null)'))).rows.map(r => r.ticket_number).join() === 'D-100', "Dan's pay worker is unchanged: D-100 only");
  ok((await as(braden, () => q('select ticket_number from public.load_tickets where not deleted order by 1'))).rows.length === 4, 'Braden still reads all 4 of his tickets through the API');
  await q('begin'); await q('set local role anon');
  let anonErr = null; try { await q('select public.ticket_on_separate_unit(null, null)'); } catch (e) { anonErr = e.code; } await q('rollback');
  ok(anonErr === '42501', 'the new helper is not callable by anon (' + anonErr + ')');
  // This test re-applies fleet_44, whose my_ticket_pay predates the dated rate history (undated card lookup).
  // Put the current schema (fleet_46 dated lookup and everything after it) back before later tests run.
  await q(fs.readFileSync(path.join(__dirname, '..', 'supabase', 'schema.sql'), 'utf8'));
  ok((await q("select prosrc from pg_proc where proname='my_ticket_pay'")).rows[0].prosrc.includes('driver_pay_card_rates_on'), 'after this test, my_ticket_pay is back to the current dated-card version (schema.sql re-applied)');

  console.log('\n' + passed + ' checks passed');
  await db.end();
})().catch(e => { console.error(e.message || e); process.exit(1); });
