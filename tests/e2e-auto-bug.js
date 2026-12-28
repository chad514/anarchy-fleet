// Test + screenshots for the app filing its OWN bug report (uncaught error, unhandled rejection, failed sync). Throttle, offline and no-popup checks.
// Env: APP_PORT API_PORT PGPORT SHOTS. Run against tests/fake-supabase.js on isolated ports.
const { chromium } = require('playwright-core');
const path = require('path');
const { Client } = require('pg');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT, SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') { const t = Date.now(); while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); } throw new Error('Timed out waiting for ' + what); }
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
const shot = async (p, name, full) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); await wait(300); await p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }); };
const SHOTS_PREFIX = 'auto-bug-sample-';
(async () => {
  const PGHOST = process.env.PGHOST || '/tmp';
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.bug_reports, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [], dialogs = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => { dialogs.push(d.message()); d.accept(); }); return { c, p }; };
  const phone = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const login = async (X, email, pw, sel) => { await go(X.p, '', 'form[data-form=login]'); await X.p.fill('form[data-form=login] [name=email]', email); await X.p.fill('form[data-form=login] [name=password]', pw); await X.p.click('form[data-form=login] button'); await X.p.waitForSelector(sel || '.topbar'); await synced(X.p); };
  // throw an uncaught error / reject a promise on the page, as real app code would
  const boom = (p, msg) => p.evaluate(m => { setTimeout(() => { throw new Error(m); }, 0); }, msg).then(() => wait(250));
  const rej = (p, msg) => p.evaluate(m => { Promise.reject(new Error(m)); }, msg).then(() => wait(250));
  const autos = (who) => q("select * from bug_reports where reported_by=$1 and title like 'Auto: %' order by created_at", [who]);
  const total = (who) => q("select count(*)::int n from bug_reports where reported_by=$1", [who]).then(r => r[0].n);

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await A.p.fill('form[data-form=signup] [name=email]', 'chad@justall.ca'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Kyle Gross'); await A.p.fill('form[data-form=user-new] [name=email]', 'kyle@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Kyle Gross'); await syncNow(A.p);
  const ids = {}; (await q('select id, full_name from profiles')).forEach(r => { ids[r.full_name] = r.id; });
  const chad = ids['Chad Gross'], kyle = ids['Kyle Gross'];

  // 0. Not signed in: an error on the sign-in screen is not filed (there is nobody to file it as)
  const N = await mk();
  await go(N.p, '', 'form[data-form=login]');
  await boom(N.p, 'Test signed-out boom'); await wait(500);
  ok((await q('select count(*)::int n from bug_reports'))[0].n === 0, 'an error before sign-in files nothing');
  await N.c.close();

  // 1. Driver phone: uncaught error -> exactly one Auto report, repeats throttled
  const D = await mk(phone);
  await login(D, 'kyle@anarchy.test', 'Driver123!', 'button.menu');
  await go(D.p, '#/loads', 'h1');
  await boom(D.p, 'Test boom: tile 42 crashed');
  await syncNow(D.p);
  let r = await autos(kyle);
  ok(r.length === 1, 'an uncaught error files exactly one report (' + r.length + ')');
  ok(/^Auto: App error - Test boom/.test(r[0].title), 'title is marked Auto: (' + r[0].title + ')');
  ok(/Test boom: tile 42 crashed/.test(r[0].what_went_wrong) && /Details \(top lines\)/.test(r[0].what_went_wrong) && /Error: Test boom/.test(r[0].what_went_wrong), 'report has the error message and the top stack lines');
  ok(/automatically/i.test(r[0].steps) && /Nobody typed/.test(r[0].steps) && /Kind: error/.test(r[0].steps), 'steps say it was filed automatically');
  ok(/#\/loads/.test(r[0].page) && r[0].app_version === 'v108' && /Chrome|Mozilla/.test(r[0].device), 'page, app version and device are filled in');
  ok(r[0].status === 'open' && r[0].reporter_name === 'Kyle Gross' && !r[0].screenshot_path, 'report is open, from Kyle, no screenshot');
  await boom(D.p, 'Test boom: tile 42 crashed'); await boom(D.p, 'Test boom: tile 57 crashed'); await boom(D.p, 'Test boom: tile 99 crashed');
  await syncNow(D.p);
  ok((await autos(kyle)).length === 1, 'the same error repeated (even with different numbers) is not filed again');
  await D.p.reload(); await D.p.waitForSelector('button.menu'); await synced(D.p);
  await boom(D.p, 'Test boom: tile 3 crashed'); await syncNow(D.p);
  ok((await autos(kyle)).length === 1, 'the throttle survives closing and reopening the app');

  // 2. Unhandled promise rejection
  await rej(D.p, 'Test rejection: could not build the load list'); await syncNow(D.p);
  r = await autos(kyle);
  ok(r.length === 2 && /^Auto: App error \(promise\) - Test rejection/.test(r[1].title) && /Kind: promise/.test(r[1].steps), 'an unhandled promise rejection files exactly one report');
  await rej(D.p, 'Test rejection: could not build the load list'); await rej(D.p, 'Test rejection: could not build the load list'); await syncNow(D.p);
  ok((await autos(kyle)).length === 2, 'repeats of the rejection are throttled');

  // 3. Failed sync (the sync code itself breaks): one report, repeats throttled
  await D.p.evaluate(() => { __fleet.store.pull = () => Promise.reject(new Error('Test sync failure: could not read 7 rows')); });
  for (let i = 0; i < 3; i++) await D.p.evaluate(() => __fleet.store.sync());
  await D.p.evaluate(() => { delete __fleet.store.pull; }); await syncNow(D.p);
  r = await autos(kyle);
  ok(r.length === 3 && /^Auto: Sync failed - Test sync failure/.test(r[2].title) && /Kind: sync/.test(r[2].steps), 'a sync failure files exactly one report even after 3 failed attempts');

  await shot(D.p, SHOTS_PREFIX + '04-driver-phone-nothing-visible'); // the driver's screen right after errors and a failed sync were filed

  // 4. The server refuses a record (a driver may not add a unit): one report
  await D.p.evaluate(async () => {
    await __fleet.store.save('units', { id: crypto.randomUUID(), unit_number: 'ZZ-1', type: 'truck', status: 'active' }, 'insert');
    // The refusal queues a bug report after that table was already pushed, so a second sync is what uploads it.
    await __fleet.store.sync();
    await __fleet.store.sync();
  });
  await synced(D.p);
  r = await autos(kyle);
  ok(r.length === 4 && /^Auto: Sync refused a record - The server refused a units record/.test(r[3].title), 'a record the server refuses files exactly one report (' + (r[3] && r[3].title) + ')');
  ok(await D.p.evaluate(() => __fleet.store.rejected().length === 1), 'the existing "refused" list behaves as before');

  // 5. Normal "no service" conditions are not bugs; a real error while offline is queued and sent once back online
  const before = await total(kyle);
  await ctl('down'); await D.c.setOffline(true);
  await D.p.evaluate(() => __fleet.store.sync());
  ok(await D.p.evaluate(() => __fleet.store.state.phase === 'offline'), 'sync with no service reports the normal Offline state');
  await rej(D.p, 'Failed to fetch'); await rej(D.p, 'NetworkError when attempting to fetch resource.'); await boom(D.p, 'Load failed'); await boom(D.p, 'ResizeObserver loop completed with undelivered notifications.');
  await D.p.evaluate(() => { __fleet.store.pull = () => Promise.reject(Object.assign(new Error('Network request failed'), { kind: 'network' })); });
  await D.p.evaluate(() => __fleet.store.sync()); await D.p.evaluate(() => { delete __fleet.store.pull; });
  ok(await D.p.evaluate(() => __fleet.store.pendingCount()) === 0, 'no-service conditions queue nothing');
  await boom(D.p, 'Test queued bug: bad record 12');
  ok(await D.p.evaluate(() => __fleet.store.pendingCount()) === 1, 'a real error while offline waits in the existing upload queue');
  await D.c.setOffline(false); await ctl('up'); await syncNow(D.p);
  r = await autos(kyle);
  ok(r.length === 5 && /Test queued bug/.test(r[4].title) && /Online: no/.test(r[4].steps) && await total(kyle) === before + 1, 'after service returns exactly one new report arrives, and nothing for the no-service noise');

  // 6. No popup, toast or banner for the driver
  ok(dialogs.length === 0, 'no alert/confirm dialogs shown (' + dialogs.length + ')');
  ok(await D.p.evaluate(() => !document.querySelector('.toast, .flash.err, #bug-confirm')), 'no toast or error banner on the driver screen');

  // 8. Admin sees them in the bug report view
  await syncNow(A.p);
  await go(A.p, '#/bugs', '#bug-list');
  const listText = await A.p.evaluate(() => document.getElementById('bug-list').innerText.replace(/\s+/g, ' '));
  ok(/Auto: App error - Test boom/.test(listText) && /Auto: Sync failed/.test(listText) && /Kyle Gross/.test(listText), 'admin Bug reports list shows the automatic reports');
  await shot(A.p, SHOTS_PREFIX + '01-admin-list-desktop', true);
  const idErr = r[0].id, idSync = r[2].id;
  await go(A.p, '#/bug/' + idErr, '#bug-detail');
  ok(await A.p.evaluate(() => /Automatic report/.test(document.getElementById('bug-thanks').innerText) && /Filed automatically by the app/.test(document.getElementById('bug-confirm').innerText) && /Nobody typed/.test(document.getElementById('bug-detail').innerText)), 'detail page says Automatic report and shows the auto-filed steps');
  await shot(A.p, SHOTS_PREFIX + '02-admin-detail-error-desktop', true);
  await go(A.p, '#/bug/' + idSync, '#bug-detail');
  await shot(A.p, SHOTS_PREFIX + '03-admin-detail-sync-desktop', true);
  const A2 = await mk(phone);
  await login(A2, 'chad@justall.ca', 'OwnerPass1!', 'button.menu');
  await go(A2.p, '#/bugs', '#bug-list'); await shot(A2.p, SHOTS_PREFIX + '05-admin-list-phone');
  await go(A2.p, '#/bug/' + idErr, '#bug-detail'); await shot(A2.p, SHOTS_PREFIX + '06-admin-detail-phone', true);
  // an admin can still mark an automatic report fixed like any other
  await go(A.p, '#/bug/' + idErr, '#bug-fix'); await A.p.click('#bug-fix'); await A.p.waitForSelector('#bug-reopen');
  await syncNow(A.p);
  ok((await q('select status from bug_reports where id=$1', [idErr]))[0].status === 'fixed', 'an automatic report can be marked fixed');
  await A2.c.close();

  // 7. Daily cap: a different phone that hits many different problems files at most 5 reports that day
  const D2 = await mk(phone);
  await login(D2, 'kyle@anarchy.test', 'Driver123!', 'button.menu');
  const kyleBefore = await total(kyle);
  for (let i = 0; i < 9; i++) await boom(D2.p, 'Test flood ' + String.fromCharCode(65 + i) + ' went wrong');
  await syncNow(D2.p);
  ok(await total(kyle) === kyleBefore + 5, 'a flood of 9 different errors on one phone files only 5 reports that day (' + (await total(kyle) - kyleBefore) + ')');
  await D2.c.close();

  const none = (await q("select count(*)::int n from bug_reports where reported_by=$1 and title like 'Auto: %' and (title like '%Failed to fetch%' or title like '%Load failed%' or title like '%ResizeObserver%' or title like '%Network%')", [kyle]))[0].n;
  ok(none === 0, 'no report was filed for network noise');
  const appErrs = errors.filter(e => !/favicon|net::ERR|^Test |^Failed to fetch$|^NetworkError when|^Load failed$|^ResizeObserver loop/.test(e));
  ok(appErrs.length === 0, 'no unexpected page errors (' + appErrs.join(' | ') + ')');

  await browser.close(); await db.end();
  console.log('OK', passed, 'checks');
})().catch(e => { console.error(e); process.exit(1); });
