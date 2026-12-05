// End-to-end browser test of the truck & trailer binder (js/binder.js) and the refreshed layout, against tests/fake-supabase.js.
// Run after e2e-safety.js:  NODE_PATH=/workspace/sync-tools/node_modules node tests/e2e-binder.js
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
const synced = p => until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 20000, 'synced');
const syncNow = async p => { await p.evaluate(() => __fleet.store.sync()); await synced(p); };
const shot = async (p, name) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); const v = p.viewportSize(); const h = await p.evaluate(() => document.documentElement.scrollHeight); await p.setViewportSize({ width: v.width, height: Math.min(h, 5000) }); await wait(250); await p.screenshot({ path: SHOTS + '/' + name + '.png' }); await p.setViewportSize(v); };
const phoneShot = async (p, name) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); await wait(250); await p.screenshot({ path: SHOTS + '/' + name + '.png' }); };
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const st = (p, key) => p.evaluate(k => { const r = document.querySelector('.bd-row[data-item="' + k + '"] .pill'); return r && r.dataset.st; }, key);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

  // ---------- admin ----------
  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dan@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dan Driver'); await syncNow(A.p);
  const dan = (await q("select id from profiles where email='dan@anarchy.test'"))[0].id;
  await db.query(`insert into units (unit_number,type,make,model,year,vin,plate,insurance_expiry,registration_expiry,cvip_expiry) values
    ('301','truck','Kenworth','W900',2020,'1XKWD49X0LJ301301','B30101',$1,$2,$3), ('T-401','trailer','Doepker','Super B',2019,'2DEGTSZ28K1040401','TR4010',$1,$4,$1), ('302','truck','Mack','Anthem',2022,'1M1AN4GY5NM302302','B30202',$1,$1,$1)`,
    [addDays(200), addDays(150), addDays(12), addDays(-4)]);
  const uid = {}; (await q("select id, unit_number from units")).forEach(r => { uid[r.unit_number] = r.id; }); const u301 = uid['301'], t401 = uid['T-401'], u302 = uid['302'];
  await db.query('insert into driver_equipment (id, driver_id, truck_id, trailer_ids) values ($1,$1,$2,array[$3]::uuid[])', [dan, u301, t401]);
  await db.query("insert into worker_records (id, worker_id, licence_number, licence_class, licence_expiry, medical_expiry) values ($1,$1,'555-1','1',$2,$3)", [dan, addDays(500), addDays(300)]);
  await syncNow(A.p);

  ok(await A.p.evaluate(() => !!document.querySelector('nav#nav a[href="#/binders"]') && getComputedStyle(document.querySelector('.tabbar')).display === 'none' && document.querySelectorAll('nav#nav svg.ic').length > 15), 'desktop: white sidebar with icons and a Binders link; no bottom tabs');
  await go(A.p, '#/units', 'table');
  ok(await A.p.evaluate(ids => ids.every(id => !!document.querySelector('a.bd-btn[data-binder="' + id + '"]')), [u301, t401, u302]), 'units list: a Binder button on every truck and trailer');
  await go(A.p, '#/unit/' + u301, '.actions'); ok(!!(await A.p.$('a.bd-btn[data-binder="' + u301 + '"]')), 'unit detail has a Binder button');
  await A.p.click('a.bd-btn[data-binder="' + u301 + '"]'); await A.p.waitForSelector('#binder-summary');
  ok(await st(A.p, 'registration') === 'ok' && await st(A.p, 'insurance') === 'ok' && await st(A.p, 'cvip') === 'soon', 'truck binder auto-status from the unit: registration + insurance on file, CVIP expiring ≤ 30 days');
  ok(await st(A.p, 'sfc') === 'missing' && await st(A.p, 'nsc13') === 'missing', 'Safety Fitness Certificate copy and NSC 13 schedule show Missing');
  ok(await st(A.p, 'tdg_doc') === 'na' && await st(A.p, 'tdg_cert') === 'na', 'TDG items are N/A when the unit does not haul dangerous goods');
  const REMOVED = ['irp', 'ifta', 'eld', 'blank_logs', 'usdot', 'mcs90', 'ucr', 'lease', 'oversize', 'trip_permit'];
  ok(await A.p.evaluate(keys => keys.every(k => !document.querySelector('.bd-row[data-item="' + k + '"]')), REMOVED), 'extra-provincial, US, lease and oversize requirements are not listed');
  ok(await st(A.p, 'trip_inspection') === 'today' && await st(A.p, 'bol') === 'trip', "today's trip inspection 'Not done today'; bill of lading is 'Each trip'");
  ok(await A.p.evaluate(() => /Required/.test(document.querySelector('.bd-row[data-item=sfc]').textContent) && /Alberta/.test(document.querySelector('.bd-row[data-item=sfc]').textContent)), 'items are tagged (Alberta / CVSA / US DOT …) and marked Required');

  // leftover unit flags (columns still exist) must not bring removed requirements back; the flags are gone from the form
  await db.query('update units set extra_provincial=true, crosses_us=true, leased=true, oversize=true where id=$1', [u301]);
  await syncNow(A.p);
  await go(A.p, '#/binder/' + u301, '#binder-summary');
  ok(await A.p.evaluate(keys => keys.every(k => !document.querySelector('.bd-row[data-item="' + k + '"]')), REMOVED)
    && !(await A.p.$('#bd-flags [name=extra_provincial]')) && !(await A.p.$('#bd-flags [name=crosses_us]'))
    && !(await A.p.$('#bd-flags [name=leased]')) && !(await A.p.$('#bd-flags [name=oversize]')),
    'even with leftover EP / US / lease / oversize flags on the unit, those requirements stay off the list and off the unit form');
  await db.query('update units set extra_provincial=null, crosses_us=null, leased=null, oversize=null where id=$1', [u301]);
  await syncNow(A.p);

  // hauls_dg still toggles Alberta TDG items
  await go(A.p, '#/binder/' + u301, '#bd-flags'); await A.p.selectOption('#bd-flags [name=hauls_dg]', 'yes'); await A.p.click('#bd-flags button'); await A.p.waitForSelector('text=The binder checklist now matches'); await synced(A.p);
  ok(await st(A.p, 'tdg_doc') === 'trip' && await st(A.p, 'tdg_cert') === 'missing', 'hauls dangerous goods: TDG shipping document is each-trip; TDG certificate is listed');
  await go(A.p, '#/binder/' + u301, '#bd-flags'); await A.p.selectOption('#bd-flags [name=hauls_dg]', ''); await A.p.click('#bd-flags button'); await A.p.waitForSelector('text=The binder checklist now matches'); await synced(A.p);
  ok(await st(A.p, 'tdg_doc') === 'na', 'clearing the DG flag makes TDG items N/A again');

  // admin files the SFC copy (PDF) with number + expiry
  await go(A.p, '#/binder/' + u301 + '/item/sfc', '#bd-item');
  await A.p.setInputFiles('#bd-item input[data-bd-file]', { name: 'sfc.pdf', mimeType: 'application/pdf', buffer: PDF }); await A.p.waitForSelector('#bd-thumbs .pdf-chip');
  await A.p.fill('#bd-item [name=doc_number]', 'AB123-4567'); await A.p.fill('#bd-item [name=expires_on]', addDays(400)); await A.p.check('#bd-item [name=in_vehicle]');
  await A.p.click('#bd-item button:not([type])'); await A.p.waitForSelector('#binder-summary'); await synced(A.p);
  const sfcRow = (await q("select * from binder_docs where unit_id=$1 and item_key='sfc'", [u301]))[0];
  ok(sfcRow && sfcRow.doc_number === 'AB123-4567' && sfcRow.in_vehicle && sfcRow.file_paths.length === 1 && sfcRow.file_paths[0].startsWith('binder/' + u301 + '/sfc-'), 'SFC copy saved: number, expiry, paper-copy flag, PDF path under binder/<unit>/');
  ok((await q("select count(*)::int n from storage.objects where bucket_id='safety-files' and name=$1", [sfcRow.file_paths[0]]))[0].n === 1, 'the PDF is in the private safety-files bucket');
  ok(await st(A.p, 'sfc') === 'ok', 'SFC now On file');
  // admin can still mark a remaining item N/A for one unit, then clear it
  await go(A.p, '#/binder/' + u301 + '/item/nsc13', '#bd-item'); await A.p.check('#bd-item [name=na]'); await A.p.click('#bd-item button:not([type])'); await A.p.waitForSelector('#binder-summary'); await synced(A.p);
  ok(await st(A.p, 'nsc13') === 'na', 'admin can mark an item N/A for one unit');
  await go(A.p, '#/binder/' + u301 + '/item/nsc13', '#bd-item'); await A.p.uncheck('#bd-item [name=na]'); await A.p.click('#bd-item button:not([type])'); await A.p.waitForSelector('#binder-summary'); await synced(A.p);
  ok(await st(A.p, 'nsc13') === 'missing', 'clearing the per-unit N/A toggle brings the item back as missing');
  await go(A.p, '#/binder/' + u301 + '/item/mcs90', 'main'); ok(!!(await A.p.$('#binder-summary')), 'a removed item cannot be opened by link');
  await go(A.p, '#/binders', '#bd-defaults');
  ok(await A.p.evaluate(() => !!document.querySelector('#bd-defaults [name=hauls_dg]') && !document.querySelector('#bd-defaults [name=crosses_us]') && !document.querySelector('#bd-defaults [name=show_optional]') && !/ELD info packet|Blank paper logs|MCS-90|IRP cab card|IFTA licence|USDOT number|UCR registration|Trip permit \(temporary|Lease \/ owner-operator|Oversize \/ overweight permit/.test(document.body.innerHTML)), 'company defaults keep Hauls dangerous goods; removed requirements are gone from the defaults form and the source list');
  // admin renews the CVIP from the binder -> unit expiry follows
  await go(A.p, '#/binder/' + u301 + '/item/cvip', '#bd-item'); await A.p.fill('#bd-item [name=expires_on]', addDays(365)); await A.p.click('#bd-item button:not([type])'); await A.p.waitForSelector('#binder-summary'); await synced(A.p);
  ok((await q('select cvip_expiry::text e from units where id=$1', [u301]))[0].e === addDays(365) && await st(A.p, 'cvip') === 'ok', "a newer CVIP expiry entered in the binder also updates the unit's CVIP expiry");
  await A.p.setViewportSize({ width: 390, height: 844 }); await go(A.p, '#/binder/' + u301, '#bd-flags'); await shot(A.p, 'bd-04-admin-truck-binder-mobile'); await A.p.setViewportSize({ width: 1280, height: 900 });

  // dashboard
  await go(A.p, '#/', '#tile-binder');
  const dash = await A.p.evaluate(() => ({ n: +document.querySelector('#tile-binder b').textContent, tile: document.getElementById('tile-binder').textContent, first: [...document.querySelectorAll('.dash-grid a.stat')].slice(0, 4).map(s => s.id) }));
  ok(dash.n === 3 && /301/.test(dash.tile) && /T-401/.test(dash.tile), 'admin dashboard: "Units with binder gaps" tile (3) lists 301 and T-401');
  ok(dash.first.join() === 'tile-expired,tile-w1,tile-w2,tile-missing', 'reminder tiles start with expired, ≤30, ≤60, missing dates');
  ok(await A.p.evaluate(() => document.getElementById('tile-binder').getAttribute('href') === '#/binders?gaps=1'), 'admin "Units with binder gaps" tile links to the short list of affected units');
  await A.p.setViewportSize({ width: 390, height: 844 });
  await A.p.evaluate(() => { const el = document.getElementById('tile-binder'); if (el) el.scrollIntoView({ block: 'center' }); });
  await phoneShot(A.p, 'binder-tile-admin-home');
  await A.p.click('#tile-binder'); await A.p.waitForSelector('#binders-table');
  ok(/gaps=1/.test(await A.p.evaluate(() => location.hash)) && await A.p.evaluate(() => document.querySelectorAll('#binders-table tbody tr[data-unit]').length === 3 && !document.querySelector('#bd-defaults') && document.querySelectorAll('#binders-table a[href*="focus=1"]').length >= 3 && !!document.getElementById('bd-all-binders')), 'admin tile opens a short list of just the units with gaps, each linking through to its binder');
  await phoneShot(A.p, 'binder-tile-admin-list');
  await A.p.setViewportSize({ width: 1280, height: 900 });
  await A.p.goto(APP + '#/'); await A.p.waitForSelector('#tile-binder');
  await shot(A.p, 'bd-05-admin-dashboard-binder-desktop');
  await go(A.p, '#/binders', '#binders-table'); await shot(A.p, 'bd-06-binders-and-requirements-desktop');
  ok(await A.p.evaluate(() => document.querySelectorAll('#binders-table tbody tr[data-unit]').length === 3 && document.querySelectorAll('#binders-table tr.unit-sec').length === 2 && /alberta\.ca|ecfr\.gov/.test(document.body.innerHTML)), 'Binders page lists every unit in Truck / Trailer sections and the requirement list with sources');

  // ---------- driver on a phone ----------
  const E = await mk(phone);
  await go(E.p, '', 'form[data-form=login]');
  await E.p.fill('form[data-form=login] [name=email]', 'dan@anarchy.test'); await E.p.fill('form[data-form=login] [name=password]', 'Driver123!'); await E.p.click('form[data-form=login] button');
  await E.p.waitForSelector('#todo'); await synced(E.p); await go(E.p, '#/', '#todo-binder');
  ok(await E.p.evaluate(() => getComputedStyle(document.querySelector('.tabbar')).display === 'flex' && !!document.querySelector('.tabbar a[href="#/wallet-cards"]') && !!document.querySelector('.tabbar a[href="#/pretrip?kind=pre_trip"]') && document.documentElement.scrollWidth <= innerWidth), 'phone: bottom tab bar (Home, Wallet, Pre-trip, Loads, Safety, Menu) and the page fits the screen');
  const tile = await E.p.evaluate(() => ({ cls: document.getElementById('todo-binder').className, n: document.querySelector('#todo-binder b').textContent }));
  ok(/t-due/.test(tile.cls) && tile.n === '2', 'driver "Things to do": binder papers missing / expired for the picked truck + trailer (' + tile.n + ')');
  ok(await E.p.evaluate(() => !!document.getElementById('todo-binder') && !!document.getElementById('tile-my-units')), 'driver Home: binder tile and My units tile');
  ok(await E.p.evaluate(() => document.getElementById('todo-binder').getAttribute('href') === '#/binders?gaps=1'), 'driver Binder papers tile (two affected units) opens the short list, not every binder');
  await E.p.locator('#todo-binder').scrollIntoViewIfNeeded();
  await phoneShot(E.p, 'binder-tile-employee-home');
  await E.p.click('#todo-binder'); await E.p.waitForSelector('#binders-table');
  ok(/gaps=1/.test(await E.p.evaluate(() => location.hash)) && await E.p.evaluate(([a, b, c]) => {
    const ids = [...document.querySelectorAll('#binders-table tr[data-unit]')].map(r => r.dataset.unit);
    return ids.length === 2 && ids.includes(a) && ids.includes(b) && !ids.includes(c) && !document.querySelector('#bd-defaults');
  }, [u301, t401, u302]), 'driver short list is only the picked units with missing / overdue papers');
  await phoneShot(E.p, 'binder-tile-employee-list');
  await E.p.locator('#binders-table a[href="#/binder/' + u301 + '?focus=1"]').first().click();
  await E.p.waitForSelector('#binder-summary');
  ok(/focus=1/.test(await E.p.evaluate(() => location.hash)) && await st(E.p, 'nsc13') === 'missing' && await E.p.evaluate(() => !!document.querySelector('.bd-row[data-item=nsc13].bd-focus') && !document.querySelector('.bd-row[data-item=registration].bd-focus')), 'tapping a unit in the short list opens that binder with the problem items highlighted');
  await E.p.locator('.bd-row[data-item=nsc13]').scrollIntoViewIfNeeded();
  await phoneShot(E.p, 'binder-tile-employee-binder');
  // one affected unit: the tile goes straight to that binder
  await db.query('update driver_equipment set trailer_ids=array[]::uuid[] where driver_id=$1', [dan]);
  await syncNow(E.p);
  await go(E.p, '#/', '#todo-binder');
  ok(await E.p.evaluate(h => document.getElementById('todo-binder').getAttribute('href') === h, '#/binder/' + u301 + '?focus=1'), 'when only one unit has gaps, the Binder papers tile goes straight to that unit\'s binder');
  await E.p.click('#todo-binder'); await E.p.waitForSelector('#binder-summary');
  ok(/focus=1/.test(await E.p.evaluate(() => location.hash)) && !!(await E.p.$('.bd-row.bd-focus')), 'single-unit tile opens that binder scrolled to / highlighting the problem items');
  await db.query('update driver_equipment set trailer_ids=array[$1]::uuid[] where driver_id=$2', [t401, dan]);
  await syncNow(E.p);
  await go(E.p, '#/units?mine=1', 'table');
  ok(await E.p.evaluate(ids => ids.every(id => !!document.querySelector('a.bd-btn[href="#/binder/' + id + '"], a[href="#/binder/' + id + '"]')), [u301, t401]), 'My units list has a Binder action for each picked unit');
  await go(E.p, '#/binder/' + u302, 'main'); ok(/Pick this unit/.test(await E.p.textContent('main')), "a driver can't open the binder of a unit they haven't picked");
  await go(E.p, '#/binder/' + u301, '#binder-summary');
  ok(await st(E.p, 'sfc') === 'ok' && !(await E.p.$('#bd-flags')) && await st(E.p, 'licence') === 'ok' && await st(E.p, 'medical') === 'ok', "driver sees the truck binder (SFC on file, own licence + medical from the safety file) but not the admin settings");
  await until(E.p, p => !!__fleet.store.files[p], sfcRow.file_paths[0], 10000, 'binder PDF cached on the phone');
  ok(true, 'opening the binder online saved its PDF on the phone for use with no service');
  await shot(E.p, 'bd-01-driver-truck-binder-mobile');
  // RLS: drivers cannot mark N/A or touch other units
  const rls = await E.p.evaluate(async ([u1, u2]) => {
    const c = __fleet.client;
    const a = await c.from('binder_docs').insert({ unit_id: u1, item_key: 'lease', na: true }); const b = await c.from('binder_docs').insert({ unit_id: u2, item_key: 'bol' });
    const f = await c.storage.from('safety-files').upload('binder/' + u2 + '/x.pdf', new Blob(['%PDF-1.4'], { type: 'application/pdf' }));
    return { a: !!a.error, b: !!b.error, f: !!f.error };
  }, [u301, u302]);
  ok(rls.a && rls.b && rls.f, 'server refuses: driver marking N/A, adding papers to an unpicked unit, or uploading to its folder');

  // driver adds today's bill of lading photo with no service
  await E.c.setOffline(true); await ctl('down');
  await go(E.p, '#/binder/' + u301 + '/item/bol', '#bd-item');
  ok(!(await E.p.$('#bd-item [name=na]')), 'drivers do not get the N/A box');
  await E.p.setInputFiles('#bd-item input[data-bd-file]', path.join(__dirname, 'fixtures', 'defect-photo.jpg')); await E.p.waitForSelector('#bd-thumbs img.thumb');
  await E.p.fill('#bd-item [name=doc_number]', 'BOL 88812'); await shot(E.p, 'bd-02-driver-add-bill-of-lading-offline-mobile');
  await E.p.click('#bd-item button:not([type])'); await E.p.waitForSelector('#binder-summary');
  const pend = await E.p.evaluate(() => ({ n: __fleet.store.pendingCount(), f: __fleet.store.pendingFiles() }));
  ok(pend.n === 2 && pend.f[0].startsWith('binder/' + u301 + '/bol-') && (await q("select count(*)::int n from binder_docs where item_key='bol'"))[0].n === 0, 'saved with no service: bill of lading photo + row waiting on the phone');
  // Show inspector, still offline
  await go(E.p, '#/inspector', '.inspector');
  await until(E.p, () => !!document.querySelector('.insp-unit a.file-ready[data-file-link]'), null, 8000, 'PDF opens offline');
  const insp = await E.p.evaluate(() => ({ units: document.querySelectorAll('.insp-unit').length, sfc: /AB123-4567/.test(document.querySelector('.insp-carrier').textContent), chrome: getComputedStyle(document.querySelector('.topbar')).display, img: !!document.querySelector('.insp-unit img.insp-photo') }));
  ok(insp.units === 2 && insp.sfc && insp.chrome === 'none' && insp.img, 'Show inspector works offline: truck + trailer, NSC number up top, PDF and photo open from the phone, no app chrome');
  await shot(E.p, 'bd-03-show-inspector-offline-mobile');
  await E.c.setOffline(false); await ctl('up'); await syncNow(E.p);
  const bol = (await q("select * from binder_docs where item_key='bol'"))[0];
  ok(bol && bol.created_by === dan && bol.doc_number === 'BOL 88812' && (await q("select count(*)::int n from storage.objects where name=$1", [bol.file_paths[0]]))[0].n === 1, 'back online: the bill of lading row and photo uploaded (created by the driver)');

  // both devices filling the same item merge into one row
  await syncNow(A.p); await go(A.p, '#/binder/' + u301 + '/item/bol', '#bd-item'); await A.p.fill('#bd-item [name=notes]', 'Checked by office'); await A.p.click('#bd-item button:not([type])'); await A.p.waitForSelector('#binder-summary'); await synced(A.p);
  const bols = await q("select notes, array_length(file_paths,1) n from binder_docs where item_key='bol' and unit_id=$1", [u301]);
  ok(bols.length === 1 && bols[0].notes === 'Checked by office' && bols[0].n === 1, 'admin and driver edit the same binder row (one row per unit + item)');
  // delete a binder entry: office only (the server refuses it for drivers, so drivers don't get the button); confirm names the entry
  await syncNow(E.p); await go(E.p, '#/binder/' + u301 + '/item/bol', '#bd-item');
  ok(!(await E.p.$('#bd-delete')), 'a driver does not get Delete on a binder entry (only the office can delete binder papers)');
  await syncNow(A.p); await go(A.p, '#/binder/' + u301 + '/item/bol', '#bd-item');
  ok(await A.p.evaluate(() => { const b = document.getElementById('bd-delete'); return !!b && b.classList.contains('danger') && b.textContent.trim() === 'Delete'; }), 'admin: binder entry form has a red Delete button');
  await A.p.evaluate(() => { window.__c = null; window.confirm = m => { window.__c = m; return false; }; });
  await A.p.click('#bd-delete'); await wait(400);
  ok(/Delete .*301/.test(await A.p.evaluate(() => window.__c)) && (await q("select count(*)::int n from binder_docs where item_key='bol' and unit_id=$1 and not deleted", [u301]))[0].n === 1 && !!(await A.p.$('#bd-item')), 'cancelling the Delete confirm (which names the entry) keeps the entry');
  await A.p.evaluate(() => { window.confirm = () => true; });
  await A.p.click('#bd-delete'); await A.p.waitForSelector('#binder-summary'); await synced(A.p);
  ok((await q("select count(*)::int n from binder_docs where item_key='bol' and unit_id=$1 and not deleted", [u301]))[0].n === 0 && (await q("select count(*)::int n from storage.objects where name=$1", [bol.file_paths[0]]))[0].n === 0, 'confirming Delete soft-deletes the binder entry and removes its file');
  // mobile menu still opens
  await go(E.p, '#/', '#todo'); await E.p.click('.topbar [data-act=menu]'); await E.p.waitForSelector('nav#nav.open');
  ok(await E.p.evaluate(() => getComputedStyle(document.getElementById('nav')).position === 'fixed' && !!document.querySelector('nav#nav a[href="#/binders"]')), 'phone menu opens as a drawer with My binders');

  // ---------- light duty group ----------
  const savana = '8fbb0c5a-35fd-4653-91ba-2ce5c74f478d', silv = 'c924ddd9-eedd-4651-bcd3-9a75cfc98bbc', k20 = '4579311d-560e-4f01-b8bf-092bbd1aa106';
  await db.query(`insert into units (id,unit_number,type,make,model,year,vin,plate,insurance_expiry,registration_expiry,cvip_expiry) values
    ($1,'2016 Savana','light','GMC','Savana',2016,'1GJZ27PFL5G1334499',null,$4,null,null),
    ($2,'2024 Silv 3500','light','Chevrolet','Silverado 3500',2024,'2GC4YUEY5R1102038',null,$4,null,null),
    ($3,'CKJ6257','light','Chevrolet','K20',1979,'CKL2491169963','CKJ6257',$4,$5,null)`,
    [savana, silv, k20, addDays(200), addDays(400)]);
  await syncNow(A.p);
  await go(A.p, '#/units', '.unit-sec');
  ok(await A.p.evaluate(() => {
    const secs = [...document.querySelectorAll('tr.unit-sec th')].map(th => th.textContent.trim());
    const lights = [...document.querySelectorAll('tr[data-type="light"] td:first-child')].map(td => td.textContent.trim());
    const trucks = [...document.querySelectorAll('tr[data-type="truck"] td:first-child')].map(td => td.textContent.trim());
    return secs.includes('Trucks') && secs.includes('Light duty') && secs.includes('Trailers')
      && lights.includes('2016 Savana') && lights.includes('2024 Silv 3500') && lights.includes('CKJ6257')
      && trucks.includes('301') && !lights.includes('301') && !!document.querySelector('tr[data-type="light"] b.nw');
  }), 'Units list shows a Light duty section with the three light units, separate from Trucks (unit names keep the no-wrap class)');
  await go(A.p, '#/', '#tile-units');
  ok(await A.p.evaluate(() => /light duty/.test(document.querySelector('#tile-units .tile-sub').textContent)), 'dashboard unit tile counts light duty separately');
  await go(A.p, '#/unit/' + savana + '/edit', 'form[data-form=unit]');
  ok(await A.p.evaluate(() => {
    const sel = document.querySelector('form[data-form=unit] [name=type]');
    const opts = [...sel.options].map(o => o.value + ':' + o.text);
    return sel.value === 'light' && opts.includes('light:Light duty') && opts.includes('truck:Truck / tractor') && opts.includes('trailer:Trailer');
  }), 'unit edit form has a Light duty group and it is selected for the Savana');
  await go(A.p, '#/binder/' + savana, '#binder-summary');
  const lightKeys = await A.p.evaluate(() => [...document.querySelectorAll('.bd-row')].map(r => r.dataset.item));
  ok(lightKeys.includes('registration') && lightKeys.includes('insurance') && !lightKeys.includes('cvip')
    && !lightKeys.includes('nsc13') && !lightKeys.includes('sfc')
    && /Light duty binder/.test(await A.p.evaluate(() => document.body.innerText)),
    'light duty binder has registration and insurance, and not CVIP, the NSC 13 schedule or SFC');
  await go(A.p, '#/binders', '#binders-table');
  ok(await A.p.evaluate(() => /Light duty/.test(document.querySelector('#binders-table').innerText)
    && document.querySelectorAll('#binders-table tr[data-type="light"]').length === 3), 'binders overview has a Light duty section for the three units');
  await go(A.p, '#/pretrip?kind=pre_trip&unit=' + savana, '#pt-form');
  ok(await A.p.evaluate(id => {
    const sel = document.querySelector('#pt-form [name=unit_id]');
    return sel && sel.value === id && [...sel.options].some(o => o.value === id);
  }, savana), 'pre-trip truck picker includes light duty units and pre-fills the Savana');
  await go(A.p, '#/unit/' + u302 + '/edit', 'form[data-form=unit]');
  await A.p.selectOption('form[data-form=unit] [name=type]', 'light');
  await A.p.click('form[data-form=unit] button');
  await A.p.waitForSelector('h1'); await synced(A.p);
  ok((await q('select type from units where id=$1', [u302]))[0].type === 'light', 'admin can change a unit group to Light duty');
  await go(A.p, '#/unit/' + u302 + '/edit', 'form[data-form=unit]');
  await A.p.selectOption('form[data-form=unit] [name=type]', 'truck');
  await A.p.click('form[data-form=unit] button');
  await A.p.waitForSelector('h1'); await synced(A.p);

  ok(await E.p.evaluate(() => __fleet.store.rejected().length === 0) && await A.p.evaluate(() => { const re = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/; for (let i = 0; i < 5000; i++) { if (!re.test(__fleet.binder.rowId(crypto.randomUUID(), 'k' + (i % 40)))) return false; } return __fleet.store.rejected().length === 0; }), 'binder row ids are always valid UUIDs; nothing rejected by the server');
  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log(`\nALL ${passed} BINDER BROWSER CHECKS PASSED`);
})().catch(e => { console.error(e); process.exit(1); });
