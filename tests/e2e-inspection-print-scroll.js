// v87 fix: the printable inspection report (#/inspection/<id>/print) must scroll on a phone.
// Self-contained: signs up its own owner on a fresh local test database (same approach as e2e-pay-statement).
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const { execFileSync } = require('child_process');
const APP = process.env.APP_URL || 'http://localhost:8787/';
let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('ok - ' + m); } else { fail++; console.log('FAIL: ' + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
const LABELS = ['Air brake system', 'Cab', 'Cargo securement', 'Coupling devices', 'Dangerous goods', 'Driver controls', 'Driver seat', 'Electric brake system', 'Emergency equipment and safety devices', 'Exhaust system', 'Frame and cargo body', 'Fuel system', 'General', 'Glass and mirrors', 'Heater / defroster', 'Horn', 'Hydraulic brake system', 'Lamps and reflectors', 'Steering', 'Suspension system', 'Tires', 'Wheels, hubs and fasteners', 'Windshield wiper / washer'];
(async () => {
  const db = new Client({ connectionString: process.env.PGURL || ('postgresql://postgres@localhost:' + (process.env.PGPORT || 54329) + '/fleet?host=/tmp') }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await b.newContext({ viewport: { width: 412, height: 640 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36' });
  const a = await ctx.newPage(); const errs = []; a.on('pageerror', e => errs.push(e.message));
  await a.goto(APP); await a.waitForSelector('form[data-form=login]', { timeout: 30000 }); await a.click('text=Create an account');
  await a.fill('form[data-form=signup] [name=name]', 'Ivy Owner'); await a.fill('form[data-form=signup] [name=email]', 'ipsowner@anarchy.test'); await a.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await a.click('form[data-form=signup] button'); await a.waitForSelector('text=Reminders', { timeout: 30000 }); await wait(3000);
  const owner = (await q("select id from profiles where email='ipsowner@anarchy.test'"))[0].id;
  await db.query("insert into units (unit_number,type,make,year) values ('07','truck','Kenworth',2014), ('T-03','trailer','Heil',2015)");
  const truck = (await q("select id from units where unit_number='07'"))[0].id, trl = (await q("select id from units where unit_number='T-03'"))[0].id;
  const items = LABELS.map((label, n) => ({ key: 'item_' + n, label, status: n === 13 ? 'minor' : 'ok', note: n === 13 ? 'Cracked windshield' : null, photos: [], unit_id: null }));
  const insId = (await q("insert into inspections (kind, unit_id, trailer_ids, driver_id, driver_name, inspected_at, odometer, items, result, certified) values ('pre_trip', $1, array[$2::uuid], $3, 'Ivy Owner', now(), 806829, $4::jsonb, 'minor', true) returning id", [truck, trl, owner, JSON.stringify(items)]))[0].id;
  await db.query("insert into defects (inspection_id, unit_id, item_key, item_label, severity, note, status, reported_by) values ($1, $2, 'item_13', 'Glass and mirrors', 'minor', 'Cracked windshield', 'open', $3)", [insId, truck, owner]);
  await a.evaluate(() => window.__fleet && __fleet.store.sync()); await wait(5000);

  await a.goto(APP + '#/inspections'); await wait(1500);
  await a.goto(APP + '#/inspection/' + insId + '/print'); await a.waitForSelector('.print-page', { timeout: 15000 }); await wait(2500);
  ok(await a.evaluate(() => /Inspection items/.test(document.querySelector('.print-page').textContent) && /Driver certification/.test(document.querySelector('.print-page').textContent)), 'printable inspection report opens');
  const sc = () => a.evaluate(() => { const ps = document.getElementById('page-scroll'); const foot = document.querySelector('.print-foot'); const r = foot && foot.getBoundingClientRect(); return { wrapped: !!(ps && ps.contains(document.querySelector('.print-page'))), top: ps ? ps.scrollTop : null, max: ps ? ps.scrollHeight - ps.clientHeight : null, footTop: r ? Math.round(r.top) : null, footBottom: r ? Math.round(r.bottom) : null, ih: window.innerHeight }; });
  const q0 = await sc();
  ok(q0.wrapped, 'printable inspection is inside the #page-scroll scrolling area');
  ok(q0.max > 50, 'report is taller than the phone screen, so it needs scrolling (' + q0.max + ' px)');
  ok(!(q0.footBottom <= q0.ih), 'the end of the report (Report ID footer) starts off screen (' + q0.footTop + ' of ' + q0.ih + ')');
  await a.mouse.move(200, 400); await a.mouse.wheel(0, 400); await wait(700);
  const s1 = await sc();
  ok(s1.top > 0, 'mouse wheel scrolls the report down (scrollTop ' + s1.top + ')');
  await a.evaluate(() => { const ps = document.getElementById('page-scroll'); if (ps) ps.scrollTop = 0; }); await wait(300);
  const cdp = await ctx.newCDPSession(a);
  for (let k = 0; k < 8; k++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 560 }] });
    for (let y = 530; y >= 120; y -= 30) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y }] }); await wait(16); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await wait(450);
  }
  const s2 = await sc();
  ok(s2.max > 50 && s2.top > 0 && s2.top >= s2.max - 2, 'touch swipes scroll the report to the bottom (' + s2.top + ' of ' + s2.max + ')');
  ok(s2.footTop >= 0 && s2.footBottom <= s2.ih + 1, 'after scrolling, the end of the report (Report ID footer) is on screen');
  ok(await a.evaluate(() => { const h = [...document.querySelectorAll('.print-page h2')].find(x => /Driver certification/.test(x.textContent)); if (!h) return false; const r = h.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight + 1; }), 'after scrolling, Driver certification is on screen');
  // printing / save as PDF from the scrolled position: whole report, buttons hidden
  const pdfPath = (process.env.SHOTS || '/tmp') + '/inspection-print-scroll-check.pdf';
  await a.pdf({ path: pdfPath, format: 'Letter', printBackground: true });
  const pdfTxt = execFileSync('pdftotext', ['-layout', pdfPath, '-']).toString();
  ok(/Daily Trip Inspection Report/.test(pdfTxt) && /Air brake system/.test(pdfTxt) && /Windshield wiper/.test(pdfTxt) && /Cracked windshield/.test(pdfTxt) && /Driver certification/.test(pdfTxt) && /Report ID/.test(pdfTxt) && !/Save as PDF/.test(pdfTxt), 'printed PDF still has the whole report (header, all items, defect, certification, Report ID) without the buttons');
  await a.evaluate(() => { const ps = document.getElementById('page-scroll'); if (ps) ps.scrollTop = 0; });
  await a.click('.print-page a.btn[href="#/inspection/' + insId + '"]'); await wait(2500);
  ok(await a.evaluate(id => location.hash === '#/inspection/' + id && document.querySelectorAll('#page-scroll').length === 1, insId), 'Back returns to the inspection with one scrolling area');
  ok(errs.length === 0, 'no page errors ' + errs.join('; '));
  await b.close(); await db.end();
  console.log(fail ? 'FAILED ' + fail + ' of ' + (pass + fail) : 'ALL ' + pass + ' INSPECTION-PRINT SCROLL CHECKS PASSED');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
