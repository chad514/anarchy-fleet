// History entries linked to a work order open that WO; Back returns to the same history list.
// Invoice stays on the invoice; entries with no work order stay untappable.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const PGHOST = process.env.PGHOST || '/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 20000, what = 'condition') {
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 25000, 'synced');
};
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };
const hashOf = p => p.evaluate(() => location.hash || '#/');
const scrollY = p => p.evaluate(() => { const el = document.getElementById('page-scroll'); return el ? el.scrollTop : window.scrollY; });

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.work_order_costs, public.work_orders, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_log_costs, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const c = await browser.newContext(phone);
  const p = await c.newPage();
  p.on('pageerror', e => errors.push(e.message));
  p.on('dialog', d => d.accept());

  await go(p, '', 'form[data-form=login]');
  await p.click('text=Create an account');
  await p.fill('form[data-form=signup] [name=name]', 'Example Admin');
  await p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test');
  await p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await p.click('form[data-form=signup] button');
  await p.waitForSelector('text=Reminders', { timeout: 30000 });
  await synced(p);
  await go(p, '#/users', 'form[data-form=user-new]');
  await p.fill('form[data-form=user-new] [name=name]', 'Example Driver');
  await p.fill('form[data-form=user-new] [name=email]', 'driver@anarchy.test');
  await p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await p.click('form[data-form=user-new] button');
  await p.waitForSelector('text=Account created for Example Driver');
  await synced(p);
  const adminId = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;

  const unit = (await q("insert into units (unit_number, type, year, make, model, status, odometer) values ('T-05','truck',2018,'Kenworth','T800','active',412000) returning id"))[0].id;

  const logWo = (await q("insert into maintenance_logs (unit_id, entry_type, date, odometer, work_done, shop, file_paths, created_by, created_by_name) values ($1,'maintenance','2026-12-22',412000,'WO-0071 — Repaired: Broken tail light housing','In-house (our crew) - Bryce',$2,$3,'Example Admin') returning id", [unit, ['logs/placeholder/invoice-5828.pdf'], adminId]))[0].id;
  await db.query("update maintenance_logs set file_paths = $1 where id = $2", [['logs/' + logWo + '/invoice-5828.pdf'], logWo]);
  const wo71 = (await q("insert into work_orders (wo_number, unit_id, status, opened_on, completed_on, odometer, shop, notes, other_items, log_id, created_by, created_by_name) values (71,$1,'completed','2026-12-22','2026-12-22',412000,'In-house (our crew) - Bryce','Broken tail light housing','{Broken tail light housing}',$2,$3,'Example Admin') returning id", [unit, logWo, adminId]))[0].id;
  await db.query("insert into work_order_costs (id, parts_cost, labour_cost, shop_rate, gst_rate) values ($1, 40, 80, 80, 0.05)", [wo71]);
  await db.query("insert into maintenance_log_costs (id, cost) values ($1, 126)", [logWo]);

  const logText = (await q("insert into maintenance_logs (unit_id, entry_type, date, work_done, shop, created_by, created_by_name) values ($1,'maintenance','2026-12-18','WO-0072 — Other: Marker lamp','In-house (our crew)',$2,'Example Admin') returning id", [unit, adminId]))[0].id;
  const wo72 = (await q("insert into work_orders (wo_number, unit_id, status, opened_on, completed_on, shop, other_items, created_by, created_by_name) values (72,$1,'completed','2026-12-18','2026-12-18','In-house (our crew)','{Marker lamp}',$2,'Example Admin') returning id", [unit, adminId]))[0].id;

  const logPlain = (await q("insert into maintenance_logs (unit_id, entry_type, date, work_done, shop, created_by, created_by_name) values ($1,'note','2026-12-10','Washed the unit after a muddy lease road','Yard',$2,'Example Admin') returning id", [unit, adminId]))[0].id;

  for (let i = 0; i < 18; i++) {
    const day = String(28 - (i % 9)).padStart(2, '0');
    await db.query("insert into maintenance_logs (unit_id, entry_type, date, work_done, shop, created_by) values ($1,'note',$2,$3,'Yard',$4)", [unit, '2026-12-' + day, 'EXAMPLE filler history ' + (i + 1), adminId]);
  }

  await p.evaluate(() => __fleet.store.sync());
  await synced(p);

  await go(p, '#/rm-history', '#rmh-list');
  await until(p, () => document.querySelectorAll('.rmh-item').length >= 20, null, 15000, 'history entries');
  const woItem = p.locator('.rmh-item[data-log="' + logWo + '"]');
  const textItem = p.locator('.rmh-item[data-log="' + logText + '"]');
  const plainItem = p.locator('.rmh-item[data-log="' + logPlain + '"]');
  ok(await woItem.count() === 1 && await woItem.getAttribute('data-wo') === wo71, 'history entry linked by log_id is tappable and carries the work order id');
  ok(await textItem.count() === 1 && await textItem.getAttribute('data-wo') === wo72, 'history entry with only WO-#### in the text is linked by that number');
  ok(await plainItem.count() === 1 && !(await plainItem.getAttribute('data-wo')) && !(await plainItem.getAttribute('data-wo-open')), 'entry with no work order stays untappable');
  ok(await woItem.locator('a[data-file-link]').count() === 1 && /Invoice 5828/.test(await woItem.locator('a[data-file-link]').innerText()), 'the WO history entry still has the Invoice 5828 button');

  await woItem.locator('.rmh-work').scrollIntoViewIfNeeded();
  await wait(200);
  const before = await scrollY(p);
  await woItem.locator('.rmh-work').tap();
  await until(p, id => location.hash.indexOf('#/workorder/' + id) === 0 && /WO-0071/.test((document.querySelector('h1') || {}).textContent || ''), wo71, 15000, 'WO-0071 detail');
  let hh = await hashOf(p);
  ok(hh.indexOf('#/workorder/' + wo71) === 0, 'tapping the history entry opens that work order (' + hh + ')');
  ok(/WO-0071/.test(await p.evaluate(() => document.querySelector('h1').textContent)), 'the opened page is the existing work order detail view');
  ok(/Broken tail light housing/.test(await p.evaluate(() => document.querySelector('main').innerText)), 'WO detail shows the work from that order');

  await p.click('#app-back');
  await until(p, () => /^#\/rm-history/.test(location.hash) && !!document.querySelector('#rmh-list'), null, 15000, 'Back to history list');
  hh = await hashOf(p);
  ok(/^#\/rm-history/.test(hh) && await p.evaluate(() => !!document.querySelector('#rmh-list')), 'Back returns to the history list (' + hh + ')');
  await wait(250);
  const after = await scrollY(p);
  ok(before > 80, 'the history list was scrolled before opening the work order (' + before + ')');
  ok(Math.abs(after - before) < 40, 'Back keeps the history list scroll position (before ' + before + ', after ' + after + ')');
  ok(await p.locator('.rmh-item[data-log="' + logWo + '"]').count() === 1, 'the same history list is still on screen after Back');

  await woItem.locator('a[data-file-link]').tap();
  await wait(400);
  hh = await hashOf(p);
  ok(/^#\/rm-history/.test(hh), 'tapping Invoice 5828 does not open the work order (' + hh + ')');
  ok(await p.evaluate(() => !!document.querySelector('#rmh-list') && !/WO-0071/.test((document.querySelector('h1') || {}).textContent || '')), 'Invoice tap stays on the history list');

  const plainHash = await hashOf(p);
  await plainItem.locator('.rmh-work').tap();
  await wait(400);
  hh = await hashOf(p);
  ok(hh === plainHash && /^#\/rm-history/.test(hh), 'tapping an entry with no work order does not leave the history list (' + hh + ')');

  await textItem.locator('.rmh-work').tap();
  await until(p, id => location.hash.indexOf('#/workorder/' + id) === 0 && /WO-0072/.test((document.querySelector('h1') || {}).textContent || ''), wo72, 15000, 'WO-0072 from text');
  ok((await hashOf(p)).indexOf('#/workorder/' + wo72) === 0, 'WO-#### in the history text opens that work order');
  await p.click('#app-back');
  await until(p, () => /^#\/rm-history/.test(location.hash) && !!document.querySelector('#rmh-list'), null, 15000, 'Back from text-linked WO');

  await go(p, '#/unit/' + unit, '#log-history');
  const unitRow = p.locator('tr[data-log="' + logWo + '"]');
  ok(await unitRow.getAttribute('data-wo') === wo71, 'unit page history row linked to the work order is tappable');
  ok(!(await p.locator('tr[data-log="' + logPlain + '"]').getAttribute('data-wo')), 'unit page history row with no work order stays untappable');
  await unitRow.scrollIntoViewIfNeeded();
  await unitRow.locator('td').nth(0).tap();
  await until(p, id => location.hash.indexOf('#/workorder/' + id) === 0, wo71, 15000, 'WO from unit history');
  ok((await hashOf(p)).indexOf('#/workorder/' + wo71) === 0, 'tapping the unit history row opens the work order');
  await p.click('#app-back');
  await until(p, id => location.hash.indexOf('#/unit/' + id) === 0 && !!document.querySelector('#log-history'), unit, 15000, 'Back to unit history');
  ok((await hashOf(p)).indexOf('#/unit/' + unit) === 0, 'Back from the work order returns to the unit history');

  await go(p, '#/unit/' + unit, '#log-history');
  const inv = p.locator('tr[data-log="' + logWo + '"] a[data-file-link]');
  if (await inv.count()) {
    await inv.tap();
    await wait(400);
    ok((await hashOf(p)).indexOf('#/unit/' + unit) === 0, 'Invoice on the unit history row does not open the work order');
  }

  await c.close();
  const dc = await browser.newContext(phone);
  const d = await dc.newPage();
  d.on('pageerror', e => errors.push(e.message));
  d.on('dialog', dlg => dlg.accept());
  await go(d, '', 'form[data-form=login]');
  await d.fill('form[data-form=login] [name=email]', 'driver@anarchy.test');
  await d.fill('form[data-form=login] [name=password]', 'Driver123!');
  await d.click('form[data-form=login] button');
  await d.waitForSelector('.tabbar', { timeout: 30000 });
  await synced(d);
  await go(d, '#/rm-history', '#rmh-list');
  const dItem = d.locator('.rmh-item[data-log="' + logWo + '"]');
  ok(await dItem.getAttribute('data-wo') === wo71, 'driver sees the history entry linked to the work order');
  ok(await dItem.locator('a[data-file-link]').count() === 0, 'driver does not see the invoice attachment');
  ok(await d.evaluate(() => (__fleet.store.list('work_order_costs') || []).length === 0), 'driver phone holds no work_order_costs');
  await dItem.locator('.rmh-work').tap();
  await until(d, id => location.hash.indexOf('#/workorder/' + id) === 0, wo71, 15000, 'driver opens WO');
  const dText = await d.evaluate(() => document.querySelector('main').innerText);
  ok(/WO-0071/.test(dText), 'driver can open the work order from history');
  ok(!/\$126|\$40|\$80|GST|incl\. GST/i.test(dText), 'driver work order view shows no costs');
  await dc.close();

  ok(errors.length === 0, 'no page errors (' + errors.join('; ') + ')');
  await browser.close();
  await db.end();
  console.log(passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
