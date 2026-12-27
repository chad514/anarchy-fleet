// End-to-end test: background sync / remote changes / app updates must never wipe what the user is doing.
// (Bug: "when it updates or syncs it makes the screen go all the way to the top and lose your progress".)
// Run after the other suites:  NODE_PATH=/workspace/sync-tools/node_modules node tests/e2e-keep.js
const { chromium } = require('playwright-core');
const { Client } = require('pg');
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
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const shot = async (p, name) => { try { await p.screenshot({ path: SHOTS + '/' + name + '.png' }); } catch (e) { } };
// v72: the page frame is fixed and the content scrolls inside #page-scroll, so measure that (falls back to the window on older builds).
const sy = p => p.evaluate(() => { const ps = document.getElementById('page-scroll'); return Math.round(ps ? ps.scrollTop : window.scrollY); });
const mark = (p, sel) => p.evaluate(s => { const el = document.querySelector(s); el.__keepMark = 1; window.__pageMark = 1; }, sel);
const marked = (p, sel) => p.evaluate(s => { const el = document.querySelector(s); return !!(el && el.__keepMark); }, sel);
const near = (a, b, tol = 4) => Math.abs(a - b) <= tol;

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const remote = async (sql, args) => { await db.query(sql, args); };   // "another person / device" changes data on the server

  // ---------- setup: admin, driver, units ----------
  const A = await mk(phone);
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dan@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dan Driver'); await syncNow(A.p);
  const dan = (await q("select id from profiles where email='dan@anarchy.test'"))[0].id;
  const vals = []; for (let i = 1; i <= 14; i++) vals.push(`('U${String(i).padStart(2, '0')}','${i % 2 ? 'truck' : 'trailer'}','Kenworth','T880',2020,'B${i}',$1,$1,$1)`);
  await db.query(`insert into units (unit_number,type,make,model,year,plate,insurance_expiry,registration_expiry,cvip_expiry) values ('303','truck','Peterbilt','389',2021,'B30303',$1,$1,$1), ('T-501','trailer','Heil','Tanker',2018,'TR5010',$1,$1,$1), ${vals.join(',')}`, [addDays(300)]);
  const uid = {}; (await q('select id, unit_number from units')).forEach(r => { uid[r.unit_number] = r.id; });
  await db.query('insert into driver_equipment (id, driver_id, truck_id, trailer_ids) values ($1,$1,$2,array[$3]::uuid[])', [dan, uid['303'], uid['T-501']]);
  await syncNow(A.p);
  // make sure the service worker controls the admin page (needed to see an "update available")
  await A.p.evaluate(() => navigator.serviceWorker.ready); await A.p.reload(); await A.p.waitForSelector('#syncbar'); await synced(A.p);
  ok(await A.p.evaluate(() => !!navigator.serviceWorker.controller), 'service worker controls the page');

  // ---------- driver on a phone: sign-in download must not reset the screen ----------
  const D = await mk(phone);
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', 'dan@anarchy.test'); await D.p.fill('form[data-form=login] [name=password]', 'Driver123!'); await D.p.click('form[data-form=login] button');
  await D.p.waitForSelector('.big-actions'); await synced(D.p);
  await D.p.evaluate(() => navigator.serviceWorker.ready); await D.p.reload(); await D.p.waitForSelector('.big-actions'); await synced(D.p);

  // ---------- 1. pre-trip: fill part of it, scroll down, then sync + remote change + online/visibility + sw update ----------
  await go(D.p, '#/pretrip?kind=pre_trip', '#pt-form');
  await D.p.fill('#pt-form [name=odometer]', '123456'); await D.p.fill('#pt-form [name=location]', 'Nisku yard');
  const keys = await D.p.evaluate(() => [...document.querySelectorAll('#pt-form .pt-item')].map(e => e.dataset.key));
  for (const k of keys.slice(0, 6)) await D.p.click('#it-' + k + ' .seg-ok');
  await D.p.click('#it-' + keys[6] + ' .seg-minor'); await D.p.fill('#pt-form [name=note_' + keys[6] + ']', 'Left marker lamp out');
  await D.p.click('[data-act=all-ok]');            // programmatic ticks (no input event) must count as progress too
  await D.p.locator('#sig').scrollIntoViewIfNeeded(); const box = await (await D.p.$('#sig')).boundingBox();
  await D.p.mouse.move(box.x + 20, box.y + 90); await D.p.mouse.down(); for (let k = 1; k <= 10; k++) await D.p.mouse.move(box.x + 20 + k * 20, box.y + 90 - Math.sin(k / 2) * 35); await D.p.mouse.up();
  await D.p.evaluate(() => (function () { var ps = document.getElementById('page-scroll'); if (ps) ps.scrollTop = 1800; else window.scrollTo(0, 1800); })()); await wait(300);
  const y0 = await sy(D.p); ok(y0 > 1500, 'pre-trip scrolled down to y=' + y0);
  await mark(D.p, '#pt-form');
  const snapPT = () => D.p.evaluate(k => ({ odo: document.querySelector('[name=odometer]').value, loc: document.querySelector('[name=location]').value, note: document.querySelector('[name=note_' + k + ']').value,
    minor: document.querySelector('input[name=st_' + k + '][value=minor]').checked, answered: document.querySelectorAll('#pt-form .seg input:checked').length,
    sig: (() => { const c = document.getElementById('sig'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; })() }), keys[6]);
  const before = await snapPT();
  ok(before.odo === '123456' && before.minor && before.answered === keys.length && before.sig, 'pre-trip half done: odometer, location, ' + before.answered + ' answers (1 minor with note), signature');

  await remote("update units set odometer = 999999, make = 'Remote-change' where unit_number = '303'");
  await remote("insert into units (unit_number,type,make) values ('NEW-9','truck','Volvo')");
  await syncNow(D.p);
  ok(await D.p.evaluate(() => !!__fleet.store.list('units').find(u => u.unit_number === 'NEW-9')), 'remote change arrived on the phone (new unit NEW-9)');
  ok(await marked(D.p, '#pt-form'), 'sync with remote changes did NOT re-render the pre-trip (same form element)');
  ok(near(await sy(D.p), y0), 'scroll position kept after sync (' + (await sy(D.p)) + ' vs ' + y0 + ')');
  ok(JSON.stringify(await snapPT()) === JSON.stringify(before), 'every pre-trip answer, text, and the signature survived the sync');
  ok(await D.p.evaluate(() => !!document.getElementById('refresh-chip') && __fleet.pendingRefresh), '"New data — tap to refresh" chip shown instead of a refresh');
  await D.p.evaluate(() => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')); }); await wait(300); await synced(D.p);
  await remote("update units set plate = 'P-' || floor(random()*1000)::text where unit_number = 'U01'"); await syncNow(D.p);
  ok(await marked(D.p, '#pt-form') && near(await sy(D.p), y0), 'online / visibility syncs did not re-render or scroll either');

  // a new app version arrives while the form is dirty: no reload, no banner
  await ctl('swbump'); await D.p.evaluate(() => __fleet.swCheck());
  await until(D.p, () => __fleet.updateReady, null, 15000, 'update ready');
  await wait(3500);
  ok(await D.p.evaluate(() => window.__pageMark === 1 && !document.getElementById('update-banner')), 'app update found while filling the form: no reload and no banner yet');
  ok(await marked(D.p, '#pt-form') && near(await sy(D.p), y0) && JSON.stringify(await snapPT()) === JSON.stringify(before), 'form, scroll and answers intact after the update was found');
  await shot(D.p, 'keep-01-pretrip-chip-mobile');

  // caret / focus: a same-page re-render keeps the focused field and caret
  await D.p.focus('#pt-form [name=note_' + keys[6] + ']');
  await D.p.evaluate(k => { const t = document.querySelector('[name=note_' + k + ']'); t.setSelectionRange(5, 5); }, keys[6]);
  const yF = await sy(D.p);
  await D.p.evaluate(() => __fleet.render());
  const foc = await D.p.evaluate(k => { const a = document.activeElement; return { name: a && a.name, s: a && a.selectionStart, val: a && a.value }; }, keys[6]);
  ok(foc.name === 'note_' + keys[6] && foc.s === 5 && foc.val === 'Left marker lamp out', 'forced re-render keeps focus and caret in the field being typed in');
  ok(near(await sy(D.p), yF, 8), 'forced re-render keeps scroll (' + (await sy(D.p)) + ' vs ' + yF + ')');
  await D.p.evaluate(() => document.activeElement.blur());

  // tap the chip: fresh data, user's answers kept, same scroll
  await D.p.evaluate(() => (function () { var ps = document.getElementById('page-scroll'); if (ps) ps.scrollTop = 1800; else window.scrollTo(0, 1800); })()); await wait(200); const y1 = await sy(D.p);
  if (!(await D.p.$('#refresh-chip'))) { await remote("update units set plate = 'P2' where unit_number = 'U02'"); await syncNow(D.p); }
  await D.p.click('#refresh-chip');
  ok(!(await marked(D.p, '#pt-form')), 'tapping the chip refreshes the page');
  ok(await D.p.evaluate(() => [...document.querySelectorAll('[name=unit_id] option')].some(o => /NEW-9/.test(o.textContent))), '…with the new data (NEW-9 in the truck list)');
  await until(D.p, () => { const c = document.getElementById('sig'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; }, null, 3000, 'signature restored');
  ok(JSON.stringify(await snapPT()) === JSON.stringify(before), '…and every answer, note, odometer and the signature restored');
  ok(near(await sy(D.p), y1, 8), '…at the same scroll position (' + (await sy(D.p)) + ' vs ' + y1 + ')');
  ok(await D.p.evaluate(() => /answered/.test(document.getElementById('pt-progress').textContent) && document.getElementById('pt-progress').textContent.startsWith(document.querySelectorAll('#pt-form .pt-item').length + '/')), 'progress counter recomputed from the restored answers');

  // even a full reload keeps the draft (sessionStorage)
  await D.p.reload(); await D.p.waitForSelector('#pt-form');
  await until(D.p, () => { const c = document.getElementById('sig'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) return true; return false; }, null, 3000, 'signature restored after reload');
  ok(JSON.stringify(await snapPT()) === JSON.stringify(before) && !!(await D.p.$('.draft-note')), 'after a reload the half-done pre-trip comes back, with a "put back / Discard" note');
  await D.p.click('[data-act=draft-discard]');
  ok(await D.p.evaluate(() => document.querySelector('[name=odometer]').value !== '123456' && !document.querySelector('.draft-note')), '"Discard them" clears the draft');

  // ---------- 2. binder item form ----------
  await go(D.p, '#/binder/' + uid['303'] + '/item/registration', '#bd-item');
  await D.p.fill('#bd-item [name=doc_number]', 'REG-555'); await D.p.fill('#bd-item [name=notes]', 'Copy in glovebox, renew in March');
  await D.p.fill('#bd-item [name=expires_on]', addDays(400));
  await D.p.evaluate(() => (function () { var ps = document.getElementById('page-scroll'); if (ps) ps.scrollTop = ps.scrollHeight; else window.scrollTo(0, document.documentElement.scrollHeight); })()); await wait(200);
  const yb = await sy(D.p); ok(yb > 200, 'binder item form scrolled down (y=' + yb + ')');
  await mark(D.p, '#bd-item');
  await remote("update units set registration_expiry = $1 where unit_number = '303'", [addDays(10)]);
  await remote("insert into binder_docs (id, unit_id, item_key, doc_number, notes) values (gen_random_uuid(), $1, 'insurance', 'INS-1', 'remote')", [uid['303']]);
  await syncNow(D.p);
  ok(await marked(D.p, '#bd-item') && near(await sy(D.p), yb), 'binder item: sync with remote changes kept the form element and scroll');
  ok(await D.p.evaluate(d => document.querySelector('#bd-item [name=doc_number]').value === 'REG-555' && document.querySelector('#bd-item [name=expires_on]').value === d && /glovebox/.test(document.querySelector('#bd-item [name=notes]').value), addDays(400)), 'binder item inputs untouched (remote expiry did not overwrite the typed one)');
  await ctl('swbump'); await D.p.evaluate(() => __fleet.swCheck()); await wait(3500);
  ok(await D.p.evaluate(() => window.__pageMark === 1 && !document.getElementById('update-banner')), 'binder item: app update → no reload, no banner while editing');
  await D.p.click('#refresh-chip');
  ok(await D.p.evaluate(d => document.querySelector('#bd-item [name=doc_number]').value === 'REG-555' && document.querySelector('#bd-item [name=expires_on]').value === d, addDays(400)) && near(await sy(D.p), yb, 8), 'binder item: after "tap to refresh" the typed values and scroll are kept');
  await D.p.click('#bd-item button:not([type])'); await D.p.waitForSelector('#binder-summary'); await synced(D.p);
  const reg = (await q("select doc_number, notes from binder_docs where unit_id=$1 and item_key='registration'", [uid['303']]))[0];
  ok(reg && reg.doc_number === 'REG-555' && /glovebox/.test(reg.notes), 'binder item saved to the server with the typed values');
  await go(D.p, '#/binder/' + uid['303'] + '/item/registration', '#bd-item');
  ok(!(await D.p.$('.draft-note')), 'saved form leaves no draft behind');

  // ---------- 3. list page: background refresh keeps the scroll (this was the "jumps to top" bug) ----------
  await go(A.p, '#/units', 'main'); await synced(A.p);
  await A.p.evaluate(() => (function () { var ps = document.getElementById('page-scroll'); if (ps) ps.scrollTop = ps.scrollHeight; else window.scrollTo(0, document.documentElement.scrollHeight); })()); await wait(200);
  const yl = await sy(A.p); ok(yl > 300, 'admin units list scrolled down (y=' + yl + ')');
  await mark(A.p, 'main');
  await remote("insert into units (unit_number,type,make) values ('ZZ-NEW','trailer','Doepker')");
  await syncNow(A.p);
  await until(A.p, () => /ZZ-NEW/.test(document.querySelector('main').textContent), null, 5000, 'list refreshed');
  ok(!(await marked(A.p, 'main')), 'list page refreshed itself with the new unit (not editing anything)');
  ok(near(await sy(A.p), yl, 30), 'list page kept its scroll position after the background refresh (' + (await sy(A.p)) + ' vs ' + yl + ')');

  // ---------- 4. open edit panel (details) on a unit page survives ----------
  await go(A.p, '#/unit/' + uid['303'], 'main');
  const hasSched = await A.p.$('summary:has-text("Add schedule")');
  if (hasSched) {
    await A.p.click('summary:has-text("Add schedule")');
    const nm = await A.p.$('details[open] form [name=name]'); if (nm) await nm.fill('Grease 5th wheel');
    await A.p.evaluate(() => (function () { var ps = document.getElementById('page-scroll'); if (ps) ps.scrollTop = 400; else window.scrollTo(0, 400); })()); await wait(150); const yd = await sy(A.p);
    await mark(A.p, 'details[open]');
    await remote("update units set plate = 'P-777' where unit_number = '303'"); await syncNow(A.p);
    ok(await marked(A.p, 'details[open]') && near(await sy(A.p), yd) && (!nm || await A.p.evaluate(() => document.querySelector('details[open] form [name=name]').value === 'Grease 5th wheel')), 'open "Add schedule" panel stays open with its text after a sync');
    await A.p.click('#refresh-chip');
    ok(await A.p.evaluate(() => !!document.querySelector('details[open] form') && /P-777/.test(document.querySelector('main').textContent)), 'after "tap to refresh" the panel is still open and the new plate shows');
    ok(!nm || await A.p.evaluate(() => document.querySelector('details[open] form [name=name]').value === 'Grease 5th wheel'), '…and the typed schedule name is still there');
    await A.p.evaluate(() => { const d = document.querySelector('details[open]'); d.querySelector('form').reset(); d.open = false; sessionStorage.clear(); });
  }

  // ---------- 5. phone menu (drawer) open: no refresh under it ----------
  await go(A.p, '#/', 'main'); await synced(A.p);
  await A.p.click('.topbar .menu[data-act=menu]', { force: true }); ok(await A.p.evaluate(() => document.getElementById('nav').classList.contains('open')), 'phone menu open');
  await remote("update units set plate = 'P-888' where unit_number = '303'"); await syncNow(A.p);
  ok(await A.p.evaluate(() => document.getElementById('nav').classList.contains('open') && !!document.getElementById('refresh-chip')), 'menu stays open during a sync (refresh deferred to the chip)');
  await A.p.click('.topbar .menu[data-act=menu]', { force: true });

  // ---------- 6. update banner only when nothing is being edited; reload only on tap ----------
  await go(A.p, '#/units', 'main'); await A.p.evaluate(() => { window.__pageMark = 1; });
  await ctl('swbump'); await A.p.evaluate(() => __fleet.swCheck());
  await until(A.p, () => __fleet.updateReady && !!document.getElementById('update-banner'), null, 15000, 'update banner');
  await wait(1500);
  ok(await A.p.evaluate(() => window.__pageMark === 1), 'update banner shown on a list page and the app did NOT reload by itself');
  await shot(A.p, 'keep-02-update-banner-mobile');
  await Promise.all([A.p.waitForNavigation({ timeout: 15000 }), A.p.click('#update-banner [data-act=sw-reload]')]);
  await A.p.waitForSelector('main');
  ok(await A.p.evaluate(() => window.__pageMark === undefined && !!navigator.serviceWorker.controller), 'tapping "Tap to reload" activates the new version and reloads once');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log('\nALL ' + passed + ' CHECKS PASSED (keep screen / drafts)');
  await browser.close(); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
