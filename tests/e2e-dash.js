// Dashboard tiles (v19) and View as: Admin / Employee. Run after e2e-tickets.js.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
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
const shot = async (p, name) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); const v = p.viewportSize(); const h = await p.evaluate(() => document.documentElement.scrollHeight); await p.setViewportSize({ width: v.width, height: Math.min(h, 5000) }); await wait(250); await p.screenshot({ path: SHOTS + '/' + name + '.png' }); await p.setViewportSize(v); };

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}', hide_no_pretrip=false");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await A.p.goto(APP + '#/settings'); await A.p.click('[data-act=load-examples]'); await A.p.waitForSelector('text=EXAMPLE data loaded'); await synced(A.p);

  await go(A.p, '#/', '#tile-expired');
  const admin = await A.p.evaluate(() => {
    const tiles = [...document.querySelectorAll('.dash-grid a.stat, .dash-grid a.todo-tile')];
    const groups = [...document.querySelectorAll('h2.dash-h')].map(h => h.childNodes[0].textContent.trim());
    return { n: tiles.length, ids: tiles.map(t => t.id), groups, hrefs: tiles.map(t => t.getAttribute('href')), tables: !!document.querySelector('#current-equipment table, #binder-gaps, #dnd-list, #people-expiries') };
  });
  ok(admin.groups.join('|') === 'Fleet|Drivers & Safety|Billing & Pay', 'admin dashboard groups tiles under Fleet, Drivers & Safety, Billing & Pay (' + admin.groups.join(', ') + ')');
  ok(await A.p.evaluate(() => {
    const vis = sel => [...document.querySelectorAll(sel)].filter(el => el.offsetParent !== null).map(el => el.id);
    return vis('.dash-sec .dash-main a.stat').join() === 'tile-expired,tile-w1,tile-missing,tile-units,tile-maint,tile-workers,tile-incidents,tile-people,tile-loads,tile-driver-pay';
  }), 'admin dashboard shows only the main tiles until More is opened');
  ok(await A.p.evaluate(() => {
    const fleet = document.querySelector('.dash-sec');
    const fleetMain = fleet ? [...fleet.querySelectorAll('.dash-main a.stat')].map(el => el.id) : [];
    const more = document.getElementById('more-fleet');
    const moreIds = more ? [...more.querySelectorAll('a.stat')].map(el => el.id) : [];
    return fleetMain.join() === 'tile-expired,tile-w1,tile-missing,tile-units,tile-maint'
      && more && !more.open && moreIds[0] === 'tile-dnd' && moreIds.indexOf('tile-dnd') >= 0;
  }), 'Fleet main tiles are Expired / overdue, Due soon, Missing dates, Units in service, Maintenance due; Do not drive is behind More');
  ok(!admin.tables, 'admin dashboard has no long lists or tables');
  const needIds = ['tile-expired', 'tile-dnd', 'tile-units', 'tile-w1', 'tile-missing', 'tile-maint', 'tile-defects', 'tile-binder', 'tile-current', 'no-pretrip', 'tile-doc-slots', 'tile-workers', 'tile-incidents', 'tile-people', 'tile-actions', 'tile-mine', 'tile-loads', 'tile-driver-pay', 'tile-rates'];
  ok(needIds.every(id => admin.ids.includes(id)), 'admin dashboard still has every kept tile, including ones behind More');
  ok(admin.ids.indexOf('tile-w2') < 0 && admin.ids.indexOf('tile-docs') < 0 && admin.ids.indexOf('tile-comp') < 0, 'merged or duplicate tiles are gone from the dashboard: Due ≤ 60, Insurance/reg/CVIP, Team compliance');

  await A.p.click('#tile-expired'); await A.p.waitForSelector('tr.r-expired, .card table, main');
  ok(await A.p.evaluate(() => /level=expired/.test(location.hash) && !!document.getElementById('app-back')), 'expired tile opens the reminder list with a back button');
  await A.p.click('#app-back'); await A.p.waitForSelector('#tile-expired');
  ok(await A.p.evaluate(() => location.hash === '#/' || location.hash === ''), 'header back returns to the tiled dashboard');

  await A.p.click('#more-fleet > summary'); await A.p.waitForSelector('#tile-dnd');
  await A.p.click('#tile-dnd'); await A.p.waitForSelector('h1');
  ok(/dnd=1/.test(await A.p.evaluate(() => location.hash)), 'do-not-drive tile goes to #/units?dnd=1');
  await A.p.goto(APP + '#/'); await A.p.waitForSelector('#more-fleet');
  await A.p.click('#more-fleet > summary'); await A.p.waitForSelector('#no-pretrip');
  await A.p.click('#no-pretrip'); await A.p.waitForSelector('#no-pretrip-list, h1');
  ok(/pretrip=missing/.test(await A.p.evaluate(() => location.hash)), 'no-pre-trip tile goes to #/inspections?pretrip=missing');

  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dan@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dan Driver'); await syncNow(A.p);

  const D = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', 'dan@anarchy.test'); await D.p.fill('form[data-form=login] [name=password]', 'Driver123!'); await D.p.click('form[data-form=login] button');
  await D.p.waitForSelector('#tile-pretrip'); await synced(D.p);
  const drv = await D.p.evaluate(() => {
    const tiles = [...document.querySelectorAll('.dash-grid a.stat, .dash-grid a.todo-tile')];
    const groups = [...document.querySelectorAll('h2.dash-h')].map(h => h.childNodes[0].textContent.trim());
    return { n: tiles.length, groups, ids: tiles.map(t => t.id), dollars: /\$/.test(document.querySelector('main').textContent), toggle: !!document.querySelector('.view-as') };
  });
  ok(drv.groups.join('|') === 'Today|This month|Things to do|My work', 'driver Home: Today, This month, Things to do, My work (' + drv.n + ' / ' + drv.groups.join(', ') + ')');
  ok(await D.p.evaluate(() => [...document.querySelectorAll('.dash-sec .dash-main a.stat, .dash-sec .dash-main a.todo-tile')].length <= 12), 'driver Home shows a short set of main tiles until More is opened');
  const payIds = ['tile-pay-loads', 'tile-pay-m3', 'tile-pay-linehaul', 'tile-pay-mine', 'tile-pay-pct'];
  ok(!drv.toggle, 'driver Home has no View as toggle');
  ok(await D.p.evaluate(() => {
    const main = document.querySelector('main');
    const pay = main.querySelector('#lt-pay-month, #lt-pay-overview');
    const clone = main.cloneNode(true);
    clone.querySelectorAll('#lt-pay-month, #lt-pay-overview, .lt-pay-overview, #lt-pay-pct-edit').forEach(el => el.remove());
    clone.querySelectorAll('h2.dash-h').forEach(h => { if (/This month/.test(h.textContent)) h.remove(); });
    return !/\$/.test(clone.textContent || '');
  }), 'driver Home has no dollar amounts outside the This month pay tiles');
  const dids = ['tile-pretrip', 'tile-posttrip', 'go-flha', 'go-incident', 'go-inspector', 'tile-repairs', 'todo-docs', 'todo-bulletins', 'todo-training', 'todo-tickets', 'todo-wallet', 'todo-actions', 'todo-flha', 'todo-binder', 'lt-mine', 'lt-add-home', 'tile-equip', 'tile-my-units', 'tile-expiries', 'tile-defects', 'tile-dnd', 'tile-recent'].concat(payIds);
  ok(dids.every(id => drv.ids.includes(id)), 'driver Home has all original tiles plus This month pay tiles including Wallet cards');
  ok(drv.ids.indexOf('tile-repairs') === drv.ids.indexOf('go-inspector') + 1, 'Repairs needed is the sixth Today tile, beside Show inspector');
  ok(await D.p.evaluate(() => { const a = document.getElementById('tile-repairs'); return a && a.getAttribute('href').indexOf('#/repairs') === 0 && /Repairs needed/.test(a.textContent); }), 'Repairs needed tile opens the Repairs needed page');

  ok(await D.p.evaluate(() => !!document.getElementById('lt-pay-pct-edit') && !!document.getElementById('lt-pay-pie')), 'driver Home has a pay % editor and a truck vs driver pie');

  await A.p.goto(APP + '#/'); await A.p.waitForSelector('#view-as-employee');
  await A.p.click('#view-as-employee'); await A.p.waitForSelector('#tile-pretrip');
  ok(await A.p.evaluate(() => /Hi Chad/.test(document.querySelector('h1').textContent) && !/\$/.test((document.getElementById('lt-mine') || {}).textContent || '') && __fleet.user.role === 'admin'), 'Chad Gross in Employee view sees his driver Home, no $, still admin');
  await shot(A.p, 'dash-view-as-employee');
  await A.p.click('#view-as-admin'); await A.p.waitForSelector('#tile-expired');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log(`\nALL ${passed} DASHBOARD CHECKS PASSED`);
})().catch(e => { console.error(e); process.exit(1); });
