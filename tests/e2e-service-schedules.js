// v82: Schedule 1 (oil change & grease) and Schedule 2 (grease) service schedules.
// Checks: office sets up Schedule 1 / 2 on the existing maintenance_schedules table; due status from last done + latest odometer;
// editable intervals (per unit and per unit type) and checklists; Schedule 1 / 2 never show in reminders / dashboard Maintenance (no nagging);
// start a Schedule 1 work order with the checklist + an open defect, tick items, complete -> schedule marked serviced (date + odometer) and history entry;
// Schedule 2 on a trailer; printable / downloadable checklist PDFs (blank and work order); drivers see schedules, status and checklists but no prices.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs');
const APP = 'http://localhost:' + (process.env.APP_PORT || 9253) + '/', API = 'http://localhost:' + (process.env.API_PORT || 9254);
const PGPORT = process.env.PGPORT || 54892;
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
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + (process.env.PGHOST || '/tmp') }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.work_order_costs, public.work_orders, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set service_schedules = '{}'::jsonb");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const PHONE = { viewport: { width: 390, height: 844 }, acceptDownloads: true };
  const mk = async () => { const c = await browser.newContext(PHONE); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (X, email, pw) => { await go(X.p, '', 'form[data-form=login]'); await X.p.fill('form[data-form=login] [name=email]', email); await X.p.fill('form[data-form=login] [name=password]', pw); await X.p.click('form[data-form=login] button'); await synced(X.p); await wait(800); };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Example Admin'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Example Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'driver@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Example Driver'); await syncNow(A.p);
  const adm = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;
  const truck = (await q("insert into units (unit_number, type, make, model, status, odometer, engine_hours) values ('EX-T1','truck','Kenworth','T880','active',100000,4200) returning id"))[0].id;
  const pickup = (await q("insert into units (unit_number, type, status) values ('EX-P1','light','active') returning id"))[0].id;
  const trailer = (await q("insert into units (unit_number, type, status) values ('EX-TR1','trailer','active') returning id"))[0].id;
  // latest odometer comes from an inspection newer than the unit odometer
  await q("insert into inspections (unit_id, driver_name, odometer, kind) values ($1, 'Example Driver', 104000, 'pre_trip')", [truck]);
  await q("insert into defects (unit_id, item_key, item_label, severity, status, reported_by) values ($1, 'lights', 'Marker light out', 'minor', 'open', $2)", [truck, adm]);

  // ---------- set up ----------
  await go(A.p, '#/service-schedules'); await syncNow(A.p); await go(A.p, '#/units'); await go(A.p, '#/service-schedules', '#ss-setup-btn');
  ok(/5 Schedule 1 \/ 2 rows are not set up/.test(await mainText(A.p)), 'setup card counts 5 missing rows (truck 2, pickup 2, trailer 1)');
  await A.p.click('#ss-setup-btn'); await until(A.p, () => document.querySelectorAll('#ss-table .ss-card').length === 5, null, 20000, '5 schedule cards'); await syncNow(A.p);
  let rows = await q("select u.unit_number, s.schedule_kind, s.interval_km, s.interval_months, s.interval_hours, s.last_done_date from maintenance_schedules s join units u on u.id=s.unit_id order by 1, 2");
  ok(rows.length === 5, 'server has 5 Schedule 1 / 2 rows: ' + JSON.stringify(rows.map(r => r.unit_number + ':' + r.schedule_kind)));
  ok(!rows.some(r => r.unit_number === 'EX-TR1' && r.schedule_kind === 's1'), 'trailer gets Schedule 2 only');
  ok(rows.filter(r => r.schedule_kind === 's1').every(r => r.interval_km === 25000 && r.interval_months === 6), 'Schedule 1 default every 25,000 km or 6 months');
  ok(rows.filter(r => r.schedule_kind === 's2').every(r => r.interval_km === 10000 && r.interval_months === 3), 'Schedule 2 default every 10,000 km or 3 months');
  ok(rows.every(r => r.interval_hours == null), 'setup leaves hours empty until the office types them');
  ok(rows.every(r => r.last_done_date === null), 'setup does not invent last-service dates');
  ok((await A.p.locator('.ss-card[data-ss-unit="EX-T1"][data-ss-kind="s1"] input[name=interval_hours]').count()) === 1, 'powered-unit schedule editor has an hours interval field');
  ok((await A.p.locator('.ss-card[data-ss-unit="EX-TR1"][data-ss-kind="s2"] input[name=interval_hours]').count()) === 0, 'trailer schedule editor has no hours field');

  // ---------- no reminders ----------
  await go(A.p, '#/?cat=maintenance'); await wait(1500);
  ok(!/Schedule [12]/.test(await mainText(A.p)), 'dashboard Maintenance list does not include Schedule 1 / 2 (no reminders)');
  await go(A.p, '#/dashboard'); await wait(1200);
  const tile = await A.p.evaluate(() => { const t = document.getElementById('tile-maint'); return t ? t.textContent : ''; });
  ok(!/Schedule/.test(tile), 'Maintenance tile does not count Schedule 1 / 2');
  await go(A.p, '#/unit/' + truck, '#unit-ss-card');
  ok((await A.p.locator('#unit-ss-card .ss-unit-row').count()) === 2 && (await A.p.locator('#unit-ss-card a:has-text("Start service")').count()) === 2, 'unit page shows Schedule 1 & 2 with Start service buttons');
  ok(!/Schedule [12]/.test(await A.p.evaluate(() => { const h = [...document.querySelectorAll('h2')].find(x => x.textContent === 'Maintenance schedules'); return h && h.nextElementSibling ? h.nextElementSibling.textContent : ''; })), 'unit page "Maintenance schedules" table does not repeat Schedule 1 / 2');

  // ---------- edit interval for one unit, and defaults per unit type ----------
  let card = A.p.locator('.ss-card[data-ss-unit="EX-P1"][data-ss-kind="s1"]');
  await go(A.p, '#/service-schedules', '#ss-table');
  await card.locator('summary').click();
  await card.locator('input[name=interval_km]').fill('12000'); await card.locator('input[name=interval_months]').fill('4');
  await card.locator('input[name=interval_hours]').fill('300');
  await card.locator('input[name=last_done_date]').fill('2026-06-01');
  await card.locator('button:has-text("Save")').click(); await wait(1500); await syncNow(A.p);
  let p1 = (await q("select interval_km, interval_months, interval_hours, last_done_date::text d from maintenance_schedules where unit_id=$1 and schedule_kind='s1'", [pickup]))[0];
  ok(p1.interval_km === 12000 && p1.interval_months === 4 && p1.interval_hours === 300 && p1.d === '2026-06-01', 'per-unit interval + hours + last done edited: ' + JSON.stringify(p1));
  await go(A.p, '#/service-schedules', '#ss-table');
  card = A.p.locator('.ss-card[data-ss-unit="EX-P1"][data-ss-kind="s1"]');
  ok(/Overdue/.test(await card.locator('.ss-status').textContent()), 'pickup Schedule 1 last done 2026-06-01 + 4 months shows Overdue on the schedule');
  ok(/every 300 h/.test(await card.textContent()), 'pickup Schedule 1 card shows the hours interval');

  // ---------- edit checklist ----------
  await A.p.click('#ss-cl-s2 details summary');
  await A.p.fill('#ss-cl-s2 textarea[name=items]', 'Chassis grease points greased\nFifth wheel greased\nQuick visual: tires\nQuick visual: lights');
  await A.p.click('#ss-cl-s2 button:has-text("Save checklist")'); await wait(1500); await syncNow(A.p);
  const cfg = (await q("select service_schedules from settings"))[0].service_schedules;
  ok(cfg.s2 && cfg.s2.checklist.length === 4 && cfg.s2.checklist[1] === 'Fifth wheel greased', 'office edited the Schedule 2 checklist');

  // ---------- blank checklist PDF ----------
  await go(A.p, '#/service-schedules', '#ss-cl-s1');
  let [dl] = await Promise.all([A.p.waitForEvent('download'), A.p.click('#ss-cl-s1 button.ss-dl')]);
  const blank = '/tmp/ss-blank-s1.pdf'; await dl.saveAs(blank);
  ok(fs.readFileSync(blank).slice(0, 4).toString() === '%PDF', 'blank Schedule 1 checklist downloads as a PDF');

  // ---------- Schedule 1 work order with checklist + defect ----------
  await go(A.p, '#/unit/' + truck, '#unit-ss-card');
  const h1 = await A.p.locator('#unit-ss-card .ss-unit-row[data-ss-kind="s1"] a:has-text("Start service")').getAttribute('href');
  await go(A.p, h1, '#wo-form');
  ok(await A.p.inputValue('#wo-svc-type') === 's1', 'Start service (Schedule 1) sets Service type to Schedule 1');
  ok((await A.p.locator('#ss-wo-s1 .ss-ck').count()) === 11, 'Schedule 1 checklist has 11 items');
  await A.p.check('#wo-form input[name^=df_]');
  await A.p.check('#ss-wo-s1 input[name=ck_s1_0]'); await A.p.check('#ss-wo-s1 input[name=ck_s1_5]');
  await A.p.fill('#wo-form input[name=odometer]', '104500');
  await A.p.fill('#wo-form input[name=hours]', '4250');
  await A.p.click('#wo-start'); await A.p.waitForSelector('#wo-complete'); await syncNow(A.p);
  let wo = (await q("select id, status, defect_ids, schedule_ids, service_checklist from work_orders order by created_at desc limit 1"))[0];
  ok(wo.defect_ids.length === 1 && wo.schedule_ids.length === 2, 'work order saved with the defect and Schedule 1 + Schedule 2 rows');
  ok(wo.service_checklist[0].kind === 's1' && wo.service_checklist[0].items.filter(i => i.done).length === 2, 'checklist ticks saved (2 ticked)');
  [dl] = await Promise.all([A.p.waitForEvent('download'), A.p.click('#ss-wo-s1 button.ss-dl')]); await dl.saveAs('/tmp/ss-wo-s1.pdf');
  ok(fs.readFileSync('/tmp/ss-wo-s1.pdf').slice(0, 4).toString() === '%PDF', 'open work order checklist downloads as a PDF');
  for (let i = 0; i < 11; i++) await A.p.check('#ss-wo-s1 input[name=ck_s1_' + i + ']');
  await A.p.click('#wo-complete'); await until(A.p, () => /Completed/.test(document.querySelector('main').textContent), null, 30000, 'completed'); await syncNow(A.p);
  const s1 = (await q("select last_done_date::text d, last_done_km, last_done_hours from maintenance_schedules where unit_id=$1 and schedule_kind='s1'", [truck]))[0];
  const s2truck = (await q("select last_done_date::text d, last_done_km, last_done_hours from maintenance_schedules where unit_id=$1 and schedule_kind='s2'", [truck]))[0];
  const today = (await q("select current_date::text d"))[0].d;
  ok(s1.d === today && s1.last_done_km === 104500 && s1.last_done_hours === 4250, 'completing marks Schedule 1 serviced with date + odometer + hours: ' + JSON.stringify(s1));
  ok(s2truck.d === today && s2truck.last_done_km === 104500 && s2truck.last_done_hours === 4250, 'completing Schedule 1 also resets Schedule 2: ' + JSON.stringify(s2truck));
  ok((await q("select status from defects where unit_id=$1", [truck]))[0].status === 'repaired', 'the defect on the same work order is marked repaired');
  const log = (await q("select work_done, schedule_id from maintenance_logs where unit_id=$1 and work_done like 'WO-%'", [truck]))[0];
  ok(log && /Service: Schedule 1/.test(log.work_done) && /Repaired: Marker light out/.test(log.work_done), 'history entry filed: ' + (log && log.work_done));
  await go(A.p, '#/service-schedules', '#ss-table');
  card = A.p.locator('.ss-card[data-ss-unit="EX-T1"][data-ss-kind="s1"]');
  ok(/OK/.test(await card.locator('.ss-status').textContent()) && /due at 129,500 km/.test(await card.textContent()), 'after service, Schedule 1 on EX-T1 is OK, next due at 129,500 km');

  // ---------- Schedule 2 on a trailer ----------
  const h2 = await A.p.locator('.ss-card[data-ss-unit="EX-TR1"][data-ss-kind="s2"] a:has-text("Start service")').getAttribute('href');
  await go(A.p, h2, '#wo-form');
  ok(await A.p.inputValue('#wo-svc-type') === 's2' && (await A.p.locator('#ss-wo-s2 .ss-ck').count()) === 4, 'Schedule 2 work order on the trailer uses the edited 4-item checklist');
  await A.p.click('#wo-start'); await A.p.waitForSelector('#wo-complete'); await syncNow(A.p);
  await A.p.click('#wo-complete'); await until(A.p, () => /Completed/.test(document.querySelector('main').textContent), null, 30000, 'completed'); await syncNow(A.p);
  const s2 = (await q("select last_done_date::text d from maintenance_schedules where unit_id=$1 and schedule_kind='s2'", [trailer]))[0];
  ok(s2.d === today, 'completing the trailer Schedule 2 work order marks it serviced');

  // ---------- driver ----------
  const D = await mk(); await login(D, 'driver@anarchy.test', 'Driver123!');
  await go(D.p, '#/service-schedules', '#ss-table'); await syncNow(D.p);
  let t = await mainText(D.p);
  ok((await D.p.locator('#ss-table .ss-card').count()) === 5 && /Schedule 1/.test(t) && /Schedule 2/.test(t), 'driver sees the service schedules and due status');
  ok((await D.p.locator('#ss-table summary, #ss-cl-s1 details, form[data-form=ss-defaults]').count()) === 0, 'driver cannot edit intervals or checklists');
  ok(!/\$/.test(t), 'driver schedules page shows no prices');
  [dl] = await Promise.all([D.p.waitForEvent('download'), D.p.click('#ss-cl-s2 button.ss-dl')]); await dl.saveAs('/tmp/ss-driver-s2.pdf');
  ok(fs.readFileSync('/tmp/ss-driver-s2.pdf').slice(0, 4).toString() === '%PDF', 'driver can download the checklist PDF');
  const dwo = (await q("select id from work_orders where unit_id=$1", [truck]))[0].id;
  await go(D.p, '#/workorder/' + dwo); await wait(1500);
  t = await mainText(D.p);
  ok(/Schedule 1 — Oil change & grease checklist/.test(t) && !/\$/.test(t), 'driver sees the completed work order checklist, no prices');
  await go(D.p, '#/unit/' + truck, '#unit-ss-card');
  ok(!/\$/.test(await mainText(D.p)), 'driver unit page shows no prices');

  ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
  console.log('ALL PASSED (' + passed + ')');
  await browser.close(); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
