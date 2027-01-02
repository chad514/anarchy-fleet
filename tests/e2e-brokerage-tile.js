// Admin Loads money tiles: Truck revenue, Brokerage, After brokerage.
// Truck revenue = line-haul + wait + other + FSC + chain-ups (same as table Total).
// Brokerage = 16% of line-haul + wait + other + FSC. Chain-ups stay out.
// After brokerage = Truck revenue − Brokerage. Drivers never see these tiles. Example data only.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const PGHOST = process.env.PGHOST || '/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
const r2 = n => Math.round((+n || 0) * 100) / 100;
const money = v => '$' + r2(v).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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
    if (s.pendingCount()) { if (s.syncing) await s.syncing; await s.sync(); }
  });
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 25000, 'synced');
};
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };
const tile = p => p.evaluate(() => {
  const text = id => { const e = document.getElementById(id); return e ? (e.querySelector('b') || {}).textContent : null; };
  const sub = id => { const e = document.getElementById(id); return e ? ((e.querySelector('.tile-sub') || {}).textContent || '') : null; };
  const label = id => { const e = document.getElementById(id); return e ? e.innerText : ''; };
  const revenue = document.getElementById('lt-amount');
  const brokerage = document.getElementById('lt-brokerage');
  return {
    revenue: text('lt-amount'),
    revenueSub: sub('lt-amount'),
    revenueLabel: label('lt-amount'),
    brokerage: text('lt-brokerage'),
    sub: sub('lt-brokerage'),
    after: text('lt-after-brokerage'),
    afterSub: sub('lt-after-brokerage'),
    tickets: (document.getElementById('lt-stat-tickets') || {}).textContent || '',
    order: !!(revenue && brokerage && revenue.nextElementSibling && revenue.nextElementSibling.id === 'lt-brokerage' && brokerage.nextElementSibling && brokerage.nextElementSibling.id === 'lt-after-brokerage')
  };
});

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_pay_reimbursements, public.driver_pay_deductions, public.driver_pay_settings, public.load_ticket_import, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (who, email, pw) => { await go(who.p, '', 'form[data-form=login]'); await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button'); await who.p.waitForSelector('.tabbar', { timeout: 30000 }); await synced(who.p); };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Example Admin'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  for (const [n, e] of [['Casey Driver', 'casey@anarchy.test'], ['Riley Hauler', 'riley@anarchy.test']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await synced(A.p);
  }
  const casey = (await q("select id from profiles where email='casey@anarchy.test'"))[0].id;
  const riley = (await q("select id from profiles where email='riley@anarchy.test'"))[0].id;
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry,driver_id,notes) values ('C850','truck','Kenworth',2018,'2027-06-01','2027-06-01','2027-06-01',$1,'EXAMPLE unit'), ('C856','truck','Peterbilt',2020,'2027-06-01','2027-06-01','2027-06-01',$2,'EXAMPLE unit')", [casey, riley]);
  const c850 = (await q("select id from units where unit_number='C850'"))[0].id;
  const c856 = (await q("select id from units where unit_number='C856'"))[0].id;
  await db.query("insert into customer_rates (customer, basis, rate_m3, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('Example Kelt','m3',24,0,150,100,'2025-11-02','percent',18), ('Example Arc','hourly',null,197.12,150,100,'2025-11-02','none',null)");
  const ins = async (drv, unit, date, num, customer, vol, hrs, waitH, chain) => (await q(
    "insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, wait_hours, chain_ups, status) values ($1,$2,$3,$4,$5,'A','B',$6,$7,$8,$9,'approved') returning id",
    [drv, date, num, unit, customer, vol, hrs, waitH, chain]
  ))[0].id;
  await ins(casey, c850, '2026-12-02', 'EX-K1', 'Example Kelt', 28, 0, 1, 2);
  await ins(riley, c856, '2026-12-11', 'EX-A1', 'Example Arc', 0, 7.5, 0, 0);
  await ins(casey, c850, '2026-06-10', 'EX-K2', 'Example Kelt', 20, 0, 0, 0);
  await ins(casey, c850, '2027-01-03', 'EX-NEW', 'Example Kelt', 10, 0, 0, 0);
  await A.p.evaluate(() => __fleet.store.sync()); await synced(A.p);

  const keltDecLine = r2(28 * 24), keltDecWait = 150, keltDecFsc = r2((keltDecLine + keltDecWait) * 0.18), keltDecChain = 200;
  const keltDecBase = r2(keltDecLine + keltDecWait + keltDecFsc); // chain-ups 2 × $100 stay out of brokerage
  const keltDecRev = r2(keltDecBase + keltDecChain);
  const arcDecBase = r2(7.5 * 197.12);
  const keltJunLine = r2(20 * 24), keltJunFsc = r2(keltJunLine * 0.18), keltJunBase = r2(keltJunLine + keltJunFsc);
  const all2026Base = r2(keltDecBase + arcDecBase + keltJunBase);
  const all2026Rev = r2(keltDecRev + arcDecBase + keltJunBase);
  const all2026Brk = r2(all2026Base * 0.16);
  const c850DecBase = keltDecBase, c850DecRev = keltDecRev, c850DecBrk = r2(c850DecBase * 0.16);

  await go(A.p, '#/loads?year=2026&month=all', '#lt-after-brokerage');
  let t = await tile(A.p);
  ok(t.order, 'Truck revenue, Brokerage, and After brokerage sit in that order');
  ok(/Truck revenue/.test(t.revenueLabel) && !/\bBilled\b/.test(t.revenueLabel), 'the old Billed tile is labeled Truck revenue (' + t.revenueLabel.replace(/\s+/g, ' ') + ')');
  ok(t.revenue === money(all2026Rev), '2026 all months Truck revenue is $' + all2026Rev + ' (' + t.revenue + ')');
  ok(t.revenueSub === 'incl. FSC', 'Truck revenue subline says incl. FSC (' + t.revenueSub + ')');
  ok(t.brokerage === money(all2026Brk), '2026 all months brokerage is 16% of $' + all2026Base + ' (' + t.brokerage + ')');
  ok(t.sub === '16% of ' + money(all2026Base), '2026 all months subline names the brokerage base (' + t.sub + ')');
  ok(t.after === money(r2(all2026Rev - all2026Brk)), '2026 all months After brokerage is Truck revenue minus Brokerage (' + t.after + ')');
  ok(t.afterSub === 'before GST', 'After brokerage subline says before GST (' + t.afterSub + ')');
  ok(/3/.test(t.tickets), '2026 all months uses the three 2026 tickets, not the 2027 ticket (' + t.tickets + ')');

  await go(A.p, '#/loads?year=2026&month=2026-12&unit=' + c850, '#lt-after-brokerage');
  t = await tile(A.p);
  ok(t.revenue === money(c850DecRev), 'C850 December Truck revenue includes chain-ups: $' + c850DecRev + ' (' + t.revenue + ')');
  ok(t.brokerage === money(c850DecBrk), 'C850 December brokerage is 16% of $' + c850DecBase + ' (' + t.brokerage + ')');
  ok(t.sub === '16% of ' + money(c850DecBase), 'C850 December subline excludes chain-ups (' + t.sub + ')');
  ok(t.after === money(r2(c850DecRev - c850DecBrk)), 'C850 December After brokerage is Truck revenue minus Brokerage (' + t.after + ')');
  ok(t.revenue !== t.brokerage, 'Truck revenue still includes chain-ups so it is not the brokerage figure');

  await go(A.p, '#/loads?year=2026&month=all&q=EX-A1', '#lt-after-brokerage');
  t = await tile(A.p);
  ok(t.brokerage === money(r2(arcDecBase * 0.16)), 'Search EX-A1 brokerage follows that ticket (' + t.brokerage + ')');
  ok(t.revenue === money(arcDecBase), 'Search EX-A1 Truck revenue follows that ticket (' + t.revenue + ')');

  const D = await mk();
  await login(D, 'casey@anarchy.test', 'Driver123!');
  await go(D.p, '#/loads?year=2026&month=all', '#lt-list');
  ok(await D.p.evaluate(() => !document.getElementById('lt-brokerage') && !document.getElementById('lt-amount') && !document.getElementById('lt-after-brokerage') && !/Brokerage|Truck revenue|After brokerage/.test(document.querySelector('main').innerText)), 'driver Loads has no Truck revenue, Brokerage, or After brokerage tile');

  ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
  console.log('ALL PASS', passed);
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
