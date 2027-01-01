// Local e2e: "report a unit separately" (fleet_43). C855 (Braden Fiesel's truck) is kept out of the company revenue and totals and shown in its own
// "C855 – reported separately" section, while Braden still pulls his own loads, rates, pay and statements exactly as before.
// Checks the setting (Edit unit), the Loads page (tiles, totals, by unit, month blocks), the dashboard tile, the Excel export, the Billing report,
// the no-truck rule, Braden's phone before and after, then takes screenshots into $SHOTS (c855-sep-*.png), desktop and 412px phone.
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
  const opt = { path: path.join(SHOTS, 'c855-sep-' + name + (phone ? '-phone' : '-desktop') + '.png'), fullPage: true };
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
  for (const [n, e] of [['Braden Fiesel', 'braden'], ['Dan Driver', 'dan']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e + '@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await syncNow(A.p);
  }
  const id = {}; (await q('select id, full_name from profiles')).forEach(r => { id[r.full_name] = r.id; });
  const braden = id['Braden Fiesel'], dan = id['Dan Driver'];

  // ---- data (current month): Dan on 03/C852, Braden on C855 (+ one load on a company truck, 05/C856, and one with no truck) ----
  const month = new Date().toISOString().slice(0, 7), today = new Date().toISOString().slice(0, 10);
  const mkUnit = async (no, leased) => (await q("insert into units (unit_number,type,make,year,leased) values ($1,'truck','Kenworth',2016,$2) returning id", [no, !!leased]))[0].id;
  const c852 = await mkUnit('03/C852', false), c855 = await mkUnit('C855', true), c856 = await mkUnit('05/C856', true);
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_m3, fsc_type, fsc_value) values ('Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6','m3',24,'percent',10)");
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 30), ($2, 25)", [braden, dan]);
  const tk = (drv, no, unit, m3) => db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, product, volume_m3, status) values ($1,$5,$2,$3,'Kelt','11-31-073-08W6','01-14-072-08W6','Produced water',$4,'approved')", [drv, no, unit, m3, today]);
  await tk(dan, 'D-100', c852, 28); await tk(dan, 'D-101', c852, 20);                     // company truck: $672 + $480 line-haul
  await tk(braden, 'B-100', c856, 12);                                                    // Braden on a company truck: stays in the company totals
  await tk(braden, 'B-200', c855, 40); await tk(braden, 'B-201', c855, 10);               // C855: $960 + $240 line-haul
  await tk(braden, 'B-300', null, 5);                                                     // no truck on the ticket
  // Nordic invoices of this month: one on 03/C852, one on C855
  await db.query("insert into nordic_invoices (invoice_no, work_month, unit_id, unit_label, sheet_name, tickets, subject_to_brokerage, total_due_submitted) values ('130', $1, $2, '03/C852', 'C852', 2, 1152, 4000), ('131', $1, $3, 'C855', 'C855', 2, 1200, 1500)", [month, c852, c855]);
  await syncNow(A.p);

  const tiles = p => p.evaluate(() => { const t = id => { const e = document.getElementById(id); return e ? (e.querySelector('b') || {}).textContent : null; }; return { tickets: t('lt-stat-tickets'), m3: t('lt-stat-m3'), hours: t('lt-stat-hours'), billed: t('lt-amount') }; });
  const rowsOf = (p, sel) => p.evaluate(s => [...document.querySelectorAll(s)].map(r => r.innerText.replace(/\s+/g, ' ').trim()), sel);
  const tickNos = p => p.evaluate(() => [...document.querySelectorAll('#lt-list tr[data-lt]')].map(r => r.children[1].innerText.replace(/\s+/g, '').replace('📷', '')).sort());

  // ================= BEFORE the switch: nothing changes =================
  await go(A.p, '#/loads?view=month&month=' + month, '#lt-list');
  const before = await tiles(A.p);
  ok(before.tickets === '6' && num(before.m3) === 115, 'before the switch the Loads page counts all 6 tickets / 115 m³ (' + before.tickets + ' / ' + before.m3 + ')');
  const billedAll = num(before.billed);
  ok(billedAll > 2700, 'before the switch Billed covers everything: ' + before.billed);
  ok(await A.p.evaluate(() => !document.getElementById('lt-sep') && !document.getElementById('lt-sep-banner') && !document.querySelector('.sep-pill')), 'no separate section, banner or pill appears while no unit is switched on');
  const beforeUnits = await rowsOf(A.p, '#lt-by-unit tbody tr');
  ok(beforeUnits.length === 4 && beforeUnits.some(r => /^C855/.test(r)), 'before the switch the By unit table lists C855 with the others: ' + beforeUnits.map(r => r.split(' ')[0]).join(', '));
  await go(A.p, '#/', '#tile-loads');
  const tileBefore = await txtOf(A.p, '#tile-loads');
  ok(/Load tickets this month/.test(tileBefore) && /\b6\b/.test(tileBefore) && !A.p.isClosed() && !/separate/i.test(tileBefore), 'before the switch the dashboard tile counts all 6: ' + tileBefore);
  await shot(A.p, '03-admin-loads-before', false, 1500);

  // ================= The setting (Edit unit) =================
  await go(A.p, '#/unit/' + c855 + '/edit', 'form[data-form=unit]');
  ok(await A.p.evaluate(() => { const c = document.getElementById('unit-report-separately'); return !!c && c.type === 'checkbox' && !c.checked; }), 'Edit unit has a "Report this unit separately" switch, off by default');
  ok(!(await q('select report_separately r from units where id=$1', [c855]))[0].r, 'C855 is not separate in the database yet');
  await A.p.check('#unit-report-separately');
  await shot(A.p, '01-setting', false, 1700);
  await A.p.click('form[data-form=unit] button:has-text("Save unit")'); await A.p.waitForSelector('text=Unit saved'); await syncNow(A.p);
  ok((await q('select report_separately r from units where id=$1', [c855]))[0].r === true && (await q("select count(*)::int n from units where report_separately"))[0].n === 1, 'saving stores report_separately = true on C855 only');
  ok(await A.p.evaluate(() => !!document.getElementById('unit-sep-badge')), 'the unit page now says "Reported separately"');
  await go(A.p, '#/units', 'table');
  ok(await A.p.evaluate(() => [...document.querySelectorAll('tr[data-type]')].filter(r => r.querySelector('.b-sep')).map(r => r.children[0].innerText.replace(/\s+/g, ' ').trim()).join('|') === 'C855 Separate'), 'only C855 carries the "Separate" tag on the Units list');

  // ================= AFTER: company totals leave C855 out =================
  await go(A.p, '#/loads?view=month&month=' + month, '#lt-list');
  const after = await tiles(A.p);
  // C855 has no assigned driver yet, so Braden's no-truck ticket B-300 is still a company ticket: 6 - 2 (B-200, B-201) = 4
  ok(after.tickets === '4' && num(after.m3) === 65, 'company tiles drop C855: 4 tickets / 65 m³ (' + after.tickets + ' / ' + after.m3 + ')');
  const sep1 = await txtOf(A.p, '#lt-sep');
  ok(/C855 – reported separately/i.test(sep1) && /Subtotal/i.test(sep1) && /\b2\b/.test(sep1) && /50/.test(sep1), 'a "C855 – reported separately" section shows its own subtotal (2 tickets, 50 m³): ' + sep1);
  const sepAmt = num(await A.p.evaluate(() => document.querySelector('#lt-sep tfoot th:last-child').textContent));
  ok(Math.abs((num(after.billed) + sepAmt) - billedAll) < 0.01 && sepAmt > 0 && num(after.billed) < billedAll, 'Billed (' + after.billed + ') + the C855 subtotal (' + money(sepAmt) + ') = the old total (' + before.billed + ')');
  const afterUnits = await rowsOf(A.p, '#lt-by-unit tbody tr');
  ok(afterUnits.length === 3 && !afterUnits.some(r => /^C855/.test(r)), 'the company By unit table no longer lists C855: ' + afterUnits.map(r => r.split(' ')[0]).join(', '));
  ok(!/C855/.test(await txtOf(A.p, '#lt-by-driver') + await txtOf(A.p, '#lt-by-customer')), 'the company by driver / customer / lane tables carry no C855 loads');
  const drvRows = await rowsOf(A.p, '#lt-by-driver tbody tr'); const braRow = drvRows.filter(r => /Braden/.test(r))[0];
  ok(/Braden Fiesel/.test(braRow) && /\b2\b/.test(braRow) && /\b17\b/.test(braRow), 'Braden appears in the company By driver table only with his company loads (B-100, B-300 = 2 tickets, 17 m³): ' + braRow);
  ok((await tickNos(A.p)).join() === 'B-100,B-200,B-201,B-300,D-100,D-101', 'the ticket list still shows every ticket, so nothing is hidden: ' + (await tickNos(A.p)).join());
  ok(await A.p.evaluate(() => [...document.querySelectorAll('#lt-list tr[data-lt]')].filter(r => r.querySelector('.sep-pill')).map(r => r.children[1].innerText.replace(/\s+/g, '')).sort().join() === 'B-200,B-201'), 'only B-200 and B-201 carry the "C855 – separate" tag');
  ok(/\+ 2 on C855 \(separate\)/.test(await txtOf(A.p, '.lt-month-block summary')), 'the month heading says "+ 2 on C855 (separate)" and its own totals leave them out: ' + await txtOf(A.p, '.lt-month-block summary'));
  await go(A.p, '#/loads?month=' + month, '#lt-list');
  ok((await tiles(A.p)).tickets === '4' && await A.p.evaluate(() => !!document.getElementById('lt-sep')), 'the Overview view leaves C855 out too and has the separate section');
  // filtering to C855 itself shows only that unit, with a banner, and its figures are C855's
  await A.p.click('#lt-sep-open'); await A.p.waitForSelector('#lt-sep-banner');
  const only = await tiles(A.p);
  ok(only.tickets === '2' && num(only.m3) === 50 && Math.abs(num(only.billed) - sepAmt) < 0.01 && /not part of the company totals/.test(await txtOf(A.p, '#lt-sep-banner')), 'filtering to C855 shows just its 2 tickets / 50 m³ / ' + only.billed + ' under a "not part of the company totals" banner');

  // ================= the no-truck rule: Braden's ticket with no truck follows C855 once he is its assigned driver =================
  await go(A.p, '#/unit/' + c855 + '/edit', 'form[data-form=unit]');
  await A.p.selectOption('form[data-form=unit] [name=driver_id]', braden);
  await A.p.click('form[data-form=unit] button:has-text("Save unit")'); await A.p.waitForSelector('text=Unit saved'); await syncNow(A.p);
  await go(A.p, '#/loads?view=month&month=' + month, '#lt-list');
  const after2 = await tiles(A.p);
  ok(after2.tickets === '3' && num(after2.m3) === 60, 'with Braden assigned to C855, his no-truck ticket B-300 joins C855: company 3 tickets / 60 m³ (' + after2.tickets + ' / ' + after2.m3 + ')');
  ok(/\b3\b/.test(await txtOf(A.p, '#lt-sep tfoot')) && /55/.test(await txtOf(A.p, '#lt-sep tfoot')), 'the C855 section is now 3 tickets / 55 m³: ' + await txtOf(A.p, '#lt-sep tfoot'));
  ok(await A.p.evaluate(() => [...document.querySelectorAll('#lt-list tr[data-lt]')].filter(r => r.querySelector('.sep-pill')).map(r => r.children[1].innerText.replace(/\s+/g, '')).sort().join() === 'B-200,B-201,B-300'), 'B-200, B-201 and B-300 are tagged separate; B-100 (Braden on 05/C856) is not');
  const sepAmt2 = num(await A.p.evaluate(() => document.querySelector('#lt-sep tfoot th:last-child').textContent));
  ok(Math.abs(num(after2.billed) + sepAmt2 - billedAll) < 0.01, 'company Billed + C855 subtotal still = the old total');
  await go(A.p, '#/loads?month=' + month, '#lt-sep'); await shot(A.p, '02-admin-loads-overview', false, 1800);
  await go(A.p, '#/loads?view=month&month=' + month, '#lt-sep'); await shot(A.p, '04-admin-loads-by-month-unit', false, 2300);
  await go(A.p, '#/loads?view=month&month=' + month + '&unit=' + c855, '#lt-sep-banner');
  ok((await tickNos(A.p)).join() === 'B-200,B-201,B-300', "the C855 filter lists the no-truck ticket too: " + (await tickNos(A.p)).join());

  // ================= dashboard tile =================
  await go(A.p, '#/', '#tile-loads');
  const tileAfter = await txtOf(A.p, '#tile-loads');
  ok(/Load tickets this month/.test(tileAfter) && /\b3\b/.test(tileAfter) && /\b60 m³/.test(tileAfter) && /C855 separate: 3 · \$1,320/.test(tileAfter), 'dashboard tile: company 3 tickets / 60 m³ plus a "C855 separate: 3 · $1,320" line: ' + tileAfter);
  await shot(A.p, '06-dashboard-tile', false, 1100);

  // ================= Excel export =================
  await go(A.p, '#/loads?view=month&month=' + month, '#lt-list');
  await openLoadsMore(A.p);
  const [dl] = await Promise.all([A.p.waitForEvent('download'), A.p.click('#lt-export')]); const xf = await dl.path();
  const wb = X.read(fs.readFileSync(xf), { cellDates: true });
  const sum = X.utils.sheet_to_json(wb.Sheets['Summary'], { header: 1, defval: '' });
  const find = t => sum.findIndex(r => String(r[0]).indexOf(t) === 0);
  const monthTotal = sum.filter(r => r[0] === 'Total')[0];
  ok(wb.SheetNames.length === 2 && monthTotal[1] === 3 && monthTotal[2] === 60, 'Excel Summary: company Total is 3 tickets / 60 m³ (' + monthTotal.slice(0, 3).join('/') + ')');
  const si = find('C855 – reported separately');
  ok(si > 0 && /not in the totals above/.test(sum[si][0]) && sum[si + 1][0] === 'C855' && sum[si + 1][1] === 3 && sum[si + 2][0] === 'Subtotal' && sum[si + 2][1] === 3 && sum[si + 2][2] === 55, 'Excel Summary has its own "C855 – reported separately" block with a Subtotal of 3 tickets / 55 m³');
  ok(Math.abs(sum[si + 2][12] - sepAmt2) < 0.01, 'Excel C855 subtotal $ = ' + money(sepAmt2));
  const mrows = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
  const mt = mrows.filter(r => /"[BD]-\d+"/.test(JSON.stringify(r)));
  ok(mt.length === 6, 'the month sheet still lists all 6 tickets (' + mt.length + ')');

  // ================= Billing report (Nordic history for this month) =================
  const hist = await A.p.evaluate(() => !!document.getElementById('lt-nordic-history'));
  ok(hist, 'the Nordic invoices card shows for this month');
  const card = await txtOf(A.p, '#lt-nordic-history');
  ok(/Total due as submitted \$4,000\.00/.test(card) && /130/.test(card) && !/\b131\b[^C]*\$1,500/.test(card.split('C855 – reported separately')[0]) && /C855 – reported separately: Nordic invoice 131 \(\$1,500\.00 total due\) is not in the figures above/i.test(card), 'Nordic card: company invoices exclude C855 invoice 131 ($4,000 only) and it is listed on its own line: ' + card.slice(0, 400));
  await shot(A.p, '05-nordic-card-and-sep', false, 2500);
  await openLoadsMore(A.p);
  const [pop] = await Promise.all([A.c.waitForEvent('page', { timeout: 30000 }), A.p.click('#lt-nordic-report')]);
  await pop.waitForLoadState('domcontentloaded'); await pop.waitForSelector('.kpis', { timeout: 15000 });
  const kp = await pop.evaluate(() => { const o = {}; document.querySelectorAll('.kpi').forEach(k => { o[k.querySelector('.k-lab').textContent.replace(/\d+$/, '').trim()] = k.querySelector('.k-val').textContent.trim(); }); return { o, txt: document.body.innerText }; });
  ok(kp.o['Total due'] === '$4,000.00', 'Billing report: Total due is the company invoices only ($4,000.00), not +$1,500 for C855 (' + kp.o['Total due'] + ')');
  ok(/C855 – reported separately: 3 tickets, \$1,320\.00 as priced in the app; Nordic invoice 131 \(\$1,500\.00 total due\)\. This is not in any figure in this report/i.test(kp.txt), 'Billing report footnote lists C855 – reported separately on its own');
  await shot(pop, '07-billing-report', false, 1900); await pop.close();

  // ================= Nordic invoice workbook: C855 loads are left OFF (Chad's decision 2) =================
  // the invoice only bills approved tickets: approve them as the admin would, on the whole month (no unit filter)
  await go(A.p, '#/loads?month=' + month, '#lt-nordic-export');
  await A.p.waitForSelector('#lt-approve-all'); await A.p.click('#lt-approve-all');
  await A.p.waitForFunction(() => !document.getElementById('lt-approve-all'), null, { timeout: 15000 }); await syncNow(A.p);
  ok((await db.query("select count(*)::int n from load_tickets where status='approved' and not deleted")).rows[0].n === 6, 'all 6 tickets approved');
  await openLoadsMore(A.p); await A.p.click('#lt-nordic-export'); await A.p.waitForSelector('#lt-nordic-go', { timeout: 6000 }).catch(async e => { throw new Error('no dialog; toast=' + await A.p.evaluate(() => [...document.querySelectorAll('.toast')].map(x => x.textContent).join('|')) + ' statuses=' + await A.p.evaluate(() => __fleet.store.list('load_tickets').map(t => t.status).join())); });
  const [dlI] = await Promise.all([A.p.waitForEvent('download', { timeout: 60000 }), A.p.click('#lt-nordic-go')]);
  const wbI = X.read(fs.readFileSync(await dlI.path()), { cellDates: true });
  const invAll = wbI.SheetNames.map(n => JSON.stringify(X.utils.sheet_to_json(wbI.Sheets[n], { header: 1, defval: '' }))).join('\n');
  ok(!/B-200|B-201|B-300/.test(invAll) && /D-100/.test(invAll) && /B-100/.test(invAll), 'Nordic invoice workbook has none of the C855 tickets (B-200, B-201, B-300) and still has the company ones (D-100, B-100)');
  ok(!wbI.SheetNames.some(n => /855/.test(n)), 'Nordic invoice workbook has no C855 tab: ' + wbI.SheetNames.join(', '));

  // ================= Braden, on his phone: every report exactly as before =================
  const B = await mk(PHONE);
  await login(B.p, 'braden@anarchy.test', 'Driver123!', '#tile-pretrip');
  await go(B.p, '#/loads', '#lt-list');
  const bLoads = await mainText(B.p), bNos = await tickNos(B.p);
  ok(bNos.join() === 'B-100,B-200,B-201,B-300', 'Braden sees all 4 of his tickets, including the C855 ones: ' + bNos.join());
  ok(!/separate|Subtotal|Billed|FSC|fuel surcharge|Nordic/i.test(bLoads) && await B.p.evaluate(() => !document.getElementById('lt-sep') && !document.getElementById('lt-amount') && !document.querySelector('.sep-pill, .lt-sep-card')), 'Braden\'s Loads page has no separate section, no pill, no Billed tile, no FSC');
  ok(/4\nTickets|Tickets\n4|4 Tickets/.test(bLoads.replace(/\n+/g, '\n')) || (await tiles(B.p)).tickets === '4', "Braden's own ticket count is 4 (nothing taken out)");
  await shot(B.p, '08-braden-loads', true, 2000);
  await go(B.p, '#/my-pay?month=' + month, '#lt-pay-statement');
  const bPay = await mainText(B.p);
  ok(/B-200/.test(bPay) && /B-201/.test(bPay) && /B-300/.test(bPay) && /B-100/.test(bPay), 'Braden\'s pay statement lists all 4 tickets, C855 included');
  // Chad's decision 1: C855 loads are not paid by Anarchy, so no % on them. Only B-100 (12 m³ × $24 = $288 → 30% = $86.40) is paid.
  ok(/\$288\.00/.test(bPay) && /\$86\.40/.test(bPay) && /30%/.test(bPay) && !/\$1,608\.00|\$482\.40/.test(bPay), 'Braden pay: only B-100 is paid ($288.00 line-haul, 30% = $86.40); no % on the C855 loads');
  ok((bPay.match(/not paid by Anarchy · no pay line/g) || []).length === 3 && /C855 loads are listed but not paid by Anarchy/.test(bPay), 'the 3 C855 loads (B-200, B-201, B-300) are listed with "not paid by Anarchy · no pay line" and a note under the statement');
  ok(!/D-100|D-101|FSC|fuel surcharge|separate/i.test(bPay.replace(/pre-FSC/gi, '')), "no other driver's tickets, no FSC, no 'separate' on his statement");
  const hasTables = await B.p.evaluate(() => ({ units: __fleet.store.list('units').map(u => u.unit_number + ':' + (u.report_separately ? 1 : 0)).sort().join(), others: __fleet.store.list('load_tickets').filter(t => t.driver_id !== __fleet.store.list('profiles').filter(p => /braden/.test(p.email || ''))[0].id).length, raw: ['lane_rates', 'customer_rates', 'load_ticket_rates', 'nordic_invoices', 'maintenance_log_costs'].map(t => __fleet.store.list(t).length).join() }));
  ok(hasTables.others === 0 && hasTables.raw === '0,0,0,0,0', "Braden's phone holds only his own tickets and none of the rate / Nordic / cost tables");
  await go(B.p, '#/my-pay?month=' + month, '#lt-pay-statement'); await shot(B.p, '09-braden-pay', true, 2000);
  // the same screens from the day before the switch: build them from a second Braden session with the switch off in the SAME data
  await db.query('update units set report_separately=false'); await syncNow(A.p); await syncNow(B.p);
  await go(B.p, '#/my-pay?month=' + month, '#lt-pay-statement'); const bPay0 = await mainText(B.p);
  const loadsNoEarned = p => p.evaluate(() => { const m = document.querySelector('main').cloneNode(true); const e = m.querySelector('#lt-stat-earned'); if (e) e.remove(); return m.textContent; });
  const earnedOf = p => p.evaluate(() => (document.querySelector('#lt-stat-earned b') || {}).textContent || '');
  await go(B.p, '#/loads', '#lt-list'); const bLoads0 = await loadsNoEarned(B.p), bEarned0 = await earnedOf(B.p);
  await db.query("update units set report_separately=true where unit_number='C855'"); await syncNow(A.p); await syncNow(B.p);
  await go(B.p, '#/my-pay?month=' + month, '#lt-pay-statement');
  ok(/\$1,608\.00/.test(bPay0) && /\$482\.40/.test(bPay0) && !/not paid by Anarchy/.test(bPay0) && await mainText(B.p) === bPay, "with the switch off Braden is paid % on every load as before ($482.40); switched back on, the C855 loads drop out of his pay only");
  await go(B.p, '#/loads', '#lt-list');
  // v83 sample: the driver's Loads page now has an "Earned this year" tile with his own pay, which (like My pay) leaves C855 out while the switch is on
  const bLoadsNow = await loadsNoEarned(B.p), bEarnedOn = await earnedOf(B.p);
  await db.query('update units set report_separately=false'); await syncNow(A.p); await syncNow(B.p);
  await go(B.p, '#/loads', '#lt-list'); const bLoadsOff = await loadsNoEarned(B.p);
  await db.query("update units set report_separately=true where unit_number='C855'"); await syncNow(A.p); await syncNow(B.p);
  ok(bLoads0 === bLoadsNow && bLoads0 === bLoadsOff, "Braden's Loads page apart from his Earned this year tile is word for word the same with the switch on and off");
  ok(/^\$/.test(bEarnedOn) && /^\$/.test(bEarned0) && bEarned0 !== bEarnedOn, 'his Earned this year tile shows his own pay, lower while C855 is reported separately (' + bEarnedOn + ') than with the switch off (' + bEarned0 + ')');

  // Braden's own Excel export: still his, still without company rates or dollar amounts
  await openLoadsMore(B.p);
  const [dl2] = await Promise.all([B.p.waitForEvent('download'), B.p.click('#lt-export')]); const wb2 = X.read(fs.readFileSync(await dl2.path()), { cellDates: true });
  const bSum = JSON.stringify(X.utils.sheet_to_json(wb2.Sheets['Summary'], { header: 1, defval: '' }));
  ok(wb2.SheetNames.includes('Summary') && !/separate/i.test(bSum) && /driver copy has no company rates/.test(bSum), "Braden's Excel export still works: his driver copy, no company rates, no 'separate' block");
  ok(X.utils.sheet_to_json(wb2.Sheets[wb2.SheetNames[0]]).filter(r => /"B-\d+"/.test(JSON.stringify(r))).length === 4, 'Braden export lists his 4 tickets, C855 included');
  const bRows = X.utils.sheet_to_json(wb2.Sheets[wb2.SheetNames[0]]).filter(r => /"B-\d+"/.test(JSON.stringify(r)));
  ok(bRows.filter(r => /B-20|B-300/.test(JSON.stringify(r))).length === 3 && bRows.filter(r => /B-20|B-300/.test(JSON.stringify(r))).every(r => r['My %'] === 0) && bRows.filter(r => /B-100/.test(JSON.stringify(r))).every(r => r['My %'] !== 0), "Braden's Excel copy sets My % to 0 on the 3 C855 rows so they add no pay, and leaves B-100 on his normal %");

  // Braden with rates hidden (the server prices his pay): same rule, C855 gets no pay line, B-100 is $288 x 30% = $86.40
  await db.query("insert into driver_pay_access (driver_id, can_see_rates, pay_type) values ($1, false, 'percent')", [braden]); await syncNow(B.p);
  await go(B.p, '#/my-pay?month=' + month, '#lt-pay-statement');
  const bPayH = await mainText(B.p);
  ok(/\$86\.40/.test(bPayH) && !/\$482\.40|\$1,608/.test(bPayH) && (bPayH.match(/not paid by Anarchy · no pay line/g) || []).length === 3, 'rates hidden: pay statement is $86.40 for B-100 and the 3 C855 loads have no pay line');
  const [dl3] = await Promise.all([B.p.waitForEvent('download'), (async () => { await go(B.p, '#/loads', '#lt-export'); await openLoadsMore(B.p); await B.p.click('#lt-export'); })()]);
  const wb3 = X.read(fs.readFileSync(await dl3.path()), { cellDates: true });
  const hRows = X.utils.sheet_to_json(wb3.Sheets[wb3.SheetNames[0]]).filter(r => /"B-\d+"/.test(JSON.stringify(r)));
  ok(hRows.length === 4 && hRows.filter(r => /B-20|B-300/.test(JSON.stringify(r))).every(r => r['My %'] === 0) && hRows.filter(r => /B-100/.test(JSON.stringify(r))).every(r => r['My %'] !== 0), "rates hidden: Braden's Excel copy sets My % to 0 on the C855 rows and leaves B-100 on his normal %");
  await db.query("delete from driver_pay_access where driver_id=$1", [braden]); await syncNow(B.p);

  // Dan (another driver): nothing of C855 reaches him
  const D = await mk(PHONE);
  await login(D.p, 'dan@anarchy.test', 'Driver123!', '#tile-pretrip');
  await go(D.p, '#/loads', '#lt-list');
  ok((await tickNos(D.p)).join() === 'D-100,D-101' && !/B-20|B-300|separate/i.test(await mainText(D.p)), "Dan sees only his own two tickets: none of Braden's C855 loads (the unit list in the filter is shared, as always)");

  // phone shots of the admin side
  const Ap = await mk(PHONE);
  await login(Ap.p, 'chad@anarchy.test', 'OwnerPass1!', '#tile-expired');
  await go(Ap.p, '#/loads?month=' + month, '#lt-sep'); await shot(Ap.p, '02-admin-loads-overview', true, 2600);
  await go(Ap.p, '#/unit/' + c855 + '/edit', 'form[data-form=unit]'); await Ap.p.evaluate(() => document.getElementById('unit-sep-row').scrollIntoView()); await shot(Ap.p, '01-setting', true, 2600);

  ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
  console.log('\n' + passed + ' checks passed');
  await browser.close(); await db.end();
})().catch(e => { console.error(e.message || e); process.exit(1); });
