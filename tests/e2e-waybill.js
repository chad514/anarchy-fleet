// Upload-ticket button at the top of the load ticket form + Nordic waybill autofill.
// Run after e2e-tickets.js:  NODE_PATH=/workspace/sync-tools/node_modules node tests/e2e-waybill.js
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788', SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
const WAYBILL = path.join(__dirname, 'fixtures', 'ocr', 's11-nordic-waybill.jpg');
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); }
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
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const today = ymd(new Date());
const val = (p, n) => p.evaluate(n => { const el = document.querySelector('#lt-form [name=' + n + ']'); return el ? el.value : null; }, n);
const ocrDone = (p, ms = 120000) => until(p, () => { const b = document.getElementById('lt-ocr'); return b && !b.hidden && !/Reading the photo/.test(b.textContent); }, null, ms, 'photo read');
const phoneShot = async (p, name) => {
  await p.evaluate(() => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
    document.querySelectorAll('*').forEach(function (el) {
      var pos = getComputedStyle(el).position;
      if (pos === 'fixed' || pos === 'sticky') { el.setAttribute('data-shot-pos', pos); el.style.position = 'static'; }
    });
  });
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true });
  await p.evaluate(() => {
    document.querySelectorAll('[data-shot-pos]').forEach(function (el) {
      el.style.position = el.getAttribute('data-shot-pos'); el.removeAttribute('data-shot-pos');
    });
  });
};

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

  const A = await mk({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dan@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dan Driver'); await syncNow(A.p);
  const dan = (await q("select id from profiles where email='dan@anarchy.test'"))[0].id;
  await db.query(`insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry) values ('C866','truck','Kenworth',2018,$1,$1,$1), ('T06','trailer','Trailer',2019,$1,$1,$1)`, [today]);
  const uid = {}; (await q("select id, unit_number from units")).forEach(r => { uid[r.unit_number] = r.id; });
  // A prior ticket so the driver's phone already knows the customer "ARC Resources Ltd" (drivers do not receive rate cards).
  await db.query("insert into load_tickets (driver_id, unit_id, ticket_number, ticket_date, customer, volume_m3, status) values ($1,$2,'SEED-ARC',$3,'ARC Resources Ltd',20,'submitted')", [dan, uid['C866'], today]);
  await syncNow(A.p);

  const D = await mk();
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', 'dan@anarchy.test'); await D.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await D.p.click('form[data-form=login] button'); await D.p.waitForSelector('text=Reminders'); await synced(D.p);
  await go(D.p, '#/load/new', '#lt-form');

  const top = await D.p.evaluate(() => {
    const form = document.getElementById('lt-form');
    const upload = document.getElementById('lt-upload-btn');
    const date = form && form.querySelector('[name=ticket_date]');
    const addPhoto = /Add photo/.test(form.textContent) && !/Upload ticket/.test((upload && upload.textContent) || '');
    const dollars = /\$/.test((form.innerText || form.textContent) || '');
    const order = upload && date ? !!(upload.compareDocumentPosition(date) & Node.DOCUMENT_POSITION_FOLLOWING) : false;
    const inputs = form ? form.querySelectorAll('input[data-lt-file]').length : 0;
    return { hasBtn: !!(upload && /Upload ticket/.test(upload.textContent)), order, inputs, addPhoto, dollars, uploadY: upload ? upload.getBoundingClientRect().top : null, dateY: date ? date.getBoundingClientRect().top : null };
  });
  ok(top.hasBtn, 'the load ticket form has an Upload ticket button');
  ok(top.order && top.uploadY < top.dateY, 'Upload ticket is at the top of the form, above the date field (uploadY=' + top.uploadY + ', dateY=' + top.dateY + ')');
  ok(top.inputs === 1 && !top.addPhoto, 'there is one photo upload, not a second Add photo slot');
  ok(!top.dollars, 'the driver form shows no dollar amounts');
  await D.p.evaluate(() => { const el = document.getElementById('lt-upload'); if (el) el.scrollIntoView({ block: 'start' }); });
  await phoneShot(D.p, 'ticket-ocr-button');
  ok(fs.existsSync(path.join(SHOTS, 'ticket-ocr-button.png')), 'saved ticket-ocr-button.png');

  const before = (await q('select count(*)::int n from load_tickets where not deleted'))[0].n;
  await D.p.setInputFiles('#lt-form input[data-lt-file]', { name: 'waybill.jpg', mimeType: 'image/jpeg', buffer: fs.readFileSync(WAYBILL) });
  await D.p.waitForSelector('#lt-ocr:not([hidden])');
  ok(await D.p.evaluate(() => /Reading the photo/.test(document.getElementById('lt-ocr').textContent) || /Filled|Could not pick/.test(document.getElementById('lt-ocr').textContent)), 'choosing a photo starts reading it right away');
  await ocrDone(D.p);
  ok((await q('select count(*)::int n from load_tickets where not deleted'))[0].n === before, 'reading the waybill does not save a ticket on its own');
  ok(await D.p.evaluate(() => /Nothing is saved until you press Save/.test(document.getElementById('lt-ocr').textContent) || /Could not pick/.test(document.getElementById('lt-ocr').textContent)), 'the autofill box tells the driver to review before saving');
  ok(await D.p.evaluate(() => !!document.querySelector('#lt-thumbs img')), 'the photo sits in the same ticket-photo slot (thumbnail shown)');
  ok(await D.p.evaluate(() => !/\$/.test(document.getElementById('lt-ocr').textContent)), 'the autofill box shows no dollars');

  const got = {};
  for (const n of ['ticket_number', 'ticket_date', 'customer', 'from_location', 'to_location', 'product', 'volume_m3', 'hours', 'wait_hours', 'chain_ups', 'notes', 'unit_id', 'trailer_id']) got[n] = await val(D.p, n);
  console.log('WAYBILL FIELDS', JSON.stringify(got));
  ok(got.ticket_number === '153516', 'sample waybill fills ticket # 153516 (got ' + got.ticket_number + ')');
  // v97: the sample waybill's 28 m³ is read at low confidence, so it is offered as a suggestion, not filled
  const sugVol = await D.p.evaluate(() => { const b = document.querySelector('#lt-ocr-suggest [data-act=lt-ocr-accept][data-k=volume_m3]'); return b ? b.closest('.ocr-sug-row').textContent : ''; });
  ok(!got.volume_m3 && /28 m³/.test(sugVol), 'sample waybill: low-confidence 28 m³ is offered as a suggestion, not filled (volume ' + (got.volume_m3 || 'blank') + ', suggestion "' + sugVol.trim().replace(/\s+/g, ' ') + '")');
  ok(!got.notes && !got.product && !got.wait_hours, 'notes, product and wait hours are not filled from the photo');
  await D.p.click('#lt-ocr-suggest [data-act=lt-ocr-accept][data-k=volume_m3]'); await wait(500);
  got.volume_m3 = await val(D.p, 'volume_m3');
  ok(String(got.volume_m3) === '28', 'pressing Use on the volume suggestion fills 28 m³ (got ' + got.volume_m3 + ')');
  ok(got.customer === 'ARC Resources Ltd' || got.customer === 'ARC' || got.customer === '', 'customer is ARC / ARC Resources Ltd, or left blank — not guessed as someone else (got ' + got.customer + ')');
  ok(!got.from_location || /W[1-6]$/i.test(got.from_location), 'from location is a real LSD or left blank, not OCR junk (got ' + got.from_location + ')');
  ok(!got.to_location || /W[1-6]$/i.test(got.to_location), 'to location is a real LSD or left blank, not OCR junk (got ' + got.to_location + ')');
  ok(!got.product || !/methanol/i.test(got.product), 'product is not the unchecked Methanol row (got ' + got.product + ')');
  ok(!got.hours, 'handwritten Total Hrs is left blank rather than kept as a misread (got ' + got.hours + ')');
  ok(!got.wait_hours, 'sample waybill has no Wait Time field — wait hours left blank, not guessed (got ' + got.wait_hours + ')');
  ok(!got.chain_ups || got.chain_ups === '0', 'sample waybill has no Chain-ups field — not filled from the Hazards checklist (got ' + got.chain_ups + ')');

  if (got.unit_id) ok(got.unit_id === uid['C866'], 'truck picker is C866 when the unit number is read');
  if (got.trailer_id) ok(got.trailer_id === uid['T06'], 'trailer picker is T06 when the unit number is read');
  ok(await D.p.evaluate(() => document.querySelectorAll('#lt-form label.ocr-miss').length >= 1 || document.querySelectorAll('#lt-form label.ocr-filled').length >= 1), 'unread fields are highlighted to fill in, or filled fields are highlighted from the photo');
  await phoneShot(D.p, 'ticket-ocr-filled');
  ok(fs.existsSync(path.join(SHOTS, 'ticket-ocr-filled.png')), 'saved ticket-ocr-filled.png');

  // The driver can complete anything left blank, then Save. Use values from the paper ticket when a field was not read.
  if (!got.ticket_number) await D.p.fill('#lt-form [name=ticket_number]', '153516');
  if (!got.unit_id) await D.p.selectOption('#lt-form [name=unit_id]', uid['C866']);
  if (!got.customer) await D.p.fill('#lt-form [name=customer]', 'ARC Resources Ltd');
  if (!got.from_location) await D.p.fill('#lt-form [name=from_location]', '06-08-062-03W6');
  if (!got.to_location) await D.p.fill('#lt-form [name=to_location]', '08-11-063-03W6');
  if (!got.product) await D.p.fill('#lt-form [name=product]', 'non BW water');
  if (!got.volume_m3) await D.p.fill('#lt-form [name=volume_m3]', '28');
  if (!got.hours) await D.p.fill('#lt-form [name=hours]', '6');
  await D.p.click('#lt-save'); await D.p.waitForSelector('#lt-list'); await syncNow(D.p);
  const saved = (await q("select * from load_tickets where ticket_number='153516' and not deleted"))[0];
  ok(saved && (saved.photo_paths || []).length === 1, 'saved ticket keeps the photo in the existing photo_paths slot (one photo)');
  ok(saved && Number(saved.volume_m3) === 28, 'saved ticket volume is 28 m³');
  await go(D.p, '#/load/' + saved.id, '#lt-form, .lt-photos, .lt-kv');
  ok(await D.p.evaluate(() => !!(document.querySelector('#lt-thumbs img, .lt-photos img, img.thumb')) && !/\$/.test(document.body.innerText || '')), 'the saved ticket shows its photo and the driver still sees no dollars');
  await phoneShot(D.p, 'ticket-ocr-saved');
  ok(fs.existsSync(path.join(SHOTS, 'ticket-ocr-saved.png')), 'saved ticket-ocr-saved.png');

  // Admin form also has Upload ticket at the top, still one photo slot.
  await go(A.p, '#/load/new', '#lt-form');
  ok(await A.p.evaluate(() => {
    const upload = document.getElementById('lt-upload-btn');
    const date = document.querySelector('#lt-form [name=ticket_date]');
    return upload && /Upload ticket/.test(upload.textContent) && date && (upload.compareDocumentPosition(date) & Node.DOCUMENT_POSITION_FOLLOWING) && document.querySelectorAll('#lt-form input[data-lt-file]').length === 1;
  }), 'the admin new-ticket form also has Upload ticket at the top and only one photo slot');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log('\nALL ' + passed + ' WAYBILL UPLOAD CHECKS PASSED');
  await browser.close(); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
