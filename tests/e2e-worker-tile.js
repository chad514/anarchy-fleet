// Sample test + screenshots for the admin "Workers" dashboard tile (safety-ticket gaps).
// Env: APP_PORT API_PORT PGPORT SHOTS. Run against tests/fake-supabase.js on isolated ports.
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
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const shot = async (p, name, full) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); await wait(300); await p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }); };

(async () => {
  const PGHOST = process.env.PGHOST || '/tmp';
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=array['TDG (Transportation of Dangerous Goods)','WHMIS 2015','H2S Alive','Standard First Aid & CPR','Common Safety Orientation (CSO)','Hours of Service (HOS)','Commercial Vehicles (Load Securement / Weights & Dimensions)']");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const phone = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  const people = [['Kyle Gross', 'kyle'], ['Bryce Eldridge', 'bryce'], ['Braden Fiesel', 'braden']];
  for (const [n, e] of people) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e + '@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await syncNow(A.p);
  }
  const id = {}; (await q('select id, full_name from profiles')).forEach(r => { id[r.full_name] = r.id; });
  const chad = id['Chad Gross'], kyle = id['Kyle Gross'], bryce = id['Bryce Eldridge'], braden = id['Braden Fiesel'];
  const REQ = ['TDG (Transportation of Dangerous Goods)', 'WHMIS 2015', 'H2S Alive', 'Standard First Aid & CPR', 'Common Safety Orientation (CSO)', 'Hours of Service (HOS)', 'Commercial Vehicles (Load Securement / Weights & Dimensions)'];
  const tix = [];
  const add = async (wid, type, exp, photos, files) => { const r = await q("insert into tickets (worker_id, ticket_type, issued_on, expires_on, photo_paths, file_paths) values ($1,$2,$3,$4,$5,$6) returning id", [wid, type, addDays(-300), exp, photos || [], files || []]); return r[0].id; };
  // Chad: everything on file with a picture or signed PDF
  for (const t of REQ) await add(chad, t, addDays(400), t.startsWith('Hours') || t.startsWith('Commercial') ? [] : ['tickets/x/' + t.slice(0, 3) + '.jpg'], t.startsWith('Hours') || t.startsWith('Commercial') ? ['wallet-cards/x/signed.pdf'] : []);
  // Kyle: all 7 on file but no pictures; HOS and Commercial Vehicles have signed PDFs
  for (const t of REQ) await add(kyle, t, addDays(500), [], t.startsWith('Hours') || t.startsWith('Commercial') ? ['wallet-cards/y/signed.pdf'] : []);
  // Bryce: 5 of 7 (no First Aid / CSO); pictures missing; one card unsigned
  const bt = {}; for (const t of REQ.filter(x => !x.startsWith('Standard') && !x.startsWith('Common'))) bt[t] = await add(bryce, t, addDays(t.startsWith('H2S') ? 20 : 600), ['tickets/z/' + t.slice(0, 3) + '.jpg'], []);
  await db.query("insert into wallet_cards (worker_id, ticket_id, title, status, employer_file_path) values ($1,$2,'Alberta Hours of Service','awaiting_driver','wallet-cards/z/e.pdf')", [bryce, bt['Hours of Service (HOS)']]);
  // Braden: only 4 tickets, WHMIS expired
  for (const t of ['TDG (Transportation of Dangerous Goods)', 'WHMIS 2015', 'Hours of Service (HOS)', 'Commercial Vehicles (Load Securement / Weights & Dimensions)']) await add(braden, t, t === 'WHMIS 2015' ? addDays(-30) : addDays(700), [], []);
  await syncNow(A.p);

  // ---------- admin dashboard tile ----------
  await go(A.p, '#/', '#tile-workers');
  const tile = await A.p.evaluate(() => { const a = document.getElementById('tile-workers'); return { href: a.getAttribute('href'), text: a.innerText.replace(/\s+/g, ' ').trim(), cls: a.className }; });
  console.log(tile);
  ok(/Workers/.test(tile.text) && /4/.test(tile.text) && /3 with missing or expired items/.test(tile.text), 'Workers tile shows 4 workers and 3 with missing / expired items (Chad is clean)');
  ok(tile.href === '#/workers?attention=1', 'tile goes to the filtered list when several workers have gaps');
  await shot(A.p, 'worker-tile-01-dashboard-desktop', true);
  await A.p.click('#tile-workers'); await A.p.waitForSelector('#workers-filter');
  ok(await A.p.evaluate(() => [...document.querySelectorAll('tr[data-worker]')].length) === 3 && !(await A.p.$('tr[data-worker="' + chad + '"]')), 'filtered Workers list shows the 3 workers with gaps, not Chad');
  ok(await A.p.evaluate(() => /without a picture/.test(document.querySelector('.ws-gaps').innerText)), 'each row says what is missing');
  await shot(A.p, 'worker-tile-02-list-desktop', true);
  // single-worker click-through
  await db.query("update tickets set deleted=true where worker_id in ($1,$2)", [bryce, braden]); await db.query("update wallet_cards set deleted=true where worker_id=$1", [bryce]);
  for (const t of REQ) { await add(bryce, t, addDays(600), ['tickets/z/' + t.slice(0, 3) + '.jpg'], []); await add(braden, t, addDays(600), ['tickets/w/' + t.slice(0, 3) + '.jpg'], []); }
  await db.query("update tickets set photo_paths='{}' where worker_id=$1 and ticket_type='H2S Alive'", [kyle]); await db.query("update tickets set photo_paths=array['tickets/k/a.jpg'], file_paths='{}' where worker_id=$1", [kyle]);
  await db.query("update tickets set deleted=true where worker_id=$1 and ticket_type like 'Standard%'", [kyle]);
  await syncNow(A.p); await go(A.p, '#/', '#tile-workers');
  const t2 = await A.p.evaluate(() => document.getElementById('tile-workers').getAttribute('href'));
  ok(t2 === '#/worker/' + kyle + '?focus=1', 'tile goes straight to the one worker with gaps (' + t2 + ')');
  await A.p.click('#tile-workers'); await A.p.waitForSelector('#worker-gaps');
  ok(await A.p.evaluate(() => /Ticket check/.test(document.getElementById('worker-gaps').innerText) && /First Aid/i.test(document.getElementById('required-tickets').innerText)), 'worker page opens with a ticket-check banner');
  await shot(A.p, 'worker-tile-03-one-worker-desktop');
  // all clear
  await db.query("insert into tickets (worker_id, ticket_type, issued_on, expires_on, photo_paths) values ($1,'Standard First Aid & CPR',$2,$3,array['tickets/k/fa.jpg'])", [kyle, addDays(-10), addDays(900)]);
  await syncNow(A.p); await go(A.p, '#/', '#tile-workers');
  ok(await A.p.evaluate(() => /all on file/.test(document.getElementById('tile-workers').innerText) && document.getElementById('tile-workers').getAttribute('href') === '#/workers'), 'all clear: green tile, links to the Workers list');
  await shot(A.p, 'worker-tile-04-all-clear-desktop');
  // restore gap data for the phone shot
  await db.query("update tickets set deleted=true where worker_id in ($1,$2)", [bryce, braden]);
  for (const t of REQ.slice(0, 5)) await add(bryce, t, addDays(600), [], []);
  for (const t of REQ.slice(0, 4)) await add(braden, t, t === REQ[1] ? addDays(-30) : addDays(700), [], []);
  await syncNow(A.p);

  // ---------- phone ----------
  const P = await mk(phone);
  await go(P.p, '', 'form[data-form=login]'); await P.p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test'); await P.p.fill('form[data-form=login] [name=password]', 'OwnerPass1!');
  await P.p.click('form[data-form=login] button'); await P.p.waitForSelector('#tile-workers'); await synced(P.p);
  await P.p.evaluate(() => document.getElementById('tile-workers').scrollIntoView({ block: 'center' })); await shot(P.p, 'worker-tile-05-dashboard-phone');
  await P.p.click('#tile-workers'); await P.p.waitForSelector('#workers-filter'); await shot(P.p, 'worker-tile-06-list-phone', true);

  // ---------- employee sees none of it ----------
  await db.query("update profiles set role='employee' where id=$1", [kyle]);
  const E = await mk(phone);
  await go(E.p, '', 'form[data-form=login]'); await E.p.fill('form[data-form=login] [name=email]', 'braden@anarchy.test'); await E.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await E.p.click('form[data-form=login] button'); await E.p.waitForSelector('.todo-tile'); await synced(E.p);
  ok(!(await E.p.$('#tile-workers')), 'employee dashboard has no Workers tile');
  await go(E.p, '#/workers'); await wait(800);
  ok(!(await E.p.$('#workers-filter')) && !(await E.p.$('tr[data-worker]')), 'employee cannot open the Workers list');
  await go(E.p, '#/worker/' + kyle + '?focus=1'); await wait(800);
  ok(!(await E.p.evaluate(() => /Kyle Gross/.test(document.body.innerText) && /Ticket check/.test(document.body.innerText))), "employee cannot open another worker's file");
  ok(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
  console.log('ALL OK', passed);
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
