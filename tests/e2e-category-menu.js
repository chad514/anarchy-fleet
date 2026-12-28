// Category headers: tap the title for a landing page; tap the chevron to open or close the drop-down.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const PGHOST = process.env.PGHOST || '/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') {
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 20000, 'synced');
};
const go = async (p, hash, sel) => {
  if (!hash) await p.goto(APP);
  else {
    await p.evaluate(() => { const n = document.getElementById('nav'); if (n && n.classList.contains('open')) document.querySelector('.tabbar .tab[data-act=menu]')?.click(); });
    await p.evaluate(h => { location.hash = h; }, hash);
  }
  if (sel) await p.waitForSelector(sel, { timeout: 30000 });
};
const openMenu = async p => {
  await p.click('.tabbar .tab[data-act=menu]');
  await p.waitForSelector('nav#nav.open');
};

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  await db.query("delete from storage.objects; truncate public.acknowledgements, public.documents, public.bulletins, public.incidents, public.corrective_actions, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users;");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 844 } }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (who, email, pw) => { await go(who.p, '', 'form[data-form=login]'); await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button'); await who.p.waitForSelector('.tabbar', { timeout: 30000 }); await synced(who.p); };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Sam Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'sam@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Sam Driver'); await synced(A.p);

  await go(A.p, '#/', '.tabbar');
  await openMenu(A.p);
  const chevBox = await A.p.locator('.nav-drop[data-cat=safety] .nav-h-chev').boundingBox();
  ok(chevBox && chevBox.width >= 44 && chevBox.height >= 44, 'Safety chevron tap area is at least 44px');

  const closed = await A.p.evaluate(() => {
    const sec = document.querySelector('details.nav-drop[data-cat=safety]');
    const link = sec && sec.querySelector('a[href="#/legislation"]');
    return { open: !!(sec && sec.open), hidden: !link || getComputedStyle(link).display === 'none' || link.offsetParent === null, hash: location.hash || '#/' };
  });
  ok(!closed.open && closed.hidden, 'Safety drop-down starts closed on Home');

  await A.p.click('details.nav-drop[data-cat=safety] .nav-h-chev');
  await until(A.p, () => {
    const sec = document.querySelector('details.nav-drop[data-cat=safety]');
    const link = sec && sec.querySelector('a[href="#/legislation"]');
    return sec && sec.open && link && link.offsetParent !== null;
  }, null, 8000, 'Safety drop-down opened');
  const afterOpen = await A.p.evaluate(() => ({
    hash: location.hash || '#/',
    menu: document.getElementById('nav').classList.contains('open'),
    legislation: !!document.querySelector('details.nav-drop[data-cat=safety] a[href="#/legislation"]')
  }));
  ok(afterOpen.menu && (afterOpen.hash === '#/' || afterOpen.hash === ''), 'chevron opens the drop-down and leaves the page');
  ok(afterOpen.legislation, 'opened Safety drop-down still lists Legislation');

  await A.p.click('details.nav-drop[data-cat=safety] .nav-h-chev');
  await until(A.p, () => {
    const sec = document.querySelector('details.nav-drop[data-cat=safety]');
    const link = sec && sec.querySelector('a[href="#/legislation"]');
    return sec && !sec.open && (!link || link.offsetParent === null);
  }, null, 8000, 'Safety drop-down closed');
  ok(await A.p.evaluate(() => document.getElementById('nav').classList.contains('open')), 'chevron closes the drop-down and keeps the drawer open');

  await A.p.click('details.nav-drop[data-cat=safety] .nav-h-go');
  await until(A.p, () => location.hash === '#/cat/safety' && document.querySelector('h1') && document.querySelector('h1').innerText.trim() === 'Safety', null, 10000, 'Safety landing');
  const landing = await A.p.evaluate(() => {
    const tiles = [...document.querySelectorAll('#cat-landing a.cat-tile')].map(a => ({ href: a.getAttribute('href'), text: a.textContent.replace(/\s+/g, ' ').trim(), icon: !!a.querySelector('svg') }));
    return {
      menu: document.getElementById('nav').classList.contains('open'),
      tiles,
      legislation: tiles.some(t => t.href === '#/legislation' && t.text === 'Legislation' && t.icon),
      rates: tiles.some(t => t.href === '#/load-rates'),
      counts: document.querySelectorAll('#cat-landing .nav-n, #cat-landing b').length
    };
  });
  ok(!landing.menu, 'tapping the Safety header text closes the drawer');
  ok(landing.legislation, 'Safety landing lists Legislation with the menu icon and label');
  ok(!landing.rates, 'Safety landing does not list Loads & Billing items');
  ok(landing.counts === 0, 'landing tiles have no counts');
  ok(landing.tiles.length === 9, 'admin Safety landing has the nine Safety menu items');

  await A.p.click('#cat-landing a[href="#/legislation"]');
  await until(A.p, () => location.hash === '#/legislation', null, 10000, 'Legislation from landing');
  ok(true, 'Legislation tile opens the same route as the menu item');

  await go(A.p, '#/', '.tabbar');
  await A.p.click('#tab-safety');
  await until(A.p, () => location.hash === '#/cat/safety', null, 8000, 'Safety tab landing');
  ok(true, 'bottom-bar Safety opens the Safety landing page');

  await go(A.p, '#/cat/loads', '#cat-landing');
  const loads = await A.p.evaluate(() => [...document.querySelectorAll('#cat-landing a.cat-tile')].map(a => a.textContent.replace(/\s+/g, ' ').trim()));
  ok(loads.join('|') === 'Load tickets|Rates|Driver pay', 'admin Loads & Billing landing lists the menu items');

  const D = await mk();
  await login(D, 'sam@anarchy.test', 'Driver123!');
  await go(D.p, '#/cat/safety', '#cat-landing');
  const driver = await D.p.evaluate(() => {
    const tiles = [...document.querySelectorAll('#cat-landing a.cat-tile')].map(a => ({ href: a.getAttribute('href'), text: a.textContent.replace(/\s+/g, ' ').trim() }));
    return {
      legislation: tiles.some(t => t.href === '#/legislation' && t.text === 'Legislation'),
      rates: tiles.some(t => /Rates|Driver pay|Load tickets/.test(t.text) || t.href === '#/load-rates' || t.href === '#/driver-pay'),
      workers: tiles.some(t => t.href === '#/workers'),
      n: tiles.length
    };
  });
  ok(driver.legislation, 'driver Safety landing includes Legislation');
  ok(!driver.rates && !driver.workers, 'driver Safety landing hides admin-only items');
  ok(driver.n === 9, 'driver Safety landing has the same Safety menu items');

  await go(D.p, '#/cat/loads', 'body');
  await wait(400);
  ok(await D.p.evaluate(() => (location.hash === '#/' || location.hash === '') && document.body.innerText.indexOf('That menu was not found') >= 0), 'driver cannot open the admin Loads & Billing landing');

  ok(errors.length === 0, 'no page errors: ' + errors.join('; '));
  await browser.close(); await db.end();
  console.log(passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
