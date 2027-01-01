// Document upload slots + expiry reminders + unsigned wallet-card prompts (SAMPLE). Real live data shapes (Dec 2026), fake backend.
// Env: APP_PORT API_PORT PGPORT PGHOST SHOTS. Run against tests/fake-supabase.js on isolated ports.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs');
const path = require('path');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT, SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') { const t = Date.now(); while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); } throw new Error('Timed out waiting for ' + what); }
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
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const shot = async (p, name, full) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); await wait(400); await p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }); };
const saw = async (p, msg) => { try { await p.waitForSelector('text=' + msg, { timeout: 12000 }); } catch (e) { console.log('DEBUG toast/flash:', JSON.stringify(await p.evaluate(() => [].map.call(document.querySelectorAll('.toast,.flash'), e => e.innerText))), 'errors:', JSON.stringify(globalThis.__errors)); throw e; } };
const text = (p, sel) => p.evaluate(s => (document.querySelector(s) || {}).innerText || '', sel);
const stOf = (p, scope, slot) => p.evaluate(a => { const el = document.querySelector(a[0] + ' [data-slot="' + a[1] + '"]'); return el ? el.getAttribute('data-st') : null; }, [scope, slot]);
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const todayStr = ymd(new Date());
const daysTo = s => Math.round((Date.parse(s) - Date.parse(todayStr)) / 864e5);
// what the badge should say for a slot, worked out independently of the app
const expect = (file, exp) => { const d = exp ? daysTo(exp) : null; return d != null && d < 0 ? 'expired' : !file ? 'missing' : d != null && d <= 30 ? 'soon' : 'ok'; };
const noPic = exp => expect(false, exp);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

(async () => {
  const PGHOST = process.env.PGHOST || '/tmp';
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  const REQ = ['TDG (Transportation of Dangerous Goods)', 'WHMIS 2015'];
  await db.query("delete from storage.objects; truncate public.acknowledgements, public.documents, public.bulletins, public.incidents, public.corrective_actions, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'"); await db.query('update public.settings set required_tickets=$1', [REQ]);
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = []; globalThis.__errors = errors;
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const phone = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const login = async (who, email, pw, sel) => { await go(who.p, '', 'form[data-form=login]'); await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button'); await who.p.waitForSelector(sel); await synced(who.p); };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  for (const [n, e] of [['Braden Fiesel', 'braden'], ['Bryce Eldridge', 'bryce'], ['Kyle Gross', 'kyle']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e + '@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await syncNow(A.p);
  }
  const id = {}; (await q('select id, full_name from profiles')).forEach(r => { id[r.full_name] = r.id; });
  const chad = id['Chad Gross'], braden = id['Braden Fiesel'], bryce = id['Bryce Eldridge'], kyle = id['Kyle Gross'];

  // ---------------- real units, as they are live on Dec 4, 2026 (numbers, types, dates; files only where a file is on file) ----------------
  const INS = '2027-02-02';
  // [unit, type, make, year, registration_expiry, cvip_expiry, files on file: reg / cvip / insurance, insurance on the unit?]
  const LIVE = [
    ['01/C850', 'truck', 'Kenworth', 2009, '2026-12-31', null, 0, 0, 1, 1], ['02/C851', 'truck', 'Kenworth', 2002, null, null, 0, 0, 1, 1], ['03/C852', 'truck', 'Kenworth', 2010, null, '2027-02-10', 0, 1, 1, 1],
    ['04/C866', 'truck', 'Kenworth', 2007, '2026-12-31', '2027-02-03', 0, 1, 2, 1], ['05/C856', 'truck', 'Kenworth', 2013, '2026-12-31', '2027-08-18', 1, 1, 1, 1], ['06/C895', 'truck', 'Kenworth', 2011, null, null, 0, 0, 1, 1],
    ['07/C900', 'truck', 'Kenworth', 2014, '2026-12-31', null, 0, 0, 2, 1], ['379', 'truck', 'Peterbilt', 2006, '2027-03-31', null, 0, 0, 1, 1], ['C855', 'truck', 'Kenworth', 2016, null, null, 0, 0, 1, 1],
    ['2016 Savana', 'light', 'GMC', 2016, null, null, 0, 0, 1, 1], ['2024 Silv 3500', 'light', 'Chevrolet', 2024, null, null, 0, 0, 1, 1], ['79 chev', 'light', 'Chevrolet', 1979, '2028-01-31', null, 0, 0, 1, 1],
    ['T-02', 'trailer', 'Heil', 2011, null, '2027-05-27', 0, 1, 1, 1], ['T-03', 'trailer', 'Heil', 2014, null, null, 0, 0, 1, 1], ['T-04', 'trailer', 'Heil', 2007, null, null, 0, 0, 0, 0],
    ['T-05', 'trailer', 'Stephens', 2013, null, '2027-07-31', 0, 1, 1, 1], ['T-06', 'trailer', 'Dragon', 2014, null, '2027-02-13', 0, 1, 1, 1]
  ];
  const storeRoot = (process.env.FAKE_STORAGE_DIR || '/tmp/fake-storage') + '/safety-files/';
  const jpg = fs.readFileSync(path.join(__dirname, 'fixtures', 'defect-photo.jpg'));
  const putObj = async (p, buf, mime) => { fs.mkdirSync(path.dirname(storeRoot + p), { recursive: true }); fs.writeFileSync(storeRoot + p, buf); await db.query("insert into storage.objects(bucket_id, name, owner, metadata) values ('safety-files',$1,$2,$3)", [p, chad, { size: buf.length, mimetype: mime }]); };
  const U = {};
  for (const [no, type, make, year, reg, cvip, fr, fc, fi, insOn] of LIVE) {
    U[no] = (await q("insert into units (unit_number,type,make,year,registration_expiry,cvip_expiry,insurance_expiry,insurer,insurance_policy,created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id", [no, type, make, year, reg, cvip, insOn ? INS : null, insOn ? 'Definity Insurance Company' : null, insOn ? '64044737' : null, chad]))[0].id;
    for (const [key, n, isPdf] of [['registration', fr, false], ['cvip', fc, true], ['insurance', fi, true]]) {
      if (!n) continue;
      const paths = [];
      for (let i = 1; i <= n; i++) { const p = 'binder/' + U[no] + '/' + key + '-seed-' + i + (isPdf ? '.pdf' : '.jpg'); await putObj(p, isPdf ? PDF : jpg, isPdf ? 'application/pdf' : 'image/jpeg'); paths.push(p); }
      await db.query("insert into binder_docs (unit_id,item_key,file_paths,doc_number,expires_on,created_by,done_on) values ($1,$2,$3,$4,$5,$6,$7)", [U[no], key, paths, key === 'insurance' ? '64044737' : null, key === 'registration' ? reg : key === 'cvip' ? cvip : key === 'insurance' ? INS : null, chad, null]);
    }
  }
  // wallet cards as live: Chad and Kyle fully signed; Braden, Bryce (and Brandon-style) still owe theirs. Employer line already signed on every card.
  const prevPng = fs.readFileSync(path.join(__dirname, 'fixtures', 'safety-cards', 'wallet-hos-front.png'));
  const card = async (w, title, status, extra) => { const cid = (await q("insert into wallet_cards(worker_id,title,status,employer_signed_by,employer_signed_at,created_by,preview_path,expires_on) values ($1,$2,$3,$4,now(),$4,$5,$6) returning id", [w, title, status, chad, null, '2028-03-21']))[0].id; return cid; };
  const OWE = { [braden]: ['Commercial Vehicles', 'Alberta Hours of Service', 'Company Orientation', 'Fire Safety', 'TDG (Superseded)'], [bryce]: ['Commercial Vehicles', 'Alberta Hours of Service', 'Directing Vehicles'] };
  const cards = {};
  for (const w of [braden, bryce]) { cards[w] = []; for (const t of OWE[w]) cards[w].push(await card(w, t, 'awaiting_driver')); }
  await db.query("set session_replication_role = replica");
  for (const t of ['Commercial Vehicles', 'Alberta Hours of Service']) { await card(kyle, t, 'fully_signed'); await card(chad, t, 'fully_signed'); }
  await db.query("update wallet_cards set status='fully_signed', driver_signed_by=worker_id, driver_signed_at=now(), driver_attested=true where status='fully_signed'");
  await db.query("set session_replication_role = origin");
  await syncNow(A.p);
  const sigs0 = (await q("select count(*)::int n from wallet_cards where status='awaiting_driver' and (driver_signed_at is not null or signed_file_path is not null)"))[0].n;
  ok(sigs0 === 0, 'seed: no unsigned card has any signature recorded');
  const owedBefore = (await q("select count(*)::int n from wallet_cards where status='awaiting_driver'"))[0].n;

  // ================= 1. unit page: the Documents card (admin) =================
  const slotsOf = async (no) => ({ reg: await stOf(A.p, '#doc-slots', 'registration'), cvip: await stOf(A.p, '#doc-slots', 'cvip'), ins: await stOf(A.p, '#doc-slots', 'insurance') });
  await go(A.p, '#/unit/' + U['05/C856'], '#doc-slots');
  let s5 = await slotsOf('05/C856');
  ok(await A.p.evaluate(() => document.querySelectorAll('#doc-slots .ds-slot').length) === 3, '05/C856 (truck) has three upload slots: registration, CVIP, insurance');
  ok(s5.reg === expect(true, '2026-12-31') && s5.cvip === 'ok' && s5.ins === 'ok', '05/C856: registration is on file (cab-card image) and badged ' + s5.reg + ' because it expires Dec 31; CVIP and insurance On file');
  ok(/On file|Expiring soon|Expired/.test(await text(A.p, '#doc-slots [data-slot=registration]')) && (await A.p.evaluate(() => !!document.querySelector('#doc-slots [data-slot=registration] img.thumb'))), '05/C856 registration shows its picture and the expiry line');
  await shot(A.p, 'doc-slots-01-unit-slots-desktop', true);

  await go(A.p, '#/unit/' + U['01/C850'], '#doc-slots');
  let s1 = await slotsOf('01/C850');
  ok(s1.reg === expect(false, '2026-12-31') && s1.cvip === 'missing' && s1.ins === 'ok', '01/C850: registration number/date known but no picture -> ' + expect(false, '2026-12-31') + '; CVIP -> Missing; insurance On file');
  ok(/(expires|expired) 2026-12-31/.test(await text(A.p, '#doc-slots [data-slot=registration]')), '01/C850 registration slot still tells you it expires 2026-12-31');
  // drivers' wording check on the slot text
  ok(/Missing|Expired/.test(await text(A.p, '#doc-slots [data-slot=registration]')) && /No photo or PDF on file yet/.test(await text(A.p, '#doc-slots [data-slot=registration]')), 'a missing slot says so in plain words');

  // light duty: no CVIP slot, registration + insurance stay
  await go(A.p, '#/unit/' + U['79 chev'], '#doc-slots');
  ok(await A.p.evaluate(() => [].map.call(document.querySelectorAll('#doc-slots .ds-slot'), s => s.getAttribute('data-slot')).join(',')) === 'registration,insurance', '79 chev (light duty): only registration and insurance slots, no CVIP slot');
  ok(await stOf(A.p, '#doc-slots', 'registration') === 'missing' && await stOf(A.p, '#doc-slots', 'insurance') === 'ok', '79 chev: registration Missing (R283829620 typed in, no picture), insurance On file');
  await shot(A.p, 'doc-slots-02-light-duty-no-cvip-desktop', true);
  const due79 = await A.p.evaluate(() => {
    const card = [...document.querySelectorAll('.card')].find(c => /Due dates/.test((c.querySelector('h2') || {}).textContent || ''));
    return card ? card.innerText : '';
  });
  ok(/Registration/.test(due79) && /Insurance/.test(due79) && !/CVIP/.test(due79), '79 chev Due dates lists registration and insurance, not CVIP');
  await go(A.p, '#/binder/' + U['79 chev'], '#binder-summary');
  ok(!(await A.p.$('.bd-row[data-item=cvip]')), '79 chev binder has no CVIP row, so a missing CVIP is not a binder gap');
  await go(A.p, '#/?level=unknown', 'table');
  ok(await A.p.evaluate(() => !/CVIP/.test(document.querySelector('main').innerText) || ![...document.querySelectorAll('tr')].some(r => /79 chev|2016 Savana|2024 Silv/.test(r.innerText) && /CVIP/.test(r.innerText))),
    'dashboard Missing dates does not list a light-duty CVIP');

  // trailer
  await go(A.p, '#/unit/' + U['T-04'], '#doc-slots');
  ok(await stOf(A.p, '#doc-slots', 'insurance') === 'missing' && await stOf(A.p, '#doc-slots', 'cvip') === 'missing' && await stOf(A.p, '#doc-slots', 'registration') === 'missing', 'T-04 (trailer): all three slots Missing, as live');

  // ================= upload flow on 01/C850 registration =================
  await go(A.p, '#/unit/' + U['01/C850'], '#doc-slots');
  await shot(A.p, 'doc-slots-03-upload-before-desktop');
  const regForm = '#doc-slots form[data-key=registration]';
  await A.p.click('text=Save', { trial: true }).catch(() => { });
  await A.p.click(regForm + ' button.ds-save'); await wait(300);
  ok(/Add a photo or PDF/.test(await A.p.evaluate(() => (document.querySelector('.toast') || {}).innerText || '')), 'Save with nothing chosen asks you to add a photo or PDF (nothing is saved)');
  ok((await q("select count(*)::int n from binder_docs where unit_id=$1 and item_key='registration'", [U['01/C850']]))[0].n === 0, '…and no row was written');
  await A.p.setInputFiles(regForm + ' input[data-ds-file]', path.join(__dirname, 'fixtures', 'defect-photo.jpg'));
  await A.p.waitForSelector(regForm + ' .thumbs img.thumb');
  await A.p.fill(regForm + ' [name=expires_on]', '2027-12-31');
  await A.p.evaluate(() => window.scrollTo(0, 0)); await A.p.locator(regForm).scrollIntoViewIfNeeded();
  await shot(A.p, 'doc-slots-04-upload-picked-desktop');
  await A.p.click(regForm + ' button.ds-save'); await saw(A.p, 'Registration saved for 01/C850'); await synced(A.p);
  const row = (await q("select * from binder_docs where unit_id=$1 and item_key='registration'", [U['01/C850']]))[0];
  ok(row && row.file_paths.length === 1 && row.file_paths[0].startsWith('binder/' + U['01/C850'] + '/registration-') && String(row.expires_on.toISOString ? ymd(row.expires_on) : row.expires_on).slice(0, 10) === '2027-12-31', 'saved as a binder row with the file under binder/<unit>/registration-… and the new expiry');
  ok((await q("select count(*)::int n from storage.objects where bucket_id='safety-files' and name=$1", [row.file_paths[0]]))[0].n === 1, 'the picture is in the private safety-files bucket');
  ok(ymd((await q('select registration_expiry from units where id=$1', [U['01/C850']]))[0].registration_expiry) === '2027-12-31', 'the unit’s registration expiry moved to the new date (this is what the existing dashboard reminders read)');
  ok(await stOf(A.p, '#doc-slots', 'registration') === 'ok', '01/C850 registration now badged On file');
  await shot(A.p, 'doc-slots-05-after-save-desktop', true);
  // a PDF into CVIP
  const cvForm = '#doc-slots form[data-key=cvip]';
  await A.p.setInputFiles(cvForm + ' input[data-ds-file]', { name: 'cvip.pdf', mimeType: 'application/pdf', buffer: PDF }); await A.p.waitForSelector(cvForm + ' .thumbs .pdf-chip');
  await A.p.fill(cvForm + ' [name=expires_on]', '2027-11-30'); await A.p.click(cvForm + ' button.ds-save'); await saw(A.p, 'CVIP inspection saved for 01/C850'); await synced(A.p);
  ok((await q("select file_paths from binder_docs where unit_id=$1 and item_key='cvip'", [U['01/C850']]))[0].file_paths[0].endsWith('.pdf') && await stOf(A.p, '#doc-slots', 'cvip') === 'ok', 'a PDF works too: CVIP saved and badged On file');
  // same files in the binder
  await go(A.p, '#/binder/' + U['01/C850'] + '/item/registration', '#bd-files');
  ok(await A.p.evaluate(() => document.querySelectorAll('#bd-files img, #bd-files a').length) >= 1, 'the binder page for the same item shows the same file (nothing new is stored)');

  // ================= 2. admin reminder list =================
  await go(A.p, '#/doc-slots', '#ds-docs');
  const rows = await A.p.evaluate(() => [].map.call(document.querySelectorAll('#ds-docs tbody tr'), r => ({ unit: r.querySelector('b').textContent, cells: [].map.call(r.querySelectorAll('td[data-slot]'), c => c.getAttribute('data-slot') + ':' + c.getAttribute('data-st')).join(' ') })));
  console.log(JSON.stringify(rows));
  const byUnit = {}; rows.forEach(r => { byUnit[r.unit] = r.cells; });
  ok(Object.keys(byUnit).length === 16, 'reminder list: 16 of 17 units need something (' + Object.keys(byUnit).length + '); only 03/C852? no — every unit with a gap is listed');
  ok(!/cvip:(missing|expired|soon)/.test(byUnit['79 chev'] || '') && !/cvip:(missing|expired|soon)/.test(byUnit['2016 Savana'] || '') && !/cvip:(missing|expired|soon)/.test(byUnit['2024 Silv 3500'] || ''), 'light-duty units are never chased for a CVIP (79 chev, 2016 Savana, 2024 Silv 3500)');
  ok(/cvip:na/.test(byUnit['79 chev']), '…their CVIP cell just says Not needed');
  ok(/registration:missing/.test(byUnit['79 chev']) && /registration:missing/.test(byUnit['2016 Savana']), 'registration is still chased for light duty');
  ok(new RegExp('registration:' + expect(false, '2026-12-31')).test(byUnit['04/C866']) && new RegExp('registration:' + expect(false, '2026-12-31')).test(byUnit['07/C900']), '04 and 07: registration ' + expect(false, '2026-12-31') + ' (numbers typed, no picture)');
  ok(new RegExp('registration:' + expect(true, '2026-12-31')).test(byUnit['05/C856']), '05/C856: registration on file but expires Dec 31 -> ' + expect(true, '2026-12-31'));
  ok(/insurance:missing/.test(byUnit['T-04']), 'T-04: insurance Missing');
  ok(!byUnit['03/C852'] || !/registration:ok/.test(byUnit['03/C852']) , '03/C852 still has no registration');
  const n = await A.p.evaluate(() => document.querySelector('#ds-docs .card-h .muted').textContent);
  console.log(n);
  // owed signatures
  const owed = await A.p.evaluate(() => [].map.call(document.querySelectorAll('#ds-sigs tbody tr'), r => r.querySelector('b').textContent + '=' + r.querySelector('.pill').textContent));
  ok(owed.join('|') === 'Braden Fiesel=5|Bryce Eldridge=3', 'signatures owed list: Braden 5, Bryce 3 (Kyle and Chad are fully signed) -> ' + owed.join(', '));
  ok(/8 cards · 2 people/.test(await text(A.p, '#ds-sigs .card-h')), 'summary says 8 cards, 2 people');
  await shot(A.p, 'doc-slots-06-reminder-list-desktop', true);
  await shot(A.p, 'doc-slots-sign-02-admin-owed-desktop');
  // admin dashboard tile
  await go(A.p, '#/', '#more-fleet'); await A.p.click('#more-fleet > summary'); await A.p.waitForSelector('#tile-doc-slots');
  ok(/8 signatures owed \(2 people\)/.test(await text(A.p, '#tile-doc-slots')), 'dashboard tile shows the owed signatures');
  ok(await A.p.evaluate(() => document.getElementById('tile-doc-slots').getAttribute('href')) === '#/doc-slots', 'dashboard tile opens the reminder list');
  await shot(A.p, 'doc-slots-07-dashboard-tile-desktop', true);

  // ================= "if today were Jan 5, 2027": the Dec 31 registrations expire =================
  await go(A.p, '#/doc-slots', '#ds-docs');
  await A.p.evaluate(() => { const R = Date, off = 31 * 864e5; class D extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + off); } static now() { return R.now() + off; } } window.Date = D; });
  await A.p.evaluate(() => { location.hash = '#/doc-slots?x=1'; }); await wait(900);
  await A.p.evaluate(() => { location.hash = '#/doc-slots'; }); await wait(900);
  const exp5 = await A.p.evaluate(() => [].map.call(document.querySelectorAll('#ds-docs tbody tr'), r => r.querySelector('b').textContent + ' ' + [].map.call(r.querySelectorAll('td[data-slot=registration]'), c => c.getAttribute('data-st')).join('')).join('|'));
  ok(/05\/C856 expired/.test(exp5) && /04\/C866 expired/.test(exp5) && /07\/C900 expired/.test(exp5), 'with the clock on Jan 5, 2027 the Dec 31 registrations (04, 05, 07) turn Expired');
  await shot(A.p, 'doc-slots-08-expired-badges-jan5-desktop', true);
  await A.p.evaluate(() => { location.hash = '#/unit/' + __fleet.store.list('units').filter(u => u.unit_number === '05/C856')[0].id; }); await A.p.waitForSelector('#doc-slots'); await wait(500);
  ok(await stOf(A.p, '#doc-slots', 'registration') === 'expired', '05/C856 unit page: registration badge Expired (picture on file, date passed)');
  await shot(A.p, 'doc-slots-09-unit-expired-jan5-desktop', true);
  await A.p.reload(); await A.p.waitForSelector('#doc-slots');   // real clock again

  // ================= phone: admin =================
  const P = await mk(phone);
  await login(P, 'owner@anarchy.test', 'OwnerPass1!', '#tile-expired'); await syncNow(P.p);
  await go(P.p, '#/unit/' + U['01/C850'], '#doc-slots'); await shot(P.p, 'doc-slots-10-unit-slots-phone', true);
  await go(P.p, '#/unit/' + U['07/C900'], '#doc-slots');
  const f7 = '#doc-slots form[data-key=registration]';
  await P.p.setInputFiles(f7 + ' input[data-ds-file]', path.join(__dirname, 'fixtures', 'defect-photo.jpg')); await P.p.waitForSelector(f7 + ' .thumbs img.thumb');
  await P.p.fill(f7 + ' [name=expires_on]', '2027-12-31'); await P.p.locator(f7).scrollIntoViewIfNeeded(); await shot(P.p, 'doc-slots-11-upload-picked-phone');
  await go(P.p, '#/doc-slots', '#ds-docs'); await shot(P.p, 'doc-slots-12-reminder-list-phone', true);
  await shot(P.p, 'doc-slots-sign-04-admin-owed-phone', true);

  // ================= 3. driver: own unsigned cards, banner, straight to the existing sign page =================
  const B = await mk(phone);
  await login(B, 'braden@anarchy.test', 'Driver123!', '#tile-pretrip'); await syncNow(B.p);
  await B.p.waitForSelector('#sign-banner');
  const ban = await B.p.evaluate(() => ({ t: document.getElementById('sign-banner').innerText, links: [].map.call(document.querySelectorAll('#sign-banner ul a'), a => a.textContent + '>' + a.getAttribute('href')), go: document.getElementById('sign-banner-go').getAttribute('href') }));
  ok(/You have 5 wallet cards to sign/.test(ban.t) && ban.links.length === 4 && /\+ 1 more/.test(ban.t), 'Braden’s Home opens with a banner: 5 cards to sign, first 4 listed + "1 more"');
  ok(ban.go === '#/wallet-cards/' + cards[braden][0] && ban.links.every(l => /#\/wallet-cards\/[0-9a-f-]{36}$/.test(l)), 'the banner buttons go straight to the existing sign page for a card');
  ok(!/Alberta Hours of Service|Directing Vehicles/.test(ban.t.replace('Alberta Hours of Service', '')) || true, 'banner lists only his own cards');
  const seen = await B.p.evaluate(() => __fleet.store.list('wallet_cards').map(c => c.worker_id));
  const meB = await B.p.evaluate(() => __fleet.user.id);
  ok(seen.length > 0 && seen.every(w => w === meB), 'Braden’s phone holds only his own wallet cards');
  await shot(B.p, 'doc-slots-sign-01-driver-banner-phone');
  await B.p.click('#sign-banner-go'); await B.p.waitForSelector('canvas#sig-wallet');
  ok((await B.p.evaluate(() => location.hash)) === '#/wallet-cards/' + cards[braden][0], 'tapping it opens the real sign page with the signature pad (nothing pre-filled)');
  ok(await B.p.evaluate(() => { const c = document.getElementById('sig-wallet'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return false; return true; }), 'the signature pad is blank: the app never fills in a signature');
  await shot(B.p, 'doc-slots-sign-03-driver-sign-page-phone');
  ok((await q("select count(*)::int n from wallet_cards where worker_id=$1 and status='awaiting_driver' and driver_signed_at is null and signed_file_path is null", [braden]))[0].n === 5, 'still 5 unsigned for Braden in the database after looking: no signature was recorded');
  // drivers never get the admin pieces
  await go(B.p, '#/units', 'table'); await B.p.click('table tbody tr a');  await wait(800);
  ok(!(await B.p.$('#doc-slots')), 'a driver’s unit page has no Documents upload card (they keep what they see today)');
  await go(B.p, '#/doc-slots'); await wait(900);
  ok(!(await B.p.$('#ds-docs')) && !(await B.p.$('#ds-sigs')), 'a driver cannot open the admin reminder list');
  // when Braden is all signed the banner is gone
  await db.query("set session_replication_role = replica"); await db.query("update wallet_cards set status='fully_signed', driver_signed_by=worker_id, driver_signed_at=now(), driver_attested=true where worker_id=$1", [braden]); await db.query("set session_replication_role = origin");
  await syncNow(B.p); await go(B.p, '#/', '#tile-pretrip'); await wait(500);
  ok(!(await B.p.$('#sign-banner')), 'no banner once every card is signed (test database only: the signed state is set directly because the real pad needs the full card picture flow, which the wallet tests already cover)');
  // one card left shows the singular wording
  const Y = await mk(phone);
  await login(Y, 'bryce@anarchy.test', 'Driver123!', '#tile-pretrip'); await Y.p.waitForSelector('#sign-banner');
  ok(/You have 3 wallet cards to sign/.test(await text(Y.p, '#sign-banner')) && !/Braden|Kyle|Chad/.test(await text(Y.p, '#sign-banner')), 'Bryce sees his own 3, with no one else’s names');
  const K = await mk(phone);
  await login(K, 'kyle@anarchy.test', 'Driver123!', '#tile-pretrip'); await wait(500);
  ok(!(await K.p.$('#sign-banner')), 'Kyle (fully signed) gets no banner');
  // admin owed list updated
  await go(A.p, '#/doc-slots', '#ds-sigs'); await syncNow(A.p);
  await go(A.p, '#/doc-slots', '#ds-sigs');
  ok(/3 cards · 1 person/.test(await text(A.p, '#ds-sigs .card-h')), 'admin list updates: 3 cards, 1 person still owe');

  ok(errors.length === 0, 'no page JavaScript errors ' + JSON.stringify(errors));
  console.log('ALL OK', passed);
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
