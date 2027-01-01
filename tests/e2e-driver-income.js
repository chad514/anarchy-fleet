// Driver year-to-date income: own pay only, imported history included from saved pay amounts,
// reimbursements stay out of pay/taxed total, imported rows without a pay amount are counted.
// Fixture dates are in 2026. My income defaults to the current year, so the checks open ?year=2026.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788';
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 25000, 'synced');
};
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };
const money = t => Number(String(t).replace(/[^0-9.]/g, ''));

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_pay_reimbursements, public.driver_pay_deductions, public.driver_pay_settings, public.load_ticket_import, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (who, email, pw) => { await go(who.p, '', 'form[data-form=login]'); await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button'); await who.p.waitForSelector('.tabbar', { timeout: 30000 }); await synced(who.p); };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  for (const [n, e] of [['Dan Driver', 'dan@anarchy.test'], ['Sam Hauler', 'sam@anarchy.test']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await synced(A.p);
  }
  const dan = (await q("select id from profiles where email='dan@anarchy.test'"))[0].id;
  const sam = (await q("select id from profiles where email='sam@anarchy.test'"))[0].id;
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry,driver_id) values ('03','truck','International',2011,'2027-06-01','2027-06-01','2027-06-01',$1)", [dan]);
  const unit = (await q("select id from units where unit_number='03'"))[0].id;
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 27), ($2, 25)", [dan, sam]);
  await db.query("insert into customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('Kelt Exploration Ltd','both',215,150,100,'2025-11-02','percent',18.7)");
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_m3, fsc_type, fsc_value) values ('Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6','m3',24,'percent',10)");
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_hour) values ('Kelt Exploration Ltd','14-29-74-8w6','01-14-072-08W6','hourly',215)");

  const ins = async (drv, date, num, from, to, vol, hrs, waitH, chain, source) => (await q(
    "insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, wait_hours, chain_ups, status, source) values ($1,$2,$3,$4,'Kelt Exploration Ltd',$5,$6,$7,$8,$9,$10,$11,$12) returning id",
    [drv, date, num, unit, from, to, vol, hrs, waitH, chain, source === 'nordic_import' ? 'approved' : 'submitted', source || 'app']
  ))[0].id;

  // Imported March: saved line $672 + wait $150, FSC $54.25 on the workbook (must never show). Dan 27% → $221.94
  const h1 = await ins(dan, '2026-03-12', 'H-1', '11-31-073-08W6', '01-14-072-08W6', 28, 0, 1, 0, 'nordic_import');
  await db.query("insert into load_ticket_import (id, line_amount, wait_amount, chain_up_amount, fsc_amount, fsc_pct) values ($1, 672, 150, 0, 54.25, 6.6)", [h1]);
  // Imported March with no saved line amount: count, do not guess from 3 wait hours × $150
  const h2 = await ins(dan, '2026-03-20', 'H-2', '11-31-073-08W6', '01-14-072-08W6', null, 0, 3, 0, 'nordic_import');
  await db.query("insert into load_ticket_import (id, wait_amount) values ($1, 450)", [h2]);
  // June cube: 28 m³ × $24 = $672 × 27% = $181.44
  await ins(dan, '2026-06-10', 'J-1', '11-31-073-08W6', '01-14-072-08W6', 28, 0, 0, 0, 'app');
  // November m³ lane with hours: cube $672 + wait $150 + chain $100 = $922 × 27% = $248.94 (hours do not add hourly)
  await ins(dan, '2026-11-05', 'N-1', '11-31-073-08W6', '01-14-072-08W6', 28, 2, 1, 1, 'app');
  // Sam's ticket must never appear on Dan's income page
  await ins(sam, '2026-12-03', 'S-1', '11-31-073-08W6', '01-14-072-08W6', 40, 0, 0, 0, 'app');
  await db.query("insert into driver_pay_deductions (driver_id, pay_period_start, amount, type, note) values ($1,'2026-06-01',40,'Fuel card','Dan fuel'), ($2,'2026-12-01',15,'Fuel card','Sam fuel')", [dan, sam]);
  const owner = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;
  await db.query('begin');
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: owner, role: 'authenticated' })]);
  await db.query('set local role authenticated');
  await db.query("insert into driver_pay_reimbursements (driver_id, receipt_date, pay_period_start, description, amount, status) values ($1,'2026-06-08','2026-06-01','Dan gloves',50,'approved'), ($2,'2026-12-04','2026-12-01','Sam meal',80,'approved')", [dan, sam]);
  await db.query('commit');
  await A.p.evaluate(() => __fleet.store.sync()); await synced(A.p);

  const D = await mk();
  await login(D, 'dan@anarchy.test', 'Driver123!');
  await D.p.click('button.menu[data-act=menu]');
  await D.p.evaluate(() => { const d = document.querySelector('details.nav-drop[data-cat=my-work]'); if (d) d.open = true; });
  await D.p.waitForSelector('#nav-my-income', { state: 'visible' });
  ok(await D.p.evaluate(() => { const a = document.getElementById('nav-my-pay'), b = document.getElementById('nav-my-income'); return !!a && !!b && a.nextElementSibling === b; }), 'driver menu: My income sits under My pay');
  await D.p.click('#nav-my-income'); await D.p.waitForSelector('#lt-income-months');
  await go(D.p, '#/my-income?year=2026', '#lt-income-months');

  const txt = sel => D.p.evaluate(s => (document.querySelector(s) || {}).textContent || '', sel);
  // 221.94 + 181.44 + 248.94 = 652.32; GST 32.62; taxed 684.94. Reimbursement $50 is not in those totals.
  ok((await txt('#lt-income-total')).trim() === '$652.32', 'YTD pay is $652.32 including imported history (got ' + (await txt('#lt-income-total')) + ')');
  ok((await txt('#lt-income-gst')).trim() === '$32.62' && (await txt('#lt-income-taxed')).trim() === '$684.94', 'taxed total is pay + GST 5%');
  ok((await txt('#lt-income-reimb')).trim() === '$50.00', 'approved reimbursement $50.00 is shown separately');
  ok((await txt('#lt-income-ded')).trim() === '$40.00', 'own fuel card deduction $40.00 is shown separately');
  ok(money(await txt('#lt-income-total')) !== 702.32 && money(await txt('#lt-income-taxed')) !== 734.94, 'reimbursement is not added into pay or the taxed total');
  ok((await txt('#lt-income-n')).trim() === '4' && (await txt('#lt-income-counted')).trim() === '3', '4 own tickets in 2026, 3 in the pay total');
  ok((await txt('#lt-income-m-2026-03')).includes('$221.94') && /1 without pay/.test(await txt('#lt-income-m-2026-03')), 'March uses the saved imported pay $221.94 and counts 1 ticket without pay');
  ok((await txt('#lt-income-m-2026-06')).includes('$181.44'), 'June cube pay $181.44');
  ok((await txt('#lt-income-m-2026-11')).includes('$248.94'), 'November m³ ticket with hours is cube + wait + chain, no hourly ($248.94)');
  ok(/no pay amount/.test(await txt('#lt-income-notes')) && /counted here, not guessed/.test(await txt('#lt-income-notes')), 'notes say imported rows without a pay amount are counted, not guessed');
  const main = await D.p.evaluate(() => document.querySelector('main').innerText);
  ok(!/FSC|fuel surcharge|S-1|\bSam\b|Sam fuel|Sam meal/i.test(main), 'no FSC, no other driver, no other driver deductions or reimbursements');
  ok(!/\$24\.00|\$215\.00|\$672\.00|\$922\.00|\$54\.25|18\.7/.test(main), 'no client rates, load totals, or imported FSC amounts');
  ok(await D.p.evaluate(() => __fleet.store.list('load_tickets').every(t => t.driver_id === __fleet.user.id)), "driver's phone holds only their own tickets");
  ok(await D.p.evaluate(() => (__fleet.store.list('load_ticket_import') || []).length === 0 && (__fleet.store.list('customer_rates') || []).length === 0 && (__fleet.store.list('load_ticket_rates') || []).length === 0), 'driver phone holds no import billing rows, client rates, or load_ticket_rates');
  ok(await D.p.evaluate(id => (__fleet.store.list('driver_ticket_pay') || []).every(r => r.driver_id === id), dan), 'driver_ticket_pay on the phone is only this driver');

  await D.p.evaluate(() => { localStorage.setItem('fleet-colour-mode', 'dark'); });
  await D.p.reload();
  await D.p.waitForSelector('#lt-income-months');
  ok(await D.p.evaluate(() => document.documentElement.getAttribute('data-theme') === 'dark'), 'income page can open in dark mode');
  const darkBg = await D.p.evaluate(() => getComputedStyle(document.querySelector('#lt-income-totals > div')).backgroundColor);
  ok(darkBg && darkBg !== 'rgb(255, 255, 255)', 'dark mode income tiles are not white (' + darkBg + ')');

  const S = await mk();
  await login(S, 'sam@anarchy.test', 'Driver123!');
  await go(S.p, '#/my-income?year=2026', '#lt-income-months');
  const samMain = await S.p.evaluate(() => document.querySelector('main').innerText);
  ok(!/H-1|J-1|N-1|Dan fuel|Dan gloves|\$652\.32|\$221\.94/.test(samMain), 'Sam does not see Dan tickets or Dan YTD pay');
  ok((await S.p.evaluate(() => document.getElementById('lt-income-reimb').textContent)).trim() === '$80.00', 'Sam sees only his own reimbursement');
  ok(await S.p.evaluate(() => __fleet.store.list('load_tickets').every(t => t.driver_id === __fleet.user.id)), "Sam's phone holds only Sam tickets");

  await go(D.p, '#/my-pay?month=2026-06', '#lt-pay-statement');
  ok(await D.p.evaluate(() => !!document.getElementById('lt-my-income-link')), 'My pay has a My income link');

  ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
  console.log('ALL PASS', passed);
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
