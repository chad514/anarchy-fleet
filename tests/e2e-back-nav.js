// SAMPLE: Back from item screens returns to the main page (not every item you opened),
// and tapping outside the open phone menu closes it without following what is under the tap.
// Phone/browser Back closes the menu first. Screenshots: back-nav-sample-*.png
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
const PGHOST = process.env.PGHOST || '/tmp';
const fs = require('fs');
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) {} await wait(150); }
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
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };
const hashOf = p => p.evaluate(() => location.hash || '#/');
const shot = async (p, name) => {
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.evaluate(() => { document.querySelectorAll('.toast, .flash').forEach(t => t.remove()); });
  await wait(250);
  await p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: false });
};

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const phone = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const c = await browser.newContext(phone);
  const p = await c.newPage();
  p.on('pageerror', e => errors.push(e.message));
  p.on('dialog', d => d.accept());

  await go(p, '', 'form[data-form=login]');
  await p.click('text=Create an account');
  await p.fill('form[data-form=signup] [name=name]', 'Chad Gross');
  await p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test');
  await p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await p.click('form[data-form=signup] button');
  await p.waitForSelector('#tile-expired', { timeout: 30000 });
  await synced(p);

  const nums = ['01', '02', '03', '04', '05', '06', '07'];
  const ids = [];
  for (const no of nums) {
    ids.push((await q("insert into units (unit_number, type, year, make, model, status) values ($1,'truck',2015,'Kenworth','T800','active') returning id", [no]))[0].id);
  }
  await p.evaluate(() => __fleet.store.sync());
  await synced(p);

  // ---- 7 items via the list (open, back to list, open next) then one Back to the list, one Back to Home
  await go(p, '#/units', 'a[href^="#/unit/"]');
  await until(p, () => /#\/units/.test(location.hash) && !document.getElementById('app-back'), null, 10000, 'Units list');
  ok(true, 'opened the Units main page');
  await shot(p, 'back-nav-sample-01-units-list-phone');

  for (let i = 0; i < ids.length; i++) {
    const href = '#/unit/' + ids[i];
    await p.click('a[href="' + href + '"]');
    await until(p, h => location.hash === h && !!document.getElementById('app-back'), href, 10000, 'unit ' + nums[i]);
    if (i === ids.length - 1) {
      await shot(p, 'back-nav-sample-02-unit-7-phone');
    } else {
      await p.click('#app-back');
      await until(p, () => /#\/units/.test(location.hash) && !document.getElementById('app-back'), null, 10000, 'back to Units list');
    }
  }
  const seventh = await hashOf(p);
  ok(seventh === '#/unit/' + ids[6], 'after opening 7 units, still on unit 07 (the last one)');

  await p.click('#app-back');
  await until(p, () => /#\/units/.test(location.hash) && !document.getElementById('app-back'), null, 10000, 'one Back from unit 07 to Units');
  ok((await hashOf(p)).split('?')[0] === '#/units', 'one in-app Back from the 7th unit returns to Units, not unit 06');
  await shot(p, 'back-nav-sample-03-after-back-phone');

  await p.goBack();
  await until(p, () => { const h = location.hash || '#/'; return h === '#/' || h === '#/dashboard' || h === ''; }, null, 10000, 'Home after second Back');
  const homeHash = await hashOf(p);
  ok(homeHash === '#/' || homeHash === '#/dashboard' || homeHash === '', 'second Back lands on Home');

  // ---- same sequence with browser history.back() and sibling item switching (no list in between)
  await go(p, '#/units', 'a[href^="#/unit/"]');
  await p.click('a[href="#/unit/' + ids[0] + '"]');
  await until(p, h => location.hash === h, '#/unit/' + ids[0], 10000, 'unit 01');
  for (let i = 1; i < ids.length; i++) {
    await p.evaluate(h => {
      var a = document.createElement('a'); a.setAttribute('href', h); document.body.appendChild(a); a.click(); a.remove();
    }, '#/unit/' + ids[i]);
    await until(p, h => location.hash === h, '#/unit/' + ids[i], 10000, 'sibling unit ' + nums[i]);
  }
  ok((await hashOf(p)) === '#/unit/' + ids[6], 'clicked through 7 units as sibling views; now on unit 07');

  await p.evaluate(() => history.back());
  await until(p, () => /#\/units/.test(location.hash), null, 10000, 'history.back() to Units');
  ok((await hashOf(p)).split('?')[0] === '#/units', 'one history.back() from the 7th sibling unit returns to Units, not unit 06');

  await p.evaluate(() => history.back());
  await until(p, () => { const h = location.hash || '#/'; return h === '#/' || h === '#/dashboard' || h === ''; }, null, 10000, 'history.back() to Home');
  ok(['#/', '#/dashboard', ''].includes(await hashOf(p)) || /#\/$/.test(await hashOf(p)), 'second history.back() from Units is Home');

  // ---- sidebar: open, shot, tap the dimmed page (where a unit link sits), must close and not follow the link
  await go(p, '#/units', 'a[href^="#/unit/"]');
  const before = await hashOf(p);
  await p.click('button.menu[data-act=menu]');
  await until(p, () => { const n = document.getElementById('nav'); return n && n.classList.contains('open'); }, null, 8000, 'menu open');
  ok(await p.evaluate(() => {
    const n = document.getElementById('nav'), s = document.getElementById('nav-scrim');
    return n.classList.contains('open') && s && !s.hidden;
  }), 'opening the menu shows the drawer and a dim overlay');
  await shot(p, 'back-nav-sample-sidebar-01-open-phone');

  // Tap on the scrim, to the right of the drawer (a unit row is under this on the page)
  const scrim = await p.$('#nav-scrim');
  ok(!!scrim, 'scrim is in the DOM');
  const box = await scrim.boundingBox();
  ok(box && box.width > 0, 'scrim covers the page beside the drawer');
  await p.mouse.click(box.x + box.width - 24, box.y + Math.min(200, box.height / 2));
  await until(p, () => { const n = document.getElementById('nav'); return n && !n.classList.contains('open'); }, null, 8000, 'menu closed after outside tap');
  ok(await p.evaluate(() => {
    const n = document.getElementById('nav'), s = document.getElementById('nav-scrim');
    return !n.classList.contains('open') && (!s || s.hidden);
  }), 'tapping the dimmed page beside the menu closes it');
  ok((await hashOf(p)) === before, 'tapping outside the menu does not follow the link under the tap');
  await shot(p, 'back-nav-sample-sidebar-02-after-outside-tap-phone');

  // Phone / browser Back closes the menu first, without leaving the page
  await p.click('button.menu[data-act=menu]');
  await until(p, () => { const n = document.getElementById('nav'); return n && n.classList.contains('open'); }, null, 8000, 'menu open for Back');
  await p.goBack();
  await until(p, () => { const n = document.getElementById('nav'); return n && !n.classList.contains('open'); }, null, 8000, 'menu closed by Back');
  ok((await hashOf(p)) === before && await p.evaluate(() => !document.getElementById('nav').classList.contains('open')),
    'Back with the menu open closes the menu and stays on the same page');

  // In-app Back on a detail closes the menu first too
  await p.click('a[href="#/unit/' + ids[0] + '"]');
  await until(p, h => location.hash === h, '#/unit/' + ids[0], 10000, 'unit 01 for in-app Back');
  await p.click('button.menu[data-act=menu]');
  await until(p, () => document.getElementById('nav').classList.contains('open'), null, 8000, 'menu open on a unit');
  await p.click('#app-back');
  await wait(300);
  ok(await p.evaluate(() => !document.getElementById('nav').classList.contains('open') && location.hash.indexOf('#/unit/') === 0),
    'in-app Back with the menu open closes the menu and does not leave the unit');
  await p.click('#app-back');
  await until(p, () => /#\/units/.test(location.hash), null, 10000, 'second in-app Back goes to Units');
  ok(/#\/units/.test(await hashOf(p)), 'the next Back from the unit goes to Units');

  const serious = errors.filter(m => !/ResizeObserver|favicon/i.test(m));
  ok(serious.length === 0, 'no page errors' + (serious.length ? ': ' + serious.join(' | ') : ''));

  await browser.close();
  await db.end();
  console.log('ALL ' + passed + ' BACK-NAV SAMPLE CHECKS PASSED');
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
