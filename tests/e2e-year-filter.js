// Year rollover: Loads, pay, YTD, dashboard, deductions and period pickers can still open 2026.
// Example data only. Drivers see only their own tickets and pay.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const PGHOST = process.env.PGHOST || '/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 20000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); }
  throw new Error('Timed out waiting for ' + what);
}
const synced = async p => {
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 25000, 'synced');
};
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_pay_reimbursements, public.driver_pay_deductions, public.driver_pay_settings, public.load_ticket_import, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (who, email, pw) => { await go(who.p, '', 'form[data-form=login]'); await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button'); await who.p.waitForSelector('.tabbar', { timeout: 30000 }); await synced(who.p); };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Example Admin'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  for (const [n, e] of [['Casey Driver', 'casey@anarchy.test'], ['Riley Hauler', 'riley@anarchy.test']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await synced(A.p);
  }
  const casey = (await q("select id from profiles where email='casey@anarchy.test'"))[0].id;
  const riley = (await q("select id from profiles where email='riley@anarchy.test'"))[0].id;
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry,driver_id) values ('EX-03','truck','Kenworth',2018,'2027-06-01','2027-06-01','2027-06-01',$1)", [casey]);
  const unit = (await q("select id from units where unit_number='EX-03'"))[0].id;
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 25), ($2, 25)", [casey, riley]);
  await db.query("insert into customer_rates (customer, basis, rate_m3, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('Example Oil','m3',20,0,150,0,'2025-11-02','percent',10)");
  const ins = async (drv, date, num, vol, hrs, source) => (await q(
    "insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, wait_hours, chain_ups, status, source) values ($1,$2,$3,$4,'Example Oil','A','B',$5,$6,0,0,$7,$8) returning id",
    [drv, date, num, unit, vol, hrs, source === 'nordic_import' ? 'approved' : 'approved', source || 'app']
  ))[0].id;
  const h1 = await ins(casey, '2026-03-12', 'Y-HIST', 28, 0, 'nordic_import');
  await db.query("insert into load_ticket_import (id, line_amount, wait_amount, chain_up_amount, fsc_amount) values ($1, 560, 0, 0, 56)", [h1]);
  await ins(casey, '2026-06-10', 'Y-JUN', 20, 2, 'app');
  await ins(casey, '2026-12-20', 'Y-DEC', 15, 4, 'app');
  await ins(riley, '2026-12-18', 'Y-OTHER', 40, 1, 'app');
  await ins(casey, '2027-01-01', 'Y-NEW', 10, 1, 'app');
  await db.query("insert into driver_pay_deductions (driver_id, pay_period_start, amount, type, note) values ($1,'2026-12-16',42,'Fuel card','Casey Dec fuel'), ($2,'2026-12-16',11,'Fuel card','Riley Dec fuel')", [casey, riley]);
  const owner = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;
  await db.query('begin');
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: owner, role: 'authenticated' })]);
  await db.query('set local role authenticated');
  await db.query("insert into driver_pay_reimbursements (driver_id, receipt_date, pay_period_start, description, amount, status) values ($1,'2026-12-18','2026-12-16','Casey gloves',18,'approved')", [casey]);
  await db.query('commit');
  await A.p.evaluate(() => __fleet.store.sync()); await synced(A.p);

  await go(A.p, '#/loads', '#lt-filter');
  const years = await A.p.evaluate(() => [...document.querySelectorAll('#lt-filter [name=year] option')].map(o => o.value));
  ok(years.includes('2026') && years.includes('2027'), 'Loads year selector lists 2026 and 2027 (' + years.join(',') + ')');
  ok(await A.p.evaluate(() => document.querySelector('#lt-filter [name=year]').value === '2027'), 'Loads defaults to the current year');
  await A.p.selectOption('#lt-filter [name=year]', '2026');
  await until(A.p, () => /year=2026/.test(location.hash) || /month=2026-/.test(location.hash), null, 8000, 'year 2026');
  await A.p.waitForSelector('#lt-list');
  const admin2026 = await A.p.evaluate(() => document.querySelector('main').innerText);
  ok(/Y-HIST/.test(admin2026) && /Y-JUN/.test(admin2026) && /Y-DEC/.test(admin2026) && /Y-OTHER/.test(admin2026), 'admin Loads 2026 lists that year\'s tickets');
  ok(!/Y-NEW/.test(admin2026), 'admin Loads 2026 hides 2027 tickets');
  const tickets2026 = await A.p.evaluate(() => (document.getElementById('lt-stat-tickets') || {}).textContent || '');
  ok(/4/.test(tickets2026), 'tickets tile follows 2026 (' + tickets2026 + ')');

  await go(A.p, '#/loads?year=2026&month=2026-12', '#lt-list');
  const dec = await A.p.evaluate(() => document.querySelector('main').innerText);
  ok(/Y-DEC/.test(dec) && !/Y-JUN/.test(dec) && !/Y-NEW/.test(dec), 'December 2026 month choice stays inside 2026');

  await go(A.p, '#/driver-pay?month=2026-12', '#lt-pay-admin-list');
  ok(await A.p.evaluate(() => /Casey Driver/.test(document.body.innerText) && document.querySelector('#lt-pay-list-filter [name=year]').value === '2026'), 'admin Driver pay can open December 2026');
  await go(A.p, '#/driver-pay/' + casey + '?month=2026-12&part=16-end', '#lt-deductions');
  const payTxt = await A.p.evaluate(() => document.querySelector('main').innerText);
  ok(/Y-DEC/.test(payTxt) && /Casey Dec fuel/.test(payTxt) && /Casey gloves/.test(payTxt), 'December 2026 pay page shows that driver\'s tickets, deduction and reimbursement');
  ok(!/Riley Dec fuel|Y-OTHER/.test(payTxt), 'admin pay page for Casey does not list Riley\'s ticket or deduction');
  const periods = await A.p.evaluate(() => [...document.querySelectorAll('#ded-add [name=pay_period_start] option')].map(o => o.value));
  ok(periods.includes('2026-12-16'), 'pay period picker still offers Dec 16–31 2026');

  await go(A.p, '#/?year=2026', '#tile-loads');
  await A.p.click('#more-billing > summary');
  await A.p.waitForSelector('#tile-loads-year');
  ok(await A.p.evaluate(() => /Load tickets in 2026/.test((document.getElementById('tile-loads-year') || {}).textContent || '')), 'dashboard year tile shows 2026 figures');

  const D = await mk();
  await login(D, 'casey@anarchy.test', 'Driver123!');
  await go(D.p, '#/loads?year=2026&month=all', '#lt-list');
  const drvLoads = await D.p.evaluate(() => document.querySelector('main').innerText);
  ok(/Y-HIST/.test(drvLoads) && /Y-JUN/.test(drvLoads) && /Y-DEC/.test(drvLoads), 'driver Loads 2026 shows own tickets');
  ok(!/Y-OTHER|Riley/.test(drvLoads), 'driver Loads 2026 hides another driver\'s tickets');
  ok(/Earned in 2026/.test(drvLoads), 'earned tile label reads Earned in 2026');
  ok(await D.p.evaluate(() => { const m = document.querySelector('main').cloneNode(true); const e = m.querySelector('#lt-stat-earned'); if (e) e.remove(); return !/FSC|fuel surcharge/i.test(m.textContent) && !/\$20/.test(m.textContent); }), 'driver Loads does not show FSC or client rates');
  await go(D.p, '#/my-income?year=2026', '#lt-income-months');
  const ytd = await D.p.evaluate(() => document.querySelector('main').innerText);
  ok(/2026-03|Mar/.test(ytd) && /YTD|My income/.test(await D.p.evaluate(() => document.getElementById('lt-income-title').textContent)), 'YTD 2026 page opens');
  ok((await D.p.evaluate(() => document.getElementById('lt-income-n').textContent)).trim() === '3', 'YTD 2026 counts Casey\'s three tickets including imported March history');
  ok(!/Y-OTHER|Riley|FSC|\$56/.test(ytd), 'YTD stays on this driver and hides FSC');
  await go(D.p, '#/my-pay?month=2026-12', '#lt-pay-statement');
  const myPay = await D.p.evaluate(() => document.querySelector('main').innerText);
  ok(/Y-DEC/.test(myPay) && /Casey Dec fuel/.test(myPay) && !/Riley Dec fuel|Y-OTHER/.test(myPay), 'driver My pay December 2026 shows own deduction only');

  ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
  console.log('ALL PASS', passed);
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
