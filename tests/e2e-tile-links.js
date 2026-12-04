// Tile click-through: a tile that shows a problem opens the exact deficient record (one problem) or the list filtered to
// the problem items with a "why you are here" line (several); an all-clear tile keeps its normal destination.
// Env: APP_PORT API_PORT PGPORT PGHOST SHOTS. Run against tests/fake-supabase.js on isolated ports.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT, SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') { const t = Date.now(); while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); } throw new Error('Timed out waiting for ' + what); }
const synced = p => until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 20000, 'synced');
const syncNow = async p => { await p.evaluate(() => __fleet.store.sync()); await synced(p); };
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const shot = async (p, name, full) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); await wait(300); await p.screenshot({ path: SHOTS + '/tile-links-' + name + '.png', fullPage: !!full }); };
const hrefOf = (p, id) => p.evaluate(i => document.getElementById(i).getAttribute('href'), id);
const hashOf = p => p.evaluate(() => location.hash);
const valOf = (p, id) => p.evaluate(i => (document.getElementById(i).querySelector('b') || {}).textContent.trim(), id);
const subOf = (p, id) => p.evaluate(i => document.getElementById(i).innerText.replace(/\s+/g, ' ').trim(), id);
const rows = (p, sel) => p.evaluate(s => document.querySelectorAll(s).length, sel);
// click a tile, wait for the page behind it, return where it landed
async function land(p, id, sel) { await p.click('#' + id); if (sel) await p.waitForSelector(sel); await wait(250); return hashOf(p); }
const back = async (p, hash, tile) => { await go(p, hash, '#' + tile); };

(async () => {
  const PGHOST = process.env.PGHOST || '/tmp';
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  const REQ = ['H2S Alive', 'WHMIS 2015'];
  await db.query("delete from storage.objects; truncate public.acknowledgements, public.documents, public.bulletins, public.incidents, public.corrective_actions, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'"); await db.query('update public.settings set required_tickets=$1', [REQ]);
  await db.query('alter table public.tickets disable trigger ticket_guard'); // test seeding only: lets the script insert already-verified tickets
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const phone = { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const login = async (who, email, pw, sel) => { await go(who.p, '', 'form[data-form=login]'); await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button'); await who.p.waitForSelector(sel); await synced(who.p); };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  for (const [n, e] of [['Dan Driver', 'dan'], ['Sam Hauler', 'sam']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e + '@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await syncNow(A.p);
  }
  const id = {}; (await q('select id, full_name from profiles')).forEach(r => { id[r.full_name] = r.id; });
  const chad = id['Chad Gross'], dan = id['Dan Driver'], sam = id['Sam Hauler'];

  // ---------------- data: every unit has something different wrong ----------------
  const far = addDays(300);
  const mkUnit = async (no, type, cols) => (await q("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry,driver_id) values ($1,$2,'Kenworth',2016,$3,$4,$5,$6) returning id",
    [no, type, cols.ins || far, cols.reg || far, cols.cvip === undefined ? far : cols.cvip, cols.driver || null]))[0].id;
  const u1 = await mkUnit('01', 'truck', { ins: addDays(-5), driver: dan });                 // insurance expired
  const u2 = await mkUnit('02', 'truck', { reg: addDays(10), driver: sam });                 // registration due in 10 days + oil change overdue + major defect
  const u3 = await mkUnit('03', 'truck', { cvip: null, ins: addDays(12), driver: dan });     // CVIP has no date, insurance due in 12 days, minor defect
  const sched = (await q("insert into maintenance_schedules (unit_id, name, interval_days, last_done_date) values ($1,'Oil change',90,$2) returning id", [u2, addDays(-200)]))[0].id;
  const insp = async (unit, drv, name, result) => (await q("insert into inspections (kind,unit_id,driver_id,driver_name,inspected_at,odometer,location,items,result,certified) values ('pre_trip',$1,$2,$3,now() - interval '30 days',1000,'Yard','{}',$4,true) returning id", [unit, drv, name, result]))[0].id;
  const i2 = await insp(u2, sam, 'Sam Hauler', 'major'), i3 = await insp(u3, dan, 'Dan Driver', 'minor');
  const defect = async (ins, unit, sev, label, who, name) => (await q("insert into defects (inspection_id,unit_id,item_key,item_label,severity,note,status,reported_by,reported_by_name,reported_at) values ($1,$2,'k',$3,$4,'note','open',$5,$6,now()) returning id", [ins, unit, label, sev, who, name]))[0].id;
  const d2 = await defect(i2, u2, 'major', 'Steer tire', sam, 'Sam Hauler'), d3 = await defect(i3, u3, 'minor', 'Mud flap', dan, 'Dan Driver');
  await db.query('insert into driver_equipment (id, driver_id, truck_id, trailer_ids) values ($1,$1,$2,array[]::uuid[]), ($3,$3,$4,array[]::uuid[])', [dan, u3, sam, u2]);
  // people: Chad has everything with pictures; Dan has no H2S; Sam has both
  const tk = async (w, type, name, photo) => (await q("insert into tickets (worker_id, ticket_type, issued_on, expires_on, photo_paths, verified, created_by, worker_name) values ($1,$2,$3,$4,$5,true,$1,$6) returning id", [w, type, addDays(-100), addDays(400), photo ? ['tickets/' + w + '/' + type.slice(0, 3) + '.jpg'] : [], name]))[0].id;
  for (const t of REQ) await tk(chad, t, 'Chad Gross', true);
  const danWhmis = await tk(dan, 'WHMIS 2015', 'Dan Driver', true);
  for (const t of REQ) await tk(sam, t, 'Sam Hauler', true);
  await db.query("update tickets set verified=false where worker_id=$1 and ticket_type='WHMIS 2015'", [sam]);
  await syncNow(A.p);

  // ================= ADMIN DASHBOARD =================
  await go(A.p, '#/', '#tile-expired');
  const ex = id => A.p.evaluate(i => ({ href: document.getElementById(i).getAttribute('href'), val: document.getElementById(i).querySelector('b').textContent.trim(), text: document.getElementById(i).innerText.replace(/\s+/g, ' ').trim() }), id);
  const T = {}; for (const t of ['tile-expired', 'tile-w1', 'tile-w2', 'tile-missing', 'tile-docs', 'tile-maint', 'tile-dnd', 'tile-defects', 'no-pretrip', 'tile-comp', 'tile-people', 'tile-workers', 'tile-mine']) T[t] = await ex(t);
  console.log(JSON.stringify(T, null, 1));
  await shot(A.p, '01-admin-dashboard-desktop', true);

  // Maintenance group: the Repairs needed tile (several units -> the Repairs needed page)
  await go(A.p, '#/?cat=maintenance', '#tile-repairs'); ok(await hrefOf(A.p, 'tile-repairs') === '#/repairs' && await rows(A.p, '#tile-why') === 1, 'Maintenance page: Repairs needed tile (2 units) opens Repairs needed, and the page has its "why" line');
  await shot(A.p, '01b-maintenance-group-desktop');
  await go(A.p, '#/', '#tile-expired');
  // --- reminder tiles ---
  ok(T['tile-expired'].val === '2' && T['tile-expired'].href === '#/?level=expired', 'Expired tile: 2 items on 2 units, links to the expired list (' + T['tile-expired'].href + ')');
  ok(await land(A.p, 'tile-expired', '#tile-why') === '#/?level=expired' && await rows(A.p, 'table tbody tr') === 2 && /2 items that are expired/.test(await A.p.innerText('#tile-why')), 'Expired list: only the 2 expired items, with a line saying why');
  await shot(A.p, '02-expired-list-desktop', true);
  ok(T['tile-w1'].val === '2' && T['tile-w1'].href === '#/?level=window1', 'Due ≤ 30 days tile: registration 02 and insurance 03 (2 units) -> filtered list');
  await back(A.p, '#/', 'tile-w1'); ok(await land(A.p, 'tile-w1', '#tile-why') === '#/?level=window1' && await rows(A.p, 'table tbody tr') === 2, 'Due ≤ 30 days list shows exactly those 2 items');
  ok(T['tile-missing'].val === '1' && T['tile-missing'].href === '#/unit/' + u3 + '?focus=d:CVIP', 'Missing dates tile: one item -> straight to unit 03 with the CVIP row marked (' + T['tile-missing'].href + ')');
  await back(A.p, '#/', 'tile-missing'); await land(A.p, 'tile-missing', 'tr.tile-hot');
  ok(await rows(A.p, 'tr.tile-hot') === 1 && /CVIP/.test(await A.p.innerText('tr.tile-hot')) && /Needs attention/.test(await A.p.innerText('#tile-why')), 'unit 03 opens with only its CVIP row highlighted and a "Needs attention" line');
  await shot(A.p, '03-unit-cvip-focus-desktop');
  ok(T['tile-maint'].val === '1' && T['tile-maint'].href === '#/unit/' + u2 + '?focus=m:' + sched, 'Maintenance due tile: one service -> straight to unit 02, Oil change row (' + T['tile-maint'].href + ')');
  await back(A.p, '#/', 'tile-maint'); await land(A.p, 'tile-maint', 'tr.tile-hot');
  ok(await A.p.evaluate(() => [...document.querySelectorAll('tr.tile-hot')].every(r => /Oil change/.test(r.innerText))) && await rows(A.p, 'tr.tile-hot') === 2, 'unit 02: Oil change highlighted in Due dates and in Maintenance schedules');
  await shot(A.p, '04-unit-oil-change-focus-desktop');
  // count fix: Insurance, reg & CVIP counts the missing-date item, and its list shows all of them
  ok(T['tile-docs'].val === '4' && /1 expired, 2 upcoming, 1 missing a date/.test(T['tile-docs'].text), 'Insurance, reg & CVIP tile counts expired, upcoming and missing-date items (4)');
  await back(A.p, '#/', 'tile-docs'); ok(await land(A.p, 'tile-docs', '#tile-why') === '#/?cat=document' && await rows(A.p, 'table tbody tr') === 4, 'its list shows the same 4 items (the missing-date one used to be left out)');
  // --- equipment tiles ---
  ok(T['tile-dnd'].val === '1' && T['tile-dnd'].href === '#/defect/' + d2 + '?from=repairs', 'Do not drive tile: one unit, one major defect -> straight to that repair (' + T['tile-dnd'].href + ')');
  await back(A.p, '#/', 'tile-dnd'); await land(A.p, 'tile-dnd', 'form[data-form=defect-repair]');
  ok(/Steer tire/.test(await A.p.innerText('main')), 'the defect repair form opens for the steer tire on 02');
  ok(T['tile-defects'].val === '2' && T['tile-defects'].href === '#/inspections?defects=1', 'Open defects tile: 2 defects on 2 units -> defects list');
  await back(A.p, '#/', 'tile-defects'); await land(A.p, 'tile-defects', '#open-defects-list');
  ok(await rows(A.p, '#open-defects-list tr[data-defect]') === 2 && /2 open defects/.test(await A.p.innerText('#tile-why')), 'defects list shows the 2 open defects (count and list agree)');
  await shot(A.p, '05-open-defects-desktop', true);
  ok(T['no-pretrip'].val === '2' && T['no-pretrip'].href === '#/inspections?pretrip=missing', 'No pre-trip tile: the 2 units drivers picked today have no pre-trip -> the missing list');
  await back(A.p, '#/', 'no-pretrip'); await land(A.p, 'no-pretrip', '#no-pretrip-list'); ok(await rows(A.p, '#no-pretrip-list a.chip') === 2, 'the missing list shows those 2 units');
  // --- safety tiles ---
  ok(T['tile-people'].val === '1' && !/All current/.test(T['tile-people'].text) && /1 expired or missing/.test(T['tile-people'].text), 'Tickets tile counts the missing H2S (was "All current") and says 1 expired or missing');
  ok(/to verify/.test(T['tile-people'].text), 'Tickets tile also says how many tickets are waiting to be verified');
  ok(T['tile-people'].href.indexOf('#/ticket/new?type=H2S%20Alive&worker=' + dan) === 0, 'Tickets tile: one missing ticket -> that worker\'s add-ticket form for H2S (' + T['tile-people'].href + ')');
  await back(A.p, '#/', 'tile-people'); await land(A.p, 'tile-people', 'form[data-form=sf-ticket]');
  ok(await A.p.evaluate(() => { const f = document.querySelector('form[data-form=sf-ticket]'); return /H2S/.test(f.querySelector('[name=ticket_type]').value) && /Dan Driver/.test(f.querySelector('[name=worker_id]').selectedOptions[0].textContent); }), 'the form opens for Dan Driver with H2S Alive already chosen');
  ok(T['tile-comp'].href === '#/worker/' + dan, 'Team compliance tile: only Dan is below 100% -> straight to Dan\'s file');
  ok(T['tile-workers'].href === '#/worker/' + dan + '?focus=1', 'Workers tile (already linked): Dan only');
  await shot(A.p, '06-ticket-form-desktop');

  // --- one -> many on the people tiles ---
  await db.query("update tickets set deleted=true where worker_id=$1 and ticket_type='H2S Alive'", [sam]); await syncNow(A.p);
  await go(A.p, '#/', '#tile-people');
  ok(await valOf(A.p, 'tile-people') === '2' && await hrefOf(A.p, 'tile-people') === '#/tickets?attn=1', 'two workers missing H2S: Tickets tile shows 2 and opens the filtered list');
  await land(A.p, 'tile-people', '#tickets-attention');
  ok(await rows(A.p, '#tickets-attention tbody tr') === 2 && /2 ticket/.test(await A.p.innerText('#tile-why')), 'the list has exactly the 2 missing items (Dan and Sam) with a line saying why');
  await shot(A.p, '07-tickets-attention-desktop', true);
  await go(A.p, '#/', '#tile-comp'); ok(await hrefOf(A.p, 'tile-comp') === '#/compliance?need=1', 'Team compliance tile: Dan and Sam below 100% -> filtered list');
  await land(A.p, 'tile-comp', '#compliance-table'); ok(await rows(A.p, '#compliance-table tr[data-worker]') === 2 && /2 of 3 workers/.test(await A.p.innerText('#tile-why')), 'compliance list shows only the 2 workers below 100%');
  // unverified-only
  await db.query("insert into tickets (worker_id, ticket_type, issued_on, expires_on, photo_paths, verified, created_by, worker_name) values ($1,'H2S Alive',$2,$3,array['x.jpg'],true,$1,'Sam Hauler'), ($4,'H2S Alive',$2,$3,array['y.jpg'],true,$4,'Dan Driver')", [sam, addDays(-10), addDays(400), dan]); await syncNow(A.p);
  await go(A.p, '#/', '#tile-people');
  const clear = await ex('tile-people'); ok(clear.val === '0' && /All current/.test(clear.text) && /1 to verify/.test(clear.text), 'all tickets in order: tile says All current and 1 to verify');
  ok(clear.href === '#/tickets?verified=0', 'with nothing missing, the tile opens the one ticket waiting to be verified');
  await land(A.p, 'tile-people', '#tile-why'); ok(await rows(A.p, 'tr[data-ticket]') === 1, 'unverified list shows exactly that ticket');
  await db.query("update tickets set verified=true"); await syncNow(A.p);
  await go(A.p, '#/', '#tile-people'); ok(await hrefOf(A.p, 'tile-people') === '#/compliance', 'all clear and nothing to verify: normal destination (#/compliance)');
  ok(await hrefOf(A.p, 'tile-comp') === '#/compliance', 'Team compliance all clear: normal destination');

  // --- incidents / actions ---
  const inc1 = (await q("insert into incidents (occurred_at, description, status, incident_type, reported_by) values (now(), 'Near miss at the yard', 'reported', 'near_miss', $1) returning id", [dan]))[0].id;
  const ca1 = (await q("insert into corrective_actions (title, owner_id, status, due_date) values ('Fix yard lighting', $1, 'open', $2) returning id", [dan, addDays(-3)]))[0].id;
  await syncNow(A.p); await go(A.p, '#/', '#tile-incidents');
  ok(await hrefOf(A.p, 'tile-incidents') === '#/incident/' + inc1 && await hrefOf(A.p, 'tile-actions') === '#/action/' + ca1, 'one open incident and one open action: both tiles open the record itself');
  await db.query("insert into incidents (occurred_at, description, status, incident_type, reported_by) values (now(), 'Spill', 'investigating', 'spill', $1)", [sam]);
  await db.query("insert into corrective_actions (title, owner_id, status, due_date) values ('Replace spill kit', $1, 'open', $2)", [sam, addDays(20)]);
  await syncNow(A.p); await go(A.p, '#/', '#tile-incidents');
  ok(await hrefOf(A.p, 'tile-incidents') === '#/incidents?status=open' && await hrefOf(A.p, 'tile-actions') === '#/actions?status=open', 'two of each: incidents and actions open their filtered lists');
  await land(A.p, 'tile-actions', '#tile-why'); ok(/2 corrective actions open, 1 overdue/.test(await A.p.innerText('#tile-why')), 'actions list line: 2 open, 1 overdue');
  await go(A.p, '#/', '#tile-incidents'); await land(A.p, 'tile-incidents', '#tile-why'); ok(await rows(A.p, 'tr[data-incident]') === 2, 'incidents list shows the 2 open incidents');

  // --- admin's own to-do tile ---
  const pol = (await q("insert into documents (category,title,published,requires_signoff,audience,assigned_to,created_by) values ('policy','Yard safety policy',true,true,'all','{}',$1) returning id", [chad]))[0].id;
  await syncNow(A.p); await go(A.p, '#/', '#tile-mine');
  ok(await hrefOf(A.p, 'tile-mine') === '#/doc/' + pol, 'Things for you to do: one thing waiting (a policy to sign) -> straight to it');
  await db.query("insert into bulletins (title, body, published, published_at, requires_ack, audience, assigned_to, created_by) values ('Road closure', 'x', true, now(), true, 'all', '{}', $1)", [chad]); await syncNow(A.p);
  await go(A.p, '#/', '#tile-mine'); ok(await hrefOf(A.p, 'tile-mine') === '#/portal', 'two kinds of thing waiting: tile opens the to-do home');
  await db.query("update documents set deleted=true; update bulletins set deleted=true"); await syncNow(A.p);

  // ---- one-problem phase on the unit tiles ----
  await db.query("update units set insurance_expiry=$1 where id=$2", [far, u1]); await db.query("update defects set status='repaired', repaired_at=current_date where id=$1", [d3]); await syncNow(A.p);
  await go(A.p, '#/', '#tile-expired');
  ok(await hrefOf(A.p, 'tile-expired') === '#/unit/' + u2 + '?focus=m:' + sched, 'Expired tile with only the oil change left: straight to unit 02, Oil change row');
  ok(await hrefOf(A.p, 'tile-defects') === '#/defect/' + d2 + '?from=repairs', 'Open defects tile with one defect left: straight to that repair');
  await go(A.p, '#/?cat=maintenance', '#tile-repairs'); ok(await hrefOf(A.p, 'tile-repairs') === '#/repairs?unit=' + u2, 'Repairs needed tile (Maintenance) with one unit left: opens that unit\'s repairs');
  await land(A.p, 'tile-repairs', '#rp-unit'); ok(/02/.test(await A.p.innerText('#rp-unit')) && /Steer tire/.test(await A.p.innerText('#rp-unit')), 'unit 02\'s repairs panel opens with the steer tire listed');
  await shot(A.p, '17-repairs-unit-desktop');
  await db.query("insert into inspections (kind,unit_id,driver_id,driver_name,inspected_at,odometer,location,items,result,certified) values ('pre_trip',$1,$2,'Sam Hauler',now(),1000,'Yard','{}','ok',true)", [u2, sam]); await syncNow(A.p);
  await go(A.p, '#/', '#no-pretrip'); ok(await hrefOf(A.p, 'no-pretrip') === '#/unit/' + u3, 'No pre-trip tile with one unit left (03): straight to that unit');
  await db.query("update units set insurance_expiry=$1 where id=$2", [addDays(-5), u1]); await db.query("update defects set status='open', repaired_at=null where id=$1", [d3]); await syncNow(A.p);

  // ================= PHONE (admin) =================
  const P = await mk(phone);
  await login(P, 'owner@anarchy.test', 'OwnerPass1!', '#tile-expired');
  await shot(P.p, '08-admin-dashboard-phone', true);
  await P.p.click('#tile-expired'); await P.p.waitForSelector('#tile-why'); await shot(P.p, '09-expired-list-phone', true);
  await go(P.p, '#/', '#tile-maint'); await P.p.click('#tile-maint'); await P.p.waitForSelector('tr.tile-hot'); await P.p.evaluate(() => window.scrollTo(0, 0)); await shot(P.p, '10-unit-oil-change-phone');

  // ================= EMPLOYEE HOME =================
  await db.query("insert into documents (category,title,published,requires_signoff,audience,assigned_to,created_by) values ('policy','Yard safety policy',true,true,'all','{}',$1)", [chad]);
  await db.query("insert into bulletins (title, body, published, published_at, requires_ack, audience, assigned_to, created_by) values ('Road closure', 'x', true, now(), true, 'all', '{}', $1)", [chad]);
  await db.query("insert into wallet_cards (worker_id, ticket_id, title, status, employer_file_path) values ($1,$2,'WHMIS card','awaiting_driver','wallet-cards/x/e.pdf')", [dan, danWhmis]);
  await db.query("delete from tickets where worker_id=$1 and ticket_type='H2S Alive'", [dan]);
  await syncNow(A.p);
  const D = await mk(phone);
  await login(D, 'dan@anarchy.test', 'Driver123!', '#tile-pretrip'); await syncNow(D.p);
  await wait(500);
  const E = {}; for (const t of ['tile-pretrip', 'todo-docs', 'todo-bulletins', 'todo-tickets', 'todo-wallet', 'tile-my-units', 'tile-expiries', 'tile-defects', 'tile-dnd']) E[t] = { href: await hrefOf(D.p, t), text: await subOf(D.p, t) };
  console.log(JSON.stringify(E, null, 1));
  await D.p.evaluate(() => document.getElementById('todo').scrollIntoView()); await shot(D.p, '11-employee-home-phone');
  ok(E['tile-pretrip'].href === '#/pretrip?kind=pre_trip&unit=' + u3, 'Pre-trip not done: tile opens the pre-trip for the unit Dan picked (03)');
  ok(E['todo-docs'].href.indexOf('#/doc/') === 0 && E['todo-bulletins'].href.indexOf('#/bulletin/') === 0 && E['todo-wallet'].href.indexOf('#/wallet-cards/') === 0, 'one policy / one bulletin / one wallet card waiting: each tile opens that item');
  ok(/H2S/.test(E['todo-tickets'].text) && /missing/.test(E['todo-tickets'].text) && E['todo-tickets'].href.indexOf('#/ticket/new?type=H2S%20Alive') === 0, 'Tickets tile: names the missing H2S and opens the add-ticket form for it (' + E['todo-tickets'].href + ')');
  await land(D.p, 'todo-tickets', 'form[data-form=sf-ticket]'); ok(await D.p.evaluate(() => /H2S/.test(document.querySelector('[name=ticket_type]').value)), 'Dan\'s add-ticket form opens with H2S Alive chosen');
  await shot(D.p, '12-employee-missing-ticket-phone');
  // many
  await db.query("update settings set required_tickets=$1", [REQ.concat(['Standard First Aid & CPR'])]); await db.query("insert into documents (category,title,published,requires_signoff,audience,assigned_to,created_by) values ('procedure','Spill response',true,true,'all','{}',$1)", [chad]);
  await db.query("insert into bulletins (title, body, published, published_at, requires_ack, audience, assigned_to, created_by) values ('Holiday hours', 'x', true, now(), true, 'all', '{}', $1)", [chad]); await syncNow(A.p); await syncNow(D.p);
  await go(D.p, '#/', '#todo-tickets');
  ok(await hrefOf(D.p, 'todo-tickets') === '#/tickets?mine=1&need=1' && await valOf(D.p, 'todo-tickets') === '2', 'two required tickets missing: tile shows 2 and opens "my tickets" filtered to those');
  await land(D.p, 'todo-tickets', '#tile-why');
  ok(await rows(D.p, '#required-tickets a[data-req-type]') === 2 && await rows(D.p, '#tile-why a') >= 3, 'only the 2 deficient required-ticket tiles are shown, each linked from the line above');
  await shot(D.p, '13-employee-tickets-needed-phone');
  await go(D.p, '#/', '#todo-docs'); ok(await hrefOf(D.p, 'todo-docs') === '#/library?need=1', 'two documents to sign: tile opens the to-sign list');
  await land(D.p, 'todo-docs', '#tile-why'); ok(await rows(D.p, 'a.doc-row') === 2, 'to-sign list shows just the 2 documents (a policy and a procedure)');
  await go(D.p, '#/', '#todo-bulletins'); ok(await hrefOf(D.p, 'todo-bulletins') === '#/bulletins?need=1', 'two bulletins: filtered list');
  await land(D.p, 'todo-bulletins', '#tile-why'); ok(await rows(D.p, 'a.doc-row.needs') === 2 && await rows(D.p, 'a.doc-row') === 2, 'bulletin list shows only those needing acknowledgement');
  // equipment tiles
  await go(D.p, '#/', '#tile-my-units');
  const E2 = {}; for (const t of ['tile-my-units', 'tile-expiries', 'tile-defects', 'tile-dnd']) E2[t] = { href: await hrefOf(D.p, t), val: await valOf(D.p, t) };
  console.log(JSON.stringify(E2));
  ok(E2['tile-expiries'].val === '2' && E2['tile-expiries'].href === '#/dashboard?cat=document&level=expired,window1&mine=1', 'Expiries on my units: 2 on Dan\'s two units -> filtered list of his');
  await land(D.p, 'tile-expiries', '#tile-why');
  ok(await rows(D.p, 'table tbody tr') === 2 && /on your units/.test(await D.p.innerText('#tile-why')) && !/\b02\b/.test(await D.p.innerText('table')), 'the list has only Dan\'s 2 items (01 and 03), not Sam\'s unit');
  await shot(D.p, '14-employee-expiries-phone');
  ok(E2['tile-my-units'].href === '#/units?mine=1&attn=1', 'My units: two units with warnings -> my units filtered to those');
  await go(D.p, '#/', '#tile-my-units'); await land(D.p, 'tile-my-units', '#tile-why'); ok(await rows(D.p, 'table tbody tr[data-type]') === 2, 'my-units list shows the 2 units that need attention');
  ok(E2['tile-defects'].href === '#/repairs?unit=' + u3, 'Open defects (one unit, 03): opens that unit\'s repairs');
  await go(D.p, '#/unit/' + u1); await D.p.waitForSelector('h1'); // a second defect on 01 -> list
  await db.query("insert into defects (inspection_id,unit_id,item_key,item_label,severity,note,status,reported_by,reported_by_name,reported_at) values ($1,$2,'k','Brake hose','major','n','open',$3,'Dan Driver',now())", [i3, u1, dan]); await syncNow(A.p); await syncNow(D.p);
  await go(D.p, '#/', '#tile-defects');
  ok(await hrefOf(D.p, 'tile-defects') === '#/inspections?defects=1&mine=1' && await hrefOf(D.p, 'tile-dnd') === '#/repairs?unit=' + u1, 'defects on two of Dan\'s units: defects tile opens the filtered list; Do not drive (unit 01 only) opens that unit');
  await land(D.p, 'tile-defects', '#open-defects-list'); ok(await rows(D.p, '#open-defects-list tr[data-defect]') === 2 && !/Steer tire/.test(await D.p.innerText('#open-defects-list')), 'Dan sees only the defects on his own units (not Sam\'s steer tire)');
  await D.p.evaluate(() => window.scrollTo(0, 0)); await shot(D.p, '15-employee-defects-phone');
  // single unit expiry -> straight to the unit row
  await db.query("update units set driver_id=$1 where id=$2", [sam, u1]); await db.query("update driver_equipment set truck_id=$1 where id=$2", [u3, dan]); await syncNow(A.p); await syncNow(D.p);
  await go(D.p, '#/', '#tile-expiries'); ok(await hrefOf(D.p, 'tile-expiries') === '#/unit/' + u3 + '?focus=d:Insurance', 'Expiries on my units with one left: straight to unit 03, Insurance row');
  await land(D.p, 'tile-expiries', 'tr.tile-hot'); ok(await rows(D.p, 'tr.tile-hot') === 1, 'unit 03 opens with the Insurance row highlighted');
  await shot(D.p, '16-employee-unit-insurance-phone');
  // privacy: nothing else reaches Dan's phone; the focus links are just links
  const leak = await D.p.evaluate(() => ({ profiles: __fleet.store.list('profiles').map(p => p.email), tickets: __fleet.store.list('tickets').map(t => t.worker_id) }));
  ok(leak.profiles.length === 1 && leak.profiles[0] === 'dan@anarchy.test' && leak.tickets.every(w => w === dan), 'Dan\'s phone still holds only his own profile and tickets');
  await go(D.p, '#/tickets?attn=1'); await wait(700); ok(!(await D.p.$('#tickets-attention')), 'an employee cannot open the admin ticket attention list');
  await go(D.p, '#/compliance?need=1'); await wait(700); ok(!(await D.p.$('#compliance-table')), 'an employee cannot open the compliance list');

  ok(errors.length === 0, 'no page JavaScript errors ' + JSON.stringify(errors));
  console.log('ALL OK', passed);
  await db.query('alter table public.tickets enable trigger ticket_guard');
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
