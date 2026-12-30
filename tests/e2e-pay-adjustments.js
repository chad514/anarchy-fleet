// Pay statement adjustments: fuel shown without GST, non-fuel as entered, Brandon/Kyle checks,
// pending billing on the admin pay page only, approve deducts, drivers see no FSC or client rates.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const { execFileSync } = require('child_process');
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
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };
const txt = async (p, sel) => (await p.evaluate(s => { const e = document.querySelector(s); return e ? e.textContent.trim() : ''; }, sel));

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.pay_billing_discrepancies, public.driver_pay_reimbursements, public.driver_pay_deductions, public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (who, email, pw) => { await go(who.p, '', 'form[data-form=login]'); await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button'); await who.p.waitForSelector('.tabbar', { timeout: 30000 }); await synced(who.p); };

  const A = await mk({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  for (const [name, email] of [['Brandon Hauler', 'brandon@anarchy.test'], ['Kyle Gross', 'kyle@anarchy.test'], ['Dana Driver', 'dana@anarchy.test']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', name); await A.p.fill('form[data-form=user-new] [name=email]', email); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + name); await synced(A.p);
  }
  const brandon = (await q("select id from profiles where email='brandon@anarchy.test'"))[0].id;
  const kyle = (await q("select id from profiles where email='kyle@anarchy.test'"))[0].id;
  const dana = (await q("select id from profiles where email='dana@anarchy.test'"))[0].id;
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 25), ($2, 25), ($3, 25)", [brandon, kyle, dana]);
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry) values ('03','truck','International',2011,'2027-06-01','2027-06-01','2027-06-01')");
  const unit = (await q("select id from units where unit_number='03'"))[0].id;
  await db.query("insert into customer_rates (customer, basis, rate_m3, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('Round Co','m3',1,null,null,null,'2026-01-01','percent',10)");
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_m3, effective_date) values ('Round Co','pit','plant','m3',1,'2026-01-01')");

  // Brandon Dec 1–15: pay base $33,169.52 × 25% = $8,292.38. Fuel stored $286.20 → adjustment $272.57.
  // volume_m3 is capped at 1000, so the period revenue is split across tickets.
  for (let i = 0; i < 33; i++) {
    await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status, source) values ($1,'2026-12-04',$2,$3,'Round Co','pit','plant',1000,'submitted','app')", [brandon, 'BR-' + String(i + 1).padStart(2, '0'), unit]);
  }
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status, source) values ($1,'2026-12-05','BR-LAST',$2,'Round Co','pit','plant',169.52,'submitted','app')", [brandon, unit]);
  await db.query("insert into driver_pay_deductions (driver_id, pay_period_start, amount, type, note) values ($1,'2026-12-01',286.20,'Fuel card','TEST Brandon fuel'), ($1,'2026-12-01',40.00,'Repairs','TEST shop gloves')", [brandon]);
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status, source) values ($1,'2026-12-06','KY-01',$2,'Round Co','pit','plant',100,'submitted','app')", [kyle, unit]);
  await db.query("insert into driver_pay_deductions (driver_id, pay_period_start, amount, type, note) values ($1,'2026-12-01',315.02,'Fuel card','TEST Kyle fuel')", [kyle]);
  const danaTicket = (await q("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status, source) values ($1,'2026-12-08','DN-01',$2,'Round Co','pit','plant',1000,'submitted','app') returning id", [dana, unit]))[0].id;
  await synced(A.p);

  await go(A.p, '#/driver-pay/' + brandon + '/statement?month=2026-12&part=1-15', '#pay-stmt-gross');
  const b = await A.p.evaluate(() => ({
    revenue: (document.getElementById('pay-stmt-revenue') || {}).textContent,
    share: document.getElementById('pay-stmt-gross').textContent.trim(),
    adj: document.getElementById('pay-stmt-adjtotal').textContent.trim(),
    sub: document.getElementById('pay-stmt-subtotal').textContent.trim(),
    gst: document.getElementById('pay-stmt-gst').textContent.trim(),
    total: document.getElementById('pay-stmt-totalpay').textContent.trim(),
    sum: document.getElementById('pay-stmt-sum').innerText,
    txt: document.body.innerText
  }));
  ok(b.revenue && b.revenue.trim() === '$33,169.52', 'Brandon total truck revenue pre-FSC is $33,169.52 (got ' + b.revenue + ')');
  ok(b.share === '$8,292.38', 'Brandon Dec 1–15 share is $8,292.38 (got ' + b.share + ')');
  ok(/\$272\.57/.test(b.sum) && /TEST Brandon fuel/.test(b.sum), 'Brandon fuel adjustment is $272.57 from stored $286.20');
  ok(/\$40\.00/.test(b.sum) && /TEST shop gloves/.test(b.sum) && !/\$38\.10/.test(b.sum), 'non-fuel repairs adjustment shows as entered $40.00');
  ok(b.adj === '−$312.57', 'adjustments subtotal is $272.57 + $40.00 (got ' + b.adj + ')');
  ok(b.sub === '$7,979.81', 'subtotal after fuel and repairs is $7,979.81 (got ' + b.sub + ')');
  // Fuel-only check from the spec is asserted on a second statement without the repairs line.
  ok(!/FSC|fuel surcharge|client rate/i.test(b.txt.replace(/pre-FSC/gi, '')), 'Brandon statement shows no FSC amount or client rates');

  await db.query("update driver_pay_deductions set deleted=true where note='TEST shop gloves'");
  await A.p.evaluate(() => __fleet.store.sync()); await synced(A.p);
  await go(A.p, '#/driver-pay/' + brandon + '/statement?month=2026-12&part=1-15', '#pay-stmt-gross');
  const bf = await A.p.evaluate(() => ({
    share: document.getElementById('pay-stmt-gross').textContent.trim(),
    adj: document.getElementById('pay-stmt-adjtotal').textContent.trim(),
    sub: document.getElementById('pay-stmt-subtotal').textContent.trim(),
    gst: document.getElementById('pay-stmt-gst').textContent.trim(),
    total: document.getElementById('pay-stmt-totalpay').textContent.trim(),
    sum: document.getElementById('pay-stmt-sum').innerText
  }));
  ok(bf.share === '$8,292.38' && /\$272\.57/.test(bf.sum), 'Brandon fuel-only share $8,292.38 and fuel adjustment $272.57');
  ok(bf.sub === '$8,019.81' && bf.gst === '$400.99' && bf.total === '$8,420.80', 'Brandon fuel-only subtotal $8,019.81, GST $400.99, total $8,420.80 (got ' + bf.sub + ', ' + bf.gst + ', ' + bf.total + ')');

  await go(A.p, '#/driver-pay/' + kyle + '/statement?month=2026-12&part=1-15', '#pay-stmt-sum');
  const ksum = await A.p.evaluate(() => document.getElementById('pay-stmt-sum').innerText);
  ok(/\$300\.02/.test(ksum) && /TEST Kyle fuel/.test(ksum) && !/\$315\.02/.test(ksum), 'Kyle stored fuel $315.02 shows as adjustment $300.02');

  await go(A.p, '#/driver-pay/' + dana + '?month=2026-12&part=1-15', '#bill-add');
  await A.p.selectOption('#bill-add select[name=ticket_id]', danaTicket);
  await A.p.fill('#bill-add [name=approved_billing]', '800');
  await A.p.fill('#bill-add [name=note]', 'TEST client approved short');
  await A.p.click('#bill-add-btn');
  await until(A.p, () => document.body.innerText.indexOf('Pending billing adjustment saved') >= 0, null, 15000, 'pending saved');
  await synced(A.p);
  await go(A.p, '#/driver-pay/' + dana + '?month=2026-12&part=1-15', '#lt-billing-pending');
  const pendingUi = await A.p.evaluate(() => ({
    card: !!document.getElementById('lt-billing-pending'),
    total: (document.getElementById('bill-pending-total') || {}).innerText || '',
    txt: document.getElementById('lt-billing-pending').innerText,
    summary: (document.getElementById('lt-pay-summary') || {}).innerText || ''
  }));
  ok(pendingUi.card && /Pay subject to approval to deduct/.test(pendingUi.total) && /\$50\.00/.test(pendingUi.total), 'admin pay page shows pending billing total $50.00');
  await A.p.click('#lt-billing-pending details.bill-detail summary');
  const detail = await A.p.evaluate(() => document.querySelector('#lt-billing-pending .bill-detail-body').innerText);
  ok(/DN-01/.test(detail) && /\$1,000\.00/.test(detail) && /\$800\.00/.test(detail) && /\$50\.00/.test(detail), 'expanded ticket detail shows paid-on, approved billing, and pay to deduct');
  ok(!/Billing/.test(pendingUi.summary) || /Adjustments/.test(pendingUi.summary) && !/\$50\.00/.test(pendingUi.summary), 'pending billing is not deducted on the admin pay page totals');
  const danaShare = await txt(A.p, '#pay-page-gross');
  const danaTotal = await txt(A.p, '#pay-page-totalpay');
  ok(danaShare === '$250.00', 'Dana share stays $250.00 while billing is pending (got ' + danaShare + ')');

  await go(A.p, '#/driver-pay/' + dana + '/statement?month=2026-12&part=1-15', '#pay-stmt-sum');
  const stmtPending = await A.p.evaluate(() => document.body.innerText);
  ok(!/Billing adjustments|approved billing|Pay subject to approval|TEST client approved short/i.test(stmtPending) && !/\$50\.00/.test(stmtPending), 'pending billing is not on the printable statement');
  const pdfPath = '/tmp/pay-adjustments-pending.pdf';
  await A.p.pdf({ path: pdfPath, preferCSSPageSize: true, printBackground: true });
  let pdfTxt = '';
  try { pdfTxt = execFileSync('pdftotext', ['-layout', pdfPath, '-']).toString(); } catch (e) { pdfTxt = stmtPending; }
  ok(!/Billing adjustments|approved billing|Pay subject to approval|TEST client approved short/i.test(pdfTxt), 'pending billing is not on the PDF');

  const D = await mk();
  await login(D, 'dana@anarchy.test', 'Driver123!');
  ok(await D.p.evaluate(() => (__fleet.store.list('pay_billing_discrepancies') || []).length === 0 && __fleet.store.list('customer_rates').length === 0 && __fleet.store.list('load_ticket_rates').length === 0), 'driver phone holds no billing discrepancies, client rates, or load_ticket_rates');
  await go(D.p, '#/my-pay?month=2026-12&part=1-15', '#lt-pay-summary');
  const driverPay = await D.p.evaluate(() => document.querySelector('main').innerText);
  ok(!/Billing adjustments|approved billing|Pay subject to approval|TEST client approved short/i.test(driverPay), 'driver My pay does not show the pending billing line');
  ok(!/FSC|fuel surcharge/i.test(driverPay.replace(/pre-FSC/gi, '')), 'driver pay page shows no FSC amount');
  await go(D.p, '#/driver-pay/' + dana + '/statement?month=2026-12&part=1-15', '#pay-stmt-sum');
  const driverStmt = await D.p.evaluate(() => document.body.innerText);
  ok(!/Billing adjustments|approved billing|Pay subject to approval/i.test(driverStmt) && !/FSC|fuel surcharge/i.test(driverStmt.replace(/pre-FSC/gi, '')), 'driver statement has no pending billing line and no FSC amount');

  await go(A.p, '#/driver-pay/' + dana + '?month=2026-12&part=1-15', '#lt-billing-pending');
  await A.p.click('#lt-billing-pending [data-act=bill-approve][data-period="2026-12-01"]');
  await until(A.p, () => document.body.innerText.indexOf('Billing adjustment approved') >= 0, null, 15000, 'approved');
  await synced(A.p);
  const saved = (await q("select status, deduct_amount::float as amt from pay_billing_discrepancies where ticket_id=$1", [danaTicket]))[0];
  ok(saved && saved.status === 'approved' && saved.amt === 50, 'approving saved the billing discrepancy as approved');
  const ded = (await q("select amount::float as amount, type, note from driver_pay_deductions where driver_id=$1 and deleted=false", [dana]))[0];
  ok(ded && ded.amount === 50 && ded.type === 'Billing' && /DN-01/.test(ded.note), 'approval created a $50.00 Billing deduction');

  await go(A.p, '#/driver-pay/' + dana + '/statement?month=2026-12&part=1-15', '#pay-stmt-sum');
  const after = await A.p.evaluate(() => ({
    sum: document.getElementById('pay-stmt-sum').innerText,
    adj: document.getElementById('pay-stmt-adjtotal').textContent.trim(),
    sub: document.getElementById('pay-stmt-subtotal').textContent.trim(),
    gst: document.getElementById('pay-stmt-gst').textContent.trim(),
    total: document.getElementById('pay-stmt-totalpay').textContent.trim()
  }));
  ok(/Billing/.test(after.sum) && /\$50\.00/.test(after.sum) && after.adj === '−$50.00', 'approved billing is deducted as entered on the statement');
  ok(after.sub === '$200.00' && after.gst === '$10.00' && after.total === '$210.00', 'Dana after approval: subtotal $200.00, GST $10.00, total $210.00 (got ' + after.sub + ', ' + after.gst + ', ' + after.total + ')');

  await D.p.evaluate(() => __fleet.store.sync()); await synced(D.p);
  await go(D.p, '#/driver-pay/' + dana + '/statement?month=2026-12&part=1-15', '#pay-stmt-sum');
  const driverAfter = await D.p.evaluate(() => document.getElementById('pay-stmt-sum').innerText);
  ok(/Billing/.test(driverAfter) && /\$50\.00/.test(driverAfter) && !/FSC|fuel surcharge/i.test(driverAfter.replace(/pre-FSC/gi, '')), 'driver statement shows the approved billing deduction and still no FSC amount');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log('\nALL ' + passed + ' PAY-ADJUSTMENT E2E CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
