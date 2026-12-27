// End-to-end browser test of the shared/offline edition against tests/fake-supabase.js
// (real PostgREST + local Postgres with supabase/schema.sql, fake Supabase Auth).
// Run: start fake-supabase.js first, then  NODE_PATH=/workspace/sync-tools/node_modules node tests/e2e-test.js
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788', SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
fs.mkdirSync(SHOTS, { recursive: true });

async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); }
  throw new Error('Timed out waiting for ' + what);
}
const synced = p => until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 20000, 'synced');
const syncNow = async p => { await p.evaluate(() => __fleet.store.sync()); await synced(p); };
async function login(p, email, pw) {
  await p.fill('form[data-form=login] [name=email]', email); await p.fill('form[data-form=login] [name=password]', pw);
  await p.click('form[data-form=login] button');
}
const bar = p => p.evaluate(() => { const b = document.getElementById('syncbar'); return b ? { phase: b.dataset.phase, pending: +b.dataset.pending, text: document.getElementById('sync-text').textContent } : null; });
const shot = (p, name, full) => p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full });

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');

  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

  // ---------- not configured ----------
  {
    const { c, p } = await mk({ serviceWorkers: 'block' });
    await p.route('**/js/config.js', r => r.fulfill({ contentType: 'text/javascript', body: "window.FLEET_CONFIG={supabaseUrl:'',supabaseAnonKey:''};" }));
    await p.goto(APP); await p.waitForSelector('text=One-time setup needed');
    ok(true, 'empty js/config.js shows the one-time setup screen');
    await c.close();
  }

  // ---------- admin: first sign-up ----------
  const A = await mk();
  await A.p.goto(APP); await A.p.waitForSelector('form[data-form=login]');
  const brand = await A.p.evaluate(() => ({ logo: (document.querySelector('.login-logo img') || {}).naturalWidth, name: document.querySelector('.login-logo h1').textContent, primary: getComputedStyle(document.documentElement).getPropertyValue('--primary').trim(), manifest: !!document.querySelector('link[rel=manifest]') }));
  ok(brand.logo > 0 && brand.name === 'Anarchy Logistics Ltd' && brand.primary === '#ac322e' && brand.manifest, 'login page: built-in logo, company name, brand red, manifest link');
  await A.p.setViewportSize({ width: 390, height: 844 }); await shot(A.p, '01-login-mobile'); await A.p.setViewportSize({ width: 1280, height: 900 });
  await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Owner Admin'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button');
  await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  ok((await q("select role, active from profiles where email='owner@anarchy.test'"))[0].role === 'admin', 'first account becomes admin (server profile)');
  ok(await A.p.evaluate(() => __fleet.user.role === 'admin' && !!document.querySelector('nav a[href="#/users"]')), 'admin sees Users and Settings');
  const b0 = await bar(A.p); ok(/^Synced at \d\d:\d\d$/.test(b0.text), 'sync indicator shows "' + b0.text + '"');
  // service worker
  await A.p.evaluate(() => navigator.serviceWorker.ready);
  await A.p.reload(); await A.p.waitForSelector('text=Reminders');
  ok(await A.p.evaluate(() => !!navigator.serviceWorker.controller), 'service worker installed and controlling the page');
  const SWV = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8').match(/VERSION = '([^']+)'/)[1];
  const cached = await A.p.evaluate(async (v) => { const c = await caches.open(v); return (await c.keys()).map(r => new URL(r.url).pathname); }, SWV);
  ok(['/index.html', '/js/app.js', '/js/sync.js', '/js/safety.js', '/js/binder.js', '/js/icons.js', '/js/vendor/supabase.js', '/css/style.css', '/img/logo.jpg', '/img/icon-192.png', '/manifest.webmanifest'].every(x => cached.includes(x)), 'app shell cached (' + cached.length + ' files incl. vendored supabase.js)');
  const man = await (await fetch(APP + 'manifest.webmanifest')).json();
  ok(man.icons.some(i => i.sizes === '192x192') && man.icons.some(i => i.sizes === '512x512') && man.display === 'standalone', 'manifest has 192/512 icons and standalone display');

  // examples
  await A.p.goto(APP + '#/settings'); await A.p.click('[data-act=load-examples]');
  await A.p.waitForSelector('text=EXAMPLE data loaded'); await synced(A.p);
  const su = await q('select count(*)::int n from units where not deleted'), ss = await q('select count(*)::int n from maintenance_schedules'), sl = await q('select count(*)::int n from maintenance_logs');
  ok(su[0].n === 5 && ss[0].n === 11 && sl[0].n === 5, 'EXAMPLE data uploaded: 5 units, 11 schedules, 5 logs on the server');
  const counts = await A.p.evaluate(() => ({ exp: +document.querySelector('#tile-expired b').textContent, w1: +document.querySelector('#tile-w1 b').textContent, w2: +document.querySelector('#tile-w2 b').textContent, units: +document.querySelector('#tile-units b').textContent, tiles: document.querySelectorAll('.dash-grid a.stat, .dash-grid a.todo-tile').length }));
  ok(counts.exp >= 2 && counts.w1 >= 1 && counts.w2 >= 1 && counts.units === 5, 'dashboard tiles: expired ' + counts.exp + ', ≤30d ' + counts.w1 + ', ≤60d ' + counts.w2 + ', in service ' + counts.units);
  ok(counts.tiles >= 18, 'admin dashboard shows the tiled grid (' + counts.tiles + ' tiles)');
  ok(await A.p.evaluate(() => !document.querySelector('#current-equipment table') && !document.querySelector('h2 + .card table tbody tr.r-expired')), 'long reminder / equipment lists are not on the tiled dashboard');
  await A.p.click('#tile-expired'); await A.p.waitForSelector('tr.r-expired');
  ok(await A.p.evaluate(() => /level=expired/.test(location.hash) && !!document.querySelector('tr.r-expired')), 'expired tile opens the filtered reminder list');
  await A.p.goBack(); await A.p.waitForSelector('#tile-expired');
  await A.p.goto(APP + '#/dashboard?upcoming=1'); await A.p.waitForSelector('tr.r-expired');
  ok(await A.p.evaluate(() => !!document.querySelector('tr.r-expired') && !!document.querySelector('tr.r-window1') && !!document.querySelector('tr.r-window2')), 'colour-coded rows for expired / 30-day / 60-day');
  ok(await A.p.evaluate(() => [...document.querySelectorAll('td')].some(td => /km left|km over/.test(td.textContent))), 'km-based maintenance flag shown');
  await A.p.goto(APP + '#/'); await A.p.waitForSelector('#no-pretrip');
  ok(await A.p.evaluate(() => { const t = document.getElementById('no-pretrip').textContent; return t.includes('EX-101') && t.includes('no driver has picked equipment today'); }), '"No pre-trip today" falls back to all active units when nobody has picked equipment');
  await shot(A.p, '02-admin-dashboard', true);

  // add employee with temp password + a pre-approved email
  await A.p.goto(APP + '#/users');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'driver@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dan Driver');
  ok((await q("select role, active, full_name from profiles where email='driver@anarchy.test'"))[0].active === true, 'admin created an employee account (active employee on server)');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Pat Pending'); await A.p.fill('form[data-form=user-new] [name=email]', 'pat@anarchy.test');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Copy the sign-in link below and send it to pat@anarchy.test');
  ok((await q("select * from invites where email='pat@anarchy.test'")).length === 1, 'admin pre-approved an email (invite)');
  ok(await A.p.evaluate(() => !!document.querySelector('[data-act=resend-invite][data-email="pat@anarchy.test"]') && !!document.querySelector('[data-act=copy-invite-link][data-email="pat@anarchy.test"]')), 'pending invite shows Resend invite and Copy sign-in link');
  ok(await A.p.evaluate(() => (document.querySelector('[data-invite-link]') || {}).value || ''), 'a copyable sign-in link is shown after the invite is sent');
  await A.p.click('[data-act=copy-invite-link][data-email="pat@anarchy.test"]');
  await A.p.waitForSelector('text=Sign-in link copied');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Fail Mail'); await A.p.fill('form[data-form=user-new] [name=email]', 'fail-mail@anarchy.test');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=team members');
  ok(await A.p.evaluate(() => /team members/i.test(document.body.innerText) && /fail-mail/.test((document.querySelector('[data-invite-link]') || {}).value || '')), 'when the invite email cannot be sent, a clear error and a copyable sign-in link are shown');
  await shot(A.p, '03-admin-users', true);
  await shot(A.p, 'lr-25-invite', true);
  const danIdEarly = (await q("select id from profiles where email='driver@anarchy.test'"))[0].id;
  await A.p.goto(APP + '#/user/' + danIdEarly);
  await A.p.waitForSelector('form[data-form=user-edit]');
  ok(await A.p.evaluate(() => !!document.querySelector('[data-act=resend-invite]') && !!document.querySelector('[data-act=copy-invite-link]')), 'edit user has Send sign-in email and Copy sign-in link');
  await A.p.click('[data-act=resend-invite]');
  await A.p.waitForSelector('text=Copy the sign-in link below and send it to driver@anarchy.test');

  // ---------- employee on a phone ----------
  const E = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await E.p.goto(APP); await E.p.waitForSelector('form[data-form=login]');
  await login(E.p, 'driver@anarchy.test', 'Driver123!');
  await E.p.waitForSelector('.big-actions'); await synced(E.p);
  ok(await E.p.evaluate(() => __fleet.user.role === 'employee' && __fleet.store.list('units').length === 5), 'employee signs in and downloads the shared fleet (5 units)');
  ok(await E.p.evaluate(() => !document.querySelector('nav a[href="#/users"]') && !document.querySelector('nav a[href="#/settings"]')), 'employee has no Users / Settings menu');
  await E.p.goto(APP + '#/units/new'); ok((await E.p.content()).includes('Admins only'), 'employee blocked from adding units');
  await E.p.goto(APP + '#/'); await E.p.evaluate(() => navigator.serviceWorker.ready); await E.p.reload(); await E.p.waitForSelector('.big-actions');
  await E.p.goto(APP + '#/dashboard'); await E.p.waitForSelector('text=Reminders');
  await shot(E.p, '04-employee-dashboard-mobile', true);

  // network cut: add a log while offline
  const ex101 = (await q("select id, odometer from units where unit_number='EX-101'"))[0];
  const oil = (await q("select id, last_done_date, last_done_km from maintenance_schedules where unit_id=$1 and name='Oil change'", [ex101.id]))[0];
  await E.c.setOffline(true); await ctl('down'); await ctl('appdown');
  await until(E.p, () => document.getElementById('syncbar').dataset.phase === 'offline', null, 5000, 'offline indicator');
  await E.p.goto(APP + '#/unit/' + ex101.id); await E.p.waitForSelector('form[data-form=log]');
  await E.p.selectOption('form[data-form=log] [name=schedule_id]', { label: 'Oil change' });
  await E.p.fill('form[data-form=log] [name=odometer]', '613500');
  ok(!(await E.p.$('form[data-form=log] [name=cost]')), 'employee log form has no cost field');
  await E.p.fill('form[data-form=log] [name=shop]', 'Roadside, no service'); await E.p.fill('form[data-form=log] [name=work_done]', 'OFFLINE TEST: oil + filter at Grande Prairie yard');
  await E.p.click('form[data-form=log] button'); await E.p.waitForSelector('text=it will upload when you have service');
  let b = await bar(E.p);
  if (b.pending !== 1) console.log('DEBUG', await E.p.evaluate(() => JSON.stringify({ ob: __fleet.store.outbox, rej: __fleet.store.rejected(), st: __fleet.store.state, logs: __fleet.store.list('maintenance_logs').filter(l => /OFFLINE/.test(l.work_done)) })));
  ok(b.phase === 'offline' && b.pending === 1 && b.text === 'Offline · 1 change waiting to upload', 'offline add: indicator says "' + b.text + '"');
  ok(await E.p.evaluate(() => [...document.querySelectorAll('tr[data-log]')].some(tr => tr.textContent.includes('OFFLINE TEST') && tr.textContent.includes('not synced yet'))), 'offline entry shows in history with "not synced yet"');
  ok(await E.p.evaluate(() => [...document.querySelectorAll('td')].some(td => td.textContent.includes('613,500 km'))), 'schedule / odometer updated on the device right away');
  ok((await q("select count(*)::int n from maintenance_logs where work_done like 'OFFLINE TEST%'"))[0].n === 0, 'server does not have the entry yet');
  await shot(E.p, '05-employee-offline-entry-mobile', true);
  // reload with no network at all (app server down too) -> served by the service worker, data from IndexedDB
  await E.p.reload(); await E.p.waitForSelector('form[data-form=log]');
  b = await bar(E.p);
  ok(b.pending === 1 && await E.p.evaluate(() => document.body.textContent.includes('OFFLINE TEST')), 'after reload with no connection: app opens from service worker, entry still there, still 1 waiting');
  // a brand-new tab, still offline
  const E2 = await E.c.newPage(); E2.on('pageerror', e => errors.push(e.message));
  await E2.goto(APP); await E2.waitForSelector('.big-actions');
  ok(await E2.evaluate(() => __fleet.user && __fleet.user.email === 'driver@anarchy.test' && __fleet.store.pendingCount() === 1), 'new tab offline: still signed in from the cached session, outbox intact');
  await shot(E2, '06-employee-offline-reopened-mobile'); await E2.close();
  // service back
  await ctl('up'); await ctl('appup'); await E.c.setOffline(false);
  await synced(E.p);
  b = await bar(E.p);
  ok(/^Synced at \d\d:\d\d$/.test(b.text) && b.pending === 0, 'back online: synced automatically ("' + b.text + '")');
  const lg = await q("select l.*, p.email from maintenance_logs l join profiles p on p.id=l.created_by where work_done like 'OFFLINE TEST%'");
  ok(lg.length === 1 && lg[0].email === 'driver@anarchy.test', 'entry is on the server, created by the employee');
  ok(!(await q('select 1 from maintenance_log_costs where id=$1', [lg[0].id])).length, 'employee-created log has no cost row');
  const oil2 = (await q('select last_done_km, last_done_date::text d from maintenance_schedules where id=$1', [oil.id]))[0], u2 = (await q('select odometer from units where id=$1', [ex101.id]))[0];
  ok(oil2.last_done_km === 613500 && u2.odometer === 613500, 'server moved the Oil change "last done" and the unit odometer (employee has no direct edit rights)');
  await E.p.reload(); await E.p.waitForSelector('form[data-form=log]');
  ok(!(await E.p.evaluate(() => document.body.textContent.includes('not synced yet'))), 'no "not synced yet" tags after sync');
  await shot(E.p, '07-employee-synced-mobile', true);

  // admin sees it
  await syncNow(A.p); await A.p.goto(APP + '#/unit/' + ex101.id); await A.p.waitForSelector('form[data-form=log]');
  ok((await A.p.content()).includes('OFFLINE TEST') && (await A.p.content()).includes('Dan Driver'), "admin's device shows the employee's entry after sync");

  // API unreachable while the phone thinks it is online
  await ctl('down');
  await E.p.goto(APP + '#/unit/' + ex101.id); await E.p.waitForSelector('form[data-form=log]');
  await E.p.selectOption('form[data-form=log] [name=entry_type]', 'note'); await E.p.fill('form[data-form=log] [name=work_done]', 'NOTE TEST: left mirror cracked');
  await E.p.click('form[data-form=log] button'); await E.p.waitForSelector('text=Entry saved');
  await E.p.evaluate(() => __fleet.store.sync());
  b = await bar(E.p); ok(b.phase === 'offline' && b.pending === 1, 'server unreachable: change kept, indicator "' + b.text + '"');
  await ctl('up'); await E.p.click('[data-act=sync-now]'); await synced(E.p);
  ok((await q("select entry_type from maintenance_logs where work_done like 'NOTE TEST%'"))[0].entry_type === 'note', 'Sync now uploads it once the server is reachable (employee note)');

  // employee cannot change units even by tampering
  await E.p.evaluate(id => { const u = __fleet.store.get('units', id); return __fleet.store.save('units', Object.assign({}, u, { notes: 'HACKED BY EMPLOYEE' })); }, ex101.id);
  await E.p.evaluate(() => __fleet.store.sync()); await until(E.p, () => __fleet.store.pendingCount() === 0, null, 10000, 'outbox drained');
  const hacked = (await q('select notes from units where id=$1', [ex101.id]))[0].notes;
  ok(!/HACKED/.test(hacked) && await E.p.evaluate(id => !/HACKED/.test(__fleet.store.get('units', id).notes) && __fleet.store.rejected().length === 1, ex101.id), 'tampered employee unit edit refused by RLS, listed as "not accepted", local copy restored');
  await E.p.goto(APP + '#/sync'); await shot(E.p, '08-employee-sync-page-rejected-mobile', true);

  // ---------- admin adds a truck offline ----------
  await A.c.setOffline(true);
  await A.p.goto(APP + '#/units/new'); await A.p.waitForSelector('form[data-form=unit]');
  await A.p.fill('[name=unit_number]', 'T-500'); await A.p.fill('[name=year]', '2024'); await A.p.fill('[name=make]', 'Western Star'); await A.p.fill('[name=model]', '49X');
  await A.p.fill('[name=vin]', '5KJJBWD10RL000500'); await A.p.fill('[name=plate]', 'abc1234'); await A.p.fill('[name=odometer]', '15000');
  await A.p.fill('[name=insurance_expiry]', '2027-03-31'); await A.p.fill('[name=insurance_policy]', 'POL-500'); await A.p.fill('[name=insurer]', 'Alberta Motor Ins');
  await A.p.fill('[name=registration_expiry]', '2027-01-31'); await A.p.fill('[name=cvip_inspection_date]', '2026-11-15');
  await A.p.selectOption('[name=driver_id]', { label: 'Dan Driver' });
  await A.p.click('form[data-form=unit] button');
  await A.p.waitForSelector('text=it will upload when you have service');
  ok((await bar(A.p)).pending === 1 && (await q("select 1 from units where unit_number='T-500'")).length === 0, 'admin offline: new truck saved locally, 1 waiting, not on server yet');
  await A.p.reload(); await A.p.waitForSelector('h1');
  ok((await A.p.content()).includes('T-500'), 'admin offline reload: truck still there');
  await A.c.setOffline(false); await synced(A.p);
  const t500 = (await q("select u.*, p.email from units u left join profiles p on p.id=u.driver_id where unit_number='T-500'"))[0];
  ok(t500 && t500.cvip_expiry.toISOString().slice(0, 10) === '2027-11-15' && t500.plate === 'ABC1234' && t500.email === 'driver@anarchy.test', 'truck uploaded with client UUID, CVIP expiry = inspection + 1 year, driver assigned');
  await syncNow(E.p); await E.p.goto(APP + '#/units?mine=1'); await E.p.waitForSelector('h1');
  ok((await E.p.content()).includes('T-500'), 'employee sees the new truck under "Assigned to me"');

  // ---------- conflict: last write wins ----------
  const A2 = await mk(); await A2.p.goto(APP); await A2.p.waitForSelector('form[data-form=login]');
  await login(A2.p, 'owner@anarchy.test', 'OwnerPass1!'); await A2.p.waitForSelector('text=Reminders'); await synced(A2.p);
  const ex102 = (await q("select id from units where unit_number='EX-102'"))[0].id;
  await A2.c.setOffline(true);
  await A2.p.goto(APP + '#/unit/' + ex102 + '/edit'); await A2.p.waitForSelector('form[data-form=unit]');
  await A2.p.fill('[name=notes]', 'OLDER offline edit (device 2)'); await A2.p.click('form[data-form=unit] button'); await A2.p.waitForSelector('text=it will upload when you have service');
  await wait(1200);
  await A.p.goto(APP + '#/unit/' + ex102 + '/edit'); await A.p.waitForSelector('form[data-form=unit]');
  await A.p.fill('[name=notes]', 'NEWER edit (device 1)'); await A.p.click('form[data-form=unit] button'); await A.p.waitForSelector('text=Unit saved'); await synced(A.p);
  await A2.c.setOffline(false); await synced(A2.p);
  const notes = (await q('select notes from units where id=$1', [ex102]))[0].notes;
  ok(notes === 'NEWER edit (device 1)' && await A2.p.evaluate(id => __fleet.store.get('units', id).notes, ex102) === 'NEWER edit (device 1)', 'last-write-wins: the later edit is kept on the server and the late-syncing device adopts it');
  await A2.c.close();

  // ---------- soft delete ----------
  const t202 = (await q("select id from units where unit_number='EX-T202'"))[0].id;
  await A.p.goto(APP + '#/unit/' + t202 + '/edit'); await A.p.waitForSelector('[data-act=delete-unit]'); await A.p.click('[data-act=delete-unit]');
  await A.p.waitForSelector('text=Unit deleted'); await synced(A.p);
  const del = (await q('select u.deleted, (select bool_and(deleted) from maintenance_schedules where unit_id=u.id) s from units u where id=$1', [t202]))[0];
  ok(del.deleted && del.s, 'delete is a soft delete (deleted = true) and cascades to schedules');
  await syncNow(E.p); ok(await E.p.evaluate(id => !__fleet.store.get('units', id), t202), "deleted unit disappears from the employee's phone");

  // ---------- branding settings sync ----------
  await A.p.goto(APP + '#/settings'); await A.p.setInputFiles('#logo-file', path.join(__dirname, '..', 'img', 'icon-192.png'));
  await A.p.waitForSelector('text=Logo updated'); await A.p.fill('[name=window_1_days]', '45'); await A.p.click('form[data-form=settings] button'); await A.p.waitForSelector('text=Settings saved'); await synced(A.p);
  ok((await q("select logo like 'data:image/png%' l, window_1_days w from settings"))[0].w === 45, 'logo (data URL) and reminder window saved to the shared settings row');
  await syncNow(E.p); await E.p.goto(APP + '#/dashboard'); await E.p.waitForSelector('text=Reminders');
  ok(await E.p.evaluate(() => document.querySelector('header img.logo').src.startsWith('data:image/png') && document.body.textContent.includes('Due ≤ 45 days')), "employee's phone picks up the new logo and 45-day window");
  await A.p.goto(APP + '#/settings'); await A.p.click('[data-act=default-logo]'); await A.p.waitForSelector('text=Built-in logo restored');
  await A.p.fill('[name=window_1_days]', '30'); await A.p.click('form[data-form=settings] button'); await A.p.waitForSelector('text=Settings saved'); await synced(A.p);
  ok((await q('select logo, window_1_days from settings'))[0].logo === '', 'built-in logo restored');

  // ---------- pending sign-up, approval, pre-approved sign-up ----------
  const P = await mk({ viewport: { width: 390, height: 844 } });
  await P.p.goto(APP + '#/signup'); await P.p.waitForSelector('form[data-form=signup]');
  await P.p.fill('[name=name]', 'Random Person'); await P.p.fill('[name=email]', 'random@gmail.test'); await P.p.fill('[name=password]', 'Random123!'); await P.p.click('form[data-form=signup] button');
  await P.p.waitForSelector('text=Waiting for approval');
  ok(await P.p.evaluate(() => !__fleet.user && __fleet.store.list('units').length === 0), 'un-invited sign-up waits for approval and gets no data');
  await shot(P.p, '09-pending-approval-mobile');
  await syncNow(A.p); await A.p.goto(APP + '#/users'); await A.p.waitForSelector('[data-act=approve]'); await A.p.click('[data-act=approve]'); await A.p.waitForSelector('text=Approved Random Person');
  await P.p.click('[data-act=recheck]'); await P.p.waitForSelector('.big-actions'); await synced(P.p);
  ok(await P.p.evaluate(() => __fleet.user.role === 'employee' && __fleet.store.list('units').length === 5), 'after admin approval the user gets in as employee and sees the fleet');
  await P.c.close();
  const P2 = await mk(); await P2.p.goto(APP + '#/signup'); await P2.p.waitForSelector('form[data-form=signup]');
  await P2.p.fill('[name=name]', 'x'); await P2.p.fill('[name=email]', 'pat@anarchy.test'); await P2.p.fill('[name=password]', 'PatPass123!'); await P2.p.click('form[data-form=signup] button');
  await P2.p.waitForSelector('.big-actions');
  ok((await q("select full_name, active from profiles where email='pat@anarchy.test'"))[0].full_name === 'Pat Pending', 'pre-approved email signs up and is active immediately (name from invite)');
  await P2.c.close();

  // ---------- promote an employee to admin ----------
  const dan = (await q("select id from profiles where email='driver@anarchy.test'"))[0].id;
  await A.p.goto(APP + '#/user/' + dan); await A.p.selectOption('[name=role]', 'admin'); await A.p.click('form[data-form=user-edit] button'); await A.p.waitForSelector('text=User saved', { timeout: 5000 });
  await syncNow(E.p); await E.p.goto(APP + '#/'); await E.p.waitForSelector('text=Reminders');
  ok(await E.p.evaluate(() => __fleet.user.role === 'admin' && !!document.querySelector('nav a[href="#/settings"]')), "promotion reaches the driver's phone on next sync");
  await A.p.goto(APP + '#/user/' + dan); await A.p.selectOption('[name=role]', 'employee'); await A.p.click('form[data-form=user-edit] button'); await A.p.waitForSelector('text=User saved');
  await syncNow(E.p); ok(await E.p.evaluate(() => __fleet.user.role === 'employee'), 'demotion back to employee also syncs');

  // =====================================================================
  // ---------- driver portal + pre-trip inspection (offline, major defect + photo) ----------
  // =====================================================================
  const trailer = (await q("select id, unit_number from units where type='trailer' and not deleted and status='active' order by unit_number limit 1"))[0];
  await syncNow(E.p); await E.p.goto(APP + '#/'); await E.p.waitForSelector('.big-actions');
  ok(await E.p.evaluate(num => document.getElementById('tile-my-units').textContent.includes(num) && !!document.querySelector('a[href="#/pretrip?kind=pre_trip"]') && !!document.querySelector('a[href="#/pretrip?kind=post_trip"]'), t500.unit_number),
    'driver Home: "My units" tile shows the assigned truck, Pre-trip / Post-trip tiles');
  await shot(E.p, 'pt-01-driver-portal-mobile', true);
  // no connection at all
  await E.c.setOffline(true); await ctl('down'); await ctl('appdown');
  await E.p.click('#tile-pretrip'); await E.p.waitForSelector('#pt-form');
  ok(await E.p.evaluate(id => document.querySelector('[name=unit_id]').value === id && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(document.querySelector('[name=inspected_at]').value), t500.id), 'pre-trip form: assigned truck pre-selected, date/time auto-filled');
  ok(await E.p.evaluate(() => document.querySelectorAll('.pt-item').length === 23 && document.body.textContent.includes('Schedule 1 of NSC Standard 13') && document.body.textContent.includes('major defect must not be driven')), '23 Schedule 1 sections with the Schedule 1 / do-not-drive note');
  await E.p.selectOption('[name=trailer1]', trailer.id);
  await E.p.fill('[name=odometer]', '15240'); await E.p.fill('[name=location]', 'Nisku yard');
  ok(await E.p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && innerWidth === 390), 'pre-trip form fits a 390px phone screen (no sideways scrolling)');
  await E.p.click('#pt-form button.big'); await E.p.waitForSelector('#pt-errors');
  ok(await E.p.evaluate(() => /Answer every item/.test(document.getElementById('pt-errors').textContent) && /Sign with your finger/.test(document.getElementById('pt-errors').textContent)), 'incomplete inspection is refused with a list of what is missing');
  await E.p.click('[data-act=all-ok]');
  ok(await E.p.evaluate(() => document.getElementById('pt-progress').textContent === '23/23 answered · 0/23 checked'), '"Mark all OK" answers every item but does not tick "I checked this"');
  await E.p.click('#it-tires .seg-major');
  await E.p.fill('[name=note_tires]', 'Right rear outer drive tire flat');
  await E.p.setInputFiles('[data-photo=tires]', __dirname + '/fixtures/defect-photo.jpg');
  await E.p.waitForSelector('#ph-tires img.thumb');
  const photo = await E.p.evaluate(() => { const i = document.querySelector('#ph-tires img.thumb'); return { w: i.naturalWidth, h: i.naturalHeight, kb: +i.dataset.kb }; });
  ok(photo.w === 1280 && photo.h === 853 && photo.kb < 300, 'defect photo compressed on the phone to ' + photo.w + 'x' + photo.h + ' JPEG (' + photo.kb + ' KB, from a 2400x1600 original)');
  await E.p.click('#it-lamps .seg-minor'); await E.p.selectOption('[name=unit_lamps]', trailer.id); await E.p.fill('[name=note_lamps]', 'Left marker lamp out');
  ok(await E.p.evaluate(() => document.querySelector('[name=cf_tires]').checked && document.getElementById('it-tires').classList.contains('is-major') && !document.querySelector('#it-tires .defect-box').hidden), 'choosing MAJOR highlights the item, opens the defect box and ticks its confirm box');
  await E.p.evaluate(() => document.querySelectorAll('#pt-form [data-confirm]').forEach(c => { if (!c.checked) c.click(); }));
  await E.p.locator('#sig').scrollIntoViewIfNeeded(); const box = await (await E.p.$('#sig')).boundingBox();
  await E.p.mouse.move(box.x + 20, box.y + 100); await E.p.mouse.down();
  for (let k = 1; k <= 12; k++) await E.p.mouse.move(box.x + 20 + k * 18, box.y + 100 - Math.sin(k / 2) * 40);
  await E.p.mouse.up();
  await E.p.check('[name=certify]');
  ok(await E.p.evaluate(() => document.getElementById('pt-progress').textContent === '23/23 answered · 23/23 checked'), 'every section confirmed, signature drawn, certification ticked');
  await shot(E.p, 'pt-02-pretrip-form-mobile', true);
  await E.p.click('#pt-form button.big');
  await E.p.waitForSelector('text=MAJOR DEFECT: do not drive', { timeout: 8000 }).catch(async e => { console.log('DEBUGSUB', await E.p.evaluate(() => location.hash + ' | ' + ((document.getElementById('pt-errors') || {}).textContent || '') + ' | ' + document.querySelector('main').textContent.slice(0, 300)), errors); throw e; });
  const insId = await E.p.evaluate(() => location.hash.split('/')[2]);
  const local = await E.p.evaluate(id => ({ i: __fleet.store.get('inspections', id), d: __fleet.store.list('defects').filter(d => d.inspection_id === id), files: __fleet.store.pendingFiles(), pend: __fleet.store.pendingCount() }), insId);
  ok(local.i && local.i.result === 'major' && local.i.certified && local.d.length === 2 && local.files.length === 2 && local.files.includes(insId + '/tires-1.jpg') && local.files.includes(insId + '/signature.png'),
    'offline submit: inspection (result major), 2 defects, photo + signature kept on the phone (' + local.pend + ' waiting)');
  ok((await q('select count(*)::int n from inspections'))[0].n === 0, 'server has nothing yet');
  ok(await E.p.evaluate(() => !!document.querySelector('img.thumb[data-file]') && [...document.querySelectorAll('img.thumb[data-file]')].every(i => i.naturalWidth > 0)), 'the defect photo shows from the phone\'s own copy while offline');
  await shot(E.p, 'pt-03-inspection-saved-offline-mobile', true);
  await E.p.goto(APP + '#/'); await E.p.waitForSelector('.big-actions');
  ok(await E.p.evaluate(num => { const t = document.getElementById('tile-dnd'); return +t.querySelector('b').textContent >= 1 && t.textContent.includes(num); }, t500.unit_number), 'Home shows "do not drive" on the truck right away (offline)');
  // reopen the app with no connection
  const E3 = await E.c.newPage(); E3.on('pageerror', e => errors.push(e.message));
  await E3.goto(APP); await E3.waitForSelector('.big-actions');
  ok(await E3.evaluate(([id, num]) => __fleet.store.get('inspections', id) && __fleet.store.pendingFiles().length === 2 && +document.querySelector('#tile-dnd b').textContent >= 1 && document.getElementById('tile-dnd').textContent.includes(num), [insId, t500.unit_number]),
    'app reopened offline: inspection, defects and photo still there; do-not-drive tile flags the truck');
  await shot(E3, 'pt-04-reopened-offline-mobile', true); await E3.close();
  // service back -> upload
  await ctl('up'); await ctl('appup'); await E.c.setOffline(false); await synced(E.p);
  const si = (await q('select i.*, p.email from inspections i join profiles p on p.id = i.driver_id where i.id=$1', [insId]))[0];
  ok(si && si.result === 'major' && si.certified && si.email === 'driver@anarchy.test' && si.odometer === 15240 && si.trailer_ids[0] === trailer.id && si.items.length === 23 && si.signature_path === insId + '/signature.png', 'sync uploaded the inspection (driver, truck + trailer, 23 items, signature path)');
  const sd = await q('select severity, unit_id, item_key, note, photo_paths, status from defects where inspection_id=$1 order by severity', [insId]);
  ok(sd.length === 2 && sd[0].severity === 'major' && sd[0].unit_id === t500.id && sd[0].photo_paths[0] === insId + '/tires-1.jpg' && sd[1].severity === 'minor' && sd[1].unit_id === trailer.id, 'sync uploaded 2 open defects (major on the truck with its photo, minor on the trailer)');
  const so = await q("select name, owner::text, metadata from storage.objects where bucket_id='inspection-photos' order by name");
  const jpg = fs.readFileSync('/tmp/fake-storage/inspection-photos/' + insId + '/tires-1.jpg');
  ok(so.length === 2 && so.every(o => o.owner === si.driver_id) && jpg[0] === 0xff && jpg[1] === 0xd8 && jpg.length === so.find(o => /tires/.test(o.name)).metadata.size, 'photo and signature uploaded to the private "inspection-photos" bucket (' + Math.round(jpg.length / 1024) + ' KB JPEG)');
  ok((await q('select odometer from units where id=$1', [t500.id]))[0].odometer === 15240, 'truck odometer raised on the server from the inspection');
  ok(await E.p.evaluate(() => __fleet.store.pendingFiles().length === 0 && __fleet.store.pendingCount() === 0), 'phone outbox empty after sync');
  // RLS: driver cannot change a submitted inspection
  const rej0 = await E.p.evaluate(() => __fleet.store.rejected().length);
  await E.p.evaluate(id => { const i = __fleet.store.get('inspections', id); return __fleet.store.save('inspections', Object.assign({}, i, { result: 'ok', odometer: 1 }), 'upsert'); }, insId);
  await E.p.evaluate(() => __fleet.store.sync()); await until(E.p, () => __fleet.store.pendingCount() === 0, null, 10000, 'outbox drained');
  const direct = await E.p.evaluate(id => __fleet.client.from('inspections').update({ result: 'ok' }).eq('id', id).select().then(r => ({ n: (r.data || []).length, err: r.error && r.error.code })), insId);
  const after = (await q('select result, odometer from inspections where id=$1', [insId]))[0];
  ok(after.result === 'major' && after.odometer === 15240 && direct.n === 0 && await E.p.evaluate(([id, n]) => __fleet.store.get('inspections', id).result === 'major' && __fleet.store.rejected().length === n + 1, [insId, rej0]),
    'RLS refuses a driver editing a submitted inspection (sync push rejected and listed, direct API update changes 0 rows, local copy restored)');
  // admin: do not drive
  await syncNow(A.p); await A.p.goto(APP + '#/'); await A.p.waitForSelector('#tile-dnd');
  const dash = await A.p.evaluate(() => ({ dnd: +document.querySelector('#tile-dnd b').textContent, defs: +document.querySelector('#tile-defects b').textContent, list: document.getElementById('tile-dnd').textContent, np: (document.getElementById('no-pretrip') || {}).textContent || '' }));
  ok(dash.dnd === 1 && dash.defs === 2 && dash.list.includes('T-500'), 'admin dashboard: red "Do not drive" for T-500, tiles show 1 do-not-drive / 2 open defects');
  ok(dash.np && !dash.np.includes('T-500') && !dash.np.includes(trailer.unit_number) && dash.np.includes('picked today'), '"No pre-trip today": the pre-trip made T-500 + trailer the driver\'s equipment and they are done for today');
  await A.p.click('#tile-dnd'); await A.p.waitForSelector('h1');
  ok(await A.p.evaluate(() => /dnd=1/.test(location.hash) && /T-500/.test(document.querySelector('main').textContent) && !!document.querySelector('.b-dnd')), 'do-not-drive tile opens Units filtered to do-not-drive (T-500)');
  await A.p.goBack(); await A.p.waitForSelector('#tile-dnd');
  await shot(A.p, 'pt-05-admin-dashboard-do-not-drive', true);
  await A.p.goto(APP + '#/units'); ok(await A.p.evaluate(() => [...document.querySelectorAll('tr')].some(tr => tr.textContent.includes('T-500') && tr.querySelector('.b-dnd'))), 'units list flags T-500 DO NOT DRIVE');
  await A.p.goto(APP + '#/inspections'); await A.p.waitForSelector('form[data-form=insp-filter]');
  await A.p.check('form[data-form=insp-filter] [name=defects]'); await A.p.click('form[data-form=insp-filter] button');
  await A.p.waitForFunction(() => /defects=1/.test(location.hash));
  ok(await A.p.evaluate(() => document.querySelectorAll('tbody a[href^="#/inspection/"]').length === 1), 'admin Inspections page: defects-only filter shows the inspection');
  await shot(A.p, 'pt-06-admin-inspections', true);
  const [dl3] = await Promise.all([A.p.waitForEvent('download'), A.p.click('[data-act=csv-inspections]')]);
  const icsv = fs.readFileSync(await dl3.path(), 'utf8');
  ok(icsv.includes('T-500') && icsv.includes('Tires (major: Right rear outer drive tire flat)') && icsv.includes('Dan Driver'), 'inspections CSV export');
  await A.p.goto(APP + '#/inspection/' + insId);
  await until(A.p, () => [...document.querySelectorAll('img[data-file]')].length > 0 && [...document.querySelectorAll('img[data-file]')].every(i => i.naturalWidth > 0), null, 10000, 'photo from storage');
  ok(true, 'admin device shows the defect photo downloaded from private storage');
  await shot(A.p, 'pt-07-admin-inspection-detail', true);
  // printable view
  await A.p.goto(APP + '#/inspection/' + insId + '/print'); await A.p.waitForSelector('.print-page');
  await until(A.p, () => [...document.querySelectorAll('img[data-file]')].every(i => i.naturalWidth > 0), null, 10000, 'print images');
  const pr = await A.p.evaluate(() => document.querySelector('.print-page').textContent);
  ok(pr.includes('MAJOR DEFECT — DO NOT DRIVE') && pr.includes('Schedule 1 of NSC Standard 13') && pr.includes('Right rear outer drive tire flat') && pr.includes('Dan Driver') && pr.includes('I certify'), 'printable report has result, items, defects, certification and signature');
  await A.p.emulateMedia({ media: 'print' });
  ok(await A.p.evaluate(() => [...document.querySelectorAll('.topbar, #nav, .syncbar')].every(e => getComputedStyle(e).display === 'none') && document.querySelectorAll('.no-print').length > 0 && [...document.querySelectorAll('.no-print')].every(e => getComputedStyle(e).display === 'none')), 'print layout hides the app header and buttons');
  await shot(A.p, 'pt-08-printable-inspection', true);
  await A.p.pdf({ path: SHOTS + '/pt-08-printable-inspection.pdf', format: 'Letter', printBackground: true });
  await A.p.emulateMedia({ media: 'screen' });
  ok(fs.statSync(SHOTS + '/pt-08-printable-inspection.pdf').size > 10000, 'print to PDF works');
  // admin: repair note on the (otherwise locked) inspection
  await A.p.goto(APP + '#/inspection/' + insId); await A.p.fill('form[data-form=insp-note] [name=repair_note]', 'Tire replaced at Kal Tire Nisku');
  await A.p.click('form[data-form=insp-note] button'); await A.p.waitForSelector('text=Repair note saved'); await synced(A.p);
  const locked = (await q('select repair_note, result, odometer from inspections where id=$1', [insId]))[0];
  ok(locked.repair_note === 'Tire replaced at Kal Tire Nisku' && locked.result === 'major' && locked.odometer === 15240, 'admin can add a repair note; the inspection itself stays unchanged');
  // admin: mark the major defect repaired
  const majorId = (await q("select id from defects where inspection_id=$1 and severity='major'", [insId]))[0].id;
  await A.p.goto(APP + '#/defect/' + majorId); await A.p.waitForSelector('form[data-form=defect-repair]');
  await A.p.fill('[name=repair_cost]', '612.40'); await A.p.fill('[name=shop]', 'Kal Tire Nisku'); await A.p.fill('[name=repair_note]', 'Replaced right rear outer drive tire');
  await shot(A.p, 'pt-09-admin-repair-defect');
  await A.p.click('form[data-form=defect-repair] button'); await A.p.waitForSelector('text=Defect marked repaired'); await synced(A.p);
  const rd = (await q('select d.status, rc.cost as repair_cost, d.repaired_by, l.work_done, c.cost from defects d left join defect_repair_costs rc on rc.id = d.id left join maintenance_logs l on l.id = d.log_id left join maintenance_log_costs c on c.id = l.id where d.id=$1', [majorId]))[0];
  ok(rd.status === 'repaired' && Number(rd.repair_cost) === 612.4 && /Defect repaired — Tires/.test(rd.work_done) && Number(rd.cost) === 612.4, 'defect marked repaired with cost and a maintenance-log entry');
  await A.p.goto(APP + '#/'); await A.p.waitForSelector('#tile-dnd');
  ok(await A.p.evaluate(() => +document.querySelector('#tile-dnd b').textContent === 0 && +document.querySelector('#tile-defects b').textContent === 1), '"Do not drive" cleared on the admin dashboard (1 minor defect still open)');
  await shot(A.p, 'pt-10-admin-dashboard-after-repair', true);
  await syncNow(E.p); await E.p.goto(APP + '#/'); await E.p.waitForSelector('.big-actions');
  ok(await E.p.evaluate(() => +document.querySelector('#tile-dnd b').textContent === 0 && /None of your units are flagged/.test(document.getElementById('tile-dnd').textContent)), 'flag cleared on the driver\'s phone too');
  await shot(E.p, 'pt-11-driver-portal-after-repair-mobile', true);
  // admin setting: hide "No pre-trip today"
  await A.p.goto(APP + '#/settings'); await A.p.uncheck('[name=show_no_pretrip]'); await A.p.click('form[data-form=settings] button'); await A.p.waitForSelector('text=Settings saved'); await synced(A.p);
  await A.p.goto(APP + '#/'); await A.p.waitForSelector('#tile-dnd');
  ok(!(await A.p.$('#no-pretrip')) && (await q('select hide_no_pretrip from settings'))[0].hide_no_pretrip === true, 'admin can hide the "No pre-trip today" list');
  await A.p.goto(APP + '#/settings'); await A.p.check('[name=show_no_pretrip]'); await A.p.click('form[data-form=settings] button'); await A.p.waitForSelector('text=Settings saved'); await synced(A.p);

  // =====================================================================
  // ---------- driver equipment: pick truck + trailers (offline), sync, prefill, admin view, conflicts, RLS ----------
  // =====================================================================
  const u = async n => (await q('select id from units where unit_number=$1', [n]))[0].id;
  const ex102id = await u('EX-102'), ex101id = await u('EX-101'), t201 = await u('EX-T201');
  const danId = (await q("select id from profiles where email='driver@anarchy.test'"))[0].id, patId = (await q("select id from profiles where email='pat@anarchy.test'"))[0].id;
  await q("insert into defects(id, unit_id, item_key, item_label, severity, note, status, reported_by) values (gen_random_uuid(), $1, 'air_brakes', 'Air brake system', 'major', 'Air loss rate over the limit', 'open', $2)", [ex102id, danId]);
  await syncNow(E.p); await E.p.goto(APP + '#/'); await E.p.waitForSelector('#tile-equip');
  ok(await E.p.evaluate(() => /My equipment today/.test(document.getElementById('tile-equip').textContent)), '"My equipment today" tile on the driver Home');
  await E.p.click('#tile-equip'); await E.p.waitForSelector('#eq-form');
  ok(await E.p.evaluate(() => /My equipment today/.test(document.getElementById('eq-card').textContent)), 'equipment tile opens the truck/trailer picker');
  await E.c.setOffline(true); await ctl('down'); await ctl('appdown');
  // DO NOT DRIVE warning when picking a unit with an open major defect
  await E.p.fill('[data-for=eq_truck]', 'EX-102');
  ok(await E.p.evaluate(id => document.querySelector('[name=eq_truck]').value === id && /DO NOT DRIVE/.test(document.getElementById('eq-warn').textContent) && !!document.querySelector('[name=eq_ack]'), ex102id), 'searching "EX-102" picks it and shows DO NOT DRIVE with a confirm box');
  await E.p.click('#eq-form .eq-save');
  ok(await E.p.evaluate(() => !document.getElementById('eq-err').hidden && /MAJOR defect/.test(document.getElementById('eq-err').textContent)), 'saving a DO NOT DRIVE unit without confirming is blocked');
  await E.p.locator('#eq-card').screenshot({ path: SHOTS + '/eq-02-do-not-drive-warning-mobile.png' });
  // pick EX-101 + EX-T201 offline
  await E.p.fill('[data-for=eq_truck]', 'EX-101'); await E.p.fill('[data-for=eq_trailer1]', 'T201');
  ok(await E.p.evaluate(([a, b]) => document.querySelector('[name=eq_truck]').value === a && document.querySelector('[name=eq_trailer1]').value === b && !document.querySelector('[name=eq_ack]') && document.querySelectorAll('#eq-warn .eq-exp').length > 0, [ex101id, t201]),
    'searchable lists pick truck EX-101 + trailer EX-T201; expiry warnings shown for the picked units');
  await E.p.click('#eq-form .eq-save'); await E.p.waitForSelector('text=Equipment saved');
  const le = await E.p.evaluate(id => ({ e: __fleet.store.get('driver_equipment', id), ob: !!__fleet.store.outbox['driver_equipment:' + id], now: document.getElementById('eq-now').textContent }), danId);
  ok(le.e.truck_id === ex101id && le.e.trailer_ids[0] === t201 && le.ob && /EX-101 \+ EX-T201/.test(le.now) && (await q('select truck_id from driver_equipment where id=$1', [danId]))[0].truck_id !== ex101id,
    'offline: selection saved on the phone (waiting to upload); server not updated yet');
  await shot(E.p, 'eq-01-equipment-picked-offline-mobile', true);
  const E4 = await E.c.newPage(); E4.on('pageerror', e => errors.push(e.message));
  await E4.goto(APP + '#/equipment'); await E4.waitForSelector('#eq-now');
  ok(/EX-101 \+ EX-T201/.test(await E4.textContent('#eq-now')), 'app reopened offline: selection still there'); await E4.close();
  await ctl('up'); await ctl('appup'); await E.c.setOffline(false); await synced(E.p);
  const se = (await q('select driver_id::text d, truck_id::text t, trailer_ids::text[] tr, selected_at::date = current_date today from driver_equipment where id=$1', [danId]))[0];
  ok(se.d === danId && se.t === ex101id && se.tr.length === 1 && se.tr[0] === t201 && se.today, 'back online: selection synced to the server (driver, truck, trailer, time)');
  // admin: current equipment + "No pre-trip today" based on picked units
  await syncNow(A.p); await A.p.goto(APP + '#/equipment'); await A.p.waitForSelector('#current-equipment');
  const ad = await A.p.evaluate(() => ({ ce: document.getElementById('current-equipment').textContent }));
  ok(/Dan Driver/.test(ad.ce) && /EX-101/.test(ad.ce) && /EX-T201/.test(ad.ce) && /today \d\d:\d\d/.test(ad.ce), 'admin Current equipment: Dan Driver on EX-101 + EX-T201, selected today with time');
  await A.p.goto(APP + '#/'); await A.p.waitForSelector('#no-pretrip');
  ok(await A.p.evaluate(() => { const t = document.getElementById('no-pretrip').textContent; return t.includes('EX-101') && !t.includes('EX-102') && t.includes('Units drivers picked today'); }), '"No pre-trip today" now lists units drivers picked today (EX-101), not every active unit');
  // pre-trip prefilled from today's selection; changing it in the form updates the selection
  await E.p.goto(APP + '#/pretrip?kind=pre_trip'); await E.p.waitForSelector('#pt-form');
  ok(await E.p.evaluate(([a, b]) => document.querySelector('[name=unit_id]').value === a && document.querySelector('[name=trailer1]').value === b && !!document.getElementById('pt-eq-note'), [ex101id, t201]), 'pre-trip form prefilled with today\'s truck and trailer');
  await shot(E.p, 'eq-03-pretrip-prefilled-mobile');
  await E.p.selectOption('[name=unit_id]', t500.id); await E.p.fill('[name=odometer]', '15300');
  await E.p.click('[data-act=all-ok]'); await E.p.evaluate(() => document.querySelectorAll('#pt-form [data-confirm]').forEach(c => { if (!c.checked) c.click(); }));
  await E.p.locator('#sig').scrollIntoViewIfNeeded(); const sb2 = await (await E.p.$('#sig')).boundingBox();
  await E.p.mouse.move(sb2.x + 20, sb2.y + 80); await E.p.mouse.down(); for (let k = 1; k <= 10; k++) await E.p.mouse.move(sb2.x + 20 + k * 20, sb2.y + 80 - Math.cos(k / 2) * 30); await E.p.mouse.up();
  await E.p.check('[name=certify]'); await E.p.click('#pt-form button.big'); await E.p.waitForSelector('text=Inspection saved'); await synced(E.p);
  const se2 = (await q('select truck_id::text t, trailer_ids::text[] tr from driver_equipment where id=$1', [danId]))[0];
  ok(se2.t === t500.id && se2.tr[0] === t201, 'changing the truck in the pre-trip form updated the selection (now T-500 + EX-T201, synced)');
  // second driver picks the same truck -> allowed, warned
  const P3 = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await P3.p.goto(APP); await login(P3.p, 'pat@anarchy.test', 'PatPass123!'); await P3.p.waitForSelector('.big-actions'); await synced(P3.p);
  await P3.p.goto(APP + '#/equipment'); await P3.p.waitForSelector('#eq-form');
  await P3.p.fill('[data-for=eq_truck]', 'T-500');
  ok(/also selected by Dan Driver/.test(await P3.p.textContent('#eq-warn')), 'second driver picking T-500 sees "also selected by Dan Driver" before saving');
  await P3.p.click('#eq-form .eq-save'); await P3.p.waitForSelector('text=Equipment saved'); await synced(P3.p);
  ok((await q('select truck_id::text t from driver_equipment where id=$1', [patId]))[0].t === t500.id && /also selected by Dan Driver/.test(await P3.p.textContent('#eq-warn')), 'same truck allowed for two drivers (saved), warning stays');
  await shot(P3.p, 'eq-04-also-selected-warning-mobile', true);
  await syncNow(E.p); await E.p.goto(APP + '#/equipment'); await E.p.waitForSelector('#eq-warn');
  ok(/also selected by Pat Pending/.test(await E.p.textContent('#eq-warn')), 'after sync the first driver sees "also selected by Pat Pending"');
  // admin view
  await syncNow(A.p); await A.p.goto(APP + '#/equipment'); await A.p.waitForSelector('#current-equipment');
  const ce2 = await A.p.evaluate(() => ({ rows: document.querySelectorAll('#current-equipment tr[data-equip]').length, t: document.getElementById('current-equipment').textContent }));
  ok(ce2.rows === 2 && /Pat Pending/.test(ce2.t) && /also selected by/.test(ce2.t), 'admin sees both drivers on T-500 with an "also selected by" warning');
  await A.p.locator('#current-equipment').scrollIntoViewIfNeeded(); await shot(A.p, 'eq-05-admin-dashboard-current-equipment', true);
  await A.p.goto(APP + '#/units'); await A.p.waitForSelector('td.cur-eq');
  ok(await A.p.evaluate(() => [...document.querySelectorAll('tr')].some(tr => tr.textContent.includes('T-500') && /Dan Driver[\s\S]*Pat Pending|Pat Pending[\s\S]*Dan Driver/.test(tr.querySelector('.cur-eq').textContent))), 'units list "Current equipment" column shows who is running T-500 and when');
  await shot(A.p, 'eq-06-admin-units-current-equipment', true);
  // RLS: a driver cannot change another driver's selection
  const rj = await E.p.evaluate(() => __fleet.store.rejected().length);
  await E.p.evaluate(([id, t]) => { const r = __fleet.store.get('driver_equipment', id); return __fleet.store.save('driver_equipment', Object.assign({}, r, { truck_id: t, trailer_ids: [] }), 'upsert'); }, [patId, ex102id]);
  await E.p.evaluate(() => __fleet.store.sync()); await until(E.p, () => __fleet.store.pendingCount() === 0, null, 10000, 'outbox drained');
  const dr = await E.p.evaluate(id => __fleet.client.from('driver_equipment').update({ truck_id: null }).eq('id', id).select().then(r => (r.data || []).length), patId);
  ok((await q('select truck_id::text t from driver_equipment where id=$1', [patId]))[0].t === t500.id && dr === 0 &&
    await E.p.evaluate(([id, t, n]) => __fleet.store.get('driver_equipment', id).truck_id === t && __fleet.store.rejected().length === n + 1, [patId, t500.id, rj]),
    "RLS stops a driver changing another driver's selection (push rejected, direct update 0 rows, local copy restored)");
  await P3.c.close();

  // ---------- CSV ----------
  await A.p.goto(APP + '#/units'); const [dl] = await Promise.all([A.p.waitForEvent('download'), A.p.click('[data-act=csv-units]')]);
  const csvText = fs.readFileSync(await dl.path(), 'utf8');
  ok(csvText.includes('T-500') && csvText.includes('CVIP expiry') && csvText.includes('Dan Driver'), 'units CSV export');
  await A.p.goto(APP + '#/'); const [dl2] = await Promise.all([A.p.waitForEvent('download'), A.p.click('[data-act=csv-expiries]')]);
  ok(fs.readFileSync(await dl2.path(), 'utf8').includes('Expired / overdue'), 'upcoming-expiries CSV export');
  await shot(A.p, '10-admin-dashboard-final', true);
  await A.p.goto(APP + '#/unit/' + ex101.id); await shot(A.p, '11-admin-unit-detail', true);

  // ---------- delete employee (throwaway Del Test only — never Dan or Owner) ----------
  await A.p.goto(APP + '#/users');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Del Test');
  await A.p.fill('form[data-form=user-new] [name=email]', 'del-test@anarchy.test');
  await A.p.fill('form[data-form=user-new] [name=password]', 'DelTest123!');
  await A.p.click('form[data-form=user-new] button');
  await A.p.waitForSelector('text=Account created for Del Test');
  const delId = (await q("select id from profiles where email='del-test@anarchy.test'"))[0].id;
  ok(!!delId, 'throwaway employee Del Test was created');

  const DT = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await DT.p.goto(APP); await DT.p.waitForSelector('form[data-form=login]');
  await login(DT.p, 'del-test@anarchy.test', 'DelTest123!');
  await DT.p.waitForSelector('.big-actions'); await synced(DT.p);
  await DT.p.goto(APP + '#/unit/' + ex101.id); await DT.p.waitForSelector('form[data-form=log]');
  await DT.p.selectOption('form[data-form=log] [name=entry_type]', 'note');
  await DT.p.fill('form[data-form=log] [name=work_done]', 'DEL TEST LOG');
  await DT.p.click('form[data-form=log] button');
  await DT.p.waitForSelector('text=Entry saved');
  await syncNow(DT.p);
  ok((await q("select created_by::text as c, work_done from maintenance_logs where work_done='DEL TEST LOG'"))[0].c === delId, 'throwaway employee added a maintenance log');
  await DT.c.close();

  await A.p.goto(APP + '#/user/' + delId);
  await A.p.waitForSelector('form[data-form=user-edit]');
  ok(await A.p.evaluate(() => {
    const sel = document.querySelector('form[data-form=user-edit] [name=active]');
    return sel && /Disabled/.test((sel.options[sel.options.length - 1] || {}).text || sel.parentElement.innerText) && !!document.getElementById('delete-employee-btn');
  }), 'Edit user still has the Disabled hold option and a Delete employee button');
  await A.p.click('#delete-employee-btn');
  await A.p.waitForSelector('#delete-employee-confirm');
  await shot(A.p, 'lr-27-delete-employee', true);
  await A.p.fill('#delete-employee-confirm', 'Wrong Name');
  await A.p.click('#delete-employee-confirm-btn');
  await A.p.waitForSelector('text=Type their name exactly');
  ok(await A.p.evaluate(() => /Type their name exactly/.test(document.body.innerText)), 'delete requires typing the employee name');
  await A.p.waitForSelector('#delete-employee-confirm');
  await A.p.fill('#delete-employee-confirm', 'Del Test');
  await A.p.click('#delete-employee-confirm-btn');
  await A.p.waitForSelector('text=Del Test was deleted');
  ok((await q("select count(*)::int c from profiles where email='del-test@anarchy.test'"))[0].c === 0, 'deleted employee profile is gone');
  ok((await q("select count(*)::int c from auth.users where email='del-test@anarchy.test'"))[0].c === 0, 'deleted employee login is gone');
  ok((await q("select count(*)::int c from invites where email='del-test@anarchy.test'"))[0].c === 0, 'any pending invite for the deleted employee is gone');
  const kept = (await q("select created_by, created_by_name, work_done, deleted from maintenance_logs where work_done='DEL TEST LOG'"))[0];
  ok(kept && kept.created_by == null && kept.created_by_name === 'Del Test' && kept.deleted === false, 'the maintenance log is kept and still shows Del Test');
  ok((await q("select count(*)::int c from profiles where email='driver@anarchy.test'"))[0].c === 1, 'Dan Driver was not deleted');
  await A.p.goto(APP + '#/users'); await A.p.waitForSelector('form[data-form=user-new]');
  ok(await A.p.evaluate(() => {
    const rows = [...document.querySelectorAll('table tr')].map(tr => tr.textContent);
    return !rows.some(t => /Del Test/.test(t)) && rows.some(t => /Dan Driver/.test(t));
  }), 'users list no longer shows Del Test; Dan is still there');
  await syncNow(A.p);
  await A.p.goto(APP + '#/unit/' + ex101.id); await A.p.waitForSelector('form[data-form=log]');
  ok(await A.p.evaluate(() => {
    const row = [...document.querySelectorAll('tr')].find(tr => /DEL TEST LOG/.test(tr.textContent));
    return row && /Del Test/.test(row.textContent);
  }), 'unit history still shows the log under the name Del Test');

  const DT2 = await mk();
  await DT2.p.goto(APP); await DT2.p.waitForSelector('form[data-form=login]');
  await login(DT2.p, 'del-test@anarchy.test', 'DelTest123!');
  await DT2.p.waitForSelector('text=Wrong email or password');
  ok(await DT2.p.evaluate(() => !window.__fleet.user && /Wrong email or password/.test(document.body.innerText)), 'deleted employee cannot log in');
  await DT2.c.close();

  await A.p.goto(APP + '#/users'); await A.p.waitForSelector('form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'No Email Worker');
  await A.p.click('form[data-form=user-new] button');
  await A.p.waitForSelector('form[data-form=user-edit] [name=email]');
  ok(await A.p.evaluate(() => {
    const f = document.querySelector('form[data-form=user-edit]');
    return f && f.querySelector('[name=name]').value === 'No Email Worker' && !f.querySelector('[name=email]').value && /Add their email/.test(document.body.innerText) && !document.querySelector('[data-act=resend-invite]');
  }), 'admin can add an employee without an email; Edit asks for the email before Send sign-in email');
  const noEmailId = (await q("select id from profiles where full_name='No Email Worker' and email is null and active and role='employee'"))[0]?.id;
  ok(!!noEmailId, 'the worker without an email is an active employee profile');
  ok((await q("select email from auth.users where id=$1", [noEmailId]))[0].email == null, 'the placeholder login has no email yet and no invite was sent');
  await A.p.fill('form[data-form=user-edit] [name=email]', 'no-email-worker@anarchy.test');
  await A.p.click('form[data-form=user-edit] button');
  await A.p.waitForSelector('text=User saved');
  await A.p.goto(APP + '#/user/' + noEmailId); await A.p.waitForSelector('form[data-form=user-edit]');
  ok(await A.p.evaluate(() => {
    const email = document.querySelector('form[data-form=user-edit] [name=email]');
    const send = document.querySelector('[data-act=resend-invite]');
    return email && email.value === 'no-email-worker@anarchy.test' && send && send.getAttribute('data-email') === 'no-email-worker@anarchy.test' && send.getAttribute('data-profile-id');
  }), 'after saving the email, Send sign-in email is available on that worker');
  await A.p.click('[data-act=resend-invite]');
  await A.p.waitForSelector('text=Copy the sign-in link below and send it to no-email-worker@anarchy.test');
  ok((await q("select email from profiles where id=$1", [noEmailId]))[0].email === 'no-email-worker@anarchy.test', 'the saved email stayed on the worker after Send sign-in email');

  const ownerId = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;
  await A.p.goto(APP + '#/user/' + ownerId);
  await A.p.waitForSelector('form[data-form=user-edit]');
  ok(await A.p.evaluate(() => !document.getElementById('delete-employee-btn') && /You cannot delete your own account/.test(document.body.innerText)), 'admin cannot delete their own account');

  await A.p.goto(APP + '#/users');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Pending Del');
  await A.p.fill('form[data-form=user-new] [name=email]', 'pending-del@anarchy.test');
  await A.p.click('form[data-form=user-new] button');
  await A.p.waitForSelector('text=Copy the sign-in link below and send it to pending-del@anarchy.test');
  ok((await q("select * from invites where email='pending-del@anarchy.test'")).length === 1, 'pending invite for Pending Del was created');
  await A.p.click('[data-act=del-invite][data-email="pending-del@anarchy.test"]');
  await A.p.waitForSelector('text=Removed the invite for pending-del@anarchy.test');
  ok((await q("select * from invites where email='pending-del@anarchy.test'")).length === 0, 'a pending invite can be removed with a confirm');

  // ---------- View as: Admin / Employee (UI only, remembered on this device) ----------
  await A.p.goto(APP + '#/'); await A.p.waitForSelector('#view-as-employee');
  ok(await A.p.evaluate(() => !!document.querySelector('.topbar #view-as-admin') && !!document.querySelector('#nav-view-as-employee') && document.getElementById('view-as-admin').classList.contains('on')), 'admin sees View as: Admin / Employee in the header and sidebar; Admin is selected');
  await E.p.goto(APP + '#/'); await E.p.waitForSelector('.big-actions');
  ok(await E.p.evaluate(() => !document.querySelector('.view-as') && !document.querySelector('#view-as-employee')), 'drivers never see the View as toggle');
  await A.p.click('.topbar #view-as-employee');
  await A.p.waitForSelector('#tile-pretrip');
  const ev = await A.p.evaluate(() => ({
    hi: document.querySelector('h1') && document.querySelector('h1').textContent,
    home: !!(document.querySelector('nav a[href="#/"]') && /Home/.test(document.querySelector('nav a[href="#/"]').textContent)),
    settings: !!document.querySelector('nav a[href="#/settings"]'),
    rates: !!document.querySelector('nav a[href="#/load-rates"]'),
    tiles: document.querySelectorAll('.dash-grid a.stat, .dash-grid a.todo-tile').length,
    store: localStorage.getItem('fleet-view-as'),
    role: __fleet.user.role,
    dollars: /\$/.test(document.getElementById('lt-mine') ? document.getElementById('lt-mine').textContent : '')
  }));
  ok(/Hi Owner/.test(ev.hi) && ev.home && !ev.settings && !ev.rates && ev.tiles >= 20 && ev.store === 'employee' && ev.role === 'admin' && !ev.dollars,
    'Employee view: driver Home tiles and menu, no Rates/Settings, no $, 20+ tiles, role stays admin (' + JSON.stringify(ev) + ')');
  await A.p.goto(APP + '#/loads'); await A.p.waitForSelector('h1');
  ok(await A.p.evaluate(() => !/\$/.test(document.querySelector('main').textContent) && !document.getElementById('lt-amount')), 'Employee view on Loads: no dollar amounts');
  await A.p.goto(APP + '#/settings'); await A.p.waitForSelector('form[data-form=settings]');
  ok(true, 'real permissions stay admin: Settings still opens from a direct link');
  await A.p.goto(APP + '#/'); await A.p.waitForSelector('#tile-pretrip');
  ok(await A.p.evaluate(() => localStorage.getItem('fleet-view-as') === 'employee' && !!document.getElementById('tile-pretrip') && document.getElementById('view-as-employee').classList.contains('on')), 'Employee view is remembered after navigation');
  await A.p.reload(); await A.p.waitForSelector('#tile-pretrip');
  ok(await A.p.evaluate(() => localStorage.getItem('fleet-view-as') === 'employee' && !!document.getElementById('tile-pretrip')), 'Employee view is remembered after reload');
  await A.p.setViewportSize({ width: 390, height: 844 });
  await shot(A.p, 'lr-26-view-switch');
  await A.p.setViewportSize({ width: 1280, height: 900 });
  await A.p.click('.topbar #view-as-admin');
  await A.p.waitForSelector('#tile-expired');
  ok(await A.p.evaluate(() => document.getElementById('view-as-admin').classList.contains('on') && !!document.querySelector('#tile-expired') && localStorage.getItem('fleet-view-as') === 'admin'), 'switching back shows the admin dashboard');

  // ---------- log out wipes the device copy ----------
  await E.p.goto(APP + '#/'); await E.p.click('[data-act=menu]'); await E.p.click('[data-act=logout]'); await E.p.waitForSelector('form[data-form=login]');
  ok(await E.p.evaluate(() => __fleet.store.list('units').length === 0 && !localStorage.getItem('fleet-sync-auth')), 'log out clears the local copy and the saved session');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log(`\nALL ${passed} BROWSER CHECKS PASSED`);
})().catch(e => { console.error(e); process.exit(1); });
