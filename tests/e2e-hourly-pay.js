// Local e2e: hourly-billed loads in driver pay (hourly lane, special hourly rates on the ticket, an unpriced ticket beside them).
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
const synced = p => until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 20000, 'synced');
const syncNow = async p => { await p.evaluate(() => __fleet.store.sync()); await synced(p); };
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
const today = ymd(new Date());
const lastMonthDay = (() => { const d = new Date(); d.setDate(1); d.setDate(0); d.setDate(15); return ymd(d); })();
const noFscNote = t => !/fuel surcharge is not included|FSC not included|\(no FSC\)|no FSC/i.test(t || '');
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

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

  const A = await mk({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);

  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Brandon Test'); await A.p.fill('form[data-form=user-new] [name=email]', 'brandon@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Brandon Test'); await syncNow(A.p);
  const bid = (await q("select id from profiles where email='brandon@anarchy.test'"))[0].id;
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry,driver_id) values ('03','truck','International',2011,$1,$1,$1,$2)", [addDays(200), bid]);
  const unit = (await q("select id from units where unit_number='03'"))[0].id;
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 27)", [bid]);
  await db.query("insert into customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('Kelt Exploration Ltd','both',215,150,100,'2025-11-02','percent',18.7)");
  // hourly lane: pickup 14-29-74-8w6 -> drop 01-14-072-08W6, $215/h, no per-m³ rate
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_hour) values ('Kelt Exploration Ltd','14-29-74-8w6','01-14-072-08W6','hourly',215)");
  const ins = (num, to, vol, hrs, wait, status) => db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, wait_hours, status) values ($1,$2,$3,$4,'Kelt','14-29-74-8w6',$5,$6,$7,$8,$9) returning id", [bid, today, num, unit, to, vol, hrs, wait, status]).then(r => r.rows[0].id);
  const t1 = await ins('H-LANE', '01-14-072-08W6', 28, 4, 0, 'submitted');            // matches the hourly lane
  const t2 = await ins('H-OVERRIDE', '01-14-073-08W6', 28, 2, 3, 'approved');         // drop does not match any lane; hourly special rates on the ticket
  const t3 = await ins('H-NORATE', '01-14-073-08W6', 28, 2, 0, 'submitted');          // no lane, no ticket rates: stays unpriced
  await db.query("insert into load_ticket_rates (id, source, basis, rate_hour, rate_wait) values ($1,'override','hourly',215,150)", [t2]);
  await syncNow(A.p);

  // Admin statement for the driver
  await go(A.p, '#/driver-pay/' + bid, '#lt-pay-statement');
  const st = await A.p.evaluate(() => ({ main: document.querySelector('main').textContent, totals: document.getElementById('lt-pay-totals').textContent, note: (document.getElementById('lt-pay-nomatch-note') || {}).textContent || '' }));
  // H-LANE 4 h × 215 = 860; H-OVERRIDE 2 h × 215 + 3 h × 150 = 880; total 1,740; 27% = 469.80; H-NORATE has no rate
  ok(/\$860\.00/.test(st.main) && /\$880\.00/.test(st.main), 'hourly lane ticket $860 and special-rate hourly ticket $880 are priced');
  ok(/\$1,740\.00/.test(st.totals) && /\$469\.80/.test(st.totals) && /27%/.test(st.totals), 'statement total $1,740.00 and pay (27%) $469.80');
  ok(/Tickets3/.test(st.totals) && /84/.test(st.totals), 'statement counts 3 tickets and 84 m³');
  ok(/no rate/.test(st.main) && /1 ticket has no rate yet and is not in the total/.test(st.note), 'the unpriced ticket says no rate and does not blank the total');
  ok(!/Example data/.test(st.main), 'no example-data label on the live statement');
  ok(!/FSC|fuel surcharge/i.test(st.main), 'no FSC on the statement');
  await phoneShot(A.p, 'brandon-pay-statement');

  // Driver phone: hourly lane works for the driver too, special-rate ticket needs the office rates, so it is unpriced there
  const B = await mk();
  await go(B.p, '', 'form[data-form=login]');
  await B.p.fill('form[data-form=login] [name=email]', 'brandon@anarchy.test'); await B.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await B.p.click('form[data-form=login] button'); await B.p.waitForSelector('#tile-pretrip'); await synced(B.p);
  await go(B.p, '#/my-pay', '#lt-pay-statement');
  const dst = await B.p.evaluate(() => document.getElementById('lt-pay-totals').textContent);
  ok(/\$860\.00/.test(dst) && /\$232\.20/.test(dst), 'driver sees the hourly lane ticket: $860 base, $232.20 pay at 27%');
  ok(await B.p.evaluate(() => !/FSC|fuel surcharge|Example data/i.test(document.querySelector('main').textContent) && __fleet.store.list('load_ticket_rates').length === 0), 'driver sees no FSC and holds no raw ticket rates');
  await phoneShot(B.p, 'brandon-pay-driver');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log('\nALL ' + passed + ' HOURLY-PAY CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
