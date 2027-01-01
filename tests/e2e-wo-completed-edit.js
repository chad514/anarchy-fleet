// Admin Edit on a completed work order and on a service schedule row.
// Drivers do not see Edit or costs. Example data only.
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 30000, 'synced');
};
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };
const mainText = p => p.evaluate(() => (document.querySelector('main') || document.body).innerText);

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.work_order_costs, public.work_orders, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', service_schedules='{}'::jsonb");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const mk = async () => { const c = await browser.newContext(phone); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Example Admin'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Example Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'driver@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Example Driver'); await synced(A.p);

  const truck = (await q("insert into units (unit_number, type, year, make, model, status, odometer, engine_hours) values ('EX-T1','truck',2021,'Kenworth','T880','active',100000,4200) returning id"))[0].id;
  await go(A.p, '#/units'); await synced(A.p);
  await go(A.p, '#/service-schedules', '#ss-setup-btn');
  await A.p.click('#ss-setup-btn'); await until(A.p, () => document.querySelectorAll('#ss-table .ss-card').length >= 2, null, 20000, 'schedule cards'); await synced(A.p);
  const s1 = (await q("select id from maintenance_schedules where unit_id=$1 and schedule_kind='s1'", [truck]))[0].id;
  await q("update maintenance_schedules set interval_hours=300 where unit_id=$1 and schedule_kind='s1'", [truck]);
  await q("update maintenance_schedules set interval_hours=100 where unit_id=$1 and schedule_kind='s2'", [truck]);
  await synced(A.p);

  await go(A.p, '#/workorder/new?unit=' + truck + '&service=s1', '#wo-form');
  await A.p.fill('#wo-form input[name=odometer]', '104500');
  await A.p.fill('#wo-form input[name=hours]', '4250');
  await A.p.fill('#wo-form textarea[name=notes]', 'Example oil and grease. No prices in this note.');
  await A.p.check('#ss-wo-s1 input[name=ck_s1_0]');
  await A.p.fill('#wo-form input[name=pp_0]', 'Example oil filter');
  await A.p.fill('#wo-form input[name=pq_0]', '1');
  await A.p.fill('#wo-form input[name=pu_0]', '42.50');
  await A.p.click('#wo-start'); await A.p.waitForSelector('#wo-complete'); await synced(A.p);
  await A.p.click('#wo-complete');
  await until(A.p, () => /Completed/.test((document.querySelector('main') || document.body).innerText), null, 30000, 'completed');
  await synced(A.p);
  const wo = (await q("select id, wo_number, status, hours, notes from work_orders where unit_id=$1", [truck]))[0];
  ok(wo.status === 'completed' && wo.hours === 4250, 'example Schedule 1 work order completed at 4250 h');
  ok(await A.p.locator('#wo-edit').count() === 1, 'admin sees Edit on the completed work order');
  ok(/\$/.test(await mainText(A.p)), 'admin completed view can show costs');

  await A.p.click('#wo-edit'); await A.p.waitForSelector('#wo-form');
  ok(await A.p.locator('#wo-complete').count() === 0, 'completed edit form has no Complete button');
  ok(/stays completed/.test(await mainText(A.p)), 'edit form says the work order stays completed');
  ok(await A.p.inputValue('#wo-form input[name=hours]') === '4250', 'edit form shows the current engine hours');
  await A.p.fill('#wo-form input[name=hours]', '4280');
  await A.p.fill('#wo-form input[name=odometer]', '104800');
  await A.p.fill('#wo-form textarea[name=notes]', 'Hours corrected after the gauge was re-read. Example only.');
  await A.p.check('#ss-wo-s1 input[name=ck_s1_1]');
  await A.p.fill('#wo-form input[name="pp_0"]', 'Example grease cartridge');
  await A.p.fill('#wo-form input[name="pq_0"]', '2');
  await A.p.fill('#wo-form input[name="pu_0"]', '18.00');
  await A.p.click('#wo-save');
  await until(A.p, () => document.getElementById('wo-edit') && /4,?280/.test((document.querySelector('main') || document.body).innerText), null, 30000, 'saved hours');
  await synced(A.p);
  const after = (await q("select status, wo_number, hours, odometer, notes, updated_by, service_checklist from work_orders where id=$1", [wo.id]))[0];
  ok(after.status === 'completed' && after.wo_number === wo.wo_number, 'saved edit keeps completed status and WO number');
  ok(after.hours === 4280 && after.odometer === 104800, 'saved edit writes the corrected km and hours');
  ok(/Hours corrected/.test(after.notes) && !/\$/.test(after.notes), 'notes stay free of prices');
  ok(!!after.updated_by, 'completed edit records who edited');
  ok(after.service_checklist[0].items[1].done, 'checklist tick added on the completed work order');
  const s1done = (await q("select last_done_km, last_done_hours from maintenance_schedules where unit_id=$1 and schedule_kind='s1'", [truck]))[0];
  const s2done = (await q("select last_done_km, last_done_hours from maintenance_schedules where unit_id=$1 and schedule_kind='s2'", [truck]))[0];
  ok(s1done.last_done_km === 104800 && s1done.last_done_hours === 4280, 'Schedule 1 last-done km and hours follow the completed WO edit: ' + JSON.stringify(s1done));
  ok(s2done.last_done_km === 104800 && s2done.last_done_hours === 4280, 'Schedule 1 edit also corrects Schedule 2 last-done: ' + JSON.stringify(s2done));
  const cost = (await q("select lines from work_order_costs where id=$1", [wo.id]))[0];
  ok(cost && (cost.lines || []).some(l => /grease cartridge/i.test(l.part || l.label || '')), 'admin can add a parts line on the completed work order');
  ok(/Last edited/.test(await mainText(A.p)), 'completed view shows who edited and when');

  await go(A.p, '#/service-schedules?unit=' + truck, '#ss-table');
  const card = A.p.locator('.ss-card[data-ss-unit="EX-T1"][data-ss-kind="s1"]');
  ok(await card.locator('summary').count() === 1, 'admin sees Edit on the Schedule 1 row');
  await card.locator('summary').click();
  await card.locator('input[name=last_done_hours]').fill('4290');
  await card.locator('input[name=interval_hours]').fill('300');
  await card.locator('button:has-text("Save")').click(); await wait(1200); await synced(A.p);
  const sch = (await q("select last_done_hours, interval_hours, updated_by from maintenance_schedules where id=$1", [s1]))[0];
  ok(sch.last_done_hours === 4290 && sch.interval_hours === 300 && !!sch.updated_by, 'schedule Edit corrects last-done hours and records who edited');

  const D = await mk();
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', 'driver@anarchy.test'); await D.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await D.p.click('form[data-form=login] button'); await synced(D.p);
  await go(D.p, '#/workorder/' + wo.id);
  await until(D.p, () => /Completed/.test((document.querySelector('main') || document.body).innerText), null, 20000, 'driver WO view');
  const dt = await mainText(D.p);
  ok(await D.p.locator('#wo-edit').count() === 0, 'driver does not see Edit on the completed work order');
  ok(!/\$/.test(dt), 'driver completed work order shows no costs');
  await go(D.p, '#/workorder/' + wo.id + '?edit=1'); await wait(800);
  ok(await D.p.locator('#wo-form').count() === 0, 'driver cannot open the completed work order edit form');
  await go(D.p, '#/service-schedules', '#ss-table');
  ok(await D.p.locator('#ss-table .ss-edit, #ss-table summary').count() === 0, 'driver does not see Edit on service schedule rows');
  ok(!/\$/.test(await mainText(D.p)), 'driver schedules page shows no prices');

  ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
  console.log('ALL PASSED (' + passed + ')');
  await browser.close(); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
