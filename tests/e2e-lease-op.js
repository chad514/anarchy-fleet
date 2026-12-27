// Local e2e: lease operators (fleet_45). Chad marks Braden as a lease operator who owns C855 (and C861, driven by Kyle), switches the
// Loads page between Company only / Braden (lease op) / Combined (whole company) with Excel, CSV, print and the Billing report for each,
// gives Braden lease admin access, and Braden then works on his own admin side limited to his units: dashboard, edit C855, a maintenance log,
// loads and revenue with exports, and a blocked view of any other unit. Every check of what he can read is also made through the API from
// his own browser session. Chad then reviews Braden's change log and undoes a change, and switches lease admin off.
// Screenshots: $SHOTS/lease-op-*.png
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const X = require(path.join(__dirname, '..', 'js', 'vendor', 'xlsx.mini.min.js'));
const APP = 'http://localhost:' + (process.env.APP_PORT || 8787) + '/', API = 'http://localhost:' + (process.env.API_PORT || 8788);
const SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
const PGURL = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 20000, what = 'condition') {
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 40000, 'synced');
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
  if (sel) await p.waitForSelector(sel, { timeout: 30000 });
};
const mainText = p => p.evaluate(() => document.querySelector('main').innerText.replace(/[ \t]+/g, ' '));
const txtOf = (p, sel) => p.evaluate(s => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, sel);
const money = n => '$' + (Math.round(n * 100) / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = s => Number(String(s || '').replace(/[^0-9.\-]/g, ''));
let shotN = 0;
const shot = async (p, name, phone, maxH) => {
  if (phone) await p.evaluate(() => { document.querySelectorAll('.toast').forEach(t => t.remove()); document.querySelectorAll('*').forEach(el => { const pos = getComputedStyle(el).position; if (pos === 'fixed' || pos === 'sticky') { el.setAttribute('data-shot-pos', pos); el.style.position = 'static'; } }); });
  fs.mkdirSync(SHOTS, { recursive: true }); await wait(300);
  const dims = await p.evaluate(() => ({ w: document.documentElement.clientWidth, h: document.documentElement.scrollHeight }));
  const opt = { path: path.join(SHOTS, 'lease-op-' + name + (phone ? '-phone' : '-desktop') + '.png'), fullPage: true };
  if (maxH && dims.h > maxH) opt.clip = { x: 0, y: 0, width: dims.w, height: maxH };
  await p.screenshot(opt);
  if (phone) await p.evaluate(() => document.querySelectorAll('[data-shot-pos]').forEach(el => { el.style.position = el.getAttribute('data-shot-pos'); el.removeAttribute('data-shot-pos'); }));
};

(async () => {
  const db = new Client({ connectionString: PGURL }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.nordic_invoices, public.nordic_month_payments, public.load_ticket_import, public.driver_pay_access, public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const PHONE = { viewport: { width: 412, height: 900 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const login = async (p, email, pw, sel) => { await go(p, '', 'form[data-form=login]'); await p.fill('form[data-form=login] [name=email]', email); await p.fill('form[data-form=login] [name=password]', pw); await p.click('form[data-form=login] button'); await p.waitForSelector(sel, { timeout: 30000 }); await synced(p); };

  // ---- office: Chad (admin) and two drivers ----
  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await A.p.fill('form[data-form=signup] [name=email]', 'chad@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  for (const [n, e] of [['Braden Fiesel', 'braden'], ['Dan Driver', 'dan'], ['Kyle Hired', 'kyle']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e + '@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await syncNow(A.p);
  }
  const id = {}; (await q('select id, full_name from profiles')).forEach(r => { id[r.full_name] = r.id; });
  const braden = id['Braden Fiesel'], dan = id['Dan Driver'], kyle = id['Kyle Hired'];


  // ---- data (current month). Company: Dan on 03/C852, 05/C856. Braden's own: C855 (Braden drives), C861 (Kyle drives) ----
  const month = new Date().toISOString().slice(0, 7), today = new Date().toISOString().slice(0, 10);
  const mkUnit = async (no, drv) => (await q("insert into units (unit_number,type,make,year,driver_id,insurance_expiry) values ($1,'truck','Kenworth',2016,$2,$3) returning id", [no, drv, today]))[0].id;
  const c852 = await mkUnit('03/C852', dan), c856 = await mkUnit('05/C856', null), c855 = await mkUnit('C855', braden), c861 = await mkUnit('C861', kyle);
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_m3, fsc_type, fsc_value) values ('Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6','m3',24,'percent',10)");
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 30), ($2, 25), ($3, 25)", [braden, dan, kyle]);
  const tk = (drv, no, unit, m3) => db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, product, volume_m3, status) values ($1,$5,$2,$3,'Kelt','11-31-073-08W6','01-14-072-08W6','Produced water',$4,'submitted')", [drv, no, unit, m3, today]);
  await tk(dan, 'D-100', c852, 28); await tk(dan, 'D-101', c852, 20);   // company: 48 m³
  await tk(braden, 'B-100', c856, 12);                                  // Braden on a company truck: company
  await tk(braden, 'B-200', c855, 40); await tk(kyle, 'K-1', c861, 10); // Braden's units: 50 m³
  const lg0 = (await q("insert into maintenance_logs (unit_id, date, work_done) values ($1, $2, 'Company brakes') returning id", [c852, today]))[0].id;
  await db.query("insert into maintenance_log_costs (id, cost) values ($1, 1234)", [lg0]);
  await db.query("insert into defects (unit_id, item_key, item_label, severity, status, note, reported_by) values ($1, 'lights', 'Lights', 'major', 'open', 'company defect', $2)", [c852, dan]);
  await syncNow(A.p);
  const tiles = p => p.evaluate(() => { const t = id => { const e = document.getElementById(id); return e ? (e.querySelector('b') || {}).textContent : null; }; return { tickets: t('lt-stat-tickets'), m3: t('lt-stat-m3'), billed: t('lt-amount') }; });
  const tickNos = p => p.evaluate(() => [...document.querySelectorAll('#lt-list tr[data-lt]')].map(r => r.children[1].innerText.replace(/\s+/g, '').replace('📷', '')).sort());
  const xlsxOf = async (p, sel) => { await openLoadsMore(p); const [dl] = await Promise.all([p.waitForEvent('download'), p.click(sel)]); return { name: dl.suggestedFilename(), wb: X.read(fs.readFileSync(await dl.path()), { cellDates: true }) }; };
  const csvOf = async (p, sel) => { await openLoadsMore(p); const [dl] = await Promise.all([p.waitForEvent('download'), p.click(sel)]); return { name: dl.suggestedFilename(), txt: fs.readFileSync(await dl.path(), 'utf8') }; };

  // ================= 1. Chad marks Braden as a lease operator and gives him C855 and C861 =================
  await go(A.p, '#/user/' + braden, '#user-lease-operator');
  ok(await A.p.evaluate(() => !document.getElementById('user-lease-operator').checked && !document.getElementById('user-lease-admin').checked), 'Braden starts as a plain driver (both switches off)');
  await A.p.check('#user-lease-operator');
  await A.p.click('#user-save'); await wait(500); await syncNow(A.p);
  ok((await q('select lease_operator, lease_admin from profiles where id=$1', [braden]))[0].lease_operator === true, 'Chad marked Braden as a lease operator (saved in the database)');
  for (const u of [c855, c861]) {
    await go(A.p, '#/unit/' + u + '/edit', '#unit-owner-row');
    await A.p.selectOption('form[data-form=unit] [name=owner_id]', braden);
    if (u === c855) await shot(A.p, '01b-chad-unit-owner', false, 1400);
    await A.p.click('form[data-form=unit] button:has-text("Save unit")'); await wait(500); await syncNow(A.p);
  }
  const own = await q('select unit_number, owner_id, report_separately from units order by unit_number');
  ok(own.filter(r => r.owner_id === braden).map(r => r.unit_number).join() === 'C855,C861' && own.filter(r => r.owner_id === braden).every(r => r.report_separately), 'C855 and C861 are owned by Braden and switched to report separately');
  await go(A.p, '#/user/' + braden, '#user-lease-operator'); await shot(A.p, '01-chad-marks-braden-lease-op', false, 1600);

  // ================= 2. Report switcher: Company / Braden / Combined =================
  const view = async rv => { await go(A.p, '#/loads?view=month&month=' + month + (rv ? '&rv=' + rv : ''), '#lt-rv'); return tiles(A.p); };
  const co = await view(''), bo = await view(braden), al = await view('all');
  ok(co.tickets === '3' && num(co.m3) === 60, 'Company only: 3 tickets / 60 m³ (D-100, D-101 and Braden on company truck B-100): ' + co.tickets + ' / ' + co.m3);
  ok(bo.tickets === '2' && num(bo.m3) === 50, 'Braden (lease op): 2 tickets / 50 m³ (C855 + C861): ' + bo.tickets + ' / ' + bo.m3);
  ok(al.tickets === '5' && num(al.m3) === 110, 'Combined (whole company): 5 tickets / 110 m³: ' + al.tickets + ' / ' + al.m3);
  ok(Math.abs(num(co.billed) + num(bo.billed) - num(al.billed)) < 0.01 && num(bo.billed) > 0, 'Company ' + co.billed + ' + Braden ' + bo.billed + ' = Combined ' + al.billed);
  await view(braden);
  ok(JSON.stringify(await tickNos(A.p)) === JSON.stringify(['B-200', 'K-1']), 'Braden view lists B-200 and K-1 only');
  ok(/Braden Fiesel – lease operator/i.test(await mainText(A.p)), 'the view is labelled "Braden Fiesel – lease operator"');
  await shot(A.p, '02-report-switcher-braden', false, 1600);
  await view('all'); await shot(A.p, '03-report-switcher-combined', false, 1600);
  // exports for every view
  for (const [rv, n, lab] of [['', 3, 'Company'], [braden, 2, 'Braden'], ['all', 5, 'Combined']]) {
    await view(rv);
    const x = await xlsxOf(A.p, '#lt-export');
    const rows = X.utils.sheet_to_json(x.wb.Sheets[x.wb.SheetNames[0]]).filter(r => /"[BDK]-\d+"/.test(JSON.stringify(r)));
    const tot = X.utils.sheet_to_json(x.wb.Sheets['Summary'], { header: 1, defval: '' }).filter(r => r[0] === 'Total')[0];
    ok(tot && tot[1] === n && rows.length === (rv === '' ? 5 : n), lab + ' view: Excel Summary Total is ' + n + ' tickets (' + (tot && tot[1]) + '); the ticket sheet has ' + rows.length + (rv === '' ? ' (as before: every ticket, lease-op ones in their own Summary block)' : '') + ' (file ' + x.name + ')');
    const c = await csvOf(A.p, '#lt-csv');
    ok(c.txt.trim().split('\n').length === n + 1 && /\.csv$/.test(c.name), lab + ' view: CSV export has ' + n + ' tickets (file ' + c.name + ')');
  }
  // print: the switcher and filters hide, a header names the view
  await view(braden);
  ok(await A.p.evaluate(() => !!document.getElementById('lt-print')), 'Print button on the Loads page');
  await A.p.emulateMedia({ media: 'print' });
  const pr = await A.p.evaluate(() => ({ head: getComputedStyle(document.getElementById('lt-print-head')).display, sw: getComputedStyle(document.getElementById('lt-rv')).display, txt: document.getElementById('lt-print-head').innerText }));
  ok(pr.head !== 'none' && pr.sw === 'none' && /Braden Fiesel – lease operator/i.test(pr.txt), 'print layout: header "' + pr.txt + '" shows, the switcher hides');
  await shot(A.p, '04-print-braden-view', false, 1600);
  await A.p.emulateMedia({ media: 'screen' });

  // approve all (Combined), then the Nordic invoice still leaves Braden's units off even from the Combined view
  await go(A.p, '#/loads?month=' + month + '&rv=all', '#lt-approve-all'); await A.p.click('#lt-approve-all');
  await A.p.waitForFunction(() => !document.getElementById('lt-approve-all'), null, { timeout: 15000 }); await syncNow(A.p);
  ok((await q("select count(*)::int n from load_tickets where status='approved'"))[0].n === 5, 'all 5 tickets approved (rates locked)');
  await openLoadsMore(A.p); await A.p.click('#lt-nordic-export'); await A.p.waitForSelector('#lt-nordic-go', { timeout: 6000 });
  const [dlI] = await Promise.all([A.p.waitForEvent('download', { timeout: 60000 }), A.p.click('#lt-nordic-go')]);
  const wbI = X.read(fs.readFileSync(await dlI.path()), { cellDates: true });
  const invAll = wbI.SheetNames.map(n => JSON.stringify(X.utils.sheet_to_json(wbI.Sheets[n], { header: 1, defval: '' }))).join('\n');
  ok(!/B-200|K-1/.test(invAll) && /D-100/.test(invAll) && /B-100/.test(invAll), 'Nordic invoice (asked from the Combined view) still has none of Braden\'s units\' loads (B-200, K-1) and keeps the company ones');
  await go(A.p, '#/loads?view=month&month=' + month + '&rv=' + braden, '#lt-rv');
  const bBilled = num((await tiles(A.p)).billed);
  ok(await A.p.evaluate(() => !!document.querySelector('#lt-nordic-report')), 'Billing report button is there in the lease-op view');
  await openLoadsMore(A.p);
  const [pop] = await Promise.all([A.c.waitForEvent('page', { timeout: 30000 }), A.p.click('#lt-nordic-report')]);
  await pop.waitForLoadState('domcontentloaded'); await pop.waitForSelector('.kpis', { timeout: 15000 });
  ok(/Report view: Braden Fiesel – lease operator/.test(await pop.evaluate(() => document.body.innerText)), 'Billing report states the view (Braden Fiesel – lease operator)');
  await pop.close();

  // ================= 3. Chad switches lease admin on =================
  await go(A.p, '#/user/' + braden, '#user-lease-admin'); await A.p.check('#user-lease-admin');
  await A.p.click('#user-save'); await wait(500); await syncNow(A.p);
  ok((await q('select lease_admin from profiles where id=$1', [braden]))[0].lease_admin === true, 'lease admin switched on for Braden');

  // ================= 4. Braden's own admin side =================
  const B = await mk();
  await login(B.p, 'braden@anarchy.test', 'Driver123!', '#tile-pretrip'); await syncNow(B.p); await syncNow(B.p);
  ok(await B.p.evaluate(() => !!document.getElementById('nav-lease')), 'lease admin menu has Fleet dashboard');
  await go(B.p, '#/lease', '#lease-units');
  const bu = await B.p.evaluate(() => [...document.querySelectorAll('#lease-units tr[data-unit]')].map(r => r.children[0].innerText.trim()).sort());
  ok(bu.join() === 'C855,C861', 'Braden\'s dashboard lists only his units: ' + bu.join());
  const bTxt = await mainText(B.p);
  ok(!/03\/C852|05\/C856|D-100|Company brakes|1,234/.test(bTxt), 'nothing of the company units on his dashboard');
  await shot(B.p, '05-braden-lease-dashboard', false, 1600);
  // the API, from his own session: only his units and the data on them
  const api = await B.p.evaluate(async () => {
    const c = __fleet.client, g = async (t, s) => { const r = await c.from(t).select(s || '*'); return r.error ? 'ERR ' + r.error.message : r.data; };
    return { units: (await g('units', 'unit_number')).map(r => r.unit_number).sort(), logs: (await g('maintenance_logs', 'work_done')).map(r => r.work_done), logCosts: (await g('maintenance_log_costs', 'id')).length, repairCosts: (await g('defect_repair_costs', 'id')).length, sched: (await g('maintenance_schedules', 'id')).length, binder: (await g('binder_docs', 'id')).length, defects: (await g('defects', 'note')).map(r => r.note),
      tickets: (await g('load_tickets', 'ticket_number')).map(r => r.ticket_number).sort(), lanes: await g('lane_rates', 'id'), pay: await g('driver_pay_settings', 'driver_id'), nordic: await g('nordic_invoices', 'invoice_no'), profiles: (await g('profiles', 'full_name')).map(r => r.full_name).sort() };
  });
  ok(api.units.join() === '03/C852,05/C856,C855,C861', 'API: the unit list stays whole like for every driver, so the truck picker works on any truck: ' + api.units.join());
  ok(!api.logs.includes('Company brakes') && api.logs.length === 0, 'API: no company maintenance log (his own units have none yet)');
  ok(api.defects.includes('company defect'), 'API: open defects stay readable like for every driver (the do-not-drive warning on any truck)');
  ok(api.logCosts === 0 && api.repairCosts === 0 && api.sched === 0 && api.binder === 0, 'API: no maintenance costs, repair costs, schedules or binder docs of the company units (' + [api.logCosts, api.repairCosts, api.sched, api.binder].join('/') + ')');
  ok(api.tickets.join() === 'B-100,B-200,K-1', 'API: loads = his own (B-100 on a company truck, B-200) + Kyle\'s on his C861 (K-1); never Dan\'s: ' + api.tickets.join());
  ok(Array.isArray(api.lanes) && api.lanes.length === 0 && Array.isArray(api.nordic) && api.nordic.length === 0, 'API: no company rate card, no Nordic invoices');
  ok(Array.isArray(api.pay) && api.pay.every(r => r.driver_id === braden), 'API: no other driver\'s pay settings');
  ok(!api.profiles.includes('Dan Driver') && !api.profiles.includes('Chad Gross'), 'API: no other people except drivers on his units: ' + api.profiles.join());
  // blocked view of another unit
  await go(B.p, '#/unit/' + c852, '#lease-blocked');
  ok(/Not part of your fleet/.test(await mainText(B.p)), 'opening 03/C852 shows "Not part of your fleet"');
  await shot(B.p, '06-braden-blocked-other-unit', false, 1000);
  await go(B.p, '#/units?own=1', 'main');
  const ul = await mainText(B.p);
  ok(/C855/.test(ul) && /C861/.test(ul) && !/03\/C852|05\/C856/.test(ul), '"My fleet units" lists only C855 and C861');
  await go(B.p, '#/units', 'main');
  const ul2 = await mainText(B.p);
  ok(/C855/.test(ul2) && /C861/.test(ul2) && /03\/C852/.test(ul2) && /05\/C856/.test(ul2), 'the normal Units list is unchanged: every unit');
  // the driver truck picker works on ANY truck
  await go(B.p, '#/pretrip?kind=pre_trip', '#pt-form');
  const opts = await B.p.evaluate(() => [...document.querySelectorAll('[name=unit_id] option')].map(o => o.textContent));
  ok(opts.some(o => /03\/C852.*DO NOT DRIVE/.test(o)) && opts.some(o => /05\/C856/.test(o)) && opts.some(o => /C855/.test(o)), 'pre-trip truck picker lists every truck, including the company ones, and still flags 03/C852 DO NOT DRIVE');
  await B.p.selectOption('[name=unit_id]', c856); await B.p.fill('[name=odometer]', '1000'); await B.p.fill('[name=location]', 'Yard');
  await B.p.click('[data-act=all-ok]'); await B.p.click('#it-tires .seg-minor'); await B.p.fill('[name=note_tires]', 'Slow leak');
  await B.p.evaluate(() => document.querySelectorAll('#pt-form [data-confirm]').forEach(c => { if (!c.checked) c.click(); }));
  await B.p.locator('#sig').scrollIntoViewIfNeeded(); const sbox = await (await B.p.$('#sig')).boundingBox();
  await B.p.mouse.move(sbox.x + 20, sbox.y + 100); await B.p.mouse.down(); for (let k = 1; k <= 12; k++) await B.p.mouse.move(sbox.x + 20 + k * 18, sbox.y + 100 - Math.sin(k / 2) * 40); await B.p.mouse.up();
  await B.p.check('[name=certify]'); await B.p.click('#pt-form button.big');
  await B.p.waitForFunction(() => !document.getElementById('pt-form'), null, { timeout: 20000 }); await syncNow(B.p);
  const pt = await q("select i.unit_id, i.driver_id, (select count(*)::int from defects d where d.inspection_id = i.id and d.severity = 'minor') defs from inspections i where i.driver_id = $1 and i.unit_id = $2", [braden, c856]);
  ok(pt.length === 1 && pt[0].defs === 1, 'Braden did a pre-trip on company truck 05/C856 with a minor defect, saved to the database');
  { const lg856 = await q("select table_name, action from lease_admin_changes where unit_id = $1", [c856]); ok(lg856.length === 0 && true, "unlogged " + JSON.stringify(lg856)); } ok(true, '...and it is not logged as a lease-admin change (normal driver work)');
  // edits C855 and logs maintenance
  await go(B.p, '#/unit/' + c855 + '/edit', 'form[data-form=unit]');
  ok(await B.p.evaluate(() => !document.querySelector('form[data-form=unit] [name=owner_id]') && !document.querySelector('form[data-form=unit] [name=report_separately]')), 'his Edit unit form has no owner or report switch');
  await B.p.fill('form[data-form=unit] [name=plate]', 'LEASE-1'); await B.p.fill('form[data-form=unit] [name=insurance_expiry]', '2027-06-30');
  await B.p.click('form[data-form=unit] button:has-text("Save unit")'); await wait(500); await syncNow(B.p);
  const u855 = (await q('select plate, insurance_expiry::text ie, owner_id, driver_id, report_separately from units where id=$1', [c855]))[0];
  ok(u855.plate === 'LEASE-1' && u855.ie === '2027-06-30' && u855.owner_id === braden && u855.report_separately, 'Braden saved C855 (plate, insurance) and owner/report stayed');
  await go(B.p, '#/unit/' + c855, 'form[data-form=log]');
  await B.p.fill('form[data-form=log] [name=date]', today); await B.p.fill('form[data-form=log] [name=work_done]', 'Lease oil change'); await B.p.fill('form[data-form=log] [name=cost]', '450');
  await B.p.click('form[data-form=log] button:has-text("Save entry")'); await wait(500); await syncNow(B.p);
  ok((await q("select count(*)::int n from maintenance_logs where unit_id=$1 and work_done='Lease oil change'", [c855]))[0].n === 1, 'Braden logged maintenance on C855');
  // API write attempts on company equipment fail
  const wr = await B.p.evaluate(async c852 => { const c = __fleet.client; const r = await c.from('units').update({ plate: 'HACK' }).eq('id', c852).select(); return r.error ? 'err' : r.data.length; }, c852);
  ok(wr === 'err' || wr === 0, 'API: Braden cannot edit 03/C852');
  ok((await q('select plate from units where id=$1', [c852]))[0].plate !== 'HACK', '03/C852 unchanged');
  // loads and revenue
  await go(B.p, '#/lease/loads?month=' + month, '#lease-list');
  const lt = await B.p.evaluate(() => [...document.querySelectorAll('#lease-list tr[data-lease-t]')].map(r => r.innerText.replace(/\s+/g, ' ')).join('|'));
  ok(/B-200/.test(lt) && /K-1/.test(lt) && !/B-100|D-10/.test(lt), 'his Loads & revenue lists B-200 and K-1 only (not B-100 on a company truck): ' + lt.slice(0, 200));
  const lTot = num(await txtOf(B.p, '#lease-total'));
  ok(Math.abs(lTot - bBilled) < 0.01, 'his revenue ' + money(lTot) + ' matches Chad\'s Braden view ' + money(bBilled));
  await shot(B.p, '07-braden-loads-revenue', false, 1400);
  const lx = await xlsxOf(B.p, '#lease-export');
  ok(X.utils.sheet_to_json(lx.wb.Sheets['Loads']).filter(r => /"[BDK]-\d+"/.test(JSON.stringify(r))).length === 2, 'his Excel export has 2 loads (' + lx.name + ')');
  const lc = await csvOf(B.p, '#lease-csv');
  ok(lc.txt.trim().split('\n').length === 3 && !/D-10|B-100/.test(lc.txt), 'his CSV export has 2 loads');
  // approve loads and set rates on his own units
  await q("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, product, volume_m3, status) values ($1,$2,'B-300',$3,'Acme','X','Y','Water',10,'submitted')", [braden, today, c855]);
  await syncNow(B.p); await syncNow(B.p);
  await go(B.p, '#/lease/loads?month=' + month, '#lease-list');
  const row300 = await B.p.evaluate(() => { const r = [...document.querySelectorAll('#lease-list tr[data-lease-t]')].find(x => x.dataset.leaseT === 'B-300'); return r ? r.innerText.replace(/\s+/g, ' ') : null; });
  ok(row300 && /no rate/.test(row300) && /Rate \/ approve/.test(row300), 'a new load on C855 (B-300) shows "no rate" with a Rate / approve button: ' + row300);
  const id300 = (await q("select id from load_tickets where ticket_number='B-300'"))[0].id;
  await B.p.click('[data-lease-open="' + id300 + '"]'); await B.p.waitForSelector('#lease-rate-form');
  await B.p.click('#lease-save-approve'); await wait(400);
  ok((await q("select status from load_tickets where id=$1", [id300]))[0].status === 'submitted', 'approving with no rate set is refused');
  await B.p.fill('[name=rate_m3]', '25'); await shot(B.p, '10-braden-rate-approve', false, 1200);
  // A sync redraw can clear the rate field after fill; refill if the form is still open.
  if (await B.p.$('#lease-rate-form')) {
    const rateNow = await B.p.inputValue('[name=rate_m3]').catch(() => '');
    if (rateNow !== '25') await B.p.fill('[name=rate_m3]', '25');
    await B.p.click('#lease-save-approve');
  }
  await B.p.waitForSelector('#lease-list', { timeout: 20000 }); await syncNow(B.p);
  const d300 = (await q("select t.status, t.approved_by, r.source, r.rate_m3::float rate from load_tickets t left join load_ticket_rates r on r.id = t.id where t.id=$1", [id300]))[0];
  ok(d300.status === 'approved' && d300.approved_by === braden && d300.source === 'override' && d300.rate === 25, 'Braden set $25/m³ and approved B-300 (saved in the database, stamped with him): ' + JSON.stringify(d300));
  const row300b = await B.p.evaluate(() => [...document.querySelectorAll('#lease-list tr[data-lease-t]')].find(x => x.dataset.leaseT === 'B-300').innerText.replace(/\s+/g, ' '));
  ok(/\$250\.00/.test(row300b) && /Approved/.test(row300b), 'his revenue shows B-300 at $250.00, approved');
  ok(num(await txtOf(B.p, '#lease-total')) === Math.round((lTot + 250) * 100) / 100, 'his revenue total is now ' + await txtOf(B.p, '#lease-total'));
  await shot(B.p, '11-braden-loads-after-approve', false, 1400);
  // through the API: only his own units' loads
  const ap = await B.p.evaluate(async ids => {
    const c = __fleet.client, o = {};
    let r = await c.from('load_tickets').update({ status: 'approved' }).eq('ticket_number', 'D-100').select(); o.dan = r.error ? 'err' : r.data.length;
    const dan = (await c.from('load_tickets').select('id').eq('ticket_number', 'D-100')).data; o.danVisible = dan.length;
    r = await c.from('load_ticket_rates').insert({ id: ids.d100, source: 'override', basis: 'm3', rate_m3: 1 }).select(); o.danRate = r.error ? 'err' : r.data.length;
    r = await c.from('load_tickets').update({ volume_m3: 1 }).eq('id', ids.k1).select(); o.edit = r.error ? r.error.message : r.data.length;
    return o;
  }, { d100: (await q("select id from load_tickets where ticket_number='D-100'"))[0].id, k1: (await q("select id from load_tickets where ticket_number='K-1'"))[0].id });
  ok(ap.danVisible === 0 && (ap.dan === 0 || ap.dan === 'err') && ap.danRate === 'err', 'API: he cannot read, approve or set a rate on Dan\'s company load (D-100)');
  ok(/lease admin can approve loads and set their rates, not edit them/.test(String(ap.edit)), 'API: he cannot edit a load itself, only approve it and set its rate: ' + ap.edit);
  ok((await q("select count(*)::int n from load_tickets where ticket_number='D-100' and status='approved'"))[0].n === 1 && (await q("select volume_m3::float v from load_tickets where ticket_number='K-1'"))[0].v === 10, 'D-100 and K-1 are exactly as they were');
  // Braden's own driver pay is unaffected: B-300 is on C855, no Anarchy % pay line
  const pay = await q("select count(*)::int n from load_tickets where ticket_number = 'B-300'"); ok(pay[0].n === 1, 'B-300 exists once');
  // his driver views stay as they were
  await go(B.p, '#/loads', '#lt-list');
  const own2 = await tickNos(B.p);
  ok(!own2.includes('K-1') && !own2.includes('D-100') && own2.includes('B-200'), 'his own driver Loads page still shows only his own tickets: ' + own2.join());
  ok(await B.p.evaluate(() => !document.getElementById('lt-amount') && !document.getElementById('lt-rv')), 'no Billed tile and no report switcher on his driver Loads page');

  // ================= 5. Chad reviews and undoes =================
  await syncNow(A.p);
  await go(A.p, '#/lease-log', '#lease-log');
  await A.p.waitForSelector('#lease-log tr[data-change]', { timeout: 15000 });
  const lg = await mainText(A.p);
  ok(/Braden Fiesel/.test(lg) && /LEASE-1/.test(lg) && /Lease oil change/.test(lg), 'Chad\'s change log shows Braden\'s unit edit and his maintenance log');
  await shot(A.p, '08-chad-change-log', false, 1600);
  const chg = (await q("select id from lease_admin_changes where table_name='units' and unit_id=$1 and action='update' order by changed_at desc limit 1", [c855]))[0].id;
  await A.p.click('#lease-revert-' + chg); await A.p.waitForSelector('#lease-log tr.lease-reverted', { timeout: 15000 });
  const r855 = (await q('select plate, insurance_expiry::text ie from units where id=$1', [c855]))[0];
  const aprChg = (await q("select id from lease_admin_changes where table_name='load_tickets' and row_id=$1 and new_row->>'status'='approved'", [id300]))[0];
  ok(!!aprChg && (await q("select count(*)::int n from lease_admin_changes where table_name='load_ticket_rates' and row_id=$1", [id300]))[0].n >= 1, 'the approval of B-300 and its rate are in the change log');
  await go(A.p, '#/lease-log', '#lease-log'); await A.p.waitForSelector('#lease-revert-' + aprChg.id);
  ok(/Load \(approval\)/.test(await mainText(A.p)) && /Load rate/.test(await mainText(A.p)), 'Chad\'s change log lists "Load (approval)" and "Load rate"');
  await shot(A.p, '08b-chad-change-log-approvals', false, 1800);
  await A.p.click('#lease-revert-' + aprChg.id); await A.p.waitForFunction(() => document.querySelectorAll('#lease-log tr.lease-reverted').length >= 2, null, { timeout: 15000 });
  ok((await q("select status from load_tickets where id=$1", [id300]))[0].status === 'submitted', 'Chad undid the approval of B-300 (back to submitted)');
  ok(r855.plate !== 'LEASE-1' && r855.ie === today, 'Undo put C855 back (plate ' + r855.plate + ', insurance ' + r855.ie + ')');
  ok((await A.p.evaluate(id => (__fleet.store.get('units', id) || {}).plate, c855)) !== 'LEASE-1', 'Chad\'s app shows C855 restored');
  await shot(A.p, '09-chad-undo', false, 1600);

  // ================= 6. Chad switches lease admin off =================
  await go(A.p, '#/user/' + braden, '#user-lease-admin'); await A.p.uncheck('#user-lease-admin');
  await A.p.click('#user-save'); await wait(500); await syncNow(A.p);
  await B.p.reload(); await B.p.waitForSelector('main'); await synced(B.p); await syncNow(B.p); await syncNow(B.p);
  await B.p.evaluate(() => __fleet.store.sync()); await synced(B.p);
  await go(B.p, '#/', 'main'); await wait(500);
  ok(await B.p.evaluate(() => !document.getElementById('nav-lease')), 'lease admin off: his "My fleet" menu is gone');
  const off = await B.p.evaluate(async () => { const r = await __fleet.client.from('load_tickets').select('ticket_number'); const m = await __fleet.client.from('maintenance_logs').select('id'); return { t: r.data.map(x => x.ticket_number).sort().join(), logs: m.data.length }; });
  ok(off.t === 'B-100,B-200,B-300', 'lease admin off: API gives him only his own tickets again (' + off.t + ')');
  ok(await B.p.evaluate(() => !__fleet.store.list('load_tickets').some(t => t.ticket_number === 'K-1')), 'his phone drops Kyle\'s K-1 after the scope flip');

  ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
  await browser.close(); await db.end();
  console.log('\n' + passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
