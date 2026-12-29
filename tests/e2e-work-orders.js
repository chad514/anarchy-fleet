// Sample test + screenshots for "Work orders": start a work order on a unit, tick the open defects and due maintenance items being fixed,
// fill in who/costs/photo, complete it, and see the defects repaired, the services reset and ONE history entry with the cost.
// All data is made up (units, defects, shop). Env: APP_PORT API_PORT PGPORT PGHOST SHOTS. Run against tests/fake-supabase.js on isolated ports.
const { chromium } = require('playwright-core');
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
// every screenshot carries a label so nobody mistakes the made-up data for the real fleet
const shot = async (p, name, full) => {
  await p.evaluate((full) => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
    document.querySelectorAll('.tabbar').forEach(el => { el.dataset.wasDisp = el.style.display; el.style.display = 'none'; });
    if (full && !document.getElementById('shot-unframe')) { const st = document.createElement('style'); st.id = 'shot-unframe'; st.textContent = 'html,body{height:auto!important;overflow:visible!important}#app{height:auto!important;display:block!important;overflow:visible!important}.page-scroll{overflow:visible!important;display:block!important}'; document.head.appendChild(st); }
    if (full) document.querySelectorAll('body *').forEach(el => { const ps = getComputedStyle(el).position; if (ps === 'fixed' || ps === 'sticky') { el.dataset.wasPos = ps; el.style.position = 'static'; } });
    if (!document.getElementById('example-ribbon')) { const r = document.createElement('div'); r.id = 'example-ribbon'; r.textContent = 'SAMPLE — EXAMPLE DATA, not the real fleet'; r.style.cssText = 'position:' + (full ? 'relative' : 'fixed') + ';top:0;left:0;right:0;z-index:99999;background:#7c3aed;color:#fff;font:700 12px/1 sans-serif;text-align:center;padding:5px;letter-spacing:.03em'; if (full) document.body.insertBefore(r, document.body.firstChild); else document.body.appendChild(r); }
  }, !!full);
  await wait(500); await p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full });
  await p.evaluate(() => { const r = document.getElementById('example-ribbon'); if (r) r.remove(); document.querySelectorAll('[data-was-pos]').forEach(el => { el.style.position = ''; delete el.dataset.wasPos; }); const us = document.getElementById('shot-unframe'); if (us) us.remove(); document.querySelectorAll('[data-was-disp]').forEach(el => { el.style.display = el.dataset.wasDisp; delete el.dataset.wasDisp; }); });
};
const iso = off => { const d = new Date(); d.setDate(d.getDate() + off); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

(async () => {
  const PGHOST = process.env.PGHOST || '/tmp';
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.work_order_costs, public.work_orders, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const phone = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

  // ---------- made-up fleet ----------
  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Example Admin'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Example Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'driver@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Example Driver'); await syncNow(A.p);
  const drv = (await q("select id from profiles where email='driver@anarchy.test'"))[0].id;
  const U = {};
  for (const [no, type, year, make, model, odo] of [['T-101', 'truck', 2021, 'Kenworth', 'T880', 412350], ['T-102', 'truck', 2019, 'Peterbilt', '567', 288000], ['TR-301', 'trailer', 2020, 'Aspen', 'Tri-axle', null]]) {
    U[no] = (await q("insert into units (unit_number, type, year, make, model, status, odometer) values ($1,$2,$3,$4,$5,'active',$6) returning id", [no, type, year, make, model, odo]))[0].id;
  }
  const sch = {};
  for (const [key, unit, name, ikm, idays, ldate, lkm] of [
    ['oil', 'T-101', 'Oil change & filters (PM-A)', 25000, null, iso(-120), 385000], ['grease', 'T-101', 'Grease & inspection (PM-B)', null, 90, iso(-100), null],
    ['annual', 'T-101', 'Annual safety inspection', null, 365, iso(-300), null], ['trans', 'T-101', 'Transmission fluid', 100000, null, iso(-200), 360000], ['oil102', 'T-102', 'Oil change & filters (PM-A)', 25000, null, iso(-30), 280000]]) {
    sch[key] = (await q("insert into maintenance_schedules (unit_id, name, interval_km, interval_days, last_done_date, last_done_km) values ($1,$2,$3,$4,$5,$6) returning id", [U[unit], name, ikm, idays, ldate, lkm]))[0].id;
  }
  const insp = (await q("insert into inspections (kind, unit_id, driver_id, driver_name, items, result, certified) values ('pre_trip',$1,$2,'Example Driver','[]','major',true) returning id", [U['T-101'], drv]))[0].id;
  const D = {};
  for (const [key, unit, inspId, label, sev, note] of [['brake', 'T-101', insp, 'Brake chamber leaking air (right front)', 'major', 'Hissing when brakes applied'], ['marker', 'T-101', insp, 'Lights and reflectors', 'minor', 'Left marker light out'],
    ['mirror', 'T-101', null, 'Passenger mirror loose', 'minor', null], ['other102', 'T-102', null, 'Wipers streak', 'minor', null]]) {
    D[key] = (await q("insert into defects (inspection_id, unit_id, item_key, item_label, severity, note, status, reported_by) values ($1,$2,$3,$4,$5,$6,'open',$7) returning id", [inspId, U[unit], inspId ? 'x' : 'repair_sheet', label, sev, note, drv]))[0].id;
  }
  await db.query("update units set driver_id=$1 where id=$2", [drv, U['T-102']]);
  await syncNow(A.p);

  // ---------- 1. the Start work order buttons ----------
  await go(A.p, '#/repairs', '#repair-sheet');
  ok(await A.p.locator('#wo-start-btn').count() === 1, 'Repairs needed page has a Start work order button for the office');
  await A.p.click('.rp-tile[data-unit="' + U['T-101'] + '"]'); await A.p.waitForSelector('#rp-unit');
  ok(await A.p.locator('#rp-unit #wo-start-btn').count() === 1 && /unit=/.test(await A.p.getAttribute('#rp-unit #wo-start-btn', 'href')), 'the open unit panel has a Start work order button that carries the unit');
  await go(A.p, '#/unit/' + U['T-101'], '#unit-start-wo');
  ok(await A.p.locator('#unit-workorders').count() === 1 && /No work orders on this unit yet/.test(await A.p.innerText('#unit-workorders + .card')), 'the unit page has a Start work order button and an (empty) Work orders list');
  const menuLinks = await A.p.evaluate(() => [...document.querySelectorAll('#nav a')].map(a => a.getAttribute('href')));
  ok(menuLinks.indexOf('#/workorders') >= 0, 'the office menu has Work orders under Equipment');

  // ---------- 2. start: pick the unit, then tick what is being fixed ----------
  const P = await mk(phone);
  await go(P.p, '', 'form[data-form=login]'); await P.p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test'); await P.p.fill('form[data-form=login] [name=password]', 'OwnerPass1!');
  await P.p.click('form[data-form=login] button'); await P.p.waitForSelector('#tile-expired'); await synced(P.p);
  await go(P.p, '#/repairs?unit=' + U['T-101'], '#rp-unit'); await P.p.evaluate(() => document.getElementById('rp-unit').scrollIntoView());
  await shot(P.p, 'wo-01-repairs-start-phone');
  await P.p.click('#rp-unit #wo-start-btn'); await P.p.waitForSelector('#wo-form');
  ok(await P.p.inputValue('#wo-unit') === U['T-101'], 'Start work order from a unit opens with that unit already picked');
  await P.p.selectOption('#wo-unit', ''); await P.p.waitForFunction(() => !document.getElementById('wo-form'));
  ok(await P.p.locator('#wo-form').count() === 0, 'with no unit picked there is no checklist yet');
  await P.p.selectOption('#wo-unit', U['T-101']); await P.p.waitForSelector('#wo-form');
  const items = await P.p.evaluate(() => ({ defs: [...document.querySelectorAll('.wo-def input')].map(i => i.name), due: [...document.querySelectorAll('.wo-sec:nth-of-type(3) .wo-sch')].length, all: [...document.querySelectorAll('.wo-sch input')].map(i => i.name), more: document.querySelectorAll('.wo-more .wo-sch').length, ticked: document.querySelectorAll('.wo-item input:checked').length, text: document.getElementById('wo-form').innerText }));
  ok(items.defs.length === 3 && items.defs.indexOf('df_' + D.other102) < 0, 'the picker lists only T-101\'s 3 open defects (not T-102\'s)');
  ok(items.all.length === 4 && items.more === 2, 'all 4 T-101 services are there: 2 due/overdue up top, 2 not-yet-due under "Other scheduled services"');
  ok(/Oil change & filters \(PM-A\)[\s\S]*Expired \/ overdue/.test(items.text) && /2,350 km over/.test(items.text), 'the overdue oil change says how far over it is');
  ok(items.ticked === 0, 'nothing is ticked by default');
  ok(await P.p.inputValue('[name=odometer]') === '412350', 'odometer starts from the unit\'s current reading');
  await shot(P.p, 'wo-02-picker-empty-phone', true);

  // ---------- 3. tick items, fill it in, start ----------
  await P.p.click('.wo-item:has(input[name="df_' + D.brake + '"])'); await P.p.click('.wo-item:has(input[name="df_' + D.marker + '"])');
  await P.p.click('.wo-item:has(input[name="sc_' + sch.oil + '"])'); await P.p.click('.wo-item:has(input[name="sc_' + sch.grease + '"])');
  await P.p.fill('[name=ot_0]', 'Replace wiper blades'); await P.p.click('#wo-add-other'); await P.p.fill('[name=ot_1]', 'Top up washer fluid');
  await P.p.fill('[name=odometer]', '412500'); await P.p.click('#wo-doneby label:has(input[value=outside])'); await P.p.fill('[name=shop]', 'Example Truck Repair Ltd (example)');
  await P.p.fill('[name=notes]', 'Chamber replaced, lines checked for leaks. Drained and refilled with 15W-40.');
  await shot(P.p, 'wo-03-picker-ticked-phone', true);
  await P.p.click('#wo-start'); await P.p.waitForFunction(() => /^#\/workorder\/[0-9a-f-]{36}$/.test(location.hash));
  const woId = (await P.p.evaluate(() => location.hash)).split('/')[2];
  await P.p.waitForSelector('#wo-complete'); await synced(P.p);
  let wo = (await q('select * from work_orders'))[0];
  ok(wo.id === woId && wo.status === 'open' && wo.wo_number === 1 && wo.unit_id === U['T-101'] && wo.shop === 'Example Truck Repair Ltd (example)' && wo.odometer === 412500, 'work order WO-0001 saved as open on T-101 with shop and odometer');
  ok(wo.defect_ids.length === 2 && wo.defect_ids.indexOf(D.brake) >= 0 && wo.defect_ids.indexOf(D.marker) >= 0 && wo.schedule_ids.length === 2 && wo.other_items.length === 2 && wo.other_items[0] === 'Replace wiper blades', 'it holds the 2 picked defects, 2 picked services and 2 "other" lines');
  ok((await q("select count(*)::int n from defects where status='repaired'"))[0].n === 0 && (await q("select count(*)::int n from maintenance_logs"))[0].n === 0, 'starting a work order changes nothing on the unit yet (no defect repaired, no history entry)');
  ok(/WO-0001/.test(await P.p.innerText('h1')) && /Open/.test(await P.p.innerText('h1')), 'the open work order page shows WO-0001 · Open');

  // ---------- 4. costs + photo, save ----------
  ok(await P.p.inputValue('[name=shop_rate]') === '', 'there is no default shop labour rate (blank until the office types one)');
  await P.p.fill('[name="lp_d_' + D.brake + '"]', 'Brake chamber (example part)'); await P.p.fill('[name="lq_d_' + D.brake + '"]', '1'); await P.p.fill('[name="lu_d_' + D.brake + '"]', '1840.50'); await P.p.fill('[name="lh_d_' + D.brake + '"]', '8');
  ok(/\$1,840\.50/.test(await P.p.innerText('#wo-sub')) && /rate not set/.test(await P.p.innerText('#wo-totals')), 'with no labour rate, the hours are not priced yet (subtotal = parts only, "rate not set")');
  await P.p.fill('[name=shop_rate]', '120');
  ok(/\$2,800\.50/.test(await P.p.innerText('#wo-sub')) && /\$140\.03/.test(await P.p.innerText('#wo-gst')) && /\$2,940\.53/.test(await P.p.innerText('#wo-total')) && /\$2,800\.50/.test(await P.p.innerText('#lt_d_' + D.brake)), 'line amount, subtotal ($2,800.50), GST 5% ($140.03) and total ($2,940.53) update live as parts / hours / rate are typed');
  await P.p.setInputFiles('[data-wo-photo="' + woId + '"]', __dirname + '/fixtures/defect-photo.jpg'); await P.p.waitForSelector('#wo-new-thumbs img.thumb');
  await P.p.click('#wo-save'); await P.p.waitForFunction(() => /saved\./.test(document.body.innerText) && document.querySelectorAll('#wo-thumbs img').length >= 1); await synced(P.p);
  wo = (await q('select * from work_orders'))[0];
  const woc = (await q('select * from work_order_costs where id=$1', [wo.id]))[0];
  ok(woc && Number(woc.parts_cost) === 1840.5 && Number(woc.labour_cost) === 960 && Number(woc.shop_rate) === 120 && woc.lines.length === 6 && woc.lines.find(l => l.key === 'd:' + D.brake).hours === 8 && wo.file_paths.length === 1 && /^repairs\/.+\/wo-1\.jpg$/.test(wo.file_paths[0]), 'costs and the photo saved on the open work order');
  ok((await q("select count(*)::int n from storage.objects where name = $1", [wo.file_paths[0]]))[0].n === 1, 'the photo reached storage');
  // the list shows it, the unit page shows it
  await go(P.p, '#/workorders', '.wo-row'); ok(/WO-0001 · T-101/.test(await P.p.innerText('.wo-row')) && /Open/.test(await P.p.innerText('.wo-row')), 'Work orders list shows it as open');
  await go(P.p, '#/workorder/' + woId, '#wo-complete'); await shot(P.p, 'wo-04-filled-work-order-phone', true);

  // ---------- 5. complete ----------
  await P.p.click('#wo-complete'); await P.p.waitForSelector('#wo-done-msg'); await synced(P.p);
  wo = (await q('select * from work_orders'))[0];
  ok(wo.status === 'completed' && wo.completed_on && wo.log_id, 'work order completed, with the history entry linked');
  const logs = await q('select * from maintenance_logs');
  ok(logs.length === 1 && logs[0].id === wo.log_id && logs[0].entry_type === 'maintenance' && logs[0].unit_id === U['T-101'] && logs[0].odometer === 412500 && logs[0].shop === 'Example Truck Repair Ltd (example)', 'exactly ONE maintenance-history entry was made, on T-101, with the odometer and shop');
  ok(/WO-0001/.test(logs[0].work_done) && /Brake chamber/.test(logs[0].work_done) && /Lights and reflectors/.test(logs[0].work_done) && /Oil change/.test(logs[0].work_done) && /Replace wiper blades/.test(logs[0].work_done) && /Chamber replaced/.test(logs[0].work_done), 'the entry lists every item and the notes');
  ok(Number((await q('select cost from maintenance_log_costs where id=$1', [logs[0].id]))[0].cost) === 2940.53, 'the total incl. GST ($2,940.53) is on the history entry (private cost table, as before)');
  ok(logs[0].file_paths.length === 2 && logs[0].file_paths[0] === wo.file_paths[0] && logs[0].file_paths[1] === 'logs/' + logs[0].id + '/invoice-WO-0001.pdf', 'the shop invoice photo and the Anarchy work order PDF (logs/<log id>/invoice-WO-0001.pdf) are on the history entry');
  ok((await q("select count(*)::int n from storage.objects where bucket_id='safety-files' and name=$1", [logs[0].file_paths[1]]))[0].n === 1, 'the invoice PDF reached the private safety-files bucket');
  const defs = await q('select id, status, repaired_at::text, repair_note, repaired_by, log_id from defects');
  const dd = k => defs.find(r => r.id === D[k]);
  ok(dd('brake').status === 'repaired' && dd('marker').status === 'repaired' && dd('brake').log_id === logs[0].id && dd('marker').log_id === logs[0].id && dd('brake').repaired_at === iso(0) && /WO-0001/.test(dd('brake').repair_note), 'both picked defects are now repaired, dated today, tied to the history entry');
  ok(dd('mirror').status === 'open' && dd('other102').status === 'open', 'the defect that was not picked (and T-102\'s) are still open');
  const ss = await q('select id, last_done_date::text, last_done_km from maintenance_schedules');
  const sc = k => ss.find(r => r.id === sch[k]);
  ok(sc('oil').last_done_date === iso(0) && sc('oil').last_done_km === 412500 && sc('grease').last_done_date === iso(0), 'both picked services were reset: last done = today (oil change also at 412,500 km)');
  ok(sc('annual').last_done_date === iso(-300) && sc('trans').last_done_km === 360000 && sc('oil102').last_done_km === 280000, 'services that were not picked (and T-102\'s) did not move');
  ok((await q('select odometer from units where id=$1', [U['T-101']]))[0].odometer === 412500, 'the unit odometer moved up to 412,500');
  ok((await q("select count(*)::int n from defect_repair_costs"))[0].n === 0, 'no per-defect cost rows were invented (the cost lives on the one history entry)');
  const body = await P.p.innerText('main');
  ok(/Work order completed/.test(body) && /3 items done|4 items done|5 items done|6 items done/.test(body) && /\$2,940\.53/.test(body) && await P.p.locator('#wo-inv-link').count() === 1, 'the completed page says what happened, the total and links the invoice PDF');
  ok(await P.p.locator('.wo-done-list li').count() === 6 && (await P.p.locator('.wo-done-list li').allInnerTexts()).filter(t => /^✅/.test(t)).length === 6, 'the completed page ticks all 6 items (2 defects, 2 services, 2 other)');
  ok(await P.p.locator('#wo-form').count() === 0, 'a completed work order is read-only (no form)');
  await shot(P.p, 'wo-05-completed-phone', true);

  // ---------- 6. the unit page: history, defects, due dates ----------
  await P.p.click('#wo-history'); await P.p.waitForSelector('#unit-workorders');
  const unitText = await P.p.innerText('main');
  ok(/Work orders\s*\(1\)/i.test(unitText) && /WO-0001/.test(unitText), 'T-101 now lists WO-0001 under Work orders');
  ok(await P.p.locator('tr[data-log="' + logs[0].id + '"]').count() === 1 && /\$2,940\.53/.test(await P.p.innerText('tr[data-log="' + logs[0].id + '"]')) && /Work order PDF/.test(await P.p.innerText('tr[data-log="' + logs[0].id + '"]')) && /Shop invoice/.test(await P.p.innerText('tr[data-log="' + logs[0].id + '"]')), 'the unit\'s repairs & maintenance history has the entry with its cost, the Work order PDF and the shop invoice');
  ok(await P.p.locator('.dnd-msg.big').count() === 0 && await P.p.locator('[data-defect="' + D.mirror + '"]').count() === 1, 'T-101 is no longer flagged do-not-drive; only the un-picked mirror defect is still listed open');
  await P.p.evaluate(() => document.getElementById('unit-workorders').scrollIntoView()); await shot(P.p, 'wo-06-unit-page-phone');
  await P.p.evaluate(() => document.querySelector('tr[data-log]').scrollIntoView()); await shot(P.p, 'wo-07-unit-history-phone');
  // starting another one on the same unit offers only what is still open
  await go(P.p, '#/workorder/new?unit=' + U['T-101'], '#wo-form');
  const again = await P.p.evaluate(() => ({ defs: document.querySelectorAll('.wo-def').length, due: document.querySelectorAll('.wo-sch').length }));
  ok(again.defs === 1 && again.due === 4 && await P.p.locator('.wo-more .wo-sch').count() === 4, 'a second work order on T-101 offers only the 1 defect still open, and the services are no longer due');

  // ---------- 7. nothing but "Start" with no items; cancel ----------
  await P.p.click('#wo-start'); await P.p.waitForFunction(() => /Tick at least one item/.test(document.body.innerText));
  ok((await q('select count(*)::int n from work_orders'))[0].n === 1, 'a work order with nothing ticked is refused');
  await P.p.click('.wo-item:has(input[name="df_' + D.mirror + '"])'); await P.p.click('#wo-start'); await P.p.waitForSelector('#wo-cancel'); await synced(P.p);
  ok((await q("select wo_number from work_orders where status='open'"))[0].wo_number === 2, 'the second work order is WO-0002');
  await P.p.click('#wo-cancel'); await P.p.waitForSelector('text=cancelled'); await synced(P.p);
  ok((await q("select status from work_orders where wo_number=2"))[0].status === 'cancelled' && (await q("select status from defects where id=$1", [D.mirror]))[0].status === 'open', 'cancelling WO-0002 leaves the mirror defect open and unchanged');

  // ---------- 8. desktop view ----------
  await go(A.p, '#/workorders', 'h1'); await syncNow(A.p); await A.p.waitForSelector('.wo-row'); ok(await A.p.locator('.wo-row').count() === 1, 'the desktop (a second device) downloads the work order and lists WO-0001 as completed'); await shot(A.p, 'wo-08-list-desktop');

  // ---------- 9. drivers: available too, but never the dollar amounts ----------
  const E = await mk(phone);
  await go(E.p, '', 'form[data-form=login]'); await E.p.fill('form[data-form=login] [name=email]', 'driver@anarchy.test'); await E.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await E.p.click('form[data-form=login] button'); await E.p.waitForSelector('.todo-tile'); await synced(E.p);
  ok(await E.p.evaluate(() => __fleet.store.list('work_orders').length) >= 1, 'the driver\'s phone received the work orders');
  ok(await E.p.evaluate(() => __fleet.store.list('work_order_costs').length) === 0, 'the driver\'s phone received NO work order costs');
  ok(await E.p.evaluate(() => [...document.querySelectorAll('#nav a')].some(a => a.getAttribute('href') === '#/workorders')), 'the driver\'s menu has Work orders');
  await go(E.p, '#/unit/' + U['T-101'], '#unit-start-wo'); ok(await E.p.locator('#unit-workorders').count() === 1, 'the driver\'s unit page has the Start work order button and the Work orders list');
  await go(E.p, '#/repairs?unit=' + U['T-102'], '#rp-unit'); ok(await E.p.locator('#wo-start-btn').count() >= 1, 'the driver\'s Repairs needed page has a Start work order button');

  // list: sees the office's work orders, no money
  await go(E.p, '#/workorders', '.wo-row');
  let dt = await E.p.innerText('main');
  ok(/WO-0001/.test(dt) && /opened by Example Admin/.test(dt) && !/\$/.test(dt), 'the driver sees the office\'s WO-0001 with who opened it, and no dollar amounts');
  await go(E.p, '#/workorder/' + woId, '#wo-done-msg');
  dt = await E.p.innerText('main');
  ok(!/\$/.test(dt) && await E.p.locator('#wo-cost-form').count() === 0 && !/Parts/.test(dt), 'the completed WO-0001 shows the driver no parts / labour / total and no cost form');

  // start one: my unit first
  await go(E.p, '#/workorder/new', '#wo-unit');
  const groups = await E.p.evaluate(() => [...document.querySelectorAll('#wo-unit optgroup')].map(g => g.label + ': ' + [...g.children].map(o => o.textContent.split(' — ')[0]).join(',')));
  ok(groups.length === 2 && /^My unit: T-102$/.test(groups[0]) && /Other units: .*T-101/.test(groups[1]), 'the unit picker lists the driver\'s own unit first: ' + JSON.stringify(groups));
  await E.p.evaluate(() => { const s = document.getElementById('wo-unit'); s.size = s.querySelectorAll('option').length + s.querySelectorAll('optgroup').length; });
  await shot(E.p, 'drv-01-start-unit-picker-phone');
  await E.p.evaluate(() => { document.getElementById('wo-unit').size = 0; });
  await E.p.selectOption('#wo-unit', U['T-102']); await E.p.waitForSelector('#wo-form');
  ok(await E.p.locator('[name=shop_rate], [name^=lq_], [name^=lu_], [name^=lh_], .wo-cost, #wo-total').count() === 0, 'the driver\'s form has no cost fields (no rate, qty, price, hours or totals)');
  ok(await E.p.locator('.wo-cm input').count() === 12, 'the driver can tick common repairs too');
  ok(await E.p.locator('.wo-def input').count() === 1 && await E.p.locator('#wo-no-sched').count() === 0, 'T-102: its 1 open defect is listed and its one schedule is there');
  await E.p.click('.wo-item:has(input[name="df_' + D.other102 + '"])');
  await E.p.fill('[name=ot_0]', 'Replace cabin air filter');
  await E.p.fill('[name=odometer]', '288400'); await E.p.click('#wo-doneby label:has(input[value=outside])'); await E.p.fill('[name=shop]', 'In-house');   // v79: typed shop names are Outside shop (In-house is the Done by default)
  await E.p.fill('[name=notes]', 'Wiper blades replaced, washer jets cleaned.');
  await E.p.setInputFiles('[data-wo-photo="new"]', __dirname + '/fixtures/defect-photo.jpg'); await E.p.waitForSelector('#wo-new-thumbs img.thumb');
  await shot(E.p, 'drv-02-start-filled-phone', true);
  await E.p.click('#wo-start'); await E.p.waitForFunction(() => /^#\/workorder\/[0-9a-f-]{36}$/.test(location.hash)); await E.p.waitForSelector('#wo-complete'); await synced(E.p);
  const dwoId = (await E.p.evaluate(() => location.hash)).split('/')[2];
  let dwo = (await q('select * from work_orders where id=$1', [dwoId]))[0];
  ok(dwo.status === 'open' && dwo.created_by === drv && dwo.wo_number === 3 && dwo.unit_id === U['T-102'] && dwo.defect_ids.length === 1 && dwo.other_items.length === 1 && dwo.file_paths.length === 1, 'the driver started WO-0003 on T-102 (saved to the server, photo uploaded)');

  // unit with no schedules: short hint, no admin link for the driver
  await go(E.p, '#/workorder/new?unit=' + U['TR-301'], '#wo-form');
  ok(/No maintenance schedules set up for this unit/.test(await E.p.innerText('#wo-no-sched')) && await E.p.locator('#wo-no-sched a').count() === 0, 'a unit with no maintenance schedules shows "No maintenance schedules set up for this unit" (driver: no add link)');
  await shot(E.p, 'drv-03-no-schedules-phone', true);
  await go(P.p, '#/workorder/new?unit=' + U['TR-301'], '#wo-form');
  ok(/No maintenance schedules set up for this unit/.test(await P.p.innerText('#wo-no-sched')) && await P.p.locator('#wo-no-sched a').count() === 1, 'the office sees the same hint with a link to add schedules');

  // driver completes own
  await go(E.p, '#/workorder/' + dwoId, '#wo-complete');
  await E.p.click('#wo-complete'); await E.p.waitForSelector('#wo-done-msg'); await synced(E.p);
  dwo = (await q('select * from work_orders where id=$1', [dwoId]))[0];
  ok(dwo.status === 'completed' && dwo.log_id, 'the driver completed their own work order');
  ok((await q('select status from defects where id=$1', [D.other102]))[0].status === 'repaired', 'its picked defect is repaired');
  const dlogs = await q('select * from maintenance_logs where id=$1', [dwo.log_id]);
  ok(dlogs.length === 1 && /WO-0003/.test(dlogs[0].work_done) && dlogs[0].created_by === drv && dlogs[0].shop === 'In-house', 'one history entry was added to T-102 by the driver');
  ok((await q('select count(*)::int n from work_order_costs where id=$1', [dwoId]))[0].n === 0 && (await q('select count(*)::int n from maintenance_log_costs where id=$1', [dwo.log_id]))[0].n === 0, 'no cost rows were created by the driver');
  dt = await E.p.innerText('main');
  ok(!/\$/.test(dt) && /by Example Driver/.test(dt), 'the driver\'s completed view shows who opened it and no dollar amounts');
  await shot(E.p, 'drv-04-completed-phone', true);
  await go(E.p, '#/unit/' + U['T-102'], '#unit-workorders'); dt = await E.p.innerText('main');
  ok(/WO-0003/.test(dt) && !/\$/.test(dt), 'the driver\'s unit page lists WO-0003 without money');
  await E.p.evaluate(() => document.getElementById('unit-workorders').scrollIntoView()); await shot(E.p, 'drv-05-unit-page-phone');

  // a driver cannot change a work order someone else started (the office's open WO-0002 was cancelled; make an open admin one)
  await go(A.p, '#/workorder/new?unit=' + U['TR-301'], '#wo-form');
  await A.p.fill('[name=ot_0]', 'Check trailer lights'); await A.p.click('#wo-start'); await A.p.waitForFunction(() => /^#\/workorder\/[0-9a-f-]{36}$/.test(location.hash)); await syncNow(A.p);
  const awoId = (await A.p.evaluate(() => location.hash)).split('/')[2];
  await syncNow(E.p); await go(E.p, '#/workorder/' + awoId, 'h1');
  ok(await E.p.locator('#wo-form').count() === 0 && /started by Example Admin/.test(await E.p.innerText('#wo-others-note')), 'a driver opening an office-started open work order gets a read-only view');

  // ---------- 10. office adds costs to the driver-completed work order ----------
  await go(A.p, '#/workorder/' + dwoId, '#wo-cost-form'); await syncNow(A.p);
  ok(await A.p.locator('#wo-inv-none').count() === 1 && await A.p.inputValue('#wo-cost-form [name=shop_rate]') === '120', 'a driver-completed work order has no invoice yet; the rate field offers the last rate the office typed ($120)');
  await A.p.fill('#wo-cost-form [name=lq_x0]', '1'); await A.p.fill('#wo-cost-form [name=lu_x0]', '45'); await A.p.fill('#wo-cost-form [name=lh_x1]', '0.5');
  ok(/\$110\.25/.test(await A.p.innerText('#wo-total')), 'live total on the office cost form ($105 + GST = $110.25)');
  await A.p.click('#wo-cost-save'); await A.p.waitForFunction(() => /Costs saved/.test(document.body.innerText)); await syncNow(A.p);
  const dc = (await q('select * from work_order_costs where id=$1', [dwoId]))[0];
  ok(dc && Number(dc.parts_cost) === 45 && Number(dc.labour_cost) === 60, 'the office added costs ($45 parts + 0.5 h x $120 labour) to the work order the driver completed');
  ok(Number((await q('select cost from maintenance_log_costs where id=$1', [dwo.log_id]))[0].cost) === 110.25, 'the total incl. GST ($110.25) is on the unit\'s history entry');
  const dlog2 = (await q('select file_paths from maintenance_logs where id=$1', [dwo.log_id]))[0];
  ok(dlog2.file_paths.some(p => p === 'logs/' + dwo.log_id + '/invoice-WO-0003.pdf'), 'saving the costs filed the Anarchy work order PDF on the driver\'s history entry');
  ok(/\$110\.25/.test(await A.p.innerText('main')) && await A.p.locator('#wo-inv-link').count() === 1, 'the office view of the completed work order shows the total and the invoice');
  await A.p.setViewportSize({ width: 412, height: 915 }); await wait(400); await shot(A.p, 'adm-01-driver-completed-with-costs-phone', true);
  await go(E.p, '#/workorder/' + dwoId, '#wo-done-msg'); await syncNow(E.p);
  ok(!/\$/.test(await E.p.innerText('main')) && await E.p.evaluate(() => __fleet.store.list('work_order_costs').length) === 0, 'after the office added costs, the driver still sees none and their phone has no cost rows');
  await shot(E.p, 'drv-06-completed-after-office-costs-phone', true);

  ok(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
  console.log('ALL OK', passed);
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
