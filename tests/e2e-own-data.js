// Employees see only their own tickets / pay / personal records (fleet_35), but still see every
// pre-trip, who is in which truck, and every meeting with attendees (Chad, pt131u). Co-worker
// names come from the worker_names view; emails and roles do not.
// PHASE=before walks the same screens on the old schema (used to photograph today's leaks).
// Screens: $SHOTS/own-data-v2-<phase>-*.png
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788', SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
const PHASE = process.env.PHASE || 'after', BEFORE = PHASE === 'before';
let passed = 0; const leaks = [];
const ok = (c, m) => { if (BEFORE) { if (!c) leaks.push(m); return; } if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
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
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
const phoneShot = async (p, name) => {
  await p.evaluate(() => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
    document.querySelectorAll('*').forEach(function (el) { var pos = getComputedStyle(el).position; if (pos === 'fixed' || pos === 'sticky') { el.setAttribute('data-shot-pos', pos); el.style.position = 'static'; } });
  });
  fs.mkdirSync(SHOTS, { recursive: true }); await wait(250);
  await p.screenshot({ path: path.join(SHOTS, 'own-data-v2-' + PHASE + '-' + name + '.png'), fullPage: true });
  await p.evaluate(() => document.querySelectorAll('[data-shot-pos]').forEach(function (el) { el.style.position = el.getAttribute('data-shot-pos'); el.removeAttribute('data-shot-pos'); }));
};
const text = p => p.evaluate(() => document.querySelector('main').textContent);

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.acknowledgements, public.documents, public.meetings, public.tickets, public.load_tickets, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.binder_docs, public.units, public.invites, public.profiles cascade; delete from auth.users;");
  const store = process.env.FAKE_STORAGE_DIR || '/tmp/fake-storage';
  fs.rmSync(path.join(store, 'inspection-photos'), { recursive: true, force: true });
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (who, email, pw, sel) => { await go(who.p, '', 'form[data-form=login]'); await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button'); await who.p.waitForSelector(sel); await synced(who.p); };

  const A = await mk({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  for (const [n, e] of [['Dan Driver', 'dan@anarchy.test'], ['Sam Hauler', 'sam@anarchy.test']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await syncNow(A.p);
  }
  const dan = (await q("select id from profiles where email='dan@anarchy.test'"))[0].id;
  const sam = (await q("select id from profiles where email='sam@anarchy.test'"))[0].id;
  const owner = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;

  const ex = addDays(300);
  const u3 = (await q("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry,driver_id) values ('03','truck','International',2011,$1,$1,$1,$2) returning id", [ex, dan]))[0].id;
  const u7 = (await q("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry,driver_id) values ('07','truck','Kenworth',2015,$1,$1,$1,$2) returning id", [ex, sam]))[0].id;
  const insD = (await q("insert into inspections (kind,unit_id,driver_id,driver_name,inspected_at,odometer,location,items,result,certified) values ('pre_trip',$1,$2,'Dan Driver',now() - interval '3 hours',120000,'Nisku yard','{}','ok',true) returning id", [u3, dan]))[0].id;
  const insS = (await q("insert into inspections (kind,unit_id,driver_id,driver_name,inspected_at,odometer,location,latitude,longitude,items,result,certified) values ('pre_trip',$1,$2,'Sam Hauler',now() - interval '2 hours',250000,'Leduc shop',53.27,-113.55,'{}','major',true) returning id", [u7, sam]))[0].id;
  await db.query('update inspections set photo_paths = array[$2] where id=$1', [insS, insS + '/tires-1.jpg']);
  await db.query("insert into defects (inspection_id,unit_id,item_key,item_label,severity,note,status,reported_by,reported_by_name,reported_at) values ($1,$2,'tires','Tires','major','Sidewall cut','open',$3,'Sam Hauler',now())", [insS, u7, sam]);
  await db.query('insert into driver_equipment (id, driver_id, truck_id, trailer_ids) values ($1,$1,$2,array[]::uuid[]), ($3,$3,$4,array[]::uuid[])', [dan, u3, sam, u7]);
  await db.query("insert into tickets (worker_id, ticket_type, title, issuer, issued_on, expires_on, created_by, worker_name) values ($1,'WHMIS 2015','Sam WHMIS card','Energy Safety','2026-01-10','2027-01-10',$1,'Sam Hauler'), ($2,'WHMIS 2015','Dan WHMIS card','Energy Safety','2026-01-10','2027-01-10',$2,'Dan Driver')", [sam, dan]);
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, customer, from_location, to_location, volume_m3, created_by) values ($1, current_date, 'SAM-9', 'Kelt', 'A', 'B', 20, $1), ($2, current_date, 'DAN-1', 'Kelt', 'A', 'B', 10, $2)", [sam, dan]);
  const mSam = (await q("insert into meetings (meeting_type, held_at, topic, leader_id, leader_name, created_by, attendees) values ('toolbox', now(), 'Sam private huddle', $1, 'Sam Hauler', $1, $2::jsonb) returning id", [sam, JSON.stringify([{ worker_id: sam, name: 'Sam Hauler' }])]))[0].id;
  const mJoint = (await q("insert into meetings (meeting_type, held_at, topic, leader_id, leader_name, created_by, attendees) values ('toolbox', now(), 'Joint toolbox talk', $1, 'Sam Hauler', $1, $2::jsonb) returning id", [sam, JSON.stringify([{ worker_id: sam, name: 'Sam Hauler' }, { worker_id: dan, name: 'Dan Driver' }])]))[0].id;
  await db.query("insert into documents (category,title,published,audience,assigned_to,created_by) values ('policy','Company policy for all',true,'all','{}',$1), ('policy','Admins only memo',true,'admin','{}',$1), ('policy','Sam only SOP',true,'selected',array[$2]::uuid[],$1), ('policy','Dan only SOP',true,'selected',array[$3]::uuid[],$1)", [owner, sam, dan]);
  const jpg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
  const sPhoto = insS + '/tires-1.jpg';
  fs.mkdirSync(path.join(store, 'inspection-photos', insS), { recursive: true }); fs.writeFileSync(path.join(store, 'inspection-photos', sPhoto), jpg);
  await db.query("insert into storage.objects(bucket_id,name,owner,metadata) values ('inspection-photos',$1,$2,$3::jsonb)", [sPhoto, sam, JSON.stringify({ size: jpg.length, mimetype: 'image/jpeg' })]);
  fs.mkdirSync(path.join(store, 'safety-files', 'meetings', mSam), { recursive: true }); fs.writeFileSync(path.join(store, 'safety-files', 'meetings', mSam, 'sig-1.png'), jpg);
  await db.query("insert into storage.objects(bucket_id,name,owner,metadata) values ('safety-files',$1,$2,$3::jsonb)", ['meetings/' + mSam + '/sig-1.png', sam, JSON.stringify({ size: jpg.length, mimetype: 'image/png' })]);
  await syncNow(A.p);

  const D = await mk();
  await login(D, 'dan@anarchy.test', 'Driver123!', '#tile-pretrip');
  await syncNow(D.p);
  const mine = await D.p.evaluate(() => {
    const L = t => __fleet.store.list(t);
    return {
      profiles: L('profiles').map(p => ({ id: p.id, email: p.email, role: p.role, name: p.full_name })),
      names: L('worker_names').map(p => ({ id: p.id, name: p.full_name, email: p.email, role: p.role })),
      inspections: L('inspections').map(i => i.driver_name).sort(),
      equipment: L('driver_equipment').map(e => e.driver_id),
      meetings: L('meetings').map(m => m.topic).sort(),
      tickets: L('tickets').map(t => t.worker_id),
      loads: L('load_tickets').map(t => t.driver_id),
      documents: L('documents').map(d => d.title),
      defects: L('defects').map(d => d.reported_by_name),
      units: L('units').map(u => u.unit_number)
    };
  });
  ok(mine.profiles.length === 1 && mine.profiles[0].id === dan && mine.profiles[0].email === 'dan@anarchy.test', "Dan's phone holds only his own profile row (his email, not Sam's)");
  ok(mine.names.length === 3 && mine.names.every(n => n.name && n.email == null && n.role == null) && mine.names.some(n => n.name === 'Sam Hauler'), "Dan's phone holds everyone's name from worker_names, with no email or role");
  ok(mine.inspections.includes('Sam Hauler') && mine.inspections.includes('Dan Driver'), "Dan's phone holds every pre-trip, including Sam's");
  ok(mine.equipment.length === 2, "Dan's phone holds every equipment pick (who is in which truck)");
  ok(mine.meetings.includes('Joint toolbox talk') && mine.meetings.includes('Sam private huddle'), 'Dan sees every meeting, including one he was not in');
  ok(mine.tickets.length === 1 && mine.tickets[0] === dan && mine.loads.length === 1 && mine.loads[0] === dan, "Dan's phone holds only his own tickets and load tickets");
  ok(mine.documents.includes('Company policy for all') && mine.documents.includes('Dan only SOP') && !mine.documents.includes('Admins only memo') && !mine.documents.includes('Sam only SOP'), 'documents follow the audience: all + the ones that name Dan, not admin-only or Sam-only');
  ok(mine.units.length === 2, 'units (trucks) stay shared');
  ok(mine.defects.includes('Sam Hauler'), "an open defect on another driver's truck stays visible, with the reporter's name");

  const api = await D.p.evaluate(async ([sam, mSam, sPhoto]) => {
    const c = __fleet.client;
    const profiles = await c.from('profiles').select('*');
    const names = await c.from('worker_names').select('*');
    const inspections = await c.from('inspections').select('driver_id,driver_name');
    const equipment = await c.from('driver_equipment').select('driver_id');
    const meetings = await c.from('meetings').select('topic');
    const tickets = await c.from('tickets').select('worker_id');
    const loads = await c.from('load_tickets').select('driver_id');
    const pay = await c.from('driver_pay_settings').select('driver_id');
    const rates = await c.from('customer_rates').select('id');
    const lanes = await c.from('lane_rates').select('id');
    const rpc = await c.rpc('my_ticket_pay', { p_driver_id: sam });
    const ph = await c.storage.from('inspection-photos').download(sPhoto);
    const sg = await c.storage.from('safety-files').download('meetings/' + mSam + '/sig-1.png');
    const profRows = profiles.data || [];
    const nameRows = names.data || [];
    return {
      profileIds: profRows.map(r => r.id),
      profileEmails: profRows.map(r => r.email).filter(Boolean),
      nameCount: nameRows.length,
      nameEmails: nameRows.map(r => r.email).filter(v => v != null && v !== ''),
      nameRoles: nameRows.map(r => r.role).filter(v => v != null && v !== ''),
      nameFields: nameRows[0] ? Object.keys(nameRows[0]).sort() : [],
      nameList: nameRows.map(r => r.full_name).sort(),
      inspOther: (inspections.data || []).filter(r => r.driver_id === sam).length,
      equipN: (equipment.data || []).length,
      meetN: (meetings.data || []).length,
      ticketsOther: (tickets.data || []).filter(r => r.worker_id === sam).length,
      loadsOther: (loads.data || []).filter(r => r.driver_id === sam).length,
      payOther: (pay.data || []).filter(r => r.driver_id === sam).length,
      customer_rates: (rates.data || []).length,
      lane_rates: (lanes.data || []).length,
      payRpc: rpc.error && rpc.error.code,
      samPhoto: ph.error ? 'denied' : 'downloaded',
      samSig: sg.error ? 'denied' : 'downloaded'
    };
  }, [sam, mSam, sPhoto]);
  ok(api.profileIds.length === 1 && api.profileIds[0] === dan && api.profileEmails.join() === 'dan@anarchy.test', 'API: profiles returns only Dan, including his email');
  ok(api.nameCount === 3 && api.nameEmails.length === 0 && api.nameRoles.length === 0, 'API: worker_names has every worker and no email or role columns');
  ok(api.nameList.join() === 'Dan Driver,Olivia Owner,Sam Hauler', 'API: worker_names lists Dan, Olivia and Sam by name');
  ok(api.inspOther === 1 && api.equipN === 2 && api.meetN === 2, 'API: Dan can read Sam’s pre-trip, both equipment picks, and both meetings');
  ok(api.ticketsOther === 0 && api.loadsOther === 0 && api.payOther === 0, "API: Sam's tickets, load tickets and pay settings are not returned");
  ok(api.customer_rates === 0 && api.lane_rates === 0, 'API: customer / lane rate tables (FSC, company rates) stay admin-only');
  ok(api.payRpc === '42501', "API: my_ticket_pay refuses to price Sam's tickets");
  ok(api.samPhoto === 'downloaded', "storage: Sam's inspection photo is still readable (shared pre-trips)");
  ok(api.samSig === 'downloaded', "storage: a meeting signature from a meeting Dan was not in is still readable");

  await go(D.p, '#/inspections', 'main h1');
  const insT = await text(D.p);
  ok(/Sam Hauler/.test(insT) && /Dan Driver/.test(insT), 'Inspections screen lists every driver’s pre-trip');
  ok(await D.p.evaluate(() => !!document.querySelector('select[name=driver]') && !!document.querySelector('input[name=pretrip]')), 'Inspections filter still has the driver dropdown and the company-wide “No pre-trip today” switch');
  await phoneShot(D.p, '1-inspections');

  await go(D.p, '#/units', 'main h1');
  const unT = await text(D.p);
  ok(/Sam Hauler/.test(unT) && /Dan Driver/.test(unT), 'Units screen still shows who is assigned and who is running each truck');
  ok(/07/.test(unT) && /03/.test(unT), 'Units screen still lists the trucks');
  ok(!/sam@anarchy\.test|owner@anarchy\.test/.test(unT), 'Units screen does not show co-worker emails');
  await phoneShot(D.p, '2-units');

  await go(D.p, '#/unit/' + u7, 'main h1');
  const u7T = await text(D.p);
  ok(/Sam Hauler/.test(u7T) && /Tires/.test(u7T), "Another driver's truck page still names who reported the defect");
  ok(!/sam@anarchy\.test/.test(u7T), 'that page does not show Sam’s email');
  await phoneShot(D.p, '3-unit-defect');

  await go(D.p, '#/meetings', 'main h1');
  const meT = await text(D.p);
  ok(/Joint toolbox talk/.test(meT) && /Sam private huddle/.test(meT), 'Meetings screen lists every meeting, including one Dan was not in');
  await phoneShot(D.p, '4-meetings');

  await go(D.p, '#/tickets', 'main h1');
  const tkT = await text(D.p);
  ok(/Dan WHMIS card|WHMIS/.test(tkT) && !/Sam WHMIS card/.test(tkT), 'My tickets shows only his own');
  await phoneShot(D.p, '5-my-tickets');

  await go(D.p, '#/loads', 'main h1');
  ok(!/SAM-9/.test(await text(D.p)), 'Load tickets screen shows only his own');

  await go(D.p, '#/meeting/new', 'main h1');
  const meetNew = await D.p.evaluate(() => document.querySelector('main').innerText);
  ok(/Sam Hauler/.test(meetNew) && /Olivia Owner/.test(meetNew), 'New meeting form lists co-worker names for attendees / led by');
  ok(!/sam@anarchy\.test|owner@anarchy\.test/.test(meetNew), 'those pickers show names, not emails');
  await phoneShot(D.p, '6-new-meeting');

  // Visible proof that emails of other workers are hidden, without adding a product page.
  await D.p.evaluate(() => {
    const el = document.createElement('div');
    el.id = 'own-data-email-card';
    el.className = 'card';
    el.style.cssText = 'margin:1rem;padding:1rem;';
    const esc = s => String(s || '').replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
    const profiles = __fleet.store.list('profiles').slice().sort((a,b) => String(a.full_name).localeCompare(String(b.full_name)));
    const names = (__fleet.store.list('worker_names').length ? __fleet.store.list('worker_names') : profiles).slice().sort((a,b) => String(a.full_name).localeCompare(String(b.full_name)));
    const nameLis = names.map(p => '<li>' + esc(p.full_name || p.email || p.id) + '</li>').join('') || '<li>—</li>';
    const emailLis = profiles.map(p => '<li>' + esc(p.full_name) + ': ' + esc(p.email || '(no email)') + (p.role ? ' · ' + esc(p.role) : '') + '</li>').join('') || '<li>—</li>';
    el.innerHTML = '<h2 style="margin-top:0">What this phone can read</h2>' +
      '<p><b>Names</b></p><ul>' + nameLis + '</ul>' +
      '<p><b>Emails and roles from the profiles table on this phone</b></p><ul>' + emailLis + '</ul>';
    const main = document.querySelector('main');
    if (main) main.insertBefore(el, main.firstChild);
  });
  await phoneShot(D.p, '7-emails-hidden');
  await D.p.evaluate(() => { const el = document.getElementById('own-data-email-card'); if (el) el.remove(); });

  // Equipment conflict warning still names the other driver
  await go(D.p, '#/equipment', '#eq-form');
  // Dan already has 03; picking 07 should warn about Sam if the form loads 07
  const eqT = await text(D.p);
  ok(/03/.test(eqT) || /07/.test(eqT), 'equipment form still opens');

  const S = await mk();
  await login(S, 'sam@anarchy.test', 'Driver123!', '#tile-pretrip'); await syncNow(S.p);
  const sMine = await S.p.evaluate(() => ({
    p: __fleet.store.list('profiles').map(x => x.email),
    names: __fleet.store.list('worker_names').length,
    i: __fleet.store.list('inspections').length,
    m: __fleet.store.list('meetings').length
  }));
  ok(sMine.p.join() === 'sam@anarchy.test' && sMine.names === 3 && sMine.i === 2 && sMine.m === 2, "Sam's phone holds only Sam’s email, everyone’s names, and every inspection and meeting");

  await syncNow(A.p);
  const adm = await A.p.evaluate(() => ({ p: __fleet.store.list('profiles').length, i: __fleet.store.list('inspections').length, e: __fleet.store.list('driver_equipment').length, m: __fleet.store.list('meetings').length, t: __fleet.store.list('tickets').length, d: __fleet.store.list('documents').length }));
  ok(adm.p === 3 && adm.i === 2 && adm.e === 2 && adm.m === 2 && adm.t === 2 && adm.d === 4, 'Admin still syncs every profile, inspection, equipment pick, meeting, ticket and document');

  const stale = await D.p.evaluate(async (sam) => {
    const s = __fleet.store;
    await s.saveLocal('profiles', { id: crypto.randomUUID(), full_name: 'Ghost Coworker', email: 'ghost@anarchy.test', role: 'employee', active: true, deleted: false });
    await s.sync();
    const prof = s.list('profiles');
    return { prof: prof.length, emails: prof.map(p => p.email).sort(), names: s.list('worker_names').length };
  }, sam).catch(e => ({ err: String(e) }));
  ok(stale.prof === 1 && stale.emails.join() === 'dan@anarchy.test' && stale.names === 3, 'an old copy of someone else’s profile (and email) is cleared from the phone on the next sync ' + JSON.stringify(stale));

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  if (BEFORE) { console.log('\nBEFORE (old schema + old app): ' + leaks.length + ' of the checks above FAIL, i.e. differ from the new rule:'); leaks.forEach(l => console.log(' LEAK: ' + l)); }
  else console.log('\nALL ' + passed + ' OWN-DATA CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
