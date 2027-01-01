// Admin Loads Brokerage tile: 16% of line-haul + wait + other + FSC on the filtered tickets.
// Chain-ups stay out. Drivers never see the tile. Example data only.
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
  const el = document.getElementById('lt-brokerage');
  const billed = document.getElementById('lt-amount');
  return {
    brokerage: el ? (el.querySelector('b') || {}).textContent : null,
    sub: el ? ((el.querySelector('.tile-sub') || {}).textContent || '') : null,
    billed: billed ? (billed.querySelector('b') || {}).textContent : null,
    tickets: (document.getElementById('lt-stat-tickets') || {}).textContent || '',
    afterBilled: !!(billed && billed.nextElementSibling && billed.nextElementSibling.id === 'lt-brokerage')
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

  const keltDecLine = r2(28 * 24), keltDecWait = 150, keltDecFsc = r2((keltDecLine + keltDecWait) * 0.18);
  const keltDecBase = r2(keltDecLine + keltDecWait + keltDecFsc); // chain-ups 2 × $100 stay out
  const arcDecBase = r2(7.5 * 197.12);
  const keltJunLine = r2(20 * 24), keltJunFsc = r2(keltJunLine * 0.18), keltJunBase = r2(keltJunLine + keltJunFsc);
  const all2026Base = r2(keltDecBase + arcDecBase + keltJunBase);
  const c850DecBase = keltDecBase;

  await go(A.p, '#/loads?year=2026&month=all', '#lt-brokerage');
  let t = await tile(A.p);
  ok(t.afterBilled, 'Brokerage tile sits next to Billed');
  ok(t.brokerage === money(r2(all2026Base * 0.16)), '2026 all months brokerage is 16% of $' + all2026Base + ' (' + t.brokerage + ')');
  ok(t.sub === '16% of ' + money(all2026Base), '2026 all months subline names the brokerage base (' + t.sub + ')');
  ok(/3/.test(t.tickets), '2026 all months uses the three 2026 tickets, not the 2027 ticket (' + t.tickets + ')');

  await go(A.p, '#/loads?year=2026&month=2026-12&unit=' + c850, '#lt-brokerage');
  t = await tile(A.p);
  ok(t.brokerage === money(r2(c850DecBase * 0.16)), 'C850 December brokerage is 16% of $' + c850DecBase + ' (' + t.brokerage + ')');
  ok(t.sub === '16% of ' + money(c850DecBase), 'C850 December subline excludes chain-ups (' + t.sub + ')');
  ok(t.billed !== t.brokerage, 'Billed still includes chain-ups so it is not the brokerage figure');

  await go(A.p, '#/loads?year=2026&month=all&q=EX-A1', '#lt-brokerage');
  t = await tile(A.p);
  ok(t.brokerage === money(r2(arcDecBase * 0.16)), 'Search EX-A1 brokerage follows that ticket (' + t.brokerage + ')');

  const D = await mk();
  await login(D, 'casey@anarchy.test', 'Driver123!');
  await go(D.p, '#/loads?year=2026&month=all', '#lt-list');
  ok(await D.p.evaluate(() => !document.getElementById('lt-brokerage') && !document.getElementById('lt-amount') && !/Brokerage/.test(document.querySelector('main').innerText)), 'driver Loads has no Brokerage tile and no Billed tile');

  ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
  console.log('ALL PASS', passed);
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
