// End-to-end browser test of tank-trailer tests (V K I P UC) and hose certificates in the trailer binder.
// Run after e2e-binder.js:  NODE_PATH=/workspace/sync-tools/node_modules node tests/e2e-tank.js
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788', SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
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
const shot = async (p, name) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); const v = p.viewportSize(); const h = await p.evaluate(() => document.documentElement.scrollHeight); await p.setViewportSize({ width: v.width, height: Math.min(h, 5000) }); await wait(250); await p.screenshot({ path: SHOTS + '/' + name + '.png' }); await p.setViewportSize(v); };
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const st = (p, key) => p.evaluate(k => { const r = document.querySelector('.bd-row[data-item="' + k + '"] .pill'); return r && r.dataset.st; }, key);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const addMonths = (d, m) => { const p = d.split('-').map(Number), t = new Date(Date.UTC(p[0], p[1] - 1 + m, 1)), last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); t.setUTCDate(Math.min(p[2], last)); return t.toISOString().slice(0, 10); };
const monthsAgo = (m, extraDays) => { const d = new Date(); d.setMonth(d.getMonth() - m); d.setDate(d.getDate() + (extraDays || 0)); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const save = async p => { await p.click('#bd-item button:not([type])'); await p.waitForSelector('#binder-summary'); };
const dstr = d => (d instanceof Date ? d.toISOString().slice(0, 10) : d);

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dan@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dan Driver'); await syncNow(A.p);
  const dan = (await q("select id from profiles where email='dan@anarchy.test'"))[0].id;
  await db.query(`insert into units (unit_number,type,make,model,year,vin,plate,insurance_expiry,registration_expiry,cvip_expiry) values
    ('303','truck','Peterbilt','389',2021,'1XPXD49X1MD303303','B30303',$1,$1,$1), ('T-501','trailer','Heil','TC406 tanker',2018,'5HTAC4227J7501501','TR5010',$1,$1,$1), ('T-502','trailer','Doepker','End dump',2020,'2DEGTSZ28L1050202','TR5020',$1,$1,$1)`, [addDays(300)]);
  const uid = {}; (await q("select id, unit_number from units")).forEach(r => { uid[r.unit_number] = r.id; }); const u303 = uid['303'], tk = uid['T-501'], dump = uid['T-502'];
  await db.query('insert into driver_equipment (id, driver_id, truck_id, trailer_ids) values ($1,$1,$2,array[$3]::uuid[])', [dan, u303, tk]);
  await syncNow(A.p);

  // ---------- admin turns on "Tank trailer" ----------
  await go(A.p, '#/binder/' + tk, '#binder-summary');
  ok(!(await A.p.$('#bd-sec-tank')) && !(await A.p.$('#bd-sec-hose')), 'a plain trailer has no tank or hose sections');
  ok(await A.p.evaluate(() => !!document.querySelector('#bd-flags [name=tank_trailer]') && !!document.querySelector('#bd-flags [name=tank_spec]')), 'trailer flags include "Tank trailer" and a tank spec');
  await go(A.p, '#/binder/' + u303, '#binder-summary'); ok(!(await A.p.$('#bd-flags [name=tank_trailer]')), 'trucks do not get the tank flag');
  await go(A.p, '#/binder/' + tk, '#bd-flags');
  await A.p.selectOption('#bd-flags [name=tank_trailer]', 'yes'); await A.p.selectOption('#bd-flags [name=tank_spec]', 'TC406'); await A.p.click('#bd-flags button'); await A.p.waitForSelector('#bd-sec-tank'); await synced(A.p);
  const un = (await q('select tank_trailer, tank_spec from units where id=$1', [tk]))[0];
  ok(un.tank_trailer === true && un.tank_spec === 'TC406', 'tank flag + spec saved on the trailer (server)');
  const codes = await A.p.evaluate(() => [...document.querySelectorAll('#bd-sec-tank .bd-row')].map(r => r.dataset.item + ':' + r.querySelector('.pill').dataset.st));
  ok(codes.join(',') === 'tank_v:missing,tank_k:missing,tank_i:missing,tank_p:missing,tank_uc:missing' && /Required if tank trailer/.test(await A.p.textContent('#bd-sec-tank')), 'tank section lists V, K, I, P, UC — required and missing');
  ok(!!(await A.p.$('#bd-sec-hose')) && /No hoses recorded/.test(await A.p.textContent('#bd-sec-hose')), 'hose certificates section appears with "Add hose"');

  // V: done 11 months + ~10 days ago → due within 30 days; facility no. + PDF
  const vDone = monthsAgo(12, 10);
  await go(A.p, '#/binder/' + tk + '/item/tank_v', '#bd-item');
  ok(await A.p.evaluate(() => /Interval for this trailer: every year/.test(document.querySelector('main').textContent) && !document.querySelector('#bd-item [name=expires_on]') && !!document.querySelector('#bd-item [name=facility_reg]') && !!document.querySelector('#bd-item [name=interval_months]')), 'tank item form: date done, interval (default every year for V), facility registration, upload — no free expiry field');
  await A.p.fill('#bd-item [name=done_on]', vDone); await A.p.fill('#bd-item [name=facility_reg]', 'CT-1234'); await A.p.fill('#bd-item [name=doc_number]', 'R-77');
  await A.p.setInputFiles('#bd-item input[data-bd-file]', { name: 'v.pdf', mimeType: 'application/pdf', buffer: PDF }); await A.p.waitForSelector('#bd-thumbs .pdf-chip');
  await shot(A.p, 'tk-01-tank-test-form-desktop');
  await save(A.p);
  // K: done 13 months ago → overdue
  await go(A.p, '#/binder/' + tk + '/item/tank_k', '#bd-item'); await A.p.fill('#bd-item [name=done_on]', monthsAgo(13)); await save(A.p);
  // I: custom 24-month interval, done 12 months ago → ok
  await go(A.p, '#/binder/' + tk + '/item/tank_i', '#bd-item'); await A.p.fill('#bd-item [name=done_on]', monthsAgo(12)); await A.p.fill('#bd-item [name=interval_months]', '24'); await save(A.p);
  // P: done 2 years ago, default 5 years → ok
  await go(A.p, '#/binder/' + tk + '/item/tank_p', '#bd-item'); await A.p.fill('#bd-item [name=done_on]', monthsAgo(24)); await save(A.p);
  await synced(A.p);
  const rows = {}; (await q("select item_key, done_on::text, interval_months, facility_reg, expires_on::text, file_paths from binder_docs where unit_id=$1", [tk])).forEach(r => { rows[r.item_key] = r; });
  ok(rows.tank_v.expires_on === addMonths(vDone, 12) && rows.tank_v.facility_reg === 'CT-1234' && rows.tank_v.interval_months === null && rows.tank_v.file_paths[0].startsWith('binder/' + tk + '/tank_v-'), 'V saved: date done, facility no., PDF; next due = done + 12 months (' + rows.tank_v.expires_on + ')');
  ok(rows.tank_i.interval_months === 24 && rows.tank_i.expires_on === addMonths(monthsAgo(12), 24) && rows.tank_p.expires_on === addMonths(monthsAgo(24), 60), 'per-trailer interval override (I every 24 months) and the 5-year P default work out the next due date');
  await go(A.p, '#/binder/' + tk, '#bd-sec-tank');
  const sts = {}; for (const k of ['tank_v', 'tank_k', 'tank_i', 'tank_p', 'tank_uc']) sts[k] = await st(A.p, k);
  ok(sts.tank_v === 'soon' && sts.tank_k === 'expired' && sts.tank_i === 'ok' && sts.tank_p === 'ok' && sts.tank_uc === 'missing', 'binder statuses: V due ≤ 30 days, K overdue, I + P on file, UC missing');
  ok(/Next due/.test(await A.p.textContent('.bd-row[data-item=tank_v]')) && /facility CT-1234/.test(await A.p.textContent('.bd-row[data-item=tank_v]')), 'tank rows show next due date and the facility number');

  // spec drives the defaults: TC338 has no K / I
  await A.p.selectOption('#bd-flags [name=tank_spec]', 'TC338'); await A.p.click('#bd-flags button'); await A.p.waitForFunction(() => document.querySelector('.bd-row[data-item=tank_k] .pill').dataset.st === 'na');
  ok(await st(A.p, 'tank_k') === 'na' && await st(A.p, 'tank_i') === 'ok', 'tank spec sets the defaults (TC 338: K not required; a set interval still applies)');
  await A.p.selectOption('#bd-flags [name=tank_spec]', 'TC406'); await A.p.click('#bd-flags button'); await A.p.waitForFunction(() => document.querySelector('.bd-row[data-item=tank_k] .pill').dataset.st === 'expired'); await synced(A.p);

  // ---------- driver: hoses, offline ----------
  const E = await mk(phone);
  await go(E.p, '', 'form[data-form=login]');
  await E.p.fill('form[data-form=login] [name=email]', 'dan@anarchy.test'); await E.p.fill('form[data-form=login] [name=password]', 'Driver123!'); await E.p.click('form[data-form=login] button');
  await E.p.waitForSelector('#todo'); await synced(E.p);
  await go(E.p, '#/binder/' + tk, '#bd-sec-hose'); await E.c.setOffline(true); await ctl('down');
  await E.p.click('#bd-hose-add'); await E.p.waitForSelector('#bd-item');
  ok(!(await E.p.$('#bd-item [name=interval_months]')) && /every year/.test(await E.p.textContent('main')), 'driver adds a hose: default yearly interval shown, only admins change it');
  await E.p.fill('#bd-item [name=doc_number]', 'H-1'); await E.p.fill('#bd-item [name=done_on]', monthsAgo(2));
  await E.p.setInputFiles('#bd-item input[data-bd-file]', path.join(__dirname, 'fixtures', 'defect-photo.jpg')); await E.p.waitForSelector('#bd-thumbs img.thumb');
  await shot(E.p, 'tk-02-driver-add-hose-offline-mobile');
  await save(E.p);
  await E.p.click('#bd-hose-add'); await E.p.waitForSelector('#bd-item'); await E.p.fill('#bd-item [name=doc_number]', 'H-2'); await E.p.fill('#bd-item [name=done_on]', monthsAgo(13)); await save(E.p);
  const hs = await E.p.evaluate(() => [...document.querySelectorAll('#bd-sec-hose .bd-row[data-item]')].map(r => r.querySelector('.bd-title').textContent + ':' + r.querySelector('.pill').dataset.st));
  ok(hs.join(',') === 'Hose H-1:ok,Hose H-2:expired', 'two hoses on one trailer, saved with no service: H-1 on file, H-2 overdue (' + hs.join(',') + ')');
  await shot(E.p, 'tk-03-driver-trailer-binder-tank-hoses-mobile');
  // Show inspector, offline: tank tests + hoses with due dates
  await go(E.p, '#/inspector?unit=' + u303, '.inspector');
  const ins = await E.p.evaluate(() => { const s = document.querySelector('.insp-unit[data-unit] + .insp-unit') || document.querySelectorAll('.insp-unit')[1]; return { txt: s.textContent, k: !!s.querySelector('.insp-doc[data-item=tank_k] .pill.p-red'), v: !!s.querySelector('.insp-doc[data-item=tank_v]') }; });
  ok(ins.v && ins.k && /Next due/.test(ins.txt) && /Tank spec TC406/.test(ins.txt) && /last tests/.test(ins.txt) && /Hose H-1/.test(ins.txt) && /facility CT-1234/.test(ins.txt), 'Show inspector (offline): tank spec, last tests marking, each test with next due (K flagged overdue), facility no., hoses');
  await shot(E.p, 'tk-04-show-inspector-tank-mobile');
  await E.c.setOffline(false); await ctl('up'); await syncNow(E.p);
  await until(E.p, () => true, null, 100);
  let hoses = []; for (let i = 0; i < 50; i++) { hoses = await q("select item_key, doc_number, done_on::text, expires_on::text, created_by, file_paths from binder_docs where unit_id=$1 and item_key like 'hose_%' and not deleted order by doc_number", [tk]); if (hoses.length === 2) break; await wait(200); }
  ok(hoses.length === 2 && hoses[0].doc_number === 'H-1' && hoses[0].created_by === dan && hoses[0].expires_on === addMonths(monthsAgo(2), 12) && hoses[0].file_paths.length === 1 && (await q('select count(*)::int n from storage.objects where name=$1', [hoses[0].file_paths[0]]))[0].n === 1, 'back online: both hose rows (one per hose) and the cert photo uploaded');
  // Things to do
  await go(E.p, '#/', '#todo');
  await E.p.evaluate(() => { const d = document.getElementById('more-todo'); if (d) d.open = true; });
  await E.p.waitForSelector('#todo-binder');
  const t = await E.p.evaluate(() => ({ cls: document.getElementById('todo-binder').className, txt: document.getElementById('todo-binder').textContent }));
  ok(/t-due/.test(t.cls) && /missing \/ overdue/.test(t.txt) && /due soon/.test(t.txt), 'driver Things to do: missing / overdue tank + hose items, and the due-soon count (' + t.txt + ')');

  // ---------- admin dashboard ----------
  await syncNow(A.p); await go(A.p, '#/', '#more-fleet');
  await A.p.click('#more-fleet > summary'); await A.p.waitForSelector('#tile-binder');
  ok(+(await A.p.textContent('#tile-binder b')) >= 1, 'admin dashboard: units-with-binder-gaps tile is at least 1');
  await go(A.p, '#/binder/' + tk, '#binder-summary');
  const card = await A.p.textContent('main');
  ok(/K — Leakage/.test(card) && /UC — Upper coupler/.test(card) && /Hose H-2/.test(card) && /V — External visual/.test(card), 'tank binder lists overdue K, missing UC, overdue hose H-2 and due-soon V');
  await shot(A.p, 'tk-05-admin-dashboard-tank-desktop');
  await go(A.p, '#/binders', '#binders-table');
  ok(await A.p.evaluate(() => /UC — Upper coupler area inspection/.test(document.body.textContent) && /ecfr\.gov/.test(document.body.innerHTML) && /180\.416/.test(document.body.innerHTML) && /Default every 5 years/.test(document.body.textContent)), 'requirement list includes V K I P UC and hoses with default intervals and sources');
  // admin removes a hose
  await go(A.p, '#/binder/' + tk + '/item/' + hoses[0].item_key, '#bd-item'); await A.p.click('[data-act=bd-item-delete]'); await A.p.waitForSelector('#binder-summary'); await synced(A.p);
  ok((await q("select count(*)::int n from binder_docs where unit_id=$1 and item_key like 'hose_%' and not deleted", [tk]))[0].n === 1, 'admin removes a hose (soft delete)');
  // a plain trailer is not affected
  await go(A.p, '#/binder/' + dump, '#binder-summary'); ok(!(await A.p.$('#bd-sec-tank')), 'other trailers stay without tank items');
  // RLS: driver can't remove a hose
  const rls = await E.p.evaluate(async ([u, key]) => { const r = await __fleet.client.from('binder_docs').update({ deleted: true }).eq('unit_id', u).eq('item_key', key).select(); return (r.data || []).length; }, [tk, hoses[1].item_key]);
  ok(rls === 0, "server refuses a driver deleting a hose record");
  await go(A.p, '#/binder/' + tk, '#bd-sec-tank'); await A.p.setViewportSize({ width: 390, height: 844 }); await shot(A.p, 'tk-06-admin-tank-trailer-binder-mobile');
  ok(await E.p.evaluate(() => __fleet.store.rejected().length === 0) && await A.p.evaluate(() => __fleet.store.rejected().length === 0), 'nothing rejected by the server');
  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log(`\nALL ${passed} TANK & HOSE BROWSER CHECKS PASSED`);
})().catch(e => { console.error(e); process.exit(1); });
