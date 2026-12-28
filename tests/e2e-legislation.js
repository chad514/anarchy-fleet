// Legislation page: Safety menu, grouped official links, search, admin edit, driver read-only.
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

  await db.query(`insert into documents (id, category, title, body, link_url, jurisdiction, published, requires_signoff, audience, assigned_to, version) values
    ('a62e0001-0000-4000-8000-000000000002', 'legislation', 'Canada Labour Code', null, 'https://laws-lois.justice.gc.ca/eng/acts/L-2/', 'canada', true, false, 'all', '{}', 1),
    ('a62e0001-0000-4000-8000-00000000001f', 'legislation', 'Occupational Health and Safety Act', null, 'https://open.alberta.ca/publications/o02p2', 'alberta', true, false, 'all', '{}', 1),
    ('a62e0001-0000-4000-8000-000000000034', 'legislation', 'Workers Compensation Act', null, 'https://www.bclaws.gov.bc.ca/civix/document/id/complete/statreg/19001_00', 'bc', true, false, 'all', '{}', 1)`);

  await A.p.evaluate(() => __fleet.store.sync()); await synced(A.p);
  await go(A.p, '#/', '.tabbar');
  await A.p.click('.tabbar .tab[data-act=menu]');
  await A.p.waitForSelector('nav#nav.open');
  const menu = await A.p.evaluate(() => {
    const links = [].map.call(document.querySelectorAll('nav#nav a'), a => a.textContent.replace(/\s+/g, ' ').trim());
    const sds = links.findIndex(t => t.indexOf('SDS (WHMIS)') >= 0);
    const leg = links.findIndex(t => t === 'Legislation' || t.indexOf('Legislation') >= 0);
    return { sds, leg, after: sds >= 0 && leg === sds + 1 };
  });
  ok(menu.after, 'Legislation is in the Safety menu after SDS (WHMIS)');

  await go(A.p, '#/legislation', 'h1');
  await until(A.p, () => location.hash === '#/legislation' && document.body.innerText.indexOf('Canada Labour Code') >= 0, null, 15000, 'seeded legislation');
  const adminView = await A.p.evaluate(() => ({
    h1: (document.querySelector('h1') || {}).innerText,
    canada: document.body.innerText.indexOf('Canada (federal)') >= 0,
    alberta: document.body.innerText.indexOf('Alberta') >= 0,
    bc: document.body.innerText.indexOf('British Columbia') >= 0,
    add: !!document.getElementById('new-leg'),
    link: (document.querySelector('[data-leg] a[target=_blank]') || {}).href || '',
    edit: !!document.querySelector('a[href="#/legislation/a62e0001-0000-4000-8000-000000000002/edit"]')
  }));
  ok(adminView.h1 === 'Legislation', 'admin sees the Legislation page');
  ok(adminView.canada && adminView.alberta && adminView.bc, 'page is grouped by jurisdiction');
  ok(adminView.add && adminView.edit, 'admin can add and edit');
  ok(adminView.link.indexOf('laws-lois.justice.gc.ca') >= 0, 'title opens the official government URL');

  await A.p.fill('form[data-form=sf-leg-search] [name=s]', 'Workers Compensation');
  await A.p.click('form[data-form=sf-leg-search] button');
  await until(A.p, () => location.hash.indexOf('s=Workers') >= 0 && document.body.innerText.indexOf('Workers Compensation Act') >= 0 && document.body.innerText.indexOf('Canada Labour Code') < 0, null, 10000, 'search filter');
  ok(true, 'search filters the list');

  await go(A.p, '#/legislation/new', 'form[data-form=sf-leg]');
  await A.p.fill('form[data-form=sf-leg] [name=title]', 'Sample official link');
  await A.p.selectOption('form[data-form=sf-leg] [name=jurisdiction]', 'alberta');
  await A.p.fill('form[data-form=sf-leg] [name=link_url]', 'https://open.alberta.ca/publications/o02p2');
  await A.p.fill('form[data-form=sf-leg] [name=body]', 'Sample note');
  await A.p.click('form[data-form=sf-leg] button');
  await until(A.p, () => location.hash === '#/legislation' && document.body.innerText.indexOf('Sample official link') >= 0, null, 15000, 'admin add');
  await synced(A.p);
  ok(true, 'admin can add a legislation entry');

  const D = await mk();
  await login(D, 'sam@anarchy.test', 'Driver123!');
  await go(D.p, '#/legislation', 'h1');
  await until(D.p, () => document.body.innerText.indexOf('Canada Labour Code') >= 0, null, 15000, 'driver legislation');
  const driverView = await D.p.evaluate(() => ({
    add: !!document.getElementById('new-leg'),
    edit: !!document.querySelector('a[href*="/edit"]'),
    link: !!document.querySelector('[data-leg] a[target=_blank]'),
    sample: document.body.innerText.indexOf('Sample official link') >= 0
  }));
  ok(!driverView.add && !driverView.edit, 'driver is read-only');
  ok(driverView.link && driverView.sample, 'driver can open official links');
  await go(D.p, '#/legislation/new', 'body');
  await wait(400);
  const denied = await D.p.evaluate(() => document.body.innerText);
  ok(denied.indexOf('Admins only') >= 0, 'driver cannot open the add form');

  ok(errors.length === 0, 'no page errors: ' + errors.join('; '));
  await browser.close(); await db.end();
  console.log(passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
