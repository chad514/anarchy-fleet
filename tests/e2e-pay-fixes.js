// e2e: m³ hours do not add hourly pay; submitted hourly prices from the card; period rounding;
// lane FSC is ignored; drivers still see no FSC or client rates.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') {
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 20000, 'synced');
};
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_pay_reimbursements, public.driver_pay_deductions, public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

  const A = await mk({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Bryce Hauler'); await A.p.fill('form[data-form=user-new] [name=email]', 'bryce@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Bryce Hauler'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Kyle Gross'); await A.p.fill('form[data-form=user-new] [name=email]', 'kyle@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Kyle Gross'); await synced(A.p);
  const bryce = (await q("select id from profiles where email='bryce@anarchy.test'"))[0].id;
  const kyle = (await q("select id from profiles where email='kyle@anarchy.test'"))[0].id;
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 25), ($2, 25)", [bryce, kyle]);
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry) values ('03','truck','International',2011,'2027-06-01','2027-06-01','2027-06-01')");
  const unit = (await q("select id from units where unit_number='03'"))[0].id;

  await db.query("insert into customer_rates (customer, basis, rate_m3, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('Kelt Exploration Ltd','both',null,215,150,100,'2026-01-01','percent',10), ('Arc','both',null,197.12,150,null,'2026-01-01','percent',20), ('Round Co','m3',1,null,null,null,'2026-01-01','none',null)");
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_m3, fsc_type, fsc_value, effective_date) values ('Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6','m3',24,'percent',99,'2026-01-01'), ('Round Co','pit','plant','m3',1,null,null,'2026-01-01')");

  const kyleTicket = (await q("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, status, source) values ($1,'2026-12-04','156981',$2,'Kelt','11-31-073-08W6','01-14-072-08W6',28,4,'submitted','app') returning id", [kyle, unit]))[0].id;
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, wait_hours, axles, status, source) values ($1,'2026-12-05','ARC-1',$2,'Arc','site-a','site-b',25,6.5,1.5,8,'submitted','app')", [kyle, unit]);

  // Bryce Dec 1–15 revenue $17,357.50. Per-ticket 25% rounding would drift; period rounding is $4,339.38.
  for (let i = 0; i < 16; i++) {
    await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status, source) values ($1,'2026-12-03',$2,$3,'Round Co','pit','plant',1000,'submitted','app')", [bryce, 'R-' + i, unit]);
  }
  for (let i = 0; i < 13; i++) {
    await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status, source) values ($1,'2026-12-08',$2,$3,'Round Co','pit','plant',100.01,'submitted','app')", [bryce, 'C-' + i, unit]);
  }
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status, source) values ($1,'2026-12-10','C-LAST',$2,'Round Co','pit','plant',57.37,'submitted','app')", [bryce, unit]);
  const owner = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;
  await db.query('begin');
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: owner, role: 'authenticated' })]);
  await db.query('set local role authenticated');
  await db.query("insert into driver_pay_reimbursements (driver_id, receipt_date, pay_period_start, description, amount, status) values ($1,'2026-12-09','2026-12-01','Gloves',40,'approved')", [bryce]);
  await db.query('commit');
  await synced(A.p);

  const D = await mk();
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', 'kyle@anarchy.test'); await D.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await D.p.click('form[data-form=login] button'); await D.p.waitForSelector('#tile-pretrip'); await synced(D.p);
  ok(await D.p.evaluate(() => __fleet.store.list('customer_rates').length === 0 && __fleet.store.list('lane_rates').length === 0 && __fleet.store.list('load_ticket_rates').length === 0), 'driver phone holds no client rates, lanes, or load_ticket_rates');

  await go(D.p, '#/load/' + kyleTicket, '#lt-driver-pay');
  const box = await D.p.evaluate(() => document.getElementById('lt-driver-pay').textContent);
  ok(/\$672\.00/.test(box) && /\$168\.00/.test(box) && !/Hourly/.test(box) && !/\$860/.test(box) && !/FSC|fuel surcharge/i.test(box), 'Kyle m³ ticket 156981 is $672 / $168.00 with no hourly add-on and no FSC');

  await go(D.p, '#/my-pay?month=2026-12', '#lt-pay-statement');
  const kylePay = await D.p.evaluate(() => document.querySelector('main').textContent);
  ok(/ARC-1/.test(kylePay) && /\$376\.57/.test(kylePay) && !/\$197\.12/.test(kylePay) && !/FSC|fuel surcharge/i.test(kylePay.replace(/pre-FSC/gi, '')), 'submitted Arc hourly ticket with no lane is priced from the card: driver pay $376.57, no client rate');

  const B = await mk();
  await go(B.p, '', 'form[data-form=login]');
  await B.p.fill('form[data-form=login] [name=email]', 'bryce@anarchy.test'); await B.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await B.p.click('form[data-form=login] button'); await B.p.waitForSelector('#tile-pretrip'); await synced(B.p);
  await go(B.p, '#/driver-pay/' + bryce + '/statement?month=2026-12&part=1-15', '#pay-stmt-gross');
  const stmt = await B.p.evaluate(() => ({
    gross: document.getElementById('pay-stmt-gross').textContent.trim(),
    gst: document.getElementById('pay-stmt-gst').textContent.trim(),
    sub: document.getElementById('pay-stmt-subtotal').textContent.trim(),
    totalPay: document.getElementById('pay-stmt-totalpay').textContent.trim(),
    net: document.getElementById('pay-stmt-net').textContent.trim(),
    reimb: (document.getElementById('pay-stmt-sum') || {}).innerText || '',
    txt: document.body.innerText
  }));
  ok(stmt.gross === '$4,339.38', 'Bryce Dec 1–15 pay subtotal is period revenue $17,357.50 × 25% = $4,339.38 (got ' + stmt.gross + ')');
  ok(stmt.gst === '$216.97', 'GST 5% is on gross pay only: $216.97 (got ' + stmt.gst + ')');
  ok(/Gloves/.test(stmt.reimb) && stmt.net === '$4,596.35', 'approved reimbursement is added after total pay and is not in GST (net ' + stmt.net + ')');
  ok(!/FSC|fuel surcharge/i.test(stmt.txt.replace(/pre-FSC/gi, '')), 'Bryce statement shows no FSC');

  await go(A.p, '#/load/' + kyleTicket, '#lt-rates');
  const adminFsc = await A.p.evaluate(() => {
    const f = document.getElementById('lt-rates');
    const v = f && f.elements && f.elements.ov_fsc_value ? f.elements.ov_fsc_value.value : '';
    return { value: v, txt: (f && f.textContent) || document.querySelector('main').textContent };
  });
  ok(String(adminFsc.value) === '10' && /\$67\.20 FSC/.test(adminFsc.txt) && !/\$665\.28/.test(adminFsc.txt), 'admin ticket uses the client 10% FSC ($67.20); the lane 99% FSC is ignored');
  const priced = await A.p.evaluate(() => {
    const t = document.querySelector('main').textContent;
    return /\$672/.test(t) && !/\$860/.test(t);
  });
  ok(priced, 'admin ticket amounts for the m³ load do not add hourly');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log('\nALL ' + passed + ' PAY-FIX E2E CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
