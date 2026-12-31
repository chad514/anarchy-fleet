// Sample test + screenshots, round 4 (Chad 2026-12-15): Work orders in the phone bottom tab bar (admin + driver),
// GST / business number + company address in Settings (admin only), printed on the shop invoice header.
// All other data is made up. Env: APP_PORT API_PORT PGPORT PGHOST SHOTS FAKE_STORAGE_DIR.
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
const ribbon = async (p, full) => {
  await p.evaluate((full) => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
    if (full) { const st = document.createElement('style'); st.id = 'shot-unframe'; st.textContent = 'html,body{height:auto!important;overflow:visible!important}#app{height:auto!important;display:block!important;overflow:visible!important}.page-scroll{overflow:visible!important;display:block!important}'; document.head.appendChild(st); }
    const r = document.createElement('div'); r.id = 'example-ribbon'; r.textContent = 'SAMPLE — EXAMPLE DATA, not the real fleet';
    r.style.cssText = 'position:' + (full ? 'relative' : 'fixed') + ';top:0;left:0;right:0;z-index:99999;background:#7c3aed;color:#fff;font:700 12px/1 sans-serif;text-align:center;padding:5px;letter-spacing:.03em';
    if (full) document.body.insertBefore(r, document.body.firstChild); else document.body.appendChild(r);
  }, !!full);
};
const unribbon = p => p.evaluate(() => ['example-ribbon', 'shot-unframe'].forEach(id => { const e = document.getElementById(id); if (e) e.remove(); }));
const shot = async (p, name, full) => { await ribbon(p, full); await wait(500); await p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }); await unribbon(p); };

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + (process.env.PGHOST || '/tmp') }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.work_order_costs, public.work_orders, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const set0 = (await q('select gst_number, company_address from settings'))[0];
  ok(set0.gst_number === '729736512 RT0001' && set0.company_address === '9716 62 Ave\nGrande Prairie, AB, T8W 2J4', 'the migration pre-filled the GST number and address from Anarchy\'s own Nordic contractor invoices');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, DESK = { viewport: { width: 1280, height: 900 } };
  const mk = async (opts, dark) => {
    const c = await browser.newContext(Object.assign({}, opts)); if (dark) await c.addInitScript(() => { try { localStorage.setItem('fleet-colour-mode', 'dark'); } catch (e) { } });
    const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p };
  };
  const login = async (X, email, pw) => { await go(X.p, '', 'form[data-form=login]'); await X.p.fill('form[data-form=login] [name=email]', email); await X.p.fill('form[data-form=login] [name=password]', pw); await X.p.click('form[data-form=login] button'); await X.p.waitForSelector('#tile-expired, #tile-pretrip, .tabbar'); await synced(X.p); };

  // ---------- made-up fleet ----------
  const A = await mk(DESK, false);
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Example Admin'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Example Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'driver@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Example Driver'); await syncNow(A.p);
  const drv = (await q("select id from profiles where email='driver@anarchy.test'"))[0].id;
  const U = (await q("insert into units (unit_number, type, year, make, model, vin, plate, province, status, odometer) values ('T-101','truck',2021,'Kenworth','T880','EXAMPLE0VIN000101','EX-101','AB','active',412350) returning id"))[0].id;
  await q("insert into units (unit_number, type, year, make, model, status, odometer, driver_id) values ('T-102','truck',2019,'Peterbilt','567','active',288000,$1)", [drv]);
  const pmA = (await q("insert into maintenance_schedules (unit_id, name, interval_km, last_done_date, last_done_km) values ($1,'Oil change & filters (PM-A)',25000,current_date - 120,385000) returning id", [U]))[0].id;
  const D = {};
  for (const [k, label, sev] of [['brake', 'Brake chamber leaking air (right front)', 'major'], ['marker', 'Lights and reflectors', 'minor']]) {
    D[k] = (await q("insert into defects (unit_id, item_key, item_label, severity, status, reported_by) values ($1,'repair_sheet',$2,$3,'open',$4) returning id", [U, label, sev, drv]))[0].id;
  }
  await syncNow(A.p);

  // ---------- 1. bottom tab bar on a 390 px phone ----------
  const tabs = p => p.evaluate(() => [...document.querySelectorAll('.tabbar .tab')].map(t => { const s = t.querySelector('span'), r = t.getBoundingClientRect(); return { text: t.innerText.replace(/\s+/g, ' ').trim(), w: r.width, right: r.right, clip: s ? s.scrollWidth > s.clientWidth + 1 : false, h: r.height }; }));
  const P = { 'admin-light': await mk(PHONE, false), 'admin-dark': await mk(PHONE, true), 'driver-light': await mk(PHONE, false), 'driver-dark': await mk(PHONE, true) };
  for (const k of Object.keys(P)) await login(P[k], k.startsWith('admin') ? 'owner@anarchy.test' : 'driver@anarchy.test', k.startsWith('admin') ? 'OwnerPass1!' : 'Driver123!');
  for (const k of Object.keys(P)) {
    const p = P[k].p; await go(p, '#/', '.tabbar'); await wait(400);
    const t = await tabs(p), labels = t.map(x => x.text.replace(/ \d+$/, ''));
    ok(t.length === 7 && labels.indexOf('Work orders') >= 0 && labels[labels.length - 1] === 'Menu', k + ': the bottom bar has 7 items including Work orders: ' + labels.join(' · '));
    ok(t.every(x => !x.clip && x.right <= 390.5) && Math.abs(t[0].w - 390 / 7) < 1.5, k + ': every label fits in its ' + Math.round(t[0].w) + ' px tab, nothing cut off');
    if (k.endsWith('dark')) ok(await p.evaluate(() => document.documentElement.getAttribute('data-theme')) === 'dark', k + ': dark mode is on');
    await shot(p, 'tabbar-' + k, false);
    await p.click('#tab-workorders'); await p.waitForFunction(() => location.hash === '#/workorders'); await p.waitForSelector('h1');
    ok(/Work orders/.test(await p.innerText('h1')) && await p.evaluate(() => document.querySelector('#tab-workorders').classList.contains('on')), k + ': tapping Work orders opens the Work orders page and highlights the tab');
  }
  // narrow phones (360, 320 px)
  for (const wpx of [360, 320]) {
    const N = await mk({ viewport: { width: wpx, height: 740 }, isMobile: true, hasTouch: true }, false); await login(N, 'owner@anarchy.test', 'OwnerPass1!');
    const t = await tabs(N.p); ok(t.every(x => !x.clip && x.right <= wpx + 0.5), wpx + ' px wide: all 7 labels still fit (' + t.map(x => x.text).join(' · ') + ')');
    await N.c.close();
  }

  // ---------- 2. Settings fields (admin only) ----------
  await go(A.p, '#/settings', 'form[data-form=settings]');
  ok(await A.p.inputValue('[name=gst_number]') === '729736512 RT0001' && await A.p.inputValue('[name=company_address]') === '9716 62 Ave\nGrande Prairie, AB, T8W 2J4', 'Settings shows the GST / business number and company address');
  const order = await A.p.evaluate(() => [...document.querySelectorAll('form[data-form=settings] [name]')].map(e => e.name));
  ok(order.indexOf('gst_number') > order.indexOf('company_name') && order.indexOf('gst_number') < order.indexOf('window_1_days'), 'the two fields sit in Company & branding, next to the company name');
  await A.p.evaluate(() => document.querySelector('[name=gst_number]').scrollIntoView({ block: 'center' }));
  await shot(A.p, process.env.SETTINGS_SHOT || 'settings-gst-address-desktop-light', false);
  await A.p.fill('[name=gst_number]', '729736512 RT0001 '); await A.p.click('form[data-form=settings] button[type=submit], form[data-form=settings] button:not([type])'); await A.p.waitForFunction(() => /Settings saved/.test(document.body.innerText)); await syncNow(A.p);
  ok((await q('select gst_number from settings'))[0].gst_number === '729736512 RT0001', 'saving Settings keeps the GST number');
  const E = await mk(PHONE, false); await login(E, 'driver@anarchy.test', 'Driver123!');
  await go(E.p, '#/settings', 'main'); await wait(500);
  ok(await E.p.locator('[name=gst_number], [name=company_address]').count() === 0, 'a driver cannot open Settings, so cannot see or change the fields');

  // ---------- 3. invoice with the header details ----------
  await go(A.p, '#/workorder/new?unit=' + U, '#wo-form');
  const price = async (sfx, part, qty, pr, hrs) => { await A.p.fill('[name="lp_' + sfx + '"]', part); await A.p.fill('[name="lq_' + sfx + '"]', qty); await A.p.fill('[name="lu_' + sfx + '"]', pr); await A.p.fill('[name="lh_' + sfx + '"]', hrs); };
  await A.p.click('.wo-item:has(input[name="df_' + D.brake + '"])'); await price('d_' + D.brake, 'Brake chamber 30/30 (example)', '1', '189.95', '1.5');
  await A.p.click('.wo-item:has(input[name="df_' + D.marker + '"])'); await price('d_' + D.marker, 'LED marker light (example)', '2', '14.50', '0.5');
  await A.p.click('.wo-item:has(input[name="sc_' + pmA + '"])'); await price('s_' + pmA, 'Oil 15W-40 38 L + filters (example)', '1', '310', '1.5');
  await A.p.click('.wo-item:has(input[name="cm_1"])'); await A.p.selectOption('#wo-svc-type', ''); await price('c1', 'Chassis grease (example)', '1', '12', '0.5');
  await A.p.fill('[name=ot_0]', 'Replace mud flap'); await price('o0', 'Mud flap + hardware (example)', '1', '64.80', '0.5');
  await A.p.fill('[name=shop_rate]', '125'); await A.p.fill('[name=odometer]', '412610'); await A.p.click('#wo-doneby label:has(input[value=outside])'); await A.p.fill('[name=shop]', 'In-house');   // v79: typed shop names are Outside shop (In-house is the Done by default)
  await A.p.fill('[name=notes]', 'EXAMPLE: chamber and slack adjuster checked, brakes adjusted. Marker lights replaced both sides.');
  await A.p.click('#wo-start'); await A.p.waitForFunction(() => /^#\/workorder\/[0-9a-f-]{36}$/.test(location.hash)); await A.p.waitForSelector('#wo-complete'); await synced(A.p);
  const woId = (await A.p.evaluate(() => location.hash)).split('/')[2];
  await A.p.click('#wo-complete'); await A.p.waitForSelector('#wo-done-msg'); await synced(A.p);
  const wo = (await q('select * from work_orders where id=$1', [woId]))[0];
  const log = (await q('select * from maintenance_logs where id=$1', [wo.log_id]))[0];
  const pdfPath = log.file_paths.find(p => /\/invoice-WO-/.test(p));
  ok(pdfPath === 'logs/' + log.id + '/invoice-WO-0001.pdf', 'completing filed the Anarchy work order PDF at ' + pdfPath);
  fs.copyFileSync(path.join(STORE, 'safety-files', pdfPath), SHOTS + '/invoice-WO-0001.pdf');
  const txt = execFileSync('pdftotext', ['-layout', SHOTS + '/invoice-WO-0001.pdf', '-']).toString();
  ok(/9716 62 Ave/.test(txt) && /Grande Prairie, AB, T8W 2J4/.test(txt) && /GST #: 729736512 RT0001/.test(txt), 'the invoice header prints the company address and GST number from Settings');
  fs.mkdirSync('/tmp/r4', { recursive: true });
  execFileSync('pdftoppm', ['-r', '110', '-png', '-singlefile', '-f', '1', '-l', '1', SHOTS + '/invoice-WO-0001.pdf', '/tmp/r4/inv-page1']);

  // blank settings -> nothing printed (no made-up values)
  await db.query("update settings set gst_number = null, company_address = null");
  await syncNow(A.p);
  await go(A.p, '#/workorder/' + woId, '#wo-cost-form'); await A.p.click('#wo-cost-save'); await A.p.waitForFunction(() => /Costs saved/.test(document.body.innerText)); await synced(A.p);
  const log2 = (await q('select * from maintenance_logs where id=$1', [wo.log_id]))[0];
  const pdf2 = log2.file_paths.find(p => /\/invoice-WO-/.test(p));
  const txt2 = execFileSync('pdftotext', ['-layout', path.join(STORE, 'safety-files', pdf2), '-']).toString();
  ok(!/GST #/.test(txt2) && !/9716/.test(txt2) && /Repairs & maintenance/.test(txt2), 'with the fields blank, the invoice header leaves the GST number and address off');
  await db.query("update settings set gst_number = '729736512 RT0001', company_address = E'9716 62 Ave\\nGrande Prairie, AB, T8W 2J4'");

  // ---------- 4. repairs & maintenance history ----------
  const V = { 'phone-light': P['admin-light'], 'phone-dark': P['admin-dark'], 'desktop-light': A, 'desktop-dark': await mk(DESK, true) };
  await login(V['desktop-dark'], 'owner@anarchy.test', 'OwnerPass1!');
  for (const k of Object.keys(V)) {
    const p = V[k].p; await syncNow(p); await go(p, '#/unit/' + U + '?log=' + log.id, '#log-history'); await wait(400);
    const row = await p.innerText('tr[data-log="' + log.id + '"]');
    ok(/Work order PDF/.test(row) && /\$1,226\.66/.test(row), k + ': the history row shows the Work order PDF and the total');
    await p.evaluate(() => document.getElementById('log-history').scrollIntoView({ block: 'start' }));
    await shot(p, 'rm-history-' + k, false);
  }

  ok(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
  console.log('ALL OK', passed);
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
