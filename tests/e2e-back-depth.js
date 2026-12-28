// Back depth: however many tabs / sub-tabs / filters / sibling items you click, Back reaches Home in at most
// 3 presses (Home > main page > item > sub-item), for the phone's Back (history.back) and the in-app arrow alike.
// Set NOASSERT=1 to only print the press counts.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const PGHOST = process.env.PGHOST || '/tmp';
const MAX = 3, NOASSERT = !!process.env.NOASSERT;
let passed = 0; const ok = (c, m) => { if (!c && !NOASSERT) throw new Error('FAIL: ' + m); passed++; console.log((c ? 'PASS: ' : 'WOULD FAIL: ') + m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) {} await wait(100); }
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
const hashOf = p => p.evaluate(() => location.hash || '#/');
const isHome = h => ['', '#', '#/', '#/dashboard', '#/portal'].includes(h);

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const c = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true });
  const p0 = await c.newPage();
  p0.on('pageerror', e => errors.push(e.message));
  p0.on('dialog', d => d.accept());
  await p0.goto(APP); await p0.waitForSelector('form[data-form=login]', { timeout: 30000 });
  await p0.click('text=Create an account');
  await p0.fill('form[data-form=signup] [name=name]', 'Chad Gross');
  await p0.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test');
  await p0.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await p0.click('form[data-form=signup] button');
  await p0.waitForSelector('#tile-expired', { timeout: 30000 });
  await synced(p0);
  const ids = [];
  for (const no of ['01', '02', '03']) ids.push((await q("insert into units (unit_number, type, year, make, model, status) values ($1,'truck',2015,'Kenworth','T800','active') returning id", [no]))[0].id);
  await p0.evaluate(() => __fleet.store.sync()); await synced(p0);
  await p0.close();

  // fresh page per scenario so each has its own history. Starts from about:blank so "Back from Home" can be checked too.
  async function fresh(employee) {
    const p = await c.newPage();
    p.on('pageerror', e => errors.push(e.message));
    p.on('dialog', d => d.accept());
    await p.goto('about:blank');
    await p.addInitScript(v => { try { localStorage.setItem('fleet-view-as', v); } catch (e) {} }, employee ? 'employee' : 'admin');
    // waitUntil load can hang if a service worker or leftover request never finishes.
    try { await p.goto(APP, { waitUntil: 'domcontentloaded', timeout: 30000 }); }
    catch (e) { await p.goto(APP, { waitUntil: 'domcontentloaded', timeout: 30000 }); }
    await p.waitForSelector('#tile-expired, .tabbar', { timeout: 30000 });
    await wait(300);
    return p;
  }
  async function arrive(p, want) {
    const norm = h => (h === '' || h === '#') ? '#/' : h;
    await until(p, w => { const h = location.hash || '#/'; return h === w; }, norm(want), 8000, 'arrive at ' + want);
    await wait(120);
  }
  const link = async (p, href) => { await p.evaluate(h => { const a = document.createElement('a'); a.setAttribute('href', h); document.body.appendChild(a); a.click(); a.remove(); }, href); await arrive(p, href); };
  const tab = async (p, href) => { await p.click('.tabbar a.tab[href="' + href + '"]'); await arrive(p, href); };
  const menu = async (p, href) => {
    await p.click('button.menu[data-act=menu]');
    await until(p, () => document.getElementById('nav').classList.contains('open'), null, 5000, 'menu open');
    await p.evaluate(h => { const a = document.querySelector('#nav a[href="' + h + '"]'); const d = a && a.closest('details'); if (d) d.open = true; }, href);
    await p.click('#nav a[href="' + href + '"]'); await arrive(p, href);
  };
  // Back until Home; returns { n, trail }
  async function presses(p, how) {
    let n = 0; const trail = [await hashOf(p)];
    while (!isHome(await hashOf(p)) && n < 15) {
      n++;
      const arrow = how === 'app' ? await p.$('#app-back') : null;
      // Locator click, not ElementHandle: a sync redraw can detach #app-back between query and click.
      if (arrow) await p.click('#app-back');
      else if (how === 'app') await p.click('.tabbar a.tab:first-child');   // top screens have no arrow: the Home tab is the in-app way
      else { try { await p.evaluate(() => history.back()); } catch (e) { /* leaving a page can destroy the context */ } }
      await wait(350);
      trail.push(await hashOf(p));
    }
    return { n, trail };
  }
  const U = ids;
  const scenarios = [
    ['tabs: Units, Binders, Loads, Safety, Units, then a unit', false, async p => { await tab(p, '#/units'); await tab(p, '#/binders'); await tab(p, '#/loads'); await tab(p, '#/cat/safety'); await tab(p, '#/units'); await link(p, '#/unit/' + U[0]); }],
    ['unit > binder > unit edit (item, sub-item, sub-sub-item)', false, async p => { await tab(p, '#/units'); await link(p, '#/unit/' + U[0]); await link(p, '#/binder/' + U[0]); await link(p, '#/unit/' + U[0] + '/edit'); await link(p, '#/binder/' + U[0]); }],
    ['side menu: Workers, Users, Settings, Units, Loads', false, async p => { await menu(p, '#/workers'); await menu(p, '#/users'); await menu(p, '#/settings'); await menu(p, '#/units'); await menu(p, '#/loads'); }],
    ['Dashboard tab bounce between sections', false, async p => { await tab(p, '#/units'); await tab(p, '#/'); await tab(p, '#/loads'); await tab(p, '#/'); await tab(p, '#/binders'); await tab(p, '#/'); await tab(p, '#/units'); }],
    ['loads month filter switched four times', false, async p => { await tab(p, '#/loads'); for (const m of ['2026-11', '2026-10', '2026-09', '2026-08']) await link(p, '#/loads?month=' + m); }],
    ['repairs: Home tile > Repairs > one unit > its binder', false, async p => { await link(p, '#/?cat=maintenance'); await link(p, '#/repairs'); await link(p, '#/repairs?unit=' + U[0]); await link(p, '#/binder/' + U[0]); }],
    ['item to another section (unit, then Loads tab, then Repairs)', false, async p => { await tab(p, '#/units'); await link(p, '#/unit/' + U[1]); await tab(p, '#/loads'); await link(p, '#/repairs'); }],
    ['employee view: tabs and an item', true, async p => { await tab(p, '#/loads'); await tab(p, '#/pretrip?kind=pre_trip'); await tab(p, '#/wallet-cards'); await tab(p, '#/loads'); await link(p, '#/load/new'); }],
  ];
  const rows = [];
  for (const [name, emp, steps] of scenarios) {
    for (const how of ['hw', 'app']) {
      const p = await fresh(emp);
      await steps(p);
      const r = await presses(p, how);
      rows.push({ name, how, n: r.n });
      console.log((how === 'hw' ? 'phone Back ' : 'in-app Back') + ' | ' + String(r.n).padStart(2) + ' presses | ' + name + '   ' + r.trail.join(' > '));
      ok(isHome(await hashOf(p)) && r.n <= MAX, '[' + (how === 'hw' ? 'phone' : 'in-app') + '] ' + name + ': Home in ' + r.n + ' Back press(es) (max ' + MAX + ')');
      if (how === 'hw') {
        // one more Back from Home leaves the app as before (nothing traps the user)
        try { await p.evaluate(() => history.back()); } catch (e) { /* leaving the app destroys the page context */ }
        await wait(500);
        if (!NOASSERT || true) ok(p.url() === 'about:blank', '[phone] ' + name + ': Back from Home leaves the app (not trapped)');
      }
      await p.close();
    }
  }
  const serious = errors.filter(m => !/ResizeObserver|favicon/i.test(m));
  ok(serious.length === 0, 'no page errors' + (serious.length ? ': ' + serious.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log('ALL ' + passed + ' BACK-DEPTH CHECKS DONE');
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
