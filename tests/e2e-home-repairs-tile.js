// Sample screenshots + checks for the sixth Today tile: Repairs needed.
// Env: APP_PORT API_PORT PGPORT PGHOST SHOTS. Run against tests/fake-supabase.js on isolated ports.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
const PGHOST = process.env.PGHOST || '/tmp';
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
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const shot = async (p, name, full) => {
  const t0 = Date.now();
  while (Date.now() - t0 < 6000) {
    if (!(await p.evaluate(() => !!document.querySelector('.flash')))) break;
    await wait(200);
  }
  await p.evaluate(() => { document.querySelectorAll('.toast, .flash').forEach(t => t.remove()); });
  await wait(300);
  await p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full });
};

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const phone = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const mk = async (opts) => {
    const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {}));
    const p = await c.newPage();
    p.on('pageerror', e => errors.push(e.message));
    p.on('dialog', d => d.accept());
    return { c, p };
  };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross');
  await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test');
  await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Kyle Gross');
  await A.p.fill('form[data-form=user-new] [name=email]', 'kyle@anarchy.test');
  await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button');
  await A.p.waitForSelector('text=Account created for Kyle Gross'); await syncNow(A.p);
  const chad = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;
  const kyle = (await q("select id from profiles where email='kyle@anarchy.test'"))[0].id;

  // Empty state: Today tile says None, still opens the Repairs needed page.
  await go(A.p, '#/portal', '#more-today');
  await A.p.click('#more-today > summary');
  await A.p.waitForSelector('#tile-repairs');
  let empty = await A.p.evaluate(() => {
    const a = document.getElementById('tile-repairs');
    const today = [...document.querySelectorAll('#more-today .dash-more-grid a.stat, .dash-sec .dash-main a.stat')].map(t => t.id);
    return { href: a.getAttribute('href'), text: a.innerText.replace(/\s+/g, ' ').trim(), cls: a.className, today, ic: !!a.querySelector('.stat-ic, .ic') };
  });
  ok(empty.today.indexOf('go-inspector') >= 0 && empty.today.indexOf('tile-repairs') === empty.today.indexOf('go-inspector') + 1, 'Repairs needed stays next to Show inspector, under Today → More');
  ok(/\bNone\b/.test(empty.text) && /Repairs needed/.test(empty.text) && /Every unit is all good/.test(empty.text), 'with nothing open the tile shows None / Repairs needed / Every unit is all good');
  ok(empty.href === '#/repairs' && /s-ok/.test(empty.cls) && empty.ic, 'None tile is green, has the wrench icon, and links to #/repairs');

  const U = {};
  for (const [no, type, year, make, model] of [
    ['01', 'truck', 2015, 'Kenworth', 'T800'],
    ['06', 'truck', 2018, 'Peterbilt', '367'],
    ['07', 'truck', 2014, 'Kenworth', 'W900'],
    ['T-04', 'trailer', 2016, 'Doepker', 'Super B']
  ]) {
    U[no] = (await q("insert into units (unit_number, type, year, make, model, status) values ($1,$2,$3,$4,$5,'active') returning id", [no, type, year, make, model]))[0].id;
  }
  await db.query("insert into defects (unit_id, item_key, item_label, severity, note, status, reported_by, reported_by_name, reported_at) values ($1,'repair_sheet','Steer tire worn','major','Outer edge worn to cords','open',$2,'Kyle Gross',now())", [U['01'], kyle]);
  await db.query("insert into defects (unit_id, item_key, item_label, severity, note, status, reported_by, reported_by_name, reported_at) values ($1,'repair_sheet','Marker light out','minor','Left rear','open',$2,'Kyle Gross',now())", [U['06'], kyle]);
  await db.query("insert into driver_equipment (id, driver_id, truck_id, trailer_ids, selected_at) values ($1,$1,$2,'{}',now())", [kyle, U['01']]);
  await syncNow(A.p);

  // Admin (View as employee) home on a phone — this is how an admin sees the Today grid.
  const AP = await mk(phone);
  await go(AP.p, '', 'form[data-form=login]');
  await AP.p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test');
  await AP.p.fill('form[data-form=login] [name=password]', 'OwnerPass1!');
  await AP.p.click('form[data-form=login] button');
  await AP.p.waitForSelector('#tile-expired'); await synced(AP.p);
  // On a narrow phone the Admin/Employee switch lives in the menu, not the top bar.
  await AP.p.click('button.menu[data-act=menu]');
  await AP.p.click('#nav-view-as-employee');
  await AP.p.waitForSelector('#more-today');
  await AP.p.click('#more-today > summary');
  await AP.p.waitForSelector('#tile-repairs');
  const adminTile = await AP.p.evaluate(() => {
    const a = document.getElementById('tile-repairs');
    return { href: a.getAttribute('href'), text: a.innerText.replace(/\s+/g, ' ').trim(), cls: a.className, hi: document.querySelector('h1').innerText };
  });
  ok(/Hi Chad/.test(adminTile.hi), 'admin in Employee view is on the Today home');
  ok(/\b2\b/.test(adminTile.text) && /Repairs needed/.test(adminTile.text) && /2 units with open repairs/.test(adminTile.text) && /2 items/.test(adminTile.text) && /do not drive/.test(adminTile.text), 'admin tile counts 2 units / 2 items and flags do not drive: ' + adminTile.text);
  ok(adminTile.href === '#/repairs' && /s-expired/.test(adminTile.cls), 'two units (one DND) open the all-units Repairs needed page in red');
  await shot(AP.p, 'repairs-tile-admin-home');

  // Driver home on a phone. Same repair counts (defects are shared); equipment/pre-trip differ.
  const D = await mk(phone);
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', 'kyle@anarchy.test');
  await D.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await D.p.click('form[data-form=login] button');
  await D.p.waitForSelector('#more-today'); await synced(D.p);
  await D.p.click('#more-today > summary');
  await D.p.waitForSelector('#tile-repairs');
  const drvTile = await D.p.evaluate(() => {
    const a = document.getElementById('tile-repairs');
    const insp = document.getElementById('go-inspector');
    return {
      href: a.getAttribute('href'), text: a.innerText.replace(/\s+/g, ' ').trim(), cls: a.className,
      hi: document.querySelector('h1').innerText,
      insp: insp.innerText.replace(/\s+/g, ' ').trim(),
      nav: !!document.getElementById('nav-repairs')
    };
  });
  ok(/Hi Kyle/.test(drvTile.hi) && drvTile.nav, 'driver home shows the tile and the existing Repairs needed menu item');
  ok(drvTile.text === adminTile.text && drvTile.href === adminTile.href, 'driver sees the same repair counts and destination as the admin (shared unit defects)');
  ok(/Ready/.test(drvTile.insp) && /01/.test(drvTile.insp), 'driver Show inspector is Ready for the truck he picked, so the two Today views differ around the new tile');
  await shot(D.p, 'repairs-tile-driver-home');

  await D.p.tap('#tile-repairs');
  await D.p.waitForSelector('#repair-sheet');
  const landed = await D.p.evaluate(() => ({
    hash: location.hash,
    h1: (document.querySelector('h1') || {}).innerText || '',
    sheet: !!document.getElementById('repair-sheet'),
    eye: (document.querySelector('.eyebrow') || {}).innerText || ''
  }));
  console.log('LAND', JSON.stringify(landed));
  ok(/#\/repairs/.test(landed.hash) && /Repairs needed/.test(landed.h1) && landed.sheet, 'tapping the tile opens the existing Repairs needed page (' + landed.hash + ' / ' + landed.eye + ')');
  ok(await D.p.evaluate(ids => {
    const tiles = [...document.querySelectorAll('.rp-tile')];
    const t01 = document.getElementById('rp-' + ids.u01);
    const t06 = document.getElementById('rp-' + ids.u06);
    return tiles.length === 4 && /DO NOT DRIVE/.test(t01.innerText) && /1 open repair/.test(t06.innerText);
  }, { u01: U['01'], u06: U['06'] }), 'Repairs needed page lists the same open repairs the tile counted');
  await D.p.evaluate(() => window.scrollTo(0, 0));
  await shot(D.p, 'repairs-tile-page');
  await D.p.evaluate(() => { const el = document.querySelector('h2.dash-h, .rp-grp'); if (el) el.scrollIntoView({ block: 'start' }); });
  await shot(D.p, 'repairs-tile-page-units');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log('\nALL ' + passed + ' HOME REPAIRS TILE CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
