// Local demo e2e: per-employee "Can see rates" switch and Pay type (% contract / Hourly), fleet_37.
// Dan = % contract (30%): Kelt $24/m³ × 28 m³ = $672, pay $201.60. Sam = hourly $28/h: (6 h + 1 h wait) + 4 h = 11 h = $308.00.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788', SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); }
  throw new Error('Timed out waiting for ' + what);
}
const synced = async p => {
  // store.sync() returns the in-flight sync if one is already running. A save that
  // lands during that pass stays pending until a later sync (auto-sync is 60s).
  await p.evaluate(async () => {
    const s = window.__fleet && __fleet.store;
    if (!s || navigator.onLine === false) return;
    if (s.syncing) await s.syncing;
    await s.sync();
    if (s.pendingCount()) {
      if (s.syncing) await s.syncing;
      await s.sync();
    }
  });
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 20000, 'synced');
};
const syncNow = async p => {
  // store.sync() returns the in-flight sync if one is already running. A save that
  // lands during that pass stays pending until a later sync, so wait, then sync again.
  await p.evaluate(async () => {
    const s = __fleet.store;
    if (s.syncing) await s.syncing;
    await s.sync();
    if (s.pendingCount()) {
      if (s.syncing) await s.syncing;
      await s.sync();
    }
  });
  await synced(p);
};
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
const today = ymd(new Date());
const phoneShot = async (p, name) => {
  await p.evaluate(() => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
    document.querySelectorAll('*').forEach(function (el) {
      var pos = getComputedStyle(el).position;
      if (pos === 'fixed' || pos === 'sticky') { el.setAttribute('data-shot-pos', pos); el.style.position = 'static'; }
    });
  });
  fs.mkdirSync(SHOTS, { recursive: true });
  await wait(200);
  await p.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true });
  await p.evaluate(() => {
    document.querySelectorAll('[data-shot-pos]').forEach(function (el) {
      el.style.position = el.getAttribute('data-shot-pos'); el.removeAttribute('data-shot-pos');
    });
  });
};
const mainText = p => p.evaluate(() => document.querySelector('main').textContent);
const hasDollar = t => /\$\s?\d/.test(t);

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (p, email, pw, sel) => { await go(p, '', 'form[data-form=login]'); await p.fill('form[data-form=login] [name=email]', email); await p.fill('form[data-form=login] [name=password]', pw); await p.click('form[data-form=login] button'); await p.waitForSelector(sel); await synced(p); };

  // ---- office: owner + two drivers ----
  const A = await mk({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  for (const [n, e] of [['Dan Driver', 'dan@anarchy.test'], ['Sam Hauler', 'sam@anarchy.test']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await syncNow(A.p);
  }
  const dan = (await q("select id from profiles where email='dan@anarchy.test'"))[0].id;
  const sam = (await q("select id from profiles where email='sam@anarchy.test'"))[0].id;
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry,driver_id) values ('03','truck','International',2011,$1,$1,$1,$2)", [addDays(200), dan]);
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_m3, fsc_type, fsc_value) values ('Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6','m3',24,'percent',10)");
  await db.query("insert into customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge, fsc_type, fsc_value) values ('Kelt Exploration Ltd','both',215,150,100,'percent',10)");
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 30)", [dan]);
  const tk = (drv, no, vol, hrs, wait) => db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, customer, from_location, to_location, volume_m3, hours, wait_hours) values ($1,$2,$3,'Kelt','11-31-073-08W6','01-14-072-08W6',$4,$5,$6)", [drv, today, no, vol, hrs, wait]);
  await tk(dan, 'K-28', 28, null, null);
  await tk(sam, 'S-1', 28, 6, 1); await tk(sam, 'S-2', 20, 4, null);
  await syncNow(A.p);

  // ---- defaults: nothing changes until the office flips a switch ----
  const Ph = await mk();
  await login(Ph.p, 'owner@anarchy.test', 'OwnerPass1!', '#tile-expired');
  await go(Ph.p, '#/user/' + dan, 'form[data-form=user-edit]');
  ok(await Ph.p.evaluate(() => document.querySelector('[name=pay_type]').value === 'percent' && document.getElementById('user-can-see-rates').checked), 'admin Edit user: a driver with no pay-access row shows "% contract" and "Can see rates" ON (today\'s behaviour)');
  ok(await Ph.p.evaluate(() => document.querySelector('[data-pay-for=hourly]').style.display === 'none' && document.querySelector('[data-pay-for=percent]').style.display !== 'none'), 'admin Edit user: % field is shown and hourly wage is hidden for % contract');
  ok((await q('select count(*)::int n from driver_pay_access'))[0].n === 0, 'no pay-access row exists until the office changes something');
  await Ph.p.click('#user-save'); await Ph.p.waitForSelector('text=User saved'); await syncNow(Ph.p);
  ok((await q('select count(*)::int n from driver_pay_access'))[0].n === 0, 'saving Edit user without changing the pay switches creates no pay-access row');

  const D = await mk();
  await login(D.p, 'dan@anarchy.test', 'Driver123!', '#tile-pretrip');
  await go(D.p, '#/', '#lt-pay-pie');
  let home = await D.p.evaluate(() => ({ t: ['tile-pay-loads', 'tile-pay-m3', 'tile-pay-linehaul', 'tile-pay-mine', 'tile-pay-pct'].map(id => (document.getElementById(id) || {}).textContent || ''), pie: !!document.getElementById('lt-pay-pie') }));
  ok(/\$672\.00/.test(home.t[2]) && /\$201\.60/.test(home.t[3]) && /30%/.test(home.t[4]) && home.pie, 'driver, rates ON (default): Home shows pay base $672.00, my pay $201.60, 30% and the pie, exactly as before');
  await phoneShot(D.p, 'pay-type-04-driver-rates-on-home');
  ok(await D.p.evaluate(() => __fleet.store.list('driver_line_haul_lanes').length === 1), 'driver rates ON: the phone holds the sanitized lane');

  // ---- office turns rates OFF for Dan (UI) ----
  await go(Ph.p, '#/user/' + dan, 'form[data-form=user-edit]');
  await Ph.p.click('#user-rates-switch');
  await phoneShot(Ph.p, 'pay-type-02-admin-edit-rates-off');
  await Ph.p.click('#user-save'); await Ph.p.waitForSelector('text=User saved'); await syncNow(Ph.p);
  let acc = (await q('select can_see_rates, pay_type, hourly_wage from driver_pay_access where driver_id=$1', [dan]))[0];
  ok(acc && acc.can_see_rates === false && acc.pay_type === 'percent' && acc.hourly_wage == null, 'admin switched Dan\'s "Can see rates" OFF (still % contract)');
  ok(Number((await q('select pay_percent from driver_pay_settings where driver_id=$1', [dan]))[0].pay_percent) === 30, 'Dan\'s 30% was kept');

  await syncNow(D.p);
  ok(await D.p.evaluate(() => __fleet.store.list('driver_line_haul_lanes').length === 0 && __fleet.store.list('driver_customer_pay_rates').length === 0), 'rates OFF: after one sync the phone has dropped the lane and card rates it already held');
  ok(await D.p.evaluate(() => { const r = __fleet.store.list('driver_ticket_pay'); return r.length === 1 && +r[0].driver_pay === 201.6 && !('rate_m3' in r[0]) && (r[0].pay_base == null || r[0].pay_base === ''); }), 'rates OFF: the phone holds Dan\'s own pay per ticket ($201.60), no rate fields, and empty pay base');
  await go(D.p, '#/', '#lt-pay-rates-off');
  home = await D.p.evaluate(() => ({ ids: ['tile-pay-loads', 'tile-pay-m3', 'tile-pay-linehaul', 'tile-pay-mine', 'tile-pay-pct'].map(id => !!document.getElementById(id)), pie: !!document.getElementById('lt-pay-pie'), txt: document.getElementById('lt-pay-month').textContent + document.getElementById('lt-pay-overview').textContent }));
  ok(home.ids.join() === 'true,true,false,true,true' && !home.pie && /\$201\.60/.test(home.txt) && !/\$672|\$24\.00|\$215/.test(home.txt) && await D.p.evaluate(() => /\$201\.60/.test(document.getElementById('tile-pay-mine').textContent) && /30%/.test(document.getElementById('tile-pay-pct').textContent)), 'driver, rates OFF: Home still shows MY PAY $201.60 and my %, but no pay-base tile, no pie, no load value or rate');
  await phoneShot(D.p, 'pay-type-05-driver-rates-off-home');
  await go(D.p, '#/load/new', '#lt-form');
  await D.p.fill('#lt-form [name=customer]', 'Kelt'); await D.p.fill('#lt-form [name=from_location]', '11-31-073-08W6'); await D.p.fill('#lt-form [name=to_location]', '01-14-072-08W6'); await D.p.fill('#lt-form [name=volume_m3]', '28');
  await wait(400);
  ok(await D.p.evaluate(() => { const b = document.getElementById('lt-driver-pay'); return !!b && /My pay/.test(b.textContent) && !/Line-haul|Load value/.test(b.textContent); }) && !/\$672|\$24\.00|\$215|\$150|\$100/.test(await mainText(D.p)), 'driver, rates OFF: the ticket form has a "My pay" box but no rate, line-haul or load value');
  await go(D.p, '#/my-pay', '#lt-pay-statement');
  const stOff = await mainText(D.p);
  ok(/K-28/.test(stOff) && /28 m³/.test(stOff) && /My pay \$201\.60/.test(stOff) && /Rates are turned off/.test(stOff) && !/\$672|\$24\.00|\/m³/.test(stOff) && await D.p.evaluate(() => !document.getElementById('lt-pay-pie') && document.getElementById('lt-pay-statement-pay').textContent === '$201.60'), 'driver, rates OFF: statement lists the ticket with MY PAY $201.60 (total $201.60) but no rate, line-haul total or pie');
  await phoneShot(D.p, 'pay-type-06-driver-rates-off-statement');
  // the driver cannot flip it back
  await D.p.evaluate(async (id) => {
    await __fleet.store.save('driver_pay_access', { id: '00000000-0000-4000-8000-0000000000aa', driver_id: id, can_see_rates: true, pay_type: 'hourly', hourly_wage: 99 });
    // The refusal queues an automatic bug report after bug_reports have already been pushed, so a second sync is what uploads it.
    await __fleet.store.sync();
    await __fleet.store.sync();
  }, dan);
  await synced(D.p);
  acc = (await q('select can_see_rates, pay_type, hourly_wage from driver_pay_access where driver_id=$1', [dan]))[0];
  ok(acc.can_see_rates === false && acc.pay_type === 'percent' && acc.hourly_wage == null && (await q('select count(*)::int n from driver_pay_access where driver_id=$1', [dan]))[0].n === 1, 'the server refused the driver\'s own attempt to switch rates on / become hourly');
  ok(await D.p.evaluate(() => __fleet.store.rejected().some(r => r.table === 'driver_pay_access')), 'the refused change shows up under "Not accepted by the server" on the phone');
  await D.p.evaluate(() => __fleet.store.clearRejected());

  // ---- Sam: hourly $28/h, rates ON (UI) ----
  await go(Ph.p, '#/user/' + sam, 'form[data-form=user-edit]');
  await Ph.p.selectOption('[name=pay_type]', 'hourly');
  ok(await Ph.p.evaluate(() => document.querySelector('[data-pay-for=hourly]').style.display !== 'none' && document.querySelector('[data-pay-for=percent]').style.display === 'none'), 'choosing Hourly shows the wage field and hides the % field');
  await Ph.p.click('#user-save'); await Ph.p.waitForSelector('text=Enter the hourly wage');
  ok((await q('select count(*)::int n from driver_pay_access where driver_id=$1', [sam]))[0].n === 0, 'Hourly with no wage is refused (nothing saved)');
  await go(Ph.p, '#/user/' + sam, 'form[data-form=user-edit]');
  await Ph.p.selectOption('[name=pay_type]', 'hourly'); await Ph.p.fill('#user-hourly-wage', '28');
  await Ph.p.evaluate(() => document.querySelectorAll('.flash').forEach(e => e.remove()));
  await phoneShot(Ph.p, 'pay-type-01-admin-edit-hourly');
  await Ph.p.click('#user-save'); await Ph.p.waitForSelector('text=User saved'); await syncNow(Ph.p);
  acc = (await q('select can_see_rates, pay_type, hourly_wage from driver_pay_access where driver_id=$1', [sam]))[0];
  ok(acc && acc.can_see_rates === true && acc.pay_type === 'hourly' && Number(acc.hourly_wage) === 28, 'admin saved Sam as Hourly $28.00 with rates ON');
  await go(Ph.p, '#/users', '.card table');
  const usersTxt = await mainText(Ph.p);
  ok(/\$28\.00\/h/.test(usersTxt) && /30%/.test(usersTxt) && /Rates/.test(usersTxt), 'Users list shows Dan 30% (rates Off) and Sam $28.00/h');
  await phoneShot(Ph.p, 'pay-type-03-admin-users-list');

  const S = await mk();
  await login(S.p, 'sam@anarchy.test', 'Driver123!', '#tile-pretrip');
  await go(S.p, '#/', '#lt-pay-month');
  await S.p.evaluate(() => { const d = document.getElementById('more-pay'); if (d) d.open = true; });
  await S.p.waitForSelector('#tile-pay-wage');
  const sh = await S.p.evaluate(() => ({ tiles: ['tile-pay-loads', 'tile-pay-hours', 'tile-pay-wage', 'tile-pay-mine'].map(id => (document.getElementById(id) || {}).textContent || ''), gone: ['tile-pay-linehaul', 'lt-pay-pie', 'lt-pay-pct-edit'].map(id => !!document.getElementById(id)), card: document.getElementById('lt-pay-overview').textContent }));
  ok(/2/.test(sh.tiles[0]) && /11/.test(sh.tiles[1]) && /\$28\.00\/h/.test(sh.tiles[2]) && /\$308\.00/.test(sh.tiles[3]), 'hourly Home tiles: 2 loads, 11 hours (6 + 1 wait + 4), $28.00/h, my pay $308.00');
  ok(sh.gone.join() === 'false,false,false' && !/%/.test(sh.card) && /\$308\.00/.test(sh.card), 'hourly Home: no pay-base tile, no pie, no % editor; the card shows hours × wage');
  await phoneShot(S.p, 'pay-type-07-hourly-home');
  await go(S.p, '#/my-pay', '#lt-pay-statement');
  const sst = await S.p.evaluate(() => ({ t: document.querySelector('main').textContent, pay: (document.getElementById('lt-pay-statement-pay') || {}).textContent }));
  ok(sst.pay === '$308.00' && /7 h × \$28\.00\/h = \$196\.00/.test(sst.t) && /4 h × \$28\.00\/h = \$112\.00/.test(sst.t) && !/My pay %|Pay \(/.test(sst.t), 'hourly statement: S-1 7 h × $28 = $196.00, S-2 4 h × $28 = $112.00, total $308.00, no % editor');
  await phoneShot(S.p, 'pay-type-08-hourly-statement');
  await go(S.p, '#/load/new', '#lt-form');
  await S.p.fill('#lt-form [name=customer]', 'Kelt'); await S.p.fill('#lt-form [name=from_location]', '11-31-073-08W6'); await S.p.fill('#lt-form [name=to_location]', '01-14-072-08W6');
  await S.p.fill('#lt-form [name=volume_m3]', '28'); await S.p.fill('#lt-form [name=hours]', '5'); await S.p.fill('#lt-form [name=wait_hours]', '1');
  await until(S.p, () => { const b = document.getElementById('lt-driver-pay'); return b && /\$168\.00/.test(b.textContent); }, null, 8000, 'hourly ticket pay');
  ok(await S.p.evaluate(() => { const t = document.getElementById('lt-driver-pay').textContent; return /My pay \(hourly\)/.test(t) && /6 h/.test(t) && /\$28\.00\/h/.test(t) && /\$168\.00/.test(t) && /Load value/.test(t) && /\$672\.00/.test(t); }), 'hourly ticket form: (5 h + 1 h wait) × $28 = $168.00, and with rates ON the load value $672.00 is shown separately');
  await phoneShot(S.p, 'pay-type-09-hourly-ticket-form');
  // hourly + rates OFF: still sees what they earn, no company rates
  await db.query("update driver_pay_access set can_see_rates=false where driver_id=$1", [sam]);
  await syncNow(S.p);
  await go(S.p, '#/load/new', '#lt-form');
  await S.p.fill('#lt-form [name=customer]', 'Kelt'); await S.p.fill('#lt-form [name=from_location]', '11-31-073-08W6'); await S.p.fill('#lt-form [name=to_location]', '01-14-072-08W6');
  await S.p.fill('#lt-form [name=volume_m3]', '28'); await S.p.fill('#lt-form [name=hours]', '5'); await S.p.fill('#lt-form [name=wait_hours]', '1');
  await until(S.p, () => { const b = document.getElementById('lt-driver-pay'); return b && /\$168\.00/.test(b.textContent); }, null, 8000, 'hourly ticket pay rates off');
  ok(await S.p.evaluate(() => { const t = document.getElementById('lt-driver-pay').textContent; return !/Load value|\$672|\$24\.00/.test(t) && __fleet.store.list('driver_line_haul_lanes').length === 0; }), 'hourly + rates OFF: ticket form still shows pay $168.00 but no load value or company rate; lanes dropped from the phone');
  await go(S.p, '#/my-pay', '#lt-pay-statement');
  ok((await S.p.evaluate(() => document.getElementById('lt-pay-statement-pay').textContent)) === '$308.00', 'hourly + rates OFF: statement total is still $308.00');

  // ---- switch Dan back ON: everything returns ----
  await go(Ph.p, '#/user/' + dan, 'form[data-form=user-edit]');
  ok(await Ph.p.evaluate(() => !document.getElementById('user-can-see-rates').checked), 'admin Edit user shows Dan\'s switch OFF');
  await Ph.p.click('#user-rates-switch'); await Ph.p.click('#user-save'); await Ph.p.waitForSelector('text=User saved'); await syncNow(Ph.p);
  await syncNow(D.p); await go(D.p, '#/', '#lt-pay-pie');
  ok(await D.p.evaluate(() => /\$672\.00/.test(document.getElementById('tile-pay-linehaul').textContent) && /\$201\.60/.test(document.getElementById('tile-pay-mine').textContent) && __fleet.store.list('driver_line_haul_lanes').length === 1 && __fleet.store.list('driver_ticket_pay').every(x => !('rate_m3' in x))), 'switching rates back ON restores Dan\'s lanes, pay tiles ($672.00 / $201.60) and pie; own-pay rows carry no rate fields (fleet_50)');

  // ---- office side ----
  const Ap = await mk();
  await login(Ap.p, 'owner@anarchy.test', 'OwnerPass1!', '#tile-expired');
  await go(Ap.p, '#/driver-pay', '#lt-pay-admin-list');
  const pl = await mainText(Ap.p);
  ok(/Pay type/.test(pl) && /Hourly/.test(pl) && /% contract/.test(pl) && /\$28\.00\/h/.test(pl) && /\$308\.00/.test(pl) && /\$201\.60/.test(pl), 'admin Driver pay list: Dan % contract 30% → $201.60, Sam Hourly $28.00/h → $308.00');
  await phoneShot(Ap.p, 'pay-type-10-admin-pay-list');
  await go(Ap.p, '#/driver-pay/' + sam, '#lt-pay-statement');
  ok((await Ap.p.evaluate(() => document.getElementById('lt-pay-statement-pay').textContent)) === '$308.00', 'admin opens Sam\'s statement: hours × wage $308.00');
  await go(Ap.p, '#/driver-pay/' + dan, '#lt-pay-statement');
  ok(await Ap.p.evaluate(() => /\$672\.00/.test(document.body.textContent) && /30%/.test(document.body.textContent)), 'admin opens Dan\'s statement: unchanged % contract view');
  await go(Ap.p, '#/load-rates', '#lr-table');
  const rt = await mainText(Ap.p);
  ok(!/Drivers never see rates/i.test(rt) && /Can see rates/.test(rt), 'admin Rates help no longer says drivers never see rates; it points to the Can see rates switch');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await db.query('delete from driver_pay_access');
  await browser.close(); await db.end();
  console.log('\nALL ' + passed + ' PAY-TYPE CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
