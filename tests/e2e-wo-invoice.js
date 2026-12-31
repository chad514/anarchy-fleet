// Sample test + screenshots for the work order shop invoice (Chad 2026-12-15): pick the repairs on a unit, price each line
// (part, qty, price, labour hours x shop rate), live subtotal / GST 5% / total, complete -> a PDF shop invoice is filed on the
// unit's repairs & maintenance history (maintenance_logs + maintenance_log_costs + safety-files logs/<log id>/invoice-WO-0001.pdf).
// Screens at phone 390x844 and desktop, light and dark. All data is made up. Env: APP_PORT API_PORT PGPORT PGHOST SHOTS FAKE_STORAGE_DIR.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT, SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
const STORE = process.env.FAKE_STORAGE_DIR || '/tmp/fake-storage';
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
// every screenshot carries a label so nobody mistakes the made-up data for the real fleet; full = whole page (the app frame unrolled)
const shot = async (p, name, full) => {
  await p.evaluate((full) => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
    document.querySelectorAll('.tabbar').forEach(el => { el.dataset.wasDisp = el.style.display; el.style.display = 'none'; });
    if (full) { const st = document.createElement('style'); st.id = 'shot-unframe'; st.textContent = 'html,body{height:auto!important;overflow:visible!important}#app{height:auto!important;display:block!important;overflow:visible!important}.page-scroll{overflow:visible!important;display:block!important}'; document.head.appendChild(st); }
    const r = document.createElement('div'); r.id = 'example-ribbon'; r.textContent = 'SAMPLE — EXAMPLE DATA, not the real fleet';
    r.style.cssText = 'position:' + (full ? 'relative' : 'fixed') + ';top:0;left:0;right:0;z-index:99999;background:#7c3aed;color:#fff;font:700 12px/1 sans-serif;text-align:center;padding:5px;letter-spacing:.03em';
    if (full) document.body.insertBefore(r, document.body.firstChild); else document.body.appendChild(r);
  }, !!full);
  await wait(500); await p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full });
  await p.evaluate(() => { ['example-ribbon', 'shot-unframe'].forEach(id => { const e = document.getElementById(id); if (e) e.remove(); }); document.querySelectorAll('[data-was-disp]').forEach(el => { el.style.display = el.dataset.wasDisp; delete el.dataset.wasDisp; }); });
};

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + (process.env.PGHOST || '/tmp') }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.work_order_costs, public.work_orders, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, DESK = { viewport: { width: 1280, height: 900 } };
  const mk = async (opts, dark) => {
    const c = await browser.newContext(Object.assign({}, opts)); if (dark) await c.addInitScript(() => { try { localStorage.setItem('fleet-colour-mode', 'dark'); } catch (e) { } });
    const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p };
  };
  const login = async (X, email, pw, sel) => { await go(X.p, '', 'form[data-form=login]'); await X.p.fill('form[data-form=login] [name=email]', email); await X.p.fill('form[data-form=login] [name=password]', pw); await X.p.click('form[data-form=login] button'); await X.p.waitForSelector(sel || '#tile-expired'); await synced(X.p); };

  // ---------- made-up fleet ----------
  const A = await mk(DESK, false);
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Example Admin'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Example Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'driver@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Example Driver'); await syncNow(A.p);
  const drv = (await q("select id from profiles where email='driver@anarchy.test'"))[0].id;
  const U = {};
  for (const [no, year, make, model, vin, plate, odo] of [['T-101', 2021, 'Kenworth', 'T880', 'EXAMPLE0VIN000101', 'EX-101', 412350], ['T-102', 2019, 'Peterbilt', '567', 'EXAMPLE0VIN000102', 'EX-102', 288000]]) {
    U[no] = (await q("insert into units (unit_number, type, year, make, model, vin, plate, province, status, odometer) values ($1,'truck',$2,$3,$4,$5,$6,'AB','active',$7) returning id", [no, year, make, model, vin, plate, odo]))[0].id;
  }
  const iso = off => { const d = new Date(); d.setDate(d.getDate() + off); return d.toISOString().slice(0, 10); };
  const pmA = (await q("insert into maintenance_schedules (unit_id, name, interval_km, last_done_date, last_done_km) values ($1,'Oil change & filters (PM-A)',25000,$2,385000) returning id", [U['T-101'], iso(-120)]))[0].id;
  await q("insert into maintenance_schedules (unit_id, name, interval_days, last_done_date) values ($1,'Grease & inspection (PM-B)',90,$2)", [U['T-101'], iso(-30)]);
  const D = {};
  for (const [k, unit, label, sev, note] of [['brake', 'T-101', 'Brake chamber leaking air (right front)', 'major', 'Hissing when brakes applied (example)'], ['marker', 'T-101', 'Lights and reflectors', 'minor', 'Two marker lights out (example)'], ['wiper', 'T-102', 'Wiper blade torn', 'minor', 'Driver side (example)']]) {
    D[k] = (await q("insert into defects (unit_id, item_key, item_label, severity, note, status, reported_by) values ($1,'repair_sheet',$2,$3,$4,'open',$5) returning id", [U[unit], label, sev, note, drv]))[0].id;
  }
  await db.query("update units set driver_id=$1 where id=$2", [drv, U['T-102']]);
  await syncNow(A.p);

  // ---------- 1. office: pick the repairs and price them ----------
  await go(A.p, '#/workorder/new?unit=' + U['T-101'], '#wo-form');
  ok(await A.p.locator('.wo-cm input').count() === 12 && await A.p.locator('.wo-def input').count() === 2 && await A.p.locator('.wo-sch input').count() === 2, 'the checklist shows T-101\'s 2 open defects, its 2 maintenance items and 12 common repairs');
  ok(await A.p.inputValue('[name=shop_rate]') === '', 'no default shop labour rate');
  ok(await A.p.locator('.wo-cost:visible').count() === 1, 'pricing rows show only for ticked repairs (just the empty typed-repair row so far)');
  const price = async (sfx, part, qty, pr, hrs) => { await A.p.fill('[name="lp_' + sfx + '"]', part); await A.p.fill('[name="lq_' + sfx + '"]', qty); await A.p.fill('[name="lu_' + sfx + '"]', pr); await A.p.fill('[name="lh_' + sfx + '"]', hrs); };
  await A.p.click('.wo-item:has(input[name="df_' + D.brake + '"])'); await price('d_' + D.brake, 'Brake chamber 30/30 (example)', '1', '189.95', '1.5');
  await A.p.click('.wo-item:has(input[name="df_' + D.marker + '"])'); await price('d_' + D.marker, 'LED marker light (example)', '2', '14.50', '0.5');
  await A.p.click('.wo-item:has(input[name="sc_' + pmA + '"])'); await price('s_' + pmA, 'Oil 15W-40 38 L + filters (example)', '1', '310', '1.5');
  await A.p.click('.wo-item:has(input[name="cm_1"])'); await A.p.selectOption('#wo-svc-type', ''); await price('c1', 'Chassis grease (example)', '1', '12', '0.5');
  await A.p.fill('[name=ot_0]', 'Replace mud flap'); await price('o0', 'Mud flap + hardware (example)', '1', '64.80', '0.5');
  await A.p.fill('[name=shop_rate]', '125');
  await A.p.fill('[name=odometer]', '412610'); await A.p.click('#wo-doneby label:has(input[value=outside])'); await A.p.fill('[name=shop]', 'In-house');   // v79: typed shop names are Outside shop (In-house is the Done by default)
  await A.p.fill('[name=notes]', 'EXAMPLE: chamber and slack adjuster checked, brakes adjusted. Marker lights replaced both sides.');
  // parts 189.95 + 29 + 310 + 12 + 64.80 = 605.75; labour 4.5 h x 125 = 562.50; sub 1168.25; GST 58.41; total 1226.66
  const tot = await A.p.evaluate(() => ['wo-parts', 'wo-labour', 'wo-sub', 'wo-gst', 'wo-total'].map(i => document.getElementById(i).textContent));
  ok(tot.join('|') === '$605.75|$562.50|$1,168.25|$58.41|$1,226.66', 'live totals: parts $605.75, labour 4.5 h x $125 = $562.50, subtotal $1,168.25, GST $58.41, total $1,226.66 (' + tot.join(' ') + ')');
  ok(await A.p.innerText('#lt_d_' + D.marker) === '$91.50', 'line amount = qty x price + hours x rate ($29 + $62.50 = $91.50)');
  await A.p.click('#wo-start'); await A.p.waitForFunction(() => /^#\/workorder\/[0-9a-f-]{36}$/.test(location.hash)); await A.p.waitForSelector('#wo-complete'); await synced(A.p);
  const woId = (await A.p.evaluate(() => location.hash)).split('/')[2];
  const woc = (await q('select * from work_order_costs where id=$1', [woId]))[0];
  ok(woc && woc.lines.length === 5 && Number(woc.shop_rate) === 125 && Number(woc.parts_cost) === 605.75 && Number(woc.labour_cost) === 562.5 && Number(woc.gst_rate) === 0.05, 'the priced lines, rate and totals are saved in the admin-only work_order_costs');
  const wo0 = (await q('select * from work_orders where id=$1', [woId]))[0];
  ok(wo0.other_items.join('|') === 'Grease chassis|Replace mud flap', 'the common repair and the typed repair are the work order\'s other lines');

  // ---------- 2. screens: the work order tab with repairs selected (4 looks) ----------
  const V = { 'phone-light': await mk(PHONE, false), 'phone-dark': await mk(PHONE, true), 'desktop-dark': await mk(DESK, true) };
  for (const k of Object.keys(V)) await login(V[k], 'owner@anarchy.test', 'OwnerPass1!');
  V['desktop-light'] = A;
  for (const k of Object.keys(V)) { await go(V[k].p, '#/workorder/' + woId, '#wo-complete'); await syncNow(V[k].p); await go(V[k].p, '#/workorder/' + woId, '#wo-complete'); await wait(300); await shot(V[k].p, 'wo-tab-repairs-selected-' + k, true); }
  ok(await V['phone-dark'].p.evaluate(() => document.documentElement.getAttribute('data-theme')) === 'dark', 'dark mode screens are really dark');
  ok(/\$1,226\.66/.test(await V['phone-light'].p.innerText('#wo-total')), 'a second device shows the same priced work order');

  // ---------- 3. complete -> shop invoice filed under repairs & maintenance ----------
  await A.p.click('#wo-complete'); await A.p.waitForSelector('#wo-done-msg'); await synced(A.p);
  const wo = (await q('select * from work_orders where id=$1', [woId]))[0];
  const log = (await q('select * from maintenance_logs where id=$1', [wo.log_id]))[0];
  const pdfPath = 'logs/' + log.id + '/invoice-WO-0001.pdf';
  ok(wo.status === 'completed' && log && log.unit_id === U['T-101'] && log.entry_type === 'maintenance' && log.shop === 'In-house' && log.odometer === 412610, 'completing made ONE maintenance_logs entry on T-101 (maintenance, In-house, odometer)');
  ok(log.file_paths.length === 1 && log.file_paths[0] === pdfPath, 'its file_paths holds the invoice PDF at logs/<log id>/invoice-WO-0001.pdf, like the Streamline invoices');
  ok(Number((await q('select cost from maintenance_log_costs where id=$1', [log.id]))[0].cost) === 1226.66, 'maintenance_log_costs has the total incl. GST ($1,226.66)');
  ok(!/\$/.test(log.work_done) && /WO-0001/.test(log.work_done) && /Replace mud flap/.test(log.work_done), 'the history text lists the work but no dollar amounts (drivers can read history text)');
  ok((await q("select count(*)::int n from storage.objects where bucket_id='safety-files' and name=$1", [pdfPath]))[0].n === 1, 'the PDF reached the private safety-files bucket');
  const pdf = fs.readFileSync(path.join(STORE, 'safety-files', pdfPath));
  ok(pdf.slice(0, 5).toString() === '%PDF-' && pdf.length > 5000, 'it is a real PDF (' + pdf.length + ' bytes)');
  fs.writeFileSync(SHOTS + '/invoice-WO-0001.pdf', pdf);
  const txt = execFileSync('pdftotext', ['-layout', SHOTS + '/invoice-WO-0001.pdf', '-']).toString();
  ok(/WORK ORDER/.test(txt) && /Anarchy Logistics Ltd/.test(txt) && /WO-0001/.test(txt) && /T-101/.test(txt) && /412,610 km/.test(txt) && /EXAMPLE0VIN000101/.test(txt), 'the PDF has the company, WORK ORDER, WO number, unit, VIN and odometer');
  ok(/Brake chamber leaking air/.test(txt) && /Replace mud flap/.test(txt) && /\$1,168\.25/.test(txt) && /\$58\.41/.test(txt) && /\$1,226\.66/.test(txt) && /4\.5 h x \$125\.00\/h/.test(txt) && /EXAMPLE: chamber/.test(txt), 'it lists every line, labour hours x rate, subtotal, GST 5%, total and the notes');
  execFileSync('pdftoppm', ['-r', '110', '-png', '-singlefile', '-f', '1', '-l', '1', SHOTS + '/invoice-WO-0001.pdf', SHOTS + '/invoice-WO-0001-page1']);
  ok(fs.existsSync(SHOTS + '/invoice-WO-0001-page1.png'), 'invoice page 1 rendered to PNG');

  for (const k of Object.keys(V)) { const p = V[k].p; await go(p, '#/workorder/' + woId, 'h1'); await syncNow(p); await go(p, '#/workorder/' + woId, '#wo-done-msg'); await wait(300); await shot(p, 'wo-completed-' + k, true); }
  ok(await A.p.locator('#wo-inv-link').count() === 1 && /\$1,226\.66/.test(await A.p.innerText('main')), 'the completed work order links the invoice PDF and shows the total');

  // ---------- 4. the unit's repairs & maintenance history lists the filed invoice ----------
  for (const k of Object.keys(V)) {
    const p = V[k].p; await go(p, '#/unit/' + U['T-101'] + '?log=' + log.id, '#log-history'); await wait(300);
    const row = await p.innerText('tr[data-log="' + log.id + '"]');
    ok(/Work order PDF/.test(row) && /\$1,226\.66/.test(row) && /WO-0001/.test(row), k + ': the history row shows WO-0001, the Work order PDF button and the cost');
    await p.evaluate(() => { const h = document.getElementById('log-history'); h.scrollIntoView({ block: 'start' }); });
    await shot(p, 'rm-history-' + k, false);
  }

  // ---------- 5. a driver: picks repairs too, never sees prices, the rate or the invoice ----------
  const E = await mk(PHONE, false); await login(E, 'driver@anarchy.test', 'Driver123!', '.todo-tile');
  ok(await E.p.evaluate(() => __fleet.store.list('work_order_costs').length + __fleet.store.list('maintenance_log_costs').length) === 0, 'the driver\'s phone holds no work order or history costs');
  await go(E.p, '#/workorder/' + woId, '#wo-done-msg'); let dt = await E.p.innerText('main');
  ok(!/\$/.test(dt) && await E.p.locator('#wo-inv-link, #wo-cost-form').count() === 0, 'the driver sees the completed WO-0001 without money and without the invoice');
  await go(E.p, '#/unit/' + U['T-101'], '#log-history'); dt = await E.p.innerText('tr[data-log="' + log.id + '"]');
  ok(!/\$/.test(dt) && !/invoice PDF/i.test(dt), 'the driver\'s history row has no cost and no invoice button');
  await go(E.p, '#/workorder/new?unit=' + U['T-102'], '#wo-form');
  await E.p.click('.wo-item:has(input[name="df_' + D.wiper + '"])'); await E.p.click('.wo-item:has(input[name="cm_7"])'); await E.p.fill('[name=ot_0]', 'Check washer pump');
  ok(await E.p.locator('.wo-cost, [name=shop_rate], #wo-totals').count() === 0, 'the driver\'s work order tab has no prices, rate or totals');
  await shot(E.p, 'driver-wo-tab-no-prices-phone-light', true);

  ok(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
  console.log('ALL OK', passed);
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
