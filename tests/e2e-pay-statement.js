// SAMPLE v84: admin "Pay statement" button and printable driver pay statement (whole month / 1st-15th / 16th-end).
// Self-contained: signs up its own owner and driver on a fresh local test database (same approach as e2e-hourly-pay).
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP = process.env.APP_URL || 'http://localhost:8797/';
let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('ok - ' + m); } else { fail++; console.log('FAIL: ' + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
(async () => {
  const db = new Client({ connectionString: process.env.PGURL || ('postgresql://postgres@localhost:' + (process.env.PGPORT || 54329) + '/fleet?host=/tmp') }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const PH = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true };
  const a = await (await b.newContext(PH)).newPage(); const errs = []; a.on('pageerror', e => errs.push(e.message));
  await a.goto(APP); await a.evaluate(async () => { try { localStorage.clear(); } catch (e) {} if (indexedDB.databases) { for (const d of await indexedDB.databases()) indexedDB.deleteDatabase(d.name); } }).catch(() => {});
  await a.goto(APP); await a.waitForSelector('form[data-form=login]', { timeout: 30000 }); await a.click('text=Create an account');
  await a.fill('form[data-form=signup] [name=name]', 'Pat Owner'); await a.fill('form[data-form=signup] [name=email]', 'psowner@anarchy.test'); await a.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await a.click('form[data-form=signup] button'); await a.waitForSelector('text=Reminders', { timeout: 30000 }); await wait(3000);
  await a.goto(APP + '#/users'); await a.waitForSelector('form[data-form=user-new]');
  await a.fill('form[data-form=user-new] [name=name]', 'Dana Driver'); await a.fill('form[data-form=user-new] [name=email]', 'psdriver@anarchy.test'); await a.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await a.click('form[data-form=user-new] button'); await a.waitForSelector('text=Account created for Dana Driver', { timeout: 30000 }); await wait(2000);
  const bid = (await q("select id from profiles where email='psdriver@anarchy.test'"))[0].id;
  const now = new Date(), ym = now.getFullYear() + '-' + pad(now.getMonth() + 1), last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const fut = new Date(now.getFullYear() + 1, 0, 1);
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry) values ('05','truck','Kenworth',2014,$1,$1,$1), ('T-09','trailer','Dragon',2015,$1,$1,$1)", [ymd(fut)]);
  const unit = (await q("select id from units where unit_number='05'"))[0].id, trl = (await q("select id from units where unit_number='T-09'"))[0].id;
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 27)", [bid]);
  await db.query("insert into customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('Kelt','both',200,150,100,'2025-01-01','percent',8)");
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_hour) values ('Kelt','A-SITE','B-SITE','hourly',200)");
  const ins = (num, day, hrs, wh, ch, cust) => db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, trailer_id, customer, from_location, to_location, volume_m3, hours, wait_hours, chain_ups, status) values ($1,$2,$3,$4,$5,$6,'A-SITE','B-SITE',28,$7,$8,$9,'submitted')", [bid, ym + '-' + pad(day), num, unit, trl, cust || 'Kelt', hrs, wh, ch]);
  await ins('PS-01', 3, 4, 0, 0);      // 800 x 27% = 216.00
  await ins('PS-02', 15, 2, 3, 0);     // (400 + 450) x 27% = 229.50
  await ins('PS-03', 16, 5, 0, 2);     // (1000 + 200) x 27% = 324.00
  await ins('PS-04', last, 1, 0, 0, 'No Such Customer');  // no rate: not priced yet
  await a.evaluate(() => window.__fleet && __fleet.store.sync()); await wait(5000);

  await a.goto(APP + '#/driver-pay/' + bid + '?month=' + ym); await wait(3500);
  ok(await a.evaluate(() => !!document.querySelector('#lt-pay-stmt-pick')), 'admin Pay page for the driver has the Pay statement button and period picker');
  const opts = await a.evaluate(() => [...document.querySelectorAll('#lt-pay-stmt-pick select option')].map(o => o.value + '=' + o.textContent));
  ok(opts.join('|') === 'month=Whole month|1-15=1st – 15th|16-end=16th – end of month', 'period choices: whole month, 1st-15th, 16th-end (' + opts.join('|') + ')');
  ok(await a.evaluate(() => document.querySelector('#lt-pay-stmt-pick select').value) === 'month', 'period defaults to the whole month');
  const read = () => a.evaluate(() => { const t = document.querySelector('#pay-stmt'); if (!t) return null; return { txt: t.innerText, total: document.querySelector('#pay-stmt-total').textContent.trim(), period: document.querySelector('#pay-stmt-period').textContent, basis: document.querySelector('#pay-stmt-basis').textContent, unpriced: (document.querySelector('#pay-stmt-unpriced') || {}).textContent || '', print: !!document.querySelector('#pay-stmt-print'), cards: [...document.querySelectorAll('#pay-stmt-cards .ps-card')].map(c => c.textContent.replace(/\s+/g, ' ')) }; });
  const res = {};
  for (const part of ['month', '1-15', '16-end']) {
    await a.goto(APP + '#/driver-pay/' + bid + '?month=' + ym); await wait(2500);
    await a.selectOption('#lt-pay-stmt-pick select[name=part]', part); await a.click('#lt-pay-stmt-btn'); await wait(2500);
    const h = await a.evaluate(() => location.hash);
    ok(h === '#/driver-pay/' + bid + '/statement?month=' + ym + '&part=' + part, 'button opens the statement for ' + part + ' of the selected month (' + h + ')');
    const s = await read(); res[part] = s;
    ok(!!s, 'statement rendered'); if (!s) continue;
    ok(/Anarchy Logistics Ltd/.test(s.txt) && /9716 62 Ave/.test(s.txt) && /Grande Prairie/.test(s.txt), part + ': company header with address');
    ok(/Dana Driver/.test(s.txt), part + ': driver name');
    ok(s.print, part + ': Print / Save as PDF button');
    ok(!/FSC|fuel surcharge/i.test(s.txt), part + ': no FSC on the statement');
    ok(!/\$200\.00\/h|\$150\.00\/h|\$800\.00|\$850\.00|Truck share|Line-haul/i.test(s.txt), part + ': no client rates, billed amounts or truck share');
    ok(/27% of cube \+ hourly \+ wait \+ chain-ups/.test(s.basis), part + ': pay basis (' + s.basis + ')');
  }
  const M = res.month, F = res['1-15'], S = res['16-end'];
  if (M && F && S) {
    ok(M.total === '$769.50', 'whole month total = 216.00 + 229.50 + 324.00 = $769.50 (got ' + M.total + ')');
    ok(F.total === '$445.50' && /1–15/.test(F.period), '1st-15th total = $445.50 (got ' + F.total + ', ' + F.period + ')');
    ok(S.total === '$324.00' && new RegExp('16–' + last).test(S.period), '16th-end total = $324.00 (got ' + S.total + ', ' + S.period + ')');
    ok(/PS-01/.test(M.txt) && /PS-02/.test(M.txt) && /PS-03/.test(M.txt) && /05 \/ T-09/.test(M.txt), 'whole month lists each ticket with unit / trailer');
    ok(/PS-04/.test(M.unpriced) && /not priced yet/.test(M.unpriced) && !/PS-04/.test(M.cards.join(' ')), 'ticket with no rate is listed separately as not priced yet, with no amount');
    ok(!/PS-03/.test(F.txt) && !/PS-01/.test(S.txt), '1st-15th and 16th-end split on the 15th/16th');
  }
  ok(errs.length === 0, 'no page errors ' + errs.join('; '));
  await b.close();
  const b2 = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const d = await (await b2.newContext(PH)).newPage();
  await d.goto(APP); await d.waitForSelector('form[data-form=login]', { timeout: 30000 });
  await d.fill('form[data-form=login] [name=email]', 'psdriver@anarchy.test'); await d.fill('form[data-form=login] [name=password]', 'Driver123!'); await d.click('form[data-form=login] button'); await wait(9000);
  await d.goto(APP + '#/my-pay'); await wait(3000);
  ok(!(await d.evaluate(() => !!document.querySelector('#lt-pay-stmt-pick'))), 'driver My pay has no Pay statement button');
  await d.goto(APP + '#/driver-pay/' + bid + '/statement?month=' + ym + '&part=month'); await wait(3000);
  ok(!(await d.evaluate(() => !!document.querySelector('#pay-stmt'))) && /Admins only/.test(await d.evaluate(() => document.body.innerText)), 'driver opening a statement URL is refused');
  await b2.close(); await db.end();
  console.log(fail ? 'FAILED ' + fail + ' of ' + (pass + fail) : 'ALL ' + pass + ' PAY-STATEMENT CHECKS PASSED');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
