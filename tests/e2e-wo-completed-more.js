// Completed work orders: Show more (next 20) and a month picker. Admin and employee views, no costs for employees, works offline from local data.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT, SHOTS = process.env.SHOTS || '';
const PGHOST = process.env.PGHOST || '/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); }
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
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };
const shot = async (p, name) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.evaluate(() => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
    document.querySelectorAll('.tabbar').forEach(el => { el.dataset.wasDisp = el.style.display; el.style.display = 'none'; });
    if (!document.getElementById('example-ribbon')) {
      const r = document.createElement('div'); r.id = 'example-ribbon'; r.textContent = 'SAMPLE — EXAMPLE DATA, not the real fleet';
      r.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;background:#7c3aed;color:#fff;font:700 12px/1 sans-serif;text-align:center;padding:5px;letter-spacing:.03em';
      document.body.appendChild(r);
    }
  });
  await wait(400);
  await p.screenshot({ path: SHOTS + '/' + name + '.png' });
  await p.evaluate(() => {
    const r = document.getElementById('example-ribbon'); if (r) r.remove();
    document.querySelectorAll('[data-was-disp]').forEach(el => { el.style.display = el.dataset.wasDisp; delete el.dataset.wasDisp; });
  });
};

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.work_order_costs, public.work_orders, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Example Admin'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Example Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'driver@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Example Driver'); await synced(A.p);
  const admin = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;
  const unit = (await q("insert into units (unit_number, type, year, make, model, status, odometer) values ('T-101','truck',2021,'Kenworth','T880','active',412350) returning id"))[0].id;

  // 8 December 2026, 10 November, 10 October = 28 completed. Newest wo_number first.
  const months = [];
  for (let i = 0; i < 8; i++) months.push('2026-12-' + String(20 - i).padStart(2, '0'));
  for (let i = 0; i < 10; i++) months.push('2026-11-' + String(20 - i).padStart(2, '0'));
  for (let i = 0; i < 10; i++) months.push('2026-10-' + String(20 - i).padStart(2, '0'));
  const ids = [];
  for (let i = 0; i < months.length; i++) {
    const n = months.length - i; // WO-0028 newest December ... WO-0001 oldest October
    const row = (await q(
      "insert into work_orders (wo_number, unit_id, status, opened_on, completed_on, shop, other_items, created_by, created_by_name) values ($1,$2,'completed',$3,$3,'In-house (our crew)',$4,$5,'Example Admin') returning id",
      [n, unit, months[i], ['Oil & filter change'], admin]
    ))[0];
    ids.push(row.id);
  }
  await db.query("insert into work_order_costs (id, parts_cost, labour_cost, shop_rate, gst_rate) values ($1, 100, 50, 120, 0.05)", [ids[0]]);
  await db.query("insert into work_orders (wo_number, unit_id, status, opened_on, shop, other_items, created_by, created_by_name) values (29,$1,'open','2026-12-21','In-house (our crew)',$2,$3,'Example Admin')", [unit, ['Lights / wiring'], admin]);

  const P = await mk(phone);
  await go(P.p, '', 'form[data-form=login]');
  await P.p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test'); await P.p.fill('form[data-form=login] [name=password]', 'OwnerPass1!');
  await P.p.click('form[data-form=login] button'); await P.p.waitForSelector('.tabbar', { timeout: 30000 }); await synced(P.p);
  await P.p.evaluate(() => localStorage.setItem('fleet-colour-mode', 'dark'));
  await go(P.p, '#/workorders', '#wo-done-head');
  await P.p.reload(); await P.p.waitForSelector('#wo-done-head');
  await until(P.p, () => document.querySelectorAll('#wo-done-card .wo-row').length === 20, null, 15000, '20 completed rows');

  const def = await P.p.evaluate(() => ({
    theme: document.documentElement.getAttribute('data-theme'),
    head: document.getElementById('wo-done-head').innerText.replace(/\s+/g, ' ').trim(),
    n: document.querySelectorAll('#wo-done-card .wo-row').length,
    more: !!document.getElementById('wo-done-more'),
    opts: [...document.querySelectorAll('#wo-done-month option')].map(o => o.value + ':' + o.textContent),
    first: document.querySelector('#wo-done-card .wo-row b').textContent,
    money: /\$/.test(document.getElementById('wo-done-card').innerText),
    open: document.querySelectorAll('.wo-row').length
  }));
  ok(def.theme === 'dark', 'admin list is in dark mode');
  ok(def.head === 'Completed (latest 20)', 'default header is Completed (latest 20)');
  ok(def.n === 20 && def.more, 'default Completed list shows 20 rows and a Show more button');
  ok(def.opts[0] === 'all:All' && def.opts[1] === '2026-12:December 2026' && def.opts[2] === '2026-11:November 2026' && def.opts[3] === '2026-10:October 2026' && def.opts.length === 4, 'month picker is All plus months with completed work orders, newest first');
  ok(/WO-0028/.test(def.first), 'newest completed work order is first');
  ok(def.money, 'admin Completed list can show a dollar total');
  await P.p.evaluate(() => document.getElementById('wo-done-more').scrollIntoView({ block: 'center' }));
  await shot(P.p, 'default-show-more-dark-390');

  await P.p.click('#wo-done-more');
  await until(P.p, () => document.querySelectorAll('#wo-done-card .wo-row').length === 28, null, 10000, '28 completed rows');
  const more = await P.p.evaluate(() => ({
    head: document.getElementById('wo-done-head').innerText.replace(/\s+/g, ' ').trim(),
    n: document.querySelectorAll('#wo-done-card .wo-row').length,
    more: !!document.getElementById('wo-done-more'),
    last: [...document.querySelectorAll('#wo-done-card .wo-row b')].pop().textContent
  }));
  ok(more.n === 28 && !more.more, 'Show more loads the remaining completed work orders and hides the button');
  ok(more.head === 'Completed (latest 28)', 'header after Show more is Completed (latest 28)');
  ok(/WO-0001/.test(more.last), 'the oldest completed work order is now on the list');
  await P.p.evaluate(() => document.getElementById('wo-done-head').scrollIntoView());
  await shot(P.p, 'after-show-more-dark-390');

  await go(P.p, '#/workorders', '#wo-done-month');
  await P.p.evaluate(() => { const s = document.getElementById('wo-done-month'); s.size = s.options.length; s.scrollIntoView(); });
  await shot(P.p, 'month-filter-open-dark-390');
  await P.p.evaluate(() => { document.getElementById('wo-done-month').size = 0; });
  await P.p.selectOption('#wo-done-month', '2026-12');
  await until(P.p, () => /December 2026/.test((document.getElementById('wo-done-head') || {}).innerText || ''), null, 10000, 'December header');
  const dec = await P.p.evaluate(() => ({
    head: document.getElementById('wo-done-head').innerText.replace(/\s+/g, ' ').trim(),
    n: document.querySelectorAll('#wo-done-card .wo-row').length,
    more: !!document.getElementById('wo-done-more'),
    notes: [...document.querySelectorAll('#wo-done-card .rp-i-note')].map(el => el.textContent),
    month: document.getElementById('wo-done-month').value
  }));
  ok(dec.head === 'Completed - December 2026 (8)', 'month header is Completed - December 2026 (8)');
  ok(dec.n === 8 && !dec.more && dec.month === '2026-12', 'December filter lists the 8 December work orders');
  ok(dec.notes.every(t => /completed 2026-12-/.test(t)), 'every listed row was completed in December 2026');
  await P.p.evaluate(() => document.getElementById('wo-done-head').scrollIntoView());
  await shot(P.p, 'month-filter-applied-dark-390');

  await P.p.evaluate(() => localStorage.setItem('fleet-colour-mode', 'light'));
  await P.p.reload(); await P.p.waitForSelector('#wo-done-head');
  ok(await P.p.evaluate(() => document.documentElement.getAttribute('data-theme') !== 'dark' && document.getElementById('wo-done-month').value === '2026-12'), 'light mode keeps the December filter');

  await P.c.setOffline(true); await ctl('down');
  await P.p.evaluate(() => { location.hash = '#/workorders'; });
  await P.p.waitForSelector('#wo-done-more');
  await P.p.click('#wo-done-more');
  await until(P.p, () => document.querySelectorAll('#wo-done-card .wo-row').length === 28, null, 10000, 'offline show more');
  await P.p.selectOption('#wo-done-month', '2026-11');
  await until(P.p, () => /November 2026/.test((document.getElementById('wo-done-head') || {}).innerText || ''), null, 10000, 'offline November');
  const off = await P.p.evaluate(() => ({
    head: document.getElementById('wo-done-head').innerText.replace(/\s+/g, ' ').trim(),
    n: document.querySelectorAll('#wo-done-card .wo-row').length,
    local: __fleet.store.list('work_orders').filter(w => w.status === 'completed').length
  }));
  ok(off.local === 28 && off.n === 10 && off.head === 'Completed - November 2026 (10)', 'offline, Show more and the month filter use the local synced work orders');
  await P.c.setOffline(false); await ctl('up');

  const E = await mk(phone);
  await go(E.p, '', 'form[data-form=login]');
  await E.p.fill('form[data-form=login] [name=email]', 'driver@anarchy.test'); await E.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await E.p.click('form[data-form=login] button'); await E.p.waitForSelector('.tabbar', { timeout: 30000 }); await synced(E.p);
  await go(E.p, '#/workorders', '#wo-done-head');
  await until(E.p, () => document.querySelectorAll('#wo-done-card .wo-row').length === 20, null, 15000, 'driver 20 completed rows');
  const emp = await E.p.evaluate(() => ({
    head: document.getElementById('wo-done-head').innerText.replace(/\s+/g, ' ').trim(),
    more: !!document.getElementById('wo-done-more'),
    opts: document.querySelectorAll('#wo-done-month option').length,
    money: /\$/.test(document.querySelector('main').innerText),
    costs: __fleet.store.list('work_order_costs').length
  }));
  ok(emp.head === 'Completed (latest 20)' && emp.more && emp.opts === 4, 'employee view has the same Completed list, Show more, and month picker');
  ok(!emp.money && emp.costs === 0, 'employee Completed list shows no dollar amounts and the phone has no cost rows');
  await E.p.click('#wo-done-more');
  await until(E.p, () => document.querySelectorAll('#wo-done-card .wo-row').length === 28, null, 10000, 'driver show more');
  await E.p.selectOption('#wo-done-month', '2026-12');
  await until(E.p, () => /December 2026/.test((document.getElementById('wo-done-head') || {}).innerText || ''), null, 10000, 'driver December');
  const emp2 = await E.p.evaluate(() => ({
    head: document.getElementById('wo-done-head').innerText.replace(/\s+/g, ' ').trim(),
    n: document.querySelectorAll('#wo-done-card .wo-row').length,
    money: /\$/.test(document.querySelector('main').innerText)
  }));
  ok(emp2.head === 'Completed - December 2026 (8)' && emp2.n === 8 && !emp2.money, 'employee month filter matches admin and still shows no costs');

  ok(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
  console.log('ALL OK', passed);
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
