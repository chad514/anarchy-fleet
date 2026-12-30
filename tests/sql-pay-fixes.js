// SQL tests for fleet_66: m³ basis does not add hourly; submitted hourly tickets price from the card / axle;
// approved basis 'both' with null rate_m3 is hourly; future lanes are skipped; drivers still see no FSC.
// Usage: PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-pay-fixes.js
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
  const kyle = await mkUser('kyle@anarchy.test', 'Kyle Gross');
  await q("update public.profiles set role='employee', active=true where id=$1", [kyle]);
  await q("insert into public.driver_pay_settings (driver_id, pay_percent) values ($1, 25)", [kyle]);
  await q("insert into public.customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('Kelt Exploration Ltd','both',215,150,100,'2026-01-01','percent',10), ('Arc','both',197.12,150,null,'2026-01-01','percent',20)");
  await q("insert into public.lane_rates (customer, from_location, to_location, basis, rate_m3, rate_hour, fsc_type, fsc_value, effective_date) values ('Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6','m3',24,215,'percent',99,'2026-01-01')");
  await q("insert into public.lane_rates (customer, from_location, to_location, basis, rate_m3, effective_date) values ('Kelt Exploration Ltd','future-from','future-to','m3',99,'2027-01-01')");
  await q("insert into public.customer_axle_rates (customer, axles, basis, rate_hour, effective_date) values ('Arc', 8, 'hourly', 197.12, '2026-01-01')");
  const unit = (await q("insert into public.units (unit_number, type) values ('03','truck') returning id")).rows[0].id;
  const ins = async (num, cust, from, to, vol, hrs, wait, chain, ax, status) => (await q(
    "insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, wait_hours, chain_ups, axles, status, source) values ($1,'2026-12-04',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'app') returning id",
    [kyle, num, unit, cust, from, to, vol, hrs, wait, chain, ax, status || 'submitted'])).rows[0].id;

  const tM3 = await ins('156981', 'Kelt', '11-31-073-08W6', '01-14-072-08W6', 28, 4, 0, 0, null, 'approved');
  const tArc = await ins('ARC-1', 'Arc', '100/5-21-64-4w6', '15-7-70-5w6', 25, 6.5, 1.5, 0, 8, 'submitted');
  const tBoth = await ins('BOTH-NULL', 'Arc', 'no-lane-a', 'no-lane-b', 25, 4, 0, 0, null, 'approved');
  const tFut = await ins('FUTURE', 'Kelt', 'future-from', 'future-to', 10, null, 0, 0, null, 'submitted');
  await q("insert into public.load_ticket_rates (id, source, basis, rate_hour, rate_wait, rate_m3) values ($1,'approved','both',197.12,150,null)", [tBoth]);

  const rows = async (uid, sql, p) => (await as(uid, () => q(sql, p))).rows;
  const d = await rows(kyle, "select * from public.my_ticket_pay('2026-12', null)");
  const by = n => d.find(r => r.ticket_number === n);

  // 28 × 24 = 672; 4 h × 215 = 860 must NOT be added. 25% of 672 = 168.00
  ok(by('156981') && by('156981').matched === true && Number(by('156981').line_haul) === 672 && by('156981').hourly == null && Number(by('156981').pay_base) === 672 && Number(by('156981').driver_pay) === 168, 'm³ ticket with hours: pay base $672, no +$860 hourly, 25% = $168.00');

  // Arc submitted, no lane: 6.5 × 197.12 = 1,281.28 + 1.5 × 150 = 225 → 1,506.28; 25% = 376.57
  ok(by('ARC-1') && by('ARC-1').matched === true && Number(by('ARC-1').pay_base) === 1506.28 && Number(by('ARC-1').driver_pay) === 376.57, 'submitted hourly Arc ticket with no lane prices from the axle/card: $1,506.28, 25% = $376.57');

  // approved basis both, rate_m3 null: 4 × 197.12 = 788.48; 25% = 197.12
  ok(by('BOTH-NULL') && by('BOTH-NULL').matched === true && Number(by('BOTH-NULL').pay_base) === 788.48 && Number(by('BOTH-NULL').driver_pay) === 197.12, 'approved basis both with null rate_m3 is hourly: $788.48, 25% = $197.12');

  ok(by('FUTURE') && by('FUTURE').matched === false && by('FUTURE').driver_pay == null, 'a lane dated after the ticket is not used');
  ok(d.every(r => !('fsc' in r) && !('fsc_value' in r) && !('fsc_type' in r)), 'my_ticket_pay returns no FSC columns');
  ok((await rows(kyle, 'select * from public.customer_rates')).length === 0 && (await rows(kyle, 'select * from public.lane_rates')).length === 0 && (await rows(kyle, 'select * from public.load_ticket_rates')).length === 0, 'driver still cannot read client rates, lanes, or load_ticket_rates');

  const fut = (await q("select * from public.match_line_haul_lane_core_on('Kelt','future-from','future-to', null, '2026-12-04')")).rows;
  ok(fut.length === 0, 'dated lane match skips a lane whose effective_date is after the ticket date');
  const nowLane = (await q("select * from public.match_line_haul_lane_core_on('Kelt','11-31-073-08W6','01-14-072-08W6', null, '2026-12-04')")).rows;
  ok(nowLane.length === 1 && Number(nowLane[0].rate_m3) === 24, 'dated lane match still finds the lane in effect on the ticket date');

  await db.end();
  console.log('\nALL ' + passed + ' SQL PAY-FIX CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
