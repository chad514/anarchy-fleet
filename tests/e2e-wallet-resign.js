// Wallet cards: a signed card must show the signature, a "signed" card with no signed file can be signed again,
// and an admin can reset a card. Runs against tests/fake-supabase.js (must be running).
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT, SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 20000, what = 'condition') {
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 25000, 'synced');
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
const shot = async (p, name, full) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); return p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }); };
async function sign(p, sel) {
  await p.locator(sel).scrollIntoViewIfNeeded(); const b = await (await p.$(sel)).boundingBox();
  await p.mouse.move(b.x + 20, b.y + 90); await p.mouse.down();
  for (let k = 1; k <= 12; k++) await p.mouse.move(b.x + 20 + k * 16, b.y + 90 - Math.sin(k / 2) * 35);
  await p.mouse.up();
}
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
// how many pixels of the shown card picture differ from the original (unsigned) picture
const picDiff = (p, origPath) => p.evaluate(async (pp) => {
  const a = document.getElementById('wc-preview') || document.querySelector('.wc-ticket-img');
  if (!a || !a.complete || !a.naturalWidth) return -1;
  const o = new Image(); o.src = await __fleet.store.fileUrl(pp); await o.decode();
  const W = o.naturalWidth, H = o.naturalHeight, mk = img => { const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d'); x.drawImage(img, 0, 0, W, H); return x.getImageData(0, 0, W, H).data; };
  const d1 = mk(a), d2 = mk(o); let n = 0;
  for (let i = 0; i < d1.length; i += 4) if (Math.abs(d1[i] - d2[i]) + Math.abs(d1[i + 1] - d2[i + 1]) + Math.abs(d1[i + 2] - d2[i + 2]) > 120) n++;
  return n;
}, origPath);

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

  // ---------- setup: an admin, a driver, three cards waiting for the driver ----------
  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await A.p.goto(APP + '#/users');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Wes Worker'); await A.p.fill('form[data-form=user-new] [name=email]', 'wes@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Worker123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Wes Worker'); await syncNow(A.p);
  const wes = (await q("select id from profiles where email='wes@anarchy.test'"))[0].id, owner = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;
  const storeRoot = (process.env.FAKE_STORAGE_DIR || '/tmp/fake-storage') + '/safety-files/';
  const empPdf = fs.readFileSync(__dirname + '/fixtures/safety-cards/whmis-wes.pdf'), prevPng = fs.readFileSync(__dirname + '/fixtures/safety-cards/wallet-hos-front.png');
  const addObj = async (name, bytes, mimetype) => { fs.mkdirSync(path.dirname(storeRoot + name), { recursive: true }); fs.writeFileSync(storeRoot + name, bytes); await db.query("insert into storage.objects(bucket_id, name, owner, metadata) values ('safety-files',$1,$2,$3)", [name, owner, { size: bytes.length, mimetype }]); };
  const delObj = async (name) => { await db.query("delete from storage.objects where bucket_id='safety-files' and name=$1", [name]); try { fs.unlinkSync(storeRoot + name); } catch (e) { } };
  const tk = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb9';
  await db.query("insert into public.tickets(id, worker_id, ticket_type, title, issued_on) values ($1,$2,'Hours of Service (HOS)','Hours of Service (HOS)', current_date)", [tk, wes]);
  const C1 = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1', C2 = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2', C3 = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3';
  const P = (id, s) => 'wallet-cards/' + wes + '/' + id + s;
  for (const [id, title, ticket] of [[C1, 'Alberta Hours of Service', tk], [C2, 'Company Orientation', null], [C3, 'Fire Safety', null]]) {
    await addObj(P(id, '-employer.pdf'), empPdf, 'application/pdf'); await addObj(P(id, '-front.png'), prevPng, 'image/png');
    await db.query("insert into public.wallet_cards(id, worker_id, ticket_id, title, status, employer_file_path, employer_signed_by, employer_signed_at, created_by, preview_path) values ($1,$2,$3,$4,'awaiting_driver',$5,$6, now(), $6, $7)", [id, wes, ticket, title, P(id, '-employer.pdf'), owner, P(id, '-front.png')]);
  }
  await syncNow(A.p);

  const login = async () => {
    const E = await mk(phone);
    await go(E.p, '', 'form[data-form=login]');
    await E.p.fill('form[data-form=login] [name=email]', 'wes@anarchy.test'); await E.p.fill('form[data-form=login] [name=password]', 'Worker123!'); await E.p.click('form[data-form=login] button');
    await E.p.waitForSelector('#todo'); await synced(E.p); return E;
  };
  const doSign = async (E, id) => {
    await go(E.p, '#/wallet-cards/' + id, '#sign-form');
    await sign(E.p, '#sig-wallet'); await E.p.check('#sig-attest'); await E.p.click('#sig-save');
    await E.p.waitForSelector('#signed-box', { timeout: 25000 }); await syncNow(E.p);
  };

  // ---------- Wes signs all three cards the normal way ----------
  const W1 = await login();
  for (const id of [C1, C2, C3]) await doSign(W1, id);
  const rows = await q("select id, status, signed_file_path from public.wallet_cards where worker_id=$1 order by id", [wes]);
  ok(rows.length === 3 && rows.every(r => r.status === 'fully_signed' && r.signed_file_path === P(r.id, '-signed.pdf')), 'three cards signed the normal way, each with its signed PDF at the usual path');
  ok((await q("select count(*)::int n from storage.objects where name like '%-front-signed-line.png'"))[0].n === 3, 'each signed card got its signed picture');
  await W1.c.close();

  // ---------- 1. legacy card: signed PDF exists, but the signed picture was never made (what Chad has) ----------
  await delObj(P(C1, '-front-signed-line.png'));
  ok((await q("select count(*)::int n from storage.objects where name=$1", [P(C1, '-signed.pdf')]))[0].n === 1, 'legacy state: the signed PDF is in storage');
  const W2 = await login();
  await go(W2.p, '#/wallet-cards/' + C1, '#signed-box');
  let n = 0; const t0 = Date.now();
  while (Date.now() - t0 < 25000) { n = await picDiff(W2.p, P(C1, '-front.png')); if (n > 40) break; await wait(300); }
  ok(n > 40, 'a card signed before the signed picture existed now shows the signature on its picture (' + n + ' pixels differ from the unsigned card)');
  await syncNow(W2.p);
  ok((await q("select count(*)::int n from storage.objects where name=$1", [P(C1, '-front-signed-line.png')]))[0].n === 1, 'the rebuilt signed picture was saved to storage (a new file; the signed PDF is untouched)');
  ok((await q("select status, signed_file_path, sha256 from public.wallet_cards where id=$1", [C1]))[0].status === 'fully_signed', 'rebuilding the picture does not change the signed card row');
  await W2.p.evaluate(() => window.scrollTo(0, 0)); await W2.p.locator('#wc-preview').scrollIntoViewIfNeeded();
  await shot(W2.p, 'sig-fix-01-signed-card-shows-signature-phone', false);
  ok(await W2.p.evaluate(() => !!document.getElementById('wc-open-pdf') && /Open signed PDF/.test(document.getElementById('wc-open-pdf').textContent)), 'a signed card has an Open signed PDF button');
  // the ticket page shows the signed card picture too
  await go(W2.p, '#/ticket/' + tk, '.wc-ticket-img');
  n = 0; const t1 = Date.now();
  while (Date.now() - t1 < 20000) { n = await picDiff(W2.p, P(C1, '-front.png')); if (n > 40) break; await wait(300); }
  ok(n > 40, 'the ticket page shows the signed wallet card with its signature (' + n + ' pixels)');
  await W2.p.locator('.wc-ticket-sig').scrollIntoViewIfNeeded(); await shot(W2.p, 'sig-fix-02-ticket-shows-signed-card-phone', false);
  await W2.c.close();

  // ---------- 2. "signed" in the database but the signed PDF never reached storage (the stuck state) ----------
  await delObj(P(C2, '-signed.pdf')); await delObj(P(C2, '-front-signed-line.png'));
  const W3 = await login();
  await go(W3.p, '#/wallet-cards', '#wc-done');
  await until(W3.p, (id) => { const w = document.getElementById('wc-waiting'); return !!(w && w.querySelector('#card-' + id)); }, C2, 25000, 'the card with no signed file moves to Awaiting your signature');
  ok(await W3.p.evaluate((id) => !document.querySelector('#wc-done #card-' + id) && !!document.querySelector('#wc-done'), C2), 'the card with no signed file is no longer listed as Fully signed, the other signed cards still are');
  ok(await W3.p.evaluate(() => (document.querySelector('#tab-wallet .tab-n') || {}).textContent === '1'), 'the Wallet tab counts it as 1 card awaiting');
  await shot(W3.p, 'sig-fix-03-list-card-needs-signing-phone', true);
  await go(W3.p, '#/wallet-cards/' + C2, '#wc-lost');
  ok(await W3.p.evaluate(() => !!document.getElementById('sign-form') && !!document.getElementById('sig-wallet') && !document.getElementById('signed-box')), 'the driver gets the signature pad again on a card whose signed file is missing');
  await W3.p.locator('#wc-lost').scrollIntoViewIfNeeded(); await shot(W3.p, 'sig-fix-04-sign-again-phone', false);
  await sign(W3.p, '#sig-wallet'); await W3.p.check('#sig-attest'); await W3.p.click('#sig-save');
  await W3.p.waitForSelector('#signed-box', { timeout: 25000 }); await syncNow(W3.p);
  const r2 = (await q("select status, signed_file_path, sha256 from public.wallet_cards where id=$1", [C2]))[0];
  ok(r2.status === 'fully_signed' && /-signed-[a-z0-9]+\.pdf$/.test(r2.signed_file_path) && r2.signed_file_path !== P(C2, '-signed.pdf'), 'signing again is accepted by the server and saved under its own file name: ' + r2.signed_file_path);
  ok((await q("select count(*)::int n from storage.objects where name=$1", [r2.signed_file_path]))[0].n === 1, 'the new signed PDF is in storage');
  ok((await q("select count(*)::int n from storage.objects where name=$1", [r2.signed_file_path.replace(/-signed(-[a-z0-9]+)\.pdf$/, '-front-signed-line$1.png')]))[0].n === 1, 'the new signed picture is in storage');
  ok((await q("select count(*)::int n from public.wallet_card_events where wallet_card_id=$1 and event='driver_signed'", [C2]))[0].n === 2, 'the audit trail shows both signings');
  ok(await W3.p.evaluate(() => (__fleet.store.rejected() || []).length === 0), 'signing again does not land on the rejected Sync list');
  n = 0; const t2 = Date.now();
  while (Date.now() - t2 < 20000) { n = await picDiff(W3.p, P(C2, '-front.png')); if (n > 40) break; await wait(300); }
  ok(n > 40, 'after signing again the card shows the new signature (' + n + ' pixels)');
  await W3.p.evaluate(() => window.scrollTo(0, 0)); await W3.p.locator('#wc-preview').scrollIntoViewIfNeeded();
  await shot(W3.p, 'sig-fix-05-signed-again-phone', false);
  await W3.c.close();

  // ---------- 3. admin resets a card so the driver can sign it again ----------
  await go(A.p, '#/wallet-cards/admin', '#wc-admin-stats'); await syncNow(A.p);
  await go(A.p, '#/wallet-cards/' + C3, '#signed-box');
  ok(await A.p.evaluate(() => !!document.getElementById('wc-reset') && !!document.getElementById('wc-open-pdf')), 'the admin sees Open signed PDF and Reset on a signed card');
  await shot(A.p, 'sig-fix-06-admin-signed-card', true);
  await A.p.click('#wc-reset');
  await A.p.waitForSelector('#wc-admin-wait', { timeout: 25000 });
  const r3 = (await q("select status, signed_file_path, sha256 from public.wallet_cards where id=$1", [C3]))[0];
  ok(r3.status === 'awaiting_driver' && !r3.signed_file_path && !r3.sha256, 'the admin reset puts the card back to awaiting the driver');
  ok((await q("select count(*)::int n from storage.objects where name=$1", [P(C3, '-signed.pdf')]))[0].n === 1, 'the reset kept the old signed PDF in storage');
  ok((await q("select count(*)::int n from public.wallet_card_events where wallet_card_id=$1 and event='signature_reset'", [C3]))[0].n === 1, 'the reset is in the audit trail');
  await shot(A.p, 'sig-fix-07-admin-after-reset', true);
  const W4 = await login();
  await go(W4.p, '#/wallet-cards', '#wc-waiting');
  ok(await W4.p.evaluate((id) => !!document.querySelector('#wc-waiting #card-' + id), C3), 'the driver sees the reset card under Awaiting your signature');
  await doSign(W4, C3);
  const r3b = (await q("select status, signed_file_path from public.wallet_cards where id=$1", [C3]))[0];
  ok(r3b.status === 'fully_signed' && /-signed-[a-z0-9]+\.pdf$/.test(r3b.signed_file_path), 'the driver signs the reset card again under a new file name (the old signed PDF is not overwritten)');
  ok((await q("select count(*)::int n from storage.objects where name like $1", ['%' + C3 + '-signed%.pdf']))[0].n === 2, 'both the old and the new signed PDFs are kept');
  await W4.c.close();

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log(`\nALL ${passed} WALLET RE-SIGN CHECKS PASSED`);
})().catch(e => { console.error(e); process.exit(1); });
