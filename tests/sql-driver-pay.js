// SQL / RLS tests for driver pay (fleet_31 + fleet_32) and the per-employee Can see rates switch + Pay type (fleet_37). Cube is lane rate × m³; pay base also adds hourly, wait and chain-ups when present. FSC stays hidden from drivers.
// Usage: PGURL=postgres://postgres@/fleet?host=/tmp&port=54329 node tests/sql-driver-pay.js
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
      if (uid) { await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: 'authenticated' })]); await q('set local role authenticated'); }
      else { await q("select set_config('request.jwt.claims', '{\"role\":\"anon\"}', true)"); await q('set local role anon'); }
      const r = await fn(); await q('commit'); return r;
    } catch (e) { await q('rollback'); throw e; }
  }
  const fails = async (uid, sql, params) => { try { const r = await as(uid, () => q(sql, params)); return r.rowCount === 0 ? 'nochange' : false; } catch (e) { return e.code || e.message; } };

  const admin = await mkUser('owner@anarchy.test', 'Olivia Owner');
  const driver = await mkUser('dan@anarchy.test', 'Dan Driver');
  const sam = await mkUser('sam@anarchy.test', 'Sam Hauler');
  await q('update public.profiles set role=$2, active=true where id=$1', [driver, 'employee']);
  await q('update public.profiles set role=$2, active=true where id=$1', [sam, 'employee']);

  await as(admin, () => q("insert into public.lane_rates (customer, from_location, to_location, basis, rate_m3, fsc_type, fsc_value) values ('Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6','m3',24,'percent',10), ('Whitecap Resources Inc','Aquaterra','5-9-64-4W6','m3',41,'percent',12)"));

  const kelt = await as(driver, () => q("select public.preview_line_haul('Kelt','11-31-073-08W6','01-14-072-08W6', null, 28) as j"));
  ok(kelt.rows[0].j.matched === true && Number(kelt.rows[0].j.rate_m3) === 24 && Number(kelt.rows[0].j.line_haul) === 672, 'preview: Kelt alias × 28 m³ at $24 = $672 line-haul');
  ok(Number(kelt.rows[0].j.pay_base) === 672 && kelt.rows[0].j.hourly == null, 'preview: cube-only pay_base equals line-haul $672');
  ok(!('fsc' in kelt.rows[0].j) && !('fsc_type' in kelt.rows[0].j) && !('fsc_value' in kelt.rows[0].j) && !('total' in kelt.rows[0].j), 'preview_line_haul returns no FSC or ticket total');

  const white = await as(driver, () => q("select public.preview_line_haul('Whitecap Resources Inc','Aquaterra','5-9-64-4W6', 8, 20) as j"));
  ok(white.rows[0].j.matched === true && Number(white.rows[0].j.rate_m3) === 41 && Number(white.rows[0].j.line_haul) === 820, 'preview: Whitecap $41 × 20 m³ = $820');

  const miss = await as(driver, () => q("select public.preview_line_haul('No Such Co','here','there', null, 28) as j"));
  ok(miss.rows[0].j.matched === false, 'preview: unmatched customer is not priced (no default rate)');

  const cols = (await q("select attname from pg_attribute where attrelid='public.driver_line_haul_lanes'::regclass and attnum>0 and not attisdropped")).rows.map(r => r.attname);
  ok(!cols.some(c => /fsc|notes|source|confidence/i.test(c)), 'driver_line_haul_lanes view has no FSC, notes or source columns: ' + cols.join(', '));
  ok(['id', 'customer', 'from_location', 'to_location', 'rate_m3', 'rate_hour'].every(c => cols.includes(c)), 'sanitized lane view has the fields the matcher needs, including lane hourly');

  const lanes = await as(driver, () => q('select * from public.driver_line_haul_lanes where not deleted'));
  ok(lanes.rowCount === 2 && lanes.rows.every(r => r.rate_m3 != null && r.fsc_type === undefined && r.fsc_value === undefined), 'driver can read sanitized lane $/m³, and those rows have no FSC fields');
  const raw = await as(driver, () => q('select * from public.lane_rates'));
  ok(raw.rowCount === 0, 'driver cannot read lane_rates (FSC and other company $ stay hidden)');
  const cards = await as(driver, () => q('select * from public.customer_rates'));
  ok(cards.rowCount === 0, 'driver cannot read customer_rates');
  const snaps = await as(driver, () => q('select * from public.load_ticket_rates'));
  ok(snaps.rowCount === 0, 'driver cannot read load_ticket_rates');

  const extraCols = (await q("select attname from pg_attribute where attrelid='public.driver_customer_pay_rates'::regclass and attnum>0 and not attisdropped")).rows.map(r => r.attname);
  ok(!extraCols.some(c => /fsc|rate_m3|other_charge|notes|source|confidence/i.test(c)), 'driver_customer_pay_rates has no FSC, m³, other charges, notes or source: ' + extraCols.join(', '));
  ok(['id', 'customer', 'is_default', 'rate_hour', 'rate_wait', 'chainup_charge'].every(c => extraCols.includes(c)), 'sanitized extras view has hourly, wait and chain-up fields');


  ok(await fails(admin, "insert into public.driver_pay_settings (driver_id, pay_percent) values ($1, 30)", [driver]) === false, 'admin can set a driver pay %');
  const own = await as(driver, () => q('select pay_percent from public.driver_pay_settings where driver_id=$1', [driver]));
  ok(Number(own.rows[0].pay_percent) === 30, 'driver can read their own pay %');
  const others = await as(driver, () => q('select * from public.driver_pay_settings where driver_id=$1', [sam]));
  ok(others.rowCount === 0, 'driver cannot read another driver\'s pay %');

  ok(await fails(driver, 'update public.driver_pay_settings set pay_percent=35 where driver_id=$1', [driver]) === false, 'driver can update their own pay %');
  const after = await q('select pay_percent from public.driver_pay_settings where driver_id=$1', [driver]);
  ok(Number(after.rows[0].pay_percent) === 35, 'own pay % update persisted (35)');

  await as(admin, () => q("insert into public.driver_pay_settings (driver_id, pay_percent) values ($1, 20)", [sam]));
  const steal = await fails(driver, 'update public.driver_pay_settings set pay_percent=99 where driver_id=$1', [sam]);
  ok(steal === 'nochange' || steal === '42501', 'driver cannot change another driver\'s pay % (' + steal + ')');
  ok(Number((await q('select pay_percent from public.driver_pay_settings where driver_id=$1', [sam])).rows[0].pay_percent) === 20, 'the other driver\'s % is unchanged');
  ok(await fails(driver, "insert into public.driver_pay_settings (driver_id, pay_percent) values ($1, 50)", [sam]) === '42501', 'driver cannot insert a pay % for someone else');
  const del = await fails(driver, 'delete from public.driver_pay_settings where driver_id=$1', [driver]);
  ok(del === 'nochange' || del === '42501', 'driver cannot delete pay-settings rows (' + del + ')');

  await as(admin, () => q("update public.driver_pay_settings set pay_percent=30 where driver_id=$1", [driver]));
  await as(driver, () => q("insert into public.load_tickets (driver_id, ticket_date, ticket_number, customer, from_location, to_location, volume_m3) values ($1, (timezone('America/Edmonton', now()))::date, 'K-28', 'Kelt', '11-31-073-08W6', '01-14-072-08W6', 28)", [driver]));
  await as(sam, () => q("insert into public.load_tickets (driver_id, ticket_date, ticket_number, customer, from_location, to_location, volume_m3) values ($1, (timezone('America/Edmonton', now()))::date, 'S-99', 'Kelt', '11-31-073-08W6', '01-14-072-08W6', 28)", [sam]));

  const mine = await as(driver, () => q('select * from public.my_ticket_pay(null, null)'));
  ok(mine.rowCount === 1 && mine.rows[0].ticket_number === 'K-28' && Number(mine.rows[0].line_haul) === 672 && Number(mine.rows[0].pay_base) === 672 && Number(mine.rows[0].pay_percent) === 30 && Number(mine.rows[0].driver_pay) === 201.6, 'my_ticket_pay: driver sees only their Kelt ticket, $672 cube / pay base, 30% = $201.60');
  const mineKeys = Object.keys(mine.rows[0]);
  ok(!mineKeys.some(k => /fsc|cost/i.test(k)) && !mineKeys.includes('total'), 'my_ticket_pay columns have no FSC, ticket total or cost: ' + mineKeys.join(', '));

  // Kelt card from the existing office fixtures: $215/h, $150 wait, $100 chain-up
  await as(admin, () => q("insert into public.customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge, fsc_type, fsc_value) values ('Kelt Exploration Ltd','both',215,150,100,'percent',10)"));
  const extras = await as(driver, () => q("select * from public.driver_customer_pay_rates where not is_default"));
  ok(extras.rowCount === 1 && Number(extras.rows[0].rate_hour) === 215 && Number(extras.rows[0].rate_wait) === 150 && Number(extras.rows[0].chainup_charge) === 100 && extras.rows[0].fsc_type === undefined && extras.rows[0].rate_m3 === undefined, 'driver can read sanitized hourly / wait / chain-up, with no FSC or m³');
  const cardsAfter = await as(driver, () => q('select * from public.customer_rates'));
  ok(cardsAfter.rowCount === 0, 'driver still cannot read customer_rates after the extras view exists');

  const mixedPrev = await as(driver, () => q("select public.preview_line_haul('Kelt','11-31-073-08W6','01-14-072-08W6', null, 28, 2, 1, 2) as j"));
  const mj = mixedPrev.rows[0].j;
  ok(mj.matched && Number(mj.line_haul) === 672 && mj.hourly == null && Number(mj.wait) === 150 && Number(mj.chain) === 200 && Number(mj.pay_base) === 1022 && !('fsc' in mj), 'preview m³ lane with hours: 28 m³ × $24 + 1 h wait × $150 + 2 × $100 = $1,022 pay base, no hourly, no FSC');

  await as(driver, () => q("insert into public.load_tickets (driver_id, ticket_date, ticket_number, customer, from_location, to_location, volume_m3, hours, wait_hours, chain_ups) values ($1, (timezone('America/Edmonton', now()))::date, 'K-MIX', 'Kelt', '11-31-073-08W6', '01-14-072-08W6', 28, 2, 1, 2)", [driver]));
  const mine2 = await as(driver, () => q('select * from public.my_ticket_pay(null, null) order by ticket_number'));
  const k28 = mine2.rows.find(r => r.ticket_number === 'K-28');
  const kmix = mine2.rows.find(r => r.ticket_number === 'K-MIX');
  ok(k28 && Number(k28.line_haul) === 672 && Number(k28.pay_base) === 672 && k28.hourly == null && Number(k28.driver_pay) === 201.6, 'my_ticket_pay: cube-only K-28 is still $672 / $201.60 when hours, wait and chain-ups are missing');
  ok(kmix && Number(kmix.line_haul) === 672 && kmix.hourly == null && Number(kmix.wait) === 150 && Number(kmix.chain) === 200 && Number(kmix.pay_base) === 1022 && Number(kmix.driver_pay) === 306.6, 'my_ticket_pay m³ lane with hours: $1,022 pay base (no hourly), 30% = $306.60');

  const peek = await fails(driver, 'select * from public.my_ticket_pay(null, $1)', [sam]);
  ok(peek === '42501', 'driver cannot request another driver\'s statement via my_ticket_pay');

  const adminSam = await as(admin, () => q('select * from public.my_ticket_pay(null, $1)', [sam]));
  ok(adminSam.rowCount === 1 && adminSam.rows[0].ticket_number === 'S-99' && Number(adminSam.rows[0].pay_percent) === 20 && Number(adminSam.rows[0].driver_pay) === 134.4, 'admin can read Sam\'s statement (20% of $672 = $134.40)');

  ok(await fails(null, 'select * from public.my_ticket_pay()') === '42501', 'anon cannot call my_ticket_pay');
  ok(await fails(null, "select public.preview_line_haul('Kelt','11-31-073-08W6','01-14-072-08W6',null,28)") === '42501', 'anon cannot call preview_line_haul');

  // ---------- fleet_37: Can see rates switch + pay type ----------
  const nrows = r => r.rowCount;
  // defaults: no access row = rates visible, % contract (nothing changes until the office flips a switch)
  ok(nrows(await as(driver, () => q('select * from public.driver_line_haul_lanes where not deleted'))) === 2, 'fleet_37 default: a driver with no access row still reads the lane view');
  ok(nrows(await as(driver, () => q('select * from public.driver_customer_pay_rates'))) === 1, 'fleet_37 default: and the customer extras view');
  ok((await as(driver, () => q('select pay_type, hourly_wage, paid_hours from public.my_ticket_pay(null, null) limit 1'))).rows[0].pay_type === 'percent', 'fleet_37 default: my_ticket_pay reports pay_type percent');
  ok(await fails(driver, "insert into public.driver_pay_access (driver_id, can_see_rates) values ($1, true)", [driver]) === '42501', 'fleet_37: a driver cannot create their own pay-access row');
  ok(await fails(driver, "select public.can_see_rates()") === '42501', 'fleet_37: can_see_rates() is not callable by app users (not an advisor warning)');
  ok(await fails(null, 'select * from public.driver_pay_access') === '42501', 'fleet_37: anon cannot read driver_pay_access');
  ok(await fails(admin, "insert into public.driver_pay_access (driver_id, pay_type) values ($1, 'weekly')", [driver]) === '23514', 'fleet_37: pay_type only accepts percent or hourly');
  ok(await fails(admin, "insert into public.driver_pay_access (driver_id, pay_type, hourly_wage) values ($1, 'hourly', 5000)", [driver]) === '23514', 'fleet_37: a $5,000/h wage is refused');

  // switch rates OFF for Dan (still % contract)
  await as(admin, () => q("insert into public.driver_pay_access (driver_id, can_see_rates, pay_type) values ($1, false, 'percent')", [driver]));
  ok(await fails(admin, "insert into public.driver_pay_access (driver_id) values ($1)", [driver]) === '23505', 'fleet_37: one access row per person');
  ok(nrows(await as(driver, () => q('select * from public.driver_pay_access'))) === 1, 'fleet_37: a driver can read their own access row');
  ok(nrows(await as(sam, () => q('select * from public.driver_pay_access'))) === 0, 'fleet_37: another driver cannot read it');
  ok(await fails(driver, "update public.driver_pay_access set can_see_rates = true where driver_id = $1", [driver]) === 'nochange', 'fleet_37: a driver cannot switch rates back on for themselves');
  ok(await fails(driver, "update public.driver_pay_access set pay_type = 'hourly', hourly_wage = 99 where driver_id = $1", [driver]) === 'nochange', 'fleet_37: a driver cannot change their own pay type or wage');
  ok(await fails(driver, "delete from public.driver_pay_access where driver_id = $1", [driver]) === 'nochange', 'fleet_37: a driver cannot delete their access row');
  ok((await q("select can_see_rates from public.driver_pay_access where driver_id=$1", [driver])).rows[0].can_see_rates === false, 'fleet_37: the row is still off after those attempts');
  ok(nrows(await as(driver, () => q('select * from public.driver_line_haul_lanes'))) === 0, 'fleet_37 rates off: driver_line_haul_lanes returns no rows');
  ok(nrows(await as(driver, () => q('select * from public.driver_customer_pay_rates'))) === 0, 'fleet_37 rates off: driver_customer_pay_rates returns no rows');
  ok(nrows(await as(driver, () => q("select * from public.match_line_haul_lane('Kelt','11-31-073-08W6','01-14-072-08W6', null)"))) === 0, 'fleet_37 rates off: match_line_haul_lane returns nothing');
  const offPrev = (await as(driver, () => q("select public.preview_line_haul('Kelt','11-31-073-08W6','01-14-072-08W6', null, 28, 2, 1, 2) as j"))).rows[0].j;
  ok(offPrev.matched === false && !('rate_m3' in offPrev) && !('line_haul' in offPrev) && !('pay_base' in offPrev), 'fleet_37 rates off: preview_line_haul says no match and gives no amounts');
  const offPay = await as(driver, () => q('select * from public.my_ticket_pay(null, null) order by ticket_number'));
  const offKeys = ['rate_m3', 'line_haul', 'rate_hour', 'hourly', 'rate_wait', 'wait', 'chainup_charge', 'chain', 'pay_base'];
  ok(offPay.rowCount === 2 && offPay.rows.every(r => offKeys.every(k => r[k] == null)), 'fleet_37 rates off: my_ticket_pay lists the tickets but every rate and rate-based amount column (rate, line-haul, hourly, wait, chain-ups, pay base) is empty');
  const offK28 = offPay.rows.find(r => r.ticket_number === 'K-28'), offKmix = offPay.rows.find(r => r.ticket_number === 'K-MIX');
  ok(Number(offK28.driver_pay) === 201.6 && Number(offKmix.driver_pay) === 306.6 && offPay.rows.every(r => r.matched === true), 'fleet_37 rates off, % contract: the driver STILL gets their own pay ($201.60 and $306.60, same as with rates on) while every rate stays empty');
  ok(offPay.rows.every(r => Number(r.pay_percent) === 30 && r.pay_type === 'percent') && Number(offKmix.volume_m3) === 28, 'fleet_37 rates off: % and volume are still shown');
  // own pay per ticket for the phone (pull-only view, only while rates are off)
  const tp = await as(driver, () => q('select * from public.driver_ticket_pay order by ticket_date, id'));
  const tpKeys = (await q("select attname from pg_attribute where attrelid='public.driver_ticket_pay'::regclass and attnum>0 and not attisdropped")).rows.map(r => r.attname);
  ok(tp.rowCount === 2 && tp.rows.map(r => Number(r.driver_pay)).sort((x, y) => x - y).join() === '201.6,306.6' && tp.rows.every(r => r.driver_id === driver && Number(r.pay_percent) === 30 && r.matched === true), 'fleet_37 rates off: driver_ticket_pay gives the driver their own pay per ticket');
  ok(tpKeys.join() === 'id,driver_id,ticket_date,driver_pay,pay_percent,matched,deleted,created_at,updated_at,synced_at,pay_base,cube,hourly,wait,chain', 'fleet_64: driver_ticket_pay adds pay_base and cube/hourly/wait/chain, still no rate, FSC or cost columns: ' + tpKeys.join(', '));
  ok(tp.rows.every(r => r.pay_base == null && r.cube == null && r.hourly == null && r.wait == null && r.chain == null), 'fleet_37/64 rates off: pay-base parts on driver_ticket_pay stay empty');
  const samTp = (await as(sam, () => q('select * from public.driver_ticket_pay'))).rows;
  const danIds = (await q('select id from public.load_tickets where driver_id = $1', [driver])).rows.map(r => r.id);
  ok(samTp.length === 1 && samTp.every(r => r.driver_id === sam && !danIds.includes(r.id)), 'fleet_50: driver_ticket_pay for a driver whose rates are on holds only their own row (S-99), never another driver\'s tickets');
  ok(nrows(await as(admin, () => q('select * from public.driver_ticket_pay'))) === 0, 'fleet_37: driver_ticket_pay is empty for the office');
  ok(await fails(null, 'select * from public.driver_ticket_pay') === '42501', 'fleet_37: anon cannot read driver_ticket_pay');
  ok(await fails(driver, "select * from public.match_line_haul_lane_core('Kelt','11-31-073-08W6','01-14-072-08W6', null)") === '42501', 'fleet_37: the ungated lane matcher is not callable by app users');
  ok(nrows(await as(sam, () => q('select * from public.driver_line_haul_lanes where not deleted'))) === 2, 'fleet_37: the switch is per person (Sam still sees the lanes)');
  const adminSees = await as(admin, () => q('select * from public.my_ticket_pay(null, $1) order by ticket_number', [driver]));
  ok(Number(adminSees.rows.find(r => r.ticket_number === 'K-28').driver_pay) === 201.6 && Number(adminSees.rows.find(r => r.ticket_number === 'K-28').line_haul) === 672, 'fleet_37: the office still sees Dan\'s full statement (rates and pay) while his rates are off');
  ok(nrows(await as(admin, () => q('select * from public.driver_line_haul_lanes where not deleted'))) === 2, 'fleet_37: admins always see the lane view');

  // switch back ON: everything returns
  await as(admin, () => q("update public.driver_pay_access set can_see_rates = true where driver_id = $1", [driver]));
  ok(nrows(await as(driver, () => q('select * from public.driver_line_haul_lanes where not deleted'))) === 2, 'fleet_37: switching rates back on restores the lane view');
  ok(Number((await as(driver, () => q("select driver_pay from public.my_ticket_pay(null, null) where ticket_number='K-28'"))).rows[0].driver_pay) === 201.6, 'fleet_37: and the % contract statement is exactly as before ($201.60)');
  const tpOn = (await as(driver, () => q('select * from public.driver_ticket_pay'))).rows;
  ok(Number((await as(driver, () => q("select line_haul from public.my_ticket_pay(null, null) where ticket_number='K-28'"))).rows[0].line_haul) === 672 && tpOn.length === 2 && tpOn.every(r => r.driver_id === driver) && tpOn.map(r => Number(r.driver_pay)).sort((x, y) => x - y).join() === '201.6,306.6', 'fleet_37/50: switching rates back on restores the rate columns; driver_ticket_pay keeps the driver\'s own pay rows (own pay only, no rates)');
  ok(tpOn.every(r => r.pay_base != null) && tpOn.map(r => Number(r.pay_base)).sort((x, y) => x - y).join() === '672,1022' && tpOn.every(r => !('rate_m3' in r) && !('rate_hour' in r) && !('fsc_value' in r)), 'fleet_64 rates on: driver_ticket_pay carries pay base $672 / $1,022 and still no rate or FSC columns');

  // hourly (rates still on): pay = (hours + wait hours) x wage, not a % of the load
  await as(admin, () => q("update public.driver_pay_access set pay_type='hourly', hourly_wage=28 where driver_id=$1", [driver]));
  const hr = await as(driver, () => q('select * from public.my_ticket_pay(null, null) order by ticket_number'));
  const hmix = hr.rows.find(r => r.ticket_number === 'K-MIX'), h28 = hr.rows.find(r => r.ticket_number === 'K-28');
  ok(hmix.pay_type === 'hourly' && Number(hmix.hourly_wage) === 28 && Number(hmix.paid_hours) === 3 && Number(hmix.driver_pay) === 84 && hmix.pay_percent == null, 'fleet_37 hourly: K-MIX (2 h + 1 h wait) × $28 = $84.00, no pay %');
  ok(Number(h28.paid_hours) === 0 && Number(h28.driver_pay) === 0, 'fleet_37 hourly: a ticket with no hours pays $0');
  ok(Number(hmix.pay_base) === 1022, 'fleet_37 hourly + rates on: the load value is still returned for information');
  // hourly with rates off: they still see what they earn (it is not a company rate)
  await as(admin, () => q("update public.driver_pay_access set can_see_rates=false where driver_id=$1", [driver]));
  const hoff = (await as(driver, () => q("select * from public.my_ticket_pay(null, null) where ticket_number='K-MIX'"))).rows[0];
  ok(Number(hoff.driver_pay) === 84 && Number(hoff.paid_hours) === 3 && offKeys.filter(k => k !== 'driver_pay').every(k => hoff[k] == null), 'fleet_37 hourly + rates off: pay $84.00 and hours show, every company rate and load value is empty');
  ok(nrows(await as(driver, () => q('select * from public.driver_line_haul_lanes'))) === 0, 'fleet_37 hourly + rates off: lane view is empty');
  // wage not set yet
  await as(admin, () => q("update public.driver_pay_access set hourly_wage=null where driver_id=$1", [driver]));
  ok((await as(driver, () => q("select driver_pay from public.my_ticket_pay(null, null) where ticket_number='K-MIX'"))).rows[0].driver_pay == null, 'fleet_37 hourly with no wage set: no pay amount');
  // admin view of an hourly employee's statement (admin sees rates regardless)
  await as(admin, () => q("update public.driver_pay_access set hourly_wage=28 where driver_id=$1", [driver]));
  const adminH = (await as(admin, () => q("select * from public.my_ticket_pay(null, $1) where ticket_number='K-MIX'", [driver]))).rows[0];
  ok(Number(adminH.driver_pay) === 84 && Number(adminH.pay_base) === 1022, 'fleet_37: the office sees an hourly employee\'s pay ($84.00) and the load value ($1,022.00)');
  // put Dan back to the defaults for later tests
  await q('delete from public.driver_pay_access');

  await db.end();
  console.log('\nALL ' + passed + ' DRIVER-PAY SQL CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
