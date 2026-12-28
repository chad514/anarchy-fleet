// Worker signature must sit on the left line of a WorkHub wallet card, not over the employer signature.
// Run against tests/fake-supabase.js (must be running).
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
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
  // Compact tall test scribble (not a real signature). A short stroke that is
  // scaled up to the full line width would sprawl over the printed name.
  await p.locator(sel).scrollIntoViewIfNeeded(); const b = await (await p.$(sel)).boundingBox();
  await p.mouse.move(b.x + 40, b.y + 16); await p.mouse.down();
  for (let k = 1; k <= 14; k++) await p.mouse.move(b.x + 40 + k * 5, b.y + (k % 2 ? 16 : 140));
  await p.mouse.up();
}
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };

// WorkHub front-panel preview geometry (653×455, same as the live cards)
const FRONT = { w: 653, h: 455, worker: { x0: 235, x1: 415, y0: 310, y1: 374 }, employer: { x0: 435, x1: 615, y0: 310, y1: 374 } };
const regionDiff = (a, b, box) => {
  const { createCanvas, loadImage } = { createCanvas: null };
  // compared in the page from the rendered preview image vs the original unsigned preview
};
const inkDiff = async (page, origPath) => page.evaluate(async (arg) => {
  const img = document.getElementById('wc-preview');
  if (!img || !img.complete || !img.naturalWidth) return null;
  const o = new Image(); o.src = await __fleet.store.fileUrl(arg.orig); await o.decode();
  const W = o.naturalWidth, H = o.naturalHeight;
  const mk = (el) => { const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d'); x.drawImage(el, 0, 0, W, H); return x.getImageData(0, 0, W, H).data; };
  const d1 = mk(img), d2 = mk(o);
  const count = (box) => {
    let n = 0;
    for (let y = Math.round(box.y0); y < Math.round(box.y1); y++) {
      for (let x = Math.round(box.x0); x < Math.round(box.x1); x++) {
        const i = (y * W + x) * 4;
        if (Math.abs(d1[i] - d2[i]) + Math.abs(d1[i + 1] - d2[i + 1]) + Math.abs(d1[i + 2] - d2[i + 2]) > 80) n++;
      }
    }
    return n;
  };
  return { worker: count(arg.worker), employer: count(arg.employer), w: W, h: H };
}, { orig: origPath, worker: FRONT.worker, employer: FRONT.employer });
const inkBounds = async (page, origPath) => page.evaluate(async (orig) => {
  const img = document.getElementById('wc-preview');
  if (!img || !img.complete || !img.naturalWidth) return null;
  const o = new Image(); o.src = await __fleet.store.fileUrl(orig); await o.decode();
  const W = o.naturalWidth, H = o.naturalHeight;
  const mk = (el) => { const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d'); x.drawImage(el, 0, 0, W, H); return x.getImageData(0, 0, W, H).data; };
  const d1 = mk(img), d2 = mk(o);
  let minX = W, minY = H, maxX = 0, maxY = 0, n = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (Math.abs(d1[i] - d2[i]) + Math.abs(d1[i + 1] - d2[i + 1]) + Math.abs(d1[i + 2] - d2[i + 2]) > 80) {
        n++;
        if (x < minX) minX = x; if (y < minY) minY = y;
        if (x > maxX) maxX = x; if (y > maxY) maxY = y;
      }
    }
  }
  return n ? { minX, minY, maxX, maxY, n, w: W, h: H } : null;
}, origPath);

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

  const A = await mk({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await A.p.goto(APP + '#/users');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Wes Worker'); await A.p.fill('form[data-form=user-new] [name=email]', 'wes@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Worker123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Wes Worker'); await syncNow(A.p);
  const wes = (await q("select id from profiles where email='wes@anarchy.test'"))[0].id;
  const owner = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;

  const storeRoot = (process.env.FAKE_STORAGE_DIR || '/tmp/fake-storage') + '/safety-files/';
  const wc = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
  const empPath = 'wallet-cards/' + wes + '/' + wc + '-employer.pdf';
  const prevPath = 'wallet-cards/' + wes + '/' + wc + '-front.png';
  const empPdf = fs.readFileSync(__dirname + '/fixtures/safety-cards/whmis-wes.pdf');
  const prevPng = fs.readFileSync(__dirname + '/fixtures/safety-cards/workhub-front.png');
  fs.mkdirSync(path.dirname(storeRoot + empPath), { recursive: true });
  fs.writeFileSync(storeRoot + empPath, empPdf);
  fs.writeFileSync(storeRoot + prevPath, prevPng);
  await db.query("insert into storage.objects(bucket_id, name, owner, metadata) values ('safety-files',$1,$2,$3), ('safety-files',$4,$2,$5)",
    [empPath, owner, { size: empPdf.length, mimetype: 'application/pdf' }, prevPath, { size: prevPng.length, mimetype: 'image/png' }]);
  const tk = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb64';
  await db.query("insert into public.tickets(id, worker_id, ticket_type, title, issued_on, file_paths) values ($1,$2,'TDG (Superseded)','TDG (Superseded)', current_date, $3)",
    [tk, wes, [empPath]]);
  await db.query("insert into public.wallet_cards(id, worker_id, title, status, employer_file_path, employer_signed_by, employer_signed_at, created_by, preview_path, ticket_id) values ($1,$2,'TDG (Superseded)','awaiting_driver',$3,$4, now(), $4, $5, $6)",
    [wc, wes, empPath, owner, prevPath, tk]);

  const E = await mk();
  await go(E.p, '', 'form[data-form=login]');
  await E.p.fill('form[data-form=login] [name=email]', 'wes@anarchy.test'); await E.p.fill('form[data-form=login] [name=password]', 'Worker123!'); await E.p.click('form[data-form=login] button');
  await E.p.waitForSelector('#todo'); await synced(E.p);

  await go(E.p, '#/wallet-cards/' + wc, '#sign-form');
  await until(E.p, () => { const img = document.getElementById('wc-preview'); return !!(img && img.complete && img.naturalWidth > 0); }, null, 15000, 'unsigned preview');
  await E.p.evaluate(() => window.scrollTo(0, 0));
  await E.p.locator('#wc-preview').scrollIntoViewIfNeeded();
  await shot(E.p, 'sig-placement-03-app-before-sign-phone', false);
  await sign(E.p, '#sig-wallet'); await E.p.check('#sig-attest'); await E.p.click('#sig-save');
  await E.p.waitForSelector('#signed-box', { timeout: 25000 }); await syncNow(E.p);
  await until(E.p, () => { const img = document.getElementById('wc-preview'); return !!(img && img.complete && img.naturalWidth > 0); }, null, 15000, 'signed preview');
  await E.p.evaluate(() => window.scrollTo(0, 0));
  await E.p.locator('#wc-preview').scrollIntoViewIfNeeded();
  await shot(E.p, 'sig-placement-04-app-after-sign-phone', false);
  await shot(E.p, 'v64-live-sig-01-signed-card-phone', false);

  let diff = null, t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    diff = await inkDiff(E.p, prevPath);
    if (diff && diff.worker > 40) break;
    await wait(250);
  }
  ok(diff && diff.w === FRONT.w && diff.h === FRONT.h, 'the signed preview is the WorkHub front-panel size (' + (diff && diff.w) + '×' + (diff && diff.h) + ')');
  ok(diff && diff.worker > 80, 'the worker (left) line box has the new signature in it (' + (diff && diff.worker) + ' pixels changed)');
  ok(diff && diff.employer < 30, 'the employer (right) line box is unchanged — the worker signature does not overlap it (' + (diff && diff.employer) + ' pixels changed)');
  const box = await inkBounds(E.p, prevPath);
  // Front panel 653×455: printed name ends ~231, left signature line ~372, employer line starts ~435.
  // The signature box is the short band just above the line, clear of the name.
  ok(box && box.minY >= 300 && box.maxY <= 380 && box.minX >= 230 && box.maxX <= 420,
    'the worker signature bounding box stays inside the box above the left line (got ' + JSON.stringify(box) + ')');
  ok(box && (box.maxY - box.minY) <= 60 && box.maxY >= 350,
    'the worker signature stays just above the line and its bottom sits on the line (h=' + (box && (box.maxY - box.minY)) + ', bottom=' + (box && box.maxY) + ')');

  await syncNow(A.p);
  await go(A.p, '#/wallet-cards/' + wc, '#signed-box');
  await until(A.p, () => { const img = document.getElementById('wc-preview'); return !!(img && img.complete && img.naturalWidth > 0); }, null, 15000, 'admin signed preview');
  await A.p.locator('#wc-preview').scrollIntoViewIfNeeded();
  await shot(A.p, 'sig-placement-05-app-admin-after', true);
  await shot(A.p, 'v64-live-sig-02-admin-signed-card', true);
  const ad = await inkDiff(A.p, prevPath);
  ok(ad && ad.worker > 80 && ad.employer < 30, 'admin view of the same card also keeps the signature on the left line (worker ' + (ad && ad.worker) + ', employer ' + (ad && ad.employer) + ')');

  ok((await q("select count(*)::int n from storage.objects where name like '%-front-signed-line.png'"))[0].n === 1, 'the correctly placed signed picture was saved under the -line name');

  // Cached -box pictures from the previous fit are treated as missing and redrawn on first open.
  const lineName = 'wallet-cards/' + wes + '/' + wc + '-front-signed-line.png';
  const boxName = 'wallet-cards/' + wes + '/' + wc + '-front-signed-box.png';
  fs.copyFileSync(storeRoot + lineName, storeRoot + boxName);
  await db.query("insert into storage.objects(bucket_id, name, owner, metadata) values ('safety-files',$1,$2,$3)",
    [boxName, wes, { size: fs.statSync(storeRoot + boxName).size, mimetype: 'image/png' }]);
  fs.unlinkSync(storeRoot + lineName);
  await db.query("delete from storage.objects where name=$1", [lineName]);
  await E.c.close();
  const E2 = await mk();
  await go(E2.p, '', 'form[data-form=login]');
  await E2.p.fill('form[data-form=login] [name=email]', 'wes@anarchy.test'); await E2.p.fill('form[data-form=login] [name=password]', 'Worker123!'); await E2.p.click('form[data-form=login] button');
  await E2.p.waitForSelector('#todo'); await synced(E2.p);
  await go(E2.p, '#/wallet-cards/' + wc, '#signed-box');
  let rebuilt = null, t1 = Date.now();
  while (Date.now() - t1 < 25000) {
    rebuilt = await inkBounds(E2.p, prevPath);
    if (rebuilt && rebuilt.minY >= 300) break;
    await wait(300);
  }
  await syncNow(E2.p);
  ok((await q("select count(*)::int n from storage.objects where name=$1", [lineName]))[0].n === 1, 'opening a card that only has the old -box picture redraws the -line picture');
  ok(rebuilt && rebuilt.minY >= 300 && (rebuilt.maxY - rebuilt.minY) <= 60 && rebuilt.maxY >= 350,
    'the redrawn worker signature stays inside the box above the left line (got ' + JSON.stringify(rebuilt) + ')');
  await E2.c.close();
  ok(await A.p.evaluate(() => /America\/Edmonton/.test(document.getElementById('signed-box').textContent) && !/America\/Winnipeg/.test(document.body.innerText)),
    'the signed timestamp is labelled America/Edmonton, not America/Winnipeg');

  // Admin tickets list Card column: a ticket with only a PDF in file_paths (no photo) must show Open PDF, plus a Wallet card link when linked.
  await go(A.p, '#/tickets', 'table');
  await A.p.waitForSelector('tr[data-ticket="' + tk + '"]');
  const cardHtml = await A.p.evaluate((id) => {
    const row = document.querySelector('tr[data-ticket="' + id + '"]');
    if (!row) return 'NO ROW';
    const card = row.querySelectorAll('td')[row.querySelectorAll('td').length - 1];
    return card ? card.innerHTML : 'NO TD';
  }, tk);
  ok(/Open PDF/.test(cardHtml) && /Wallet card/.test(cardHtml) && /data-file-link/.test(cardHtml) && /data-wc-list/.test(cardHtml),
    'admin tickets list Card column shows the WorkHub PDF and a Wallet card link (not an empty cell); got: ' + cardHtml);
  await A.p.locator('tr[data-ticket="' + tk + '"]').scrollIntoViewIfNeeded();
  await shot(A.p, 'v64-live-sig-03-tickets-card-column', true);

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log(`\nALL ${passed} WALLET PLACEMENT CHECKS PASSED`);
})().catch(e => { console.error(e); process.exit(1); });
