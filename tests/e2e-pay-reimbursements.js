// Driver own pay statement, own deductions/reimbursements, admin approve, statement total.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const path = require('path');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const PGHOST = process.env.PGHOST || '/tmp';
const PHOTO = path.join(__dirname, 'fixtures', 'defect-photo.jpg');
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
const pad = n => String(n).padStart(2, '0');
async function until(page, fn, arg, ms = 20000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) {} await wait(150); }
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
const go = async (p, hash, sel) => {
  if (!hash) await p.goto(APP);
  else await p.evaluate(h => { location.hash = h; }, hash);
  if (sel) await p.waitForSelector(sel, { timeout: 30000 });
};

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_pay_reimbursements, public.driver_pay_deductions, public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (who, email, pw) => { await go(who.p, '', 'form[data-form=login]'); await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button'); await who.p.waitForSelector('.tabbar', { timeout: 30000 }); await synced(who.p); };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Pat Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dana Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dana@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dana Driver'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Sam Hauler'); await A.p.fill('form[data-form=user-new] [name=email]', 'sam@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Sam Hauler'); await synced(A.p);
  const dana = (await q("select id from profiles where email='dana@anarchy.test'"))[0].id;
  const sam = (await q("select id from profiles where email='sam@anarchy.test'"))[0].id;
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 27), ($2, 27)", [dana, sam]);
  const now = new Date(), ym = now.getFullYear() + '-' + pad(now.getMonth() + 1);
  const day = now.getDate() <= 15 ? '08' : '20';
  const part = now.getDate() <= 15 ? '1-15' : '16-end';
  const per = ym + '-' + (now.getDate() <= 15 ? '01' : '16');
  const fut = new Date(now.getFullYear() + 1, 0, 1).toISOString().slice(0, 10);
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry) values ('05','truck','Kenworth',2014,$1,$1,$1)", [fut]);
  const unit = (await q("select id from units where unit_number='05'"))[0].id;
  await db.query("insert into customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('Kelt','hourly',200,150,100,'2025-01-01','percent',8)");
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_hour) values ('Kelt','A-SITE','B-SITE','hourly',200)");
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, status) values ($1,$2,'RB-01',$3,'Kelt','A-SITE','B-SITE',10,4,'submitted')", [dana, ym + '-' + day, unit]);
  await db.query("insert into driver_pay_deductions (driver_id, pay_period_start, amount, type, note) values ($1,$2,40,'Fuel card','Dana fuel'), ($3,$2,15,'Fuel card','Sam fuel')", [dana, per, sam]);
  await A.p.evaluate(() => __fleet.store.sync()); await synced(A.p);

  await go(A.p, '#/', '.tabbar');
  await A.p.evaluate(() => __fleet.store.sync()); await synced(A.p);
  await go(A.p, '#/driver-pay/' + dana + '?month=' + ym + '&part=' + part, '#ded-list');
  ok(await A.p.evaluate(() => /Dana fuel/.test(document.getElementById('lt-deductions').innerText) && !/Sam fuel/.test(document.body.innerText)), 'admin Dana pay page shows Dana deduction only');

  const D = await mk();
  await login(D, 'dana@anarchy.test', 'Driver123!');
  ok(await D.p.evaluate(() => (__fleet.store.list('customer_rates') || []).length === 0 && (__fleet.store.list('load_ticket_rates') || []).length === 0), 'driver phone holds no client rates or load_ticket_rates');
  ok(await D.p.evaluate(id => (__fleet.store.list('driver_pay_deductions') || []).every(r => r.driver_id === id) && (__fleet.store.list('driver_pay_deductions') || []).some(r => r.note === 'Dana fuel') && !(__fleet.store.list('driver_pay_deductions') || []).some(r => r.note === 'Sam fuel'), dana), 'driver phone holds only her own deductions');
  await go(D.p, '#/my-pay?month=' + ym + '&part=' + part, '#lt-deductions');
  const mine = await D.p.evaluate(() => ({
    ded: document.getElementById('lt-deductions').innerText,
    rmb: !!document.getElementById('rmb-add'),
    stmt: !!document.getElementById('lt-pay-stmt-pick'),
    edit: !!document.querySelector('#lt-deductions [data-act=ded-next], #lt-deductions [data-act=ded-delete], #ded-add'),
    fsc: /FSC|fuel surcharge/i.test(document.body.innerText.replace(/pre-FSC/gi, '')),
    sam: /Sam fuel/.test(document.body.innerText)
  }));
  ok(/Dana fuel/.test(mine.ded) && mine.rmb && mine.stmt && !mine.edit && !mine.fsc && !mine.sam, 'driver My pay shows own deduction read-only, period picker, reimbursement form, no FSC');

  await D.p.fill('#rmb-add [name=receipt_date]', ym + '-' + day);
  await D.p.fill('#rmb-add [name=description]', 'Shop gloves');
  await D.p.fill('#rmb-add [name=amount]', '22.50');
  await D.p.setInputFiles('#rmb-file', PHOTO);
  await D.p.click('#rmb-add-btn');
  await until(D.p, () => document.body.innerText.indexOf('Reimbursement submitted') >= 0, null, 20000, 'submitted');
  await synced(D.p);
  await go(D.p, '#/my-pay?month=' + ym + '&part=' + part, '#lt-reimbursements');
  ok(await D.p.evaluate(() => /Shop gloves/.test(document.getElementById('lt-reimbursements').innerText) && /Pending/.test(document.getElementById('lt-reimbursements').innerText) && !document.querySelector('[data-act=rmb-approve]')), 'driver sees her pending reimbursement and cannot approve');
  const rid = (await q("select id, status, receipt_path from driver_pay_reimbursements where description='Shop gloves'"))[0];
  ok(rid && rid.status === 'pending' && /^reimbursements\//.test(rid.receipt_path || ''), 'reimbursement saved pending with a receipt path');

  await go(D.p, '#/driver-pay/' + dana + '/statement?month=' + ym + '&part=' + part, '#pay-stmt-net');
  const before = await D.p.evaluate(() => ({
    gst: document.getElementById('pay-stmt-gst').textContent.trim(),
    gross: document.getElementById('pay-stmt-gross').textContent.trim(),
    sub: document.getElementById('pay-stmt-subtotal').textContent.trim(),
    totalPay: document.getElementById('pay-stmt-totalpay').textContent.trim(),
    net: document.getElementById('pay-stmt-net').textContent.trim(),
    earned: ((__fleet.store && document.getElementById('lt-stat-earned')) || {}).textContent || ''
  }));
  ok(await D.p.evaluate(() => /Dana fuel/.test(document.getElementById('pay-stmt-sum').innerText) && !/Shop gloves/.test(document.getElementById('pay-stmt-sum').innerText) && !/FSC|fuel surcharge/i.test(document.body.innerText.replace(/pre-FSC/gi, ''))), 'pending reimbursement is not on the statement; deduction is; no FSC');

  const S = await mk();
  await login(S, 'sam@anarchy.test', 'Driver123!');
  ok(await S.p.evaluate(() => !(__fleet.store.list('driver_pay_deductions') || []).some(r => r.note === 'Dana fuel') && !(__fleet.store.list('driver_pay_reimbursements') || []).some(r => r.description === 'Shop gloves')), 'other driver phone does not hold Dana deductions or reimbursements');
  await go(S.p, '#/driver-pay/' + dana, 'h1');
  ok(await S.p.evaluate(() => /Admins only/.test(document.body.innerText) && !/Dana fuel|Shop gloves/.test(document.body.innerText)), 'other driver cannot open Dana pay page');
  await go(S.p, '#/driver-pay/' + dana + '/statement?month=' + ym + '&part=' + part, 'h1');
  ok(await S.p.evaluate(() => /Admins only/.test(document.body.innerText) && !document.querySelector('#pay-stmt')), 'other driver cannot open Dana statement');

  await A.p.evaluate(() => __fleet.store.sync()); await synced(A.p);
  await go(A.p, '#/driver-pay/' + dana + '?month=' + ym + '&part=' + part, '#lt-reimbursements');
  ok(await A.p.evaluate(() => !!document.querySelector('[data-act=rmb-approve]')), 'admin sees Approve on the pending reimbursement');
  await A.p.click('[data-act=rmb-approve]');
  await until(A.p, () => document.body.innerText.indexOf('Reimbursement approved') >= 0, null, 15000, 'approved');
  await synced(A.p);
  ok((await q("select status from driver_pay_reimbursements where id=$1", [rid.id]))[0].status === 'approved', 'admin approve saved');

  await go(A.p, '#/driver-pay/' + dana + '/statement?month=' + ym + '&part=' + part, '#pay-stmt-net');
  const after = await A.p.evaluate(() => ({
    gst: document.getElementById('pay-stmt-gst').textContent.trim(),
    gross: document.getElementById('pay-stmt-gross').textContent.trim(),
    sub: document.getElementById('pay-stmt-subtotal').textContent.trim(),
    totalPay: document.getElementById('pay-stmt-totalpay').textContent.trim(),
    net: document.getElementById('pay-stmt-net').textContent.trim(),
    sum: document.getElementById('pay-stmt-sum').innerText,
    payable: document.querySelector('.ps-total-box').innerText
  }));
  const money = t => Number(String(t).replace(/[^0-9.]/g, ''));
  ok(/Reimbursements/.test(after.sum) && /Shop gloves/.test(after.sum) && /\+\$22\.50/.test(after.sum.replace(/\s/g, '')), 'approved reimbursement is its own Reimbursements line after total pay');
  ok(after.gst === before.gst && after.gross === before.gross && after.sub === before.sub && after.totalPay === before.totalPay, 'approving a reimbursement leaves GST, pay subtotal, and total pay unchanged (' + before.gst + ', ' + before.totalPay + ')');
  ok(Math.abs(money(after.net) - (money(before.net) + 22.50)) < 0.001, 'amount payable rises by exactly the reimbursement (' + before.net + ' -> ' + after.net + ')');
  ok(/Amount payable/.test(after.payable) && /Total pay/.test(after.sum), 'statement shows Total pay and Amount payable');

  await D.p.evaluate(() => __fleet.store.sync()); await synced(D.p);
  await go(D.p, '#/my-pay?month=' + ym + '&part=' + part, '#lt-reimbursements');
  ok(await D.p.evaluate(() => /Approved/.test(document.getElementById('lt-reimbursements').innerText) && !document.querySelector('[data-act=rmb-approve]')), 'driver sees Approved and still cannot approve');
  await go(D.p, '#/driver-pay/' + dana + '/statement?month=' + ym + '&part=' + part, '#pay-stmt-net');
  const driverAfter = await D.p.evaluate(() => ({
    gst: document.getElementById('pay-stmt-gst').textContent.trim(),
    totalPay: document.getElementById('pay-stmt-totalpay').textContent.trim(),
    net: document.getElementById('pay-stmt-net').textContent.trim(),
    sum: document.getElementById('pay-stmt-sum').innerText
  }));
  ok(driverAfter.gst === before.gst && driverAfter.totalPay === before.totalPay && driverAfter.net === after.net && /Reimbursements/.test(driverAfter.sum), 'driver statement matches the admin statement: GST unchanged, reimbursements after total pay');

  ok(errors.length === 0, 'no page errors: ' + errors.join('; '));
  await browser.close(); await db.end();
  console.log(passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
