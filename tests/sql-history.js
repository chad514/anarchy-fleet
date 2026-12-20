// fleet_39: Nordic history import. Runs the import script on a few invented sample rows against schema.sql and checks
// the lock, the privacy rules (drivers see only their own tickets, never invoices/FSC/rates) and that history is not priced.
// Usage: PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-history.js
const { Client } = require('pg');
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q('truncate public.nordic_invoices, public.nordic_month_payments, public.load_ticket_import, public.driver_pay_access, public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.driver_equipment, public.defects, public.inspections, storage.objects, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users;');
  const mkUser = async (email, name) => (await q("insert into auth.users(email, raw_user_meta_data) values ($1, jsonb_build_object('full_name', $2::text)) returning id", [email, name])).rows[0].id;
  async function as(uid, fn) {
    await q('begin');
    try {
      if (uid) { await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: 'authenticated' })]); await q('set local role authenticated'); }
      else { await q("select set_config('request.jwt.claims', '{\"role\":\"anon\"}', true)"); await q('set local role anon'); }
      const r = await fn(); await q('commit'); return r;
    } catch (e) { await q('rollback'); throw e; }
  }
  const fails = async (uid, sql, params) => { try { const r = await as(uid, () => q(sql, params)); return r.rowCount === 0 ? 'nochange' : false; } catch (e) { return e.code || e.message; } };

  const chad = await mkUser('chad@anarchy.test', 'Chad Gross');
  const invite = async (email, name) => { await as(chad, () => q("insert into public.invites(email, full_name, role, invited_by) values ($1,$2,'employee',$3)", [email, name, chad])); return mkUser(email, 'x'); };
  const kyle = await invite('kyle@anarchy.test', 'Kyle Gross'), brandon = await invite('brandon@anarchy.test', 'Brandon Gross'), braden = await invite('braden@anarchy.test', 'Braden Fiesel');
  await q("insert into public.units(unit_number, type) values ('01/C850','truck'), ('02/C851','truck')");

  // ---- the import script on invented rows ----
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-'));
  const run = () => execFileSync('python3', [path.join(__dirname, '..', 'tools', 'import_nordic_history.py'), '--src', path.join(__dirname, 'fixtures', 'nordic-history'), '--out', out], { encoding: 'utf8' });
  const rep = JSON.parse(run());
  ok(rep.tickets === 7 && rep.drivers_unmatched.Derek === 1 && rep.blank_unit_rows === 1, 'script reads 7 sample tickets, flags Derek (no profile) and one blank unit');
  const apply = async () => { for (const f of fs.readdirSync(out).filter(f => /^(00|01|02).*\.sql$/.test(f)).sort()) await q(fs.readFileSync(path.join(out, f), 'utf8')); };
  await apply();
  const cnt = async (sql) => +(await q(sql)).rows[0].n;
  ok(await cnt("select count(*) n from public.load_tickets where source = 'nordic_import' and status = 'approved'") === 7, '7 imported tickets, all approved, source nordic_import');
  ok(await cnt("select count(*) n from public.load_ticket_rates where source = 'imported'") === 7 && await cnt('select count(*) n from public.load_ticket_import') === 7, 'each ticket carries its own imported rate row and a billing detail row');
  ok(await cnt('select count(*) n from public.nordic_invoices') === 5 && await cnt('select count(*) n from public.nordic_month_payments') === 3, '5 invoices (incl. a February one with no tickets) and 3 month payment rows');
  const derek = (await q("select driver_id, driver_name, unit_id from public.load_tickets where ticket_number = '900004'")).rows[0];
  ok(derek.driver_id === null && derek.driver_name === 'Derek' && derek.unit_id, 'a driver with no profile is kept by name only');
  ok((await q("select unit_id from public.load_tickets where ticket_number = '900005'")).rows[0].unit_id === null, 'a sheet that is not a unit leaves the unit blank');
  const r2 = (await q("select r.basis, r.rate_m3, r.rate_hour, r.rate_wait, r.other_charges from public.load_ticket_rates r join public.load_tickets t on t.id = r.id where t.ticket_number = '900002'")).rows[0];
  ok(r2.basis === 'm3' && +r2.rate_m3 === 24 && +r2.rate_wait === 150 && r2.other_charges[0].amount === 54.25, 'rate row keeps m3 rate, wait rate and the FSC the workbook typed (as an other charge)');
  const dual = (await q("select r.basis, r.rate_m3, r.rate_hour, r.chainup_charge from public.load_ticket_rates r join public.load_tickets t on t.id = r.id where t.ticket_number = '900003'")).rows[0];
  ok(dual.basis === 'both' && +dual.rate_m3 === 24 && +dual.rate_hour === 215 && +dual.chainup_charge === 100, 'a ticket with m3 and hours keeps both rates and the chain-up charge');
  const orphan = (await q("select r.rate_m3, r.rate_hour, t.wait_hours from public.load_ticket_rates r join public.load_tickets t on t.id = r.id where t.ticket_number = '900006'")).rows[0];
  ok(orphan.rate_m3 === null && orphan.rate_hour === null && +orphan.wait_hours === 3, 'a ticket with no main rate gets no invented rate (the app shows "no rate")');
  await apply();
  ok(await cnt("select count(*) n from public.load_tickets where source = 'nordic_import'") === 7 && await cnt('select count(*) n from public.nordic_invoices') === 5, 'running the import twice changes nothing (idempotent)');

  // ---- privacy: drivers see only their own tickets and none of the billing tables ----
  const kyleRows = (await as(kyle, () => q('select ticket_number, source from public.load_tickets order by 1'))).rows;
  ok(kyleRows.map(r => r.ticket_number).join() === '900001,900002,900006' && kyleRows.every(r => r.source === 'nordic_import'), 'a driver sees only their own imported tickets');
  ok((await as(brandon, () => q('select 1 from public.load_tickets'))).rowCount === 2, "another driver sees only theirs (Brandon's 2), none of Kyle's");
  for (const t of ['nordic_invoices', 'nordic_month_payments', 'load_ticket_import', 'load_ticket_rates']) ok((await as(kyle, () => q('select 1 from public.' + t))).rowCount === 0, 'a driver reads no rows from ' + t);
  ok(await fails(null, 'select 1 from public.nordic_invoices') === '42501', 'anon cannot read nordic_invoices');
  ok((await as(chad, () => q('select 1 from public.nordic_invoices'))).rowCount === 5 && (await as(chad, () => q('select 1 from public.load_ticket_import'))).rowCount === 7, 'admin reads the invoices and billing detail');
  for (const t of ['nordic_invoices', 'nordic_month_payments', 'load_ticket_import']) ok(await fails(chad, 'delete from public.' + t) === '42501', 'not even an admin can write ' + t + ' from the app');

  // ---- the lock ----
  const imp = (await q("select id from public.load_tickets where ticket_number = '900001'")).rows[0].id;
  ok(await fails(kyle, "update public.load_tickets set customer = 'X' where id = $1", [imp]) === 'nochange', 'a driver cannot edit an imported ticket');
  ok(await fails(chad, "update public.load_tickets set customer = 'X' where id = $1", [imp]) === '42501', 'an admin cannot edit an imported ticket either');
  ok(await fails(chad, "update public.load_tickets set status = 'submitted' where id = $1", [imp]) === '42501', 'an admin cannot un-approve it');
  ok(await fails(chad, "update public.load_ticket_rates set rate_hour = 1 where id = $1", [imp]) === '42501', 'nobody edits the imported rate');
  const mine = (await as(kyle, () => q("insert into public.load_tickets(ticket_date, ticket_number, customer, source, status) values ('2026-01-10', 'LIVE-1', 'Kelt', 'nordic_import', 'approved') returning id, source, status"))).rows[0];
  ok(mine.source === 'app' && mine.status === 'submitted', 'a ticket made in the app is always source app and submitted, whatever the phone sends');
  ok(await fails(chad, "insert into public.load_ticket_rates(id, source) values ($1, 'imported')", [mine.id]) === '42501', 'the app cannot create an imported rate');
  ok(await fails(kyle, "update public.load_tickets set source = 'nordic_import' where id = $1", [mine.id]) === false, 'a driver can still edit their own app ticket');
  ok((await q('select source from public.load_tickets where id = $1', [mine.id])).rows[0].source === 'app', '...and cannot turn it into history');
  await as(chad, () => q('update public.load_tickets set deleted = true where id = $1', [imp]));
  ok((await q('select deleted from public.load_tickets where id = $1', [imp])).rows[0].deleted === true, 'an admin may still remove (soft-delete) a wrong imported ticket');
  await q('update public.load_tickets set deleted = false where id = $1', [imp]);

  // ---- history is not priced, pay logic untouched ----
  await q("insert into public.lane_rates(customer, from_location, to_location, basis, rate_m3) values ('Kelt', null, null, 'both', 24)");
  await q("insert into public.driver_pay_settings(driver_id, pay_percent) values ($1, 30)", [kyle]);
  await q("update public.load_tickets set volume_m3 = 10 where id = $1", [mine.id]);
  const pay = (await as(kyle, () => q("select ticket_id, driver_pay from public.my_ticket_pay('2026-01')"))).rows;
  ok(pay.length === 1 && pay[0].ticket_id === mine.id, 'my_ticket_pay lists only the live ticket for January, not the 2 imported ones');
  ok(+pay[0].driver_pay === 72, 'the live ticket still pays 30% of 10 m3 x $24 = $72.00');

  // ---- fleet_58 (sample): the driver's own pay for imported history, own pay only ----
  const before = (await q("select md5(string_agg(t::text, '|' order by t.id)) a, (select md5(string_agg(i::text, '|' order by i.id)) from public.load_ticket_import i) b, (select md5(string_agg(r::text, '|' order by r.id)) from public.load_ticket_rates r) c from public.load_tickets t")).rows[0];
  await q("insert into public.driver_pay_settings(driver_id, pay_percent) values ($1, 25)", [brandon]);
  const kImp = (await as(kyle, () => q("select t.ticket_number, h.driver_pay, h.matched, h.pay_percent from public.my_imported_ticket_pay() h join public.load_tickets t on t.id = h.ticket_id order by 1"))).rows;
  ok(kImp.map(r => r.ticket_number).join() === '900001,900002,900006', "my_imported_ticket_pay returns only Kyle's own imported tickets");
  ok(+kImp[0].driver_pay === 290.25 && kImp[0].matched === true, 'imported hourly ticket: 30% of the saved line $967.50 = $290.25 (no FSC)');
  ok(+kImp[1].driver_pay === 246.60 && kImp[1].matched === true, 'imported m3 ticket with wait: 30% of ($672.00 + $150.00 wait) = $246.60, FSC $54.25 left out');
  ok(kImp[2].driver_pay === null && kImp[2].matched === false, 'imported ticket with no saved line amount is not matched (not priced yet, nothing invented)');
  const bImp = (await as(brandon, () => q("select t.ticket_number, h.driver_pay, h.matched from public.my_imported_ticket_pay() h join public.load_tickets t on t.id = h.ticket_id order by 1"))).rows;
  ok(bImp.map(r => r.ticket_number).join() === '900003,900007' && +bImp[0].driver_pay === 258.75 && +bImp[1].driver_pay === 150, 'Brandon gets only his own: dual m3+hourly $935 + $100 chain-up at 25% = $258.75, and $600 at 25% = $150.00');
  const kView = (await as(kyle, () => q("select d.*, t.source, t.ticket_number from public.driver_ticket_pay d join public.load_tickets t on t.id = d.id order by t.ticket_number"))).rows;
  ok(kView.map(r => r.ticket_number + ':' + r.source).join() === '900001:nordic_import,900002:nordic_import,900006:nordic_import,LIVE-1:app', 'driver_ticket_pay carries the live ticket and the imported ones');
  ok(kView.every(r => r.driver_id === kyle) && +kView.find(r => r.ticket_number === 'LIVE-1').driver_pay === 72, "every row is the driver's own and the live ticket's pay is unchanged ($72.00)");
  ok(!Object.keys(kView[0]).some(k => /rate|amount|line|fsc|cost|haul/i.test(k)), 'driver_ticket_pay still has no rate, amount, FSC or cost columns: ' + Object.keys(kView[0]).join(', '));
  const bView = (await as(brandon, () => q('select driver_id from public.driver_ticket_pay'))).rows;
  ok(bView.length === 2 && bView.every(r => r.driver_id === brandon), "Brandon's view holds only his 2 rows");
  ok(await fails(null, 'select * from public.my_imported_ticket_pay()') === '42501', 'anon cannot call my_imported_ticket_pay');
  await q("insert into public.driver_pay_access(driver_id, pay_type, hourly_wage) values ($1, 'hourly', 30) on conflict (driver_id) do update set pay_type = 'hourly', hourly_wage = 30", [kyle]);
  const kHr = (await as(kyle, () => q("select t.ticket_number, h.driver_pay from public.my_imported_ticket_pay() h join public.load_tickets t on t.id = h.ticket_id order by 1"))).rows;
  ok(+kHr[0].driver_pay === 135 && +kHr[2].driver_pay === 90, 'hourly pay type: imported tickets pay (hours + wait) x wage, 4.5 h x $30 = $135.00 and 3 wait h x $30 = $90.00');
  await q("delete from public.driver_pay_access where driver_id = $1", [kyle]);
  const after = (await q("select md5(string_agg(t::text, '|' order by t.id)) a, (select md5(string_agg(i::text, '|' order by i.id)) from public.load_ticket_import i) b, (select md5(string_agg(r::text, '|' order by r.id)) from public.load_ticket_rates r) c from public.load_tickets t")).rows[0];
  ok(before.a === after.a && before.b === after.b && before.c === after.c, 'reading imported pay changes no ticket, billing detail or rate row');
  await q("delete from public.driver_pay_settings where driver_id = $1", [brandon]);

  // ---- monthly totals tie to the script's expected figures ----
  const exp = fs.readFileSync(path.join(out, 'expected_by_month.csv'), 'utf8').trim().split('\n').slice(1).map(l => l.split(','));
  const got = (await q(fs.readFileSync(path.join(out, '90_verify.sql'), 'utf8').split(';')[0] + ';')).rows;
  ok(exp.every(e => { const g = got.find(r => r.month === e[0]); return g && +g.tickets === +e[2] + +e[3] && Math.abs(+g.app_total - +e[4]) < 0.005; }), 'database totals per month equal the script expected totals');

  // ---- the app wins: an app ticket with the same number + date is never replaced or duplicated ----
  await q("delete from public.nordic_invoices; delete from public.nordic_month_payments; delete from public.load_ticket_import; delete from public.load_ticket_rates where source = 'imported'; delete from public.load_tickets where source = 'nordic_import'");
  await q("insert into public.load_tickets (driver_id, ticket_date, ticket_number, volume_m3, source, status) values ($1, '2026-01-04', '900001', 30, 'app', 'submitted')", [kyle]);
  await apply();
  ok(await cnt("select count(*) n from public.load_tickets where ticket_number = '900001'") === 1 && await cnt("select count(*) n from public.load_tickets where ticket_number = '900001' and source = 'app' and volume_m3 = 30") === 1, 'import skips a workbook row when the app already has that ticket number + date (app ticket untouched)');
  ok(await cnt("select count(*) n from public.load_tickets where source = 'nordic_import'") === 6 && await cnt('select count(*) n from public.load_ticket_import') === 6 && await cnt("select count(*) n from public.load_ticket_rates where source = 'imported'") === 6, 'the skipped row leaves no orphan rate or billing rows; the other 6 import');
  await apply();
  ok(await cnt('select count(*) n from public.load_tickets') === 8, 're-running after a skip still changes nothing');

  // ---- deleting an employee keeps their history ----
  await q('delete from public.profiles where id = $1', [braden]);
  const kept = (await q("select driver_id, driver_name from public.load_tickets where ticket_number = '900005'")).rows[0];
  ok(kept.driver_id === null && kept.driver_name === 'Braden Fiesel', 'removing an employee keeps their imported tickets with their name');

  console.log('\nsql-history: ' + passed + ' checks passed');
  await db.end();
})().catch(e => { console.error(e.message); process.exit(1); });
