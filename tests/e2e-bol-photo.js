// Bug 37d12965 (Brandon, Dec 23, v91, Android Chrome): "When taking a picture of BOL the photo does not upload and
// have to do it a second time." The ticket form's file input was only heard through a document-level change listener. If the
// form is redrawn while the camera is open (coming back from the camera starts a sync; new data redraws the page), the photo
// lands on the old input, which is no longer on the page, and its change event never reaches the document. Phone-size run.
//   NODE_PATH=/workspace/sync-tools/node_modules node tests/e2e-bol-photo.js
const { chromium, devices } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const APP = 'http://localhost:9661/', API = 'http://localhost:9662';
const PHOTO = [path.join(__dirname, 'fixtures', 'ocr', 's01-printed-clean.jpg'), path.join(__dirname, 'fixtures', 'ocr', 's11-nordic-waybill.jpg')].find(f => fs.existsSync(f));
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
const thumbs = p => p.evaluate(() => document.querySelectorAll('#lt-thumbs img').length);

(async () => {
  const db = new Client({ connectionString: process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const px = devices['Pixel 5'] || {};
  const mk = async () => { const c = await browser.newContext({ ...px, viewport: { width: 411, height: 833 }, isMobile: true, hasTouch: true }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

  // Uses the test accounts from e2e-waybill.js when present; otherwise creates them.
  let drv = ['dan@anarchy.test', 'Driver123!'];
  if (!(await q("select 1 from profiles where email='dan@anarchy.test'")).length && (await q("select 1 from profiles")).length) {
    drv = ['driver@anarchy.test', 'Driver123!'];   // accounts left by another test in the suite
  } else if (!(await q("select 1 from profiles where email='dan@anarchy.test'")).length) {
    const A = await mk();
    await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
    await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
    await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dan@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dan Driver'); await syncNow(A.p);
    await db.query("insert into units (unit_number,type,make,year) values ('C866','truck','Kenworth',2018)");
    await A.c.close();
  }
  const truck = (await q("select id from units where type <> 'trailer' order by unit_number limit 1"))[0].id;

  const D = await mk();
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', drv[0]); await D.p.fill('form[data-form=login] [name=password]', drv[1]);
  await D.p.click('form[data-form=login] button'); await D.p.waitForSelector('#todo'); await synced(D.p);

  // 1. ordinary single pick still shows exactly one photo
  await go(D.p, '#/loads', 'h1'); await go(D.p, '#/load/new', '#lt-form');
  await D.p.setInputFiles('#lt-form input[data-lt-file]', PHOTO);
  await until(D.p, () => document.querySelectorAll('#lt-thumbs img').length > 0, null, 15000, 'thumbnail');
  await wait(800);
  ok(await thumbs(D.p) === 1, 'one pick on the ticket form shows exactly one photo (got ' + await thumbs(D.p) + ')');

  // 2. the camera is open (file chooser) and the page is redrawn meanwhile (sync brings new data), then the photo comes back
  await go(D.p, '#/loads', 'h1'); await go(D.p, '#/load/new', '#lt-form');
  await D.p.evaluate(() => { window.__inp = document.querySelector('#lt-form input[data-lt-file]'); });
  const [fc] = await Promise.all([D.p.waitForEvent('filechooser'), D.p.tap('#lt-upload-btn')]);
  await D.p.evaluate(() => __fleet.store.sync());
  await until(D.p, () => !window.__inp.isConnected, null, 15000, 'form redrawn while the camera is open');
  ok(true, 'the ticket form was redrawn while the camera / file chooser was open (old file input no longer on the page)');
  await fc.setFiles(PHOTO);
  const shown = await until(D.p, () => document.querySelectorAll('#lt-thumbs img').length > 0, null, 10000, 'thumbnail after first photo').then(() => true, () => false);
  await wait(800);
  ok(shown && await thumbs(D.p) === 1, 'the FIRST photo comes back and shows on the form, no second try needed (thumbs ' + await thumbs(D.p) + ')');
  ok(await D.p.evaluate(() => location.hash === '#/load/new'), 'still on the new ticket form');

  // 3. save: the photo is stored with the ticket
  await D.p.fill('#lt-form [name=ticket_number]', 'BOLPHOTO1');
  await D.p.selectOption('#lt-form [name=unit_id]', truck);
  await D.p.click('#lt-save'); await D.p.waitForSelector('#lt-list'); await syncNow(D.p);
  const saved = (await q("select photo_paths from load_tickets where ticket_number='BOLPHOTO1' and not deleted"))[0];
  ok(saved && (saved.photo_paths || []).length === 1, 'the saved ticket keeps that one photo (' + JSON.stringify(saved && saved.photo_paths) + ')');

  // 4. a second photo on the same form is still added (input can be used again after it was cleared)
  await go(D.p, '#/load/new', '#lt-form');
  await D.p.setInputFiles('#lt-form input[data-lt-file]', PHOTO);
  await until(D.p, () => document.querySelectorAll('#lt-thumbs img').length === 1, null, 15000, 'first thumbnail');
  await D.p.setInputFiles('#lt-form input[data-lt-file]', PHOTO);
  await until(D.p, () => document.querySelectorAll('#lt-thumbs img').length === 2, null, 15000, 'second thumbnail').catch(() => {});
  ok(await thumbs(D.p) === 2, 'picking a second photo on the same form adds it (thumbs ' + await thumbs(D.p) + ')');

  // 5. a redraw while the camera is open on an EXISTING ticket being edited
  const id = (await q("select id from load_tickets where ticket_number='BOLPHOTO1'"))[0].id;
  await go(D.p, '#/loads', 'h1'); await go(D.p, '#/load/' + id, '#lt-form');
  await D.p.evaluate(() => { window.__inp = document.querySelector('#lt-form input[data-lt-file]'); });
  const [fc2] = await Promise.all([D.p.waitForEvent('filechooser'), D.p.tap('#lt-upload-btn')]);
  await D.p.evaluate(() => __fleet.store.sync());
  await until(D.p, () => !window.__inp.isConnected, null, 15000, 'edit form redrawn');
  await fc2.setFiles(PHOTO);
  const shown2 = await until(D.p, () => document.querySelectorAll('#lt-thumbs img').length > 0, null, 10000, 'thumbnail on edit').then(() => true, () => false);
  ok(shown2 && await thumbs(D.p) === 1, 'editing a saved ticket: the first photo after a redraw shows too (thumbs ' + await thumbs(D.p) + ')');

  ok(!errors.length, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log('\nALL ' + passed + ' BOL PHOTO CHECKS PASSED');
  await browser.close(); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
