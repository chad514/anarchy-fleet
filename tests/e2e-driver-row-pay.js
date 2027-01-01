// Admin Driver pay list: tapping a driver row opens that driver's pay page; Back returns.
// Employees cannot open another driver's pay page and never see FSC.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const PGHOST = process.env.PGHOST || '/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
const pad = n => String(n).padStart(2, '0');
async function until(page, fn, arg, ms = 20000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) {} await wait(150); }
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
const go = async (p, hash, sel) => {
  if (!hash) await p.goto(APP);
  else await p.evaluate(h => { location.hash = h; }, hash);
  if (sel) await p.waitForSelector(sel, { timeout: 30000 });
};
const hashOf = p => p.evaluate(() => location.hash || '#/');
const noFsc = t => !/FSC|fuel surcharge/i.test(String(t || '').replace(/pre-FSC/gi, ''));

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_pay_reimbursements, public.driver_pay_deductions, public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (who, email, pw) => { await go(who.p, '', 'form[data-form=login]'); await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button'); await who.p.waitForSelector('.tabbar', { timeout: 30000 }); await synced(who.p); };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Pat Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dana Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dana@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dana Driver'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Sam Hauler'); await A.p.fill('form[data-form=user-new] [name=email]', 'sam@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Sam Hauler'); await synced(A.p);
  const dana = (await q("select id from profiles where email='dana@anarchy.test'"))[0].id;
  const sam = (await q("select id from profiles where email='sam@anarchy.test'"))[0].id;
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 27), ($2, 27)", [dana, sam]);
  const now = new Date(), ym = now.getFullYear() + '-' + pad(now.getMonth() + 1);
  const day = now.getDate() <= 15 ? '08' : '20';
  const fut = new Date(now.getFullYear() + 1, 0, 1).toISOString().slice(0, 10);
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry) values ('05','truck','Kenworth',2014,$1,$1,$1)", [fut]);
  const unit = (await q("select id from units where unit_number='05'"))[0].id;
  await db.query("insert into customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('Kelt','hourly',200,150,100,'2025-01-01','percent',8)");
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_hour) values ('Kelt','A-SITE','B-SITE','hourly',200)");
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, status) values ($1,$2,'RB-01',$3,'Kelt','A-SITE','B-SITE',10,4,'submitted')", [dana, ym + '-' + day, unit]);
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, status) values ($1,$2,'SH-01',$3,'Kelt','A-SITE','B-SITE',10,4,'submitted')", [sam, ym + '-' + day, unit]);
  await A.p.evaluate(() => __fleet.store.sync()); await synced(A.p);

  await go(A.p, '#/', '.tabbar');
  await A.p.evaluate(() => __fleet.store.sync()); await synced(A.p);
  await go(A.p, '#/driver-pay', '#lt-pay-admin-list');
  const drow = A.p.locator('#lt-pay-admin-list tr.pay-driver-row', { hasText: 'Dana Driver' });
  ok(await drow.count() === 1, 'Driver pay list has a tappable row for Dana Driver');
  ok(await drow.locator('a.pay-driver-link[data-drill]').count() === 1 && /Dana Driver/.test(await drow.locator('a.pay-driver-link').getAttribute('aria-label') || ''), 'the driver name is a link to the pay page');
  ok(await drow.locator('.pay-driver-chev').count() === 1, 'the row shows a chevron');
  ok(await drow.evaluate(tr => getComputedStyle(tr).cursor) === 'pointer', 'the row shows a pointer cursor');
  ok(noFsc(await A.p.evaluate(() => document.querySelector('main').innerText)), 'admin Driver pay list shows no FSC');

  await drow.locator('td').nth(1).tap();
  await until(A.p, id => location.hash === '#/driver-pay/' + id && /Pay — Dana Driver/.test((document.querySelector('h1') || {}).textContent || ''), dana, 15000, 'Dana pay page');
  let hh = await hashOf(A.p);
  ok(hh === '#/driver-pay/' + dana, 'tapping the row (Role cell) opens Dana Driver\'s pay page (' + hh + ')');
  ok(await A.p.evaluate(() => !document.querySelector('#pay-stmt') && !!document.querySelector('#lt-pay-statement')), 'the opened page is the pay page, not the printable statement');
  ok(await A.p.evaluate(() => { const s = document.querySelector('form[data-form=lt-pay-month] select[name=month]'); return s ? s.value : ''; }) === ym, 'the pay page opens on its usual default month');
  ok(/RB-01/.test(await A.p.evaluate(() => document.body.innerText)) && !/SH-01/.test(await A.p.evaluate(() => document.body.innerText)), 'Dana pay page shows Dana tickets only');

  await A.p.click('#app-back');
  await until(A.p, () => location.hash === '#/driver-pay' && !!document.querySelector('#lt-pay-admin-list'), null, 15000, 'Back to Driver pay list');
  hh = await hashOf(A.p);
  ok(hh === '#/driver-pay' && await A.p.evaluate(() => !!document.querySelector('#lt-pay-admin-list')), 'Back returns to the Driver pay list (' + hh + ')');

  await drow.locator('a', { hasText: 'Edit' }).tap();
  await until(A.p, id => location.hash === '#/user/' + id, dana, 15000, 'user edit');
  ok(await hashOf(A.p) === '#/user/' + dana, 'the row\'s Edit button still opens the user edit page');
  await go(A.p, '#/driver-pay', '#lt-pay-admin-list');
  await drow.locator('a.btn', { hasText: 'Statement' }).tap();
  await until(A.p, id => location.hash === '#/driver-pay/' + id && !!document.querySelector('#lt-pay-statement'), dana, 15000, 'Statement button pay page');
  ok(await hashOf(A.p) === '#/driver-pay/' + dana, 'the row\'s Statement button still opens the pay page');
  await A.p.click('#app-back');
  await until(A.p, () => location.hash === '#/driver-pay' && !!document.querySelector('#lt-pay-admin-list'), null, 15000, 'Back from Statement');
  ok(await hashOf(A.p) === '#/driver-pay', 'Back from the Statement button returns to the list');

  const D = await mk();
  await login(D, 'dana@anarchy.test', 'Driver123!');
  ok(await D.p.evaluate(() => (__fleet.store.list('customer_rates') || []).length === 0 && (__fleet.store.list('load_ticket_rates') || []).length === 0), 'driver phone holds no client rates or load_ticket_rates');
  await go(D.p, '#/my-pay', '#lt-pay-statement');
  ok(await D.p.evaluate(() => /My pay/.test((document.querySelector('h1') || {}).textContent || '') && /RB-01/.test(document.body.innerText) && !/SH-01/.test(document.body.innerText)), 'driver can still open their own pay');
  ok(noFsc(await D.p.evaluate(() => document.body.innerText)), 'employee cannot see FSC on their own pay page');
  await go(D.p, '#/driver-pay/' + dana, '#lt-pay-statement');
  ok(await D.p.evaluate(() => /RB-01/.test(document.body.innerText) && !/Admins only/.test(document.body.innerText)), 'driver may still open their own pay at #/driver-pay/<own id>');
  ok(noFsc(await D.p.evaluate(() => document.body.innerText)), 'employee cannot see FSC on own driver-pay URL');
  await go(D.p, '#/driver-pay/' + sam, 'h1');
  ok(await D.p.evaluate(() => /Admins only/.test(document.body.innerText) && !/SH-01/.test(document.body.innerText) && !document.querySelector('#lt-pay-statement')), 'employee cannot open another driver\'s pay page');
  await go(D.p, '#/driver-pay', '.tabbar');
  ok(await D.p.evaluate(() => !document.querySelector('#lt-pay-admin-list') && /My pay/.test((document.querySelector('h1') || {}).textContent || '')), 'employee opening the Driver pay list is sent to My pay');
  ok(noFsc(await D.p.evaluate(() => document.body.innerText)), 'employee cannot see FSC after being sent to My pay');

  const S = await mk();
  await login(S, 'sam@anarchy.test', 'Driver123!');
  await go(S.p, '#/driver-pay/' + dana, 'h1');
  ok(await S.p.evaluate(() => /Admins only/.test(document.body.innerText) && !/RB-01/.test(document.body.innerText) && !document.querySelector('#lt-pay-statement')), 'other employee cannot open Dana\'s pay page');
  ok(noFsc(await S.p.evaluate(() => document.body.innerText)), 'other employee cannot see FSC on the refused pay page');

  ok(errors.length === 0, 'no page errors: ' + errors.join('; '));
  await browser.close(); await db.end();
  console.log(passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
