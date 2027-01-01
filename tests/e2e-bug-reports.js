// Test + screenshots for "Report a bug" (form, confirmation, admin list). Email is off: a saved report counts as sent.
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

(async () => {
  const PGHOST = process.env.PGHOST || '/tmp';
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.bug_reports, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const phone = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await A.p.fill('form[data-form=signup] [name=email]', 'chad@justall.ca'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Kyle Gross'); await A.p.fill('form[data-form=user-new] [name=email]', 'kyle@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Kyle Gross'); await syncNow(A.p);
  const ids = {}; (await q('select id, full_name from profiles')).forEach(r => { ids[r.full_name] = r.id; });
  const chad = ids['Chad Gross'], kyle = ids['Kyle Gross'];

  // Driver session
  const D = await mk();
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', 'kyle@anarchy.test'); await D.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await D.p.click('form[data-form=login] button'); await D.p.waitForSelector('.topbar'); await synced(D.p);

  ok(await D.p.$('#footer-bug'), 'driver footer has Report a bug');
  ok(await D.p.$('#nav-bug-new'), 'driver menu has Report a bug');
  ok(!(await D.p.$('#nav-bugs')), 'driver menu does not have the admin Bug reports list');

  await go(D.p, '#/loads', 'h1');
  await D.p.click('#footer-bug'); await D.p.waitForSelector('#bug-form');
  const meta = await D.p.evaluate(() => document.getElementById('bug-meta').innerText.replace(/\s+/g, ' '));
  ok(/Kyle Gross/.test(meta) && /v124/.test(meta), 'form auto-captures the driver name and app version');
  ok(/#\/loads/.test(meta), 'form auto-captures the page the driver was on (' + meta + ')');
  ok(/Mozilla|Chrome|Linux/.test(meta), 'form auto-captures the device / browser');

  // required field
  await D.p.click('#bug-submit');
  ok(await D.p.$('#bug-form'), 'submit without a description stays on the form');

  await D.p.fill('#bug-form [name=what_went_wrong]', 'The Loads page would not open after I tapped My load tickets.');
  await D.p.fill('#bug-form [name=steps]', '1. Open the app\n2. Tap My load tickets\n3. The page stays blank');
  const shotFile = path.join(__dirname, 'fixtures', 'safety-cards', 'wallet-hos-front.png');
  await D.p.setInputFiles('#bug-form input[data-bug-photo]', shotFile);
  await until(D.p, () => !!document.querySelector('#bug-thumbs img'), null, 8000, 'photo thumb');
  await shot(D.p, 'bug-report-01-form-desktop', true);

  const P = await mk(phone);
  await go(P.p, '', 'form[data-form=login]');
  await P.p.fill('form[data-form=login] [name=email]', 'kyle@anarchy.test'); await P.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await P.p.click('form[data-form=login] button'); await P.p.waitForSelector('button.menu'); await synced(P.p);
  await P.p.click('.menu'); await P.p.waitForSelector('#nav');
  await P.p.evaluate(() => { const a = document.getElementById('nav-bug-new'); const d = a && a.closest('details'); if (d) d.open = true; });
  await P.p.waitForSelector('#nav-bug-new');
  await P.p.click('#nav-bug-new'); await P.p.waitForSelector('#bug-form');
  await P.p.fill('#bug-form [name=what_went_wrong]', 'The Loads page would not open after I tapped My load tickets.');
  await P.p.fill('#bug-form [name=steps]', '1. Open the app\n2. Tap My load tickets\n3. The page stays blank');
  await shot(P.p, 'bug-report-02-form-phone', true);
  await P.c.close();

  // Offline: queue the report, then come back online and send
  await ctl('down');
  await D.p.click('#bug-submit');
  await D.p.waitForSelector('#bug-thanks');
  ok(await D.p.evaluate(() => /saved on this device.*will be sent/i.test(document.getElementById('bug-confirm').innerText)), 'offline confirmation says it was saved on this device and will be sent');
  const pending = await D.p.evaluate(() => __fleet.store.pendingCount());
  ok(pending > 0, 'offline submit is queued in the outbox (pending=' + pending + ')');
  await shot(D.p, 'bug-report-03-confirm-desktop', true);

  await ctl('up');
  await syncNow(D.p);
  await D.p.reload(); await D.p.waitForSelector('#bug-confirm, #bug-form, #nav');
  // after reload we may land on the same hash
  if (!(await D.p.$('#bug-confirm'))) {
    const id = (await q("select id from bug_reports where reported_by=$1", [kyle]))[0].id;
    await go(D.p, '#/bug/' + id, '#bug-confirm');
  }
  ok(await D.p.evaluate(() => /^Sent\./.test(document.getElementById('bug-confirm').innerText) && !/email|fail|error/i.test(document.getElementById('bug-confirm').innerText)), 'confirmation says Sent once it has synced, with no email or error wording');

  const rows = await q('select * from bug_reports');
  ok(rows.length === 1 && rows[0].reported_by === kyle && rows[0].status === 'open', 'one open report is stored for Kyle');
  ok(rows[0].app_version === 'v124' && /#\/loads/.test(rows[0].page || ''), 'stored report has app version v124 and the Loads page');
  ok(rows[0].screenshot_path && rows[0].screenshot_path.indexOf('bugs/' + kyle + '/') === 0, 'screenshot path is in the private bugs/ bucket folder');
  ok(!rows[0].emailed_at && !rows[0].email_error, 'no email was attempted (emailed_at and email_error stay empty)');

  const mail0 = await ctl('last-mail');
  ok(mail0.type !== 'bug-report', 'the app never called the email function');
  ok(await D.p.evaluate(() => !document.querySelector('.toast')), 'no toast or error on screen');

  const P2 = await mk(phone);
  await go(P2.p, '', 'form[data-form=login]');
  await P2.p.fill('form[data-form=login] [name=email]', 'kyle@anarchy.test'); await P2.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await P2.p.click('form[data-form=login] button'); await P2.p.waitForSelector('button.menu'); await synced(P2.p);
  await go(P2.p, '#/bug/' + rows[0].id, '#bug-confirm');
  ok(await P2.p.evaluate(() => /^Sent\./.test(document.getElementById('bug-confirm').innerText) && !/email|fail|error/i.test(document.getElementById('bug-confirm').innerText)), 'phone confirmation shows Sent');
  await shot(P2.p, 'bug-report-04-confirm-phone', true);
  await P2.c.close();

  // Driver cannot open the admin list or another person's report
  await go(D.p, '#/bugs', 'main');
  ok(await D.p.evaluate(() => !document.getElementById('bug-list') && !document.getElementById('bug-filter')), 'driver is denied the admin Bug reports list');
  const otherId = '00000000-0000-4000-8000-000000000099';
  await db.query("insert into bug_reports (id, reported_by, reporter_name, what_went_wrong, title, status) values ($1,$2,'Chad Gross','Admin-only report','Admin-only report','open')", [otherId, chad]);
  await go(D.p, '#/bug/' + otherId, 'main');
  ok(await D.p.evaluate(() => !document.getElementById('bug-detail')), 'driver cannot open someone else\'s report');
  const leaked = await D.p.evaluate(() => Object.values((__fleet.store.data.bug_reports || {})).some(r => r.reporter_name === 'Chad Gross' && !r.deleted && r.id === '00000000-0000-4000-8000-000000000099' && __fleet.store.outbox['bug_reports:' + r.id] == null));
  // after a pull the own-scope purge should drop Chad's row; allow a sync first
  await syncNow(D.p);
  const leaked2 = await D.p.evaluate(() => Object.values((__fleet.store.data.bug_reports || {})).filter(r => !r.deleted).some(r => r.reported_by !== __fleet.user.id));
  ok(!leaked2, 'driver local store does not keep another person\'s bug report');

  // Admin list + mark fixed
  await syncNow(A.p);
  await go(A.p, '#/bugs', '#bug-list');
  const listText = await A.p.evaluate(() => document.getElementById('bug-list').innerText.replace(/\s+/g, ' '));
  ok(/Kyle Gross/.test(listText) && /Loads page/.test(listText) && /Open/.test(listText), 'admin list shows Kyle\'s open report');
  ok(/Chad Gross/.test(listText) && /Admin-only/.test(listText), 'admin list also shows the admin\'s own report');
  await shot(A.p, 'bug-report-05-admin-list-desktop', true);

  const A2 = await mk(phone);
  await go(A2.p, '', 'form[data-form=login]');
  await A2.p.fill('form[data-form=login] [name=email]', 'chad@justall.ca'); await A2.p.fill('form[data-form=login] [name=password]', 'OwnerPass1!');
  await A2.p.click('form[data-form=login] button'); await A2.p.waitForSelector('button.menu'); await synced(A2.p);
  await go(A2.p, '#/bugs', '#bug-list');
  await shot(A2.p, 'bug-report-06-admin-list-phone', true);

  const kid = rows[0].id;
  await go(A.p, '#/bug/' + kid, '#bug-fix');
  await A.p.click('#bug-fix'); await A.p.waitForSelector('#bug-reopen');
  ok(await A.p.evaluate(() => /Fixed/.test(document.querySelector('.bug-st').innerText)), 'admin can mark the report fixed');
  await syncNow(A.p);
  const fixed = (await q('select status, resolved_by from bug_reports where id=$1', [kid]))[0];
  ok(fixed && fixed.status === 'fixed' && fixed.resolved_by === chad, 'fixed status is saved for the admin (' + JSON.stringify(fixed) + ')');
  await go(A.p, '#/bugs', '#bug-filter');
  await A.p.selectOption('#bug-filter [name=status]', 'fixed'); await A.p.click('#bug-filter button');
  await A.p.waitForSelector('#bug-list');
  ok(await A.p.evaluate(() => /Kyle Gross/.test(document.getElementById('bug-list').innerText) && !/Admin-only/.test(document.getElementById('bug-list').innerText)), 'Fixed filter shows Kyle\'s report only');

  await A2.c.close();

  const appErrs = errors.filter(e => !/favicon|net::ERR/.test(e));
  ok(appErrs.length === 0, 'no page errors (' + appErrs.join(' | ') + ')');

  await browser.close(); await db.end();
  console.log('OK', passed, 'checks');
})().catch(e => { console.error(e); process.exit(1); });
