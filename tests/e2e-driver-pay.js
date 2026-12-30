// Local demo e2e: driver line-haul / pay %, monthly statement, home tiles + pie, admin edit.
// Example data: Kelt $24/m³ × 28 m³ = $672; Whitecap $41 lane; 30% driver share.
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
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dan@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dan Driver'); await syncNow(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Sam Hauler'); await A.p.fill('form[data-form=user-new] [name=email]', 'sam@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Sam Hauler'); await syncNow(A.p);
  const dan = (await q("select id from profiles where email='dan@anarchy.test'"))[0].id;
  const sam = (await q("select id from profiles where email='sam@anarchy.test'"))[0].id;

  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry,driver_id) values ('03','truck','International',2011,$1,$1,$1,$2)", [addDays(200), dan]);
  const unit = (await q("select id from units where unit_number='03'"))[0].id;
  await db.query('insert into driver_equipment (id, driver_id, truck_id, trailer_ids) values ($1,$1,$2,array[]::uuid[])', [dan, unit]);
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_m3, fsc_type, fsc_value) values ('Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6','m3',24,'percent',10), ('Whitecap Resources Inc','Aquaterra','5-9-64-4W6','m3',41,'percent',12)");
  await syncNow(A.p);

  // Admin can edit any driver's % (phone-sized shot of the Users edit screen)
  const Aphone = await mk();
  await go(Aphone.p, '', 'form[data-form=login]');
  await Aphone.p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test'); await Aphone.p.fill('form[data-form=login] [name=password]', 'OwnerPass1!');
  await Aphone.p.click('form[data-form=login] button'); await Aphone.p.waitForSelector('#tile-expired'); await synced(Aphone.p);
  await go(Aphone.p, '#/user/' + dan, 'form[data-form=user-edit]');
  ok(await Aphone.p.evaluate(() => !!document.getElementById('user-pay-percent')), 'admin user screen has a Driver pay % field');
  await Aphone.p.fill('#user-pay-percent', '25');
  await phoneShot(Aphone.p, 'driver-pay-admin-percent');
  await phoneShot(Aphone.p, 'no-fsc-note-admin-percent');
  ok(await Aphone.p.evaluate(() => !/fuel surcharge is not included|FSC not included|no FSC/i.test(document.querySelector('main').textContent)), 'admin % edit has no fuel-surcharge disclaimer');
  await Aphone.p.click('#user-save'); await Aphone.p.waitForSelector('text=User saved'); await syncNow(Aphone.p);
  ok(Number((await q('select pay_percent from driver_pay_settings where driver_id=$1', [dan]))[0].pay_percent) === 25, 'admin saved Dan\'s pay % as 25');

  const D = await mk();
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', 'dan@anarchy.test'); await D.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await D.p.click('form[data-form=login] button'); await D.p.waitForSelector('#tile-pretrip'); await synced(D.p);

  ok(await D.p.evaluate(() => __fleet.store.list('lane_rates').length === 0 && __fleet.store.list('customer_rates').length === 0 && __fleet.store.list('customer_axle_rates').length === 0 && __fleet.store.list('load_ticket_rates').length === 0), "driver's phone does not hold raw rate tables (no FSC)");
  ok(await D.p.evaluate(() => __fleet.store.list('driver_line_haul_lanes').some(l => Number(l.rate_m3) === 24 && l.fsc_type == null && l.fsc_value == null)), 'driver phone holds sanitized lane $/m³ only (Kelt $24, no FSC fields)');
  ok(await D.p.evaluate(() => Number((__fleet.store.list('driver_pay_settings')[0] || {}).pay_percent) === 25), 'driver synced their own pay % (25, set by admin)');

  // Driver changes their own % to the example 30%
  await go(D.p, '#/', '#lt-pay-pct-edit');
  ok(await D.p.evaluate(() => !!document.getElementById('lt-pay-pct-input') && !!document.getElementById('lt-pay-pct-save')), 'driver Home has a pay % editor they can change whenever');
  await D.p.fill('#lt-pay-pct-input', '30');
  await D.p.click('#lt-pay-pct-save');
  await D.p.waitForSelector('text=Pay % saved');
  await syncNow(D.p);
  ok(Number((await q('select pay_percent from driver_pay_settings where driver_id=$1', [dan]))[0].pay_percent) === 30, 'driver saved their own pay % as 30 (example)');

  // Ticket form: Kelt $24 × 28 m³ = $672, 30% = $201.60
  await go(D.p, '#/load/new', '#lt-form');
  await D.p.fill('#lt-form [name=ticket_number]', 'K-28');
  await D.p.fill('#lt-form [name=customer]', 'Kelt');
  await D.p.fill('#lt-form [name=from_location]', '11-31-073-08W6');
  await D.p.fill('#lt-form [name=to_location]', '01-14-072-08W6');
  await D.p.fill('#lt-form [name=product]', 'Produced water');
  await D.p.fill('#lt-form [name=volume_m3]', '28');
  await until(D.p, () => {
    const box = document.getElementById('lt-driver-pay');
    return box && /\$672\.00/.test(box.textContent) && /\$201\.60/.test(box.textContent) && /\$24\.00/.test(box.textContent);
  }, null, 8000, 'Kelt pay box');
  ok(await D.p.evaluate(() => {
    const box = document.getElementById('lt-driver-pay').textContent;
    return /Cube/.test(box) && /\$24\.00/.test(box) && /\$672\.00/.test(box) && /\$201\.60/.test(box) && /30%/.test(box) && !/Hourly|Wait|Chain-ups/.test(box) && !/FSC|fuel surcharge/i.test(box) && !/\$2\.40|\$67\.20/.test(box);
  }), 'ticket form shows cube 28 m³ × $24 = $672 and my pay 30% = $201.60; no extra components, no FSC caption');
  ok(await D.p.evaluate(() => !document.getElementById('lt-rates')), 'drivers still do not get the office rates panel');
  await phoneShot(D.p, 'driver-pay-ticket-rate');
  await phoneShot(D.p, 'no-fsc-note-ticket-rate');
  await D.p.click('#lt-save'); await D.p.waitForSelector('#lt-list'); await syncNow(D.p);

  // Whitecap $41 × 20 m³ = $820, 30% = $246.00
  await go(D.p, '#/load/new', '#lt-form');
  await D.p.fill('#lt-form [name=ticket_number]', 'W-20');
  await D.p.fill('#lt-form [name=customer]', 'Whitecap');
  await D.p.fill('#lt-form [name=from_location]', 'Aquaterra');
  await D.p.fill('#lt-form [name=to_location]', '5-9-64-4W6');
  await D.p.fill('#lt-form [name=volume_m3]', '20');
  await until(D.p, () => { const box = document.getElementById('lt-driver-pay'); return box && /\$820\.00/.test(box.textContent) && /\$246\.00/.test(box.textContent); }, null, 8000, 'Whitecap pay box');
  ok(await D.p.evaluate(() => /\$41\.00/.test(document.getElementById('lt-driver-pay').textContent) && /\$820\.00/.test(document.getElementById('lt-driver-pay').textContent) && /\$246\.00/.test(document.getElementById('lt-driver-pay').textContent)), 'Whitecap $41 × 20 m³ = $820, 30% = $246.00');
  await D.p.click('#lt-save'); await D.p.waitForSelector('#lt-list'); await syncNow(D.p);

  // No matching lane: "no rate", no dollars
  await go(D.p, '#/load/new', '#lt-form');
  await D.p.fill('#lt-form [name=ticket_number]', 'X-99');
  await D.p.fill('#lt-form [name=customer]', 'Unknown Operator');
  await D.p.fill('#lt-form [name=from_location]', '1-1-1-1W4');
  await D.p.fill('#lt-form [name=to_location]', 'Somewhere');
  await D.p.fill('#lt-form [name=volume_m3]', '28');
  await until(D.p, () => { const box = document.getElementById('lt-driver-pay'); return box && /no rate/i.test(box.textContent); }, null, 8000, 'no rate');
  ok(await D.p.evaluate(() => {
    const box = document.getElementById('lt-driver-pay').textContent;
    return /no rate/i.test(box) && !/\$/.test(box);
  }) && noFscNote(await D.p.evaluate(() => document.getElementById('lt-driver-pay').textContent)), 'unmatched ticket shows "no rate" and no dollar amount (never a default rate), with no FSC caption');
  await phoneShot(D.p, 'driver-pay-ticket-no-rate');
  await phoneShot(D.p, 'no-fsc-note-ticket-no-rate');
  await D.p.click('#lt-save'); await D.p.waitForSelector('#lt-list'); await syncNow(D.p);

  // Kelt office card (same values as the tickets e2e fixture): $215/h, $150 wait, $100 chain-up
  await db.query("insert into customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge, fsc_type, fsc_value) values ('Kelt Exploration Ltd','both',215,150,100,'percent',10)");
  await syncNow(A.p);
  await syncNow(D.p);
  ok(await D.p.evaluate(() => __fleet.store.list('customer_rates').length === 0 && (__fleet.store.list('driver_customer_pay_rates') || []).some(r => Number(r.rate_hour) === 215 && Number(r.rate_wait) === 150 && Number(r.chainup_charge) === 100 && r.fsc_type == null)), 'driver phone holds sanitized $215/h, $150 wait, $100 chain-up and not the raw customer card');

  // m³ lane with hours: 28 m³ × $24 + 1 h wait × $150 + 2 chain-ups × $100 = $1,022; 30% = $306.60. Hours do not add $215/h.
  await go(D.p, '#/load/new', '#lt-form');
  await D.p.fill('#lt-form [name=ticket_number]', 'K-MIX');
  await D.p.fill('#lt-form [name=customer]', 'Kelt');
  await D.p.fill('#lt-form [name=from_location]', '11-31-073-08W6');
  await D.p.fill('#lt-form [name=to_location]', '01-14-072-08W6');
  await D.p.fill('#lt-form [name=volume_m3]', '28');
  await D.p.fill('#lt-form [name=hours]', '2');
  await D.p.fill('#lt-form [name=wait_hours]', '1');
  await D.p.fill('#lt-form [name=chain_ups]', '2');
  await until(D.p, () => {
    const box = document.getElementById('lt-driver-pay');
    return box && /\$1,022\.00/.test(box.textContent) && /\$306\.60/.test(box.textContent);
  }, null, 8000, 'mixed pay box');
  ok(await D.p.evaluate(() => {
    const box = document.getElementById('lt-driver-pay').textContent;
    return /Cube/.test(box) && /\$672\.00/.test(box) && !/Hourly/.test(box) && !/\$430\.00/.test(box) && /Wait/.test(box) && /\$150\.00/.test(box) && /Chain-ups/.test(box) && /\$200\.00/.test(box) && /Total/.test(box) && /\$1,022\.00/.test(box) && /\$306\.60/.test(box) && !/FSC|fuel surcharge|no FSC/i.test(box);
  }), 'm³ ticket with hours shows cube $672 + wait $150 + chain-ups $200 = $1,022 and my pay $306.60; no hourly add-on, no FSC caption');
  await phoneShot(D.p, 'no-fsc-note-ticket-mixed');
  await D.p.click('#lt-save'); await D.p.waitForSelector('#lt-list'); await syncNow(D.p);

  // Previous-month ticket so the statement can page back
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, status) values ($1,$2,'K-OLD',$3,'Kelt','11-31-073-08W6','01-14-072-08W6',10,2,'submitted')", [dan, lastMonthDay, unit]);
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, status) values ($1,$2,'S-HIDDEN',$3,'Kelt','11-31-073-08W6','01-14-072-08W6',99,2,'submitted')", [sam, today, unit]);
  await syncNow(D.p);
  ok(await D.p.evaluate(() => !__fleet.store.list('load_tickets').some(t => t.ticket_number === 'S-HIDDEN') && __fleet.store.list('load_tickets').some(t => t.ticket_number === 'K-28')), "driver's phone never receives another driver's tickets");

  // Monthly statement
  await go(D.p, '#/my-pay', '#lt-pay-statement');
  const st = await D.p.evaluate(() => document.querySelector('main').textContent);
  ok(/K-28/.test(st) && /W-20/.test(st) && /X-99/.test(st) && /K-MIX/.test(st) && /no rate/.test(st), 'statement lists this month\'s tickets including the no-rate one and the mixed ticket');
  ok(/\$672\.00/.test(st) && /\$201\.60/.test(st) && /\$820\.00/.test(st) && /\$246\.00/.test(st) && /30%/.test(st), 'statement shows cube-only Kelt $672 / $201.60 and Whitecap $820 / $246.00 at 30%');
  ok(/\$150\.00/.test(st) && /\$200\.00/.test(st) && /\$1,022\.00/.test(st) && /\$306\.60/.test(st) && !/\$430\.00/.test(st), 'statement shows the m³ ticket with wait / chain-ups and $1,022 / $306.60, no hourly');
  ok(/\$2,514\.00/.test(st) && /\$754\.20/.test(st), 'statement totals pay base $2,514.00 and pay $754.20');
  ok(!/S-HIDDEN/.test(st) && noFscNote(st) && !/FSC|fuel surcharge/i.test(st.replace(/pre-FSC/gi, '')), 'statement has no other driver\'s tickets and no FSC caption');
  ok(await D.p.evaluate(() => !!document.getElementById('lt-pay-pct-edit') && document.getElementById('lt-pay-pct-input').value === '30'), 'statement includes the driver pay % editor at 30%');
  await phoneShot(D.p, 'driver-pay-statement');
  await phoneShot(D.p, 'no-fsc-note-statement');

  // Home tiles + pie + % editor
  await go(D.p, '#/', '#lt-pay-month');
  const home = await D.p.evaluate(() => {
    const tiles = {};
    ['tile-pay-loads', 'tile-pay-m3', 'tile-pay-linehaul', 'tile-pay-mine', 'tile-pay-pct'].forEach(id => {
      const el = document.getElementById(id);
      tiles[id] = el ? el.textContent : null;
    });
    return { tiles, pie: (document.getElementById('lt-pay-pie') || {}).textContent || '', overview: (document.getElementById('lt-pay-overview') || {}).textContent || '', editor: !!document.getElementById('lt-pay-pct-edit'), input: (document.getElementById('lt-pay-pct-input') || {}).value };
  });
  ok(home.tiles['tile-pay-loads'] && /4/.test(home.tiles['tile-pay-loads']), 'home: 4 loads this month');
  ok(/104/.test(home.tiles['tile-pay-m3'] || ''), 'home: 104 m³ this month (28+20+28+28)');
  ok(/\$2,514\.00/.test(home.tiles['tile-pay-linehaul'] || ''), 'home: pay-base tile $2,514.00');
  ok(/\$754\.20/.test(home.tiles['tile-pay-mine'] || ''), 'home: my pay tile $754.20');
  ok(/30%/.test(home.tiles['tile-pay-pct'] || ''), 'home: my % tile 30%');
  ok(!/no FSC/i.test(JSON.stringify(home.tiles)), 'home pay tiles do not say no FSC');
  ok(/Driver share/.test(home.pie) && /Truck share/.test(home.pie) && /\$754\.20/.test(home.pie) && /\$1,759\.80/.test(home.pie), 'home pie shows driver $754.20 vs truck $1,759.80');
  ok(home.editor && home.input === '30' && !/Example data/.test(home.overview) && noFscNote(home.overview), 'home shows the driver % editor at 30% with no example-data label and no FSC caption');
  ok(/\$2,164\.00/.test(home.overview) && !/\$430\.00/.test(home.overview) && /\$150\.00/.test(home.overview) && /\$200\.00/.test(home.overview) && /\$2,514\.00/.test(home.overview) && /\$754\.20/.test(home.overview), 'home This month breakdown lists cube $2,164, wait $150, chain-ups $200, total $2,514 and my pay $754.20');
  await syncNow(D.p);
  await phoneShot(D.p, 'driver-pay-home');
  await phoneShot(D.p, 'no-fsc-note-home');

  // Loads list still has no dollars / no FSC
  await go(D.p, '#/loads', '#lt-list');
  // v83 sample: the driver's Loads list may show only the driver's own "Earned this year" pay tile; no other dollars, no FSC, no Rates link
  ok(await D.p.evaluate(() => { const m = document.querySelector('main').cloneNode(true); const e = m.querySelector('#lt-stat-earned'); const et = e ? e.textContent : ''; if (e) e.remove(); return !/\$/.test(m.textContent) && !/FSC|fuel surcharge/i.test(m.textContent + et) && !document.querySelector('a[href="#/load-rates"]'); }), 'loads list shows no dollars except the driver\'s own Earned this year tile, no FSC and no Rates link');

  // Driver cannot open Sam's statement
  await go(D.p, '#/driver-pay/' + sam, 'h1');
  ok(await D.p.evaluate(() => /Admins only/.test(document.body.textContent) && !/S-HIDDEN/.test(document.body.textContent)), 'driver is denied another driver\'s statement');

  // Admin can open Dan's statement
  await syncNow(A.p);
  await go(A.p, '#/driver-pay/' + dan, '#lt-pay-statement');
  ok(await A.p.evaluate(() => /K-28/.test(document.body.textContent) && /K-MIX/.test(document.body.textContent) && /\$672\.00/.test(document.body.textContent) && /\$1,022\.00/.test(document.body.textContent) && /30%/.test(document.body.textContent) && !/S-HIDDEN/.test(document.body.textContent)), 'admin can view Dan\'s statement with his tickets and 30% pay');
  const Aphone2 = await mk();
  await go(Aphone2.p, '', 'form[data-form=login]');
  await Aphone2.p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test'); await Aphone2.p.fill('form[data-form=login] [name=password]', 'OwnerPass1!');
  await Aphone2.p.click('form[data-form=login] button'); await Aphone2.p.waitForSelector('#tile-expired'); await synced(Aphone2.p);
  await go(Aphone2.p, '#/driver-pay', '#lt-pay-admin-list');
  const adminList = await Aphone2.p.evaluate(() => document.querySelector('main').textContent);
  ok(/Dan Driver/.test(adminList) && noFscNote(adminList), 'admin driver-pay list has no fuel-surcharge disclaimer');
  await phoneShot(Aphone2.p, 'no-fsc-note-admin-pay-list');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log('\nALL ' + passed + ' DRIVER-PAY CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
