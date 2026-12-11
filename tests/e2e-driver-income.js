// SAMPLE e2e: My income – calendar year (driver side). Own pay only, month breakdown, gaps (imported history, no rate), year picker.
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
const shot = async (p, name) => { fs.mkdirSync(SHOTS, { recursive: true }); await p.evaluate(() => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
    document.querySelectorAll('*').forEach(function (el) { var pos = getComputedStyle(el).position; if (pos === 'fixed' || pos === 'sticky') { el.setAttribute('data-shot-pos', pos); el.style.position = 'static'; } });
  }); await wait(250); await p.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true });
  await p.evaluate(() => document.querySelectorAll('[data-shot-pos]').forEach(function (el) { el.style.position = el.getAttribute('data-shot-pos'); el.removeAttribute('data-shot-pos'); })); };

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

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
  const unit = (await q("select id from units where unit_number='03'"))[0].id;
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 27), ($2, 25)", [dan, sam]);
  await db.query("insert into customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('Kelt Exploration Ltd','both',215,150,100,'2025-11-02','percent',18.7)");
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_m3, fsc_type, fsc_value) values ('Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6','m3',24,'percent',10)");
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_hour) values ('Kelt Exploration Ltd','14-29-74-8w6','01-14-072-08W6','hourly',215)");
  const ins = (drv, date, num, from, to, vol, hrs, wait, source) => db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, wait_hours, status, source) values ($1,$2,$3,$4,'Kelt',$5,$6,$7,$8,$9,$10,$11) returning id",
    [drv, date, num, unit, from, to, vol, hrs, wait, source === 'nordic_import' ? 'approved' : 'submitted', source || 'app']).then(r => r.rows[0].id);
  // Example data (Dan, 27%): cube 28 m³ × $24 = $672 → $181.44; hourly lane 4 h × $215 = $860 → $232.20
  await ins(dan, '2026-03-12', 'H-1', '11-31-073-08W6', '01-14-072-08W6', 30, 0, 0, 'nordic_import');   // imported history: not priced
  await ins(dan, '2026-03-20', 'H-2', '14-29-74-8w6', '01-14-072-08W6', null, 5, 0, 'nordic_import');
  await ins(dan, '2026-06-10', 'J-1', '11-31-073-08W6', '01-14-072-08W6', 28, 0, 0);
  await ins(dan, '2026-06-18', 'J-2', '11-31-073-08W6', '01-14-072-08W6', 28, 0, 0);
  await ins(dan, '2026-11-05', 'N-1', '14-29-74-8w6', '01-14-072-08W6', null, 4, 0);
  await ins(dan, '2026-11-09', 'N-2', '14-29-74-8w6', '01-14-073-08W6', null, 3, 0);               // hourly, no lane: no rate
  await ins(dan, '2026-12-02', 'D-1', '11-31-073-08W6', '01-14-072-08W6', 28, 2, 0);
  await ins(dan, '2025-08-14', 'P-1', '11-31-073-08W6', '01-14-072-08W6', 28, 0, 0);               // past year, for the year picker
  await ins(sam, '2026-12-03', 'S-1', '11-31-073-08W6', '01-14-072-08W6', 40, 0, 0);               // another driver: must never show for Dan
  await syncNow(A.p);

  const D = await mk();
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', 'dan@anarchy.test'); await D.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await D.p.click('form[data-form=login] button'); await D.p.waitForSelector('#tile-pretrip'); await synced(D.p);

  // Menu placement
  await D.p.click('button.menu[data-act=menu]'); await D.p.waitForSelector('#nav-my-income');
  ok(await D.p.evaluate(() => { const a = document.getElementById('nav-my-pay'), b = document.getElementById('nav-my-income'); return !!a && !!b && a.nextElementSibling === b && /My work/.test(b.closest('.nav-sec').textContent); }), 'driver menu: My income sits right under My pay in My work');
  await shot(D.p, '01-driver-menu-my-income');
  await D.p.click('#nav-my-income'); await D.p.waitForSelector('#lt-income-months');

  const txt = sel => D.p.evaluate(s => (document.querySelector(s) || {}).textContent || '', sel);
  ok(/My income – 2026/.test(await txt('#lt-income-title')), 'page title is My income – 2026');
  // June 2 × 181.44 = 362.88; Nov 232.20; Dec $297.54 (cube + 2 h) → 892.62
  ok((await txt('#lt-income-total')).trim() === '$892.62', 'YTD total is $892.62 (got ' + (await txt('#lt-income-total')) + ')');
  ok((await txt('#lt-income-n')).trim() === '7' && (await txt('#lt-income-counted')).trim() === '4', '7 own tickets in 2026, 4 in the total');
  ok((await txt('#lt-income-m-2026-06')).includes('$362.88') && (await txt('#lt-income-m-2026-11')).includes('$232.20') && (await txt('#lt-income-m-2026-12')).includes('$297.54'), 'month totals: Jun $362.88, Nov $232.20, Dec $297.54');
  ok(/2 imported history/.test(await txt('#lt-income-m-2026-03')) && /—/.test(await txt('#lt-income-m-2026-03')), 'March shows — with 2 imported history');
  ok(/1 no rate/.test(await txt('#lt-income-m-2026-11')), 'November notes 1 ticket with no rate');
  ok(/imported history/.test(await txt('#lt-income-notes')) && /no rate/.test(await txt('#lt-income-notes')), 'notes explain imported history and no-rate tickets left out');
  ok(await D.p.evaluate(() => document.querySelectorAll('#lt-income-months tbody tr').length === 12 - 0 || document.querySelectorAll('#lt-income-months tbody tr').length === new Date().getMonth() + 1), 'months Jan to the current month are listed');
  const main = await txt('main');
  ok(!/FSC|fuel surcharge|S-1|\bSam\b/i.test(main) && !/\$24\.00|\$215\.00|\$672\.00|\$860\.00/.test(main), 'no FSC, no client rates or load totals, no other driver on the page');
  ok(await D.p.evaluate(() => __fleet.store.list('load_tickets').every(t => t.driver_id === __fleet.user.id)), "driver's phone holds only their own tickets");
  await shot(D.p, '02-my-income-2026-light');
  await D.p.evaluate(() => { window.scrollTo(0, 0); const el = document.getElementById('lt-income-months'); window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 70); });
  await wait(300); fs.mkdirSync(SHOTS, { recursive: true });
  await D.p.screenshot({ path: path.join(SHOTS, '03-my-income-month-breakdown.png') });
  await D.p.evaluate(() => window.scrollTo(0, 0));

  // Dark mode, only if the app has it (logo background / dark mode release)
  const hasDark = await D.p.evaluate(() => { try { localStorage.setItem('fleet-theme', 'dark'); } catch (e) { } return !!document.querySelector('[data-theme], .theme-dark, #set-theme, [name=theme]') || /dark/i.test(document.documentElement.className + document.documentElement.getAttribute('data-theme')); });
  await go(D.p, '#/my-income', '#lt-income-months');
  const darkOn = await D.p.evaluate(() => { const bg = getComputedStyle(document.body).backgroundColor.match(/\d+/g).map(Number); return bg[0] + bg[1] + bg[2] < 300; });
  if (darkOn) await shot(D.p, '04-my-income-2026-dark');
  console.log('INFO dark mode present:', hasDark, 'dark applied:', darkOn);
  await D.p.evaluate(() => { try { localStorage.removeItem('fleet-theme'); } catch (e) { } });
  await go(D.p, '#/my-income', '#lt-income-months');

  // Month tap opens that month's My pay statement
  await D.p.click('#lt-income-m-2026-06 a'); await D.p.waitForSelector('#lt-pay-statement');
  ok(/June 2026/.test(await D.p.evaluate(() => document.querySelector('main').textContent)) || /2026-06/.test(await D.p.evaluate(() => (document.querySelector('[name=month]') || {}).value || '')), 'tapping June opens My pay for June 2026');
  ok(await D.p.evaluate(() => !!document.getElementById('lt-my-income-link')), 'My pay has a My income link');
  await shot(D.p, '05-my-pay-with-income-link');

  // Year picker
  await go(D.p, '#/my-income', '#lt-income-years');
  ok(await D.p.evaluate(() => [...document.querySelectorAll('#lt-income-years option')].map(o => o.value).join(',') === '2026,2025'), 'year picker offers 2026 and 2025');
  await D.p.selectOption('#lt-income-years [name=year]', '2025'); await D.p.click('#lt-income-years button');
  await until(D.p, () => /My income – 2025/.test((document.getElementById('lt-income-title') || {}).textContent || ''), null, 8000, '2025');
  ok((await txt('#lt-income-total')).trim() === '$181.44' && await D.p.evaluate(() => document.querySelectorAll('#lt-income-months tbody tr').length === 12), '2025 shows $181.44 and all 12 months');
  await shot(D.p, '06-my-income-2025-year-picker');

  // Back: income is a main page, one press to Home
  await go(D.p, '#/', '#tile-pretrip'); await D.p.click('button.menu[data-act=menu]'); await D.p.click('#nav-my-income'); await D.p.waitForSelector('#lt-income-months');
  await D.p.goBack(); await wait(500);
  ok(await D.p.evaluate(() => /^#\/?$/.test(location.hash || '#/')), 'Back from My income (opened from the menu) returns Home in one press');

  // Admin in employee view sees only their own
  ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
  console.log('ALL PASS', passed);
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
