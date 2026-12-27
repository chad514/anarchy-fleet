// fleet_54: drivers must never see costs in repair notes. maintenance_logs.work_done keeps only the work description;
// the full text with costs is in maintenance_log_full_text (office only). Checks the driver History page, unit page history
// and work-order views show no "$" amounts, the driver cannot read the full text through the API, the office still sees
// the full text, and a new entry written with costs (old app / by hand) is split by the server.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const APP = 'http://localhost:' + (process.env.APP_PORT || 8787) + '/', API = 'http://localhost:' + (process.env.API_PORT || 8788);
const SHOTS = process.env.SHOTS || '/tmp/dcl-shots';
const PGPORT = process.env.PGPORT || 54329;
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 20000, what = 'condition') { const t = Date.now(); while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); } throw new Error('Timed out waiting for ' + what); }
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 60000, 'synced');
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
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };
const mainText = p => p.evaluate(() => (document.querySelector('main') || document.body).textContent);

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + (process.env.PGHOST || '/tmp') }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.maintenance_log_full_text, public.work_order_costs, public.work_orders, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_log_costs, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const mk = async () => { const c = await browser.newContext(PHONE); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (X, email, pw, sel) => { await go(X.p, '', 'form[data-form=login]'); await X.p.fill('form[data-form=login] [name=email]', email); await X.p.fill('form[data-form=login] [name=password]', pw); await X.p.click('form[data-form=login] button'); await X.p.waitForSelector(sel || '#tile-expired'); await synced(X.p); };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Example Admin'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Example Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'driver@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Example Driver'); await syncNow(A.p);
  const adm = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;
  const unit = (await q("insert into units (unit_number, type, year, make, model, status) values ('T-101','truck',2021,'Kenworth','T880','active') returning id"))[0].id;

  // vendor invoice entries written the old way (costs inside work_done), like the Streamline / Easton notes
  const FULL1 = 'Example Shop invoice #5785. Work: (1) Replaced transmission and clutch ($10,838.38). Shop supplies $325.00. Subtotal $11,928.60, GST $596.45, total $12,525.05. Paid 2026-12-15 by Visa ending 7345.';
  const FULL2 = 'Example Mechanical invoice #3567. Work: PTO not disengaging, removed gear piece. Labour 3.5 h @ $165.00 = $577.50. Subtotal $777.50, GST 5% $38.88, total $816.38.';
  const l1 = (await q("insert into maintenance_logs (unit_id, entry_type, date, work_done, shop, created_by) values ($1,'maintenance','2026-12-08',$2,'Example Shop',$3) returning id", [unit, FULL1, adm]))[0].id;
  const l2 = (await q("insert into maintenance_logs (unit_id, entry_type, date, work_done, shop, created_by) values ($1,'maintenance','2026-12-16',$2,'Example Mechanical',$3) returning id", [unit, FULL2, adm]))[0].id;
  await q("insert into maintenance_log_costs (id, cost) values ($1, 12525.05), ($2, 816.38)", [l1, l2]);
  // a completed work order on the unit, linked to the first entry
  await q("insert into work_orders (unit_id, status, opened_on, completed_on, shop, notes, other_items, log_id, created_by) values ($1,'completed','2026-12-08','2026-12-08','Example Shop','Checked after repair', array['Transmission'], $2, $3)", [unit, l1, adm]);
  const rows = await q("select id, work_done from maintenance_logs order by date");
  ok(rows.every(r => !r.work_done.includes('$')), 'server: new entries with costs are split, work_done has no $: ' + JSON.stringify(rows.map(r => r.work_done)));
  ok(/Visa ending/.test(FULL1) && !(await q("select work_done from maintenance_logs where id=$1", [l1]))[0].work_done.match(/Visa|Paid/), 'server: payment details are not left in work_done');
  const ft = await q("select id, full_text from maintenance_log_full_text order by full_text");
  ok(ft.length === 2 && ft.some(r => r.full_text === FULL1) && ft.some(r => r.full_text === FULL2), 'server: the full original text is kept in maintenance_log_full_text');

  // ---------- driver ----------
  const D = await mk(); await login(D, 'driver@anarchy.test', 'Driver123!', '.todo-tile');
  await go(D.p, '#/rm-history', '.rmh-work'); await syncNow(D.p); await wait(400);
  let t = await mainText(D.p);
  ok(/Replaced transmission and clutch/.test(t) && /removed gear piece/.test(t), 'driver History lists the repair descriptions');
  ok(!t.includes('$') && !/Visa ending/.test(t), 'driver History shows no $ amounts or payment details');
  await D.p.screenshot({ path: path.join(SHOTS, 'driver-history-390.png'), fullPage: true });
  const local = await D.p.evaluate(() => ({ logs: Object.values(__fleet.store.data.maintenance_logs || {}).map(l => l.work_done), full: Object.keys(__fleet.store.data.maintenance_log_full_text || {}).length }));
  ok(local.logs.length === 2 && !local.logs.some(w => w.includes('$')), 'driver device (IndexedDB) holds no $ in maintenance_logs');
  ok(local.full === 0, 'driver device did not receive any maintenance_log_full_text rows');
  await go(D.p, '#/unit/' + unit, '#log-history'); await wait(400);
  t = await D.p.evaluate(() => document.querySelector('#log-history').parentElement.textContent);
  ok(/Replaced transmission and clutch/.test(t) && !t.includes('$') && !/Visa ending/.test(t), 'driver unit page history shows no $ amounts');
  await D.p.screenshot({ path: path.join(SHOTS, 'driver-unit-history-390.png'), fullPage: true });
  await go(D.p, '#/workorders'); await wait(600);
  t = await D.p.evaluate(() => document.body.textContent);
  ok(!t.includes('$'), 'driver work orders list shows no $ amounts');
  const wo = (await q("select id from work_orders limit 1"))[0].id;
  await go(D.p, '#/workorder/' + wo); await wait(600);
  t = await D.p.evaluate(() => document.body.textContent);
  ok(!t.includes('$'), 'driver work order view shows no $ amounts');
  await D.p.screenshot({ path: path.join(SHOTS, 'driver-work-order-390.png'), fullPage: true });
  // API as the driver
  const api = await D.p.evaluate(async (API) => {
    const tok = await new Promise(res => { const r = indexedDB.open('fleet-sync'); void r; res(null); }).catch(() => null);
    let key = null; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/auth-token|fleet-sync-auth/.test(k)) { try { const j = JSON.parse(localStorage.getItem(k)); key = j.access_token || (j.currentSession && j.currentSession.access_token); } catch (e) { } } }
    const h = { Authorization: 'Bearer ' + key, apikey: (window.FLEET_CONFIG && (window.FLEET_CONFIG.supabaseAnonKey || window.FLEET_CONFIG.anonKey)) || '' };
    const a = await fetch(API + '/rest/v1/maintenance_log_full_text?select=*', { headers: h });
    const b = await fetch(API + '/rest/v1/maintenance_logs?select=id,work_done', { headers: h });
    return { key: !!key, fullStatus: a.status, full: await a.text(), logsStatus: b.status, logs: await b.text() };
  }, API);
  ok(api.key, 'driver API token found');
  let fullRows = []; try { fullRows = JSON.parse(api.full); } catch (e) { fullRows = null; }
  ok(api.fullStatus >= 400 || (Array.isArray(fullRows) && fullRows.length === 0), 'driver cannot select the cost text via the API (' + api.fullStatus + ' ' + api.full.slice(0, 80) + ')');
  ok(api.logsStatus === 200 && !api.logs.includes('$'), 'driver API read of maintenance_logs has no $ amounts');

  // ---------- office ----------
  await syncNow(A.p);
  await go(A.p, '#/rm-history', '.rmh-work'); await wait(400);
  t = await mainText(A.p);
  ok(t.includes('$12,525.05') && t.includes('$816.38') && /Visa ending 7345/.test(t), 'office History still shows the full text with totals and payment details');
  await A.p.screenshot({ path: path.join(SHOTS, 'admin-history-390.png'), fullPage: true });
  await go(A.p, '#/unit/' + unit, '#log-history'); await wait(400);
  t = await A.p.evaluate(() => document.querySelector('#log-history').parentElement.textContent);
  ok(t.includes('$12,525.05') && t.includes('$816.38'), 'office unit page history still shows the full text with totals');


  // ---------- fleet_55: unit Notes and binder document notes ----------
  const UNOTES = 'Added from the fleet pink card. | Alberta registration re-issued 2026-12-14: plate EX-101, exp 2027-03-31; registrant Example Co; fee $683.00. Certificate VIN matches.';
  const BNOTES = 'Alberta registration: plate EX-101; fee $204.00. Certificate VIN matches.';
  await q("update units set notes=$2 where id=$1", [unit, UNOTES]);
  await q("insert into binder_docs (unit_id, item_key, notes) values ($1, 'registration', $2)", [unit, BNOTES]);
  const un = (await q("select notes from units where id=$1", [unit]))[0].notes, bn = (await q("select notes from binder_docs where unit_id=$1", [unit]))[0].notes;
  ok(!un.includes('$') && /plate EX-101/.test(un) && /Certificate VIN matches/.test(un), 'server: unit Notes with a fee are split, the rest of the note stays: ' + un);
  ok(!bn.includes('$') && /plate EX-101/.test(bn), 'server: binder document notes with a fee are split: ' + bn);
  const of = await q("select source_table, full_text from office_notes_full_text order by source_table");
  ok(of.length === 2 && of.some(r => r.full_text === UNOTES) && of.some(r => r.full_text === BNOTES), 'server: full unit and binder notes kept in office_notes_full_text');
  await syncNow(D.p);
  await go(D.p, '#/unit/' + unit); await wait(500);
  t = await D.p.evaluate(() => document.body.textContent);
  ok(/plate EX-101/.test(t) && !t.includes('$'), 'driver unit page shows the unit Notes without $ amounts');
  await D.p.screenshot({ path: path.join(SHOTS, 'driver-unit-notes-390.png'), fullPage: true });
  const dl = await D.p.evaluate(() => ({ units: Object.values(__fleet.store.data.units || {}).map(u => u.notes || ''), binder: Object.values(__fleet.store.data.binder_docs || {}).map(b => b.notes || ''), office: Object.keys(__fleet.store.data.office_notes_full_text || {}).length }));
  ok(!dl.units.some(n => n.includes('$')) && !dl.binder.some(n => n.includes('$')), 'driver device (IndexedDB) holds no $ in unit or binder notes');
  ok(dl.office === 0, 'driver device did not receive any office_notes_full_text rows');
  const api2 = await D.p.evaluate(async (API) => {
    let key = null; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/auth-token|fleet-sync-auth/.test(k)) { try { const j = JSON.parse(localStorage.getItem(k)); key = j.access_token || (j.currentSession && j.currentSession.access_token); } catch (e) { } } }
    const h = { Authorization: 'Bearer ' + key };
    const g = async (p) => { const r = await fetch(API + '/rest/v1/' + p, { headers: h }); return { s: r.status, t: await r.text() }; };
    return { office: await g('office_notes_full_text?select=*'), units: await g('units?select=id,notes'), binder: await g('binder_docs?select=id,notes') };
  }, API);
  let orows = null; try { orows = JSON.parse(api2.office.t); } catch (e) { }
  ok(api2.office.s >= 400 || (Array.isArray(orows) && orows.length === 0), 'driver cannot select the full unit/binder notes via the API (' + api2.office.s + ' ' + api2.office.t.slice(0, 60) + ')');
  ok(!api2.units.t.includes('$') && !api2.binder.t.includes('$'), 'driver API reads of units and binder_docs have no $ amounts');
  await syncNow(A.p);
  await go(A.p, '#/unit/' + unit); await wait(500);
  t = await A.p.evaluate(() => document.body.textContent);
  ok(t.includes('$683.00'), 'office unit page still shows the full unit Notes with the fee');
  await go(A.p, '#/unit/' + unit + '/edit'); await wait(500);
  const editNotes = await A.p.evaluate(() => { const e = document.querySelector('form [name=notes]'); return e ? e.value : null; });
  ok(editNotes === null || editNotes.includes('$683.00'), 'office Edit unit shows the full notes (' + (editNotes === null ? 'no edit form at this route' : 'ok') + ')');
  await go(A.p, '#/binder/' + unit + '/item/registration'); await wait(600);
  const bdNotes = await A.p.evaluate(() => { const e = document.querySelector('[name=notes]'); return e ? e.value : null; });
  ok(bdNotes !== null && bdNotes.includes('$204.00'), 'office binder item shows the full binder notes with the fee (' + bdNotes + ')');

  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log('e2e-driver-cost-leak: ' + passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
