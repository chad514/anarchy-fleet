// Admin-only Nordic invoice + billing report buttons. Does not change existing load-ticket workflows.
// Run after e2e-dash.js:  NODE_PATH=/workspace/sync-tools/node_modules node tests/e2e-nordic.js
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788', SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); }
  throw new Error('Timed out waiting for ' + what);
}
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
const openLoadsMore = async p => { await p.evaluate(() => { const d = document.querySelector('.page-head .more-menu'); if (d) d.open = true; }); };
const go = async (p, hash, sel) => {
  await p.goto(APP + hash);
  if (sel && /^#(lt-export|lt-nordic-export|lt-nordic-report|lt-csv|lt-print)$/.test(sel)) {
    await p.waitForSelector('.page-head .more-menu > summary');
    await openLoadsMore(p);
  }
  if (sel) await p.waitForSelector(sel);
};
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const today = ymd(new Date()), month = today.slice(0, 7);

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);

  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dan@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dan Driver'); await syncNow(A.p);
  const dan = (await q("select id from profiles where email='dan@anarchy.test'"))[0].id;

  await db.query(`insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry) values ('C850','truck','Kenworth',2018,$1,$1,$1), ('C851','truck','Kenworth',2018,$1,$1,$1)`, [today]);
  const uid = {}; (await q("select id, unit_number from units")).forEach(r => { uid[r.unit_number] = r.id; });
  await db.query("insert into customer_rates (customer, basis, rate_m3, rate_wait, chainup_charge, is_default) values ('Kelt', 'm3', 24, 150, 100, false)");
  await db.query(`insert into load_tickets (driver_id, unit_id, ticket_number, ticket_date, customer, volume_m3, hours, wait_hours, chain_ups, status)
    values ($1,$2,'149268',$3,'Kelt',28,null,0.5,1,'submitted')`, [dan, uid['C850'], month + '-01']);
  await syncNow(A.p);

  await go(A.p, '#/loads?month=' + month, '#lt-export');
  await A.p.waitForSelector('#lt-approve-all, #lt-approve');
  if (await A.p.$('#lt-approve-all')) await A.p.click('#lt-approve-all');
  else await A.p.click('#lt-approve');
  await until(A.p, () => !document.getElementById('lt-approve-all') && !document.getElementById('lt-need-rate'), null, 8000, 'ticket approved');
  await synced(A.p);
  ok((await q("select count(*)::int n from load_tickets where status='approved' and not deleted"))[0].n === 1, 'test ticket is approved (rate locked) before the Nordic export');

  await go(A.p, '#/loads?month=' + month, '#lt-export');
  const adminBtns = await A.p.evaluate(() => ({
    export: !!document.getElementById('lt-export'),
    nordic: !!document.getElementById('lt-nordic-export'),
    report: !!document.getElementById('lt-nordic-report'),
    nordicLabel: (document.getElementById('lt-nordic-export') || {}).textContent || '',
    reportLabel: (document.getElementById('lt-nordic-report') || {}).textContent || ''
  }));
  ok(adminBtns.export && adminBtns.nordic && adminBtns.report, 'admin load-tickets page has Export to Excel plus Nordic invoice and Billing report');
  ok(/Nordic invoice/.test(adminBtns.nordicLabel) && /Billing report/.test(adminBtns.reportLabel), 'admin button labels are Nordic invoice and Billing report');

  await A.p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
  const v = A.p.viewportSize();
  const head = await A.p.evaluate(() => {
    const el = document.querySelector('.page-head') || document.querySelector('.actions');
    const r = el.getBoundingClientRect();
    return { y: Math.max(0, r.y - 12), h: Math.ceil(r.height + 24), w: Math.ceil(Math.max(r.width, 1100)) };
  });
  await A.p.screenshot({ path: SHOTS + '/nordic-buttons.png', clip: { x: 0, y: head.y, width: Math.min(v.width, 1280), height: Math.min(Math.max(head.h, 80), 220) } });
  ok(fs.existsSync(SHOTS + '/nordic-buttons.png'), 'saved admin screenshot with the two new buttons');

  await go(A.p, '#/loads?month=all', '#lt-nordic-export');
  await openLoadsMore(A.p);
  await A.p.click('#lt-nordic-export');
  await A.p.waitForSelector('.toast');
  ok(await A.p.evaluate(() => /Pick a month/.test((document.querySelector('.toast') || {}).textContent || '')), 'Nordic invoice asks the admin to pick a month when All months is selected');

  await go(A.p, '#/loads?month=' + month, '#lt-nordic-export');
  await openLoadsMore(A.p);
  await A.p.click('#lt-nordic-export');
  await A.p.waitForSelector('#lt-nordic-dialog');
  const dlg = await A.p.evaluate(() => ({
    inv: document.getElementById('lt-nordic-invoice-no') && document.getElementById('lt-nordic-invoice-no').value,
    brok: document.getElementById('lt-nordic-brokerage') && document.getElementById('lt-nordic-brokerage').value,
    monthText: (document.getElementById('lt-nordic-dialog') || {}).textContent || ''
  }));
  ok(dlg.inv === '122' && Number(dlg.brok) === 16, 'export dialog is prefilled with the next invoice number (122) and 16% brokerage (got ' + dlg.inv + ' / ' + dlg.brok + ')');
  ok(/approved ticket/i.test(dlg.monthText) && /invoice 0/i.test(dlg.monthText) && /blank/i.test(dlg.monthText), 'dialog explains whole-month approved tickets, idle invoice 0, and blank FSC rate');

  await A.p.click('#lt-nordic-cancel');
  ok(await A.p.evaluate(() => !document.getElementById('lt-nordic-dialog')), 'Cancel closes the export dialog without downloading');

  await openLoadsMore(A.p);
  await A.p.click('#lt-nordic-export');
  await A.p.waitForSelector('#lt-nordic-dialog');
  await A.p.fill('#lt-nordic-invoice-no', '130');
  await A.p.fill('#lt-nordic-brokerage', '16');
  const [dl] = await Promise.all([
    A.p.waitForEvent('download', { timeout: 45000 }),
    A.p.click('#lt-nordic-go')
  ]).catch(async (e) => {
    const toast = await A.p.evaluate(() => (document.querySelector('.toast') || {}).textContent || '');
    throw new Error('Nordic invoice download did not start. Toast: ' + toast + '. ' + e.message);
  });
  const name = dl.suggestedFilename();
  const dest = await dl.path();
  ok(name === month + ' ContractorInvoice_AnarchyLogisticsLtd_.xlsx', 'Nordic download uses YYYY-MM ContractorInvoice_AnarchyLogisticsLtd_.xlsx (got ' + name + ')');
  ok(fs.statSync(dest).size > 1000, 'Nordic invoice file is a real workbook');
  await openLoadsMore(A.p);
  await A.p.click('#lt-nordic-export');
  await A.p.waitForSelector('#lt-nordic-dialog');
  ok(await A.p.evaluate(() => document.getElementById('lt-nordic-invoice-no').value === '131'), 'next export is prefilled with 131 after a one-truck invoice starting at 130');
  await A.p.click('#lt-nordic-cancel');

  const D = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', 'dan@anarchy.test'); await D.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await D.p.click('form[data-form=login] button'); await D.p.waitForSelector('#lt-mine'); await synced(D.p);
  await go(D.p, '#/loads?month=' + month, '#lt-export');
  const driverBtns = await D.p.evaluate(() => ({
    export: !!document.getElementById('lt-export'),
    nordic: !!document.getElementById('lt-nordic-export'),
    report: !!document.getElementById('lt-nordic-report'),
    dollars: /\$/.test(document.body.innerText)
  }));
  ok(driverBtns.export && !driverBtns.nordic && !driverBtns.report, 'drivers still have Export to Excel and never see the Nordic or billing-report buttons');
  // Drivers now see their own "Earned this year" pay tile. Company rates and load values must still stay off this page.
  const driverMoney = await D.p.evaluate(() => {
    const earned = document.getElementById('lt-stat-earned');
    const text = (document.querySelector('main') || document.body).innerText.replace(earned ? earned.innerText : '', '');
    return { earned: earned ? earned.innerText : '', leak: /\$\s?\d/.test(text), text };
  });
  ok(!driverMoney.leak, 'driver load-tickets page still shows no company dollar amounts' + (driverMoney.leak ? ' — ' + driverMoney.text.slice(0, 240) : ''));

  const nordicErr = errors.filter(e => /nordic|ExcelJS|FleetNordic/i.test(e));
  ok(errors.length === 0 || nordicErr.length === 0, 'no page errors related to Nordic export (' + errors.slice(0, 3).join(' | ') + ')');

  await browser.close(); await db.end();
  console.log('\n' + passed + ' e2e-nordic tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
