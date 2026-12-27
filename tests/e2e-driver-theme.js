// Light / Dark / Match phone for drivers (employee role): the same picker as admin Settings, on My account.
// Saved per device (localStorage 'fleet-colour-mode'), works offline, survives a reload, and exposes no admin settings.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788';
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
  await wait(300);
  await synced(p);
};

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (who, email, pw) => {
    await who.p.goto(APP); await who.p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) { } }); await who.p.goto(APP);
    await who.p.waitForSelector('form[data-form=login]');
    await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button');
    await who.p.waitForSelector('.tabbar, #tile-pretrip, #tile-expired', { timeout: 20000 }); await synced(who.p);
  };
  // an admin (first account of an empty database, otherwise the admin an earlier test created) adds the driver
  const A = await mk();
  let users = await q('select u.email, p.role from auth.users u join public.profiles p on p.id = u.id');
  const knownAdmin = users.find(u => u.role === 'admin' && (u.email === 'owner@anarchy.test' || u.email === 'sample@anarchy.test'));
  if (users.length && !knownAdmin) {
    await db.query("delete from storage.objects; truncate public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
    users = [];
  }
  if (!users.length) {
    await A.p.goto(APP); await A.p.waitForSelector('form[data-form=login]'); await A.p.click('text=Create an account');
    await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
    await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders');
  } else {
    const admin = users.find(u => u.role === 'admin' && u.email === 'owner@anarchy.test') || users.find(u => u.role === 'admin' && u.email === 'sample@anarchy.test');
    if (!admin) throw new Error('no admin test account: ' + JSON.stringify(users));
    await login(A, admin.email, admin.email === 'owner@anarchy.test' ? 'OwnerPass1!' : 'SamplePass1!');
  }
  if (!(await q('select 1 from profiles where email=$1', ['dan@anarchy.test'])).length) {
    await A.p.goto(APP + '#/users'); await A.p.waitForSelector('form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dan@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dan Driver'); await syncNow(A.p);
  }
  ok((await q("select role from profiles where email='dan@anarchy.test'"))[0].role === 'employee', 'Dan is an employee (driver), not an admin');

  const D = await mk(); await login(D, 'dan@anarchy.test', 'Driver123!');
  const p = D.p;
  const look = () => p.evaluate(() => ({ t: document.documentElement.getAttribute('data-theme'), body: getComputedStyle(document.body).backgroundColor, saved: localStorage.getItem('fleet-colour-mode') }));

  // the driver menu has no Settings; the picker is on My account
  await p.goto(APP + '#/'); await p.waitForSelector('.tabbar'); await wait(500);
  await p.click('.tabbar .tab[data-act=menu]'); await wait(500);
  const menu = await p.evaluate(() => Array.from(document.querySelectorAll('#nav .nav-t')).map(a => (a.textContent || '').trim()).filter(Boolean));
  ok(menu.includes('Report a bug') && menu.includes('Log out') && !menu.includes('Settings') && !menu.includes('Users'), 'driver menu is the drivers one: no Settings or Users, still has My account: ' + menu.slice(-7).join(' | '));
  ok(menu.includes('My account'), 'My account is in the driver menu');
  await p.evaluate(() => { const a = document.querySelector('#nav a[href="#/account"]'); const d = a && a.closest('details'); if (d) d.open = true; });
  await p.click('#nav a[href="#/account"]'); await p.waitForSelector('#colour-mode-card');
  ok(await p.evaluate(() => document.querySelectorAll('#colour-mode-seg input[data-colour-mode]').length === 3 && /Light/.test(document.getElementById('colour-mode-seg').textContent) && /Dark/.test(document.getElementById('colour-mode-seg').textContent) && /Match phone/.test(document.getElementById('colour-mode-seg').textContent)), 'My account has Light / Dark / Match phone');
  ok((await look()).t !== 'dark' && await p.evaluate(() => document.querySelector('#colour-mode-seg input[value=light]').checked), 'default is Light');

  // no admin settings on the driver page, and the Settings page stays admin only
  ok(await p.evaluate(() => !document.querySelector('#logo-file, #bg-logo-file, #bg-logo-card, form[data-form=settings], [name=company_name], [name=primary_color]')), 'My account shows no logo upload, background logo or company settings');
  await p.goto(APP + '#/settings'); await wait(600);
  ok(await p.evaluate(() => !document.querySelector('#logo-file, #bg-logo-file, #bg-logo-card, form[data-form=settings], [name=company_name]')), 'a driver opening #/settings still gets no settings form');

  // switch to Dark
  await p.goto(APP + '#/account'); await p.waitForSelector('#colour-mode-card');
  await p.click('#colour-mode-seg label:has(input[value=dark])'); await wait(500);
  let d = await look();
  ok(d.t === 'dark' && d.saved === 'dark' && d.body === 'rgb(17, 21, 28)', 'Dark: dark theme on, dark background, saved on this device (' + JSON.stringify(d) + ')');
  ok(await p.evaluate(() => document.querySelector('#colour-mode-seg input[value=dark]').checked), 'Dark is shown as the selected choice');
  await p.screenshot({ path: (process.env.SHOTS || '/tmp') + '/driver-theme-dark-account.png' });

  // reload keeps it; so does another page and an offline reload
  await p.reload(); await p.waitForSelector('#colour-mode-card'); await wait(500);
  ok((await look()).t === 'dark' && await p.evaluate(() => document.querySelector('#colour-mode-seg input[value=dark]').checked), 'dark mode stays after reload, and the picker still shows Dark');
  await p.goto(APP + '#/'); await p.waitForSelector('.tabbar'); await wait(400);
  ok((await look()).t === 'dark', 'dark mode applies to the other driver pages too');
  await wait(1500);
  await D.c.setOffline(true); await p.goto(APP + '#/account'); await p.reload(); await p.waitForSelector('#colour-mode-card', { timeout: 20000 }); await wait(500);
  ok((await look()).t === 'dark', 'offline: dark mode still on after a reload');
  await p.click('#colour-mode-seg label:has(input[value=light])'); await wait(400);
  ok((await look()).t !== 'dark' && (await look()).saved === 'light', 'offline: switching back to Light works');
  await p.click('#colour-mode-seg label:has(input[value=dark])'); await wait(400);
  await D.c.setOffline(false);
  ok((await look()).t === 'dark', 'offline: switching to Dark works');

  // Match phone follows the phone
  await p.click('#colour-mode-seg label:has(input[value=system])'); await wait(300);
  await p.emulateMedia({ colorScheme: 'dark' }); await wait(300);
  ok((await look()).t === 'dark' && (await look()).saved === 'system', 'Match phone follows a dark phone');
  await p.emulateMedia({ colorScheme: 'light' }); await wait(300);
  ok((await look()).t !== 'dark', 'Match phone follows a light phone');
  await p.click('#colour-mode-seg label:has(input[value=dark])'); await wait(300);
  await p.reload(); await p.waitForSelector('#colour-mode-card'); await wait(400);
  ok((await look()).t === 'dark', 'dark again, and still on after reload');

  // per device only: nothing written to the shared settings, and a second driver phone is unaffected
  ok(await p.evaluate(() => !JSON.stringify(__fleet.store.data.settings || {}).includes('colour')), 'the choice is not written to the shared settings');
  const E = await mk(); await login(E, 'dan@anarchy.test', 'Driver123!');
  ok((await E.p.evaluate(() => document.documentElement.getAttribute('data-theme'))) !== 'dark', 'another phone signed in as the same driver keeps its own (light) choice');
  ok(!errors.length, 'no page errors' + (errors.length ? ': ' + errors.join('; ') : ''));
  await browser.close(); await db.end();
  console.log('ALL ' + passed + ' DRIVER DARK-MODE CHECKS PASSED');
})().catch(e => { console.error(e.message || e); process.exit(1); });
