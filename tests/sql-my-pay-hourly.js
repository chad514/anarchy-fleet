// SQL tests for fleet_50 (bug 347118c5): hourly tickets whose hourly rate is saved on the ticket itself
// (load_ticket_rates, basis hourly, lane_id null) get the driver's own pay from my_ticket_pay, and driver_ticket_pay
// carries the caller's own pay rows (no rates, no FSC) even while "Can see rates" is on.
// Usage: PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-my-pay-hourly.js
const { Client } = require('pg');
const url = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const q = (s, p) => db.query(s, p);
  await q('truncate public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users;');
  const mkUser = async (email, name) => (await q("insert into auth.users(email, raw_user_meta_data) values ($1, jsonb_build_object('full_name', $2::text)) returning id", [email, name])).rows[0].id;
  async function as(uid, fn) {
    await q('begin');
    try {
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: 'authenticated' })]); await q('set local role authenticated');
      const r = await fn(); await q('commit'); return r;
    } catch (e) { await q('rollback'); throw e; }
  }
  const admin = await mkUser('owner@anarchy.test', 'Olivia Owner');
  const dan = await mkUser('dan@anarchy.test', 'Dan Driver');
  const sam = await mkUser('sam@anarchy.test', 'Sam Hauler');
  await q("update public.profiles set role='employee', active=true where id in ($1,$2)", [dan, sam]);
  await q("insert into public.driver_pay_settings (driver_id, pay_percent) values ($1, 25), ($2, 27)", [dan, sam]);
  await q("insert into public.customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('CNRL','both',185,150,100,'2026-01-01','percent',18.7), ('Arc','both',197.12,150,null,'2026-01-01','percent',20)");
  await q("insert into public.lane_rates (customer, from_location, to_location, basis, rate_m3) values ('Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6','m3',24)");
  const unit = (await q("insert into public.units (unit_number, type) values ('03','truck') returning id")).rows[0].id;
  const c855 = (await q("insert into public.units (unit_number, type, report_separately) values ('C855','truck', true) returning id")).rows[0].id;
  const ins = async (drv, num, cust, from, to, vol, hrs, wait, chain, u, source) => (await q(
    "insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, wait_hours, chain_ups, status, source) values ($1,'2026-12-02',$2,$3,$4,$5,$6,$7,$8,$9,$10,'approved',$11) returning id",
    [drv, num, u || unit, cust, from, to, vol, hrs, wait, chain, source || 'app'])).rows[0].id;
  // Dan: 153520-like hourly override with volume, wait; Arc-like hourly override; cube ticket; unpriced hourly-looking ticket; C855 hourly; imported hourly
  const t1 = await ins(dan, 'H-153520', 'CNRL', '6-3-78-12w6', '14-17-77-9w6', 25, 9, 2, 0);
  const t2 = await ins(dan, 'H-ARC', 'Arc', '100/5-21-64-4w6', '15-7-70-5w6', 25, 6.5, 1.5, 0);
  const t3 = await ins(dan, 'CUBE', 'Kelt', '11-31-073-08W6', '01-14-072-08W6', 28, null, null, 0);
  const t4 = await ins(dan, 'NORATE', 'Nobody Ltd', 'a', 'b', null, 3, null, 0);
  const t5 = await ins(dan, 'SEP', 'CNRL', '6-3-78-12w6', '14-17-77-9w6', 25, 9, 0, 0, c855);
  const t6 = await ins(dan, 'HIST', 'CNRL', '6-3-78-12w6', '14-17-77-9w6', 25, 9, 0, 0, unit, 'nordic_import');
  const t7 = await ins(sam, 'SAM-H', 'CNRL', '6-3-78-12w6', '14-17-77-9w6', 25, 4, 0, 1);
  const rate = (id, src, basis, rh, rw, cc, fsc) => q("insert into public.load_ticket_rates (id, source, basis, rate_hour, rate_wait, chainup_charge, fsc_type, fsc_value) values ($1,$2,$3,$4,$5,$6,'percent',$7)", [id, src, basis, rh, rw, cc, fsc]);
  await rate(t1, 'override', 'hourly', 185, 150, 100, 18.7);
  await rate(t2, 'override', 'hourly', 197.12, 150, null, 20);
  await rate(t5, 'override', 'hourly', 185, 150, 100, 18.7);
  await rate(t6, 'imported', 'hourly', 185, 150, 100, 18.7);
  await rate(t7, 'approved', 'hourly', 185, 150, 100, 18.7);

  const rows = async (uid, sql, p) => (await as(uid, () => q(sql, p))).rows;
  const d = await rows(dan, "select * from public.my_ticket_pay('2026-12', null)");
  const by = n => d.find(r => r.ticket_number === n);
  // 9 h x 185 + 2 h wait x 150 = 1,665 + 300 = 1,965; 25% = 491.25
  ok(by('H-153520') && by('H-153520').matched === true && Number(by('H-153520').pay_base) === 1965 && Number(by('H-153520').driver_pay) === 491.25, 'hourly override on the ticket (with volume, no lane): base $1,965.00, 25% = $491.25');
  // 6.5 x 197.12 = 1,281.28 + 1.5 x 150 = 225 -> 1,506.28; 25% = 376.57
  ok(by('H-ARC') && by('H-ARC').matched === true && Number(by('H-ARC').pay_base) === 1506.28 && Number(by('H-ARC').driver_pay) === 376.57, 'Arc hourly override: base $1,506.28, 25% = $376.57');
  ok(by('CUBE') && by('CUBE').matched === true && Number(by('CUBE').driver_pay) === 168, 'cube ticket unchanged: 28 x $24 = $672, 25% = $168.00');
  ok(by('NORATE') && by('NORATE').matched === false && by('NORATE').driver_pay == null, 'a ticket with hours but no lane and no saved hourly rate stays unpriced');
  ok(!by('SEP') && !by('HIST'), 'C855 (reported separately) and imported history are still left out');
  ok(d.every(r => !('fsc' in r) && !('fsc_value' in r)), 'my_ticket_pay returns no FSC columns');

  const s = await rows(sam, "select * from public.my_ticket_pay('2026-12', null)");
  // 4 x 185 = 740 + 1 chain x 100 = 840; 27% = 226.80
  ok(s.length === 1 && s[0].matched === true && Number(s[0].pay_base) === 840 && Number(s[0].driver_pay) === 226.8, 'approved hourly row with a chain-up: $840.00, 27% = $226.80');

  // driver_ticket_pay: own rows only, rates on
  const tp = await rows(dan, 'select * from public.driver_ticket_pay order by id');
  const keys = (await q("select attname from pg_attribute where attrelid='public.driver_ticket_pay'::regclass and attnum>0 and not attisdropped")).rows.map(r => r.attname);
  // fleet_58 (sample): driver_ticket_pay also carries the driver's own imported history rows (own pay only), for the Earned this year tile
  ok(tp.length === 5 && tp.every(r => r.driver_id === dan) && tp.some(r => r.id === t6 && r.matched === false), 'rates on: driver_ticket_pay gives Dan his own 4 app tickets plus his imported one (not matched: no saved line amount)');
  ok(!tp.some(r => r.id === t5), 'driver_ticket_pay still leaves out the C855 ticket');
  const tp1 = tp.find(r => r.id === t1), tp4 = tp.find(r => r.id === t4);
  ok(tp1 && tp1.matched === true && Number(tp1.driver_pay) === 491.25 && tp4 && tp4.matched === false, 'driver_ticket_pay: hourly ticket pay $491.25 matched; unpriced ticket not matched');
  ok(!tp.some(r => r.id === t7), "driver_ticket_pay never shows another driver's tickets");
  ok(keys.join() === 'id,driver_id,ticket_date,driver_pay,pay_percent,matched,deleted,created_at,updated_at,synced_at,pay_base,cube,hourly,wait,chain', 'fleet_64: driver_ticket_pay columns include pay_base and cube/hourly/wait/chain (no rates or FSC): ' + keys.join());
  ok(tp1 && Number(tp1.pay_base) === 1965 && Number(tp1.hourly) === 1665 && Number(tp1.wait) === 300 && tp1.cube == null, 'fleet_64: hourly override row carries pay base $1,965, hourly $1,665, wait $300, no cube');
  ok((await rows(dan, 'select * from public.load_ticket_rates')).length === 0, 'driver still cannot read load_ticket_rates');
  const sp = await rows(sam, 'select * from public.driver_ticket_pay');
  ok(sp.length === 1 && sp[0].id === t7 && Number(sp[0].driver_pay) === 226.8, "Sam sees only his own row");

  // rates off: still works, and no rate columns from my_ticket_pay
  await q("insert into public.driver_pay_access (driver_id, can_see_rates) values ($1, false)", [dan]);
  const off = await rows(dan, "select * from public.my_ticket_pay('2026-12', null) where ticket_number='H-153520'");
  ok(off[0].matched === true && Number(off[0].driver_pay) === 491.25 && off[0].rate_hour == null && off[0].pay_base == null && off[0].hourly == null, 'rates off: hourly ticket pay $491.25, rate and pay-base columns empty');
  ok((await rows(dan, 'select * from public.driver_ticket_pay')).length === 5, 'rates off: driver_ticket_pay still gives own rows (4 app + 1 imported)');
  ok((await rows(dan, 'select * from public.driver_ticket_pay')).every(r => r.pay_base == null && r.cube == null && r.hourly == null && r.wait == null && r.chain == null), 'rates off: driver_ticket_pay pay-base parts stay empty');

  // hourly pay type unchanged: (hours + wait) x wage
  await q("update public.driver_pay_access set pay_type='hourly', hourly_wage=30 where driver_id=$1", [dan]);
  const hp = await rows(dan, "select * from public.my_ticket_pay('2026-12', null) where ticket_number='H-153520'");
  ok(hp[0].pay_type === 'hourly' && Number(hp[0].driver_pay) === 330, 'hourly pay type: (9 h + 2 h wait) x $30 = $330.00, unchanged');

  await db.end();
  console.log('\nALL ' + passed + ' SQL MY-PAY HOURLY CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
