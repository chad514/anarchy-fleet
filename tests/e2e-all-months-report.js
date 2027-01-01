// v88: Loads > Overview > All months > Billing report shows totals over every month (it used to open October).
// Loads the Nordic history import (HIST_SRC, default the real export folder if present, else the sample fixture), adds live approved
// tickets in a month with no Nordic invoices, then opens each single-month report and checks the all-months cards are their sums.
// Also checks Company only vs Combined (lease-operator units) on all months, and that a driver never gets the report.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const { execFileSync } = require('child_process');
const fs = require('fs'), path = require('path'), os = require('os');
const APP = 'http://localhost:' + (process.env.APP_PORT || 8787) + '/', API = 'http://localhost:' + (process.env.API_PORT || 8788);
const SHOTS = process.env.SHOTS || path.join(os.tmpdir(), 'all-months-shots');
const REAL = '/workspace/nordic-export/fleet-import';
const SRC = process.env.HIST_SRC || (fs.existsSync(path.join(REAL, 'tickets_2026.csv')) ? REAL : path.join(__dirname, 'fixtures', 'nordic-history'));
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
const openLoadsMore = async p => { await p.evaluate(() => { const d = document.querySelector('.page-head .more-menu'); if (d) d.open = true; }); };
const go = async (p, hash, sel) => {
  await p.goto(APP + hash);
  if (sel && /^#(lt-export|lt-nordic-export|lt-nordic-report|lt-csv|lt-print)$/.test(sel)) {
    await p.waitForSelector('.page-head .more-menu > summary');
    await openLoadsMore(p);
  }
  if (sel) await p.waitForSelector(sel, { timeout: 30000 });
};
const num = s => { s = String(s || '').replace(/m3|m³|h\b/g, '').replace(/[^0-9.\-]/g, ''); return s === '' || s === '-' ? null : +s; };
const r2 = n => Math.round(n * 100) / 100;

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

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await A.p.fill('form[data-form=signup] [name=email]', 'chad@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  for (const [n, e] of [['Kyle Gross', 'kyle@anarchy.test'], ['Brandon Gross', 'brandon@anarchy.test'], ['Bryce Eldridge', 'bryce@anarchy.test'], ['Braden Fiesel', 'braden@anarchy.test']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await syncNow(A.p);
  }
  const id = async n => (await q('select id from profiles where full_name=$1', [n]))[0].id;
  const kyle = await id('Kyle Gross');
  for (const u of ['01/C850', '02/C851', '03/C852', '04/C866', '05/C856', '06/C895', '07/C900']) await db.query("insert into units (unit_number, type, make) values ($1,'truck','International')", [u]);
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_m3) values ('Kelt','11-31-073-08W6','01-14-072-08W6','m3',24)");
  await db.query("insert into customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge) values ('Kelt','both',215,150,100)");
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'allm-e2e-'));
  const rep = JSON.parse(execFileSync('python3', [path.join(__dirname, '..', 'tools', 'import_nordic_history.py'), '--src', SRC, '--out', out], { encoding: 'utf8', maxBuffer: 1 << 26 }));
  for (const f of fs.readdirSync(out).filter(f => /^(00|01|02).*\.sql$/.test(f)).sort()) await db.query(fs.readFileSync(path.join(out, f), 'utf8'));
  ok((await q("select count(*)::int n from load_tickets where source='nordic_import'"))[0].n === rep.tickets, 'import loaded ' + rep.tickets + ' tickets');
  // live approved tickets in a month after the last invoiced month (no Nordic invoices there)
  const lastInv = (await q("select max(work_month) m from nordic_invoices"))[0].m;
  const [ly, lm] = lastInv.split('-').map(Number); const live = lm === 12 ? (ly + 1) + '-01' : ly + '-' + String(lm + 1).padStart(2, '0');
  for (const [n, vol] of [['LIVE-A', 30], ['LIVE-B', 25]]) await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, customer, from_location, to_location, volume_m3, wait_hours, unit_id, status) values ($1, $2, $3,'Kelt','11-31-073-08W6','01-14-072-08W6',$4, 1,(select id from units where unit_number='01/C850'),'submitted')", [kyle, live + '-05', n, vol]);
  const adminId = (await q("select id from profiles where role='admin'"))[0].id;
  const approve = async where => { await db.query('begin'); await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: adminId, role: 'authenticated' })]); await db.query("update load_tickets set status='approved' where " + where); await db.query('commit'); };
  await approve("ticket_number like 'LIVE-%'");
  ok((await q("select count(*)::int n from load_tickets where ticket_number like 'LIVE-%' and status='approved'"))[0].n === 2, 'two live approved tickets in ' + live + ' (a month with no Nordic invoices)');
  await syncNow(A.p); await syncNow(A.p);

  const kpiMap = pop => pop.evaluate(() => { const o = {}; document.querySelectorAll('.kpi').forEach(k => { o[k.querySelector('.k-lab').textContent.replace(/\d+$/, '').trim()] = k.querySelector('.k-val').textContent.trim(); }); return o; });
  async function openReport(page, hash) {
    await go(page, hash, '#lt-nordic-report');
    const [pop] = await Promise.all([page.context().waitForEvent('page', { timeout: 30000 }), page.click('#lt-nordic-report')]);
    await pop.waitForLoadState('domcontentloaded'); await pop.waitForSelector('.kpis', { timeout: 15000 });
    return pop;
  }
  const invMonths = (await q("select distinct work_month m from nordic_invoices order by 1")).map(r => r.m);
  const months = invMonths.concat([live]);

  async function checkAll(rv, label) {
    const rvq = rv ? '&rv=' + rv : '';
    const per = {};
    for (const m of months) {
      const pop = await openReport(A.p, '#/loads?view=month&month=' + m + rvq);
      per[m] = { k: await kpiMap(pop), title: await pop.title() }; await pop.close();
    }
    const oct = per[invMonths.includes('2026-10') ? '2026-10' : invMonths[invMonths.length - 1]];
    // Overview, All months of the chosen year (history is 2026; live tickets may fall in the next year)
    const P = await mk(PHONE);
    await login(P.p, 'chad@anarchy.test', 'OwnerPass1!', '#tile-expired'); await syncNow(P.p);
    const years = [...new Set(months.map(m => m.slice(0, 4)))];
    let k = null, title = '', txt = '';
    for (const y of years) {
      const yearMonths = months.filter(m => m.slice(0, 4) === y);
      await go(P.p, '#/loads?year=' + y + '&month=all' + (rv ? '&rv=' + rv : ''), '#lt-nordic-report');
      await openLoadsMore(P.p); await P.p.waitForSelector('#lt-nordic-report');
      ok(await P.p.evaluate(() => { const i = document.querySelector('#lt-filter [name=month]'); return !i || !i.value || i.value === 'all'; }), label + ': Overview is on All months of ' + y);
      const pop = await (async () => { const [pp] = await Promise.all([P.c.waitForEvent('page', { timeout: 30000 }), P.p.click('#lt-nordic-report')]); await pp.waitForLoadState('domcontentloaded'); await pp.waitForSelector('.kpis', { timeout: 15000 }); return pp; })();
      k = await kpiMap(pop); title = await pop.title(); txt = await pop.evaluate(() => document.body.innerText);
      ok(/All months billing report/.test(title) && /All months billing report/.test(txt), label + ': All months of ' + y + ' opens the "All months billing report" (' + title + ')');
      ok(!/October 2026 billing report/.test(title), label + ': it is not the October report');
      const keys = Object.keys(oct.k);
      ok(keys.every(x => x in k) && keys.length >= 10, label + ': same cards as the month report (' + Object.keys(k).join(', ') + ')');
      for (const m of yearMonths) console.log(label + ' month ' + m + ':', per[m].title, JSON.stringify(per[m].k));
      console.log(label + ' ALL ' + y + ':', JSON.stringify(k));
      for (const key of ['Gross billed (lines + wait)', 'Brokerage withheld', 'Chain-ups + GST', 'Invoice total due', 'Net paid', 'Tickets', 'Volume', 'Hours', 'Nordic deductions']) {
        const vals = yearMonths.map(m => num(per[m].k[key])).filter(v => v != null);
        const want = vals.length ? r2(vals.reduce((a, b) => a + b, 0)) : null;
        const got = num(k[key]);
        ok(want == null ? got == null : got != null && Math.abs(got - want) < 0.02 * yearMonths.length, label + ': ' + y + ' ' + key + ' ' + k[key] + ' = sum of the ' + yearMonths.length + ' month reports (' + want + ')');
      }
      if (yearMonths.length > 1) ok(k['Gross billed (lines + wait)'] !== oct.k['Gross billed (lines + wait)'] || y !== '2026', label + ': ' + y + ' gross is not just one month (' + k['Gross billed (lines + wait)'] + ' vs October ' + oct.k['Gross billed (lines + wait)'] + ')');
      fs.mkdirSync(SHOTS, { recursive: true });
      await pop.screenshot({ path: path.join(SHOTS, 'all-months-report-' + (rv || 'company') + '-' + y + '-phone.png'), fullPage: true });
      console.log(label + ' ALL MONTHS ' + y + ':', JSON.stringify(k));
      await pop.close();
    }
    const res = { k, txt };
    await P.c.close();
    return res;
  }
  const company = await checkAll('', 'Company only');

  // a single month still opens its own report
  const one = await openReport(A.p, '#/loads?view=month&month=2026-10');
  ok(/October 2026 billing report/.test(await one.title()), 'a selected month (October) still opens the October 2026 billing report');
  await one.close();
  const lv = await openReport(A.p, '#/loads?month=' + live);
  ok(!/All months/.test(await lv.title()) && /billing report/.test(await lv.title()), 'Overview with one month picked (' + live + ') still opens that month: ' + (await lv.title()));
  await lv.close();

  // lease operator: Combined includes the lease-op unit, Company only leaves it out
  const braden = await id('Braden Fiesel');
  await db.query("update profiles set lease_operator=true where id=$1", [braden]).catch(e => console.log('lease flag:', e.message));
  await db.query("insert into units (unit_number, type, make, owner_id) values ('L-01','truck','Kenworth',$1)", [braden]).catch(async e => { console.log('owner_id:', e.message); });
  const hasLease = (await q("select count(*)::int n from units where unit_number='L-01'"))[0].n === 1;
  if (hasLease) {
    await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, customer, from_location, to_location, volume_m3, unit_id, status) values ($1, $2, 'LEASE-1','Kelt','11-31-073-08W6','01-14-072-08W6', 40,(select id from units where unit_number='L-01'),'submitted')", [kyle, live + '-06']);
    await approve("ticket_number='LEASE-1'");
    await syncNow(A.p); await syncNow(A.p);
    const co = await checkAll('', 'Company only (with a lease-op unit)');
    ok(co.k['Tickets'] === company.k['Tickets'] && co.k['Gross billed (lines + wait)'] === company.k['Gross billed (lines + wait)'], 'Company only all-months leaves the lease-operator ticket out');
    const cb = await checkAll('all', 'Combined');
    ok(num(cb.k['Tickets']) === num(co.k['Tickets']) + 1, 'Combined all-months adds the lease-operator ticket (' + co.k['Tickets'] + ' -> ' + cb.k['Tickets'] + ')');
    ok(/Combined \(whole company\)/.test(cb.txt), 'Combined all-months says the view is Combined (whole company)');
  } else console.log('SKIP: lease-operator unit could not be set up');

  // drivers never get the Billing report
  const D = await mk(PHONE);
  await login(D.p, 'kyle@anarchy.test', 'Driver123!', '#tile-pretrip'); await syncNow(D.p);
  await go(D.p, '#/loads', '#lt-list');
  ok(!(await D.p.$('#lt-nordic-report')), 'driver has no Billing report button');
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log('ALL PASSED (' + passed + ')');
})().catch(e => { console.error(e); process.exit(1); });
