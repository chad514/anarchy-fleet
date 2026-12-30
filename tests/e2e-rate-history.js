// SAMPLE: dated rate history (fleet_46). A customer can have several dated rate cards; each load not yet approved is priced
// with the card in effect on its ticket date. Approved loads keep their locked rates. Seeds the live-state cards and runs
// supabase/fleet_46_rate_history_data.sql (Chad's month rates) against the test database, then checks the office screens,
// pricing, approval, driver pay, the Nordic export and FSC. Screenshots: rate-history-sample-*.png
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const X = require(path.join(__dirname, '..', 'js', 'vendor', 'xlsx.mini.min.js'));
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens', PGHOST = process.env.PGHOST || '/tmp';
const PFX = process.env.SHOT_PFX || 'rate-history-sample-';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) {} await wait(150); }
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 20000, 'synced');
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
  await wait(250);
};
const NOANIM = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}';
const shot = async (p, name, full) => {
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.addStyleTag({ content: NOANIM });
  await p.evaluate(() => document.querySelectorAll('.toast, .flash.ok').forEach(t => t.remove()));
  await wait(250);
  if (full) {
    const v = p.viewportSize(); await p.evaluate(() => window.scrollTo(0, 0));
    const h = await p.evaluate(() => document.documentElement.scrollHeight);
    await p.setViewportSize({ width: v.width, height: Math.min(Math.max(h, v.height), 3000) }); await wait(250);
    await p.screenshot({ path: SHOTS + '/' + PFX + name + '.png' }); await p.setViewportSize(v);
  } else await p.screenshot({ path: SHOTS + '/' + PFX + name + '.png' });
  console.log('shot', PFX + name + '.png');
};
const txt = (p, sel) => p.evaluate(s => (document.querySelector(s) || {}).textContent || '', sel);
const NEXT_JAN = (new Date().getFullYear() + 1) + '-01-01';

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  async function as(uid, fn) {
    await q('begin');
    try {
      await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: 'authenticated' })]); await q('set local role authenticated');
      const r = await fn(); await q('commit'); return r;
    } catch (e) { await q('rollback'); throw e; }
  }
  await db.query("delete from storage.objects; truncate public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [], dialogs = [];
  const mk = async o => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, serviceWorkers: 'block' }, o || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => { dialogs.push(d.message()); d.accept(); }); return { c, p }; };
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

  // ---------- office + one driver ----------
  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dan@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dan Driver'); await syncNow(A.p);
  const admin = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id, dan = (await q("select id from profiles where email='dan@anarchy.test'"))[0].id;
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry) values ('C850','truck','Kenworth',2018,'2027-06-30','2027-06-30','2027-06-30')");
  const unit = (await q("select id from units where unit_number='C850'"))[0].id;

  // ---------- live-state cards (as on live after the 2026-12-06 monthly update, start dates 2026-10-01), then the fleet_46 data step ----------
  await db.query(`insert into customer_rates (id, customer, basis, rate_m3, rate_hour, rate_wait, chainup_charge, fsc_type, fsc_value, fsc_effective, effective_date, source, confidence) values
    ('1609601b-f584-4107-9747-cf057ac646a0','Whitecap Resources Inc','hourly',null,200,150,100,'percent',8,'2026-09-01','2026-10-01','Anarchy invoices to Nordic Oct 2025-Sep 2026','known'),
    ('3f135dd9-4ff6-4e69-ba5a-a3169e10433c','Ovintiv Canada ULC','hourly',null,205,165,null,'percent',8,'2026-09-01','2026-10-01','Anarchy invoices to Nordic Oct 2025-Sep 2026','known'),
    ('7e5373d4-bae3-46ac-aa29-8fd764431516','Canadian Natural Resources Ltd (CNRL)','hourly',null,185,150,100,'percent',37.13,'2026-09-01','2026-10-01','Anarchy invoices to Nordic Oct 2025-Sep 2026','known'),
    ('dd5610a0-e2c4-4a34-a180-c7d35cf61153','Cenovus Energy Inc','hourly',null,205,150,null,'percent',16,'2026-09-01','2026-09-01','Anarchy invoices to Nordic Oct 2025-Sep 2026','known'),
    ('b0b5baba-2ca9-4df0-bec1-eadfcd5be91e','Advantage Energy Ltd','both',25,205,150,100,'percent',18,'2026-09-01','2026-10-01','Anarchy invoices to Nordic Oct 2025-Sep 2026','known')`);
  const dataSql = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'fleet_46_rate_history_data.sql'), 'utf8');
  await db.query(dataSql); await db.query(dataSql); // safe to run twice
  const card = async (key, eff) => (await q("select * from customer_rates where not deleted and customer_key=$1 and effective_date=$2", [key, eff]))[0];
  const nCards = async key => (await q("select count(*)::int n from customer_rates where not deleted and customer_key=$1", [key]))[0].n;
  const wc = 'whitecap resources inc';
  ok(await nCards(wc) === 3 && Number((await card(wc, '2025-10-01')).rate_hour) === 205 && Number((await card(wc, '2026-07-01')).rate_wait) === 155 && Number((await card(wc, '2026-08-01')).rate_hour) === 200 && Number((await card(wc, '2026-08-01')).rate_wait) === 150,
    'data step: Whitecap has 3 dated cards ($205 from 2025-10-01, wait $155 from 2026-07-01, $200 + wait $150 from 2026-08-01), run twice without duplicates');
  ok(await nCards('ovintiv canada ulc') === 2 && Number((await card('ovintiv canada ulc', '2026-02-09')).rate_wait) === 150 && Number((await card('ovintiv canada ulc', '2026-05-01')).rate_wait) === 165, 'data step: Ovintiv wait $150, then $165 from 2026-05-01');
  ok(await nCards('canadian natural resources ltd (cnrl)') === 2 && Number((await card('canadian natural resources ltd (cnrl)', '2026-04-01')).chainup_charge) === 0 && Number((await card('canadian natural resources ltd (cnrl)', '2026-09-01')).chainup_charge) === 100, 'data step: CNRL chain-up $0, then $100 from 2026-09-01');
  ok(await nCards('cenovus energy inc') === 1 && Number((await card('cenovus energy inc', '2026-08-01')).rate_hour) === 205, 'data step: Cenovus one card, $205 from 2026-08-01');
  ok(await nCards('advantage energy ltd') === 2 && Number((await card('advantage energy ltd', '2025-12-20')).chainup_charge) === 150 && Number((await card('advantage energy ltd', '2026-10-01')).chainup_charge) === 100, 'data step: Advantage chain-up $150, then $100 from 2026-10-01');
  const v8 = await card(wc, '2026-08-01');
  ok(v8.fsc_type === 'percent' && Number(v8.fsc_value) === 8 && v8.basis === 'hourly' && v8.rate_m3 == null, 'a new dated card copies billing and FSC from the existing card');
  await db.query("insert into lane_rates (customer, from_location, to_location, basis, rate_m3, effective_date, confidence) values ('Whitecap Resources Inc', null, '5-9', 'm3', 41, '2025-10-01', 'known')");

  // ---------- loads ----------
  const T = {};
  const addT = async (no, date, o) => {
    const r = await q(`insert into load_tickets (driver_id, unit_id, ticket_number, ticket_date, customer, from_location, to_location, volume_m3, hours, wait_hours, chain_ups, loads)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1) returning id`, [dan, unit, no, date, o.customer || 'Whitecap', o.from || 'Clairmont', o.to || '15-7', o.m3 == null ? null : o.m3, o.hours, o.wait || null, o.chain || 0]);
    T[no] = r[0].id; return r[0].id;
  };
  await addT('153230', '2026-07-15', { hours: 10, wait: 1 });
  await addT('153245', '2026-08-14', { hours: 10, wait: 1 });
  await addT('153231', '2026-07-20', { hours: 10, wait: 1 });   // approved earlier with locked rates
  await addT('153228', '2026-07-10', { to: '5-9', m3: 30, hours: 2 });
  await addT('153244', '2026-08-10', { to: '5-9', m3: 30, hours: 2 });
  await db.query("insert into load_ticket_rates (id, source, basis, rate_hour, rate_wait, chainup_charge, fsc_type, fsc_value) values ($1,'approved','hourly',210,150,100,'percent',8)", [T['153231']]);
  await as(admin, () => q("update load_tickets set status='approved' where id=$1", [T['153231']]));
  await syncNow(A.p);

  // ---------- Rates page: one row per customer (today's card) + History ----------
  await go(A.p, '#/load-rates', '#lr-table');
  const wRow = await A.p.evaluate(() => { const rows = [...document.querySelectorAll('#lr-table tr[data-lr]')].filter(r => /Whitecap/.test(r.textContent)); return rows.map(r => r.textContent); });
  ok(wRow.length === 1 && /\$200\.00/.test(wRow[0]) && /\$150\.00/.test(wRow[0]) && /History \(3\)/.test(wRow[0]), 'Rates table: one Whitecap row showing the card in effect today ($200 hourly, $150 wait) with "History (3)"');
  ok(await A.p.evaluate(() => [...document.querySelectorAll('#lr-table tr[data-lr]')].filter(r => /Cenovus/.test(r.textContent)).length === 1 && /History<\/a>/.test(document.querySelector('#lr-table').innerHTML)), 'a customer with one card still shows one row and a plain History link');
  await A.p.evaluate(() => { const r = [...document.querySelectorAll('#lr-table tr[data-lr]')].find(r => /Whitecap/.test(r.textContent)); r.style.outline = '3px solid #ac322e'; r.scrollIntoView({ block: 'center' }); });
  await shot(A.p, '01-rates-list-desktop');
  await A.p.evaluate(() => { const r = [...document.querySelectorAll('#lr-table tr[data-lr]')].find(r => /Whitecap/.test(r.textContent)); r.style.outline = ''; });

  // ---------- Whitecap history ----------
  await A.p.click('#lr-table tr[data-lr] a.lr-hist-link >> nth=-1').catch(() => {});
  const wId = (await card(wc, '2026-08-01')).id;
  await go(A.p, '#/load-rate/' + wId + '/history', '#lr-hist');
  const hist = await A.p.evaluate(() => [...document.querySelectorAll('#lr-hist tr[data-ver]')].map(r => ({ eff: r.dataset.eff, t: r.textContent.replace(/\s+/g, ' ') })));
  ok(hist.length === 3 && hist[0].eff === '2026-08-01' && /In effect now/.test(hist[0].t) && /\$200\.00/.test(hist[0].t) && hist[1].eff === '2026-07-01' && /\$155\.00/.test(hist[1].t) && /to 2026-07-31/.test(hist[1].t) && hist[2].eff === '2025-10-01' && /to 2026-06-30/.test(hist[2].t),
    'Whitecap history lists 3 dated cards newest first with their date ranges; 2026-08-01 is in effect now');
  ok(/onward/.test(hist[0].t) && !/Delete/.test(hist[0].t) && /Delete/.test(hist[1].t), 'the card in effect today cannot be deleted from the history; the others can');
  await shot(A.p, '02-whitecap-history-desktop', true);

  // ---------- July vs August pricing ----------
  const rates = async no => { await go(A.p, '#/load/' + T[no], '#lt-rates'); return (await txt(A.p, '#lt-rates')).replace(/\s+/g, ' '); };
  let jul = await rates('153230');
  ok(/customer rates from 2026-07-01/.test(jul) && /\$2,050\.00 hourly/.test(jul) && /\$155\.00 wait/.test(jul) && /\$176\.40 FSC/.test(jul) && /= \$2,381\.40/.test(jul), 'July 15 load: July card — 10 h × $205 + 1 h wait × $155, FSC 8% of $2,205 = $176.40, total $2,381.40 (got: ' + jul.slice(0, 220) + ')');
  await A.p.evaluate(() => document.getElementById('lt-rates').scrollIntoView({ block: 'center' }));
  await A.p.evaluate(() => { document.getElementById('lt-rates').style.outline = '3px solid #ac322e'; });
  await shot(A.p, '05-july-ticket-desktop');
  let aug = await rates('153245');
  ok(/customer rates from 2026-08-01/.test(aug) && /\$2,000\.00 hourly/.test(aug) && /\$150\.00 wait/.test(aug) && /\$172\.00 FSC/.test(aug) && /= \$2,322\.00/.test(aug), 'August 14 load: August card — 10 h × $200 + 1 h wait × $150, FSC 8% of $2,150 = $172.00, total $2,322.00');
  await A.p.evaluate(() => document.getElementById('lt-rates').scrollIntoView({ block: 'center' }));
  await A.p.evaluate(() => { document.getElementById('lt-rates').style.outline = '3px solid #ac322e'; });
  await shot(A.p, '06-august-ticket-desktop');
  // side-by-side July vs August (two crops of the rates panel)
  const Z = await mk({ viewport: { width: 760, height: 900 }, deviceScaleFactor: 2 });
  await go(Z.p, '', 'form[data-form=login]');
  await Z.p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test'); await Z.p.fill('form[data-form=login] [name=password]', 'OwnerPass1!'); await Z.p.click('form[data-form=login] button');
  await Z.p.waitForSelector('h1'); await synced(Z.p);
  const crop = async (no, file) => {
    await go(Z.p, '#/load/' + T[no], '#lt-rates'); await Z.p.addStyleTag({ content: NOANIM });
    await Z.p.evaluate(() => { document.querySelectorAll('.toast,.flash.ok').forEach(t => t.remove()); document.getElementById('lt-rates').scrollIntoView({ block: 'start' }); window.scrollBy(0, -70); });
    await wait(200);
    const b = await Z.p.evaluate(() => { const f = document.getElementById('lt-rates').getBoundingClientRect(), s = document.querySelector('#lt-rates [name=ov_on]').closest('label').getBoundingClientRect(); return { x: f.x, y: f.y, w: f.width, h: s.bottom - f.y + 2 }; });
    await Z.p.screenshot({ path: file, clip: { x: b.x - 4, y: b.y - 4, width: b.w + 8, height: b.h + 2 } });
  };
  const tmpA = SHOTS + '/.rh-jul.png', tmpB = SHOTS + '/.rh-aug.png';
  await crop('153230', tmpA); await crop('153245', tmpB);
  const S = await mk({ viewport: { width: 1400, height: 700 } });
  const b64 = f => 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');
  await S.p.setContent('<html><body style="margin:0;font:15px system-ui;background:#f3f3f3"><div style="display:flex;gap:16px;padding:16px">' +
    '<div style="flex:1"><div style="font-weight:700;margin:0 0 6px">Whitecap · load 153230 · July 15, 2026 · 10 h + 1 h wait</div><img style="width:100%;border:1px solid #ccc;background:#fff" src="' + b64(tmpA) + '"></div>' +
    '<div style="flex:1"><div style="font-weight:700;margin:0 0 6px">Whitecap · load 153245 · Aug 14, 2026 · 10 h + 1 h wait</div><img style="width:100%;border:1px solid #ccc;background:#fff" src="' + b64(tmpB) + '"></div></div></body></html>');
  await wait(300);
  await (await S.p.$('body > div')).screenshot({ path: SHOTS + '/' + PFX + '09-july-vs-august.png' }); console.log('shot', PFX + '09-july-vs-august.png');
  fs.unlinkSync(tmpA); fs.unlinkSync(tmpB);

  const locked = await rates('153231');
  ok(/locked when approved/.test(locked) && /\$2,100\.00 hourly/.test(locked), 'an approved July load keeps its locked rate ($210/h), not the dated card');
  const laneJul = await rates('153228');
  ok(/lane rates/.test(laneJul) && /\$1,230\.00 volume/.test(laneJul), 'a July lane load still bills the lane in effect on the ticket date ($41/m³ × 30 = $1,230): ' + laneJul.slice(0, 160));

  // ---------- add a dated card ----------
  await go(A.p, '#/load-rate/' + wId + '/history', '#lr-ver-add');
  await A.p.click('#lr-ver-add'); await A.p.waitForSelector('#lr-form[data-version="1"]');
  const pre = await A.p.evaluate(() => { const f = document.getElementById('lr-form'); return { hour: f.rate_hour.value, wait: f.rate_wait.value, fsc: f.fsc_value.value, eff: f.effective_date.value, basis: f.basis.value, cust: f.customer.value }; });
  ok(pre.hour === '200' && pre.wait === '150' && pre.fsc === '8' && pre.eff === '' && pre.basis === 'hourly' && pre.cust === 'Whitecap Resources Inc', 'Add dated rate copies today\'s card (hourly $200, wait $150, FSC 8%) and asks for a start date');
  await A.p.click('#lr-save'); await wait(400);
  ok(await nCards(wc) === 3, 'a dated card is not saved without a start date');
  await A.p.fill('#lr-form [name=effective_date]', '2026-08-01'); await A.p.click('#lr-save'); await A.p.waitForSelector('.toast');
  ok(/already a Whitecap Resources Inc rate starting 2026-08-01/.test(await txt(A.p, '.toast')) && await nCards(wc) === 3, 'a second card on the same start date is refused');
  await A.p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
  await A.p.fill('#lr-form [name=effective_date]', NEXT_JAN); await A.p.fill('#lr-form [name=rate_hour]', '210');
  await A.p.fill('#lr-form [name=source]', 'Example: new Whitecap rate sheet');
  await shot(A.p, '03-add-dated-rate-desktop', true);
  await A.p.click('#lr-save'); await A.p.waitForSelector('#lr-hist'); await synced(A.p);
  const nj = await card(wc, NEXT_JAN);
  ok(nj && Number(nj.rate_hour) === 210 && Number(nj.rate_wait) === 150 && nj.fsc_type === 'percent' && Number(nj.fsc_value) === 8 && await nCards(wc) === 4, 'the new dated card is saved to the server ($210 from ' + NEXT_JAN + ', other values copied)');
  const hist2 = await A.p.evaluate(() => [...document.querySelectorAll('#lr-hist tr[data-ver]')].map(r => ({ eff: r.dataset.eff, t: r.textContent.replace(/\s+/g, ' ') })));
  ok(hist2.length === 4 && hist2[0].eff === NEXT_JAN && /Starts later/.test(hist2[0].t) && /In effect now/.test(hist2[1].t) && /to 2026-12-31/.test(hist2[1].t), 'history shows the future card as "Starts later"; August stays in effect now');
  await shot(A.p, '04-history-after-add-desktop', true);
  aug = await rates('153245');
  ok(/= \$2,322\.00/.test(aug), 'a future card does not change the August load');
  // edit the future card, then delete it
  await go(A.p, '#/load-rate/' + nj.id, '#lr-form');
  ok(/one of 4 dated cards/.test(await txt(A.p, '#lr-ver-note')), 'editing a dated card says which card it is');
  await A.p.fill('#lr-form [name=rate_hour]', '212'); await A.p.click('#lr-save'); await A.p.waitForSelector('#lr-table'); await synced(A.p);
  ok(Number((await card(wc, NEXT_JAN)).rate_hour) === 212 && await nCards(wc) === 4, 'editing the future card saves it without a clash');
  await go(A.p, '#/load-rate/' + wId + '/history', '#lr-hist');
  await A.p.click('#lr-hist tr[data-eff="' + NEXT_JAN + '"] [data-act=lt-ver-delete]'); await A.p.waitForSelector('#lr-hist'); await synced(A.p);
  ok(await nCards(wc) === 3 && /Delete the Whitecap Resources Inc rate starting/.test(dialogs[dialogs.length - 1] || ''), 'the future card can be deleted from the history (with a confirm)');

  // ---------- approve: the dated card is locked onto the load ----------
  for (const no of ['153230', '153245']) {
    await go(A.p, '#/load/' + T[no], '#lt-approve'); await A.p.click('#lt-approve');
    await until(A.p, id => { const t = __fleet.store.get('load_tickets', id); return t && t.status === 'approved'; }, T[no], 10000, 'approved'); await synced(A.p);
  }
  const snap = async no => (await q('select * from load_ticket_rates where id=$1', [T[no]]))[0];
  const sJ = await snap('153230'), sA = await snap('153245');
  ok(sJ && sJ.source === 'approved' && Number(sJ.rate_hour) === 205 && Number(sJ.rate_wait) === 155 && Number(sJ.fsc_value) === 8, 'approving the July load locks the July card ($205, wait $155, FSC 8%)');
  ok(sA && sA.source === 'approved' && Number(sA.rate_hour) === 200 && Number(sA.rate_wait) === 150, 'approving the August load locks the August card ($200, wait $150)');
  await db.query("update customer_rates set rate_wait = 999 where customer_key=$1 and effective_date='2026-07-01'", [wc]); await syncNow(A.p);
  jul = await rates('153230');
  ok(/\$155\.00 wait/.test(jul) && /= \$2,381\.40/.test(jul), 'changing a dated card later does not change an approved load');
  await db.query("update customer_rates set rate_wait = 155 where customer_key=$1 and effective_date='2026-07-01'", [wc]); await syncNow(A.p);

  // ---------- server approval check uses the card in effect on the ticket date ----------
  await db.query("insert into customer_rates (customer, basis, rate_m3, rate_hour, effective_date) values ('Dateco','m3',null,100,'2026-06-01'), ('Dateco','hourly',null,100,'2026-08-01')");
  await addT('D-7', '2026-07-05', { customer: 'Dateco', hours: 3 }); await addT('D-8', '2026-08-05', { customer: 'Dateco', hours: 3 });
  let refused = '';
  try { await as(admin, () => q("update load_tickets set status='approved' where id=$1", [T['D-7']])); } catch (e) { refused = e.message; }
  ok(/A rate must be set/.test(refused), 'server: a July load is refused when the July card has no main rate (volume billing, no $/m³)');
  await as(admin, () => q("update load_tickets set status='approved' where id=$1", [T['D-8']]));
  ok((await q('select status from load_tickets where id=$1', [T['D-8']]))[0].status === 'approved', 'server: the August load approves on the August card (hourly $100)');

  // ---------- driver pay uses the dated card; drivers never get FSC ----------
  const hj = await as(dan, () => q("select * from public.my_ticket_pay('2026-07', null) where ticket_number='153230'"));
  const ha = await as(dan, () => q("select * from public.my_ticket_pay('2026-08', null) where ticket_number='153245'"));
  ok(hj.length === 1 && Number(hj[0].rate_hour) === 205 && ha.length === 1 && Number(ha[0].rate_hour) === 200, 'driver pay (server): July hourly load uses $205/h, August uses $200/h');
  const pj = await as(dan, () => q("select * from public.my_ticket_pay('2026-07', null) where ticket_number='153228'"));
  const pa = await as(dan, () => q("select * from public.my_ticket_pay('2026-08', null) where ticket_number='153244'"));
  ok(pj.length === 1 && Number(pj[0].line_haul) === 1230 && pj[0].hourly == null && pa.length === 1 && Number(pa[0].line_haul) === 1230 && pa[0].hourly == null, 'driver pay (server): m³ lane loads stay cube-only even with hours on the ticket');
  const dv = await as(dan, () => q("select * from public.driver_customer_pay_rates"));
  const cols = dv.length ? Object.keys(dv[0]) : [];
  ok(cols.includes('effective_date') && !cols.some(c => /fsc|rate_m3|other|notes|source|confidence/.test(c)), 'driver rates view adds effective_date only; still no FSC, m³, other charges, notes or source: ' + cols.join(', '));
  const D = await mk(phone);
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', 'dan@anarchy.test'); await D.p.fill('form[data-form=login] [name=password]', 'Driver123!'); await D.p.click('form[data-form=login] button');
  await D.p.waitForSelector('#lt-mine'); await synced(D.p);
  const drv = await D.p.evaluate(() => ({ cards: __fleet.store.list('customer_rates').length, pay: __fleet.store.list('driver_customer_pay_rates').filter(r => /whitecap/i.test(r.customer)).map(r => r.effective_date + ':' + r.rate_hour).sort() }));
  ok(drv.cards === 0 && drv.pay.length === 3 && drv.pay.indexOf('2026-08-01:200') >= 0, "driver's phone gets no rate cards (no FSC); its pay view has the 3 dated Whitecap hourly rates: " + drv.pay.join(', '));
  await go(D.p, '#/load/' + T['153230'], '#lt-form, .card');
  ok(!/FSC|fuel surcharge/i.test(await D.p.evaluate(() => document.querySelector('main').textContent)), 'driver ticket screen shows no FSC');

  // ---------- Nordic export (July): FSC on line-haul + wait at the client's %, wait at the July rate ----------
  await go(A.p, '#/loads?month=2026-07', '#lt-nordic-export');
  await openLoadsMore(A.p); await A.p.click('#lt-nordic-export'); await A.p.waitForSelector('#lt-nordic-dialog');
  await A.p.fill('#lt-nordic-invoice-no', '200');
  const [dl] = await Promise.all([A.p.waitForEvent('download', { timeout: 45000 }), A.p.click('#lt-nordic-go')]);
  const wb = X.read(fs.readFileSync(await dl.path()), { cellDates: true });
  const allRows = wb.SheetNames.flatMap(n => X.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null }));
  const has = (...vals) => allRows.some(r => vals.every(v => r.some(c => typeof v === 'number' ? Number(c) === v : c === v)));
  ok(has(153230, 'Wait Time', 155) && has(153230, 'Fuel Surcharge', 2205, 0.08), 'Nordic July invoice: load 153230 wait at $155 (July card) and Fuel Surcharge 8% on $2,205 (line-haul + wait)');
  ok(has(153231, 'Fuel Surcharge', 2250, 0.08) && !has(153245), 'Nordic July invoice: the earlier-approved load keeps its locked $210 (FSC base $2,250); the August load is not in July');

  // ---------- phone width (office) ----------
  const P = await mk(phone);
  await go(P.p, '', 'form[data-form=login]');
  await P.p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test'); await P.p.fill('form[data-form=login] [name=password]', 'OwnerPass1!'); await P.p.click('form[data-form=login] button');
  await P.p.waitForSelector('h1'); await synced(P.p);
  await go(P.p, '#/load-rate/' + wId + '/history', '#lr-hist');
  ok(await P.p.evaluate(() => document.querySelectorAll('#lr-hist tr[data-ver]').length === 3 && !!document.getElementById('lr-ver-add')), 'phone: Whitecap history and the Add dated rate button');
  await shot(P.p, '07-whitecap-history-phone');
  await go(P.p, '#/load-rate/new?from=' + wId, '#lr-form');
  await shot(P.p, '08-add-dated-rate-phone');

  ok(errors.length === 0, 'no page errors: ' + errors.slice(0, 3).join(' | '));
  await browser.close(); await db.end();
  console.log('ALL ' + passed + ' RATE-HISTORY SAMPLE CHECKS PASSED');
})().catch(e => { console.error(e.stack || e); process.exit(1); });
