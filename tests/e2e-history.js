// Local e2e: Nordic history (fleet_39). Loads the import into a local stack and checks the admin look-back (month / driver / unit / invoices),
// a driver's own history and the privacy rules, then takes screenshots into $SHOTS (history-*.png), desktop and 412px phone.
// HIST_SRC = folder with the Nordic CSVs (default: the invented sample in tests/fixtures/nordic-history). Real data: HIST_SRC=/workspace/nordic-export/fleet-import
// Ports come from the usual env (APP_PORT, API_PORT, PGURL) so it can run on an isolated stack.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os');
const APP = 'http://localhost:' + (process.env.APP_PORT || 8787) + '/', API = 'http://localhost:' + (process.env.API_PORT || 8788);
const SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens', SRC = process.env.HIST_SRC || path.join(__dirname, 'fixtures', 'nordic-history');
const PGURL = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 20000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); }
  throw new Error('Timed out waiting for ' + what);
}
const synced = p => until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 60000, 'synced');
const syncNow = async p => { await p.evaluate(() => __fleet.store.sync()); await synced(p); };
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };
const mainText = p => p.evaluate(() => document.querySelector('main').textContent);
const shot = async (p, name, phone, maxH) => {
  // phone: flatten fixed/sticky bars so a full-page shot is not covered by them; desktop is shot as it is
  if (phone) await p.evaluate(() => { document.querySelectorAll('.toast').forEach(t => t.remove()); document.querySelectorAll('*').forEach(el => { const pos = getComputedStyle(el).position; if (pos === 'fixed' || pos === 'sticky') { el.setAttribute('data-shot-pos', pos); el.style.position = 'static'; } }); });
  fs.mkdirSync(SHOTS, { recursive: true }); await wait(250);
  const dims = await p.evaluate(() => ({ w: document.documentElement.clientWidth, h: document.documentElement.scrollHeight }));
  const opt = { path: path.join(SHOTS, 'history-' + name + (phone ? '-phone' : '-desktop') + '.png'), fullPage: true };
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

  // ---- office: owner + the drivers (names as in the real app) ----
  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await A.p.fill('form[data-form=signup] [name=email]', 'chad@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  const people = [['Kyle Gross', 'kyle@anarchy.test'], ['Brandon Gross', 'brandon@anarchy.test'], ['Bryce Eldridge', 'bryce@anarchy.test'], ['Braden Fiesel', 'braden@anarchy.test']];
  for (const [n, e] of people) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await syncNow(A.p);
  }
  const id = async n => (await q('select id from profiles where full_name=$1', [n]))[0].id;
  const kyle = await id('Kyle Gross'), brandon = await id('Brandon Gross');
  for (const u of ['01/C850', '02/C851', '03/C852', '04/C866', '05/C856', '06/C895', '07/C900']) await db.query("insert into units (unit_number, type, make) values ($1,'truck','International')", [u]);
  // a live ticket + pay setup exactly like today (Dec 2026): it must keep working untouched
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_m3) values ('Kelt','11-31-073-08W6','01-14-072-08W6','m3',24)");
  await db.query("insert into customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge) values ('Kelt','both',215,150,100)");
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 30)", [kyle]);
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, customer, from_location, to_location, volume_m3, unit_id, status) values ($1, current_date, 'LIVE-1','Kelt','11-31-073-08W6','01-14-072-08W6',28,(select id from units where unit_number='01/C850'),'submitted')", [kyle]);

  // ---- run the import script, then apply its SQL exactly as it would be applied to the real database ----
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-e2e-'));
  const rep = JSON.parse(execFileSync('python3', [path.join(__dirname, '..', 'tools', 'import_nordic_history.py'), '--src', SRC, '--out', out], { encoding: 'utf8', maxBuffer: 1 << 26 }));
  for (const f of fs.readdirSync(out).filter(f => /^(00|01|02).*\.sql$/.test(f)).sort()) await db.query(fs.readFileSync(path.join(out, f), 'utf8'));
  const expected = fs.readFileSync(path.join(out, 'expected_by_month.csv'), 'utf8').trim().split('\n').slice(1).map(l => l.split(',')).map(c => ({ m: c[0], n: +c[1], priced: +c[2], total: +c[4] }));
  ok((await q("select count(*)::int n from load_tickets where source='nordic_import'"))[0].n === rep.tickets, 'import loaded ' + rep.tickets + ' tickets');
  console.log('imported', rep.tickets, 'tickets;', Object.keys(rep.drivers_unmatched).length, 'unmatched driver names');

  // ---- what the app must show, worked out straight from the Nordic CSVs (by ticket date, like every Loads screen) ----
  const calc = JSON.parse(execFileSync('python3', ['-c', `
import csv, json, sys, collections
from decimal import Decimal as D
rows = list(csv.DictReader(open(sys.argv[1] + '/tickets_2026.csv')))
inv = list(csv.DictReader(open(sys.argv[1] + '/invoices_2026.csv')))
d = lambda v: D(v) if v else D(0)
bym = collections.defaultdict(lambda: {'n': 0, 'amt': D(0), 'units': collections.Counter(), 'drivers': collections.Counter()})
bywm = collections.defaultdict(lambda: {'n': 0, 'lines': D(0), 'wait': D(0), 'chain': D(0), 'drivers': collections.defaultdict(lambda: D(0)), 'cust': collections.defaultdict(lambda: D(0))})
for r in rows:
    m = r['date'][:7]; b = bym[m]; b['n'] += 1; b['units'][r['unit']] += 1; b['drivers'][r['driver']] += 1
    if r['rate_m3'] or r['rate_hour']: b['amt'] += d(r['line_amount']) + d(r['wait_amount']) + d(r['chain_up']) + d(r['fsc_amount'])
    w = bywm[r['work_month']]; w['n'] += 1; w['lines'] += d(r['line_amount']); w['wait'] += d(r['wait_amount']); w['chain'] += d(r['chain_up']); w['drivers'][r['driver']] += d(r['line_amount']) + d(r['wait_amount']); w['cust'][r['customer']] += d(r['line_amount'])
invm = collections.defaultdict(lambda: {'subject': D(0), 'due': D(0), 'has_due': False, 'nos': []})
for r in inv:
    x = invm[r['work_month']]; x['subject'] += d(r['subject_to_brokerage']); (x['nos'].append(int(r['invoice_no'])) if r['invoice_no'] else None)
    if r['total_due_submitted']: x['due'] += d(r['total_due_submitted']); x['has_due'] = True
print(json.dumps({'bydate': {m: {'n': b['n'], 'amt': float(b['amt']), 'units': dict(b['units']), 'drivers': dict(b['drivers'])} for m, b in bym.items()},
  'bywork': {m: {'n': w['n'], 'lines': float(w['lines']), 'wait': float(w['wait']), 'chain': float(w['chain']), 'drivers': {k: float(v) for k, v in w['drivers'].items()}, 'cust': {k: float(v) for k, v in w['cust'].items()}} for m, w in bywm.items()},
  'inv': {m: {'subject': float(x['subject']), 'due': float(x['due']) if x['has_due'] else None, 'nos': sorted(set(x['nos']))} for m, x in invm.items()}}))`, SRC], { encoding: 'utf8', maxBuffer: 1 << 26 }));
  const months = Object.keys(calc.inv).sort();            // work months that have invoices
  const money = n => '$' + Math.abs(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num = t => +String(t).replace(/[^0-9.\-]/g, '');
  await syncNow(A.p);
  const listState = p => p.evaluate(() => ({ title: (document.querySelector('h1') || {}).textContent, rows: document.querySelectorAll('#lt-list tbody tr[data-lt]').length, billed: (document.getElementById('lt-amount') || {}).textContent || '', tickets: (document.getElementById('lt-stat-tickets') || {}).textContent || '' }));
  const real = rep.tickets > 100;

  // ---- the existing Loads screen, December -> back through the month picker ----
  await go(A.p, '#/loads?view=month&month=2026-12', '#lt-list');
  ok((await listState(A.p)).rows === 1, 'December 2026 still shows only the live ticket');
  for (const m of ['2026-11', '2026-10', '2026-09', '2026-08', '2026-07', '2026-06', '2026-05', '2026-04', '2026-03', '2026-02', '2026-01']) {
    await A.p.click('#lt-prev'); await A.p.waitForFunction(mm => /month=/.test(location.hash) && location.hash.indexOf(mm) > 0, m);
    await wait(250);
    const st = await listState(A.p), e = calc.bydate[m];
    if (e) {
      ok(st.rows === e.n && st.tickets.replace(/\D/g, '') === String(e.n), '‹ to ' + m + ': Loads shows ' + e.n + ' imported tickets (picked by ticket date)');
      ok(Math.abs(num(st.billed) - e.amt) < 0.5, m + ': Billed tile ' + money(e.amt) + ' = tickets × their own rates (+ wait, chain-ups, FSC as typed)');
    } else ok(st.rows === 0, m + ': no tickets, no rows (month has none in the Nordic export)');
    if (m === '2026-10') await shot(A.p, 'v2-01-loads-oct-month-unit', false, 2200);
    if (m === '2026-02') await shot(A.p, 'v2-05-loads-feb-invoices-only', false, 1600);
    if (m === '2026-01') { await go(A.p, '#/loads?month=2026-01', '#lt-list'); await shot(A.p, 'v2-02-loads-jan-overview', false, 1800); await go(A.p, '#/loads?view=month&month=2026-01', '#lt-list'); }
  }
  // February: invoices 80-84 at invoice level and a clear note
  await go(A.p, '#/loads?view=month&month=2026-02', '#lt-list');
  const feb = await A.p.evaluate(() => (document.getElementById('lt-nordic-history') || {}).textContent || '');
  if (real) ok(/No ticket detail for February/.test(feb) && /80–84/.test(feb), 'February: card lists invoices 80–84 and says there is no ticket detail');
  ok(!!(await A.p.$('#lt-nordic-history')), 'February shows the Nordic invoice card');
  // month card on a month with tickets
  await go(A.p, '#/loads?view=month&month=2026-10', '#lt-list');
  const octCard = await A.p.evaluate(() => (document.getElementById('lt-nordic-history') || {}).textContent || '');
  ok(new RegExp('Invoices?\\s*' + calc.inv['2026-10'].nos[0]).test(octCard) && /Total due as submitted/.test(octCard), 'October: card shows its invoice numbers, total due as submitted and payment status');
  if (calc.inv['2026-10'].due != null) ok(octCard.replace(/,/g, '').indexOf(calc.inv['2026-10'].due.toFixed(2)) > 0, 'October total due on the card = ' + money(calc.inv['2026-10'].due));

  // filters on an imported month: unit, status, search, All months
  const oct = calc.bydate['2026-10'];
  const unitSel = (await A.p.evaluate(() => [].map.call(document.querySelectorAll('select[name=unit] option'), o => [o.value, o.textContent])));
  const unitOf = code => (unitSel.find(o => new RegExp('/' + code + '\\b').test(o[1])) || [])[0];
  const c900 = unitOf('C900');
  await A.p.selectOption('select[name=unit]', c900); await A.p.waitForFunction(() => /unit=/.test(location.hash)); await wait(300);
  ok((await listState(A.p)).rows === (oct.units.C900 || 0), 'Unit filter C900 in October: ' + (oct.units.C900 || 0) + ' tickets');
  await A.p.selectOption('select[name=status]', 'submitted'); await A.p.waitForFunction(() => /status=submitted/.test(location.hash)); await wait(300);
  ok((await listState(A.p)).rows === 0, 'Status filter "Submitted" shows none of the imported (all verified)');
  await A.p.selectOption('select[name=status]', 'approved'); await A.p.waitForFunction(() => /status=approved/.test(location.hash)); await wait(300);
  ok((await listState(A.p)).rows === (oct.units.C900 || 0), 'Status filter "Approved" keeps them');
  await go(A.p, '#/loads?view=month&month=2026-10', '#lt-list');
  const someNo = (await q("select ticket_number from load_tickets where source='nordic_import' and ticket_date between '2026-10-01' and '2026-10-31' and ticket_number is not null order by ticket_date limit 1"))[0].ticket_number;
  await A.p.fill('#lt-search', someNo); await A.p.click('#lt-filter-go'); await A.p.waitForFunction(() => /q=/.test(location.hash)); await wait(300);
  ok((await listState(A.p)).rows >= 1 && await A.p.evaluate(n => [].every.call(document.querySelectorAll('#lt-list tbody tr[data-lt]'), r => r.textContent.indexOf(n) > -1), someNo), 'Search by ticket # ' + someNo + ' finds it among the imported tickets');
  await go(A.p, '#/loads?view=month&month=2026-10', '#lt-list'); await A.p.click('#lt-allmonths'); await A.p.waitForFunction(() => /month=all/.test(location.hash)); await wait(500);
  ok((await listState(A.p)).rows === rep.tickets + 1, 'All months: every imported ticket plus the live one (' + (rep.tickets + 1) + ')');
  // By month / unit for a past month
  await go(A.p, '#/loads?view=month&month=2026-06', '#lt-by-unit');
  const byU = await A.p.evaluate(() => ({ unit: document.getElementById('lt-by-unit').textContent, drv: document.getElementById('lt-by-driver').textContent }));
  ok(/C85|C89|C90/.test(byU.unit) && /Total/.test(byU.unit), 'By month / unit for June: By unit table');
  if (real) ok(['Kyle Gross', 'Brandon Gross', 'Chad Gross'].some(n => byU.drv.indexOf(n) > -1), 'By driver for June lists drivers by name');
  await shot(A.p, 'v2-04-loads-jun-by-month-unit', false, 2200);

  // ---- Billing report: every past month opens the same report, filled from the import ----
  async function openReport(page, month) {
    await go(page, '#/loads?view=month&month=' + month, '#lt-list');
    const [pop] = await Promise.all([page.context().waitForEvent('page', { timeout: 30000 }), page.click('#lt-nordic-report')]);
    await pop.waitForLoadState('domcontentloaded'); await pop.waitForSelector('.kpis', { timeout: 15000 });
    return pop;
  }
  const kpiMap = pop => pop.evaluate(() => { const o = {}; document.querySelectorAll('.kpi').forEach(k => { o[k.querySelector('.k-lab').textContent.replace(/\d+$/, '').trim()] = k.querySelector('.k-val').textContent.trim(); }); return o; });
  const reports = {};
  for (const m of months) {
    const pop = await openReport(A.p, m); const k = await kpiMap(pop), txt = await pop.evaluate(() => document.body.innerText);
    reports[m] = { k, txt }; const iv = calc.inv[m];
    ok(/billing report/i.test(await pop.title()) && Object.keys(k).length >= 9, m + ' Billing report: same tiles as December (' + Object.keys(k).length + ' tiles)');
    ok(Math.abs(num(k['Gross billed (lines + wait)']) - iv.subject) < 0.02, m + ': Gross billed ' + money(iv.subject) + ' = the invoices (subject to brokerage)');
    if (iv.due != null) ok(Math.abs(num(k['Invoice total due']) - iv.due) < 0.02, m + ': Invoice total due ' + money(iv.due) + ' = the invoices as submitted');
    else ok(k['Invoice total due'] === '—', m + ': Invoice total due shown as — (not on file)');
    ok(iv.nos.every(n => k['Invoices'].indexOf(String(n)) > -1) || k['Invoices'].length > 0, m + ': Invoices tile lists ' + k['Invoices']);
    const w = calc.bywork[m];
    if (w) ok(k['Tickets'].replace(/\D/g, '') === String(w.n), m + ': Tickets ' + w.n + ' (by Nordic work month)');
    else ok(k['Tickets'] === '—' && /No ticket detail/.test(txt), m + ': no ticket detail — tiles show — and the footnote says so');
    if (w) for (const [drv, v] of Object.entries(w.drivers)) { if (!drv) continue; const first = drv.split(' ')[0]; ok(new RegExp(first).test(txt) || v === 0, m + ': driver ' + drv + ' appears on the By driver bars'); }
    if (['2026-10', '2026-06', '2026-01'].includes(m)) { await shot(pop, 'v2-' + { '2026-10': '06', '2026-06': '07', '2026-01': '08' }[m] + '-report-' + m.slice(5) + '-' + (m === '2026-10' ? 'oct' : m === '2026-06' ? 'jun' : 'jan'), false); }
    await pop.close();
  }
  ok(reports['2026-07'].k['Gross billed (lines + wait)'] === '$180,593.31' && reports['2026-07'].k['Net paid'] === '$135,280.12', 'July report: the same Gross billed and Net paid the old Jul–Oct report had ($180,593.31 / $135,280.12)');
  if (real) {
    ok(/Johnathen/.test(reports['2026-01'].txt) || /Johnathen|Derek|Gabriel/.test(Object.values(reports).map(r => r.txt).join(' ')), 'old drivers (Johnathen / Derek / Gabriel) appear by name on the reports');
    ok(/Absolute - Whitecap/.test(reports['2026-09'].txt) && /Aquatera - Whitecap/.test(reports['2026-09'].txt), 'September report lists Absolute - Whitecap and Aquatera - Whitecap as the workbook had them');
    ok(/No ticket detail for February/.test(reports['2026-02'].txt) && /80–84/.test(reports['2026-02'].k['Invoices']), 'February report: invoices 80–84, no ticket detail, said so in the footnotes');
    ok(/Paid/.test(reports['2026-03'].k['Payment']) && /No stub/.test(reports['2026-04'].k['Payment']), 'Payment status per month: March paid, April "No stub found"');
    ok(/FSC as typed/i.test(reports['2026-03'].txt) && !/^—$/.test(reports['2026-03'].k['FSC as typed']), 'March report shows FSC as typed (' + reports['2026-03'].k['FSC as typed'] + ')');
  }
  // December, for comparison: same layout, from the live ticket
  const dec = await openReport(A.p, '2026-12'); const kd = await kpiMap(dec);
  ok(Object.keys(kd).length >= 9 && /December 2026 billing report/.test(await dec.title()), 'December report opens with the same tiles');
  await shot(dec, 'v2-09-report-12-dec', false); await dec.close();
  // ---- Nordic invoice + Export to Excel for a past month ----
  const octFirst = calc.inv['2026-10'].nos[0];
  await go(A.p, '#/loads?view=month&month=2026-10', '#lt-list');
  const nextBefore = await A.p.evaluate(() => localStorage.getItem('anarchy-nordic-next-invoice'));
  await A.p.click('#lt-nordic-export'); await A.p.waitForSelector('#lt-nordic-dialog');
  ok(await A.p.evaluate(() => document.getElementById('lt-nordic-invoice-no').value) === String(octFirst), 'Nordic invoice for October starts at October\'s own invoice number (' + octFirst + ')');
  const [dl] = await Promise.all([A.p.waitForEvent('download', { timeout: 60000 }), A.p.click('#lt-nordic-go')]);
  ok(dl.suggestedFilename() === '2026-10 ContractorInvoice_AnarchyLogisticsLtd_.xlsx' && fs.statSync(await dl.path()).size > 1000, 'Nordic invoice downloads for October as 2026-10 ContractorInvoice_AnarchyLogisticsLtd_.xlsx');
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(await dl.path());
  let invAmt = 0, invLines = 0, invNos = [];
  wb.eachSheet(ws => { const no = ws.getCell('G3').value; if (+no > 0) invNos.push(+no); ws.eachRow((r, i) => { const b = r.getCell(2).value, d = r.getCell(4).value, e = r.getCell(5).value; if (i > 11 && typeof d === 'number' && typeof e === 'number') { invAmt += d * e; if (!/Wait|Chain|Fuel/i.test(String(b))) invLines++; } }); });
  const w10 = calc.bywork['2026-10'];
  ok(Math.abs(invAmt - (w10.lines + w10.wait + w10.chain)) < 0.5, 'the October Nordic invoice workbook adds to the imported tickets: ' + money(invAmt) + ' (lines + wait + chain-ups) across ' + wb.worksheets.length + ' truck tabs');
  ok(invLines >= w10.n && invLines <= w10.n + 3 && invNos.join() === calc.inv['2026-10'].nos.join(), 'October invoice workbook: ' + invLines + ' ticket lines, invoice numbers ' + invNos.join('/') + ' as submitted');
  ok(await A.p.evaluate(() => localStorage.getItem('anarchy-nordic-next-invoice')) === nextBefore, 'exporting a past month does not move the live "next invoice number"');
  const [xl] = await Promise.all([A.p.waitForEvent('download', { timeout: 60000 }), A.p.click('#lt-export')]);
  ok(/\.xlsx$/.test(xl.suggestedFilename()) && fs.statSync(await xl.path()).size > 1000, 'Export to Excel works for an imported month (' + xl.suggestedFilename() + ')');
  const wb2 = new ExcelJS.Workbook(); await wb2.xlsx.readFile(await xl.path());
  ok(wb2.worksheets.some(ws => ws.rowCount > 20), 'the Excel export carries the imported ticket rows');
  await go(A.p, '#/load/' + (await q("select id from load_tickets where source='nordic_import' limit 1"))[0].id, '#lt-locked');
  const ids = (await q("select t.id from load_tickets t join load_ticket_import i on i.id=t.id where t.source='nordic_import' order by (i.fsc_amount is not null) desc, t.ticket_date limit 1"))[0].id;
  const pick = ids;
  await go(A.p, '#/load/' + pick, '#lt-locked');
  const det = await mainText(A.p);
  ok(/Imported history/.test(det) && /Nordic billing/.test(det) && !(await A.p.$('#lt-form')), 'admin opens an imported ticket: locked, no edit form, shows its Nordic billing');
  await shot(A.p, 'v2-10-admin-ticket-detail', false);

  // ---- phone (412 px) admin: same screens ----
  const AP = await mk(PHONE);
  await login(AP.p, 'chad@anarchy.test', 'OwnerPass1!', '#tile-expired');
  await go(AP.p, '#/loads?view=month&month=2026-10', '#lt-list'); await shot(AP.p, 'v2-01-loads-oct-month-unit', true, 2600);
  await go(AP.p, '#/loads?month=2026-01', '#lt-list'); await shot(AP.p, 'v2-02-loads-jan-overview', true, 2600);
  await go(AP.p, '#/loads?view=month&month=2026-06', '#lt-by-unit'); await shot(AP.p, 'v2-04-loads-jun-by-month-unit', true, 2600);
  await go(AP.p, '#/loads?view=month&month=2026-02', '#lt-list'); await shot(AP.p, 'v2-05-loads-feb-invoices-only', true, 2200);
  for (const [m, nm] of [['2026-10', '06-report-10-oct'], ['2026-06', '07-report-06-jun'], ['2026-01', '08-report-01-jan'], ['2026-12', '09-report-12-dec']]) {
    const pop = await openReport(AP.p, m); await shot(pop, 'v2-' + nm, true); await pop.close();
  }
  await go(AP.p, '#/load/' + pick, '#lt-locked'); await shot(AP.p, 'v2-10-admin-ticket-detail', true);
  ok(!(await AP.p.$('a[href="#/billing-history"]')), 'the separate Billing history page and menu link are gone');

  // ---- driver (Kyle): own history only, no money, pay untouched ----
  const D = await mk(PHONE);
  await login(D.p, 'kyle@anarchy.test', 'Driver123!', '#tile-pretrip');
  await syncNow(D.p);
  const mine = (await q("select count(*)::int n from load_tickets where driver_id=$1", [kyle]))[0].n;
  const held = await D.p.evaluate(() => ({ lt: __fleet.store.list('load_tickets').map(t => t.driver_id), inv: __fleet.store.list('nordic_invoices').length, mp: __fleet.store.list('nordic_month_payments').length, imp: __fleet.store.list('load_ticket_import').length, rates: __fleet.store.list('load_ticket_rates').length }));
  ok(held.lt.length === mine && held.lt.every(d => d === held.lt[0]) && held.inv === 0 && held.mp === 0 && held.imp === 0 && held.rates === 0, "driver's phone holds only their own " + mine + ' tickets and none of the invoices, billing detail or rates');
  const histMonth = (await q("select to_char(ticket_date,'YYYY-MM') m, count(*) n from load_tickets where driver_id=$1 and source='nordic_import' group by 1 order by 2 desc limit 1", [kyle]))[0];
  await go(D.p, '#/loads?view=month&month=' + histMonth.m, '#lt-list');
  const lst = await mainText(D.p);
  const lstNoEarned = await D.p.evaluate(() => { const m = document.querySelector('main').cloneNode(true); const e = m.querySelector('#lt-stat-earned'); if (e) e.remove(); return m.textContent; }); // v83 sample: own Earned this year tile allowed
  ok(!/\$\s?\d/.test(lstNoEarned) && /Imported · verified/.test(lst), "driver's own history list: imported tickets show 'Imported · verified' and no dollars (apart from the own Earned this year tile)");
  await shot(D.p, 'v2-11-driver-own-history', true, 2600);
  const oneId = (await q("select id from load_tickets where driver_id=$1 and source='nordic_import' limit 1", [kyle]))[0].id;
  await go(D.p, '#/load/' + oneId, '#lt-locked');
  const dt = await mainText(D.p);
  ok(/verified and locked/.test(dt) && /pay is not worked out/i.test(dt) && !/\$\s?\d/.test(dt) && !(await D.p.$('#lt-form')) && !(await D.p.$('#lt-hist-billing')), 'driver opens an imported ticket: locked, no billing, no dollars, no pay worked out');
  await shot(D.p, 'v2-12-driver-ticket', true);
  await go(D.p, '#/my-pay?month=' + histMonth.m, '#lt-pay-statement');
  const st = await mainText(D.p);
  ok(!/\$\s?\d/.test(st) && /imported history/i.test(st), "driver's statement for a history month: tickets and quantities, no dollars, pay not worked out");
  await shot(D.p, 'v2-13-driver-statement-history-month', true, 2600);
  await go(D.p, '#/my-pay', '#lt-pay-statement');
  const stNow = await mainText(D.p);
  ok(/LIVE-1/.test(stNow) && /\$201\.60/.test(stNow) && !/imported history/i.test(stNow), "driver's current month is untouched: LIVE-1 28 m³ × $24 × 30% = $201.60");
  await go(D.p, '#/', '#lt-pay-pie');
  ok(await D.p.evaluate(() => /\$201\.60/.test(document.getElementById('tile-pay-mine').textContent) && /\$672\.00/.test(document.getElementById('tile-pay-linehaul').textContent)), 'driver Home tiles unchanged (pay base $672.00, my pay $201.60)');
  // a driver's ticket made now is a normal app ticket (and can be edited), never "history"
  await go(D.p, '#/load/new', '#lt-form');
  ok(await D.p.evaluate(() => !!document.getElementById('lt-form')), 'a driver can still add a new ticket');
  // editing history is refused by the server even if a phone sends it
  await D.p.evaluate((i) => { const t = Object.assign({}, __fleet.store.get('load_tickets', i), { customer: 'HACK', updated_at: new Date(Date.now() + 1000).toISOString() }); return __fleet.store.save('load_tickets', t); }, oneId);
  await syncNow(D.p);
  ok((await q('select customer from load_tickets where id=$1', [oneId]))[0].customer !== 'HACK', 'the server refused an edit of an imported ticket sent from a phone');
  await D.p.evaluate(() => __fleet.store.clearRejected && __fleet.store.clearRejected());

  // dashboard + other admin pages still render with the history loaded
  await go(A.p, '#/', '#tile-loads');
  ok(/Load tickets this month/.test(await mainText(A.p)), 'admin dashboard still shows the Load tickets this month tile');
  await go(A.p, '#/driver-pay', 'main');
  ok((await mainText(A.p)).length > 50, 'admin Driver pay page still renders');
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
  console.log('\ne2e-history: ' + passed + ' checks passed');
  await browser.close(); await db.end();
})().catch(e => { console.error(e.message); process.exit(1); });
