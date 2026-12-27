// Sample test + screenshots for "Repairs needed" (repair sheet + one tile per unit, closed with the existing repair form).
// Env: APP_PORT API_PORT PGPORT PGHOST SHOTS. Run against tests/fake-supabase.js on isolated ports.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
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
const shot = async (p, name, full) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); await wait(500); await p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }); };

(async () => {
  const PGHOST = process.env.PGHOST || '/tmp';
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const phone = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  for (const [n, e] of [['Kyle Gross', 'kyle']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e + '@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await syncNow(A.p);
  }
  const id = {}; (await q('select id, full_name from profiles')).forEach(r => { id[r.full_name] = r.id; });
  const kyle = id['Kyle Gross'];
  const U = {};
  for (const [no, type, year, make, model, status] of [['T-101', 'truck', 2021, 'Kenworth', 'T880', 'active'], ['T-102', 'truck', 2019, 'Peterbilt', '567', 'active'], ['T-103', 'truck', 2022, 'Kenworth', 'T680', 'active'],
    ['L-201', 'light', 2018, 'Chevrolet', 'Savana', 'active'], ['TR-301', 'trailer', 2020, 'Aspen', 'Tri-axle', 'active'], ['TR-302', 'trailer', 2017, 'Doepker', 'Super B', 'active'], ['S-900', 'truck', 2008, 'Mack', 'CH', 'sold']]) {
    U[no] = (await q("insert into units (unit_number, type, year, make, model, status) values ($1,$2,$3,$4,$5,$6) returning id", [no, type, year, make, model, status]))[0].id;
  }
  // a pre-trip defect that already exists on T-101 (minor) and a repaired one on T-103
  const insp = (await q("insert into inspections (kind, unit_id, driver_id, driver_name, items, result, certified) values ('pre_trip',$1,$2,'Kyle Gross','[]','minor',true) returning id", [U['T-101'], kyle]))[0].id;
  await db.query("insert into defects (inspection_id, unit_id, item_key, item_label, severity, note, status, reported_by) values ($1,$2,'lights','Lights and reflectors','minor','Left marker light out','open',$3)", [insp, U['T-101'], kyle]);
  await syncNow(A.p);

  // ---------- Maintenance page: the Repairs needed tile ----------
  await go(A.p, '#/?cat=maintenance', '#tile-repairs');
  let tile = await A.p.evaluate(() => { const a = document.getElementById('tile-repairs'); return { href: a.getAttribute('href'), text: a.innerText.replace(/\s+/g, ' ').trim() }; });
  console.log(tile);
  ok(/Repairs needed/.test(tile.text) && /\b1\b/.test(tile.text) && /1 unit with open repairs/.test(tile.text), 'Maintenance page has a Repairs needed tile counting 1 unit with open repairs (the pre-trip defect)');
  await shot(A.p, 'repairs-01-maintenance-desktop', true);
  await A.p.click('#tile-repairs'); await A.p.waitForSelector('#repair-sheet');
  ok(await A.p.evaluate(() => /Repairs needed/.test(document.querySelector('h1').innerText)), 'tile opens the Repairs needed page');

  // ---------- every unit has a tile ----------
  const tiles = await A.p.evaluate(() => [...document.querySelectorAll('.rp-tile')].map(t => ({ no: t.querySelector('b').innerText, cls: t.className, text: t.innerText.replace(/\s+/g, ' ') })));
  ok(tiles.length === 6 && !tiles.some(t => t.no === 'S-900'), 'one tile for every unit that is not sold (6): ' + tiles.map(t => t.no).join(', '));
  ok(tiles.filter(t => /rp-ok/.test(t.cls)).length === 5 && tiles.filter(t => /All good/.test(t.text)).length === 5, 'units with nothing wrong say "All good" in green');
  const t101 = tiles.find(t => t.no === 'T-101'); ok(/rp-warn/.test(t101.cls) && /1 open repair/.test(t101.text), 'T-101 shows 1 open repair from its pre-trip defect (amber)');
  ok(await A.p.evaluate(() => [...document.querySelectorAll('.rp-tile')].every(t => t.tagName === 'A' && /^#\/repairs\?unit=/.test(t.getAttribute('href')))), 'every tile is one whole link');

  // ---------- fill the repair sheet: 3 lines on T-102, one with a photo, one "do not drive" ----------
  await A.p.selectOption('#repair-sheet [name=unit_id]', U['T-102']);
  await A.p.fill('[name=desc_0]', 'Right rear outer tire worn to the cords');
  await A.p.selectOption('[name=sev_0]', 'major');
  await A.p.setInputFiles('[data-rs-photo="0"]', __dirname + '/fixtures/defect-photo.jpg'); await A.p.waitForSelector('#rsph-0 img.thumb');
  await A.p.fill('[name=desc_1]', 'Passenger mirror loose');
  await A.p.click('[data-act=rs-add-line]'); await A.p.fill('[name=desc_3]', 'Wipers streak');
  await shot(A.p, 'repairs-02-sheet-filled-desktop', true);
  await A.p.click('#rs-submit'); await A.p.waitForFunction(() => /3 repairs added to T-102/.test(document.body.innerText)); // (the tile now opens the unit panel directly, so #rp-unit is already on screen)
  ok(await A.p.evaluate(() => /3 repairs added to T-102/.test(document.body.innerText)), 'sheet saved: 3 repairs added to T-102');
  await synced(A.p);
  let rows = await q("select item_label, severity, status, inspection_id, item_key, photo_paths, reported_by from defects where unit_id=$1 order by item_label", [U['T-102']]);
  ok(rows.length === 3 && rows.every(r => r.inspection_id === null && r.status === 'open' && r.item_key === 'repair_sheet'), 'three open defects saved on T-102, no inspection needed');
  ok(rows.find(r => /tire/.test(r.item_label)).photo_paths.length === 1 && rows.find(r => /tire/.test(r.item_label)).severity === 'major', 'photo and priority kept on the tire line');
  ok((await q("select count(*)::int n from storage.objects where name like 'repairs/%'"))[0].n === 1, 'photo uploaded to the photos bucket');

  // ---------- tap the unit tile -> its open repairs ----------
  await go(A.p, '#/repairs', '.rp-tile');
  await A.p.click('#rp-' + U['T-102'], { position: { x: 6, y: 6 } });   // the corner of the tile still counts: the whole tile is the target
  await A.p.waitForSelector('#rp-unit');
  const items = await A.p.evaluate(() => [...document.querySelectorAll('#rp-unit a.rp-item')].map(a => ({ href: a.getAttribute('href'), text: a.innerText.replace(/\s+/g, ' ') })));
  ok(items.length === 3 && items.every(i => /^#\/defect\/[0-9a-f-]{36}\?from=repairs$/.test(i.href)), 'unit panel lists its 3 open repairs as selectable items');
  ok(items.some(i => /Do not drive/.test(i.text)) && await A.p.evaluate(() => /DO NOT DRIVE/.test(document.getElementById('rp-unit').innerText)), 'major line flags the unit DO NOT DRIVE');
  ok(await A.p.evaluate(id => /3 open repairs · DO NOT DRIVE/.test(document.getElementById('rp-' + id).innerText) && /rp-bad/.test(document.getElementById('rp-' + id).className), U['T-102']), 'T-102 tile is red with 3 open repairs');
  await shot(A.p, 'repairs-03-page-desktop', true);
  await shot(A.p, 'repairs-04-unit-open-desktop');

  // ---------- select one -> the existing repair form, then file it ----------
  await A.p.click('#rp-unit a.rp-item:has-text("Passenger mirror")'); await A.p.waitForSelector('form[data-form=defect-repair]');
  ok(await A.p.evaluate(() => /Passenger mirror loose/.test(document.body.innerText) && /T-102/.test(document.body.innerText)), 'existing repair form opens showing the unit and the description');
  await shot(A.p, 'repairs-05-repair-form-desktop');
  await A.p.fill('[name=repaired_at]', new Date().toISOString().slice(0, 10)); await A.p.fill('[name=repair_note]', 'Tightened mount and bracket'); await A.p.fill('[name=shop]', 'In-house'); await A.p.fill('[name=repair_cost]', '45.50');
  await A.p.click('form[data-form=defect-repair] button:has-text("Mark repaired")'); await A.p.waitForSelector('#rp-unit'); await synced(A.p);
  ok(/#\/repairs\?unit=/.test(A.p.url()), 'after filing, back on the unit’s repairs');
  const d1 = (await q("select status, log_id, repair_note from defects where item_label='Passenger mirror loose'"))[0];
  ok(d1.status === 'repaired' && d1.log_id && (await q("select work_done, unit_id from maintenance_logs where id=$1", [d1.log_id]))[0].unit_id === U['T-102'], 'repair filed as repaired and linked to a maintenance record on the unit');
  ok(await A.p.evaluate(() => document.querySelectorAll('#rp-unit a.rp-item').length === 2 && /2 open repairs/.test(document.querySelector('.rp-sel').innerText)), 'closed item dropped off the tile (2 left)');
  await shot(A.p, 'repairs-06-after-filed-desktop', true);
  // close the rest -> All good
  for (const label of ['Right rear outer tire', 'Wipers streak']) {
    await A.p.click('#rp-unit a.rp-item:has-text("' + label + '")'); await A.p.waitForSelector('form[data-form=defect-repair]');
    await A.p.fill('[name=repair_note]', 'Done'); await A.p.click('form[data-form=defect-repair] button:has-text("Mark repaired")'); await A.p.waitForSelector('#rp-unit'); await synced(A.p);
  }
  ok(await A.p.evaluate(id => /All good/.test(document.getElementById('rp-' + id).innerText) && /rp-ok/.test(document.getElementById('rp-' + id).className) && /nothing open/.test(document.getElementById('rp-unit').innerText), U['T-102']), 'T-102 is back to All good (green) when every repair is filed');
  await db.query("insert into defects (unit_id, item_key, item_label, severity, status, reported_by) values ($1,'repair_sheet','Back door latch sticks','minor','open',$2)", [U['T-102'], kyle]); await syncNow(A.p);

  // ---------- existing Defects page also shows sheet items; existing pre-trip defect closes through the same flow ----------
  await go(A.p, '#/inspections?defects=1', '#sheet-defects');
  ok(await A.p.evaluate(() => /Back door latch/.test(document.getElementById('sheet-defects').innerText) && !/Lights and reflectors/.test(document.getElementById('sheet-defects').innerText)), 'Defects page lists sheet items separately (pre-trip ones stay under their inspection)');
  await go(A.p, '#/repairs?unit=' + U['T-101'], '#rp-unit');
  await A.p.click('#rp-unit a.rp-item:has-text("Lights and reflectors")'); await A.p.waitForSelector('form[data-form=defect-repair]');
  await A.p.fill('[name=repair_note]', 'Replaced marker bulb'); await A.p.click('form[data-form=defect-repair] button:has-text("Mark repaired")'); await A.p.waitForSelector('#rp-unit'); await synced(A.p);
  ok(await A.p.evaluate(id => /All good/.test(document.getElementById('rp-' + id).innerText), U['T-101']), 'a pre-trip defect closes through the same flow and its tile turns All good');

  // ---------- phone ----------
  const P = await mk(phone);
  await go(P.p, '', 'form[data-form=login]'); await P.p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test'); await P.p.fill('form[data-form=login] [name=password]', 'OwnerPass1!');
  await P.p.click('form[data-form=login] button'); await P.p.waitForSelector('#tile-expired'); await synced(P.p);
  await go(P.p, '#/?cat=maintenance', '#tile-repairs'); await shot(P.p, 'repairs-01-maintenance-phone');
  await go(P.p, '#/repairs', '.rp-tile'); await shot(P.p, 'repairs-02-sheet-phone');
  await P.p.evaluate(() => document.querySelector('.rp-grid').scrollIntoView()); await shot(P.p, 'repairs-03-tiles-phone');
  await P.p.tap('#rp-' + U['T-102']); await P.p.waitForSelector('#rp-unit'); await wait(500);
  ok(await P.p.evaluate(() => document.getElementById('rp-unit').getBoundingClientRect().top < 300), 'phone: tapping a tile scrolls its repairs list into view');
  await shot(P.p, 'repairs-04-unit-open-phone');
  await P.p.tap('#rp-unit a.rp-item'); await P.p.waitForSelector('form[data-form=defect-repair]'); await shot(P.p, 'repairs-05-repair-form-phone', true);
  ok(await P.p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'phone: no sideways scrolling');

  // ---------- employee: can report and see, cannot close ----------
  const E = await mk(phone);
  await go(E.p, '', 'form[data-form=login]'); await E.p.fill('form[data-form=login] [name=email]', 'kyle@anarchy.test'); await E.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await E.p.click('form[data-form=login] button'); await E.p.waitForSelector('.todo-tile'); await synced(E.p);
  await go(E.p, '#/repairs', '#repair-sheet');
  ok(await E.p.evaluate(() => document.querySelectorAll('.rp-tile').length === 6), 'employee sees a tile for every unit');
  await E.p.selectOption('#repair-sheet [name=unit_id]', U['TR-301']); await E.p.fill('[name=desc_0]', 'Rear marker lights out');
  await E.p.click('#rs-submit'); await E.p.waitForSelector('#rp-unit'); await synced(E.p);
  const mine = (await q("select reported_by, status from defects where item_label='Rear marker lights out'"))[0];
  ok(mine && mine.reported_by === kyle && mine.status === 'open', 'employee’s repair-sheet line saved as open under their name');
  ok(await E.p.evaluate(() => document.querySelectorAll('#rp-unit a.rp-item').length === 1 && /Mark repaired/.test(document.getElementById('rp-unit').innerText)), 'employee sees the repair with a Mark repaired link');
  await shot(E.p, 'repairs-07-employee-phone');
  const did = (await q("select id from defects where item_label='Rear marker lights out'"))[0].id;
  await E.p.tap('#rp-unit a.rp-item'); await E.p.waitForSelector('form[data-form=defect-repair]');
  ok(await E.p.evaluate(() => !document.querySelector('[name=repair_cost]') && /What was done/.test(document.body.innerText)), 'employee gets the repair form without the cost field');
  await shot(E.p, 'repairs-08-employee-repair-form-phone', true);
  await E.p.fill('[name=repair_note]', 'Replaced both marker lamps'); await E.p.fill('[name=shop]', 'Yard');
  await E.p.click('form[data-form=defect-repair] button:has-text("Mark repaired")'); await E.p.waitForSelector('#rp-unit'); await synced(E.p);
  const dd = (await q("select status, repaired_by, repair_note, log_id, deleted from defects where id=$1", [did]))[0];
  ok(dd.status === 'repaired' && dd.repaired_by === kyle && dd.repair_note === 'Replaced both marker lamps' && !dd.deleted, 'employee filed the repair; the database records Kyle as who closed it');
  const lg = dd.log_id && (await q("select created_by, unit_id, work_done from maintenance_logs where id=$1", [dd.log_id]))[0];
  ok(lg && lg.created_by === kyle && lg.unit_id === U['TR-301'] && /Rear marker lights out/.test(lg.work_done), 'matching maintenance-history entry made under the employee');
  ok(await E.p.evaluate(id => /All good/.test(document.getElementById('rp-' + id).innerText) && /rp-ok/.test(document.getElementById('rp-' + id).className), U['TR-301']), 'employee’s tile goes green (All good)');
  ok(await E.p.evaluate(() => /by Kyle Gross/.test(document.getElementById('rp-unit').textContent)), 'the repairs page says who closed it');
  ok((await q("select count(*)::int n from defect_repair_costs where id=$1", [did]))[0].n === 0 && (await q("select count(*)::int n from maintenance_log_costs where id=$1", [dd.log_id]))[0].n === 0, 'employee saved no cost rows');
  // an employee still can't delete, reopen or edit a repair
  const hit = await E.p.evaluate(async id => {
    const c = __fleet.store.client, out = {};
    out.del = await c.from('defects').delete().eq('id', id).select();
    out.reopen = await c.from('defects').update({ status: 'open' }).eq('id', id).select();
    out.edit = await c.from('defects').update({ repair_note: 'changed' }).eq('id', id).select();
    return { del: (out.del.data || []).length, reopen: (out.reopen.data || []).length, edit: (out.edit.data || []).length };
  }, did);
  const after = (await q("select status, repair_note from defects where id=$1", [did]))[0];
  ok(hit.del === 0 && hit.reopen === 0 && hit.edit === 0 && after && after.status === 'repaired' && after.repair_note === 'Replaced both marker lamps', 'employee cannot delete, reopen or edit a filed repair');
  // an employee can't change a repair they did not close, or other fields of an open one
  const open2 = (await q("insert into defects (unit_id, item_key, item_label, severity, status, reported_by) values ($1,'repair_sheet','Cracked mirror glass','minor','open',$2) returning id", [U['TR-302'], kyle]))[0].id;
  await syncNow(E.p);
  const hit2 = await E.p.evaluate(async id => { const r = await __fleet.store.client.from('defects').update({ item_label: 'renamed', severity: 'major' }).eq('id', id).select(); return { n: (r.data || []).length, err: r.error && r.error.code }; }, open2);
  const o2 = (await q("select item_label, severity, status from defects where id=$1", [open2]))[0];
  ok(o2.item_label === 'Cracked mirror glass' && o2.severity === 'minor' && o2.status === 'open' && (hit2.n === 0 || hit2.err), 'employee cannot edit an open repair without closing it');
  ok(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
  console.log('ALL OK', passed);
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
