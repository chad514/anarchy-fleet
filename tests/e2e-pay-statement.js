// SAMPLE v84/v85: admin "Pay statement" button and printable driver pay statement (whole month / 1st-15th / 16th-end).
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
  // ---------- SAMPLE v85: GST 5% + deductions (fuel card) ----------
  const sum = () => a.evaluate(() => { const g = id => { const e = document.getElementById(id); return e ? e.textContent.trim() : null; }; return { gross: g('pay-stmt-gross'), gst: g('pay-stmt-gst'), gstno: g('pay-stmt-gstno'), sub: g('pay-stmt-subtotal'), net: g('pay-stmt-net'), sum: (document.getElementById('pay-stmt-sum') || {}).innerText || '', txt: (document.getElementById('pay-stmt') || {}).innerText || '' }; });
  const stmt = async (m, part) => { await a.goto(APP + '#/'); await wait(600); await a.goto(APP + '#/driver-pay/' + bid + '/statement?month=' + m + '&part=' + part); await a.waitForSelector('#pay-stmt-net', { timeout: 15000 }); await wait(1200); return sum(); };
  const payPage = async () => { await a.goto(APP + '#/'); await wait(600); await a.goto(APP + '#/driver-pay/' + bid + '?month=' + ym); await a.waitForSelector('#lt-deductions', { timeout: 15000 }); await wait(1200); };
  const deds = () => q('select id, pay_period_start::text as p, amount::float as amount, type, note, deleted, created_by from driver_pay_deductions order by created_at');
  const ny = now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear(), nm = now.getMonth() === 11 ? 1 : now.getMonth() + 2, nym = ny + '-' + pad(nm);
  const P1 = ym + '-01', P16 = ym + '-16', N1 = nym + '-01';
  await stmt(ym, 'month');
  let s0 = await sum();
  ok(s0.gross === '$769.50' && s0.gst === '$38.48' && s0.sub === '$807.98' && s0.net === '$807.98', 'no deductions: gross $769.50 + GST 5% $38.48 = subtotal $807.98 = net (' + [s0.gross, s0.gst, s0.sub, s0.net].join(', ') + ')');
  ok(/GST # 729736512 RT0001/.test(s0.gstno || ''), 'statement shows the GST number 729736512 RT0001 (' + s0.gstno + ')');
  ok(/none/i.test(s0.sum), 'no deductions: the deductions line says none');

  await payPage();
  ok(await a.evaluate(() => !!document.querySelector('#ded-add')), 'admin Pay page has the Deductions card with an add form');
  const defPer = await a.evaluate(() => document.querySelector('#ded-add select[name=pay_period_start]').value);
  const today = ymd(now), curPer = ym + '-' + (now.getDate() <= 15 ? '01' : '16');
  ok(defPer === curPer, 'add form defaults to the current pay period (' + defPer + ', today ' + today + ')');
  ok(await a.evaluate(() => document.querySelector('#ded-add [name=type]').value) === 'Fuel card', 'deduction type defaults to Fuel card');
  // v94: Type is a real dropdown with Fuel card, Repairs, Miscellaneous
  const typeInfo = await a.evaluate(() => { const t = document.querySelector('#ded-add [name=type]'); return { tag: t && t.tagName, opts: t && t.tagName === 'SELECT' ? [...t.options].map(o => o.value) : [], datalist: !!document.querySelector('#ded-types') }; });
  ok(typeInfo.tag === 'SELECT' && typeInfo.opts.join('|') === 'Fuel card|Repairs|Miscellaneous' && !typeInfo.datalist, 'add form Type is a dropdown with Fuel card, Repairs, Miscellaneous (' + typeInfo.tag + ': ' + typeInfo.opts.join(', ') + ')');
  const addDed = async (amount, note, period, type) => {
    await payPage();
    await a.fill('#ded-add [name=amount]', amount); await a.selectOption('#ded-add select[name=type]', type || 'Fuel card'); await a.fill('#ded-add [name=note]', note);
    await a.selectOption('#ded-add select[name=pay_period_start]', period);
    await a.click('#ded-add-btn'); await wait(3500);
  };
  await addDed('100', 'TEST fuel card A', P1);
  await addDed('50.25', 'TEST fuel card B', P16);
  let rows = (await deds()).filter(r => !r.deleted);
  ok(rows.length === 2 && rows.some(r => r.p === P1 && r.amount === 100 && r.type === 'Fuel card' && r.note === 'TEST fuel card A') && rows.some(r => r.p === P16 && r.amount === 50.25), 'two deductions saved to the database, one for each half (' + rows.map(r => r.p + ' ' + r.amount).join(', ') + ')');
  const owner = (await q("select id from profiles where email='psowner@anarchy.test'"))[0].id;
  ok(rows.every(r => r.created_by === owner), 'created_by is the admin who added it');
  ok(await a.evaluate(() => document.querySelectorAll('#ded-list .ded-item').length) === 2, 'both deductions are listed on the Pay page');

  let m1 = await stmt(ym, 'month');
  ok(/TEST fuel card A/i.test(m1.sum) && /TEST fuel card B/i.test(m1.sum), 'whole-month statement lists deductions from both halves');
  ok(m1.sub === '$807.98' && m1.net === '$657.73' && /−\$150\.25/.test(m1.sum), 'whole month: subtotal $807.98 − $150.25 = net $657.73 (' + m1.net + ')');
  let f1 = await stmt(ym, '1-15');
  ok(/TEST fuel card A/i.test(f1.sum) && !/TEST fuel card B/i.test(f1.sum), '1st-15th statement has only the 1st-15th deduction');
  ok(f1.gross === '$445.50' && f1.gst === '$22.28' && f1.sub === '$467.78' && f1.net === '$367.78', '1st-15th: 445.50 + 22.28 = 467.78 − 100.00 = net $367.78 (' + [f1.gross, f1.gst, f1.sub, f1.net].join(', ') + ')');
  let e1 = await stmt(ym, '16-end');
  ok(/TEST fuel card B/i.test(e1.sum) && !/TEST fuel card A/i.test(e1.sum), '16th-end statement has only the 16th-end deduction');
  ok(e1.gross === '$324.00' && e1.gst === '$16.20' && e1.sub === '$340.20' && e1.net === '$289.95', '16th-end: 324.00 + 16.20 = 340.20 − 50.25 = net $289.95 (' + [e1.gross, e1.gst, e1.sub, e1.net].join(', ') + ')');
  ok(!/FSC|fuel surcharge/i.test(m1.txt) && !/\$200\.00\/h|\$150\.00\/h|Truck share|Line-haul/i.test(m1.txt), 'with GST and deductions: still no FSC, client rates, billed amounts or truck share');

  // fuel statement arrived after the 1st-15th pay: move that deduction to the next period (16th-end)
  await payPage();
  const idA = rows.find(r => r.note === 'TEST fuel card A').id;
  await a.click('#ded-list .ded-item[data-ded="' + idA + '"] [data-act=ded-next]'); await wait(3500);
  rows = (await deds()).filter(r => !r.deleted);
  ok(rows.find(r => r.id === idA).p === P16, 'Move to next period moves the 1st-15th deduction to the 16th-end (' + rows.find(r => r.id === idA).p + ')');
  f1 = await stmt(ym, '1-15');
  ok(!/TEST fuel card A/i.test(f1.sum) && f1.net === '$467.78', 'after the move the 1st-15th statement no longer deducts it (net ' + f1.net + ')');
  e1 = await stmt(ym, '16-end');
  ok(/TEST fuel card A/i.test(e1.sum) && /TEST fuel card B/i.test(e1.sum) && e1.net === '$189.95', 'the moved (late) deduction comes off the 16th-end statement: 340.20 − 150.25 = net $189.95 (' + e1.net + ')');
  // and from a 16th-end to the next month's 1st-15th
  const idB = rows.find(r => r.note === 'TEST fuel card B').id;
  await payPage(); await a.click('#ded-list .ded-item[data-ded="' + idB + '"] [data-act=ded-next]'); await wait(3500);
  rows = (await deds()).filter(r => !r.deleted);
  ok(rows.find(r => r.id === idB).p === N1, 'Move to next period moves a 16th-end deduction to the next month 1st-15th (' + rows.find(r => r.id === idB).p + ')');
  m1 = await stmt(ym, 'month');
  ok(/TEST fuel card A/i.test(m1.sum) && !/TEST fuel card B/i.test(m1.sum) && m1.net === '$707.98', 'whole month after moves: only the 16th-end deduction, net $707.98 (' + m1.net + ')');

  // edit: change amount, note and period
  await payPage();
  const ed = '#ded-list .ded-item[data-ded="' + idB + '"]';
  await a.click(ed + ' summary'); await a.fill(ed + ' [name=amount]', '60'); await a.fill(ed + ' [name=note]', 'TEST fuel card B edited'); await a.selectOption(ed + ' select[name=pay_period_start]', P1);
  await a.click(ed + ' button:not([data-act])'); await wait(3500);
  rows = (await deds()).filter(r => !r.deleted);
  const rb = rows.find(r => r.id === idB);
  ok(rb && rb.amount === 60 && rb.note === 'TEST fuel card B edited' && rb.p === P1, 'edit saves a new amount, note and pay period (' + (rb ? [rb.amount, rb.note, rb.p].join(', ') : 'missing') + ')');
  f1 = await stmt(ym, '1-15');
  ok(/TEST fuel card B edited/i.test(f1.sum) && f1.net === '$407.78', 'edited deduction shows on its new period: 467.78 − 60.00 = net $407.78 (' + f1.net + ')');

  // delete
  await payPage(); a.once('dialog', d => d.accept());
  await a.click(ed + ' [data-act=ded-delete]'); await wait(3500);
  rows = await deds();
  ok(rows.find(r => r.id === idB).deleted === true, 'delete removes the deduction (soft delete, synced)');
  ok(await a.evaluate(() => document.querySelectorAll('#ded-list .ded-item').length) === 1, 'deleted deduction is gone from the Pay page list');
  f1 = await stmt(ym, '1-15');
  ok(!/TEST fuel card B/i.test(f1.sum) && f1.net === '$467.78', 'deleted deduction is off the statement (net ' + f1.net + ')');

  // v94: add a Repairs deduction and a Miscellaneous deduction; type shows on the row and on the statement's Less: line
  await addDed('40', 'TEST brake job', P1, 'Repairs');
  await addDed('15', '', P1, 'Miscellaneous');
  rows = (await deds()).filter(r => !r.deleted);
  const rR = rows.find(r => r.note === 'TEST brake job'), rM = rows.find(r => r.type === 'Miscellaneous');
  ok(rR && rR.type === 'Repairs' && rM && rM.amount === 15, 'Repairs and Miscellaneous deductions are saved with their type (' + rows.map(r => r.type).join(', ') + ')');
  await payPage();
  const listTxt = await a.evaluate(() => [...document.querySelectorAll('#ded-list .ded-item .ded-top b:first-child')].map(b => b.textContent).join(' | '));
  ok(/Repairs – TEST brake job/.test(listTxt) && /Miscellaneous/.test(listTxt), 'deduction rows show their type (' + listTxt + ')');
  f1 = await stmt(ym, '1-15');
  ok(/Less: Repairs – TEST brake job/.test(f1.sum) && /Less: Miscellaneous/.test(f1.sum) && f1.net === '$412.78', 'statement Less: lines show the type; 467.78 − 40.00 − 15.00 = net $412.78 (' + f1.net + ')');
  // edit: change the type
  await payPage();
  const edR = '#ded-list .ded-item[data-ded="' + rR.id + '"]';
  const edOpts = await a.evaluate(sel => { const t = document.querySelector(sel + ' [name=type]'); return t ? t.tagName + ':' + [...t.options].map(o => o.value).join('|') + ':' + t.value : 'none'; }, edR);
  ok(edOpts === 'SELECT:Fuel card|Repairs|Miscellaneous:Repairs', 'Edit form Type is the same dropdown, showing the saved type (' + edOpts + ')');
  await a.click(edR + ' summary'); await a.selectOption(edR + ' select[name=type]', 'Miscellaneous');
  await a.click(edR + ' button:not([data-act])'); await wait(3500);
  rows = (await deds()).filter(r => !r.deleted);
  ok(rows.find(r => r.id === rR.id).type === 'Miscellaneous', 'Edit can change a deduction type (Repairs -> Miscellaneous)');
  await payPage();
  ok(/Miscellaneous – TEST brake job/.test(await a.evaluate(() => [...document.querySelectorAll('#ded-list .ded-item .ded-top b:first-child')].map(b => b.textContent).join(' | '))), 'changed type shows on the deduction row');
  f1 = await stmt(ym, '1-15');
  ok(/Less: Miscellaneous – TEST brake job/.test(f1.sum) && !/Repairs/.test(f1.sum), 'changed type shows on the statement Less: line');
  // tidy up the two type-test deductions so the delete checks below see the same list as before
  for (const id of [rR.id, rM.id]) { await payPage(); a.once('dialog', d => d.accept()); await a.click('#ded-list .ded-item[data-ded="' + id + '"] [data-act=ded-delete]'); await wait(3500); }
  ok((await deds()).filter(r => !r.deleted).length === 1, 'type-test deductions removed again');


  // drivers get no access to the deductions table (RLS)
  const rls = await q("select has_table_privilege('anon', 'public.driver_pay_deductions', 'select') as anon_sel");
  await db.query('begin'); await db.query('set local role authenticated'); await db.query("select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)", [bid, JSON.stringify({ sub: bid, role: 'authenticated' })]);
  let drvSeen = null; try { drvSeen = (await db.query('select count(*)::int as n from driver_pay_deductions')).rows[0].n; } catch (e) { drvSeen = 'denied'; }
  let drvIns = 'allowed'; try { await db.query("insert into driver_pay_deductions (driver_id, pay_period_start, amount) values ($1, $2, 5)", [bid, P1]); } catch (e) { drvIns = 'denied'; }
  await db.query('rollback');
  ok((drvSeen === 0 || drvSeen === 'denied') && drvIns === 'denied' && !rls[0].anon_sel, 'a driver can neither read nor add deductions (' + drvSeen + ', insert ' + drvIns + ')');

  // ---------- v86 fix: the statement scrolls on a phone (Chad, Dec 22: "Once you click pay statement it is not scrollable") ----------
  // The statement replaces the whole #app (overflow:hidden). It must sit inside a #page-scroll wrapper, the app's only scrolling area.
  const SH = { viewport: { width: 412, height: 640 }, isMobile: true, hasTouch: true };
  const sp = await (await b.newContext(SH)).newPage(); const serrs = []; sp.on('pageerror', e => serrs.push(e.message));
  await sp.goto(APP); await sp.waitForSelector('form[data-form=login]', { timeout: 30000 });
  await sp.fill('form[data-form=login] [name=email]', 'psowner@anarchy.test'); await sp.fill('form[data-form=login] [name=password]', 'OwnerPass1!'); await sp.click('form[data-form=login] button'); await sp.waitForSelector('text=Reminders', { timeout: 30000 }); await wait(5000);
  await sp.goto(APP + '#/driver-pay/' + bid + '?month=' + ym); await wait(2500);
  await sp.selectOption('#lt-pay-stmt-pick select[name=part]', 'month'); await sp.click('#lt-pay-stmt-btn'); await sp.waitForSelector('#pay-stmt-net', { timeout: 15000 }); await wait(1500);
  const sc = () => sp.evaluate(() => { const ps = document.getElementById('page-scroll'), app = document.getElementById('app'); return { wrapped: !!(ps && ps.contains(document.getElementById('pay-stmt'))), top: ps ? ps.scrollTop : null, max: ps ? ps.scrollHeight - ps.clientHeight : null, appMax: app.scrollHeight - app.clientHeight, win: window.scrollY }; });
  const q0 = await sc();
  ok(q0.wrapped, 'statement is inside the #page-scroll scrolling area');
  ok(q0.max > 50, 'statement is taller than the phone screen, so it needs scrolling (' + q0.max + ' px)');
  await sp.mouse.move(200, 400); await sp.mouse.wheel(0, 600); await wait(700);
  const s1 = await sc();
  ok(s1.top > 0, 'mouse wheel scrolls the statement down (scrollTop ' + s1.top + ')');
  await sp.evaluate(() => { const ps = document.getElementById('page-scroll'); if (ps) ps.scrollTop = 0; }); await wait(300);
  const cdp = await sp.context().newCDPSession(sp);
  for (let k = 0; k < 8; k++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 560 }] });
    for (let y = 530; y >= 120; y -= 30) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y }] }); await wait(16); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await wait(450);
  }
  const s2 = await sc();
  ok(s2.max > 50 && s2.top > 0 && s2.top >= s2.max - 2, 'touch swipes scroll the statement to the bottom (' + s2.top + ' of ' + s2.max + ')');
  const vis = sel => sp.evaluate(s => { const e = document.querySelector(s); if (!e) return false; const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight + 1; }, sel);
  ok(await vis('#pay-stmt-net'), 'after scrolling, Net pay is on screen');
  ok(await sp.evaluate(() => { const c = [...document.querySelectorAll('#pay-stmt .ps-card')].filter(x => /PS-04/.test(x.textContent))[0]; if (!c) return false; const r = c.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight + 1; }), 'after scrolling, the last ticket (PS-04, not priced yet) is on screen');
  // printing / save as PDF: the scrolling wrapper must not clip the statement in print
  await sp.pdf({ path: (process.env.SHOTS || '/tmp') + '/pay-statement-scroll-check.pdf', preferCSSPageSize: true, printBackground: true });
  const pdfTxt = require('child_process').execFileSync('pdftotext', ['-layout', (process.env.SHOTS || '/tmp') + '/pay-statement-scroll-check.pdf', '-']).toString();
  ok(/PS-01/.test(pdfTxt) && /PS-02/.test(pdfTxt) && /PS-03/.test(pdfTxt) && /PS-04/.test(pdfTxt) && /Net pay/.test(pdfTxt) && /Gross pay/.test(pdfTxt), 'printed PDF still has every ticket, Gross pay and Net pay');
  await sp.evaluate(() => { const ps = document.getElementById('page-scroll'); if (ps) ps.scrollTop = 0; });
  await sp.click('#pay-stmt a[href="#/driver-pay/' + bid + '?month=' + ym + '"]'); await wait(2500);
  ok(await sp.evaluate(() => !!document.querySelector('#lt-pay-stmt-pick') && document.querySelectorAll('#page-scroll').length === 1), 'Back to pay returns to the Pay page with one scrolling area');
  ok(serrs.length === 0, 'no page errors on the statement ' + serrs.join('; '));
  await sp.context().close();

  // SAMPLE driver-row-pay: tapping a driver row on the admin Driver pay list opens that driver's pay page; Back returns to the list
  await a.goto(APP + '#/'); await wait(800);
  await a.goto(APP + '#/driver-pay'); await a.waitForSelector('#lt-pay-admin-list', { timeout: 15000 }); await wait(1500);
  const drow = a.locator('#lt-pay-admin-list tr.pay-driver-row', { hasText: 'Dana Driver' });
  ok(await drow.count() === 1, 'Driver pay list has a tappable row for Dana Driver');
  ok(await drow.locator('a.pay-driver-link[data-drill]').count() === 1 && /Dana Driver/.test(await drow.locator('a.pay-driver-link').getAttribute('aria-label') || ''), 'the driver name is a link to the pay page (keyboard / screen reader)');
  ok(await drow.locator('.pay-driver-chev').count() === 1, 'the row shows a chevron');
  ok(await drow.evaluate(tr => getComputedStyle(tr).cursor) === 'pointer', 'the row shows a pointer cursor');
  await drow.locator('td').nth(1).tap(); await wait(2000);
  let hh = await a.evaluate(() => location.hash);
  ok(hh === '#/driver-pay/' + bid && /Dana Driver/.test(await a.evaluate(() => (document.querySelector('h1') || {}).textContent || '')), 'tapping the row (Role cell) opens Dana Driver\'s pay page (' + hh + ')');
  ok(await a.evaluate(() => { const s = document.querySelector('form[data-form=lt-pay-month] select'); return s ? s.value : ''; }) === ym, 'the pay page opens on its usual default month');
  await a.click('#app-back'); await wait(2000);
  hh = await a.evaluate(() => location.hash);
  ok(hh === '#/driver-pay' && await a.evaluate(() => !!document.querySelector('#lt-pay-admin-list')), 'Back returns to the Driver pay list (' + hh + ')');
  await drow.locator('a', { hasText: 'Edit' }).tap(); await wait(2000);
  hh = await a.evaluate(() => location.hash);
  ok(hh === '#/user/' + bid, 'the row\'s Edit button still opens the user edit page (' + hh + ')');
  await a.goto(APP + '#/driver-pay'); await a.waitForSelector('#lt-pay-admin-list', { timeout: 15000 }); await wait(1200);
  await drow.locator('a.btn', { hasText: 'Statement' }).tap(); await wait(2000);
  hh = await a.evaluate(() => location.hash);
  ok(hh === '#/driver-pay/' + bid, 'the row\'s Statement button still opens the pay page (' + hh + ')');
  await a.click('#app-back'); await wait(2000);
  ok(await a.evaluate(() => location.hash) === '#/driver-pay', 'Back from the Statement button returns to the list');

  ok(errs.length === 0, 'no page errors ' + errs.join('; '));
  await b.close();
  const b2 = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const d = await (await b2.newContext(PH)).newPage();
  await d.goto(APP); await d.waitForSelector('form[data-form=login]', { timeout: 30000 });
  await d.fill('form[data-form=login] [name=email]', 'psdriver@anarchy.test'); await d.fill('form[data-form=login] [name=password]', 'Driver123!'); await d.click('form[data-form=login] button'); await wait(9000);
  await d.goto(APP + '#/my-pay'); await wait(3000);
  ok(!(await d.evaluate(() => !!document.querySelector('#lt-pay-stmt-pick'))), 'driver My pay has no Pay statement button');
  ok(!(await d.evaluate(() => !!document.querySelector('#lt-deductions') || document.querySelector('[name=type]'))), 'driver My pay has no Deductions card or Type dropdown');
  await d.goto(APP + '#/driver-pay/' + bid + '/statement?month=' + ym + '&part=month'); await wait(3000);
  ok(!(await d.evaluate(() => !!document.querySelector('#pay-stmt'))) && /Admins only/.test(await d.evaluate(() => document.body.innerText)), 'driver opening a statement URL is refused');
  await d.goto(APP + '#/driver-pay'); await wait(2500);
  ok(!(await d.evaluate(() => !!document.querySelector('#lt-pay-admin-list'))), 'driver opening the Driver pay list is refused (sent to My pay)');
  await b2.close(); await db.end();
  console.log(fail ? 'FAILED ' + fail + ' of ' + (pass + fail) : 'ALL ' + pass + ' PAY-STATEMENT CHECKS PASSED');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
