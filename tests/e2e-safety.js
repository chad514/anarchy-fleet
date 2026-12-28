// End-to-end browser test of the safety & compliance module (js/safety.js) against tests/fake-supabase.js.
// Run after e2e-test.js (fake-supabase.js must be running):  NODE_PATH=/workspace/sync-tools/node_modules node tests/e2e-safety.js
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs');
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
const syncNow = synced;
const shot = async (p, name, full) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); return p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }); };
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
async function sign(p, sel) {
  await p.locator(sel).scrollIntoViewIfNeeded(); const b = await (await p.$(sel)).boundingBox();
  await p.mouse.move(b.x + 20, b.y + 90); await p.mouse.down();
  for (let k = 1; k <= 12; k++) await p.mouse.move(b.x + 20 + k * 16, b.y + 90 - Math.sin(k / 2) * 35);
  await p.mouse.up();
}
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const reveal = async (p, id) => { await p.evaluate(id => { const el = document.getElementById(id); const d = el && el.closest('details'); if (d) d.open = true; }, id); };

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

  // ---------- admin sets things up ----------
  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  ok(await A.p.evaluate(() => ['Home', 'Loads & Billing', 'Equipment', 'Safety', 'People', 'Admin'].every(t => [...document.querySelectorAll('#nav .nav-h')].some(h => h.textContent === t)) && !!document.querySelector('nav a[href="#/compliance"]') && !!document.querySelector('nav a[href="#/units"]') && !!document.querySelector('#nav-loads') && !!document.querySelector('#nav-load-rates') && /Rates/.test(document.querySelector('#nav-load-rates').textContent) && ![...document.querySelectorAll('#nav .nav-sec')].find(s => s.querySelector('.nav-h') && s.querySelector('.nav-h').textContent === 'Equipment').querySelector('a[href="#/loads"]')),
    'admin navigation is organised in Home / Loads & Billing / Equipment / Safety / People / Admin (load tickets and rates under Loads & Billing)');
  ok(await A.p.evaluate(() => getComputedStyle(document.getElementById('nav')).position === 'fixed' && document.getElementById('nav').getBoundingClientRect().width > 200), 'wide screens show the menu as a sidebar');
  await A.p.goto(APP + '#/users');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Wes Worker'); await A.p.fill('form[data-form=user-new] [name=email]', 'wes@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Worker123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Wes Worker'); await syncNow(A.p);
  const wes = (await q("select id from profiles where email='wes@anarchy.test'"))[0].id, owner = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;

  // policy with read-and-sign
  await go(A.p, '#/doc/new?cat=policy', 'form[data-form=sf-doc]');
  await A.p.fill('[data-form=sf-doc] [name=title]', 'Fit for duty policy'); await A.p.fill('[data-form=sf-doc] [name=code]', 'POL-001');
  await A.p.fill('[data-form=sf-doc] [name=body]', 'Report fit for duty. No alcohol or drugs. Tell your supervisor if you are too tired to drive safely.');
  await A.p.click('[data-form=sf-doc] button'); await A.p.waitForSelector('#signoff-status'); await synced(A.p);
  const pol = (await q("select * from documents where code='POL-001'"))[0];
  ok(pol && pol.published && pol.requires_signoff && pol.version === 1 && pol.audience === 'all', 'admin publishes a policy that everyone must read and sign');
  // course with quiz
  await go(A.p, '#/course/new', 'form[data-form=sf-course]');
  await A.p.fill('[data-form=sf-course] [name=title]', 'Load securement basics'); await A.p.fill('[data-form=sf-course] [name=renewal_months]', '12');
  await A.p.fill('[data-form=sf-course] [name=content]', 'Use at least the minimum number of tiedowns for the load (NSC Standard 10). Check them within the first 80 km.');
  await A.p.fill('[data-form=sf-course] [name=quiz]', 'Q: When do you first re-check your tiedowns?\n- At the end of the day\n* Within the first 80 km\n- Never\n\nQ: Which standard covers cargo securement?\n* NSC Standard 10\n- NSC Standard 13');
  await A.p.click('[data-form=sf-course] button'); await A.p.waitForSelector('#quiz'); await synced(A.p);
  const crs = (await q("select c.*, k.answers from courses c join course_keys k on k.id=c.id where c.title='Load securement basics'"))[0];
  ok(crs && crs.questions.length === 2 && !JSON.stringify(crs.questions).includes('*') && crs.answers.join() === '1,0' && crs.renewal_months === 12, 'admin builds a course: questions for workers, answer key stored separately');
  // ticket for the worker that expires in 10 days -> dashboard
  await go(A.p, '#/ticket/new?worker=' + wes, 'form[data-form=sf-ticket]');
  await A.p.selectOption('[data-form=sf-ticket] [name=ticket_type]', 'H2S Alive'); await A.p.fill('[data-form=sf-ticket] [name=issuer]', 'Energy Safety Canada');
  await A.p.fill('[data-form=sf-ticket] [name=expires_on]', addDays(10)); await A.p.check('[data-form=sf-ticket] [name=verified]');
  await A.p.click('[data-form=sf-ticket] button'); await A.p.waitForSelector('#edit-record'); await synced(A.p);
  ok((await q('select verified, expires_on::text e from tickets where worker_id=$1', [wes]))[0].e === addDays(10), 'admin records a verified H2S Alive ticket expiring in 10 days');
  await go(A.p, '#/ticket/new?worker=' + wes, 'select[name=ticket_type]');
  ok(await A.p.evaluate(() => {
    const opts = [...document.querySelectorAll('[name=ticket_type] option')].map(o => o.value);
    return opts.includes('Common Safety Orientation (CSO)') && opts.includes('Hours of Service (HOS)') && opts.includes('Commercial Vehicles (Load Securement / Weights & Dimensions)') && !opts.includes('Load Securement / Weights & Dimensions') && !opts.includes('Load Securement (NSC Std 10)') && !opts.some(v => /PST|Petroleum Safety Training/.test(v));
  }), 'ticket type list has CSO, HOS, and Commercial Vehicles (Load Securement / Weights & Dimensions), and no longer lists PST or the old Load Securement labels');
  await shot(A.p, 'lr-28-cso-ticket', true);
  await go(A.p, '#/', '#tile-people');
  ok(await A.p.evaluate(() => { const t = document.getElementById('tile-people'); return t && t.querySelector('b') && t.querySelector('b').textContent.trim() === '0'; }), 'a ticket that is not required does not bump the Tickets / licences dashboard tile');
  await go(A.p, '#/worker/' + wes, '#other-tickets-list');
  ok(await A.p.evaluate(() => { const t = document.getElementById('other-tickets-list'); return t && /H2S Alive/.test(t.textContent); }), 'admin sees the worker’s non-required H2S ticket under Other tickets');
  await go(A.p, '#/compliance', '#people-expiries');
  ok(await A.p.evaluate(() => { const t = document.getElementById('people-expiries') || document.querySelector('main'); return t && !/H2S Alive/.test(t.textContent); }), 'non-required tickets are not listed on the compliance expiries list');
  // bulletin
  await go(A.p, '#/bulletin/new', 'form[data-form=sf-bulletin]');
  await A.p.fill('[data-form=sf-bulletin] [name=title]', 'Road ban on Hwy 22'); await A.p.fill('[data-form=sf-bulletin] [name=body]', '75% axle weights from Monday. Check loads before leaving the yard.');
  await A.p.click('[data-form=sf-bulletin] button'); await A.p.waitForSelector('#read-receipts'); await synced(A.p);

  // ---------- worker on a phone ----------
  const E = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await go(E.p, '', 'form[data-form=login]');
  await E.p.fill('form[data-form=login] [name=email]', 'wes@anarchy.test'); await E.p.fill('form[data-form=login] [name=password]', 'Worker123!'); await E.p.click('form[data-form=login] button');
  await E.p.waitForSelector('#todo'); await synced(E.p); await E.p.goto(APP + '#/'); await E.p.waitForSelector('#todo');
  const tiles = await E.p.evaluate(() => ['docs', 'bulletins', 'training', 'tickets'].map(k => { const t = document.getElementById('todo-' + k); return t && !t.classList.contains('t-done') ? +t.querySelector('b').textContent : 0; }));
  ok(tiles.join() === '1,1,1,0', 'worker home "Things to do": 1 policy to sign, 1 bulletin, 1 course; a non-required expiring ticket does not bump the to-do count');
  ok(await E.p.evaluate(() => !!document.querySelector('.big-actions a[href="#/pretrip?kind=pre_trip"]') && !!document.getElementById('go-flha') && !!document.getElementById('go-incident')), 'home has Start pre-trip, Start FLHA and Report incident buttons');
  ok(await E.p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'worker home fits the phone screen');
  await shot(E.p, 'sf-01-worker-home-mobile', true);
  await E.p.click('[data-act=menu]'); await E.p.waitForSelector('nav#nav.open');
  ok(await E.p.evaluate(() => !document.querySelector('nav a[href="#/users"]') && !!document.querySelector('nav a[href="#/me"]') && !!document.querySelector('nav a[href="#/flha"]') && document.querySelector('nav a[href="#/library?cat=policy"] .nav-n').textContent === '1'),
    'worker menu: Safety + People sections with a to-do count, no admin pages');
  ok(await E.p.evaluate(() => {
    const secs = [...document.querySelectorAll('#nav .nav-sec')].map(s => ({
      h: s.querySelector('.nav-h') && s.querySelector('.nav-h').textContent,
      hrefs: [...s.querySelectorAll('a')].map(a => a.getAttribute('href')),
      labels: [...s.querySelectorAll('.nav-t')].map(el => el.textContent)
    }));
    const work = secs.find(s => s.h === 'My work');
    const equip = secs.find(s => s.h === 'Equipment');
    const heads = secs.map(s => s.h);
    const hi = heads.indexOf('Home'), wi = heads.indexOf('My work'), ei = heads.indexOf('Equipment');
    return work && equip
      && work.labels.includes('My load tickets') && work.labels.includes('My pay')
      && work.hrefs.includes('#/loads') && work.hrefs.includes('#/my-pay')
      && !equip.hrefs.includes('#/loads') && !equip.hrefs.includes('#/my-pay')
      && equip.labels.includes('Pre-trip') && equip.labels.includes('My binders')
      && hi >= 0 && wi === hi + 1 && ei === wi + 1
      && !heads.includes('Loads & Billing');
  }), 'worker menu: My load tickets and My pay are under My work, between Home and Equipment');
  await shot(E.p, 'sf-05-navigation-mobile'); await E.p.click('[data-act=menu]');
  ok(await E.p.evaluate(() => __fleet.store.list('course_keys').length === 0 && __fleet.store.list('tickets').every(t => t.worker_id === __fleet.user.id)), "the answer key and other people's tickets never reach the worker's phone");

  // sign the policy with no service
  await E.c.setOffline(true); await ctl('down');
  await reveal(E.p, 'todo-docs');
  await E.p.click('#todo-docs'); await E.p.waitForSelector('#sign-form');
  await E.p.click('#sign-form button.big'); await E.p.waitForSelector('.sf-errors');
  ok(await E.p.evaluate(() => /Tick the box/.test(document.querySelector('.sf-errors').textContent) && /Sign with your finger/.test(document.querySelector('.sf-errors').textContent)), 'signing without ticking the box or drawing a signature is refused');
  await E.p.check('#sign-form [name=agree]'); await sign(E.p, '#sig-doc');
  await shot(E.p, 'sf-02-policy-signoff-mobile', true);
  await E.p.click('#sign-form button.big'); await E.p.waitForSelector('#signed-box');
  const lp = await E.p.evaluate(() => ({ n: __fleet.store.pendingCount(), files: __fleet.store.pendingFiles() }));
  ok(lp.n === 2 && lp.files.length === 1 && lp.files[0].indexOf('sig/' + wes + '/') === 0 && (await q('select count(*)::int n from acknowledgements'))[0].n === 0, 'signed offline: signature + sign-off waiting on the phone, nothing on the server yet');

  // report an incident with a photo, still offline
  await go(E.p, '#/', '#todo'); await reveal(E.p, 'go-incident'); await E.p.click('#go-incident'); await E.p.waitForSelector('form[data-form=sf-incident]');
  await E.p.selectOption('[name=incident_type]', 'vehicle_collision');
  await E.p.fill('[name=location]', 'Hwy 22 south of Mayerthorpe');
  await E.p.fill('[name=description]', 'Backed into the yard gate post while turning around. Right rear marker light broken, gate post bent.');
  await E.p.fill('[name=immediate_actions]', 'Stopped, took photos, told dispatch.');
  await E.p.check('[name=injury]'); await E.p.selectOption('[name=treatment]', 'first_aid'); await E.p.fill('[name=injury_detail]', 'Small cut on hand, first aid kit used');
  await E.p.setInputFiles('[data-sf-file=photos]', __dirname + '/fixtures/defect-photo.jpg'); await E.p.waitForSelector('#sf-photos img.thumb');
  await shot(E.p, 'sf-03-incident-report-mobile', true);
  await E.p.click('form[data-form=sf-incident] button.big'); await E.p.waitForSelector('text=Report submitted');
  const incId = await E.p.evaluate(() => location.hash.split('/')[2]);
  ok(await E.p.evaluate(id => { const i = __fleet.store.get('incidents', id); return i && i.status === 'reported' && i.injury && i.photo_paths.length === 1 && __fleet.store.pendingFiles().length === 2; }, incId), 'incident report with photo saved on the phone with no service');
  ok(await E.p.evaluate(() => [...document.querySelectorAll('img.thumb[data-file]')].every(i => i.naturalWidth > 0)), "the incident photo shows from the phone's own copy");

  // service back -> everything uploads
  await ctl('up'); await E.c.setOffline(false); await synced(E.p);
  const ack = (await q("select * from acknowledgements where kind='document'"))[0];
  ok(ack && ack.worker_id === wes && ack.item_id === pol.id && ack.version === 1 && /^sig\//.test(ack.signature_path), 'sync uploaded the policy sign-off (version 1, with signature)');
  const si = (await q('select * from incidents where id=$1', [incId]))[0];
  ok(si && si.reported_by === wes && si.incident_type === 'vehicle_collision' && si.treatment === 'first_aid' && si.status === 'reported' && si.photo_paths[0].indexOf('incidents/' + wes + '/' + incId + '/') === 0, 'sync uploaded the incident report');
  const objs = await q("select name from storage.objects where bucket_id='safety-files' order by name");
  const jpg = fs.readFileSync('/tmp/fake-storage/safety-files/' + si.photo_paths[0]);
  ok(objs.length === 2 && jpg[0] === 0xff && jpg[1] === 0xd8, 'photo and signature are in the private "safety-files" bucket');
  await go(E.p, '#/', '#todo');
  ok(await E.p.evaluate(() => document.getElementById('todo-docs').classList.contains('t-done')), 'the policy tile turns green once signed');

  // bulletin acknowledgement
  await reveal(E.p, 'todo-bulletins');
  await E.p.click('#todo-bulletins'); await E.p.waitForSelector('#ack-bulletin'); ok(/^#\/bulletin\/[0-9a-f-]{36}$/.test(await E.p.evaluate(() => location.hash)), 'the one waiting bulletin opens straight from its tile'); await E.p.click('#ack-bulletin'); await E.p.waitForSelector('text=bulletin acknowledged'); await synced(E.p);
  ok((await q("select count(*)::int n from acknowledgements where kind='bulletin' and worker_id=$1", [wes]))[0].n === 1, 'worker acknowledges the bulletin (read receipt on the server)');

  // training quiz: fail, then pass -> completion issued by the server
  await go(E.p, '#/course/' + crs.id, '#quiz');
  await E.p.check('#quiz [name=q0][value="0"]'); await E.p.check('#quiz [name=q1][value="0"]'); await E.p.click('#quiz button.big'); await E.p.waitForSelector('text=you need 80%');
  ok((await q('select count(*)::int n from training_records'))[0].n === 0, 'a failed quiz (50%) issues no completion');
  await E.p.check('#quiz [name=q0][value="1"]'); await E.p.check('#quiz [name=q1][value="0"]'); await E.p.click('#quiz button.big'); await E.p.waitForSelector('text=Passed with 100%');
  const rec = (await q("select *, completed_on::text c, expires_on::text e from training_records where worker_id=$1", [wes]))[0];
  ok(rec && rec.source === 'course' && rec.score === 100 && rec.e === (Number(rec.c.slice(0, 4)) + 1) + rec.c.slice(4), 'quiz passed: the server issues a completion record that renews in 12 months (' + (rec && rec.e) + ')');
  await go(E.p, '#/', '#todo');
  ok(await E.p.evaluate(() => document.getElementById('todo-training').classList.contains('t-done') && document.getElementById('todo-bulletins').classList.contains('t-done')), 'training and bulletin tiles are done');

  // FLHA
  await reveal(E.p, 'go-flha');
  await E.p.click('#go-flha'); await E.p.waitForSelector('form[data-form=sf-flha]');
  await E.p.fill('[name=job]', 'Haul pipe to 12-34 lease'); await E.p.check('[name=hz][value=weather]'); await E.p.fill('[name=ctl_weather]', 'Chains on, reduce speed');
  await E.p.check('[name=hz][value=powerlines]'); await E.p.fill('[name=ctl_powerlines]', 'Spotter, keep 7 m away');
  await E.p.check('[name=ppe][value="Hi-vis vest / coveralls"]'); await sign(E.p, '#sig-flha'); await E.p.check('[name=certify]');
  await E.p.click('form[data-form=sf-flha] button.big'); await E.p.waitForSelector('form[data-form=sf-flha-close]'); await synced(E.p);
  await E.p.fill('[name=close_note]', 'Job complete, no incidents.'); await E.p.click('form[data-form=sf-flha-close] button'); await E.p.waitForSelector('text=FLHA closed'); await synced(E.p);
  const fl = (await q('select * from hazard_assessments where worker_id=$1', [wes]))[0];
  ok(fl && fl.hazards.length === 2 && fl.hazards[1].control === 'Spotter, keep 7 m away' && fl.status === 'closed' && fl.ppe[0] === 'Hi-vis vest / coveralls', 'worker completes, signs and closes out an FLHA');

  // ---------- admin investigates, assigns a corrective action ----------
  await syncNow(A.p); await go(A.p, '#/incident/' + incId, 'form[data-form=sf-investigate]');
  await until(A.p, () => [...document.querySelectorAll('img.thumb[data-file]')].length === 1 && [...document.querySelectorAll('img.thumb[data-file]')].every(i => i.naturalWidth > 0), null, 10000, 'incident photo');
  ok(true, "admin opens the incident and sees the worker's photo (downloaded from private storage)");
  await A.p.selectOption('[data-form=sf-investigate] [name=status]', 'investigating'); await A.p.selectOption('[data-form=sf-investigate] [name=severity]', 'medium');
  await A.p.fill('[data-form=sf-investigate] [name=root_cause]', 'No spotter when backing in a tight yard'); await A.p.click('[data-form=sf-investigate] button'); await A.p.waitForSelector('text=Investigation saved');
  await A.p.fill('[data-form=sf-action] [name=title]', 'Use a spotter when backing in the yard'); await A.p.selectOption('[data-form=sf-action] [name=owner_id]', wes);
  await A.p.click('[data-form=sf-action] button'); await A.p.waitForSelector('#incident-actions [data-action]'); await synced(A.p);
  const ca = (await q('select * from corrective_actions'))[0];
  ok(ca && ca.owner_id === wes && ca.source_type === 'incident' && ca.source_id === incId && ca.status === 'open', 'admin investigation + corrective action assigned to the worker');
  await A.p.selectOption('[data-form=sf-investigate] [name=status]', 'closed'); await A.p.click('[data-form=sf-investigate] button'); await A.p.waitForSelector('.sf-errors');
  ok(await A.p.evaluate(() => /Close the 1 open corrective action first/.test(document.querySelector('.sf-errors').textContent)), 'an incident cannot be closed while a corrective action is open');
  // worker completes it
  await syncNow(E.p); await go(E.p, '#/', '#todo'); await reveal(E.p, 'todo-actions'); await E.p.waitForSelector('#todo-actions');
  await E.p.click('#todo-actions'); await E.p.waitForSelector('form[data-form=sf-action-update]'); ok(/^#\/action\/[0-9a-f-]{36}$/.test(await E.p.evaluate(() => location.hash)), 'the one corrective action opens straight from its tile');
  ok(await E.p.evaluate(() => ![...document.querySelectorAll('[name=status] option')].some(o => o.value === 'closed')), 'the worker cannot close it themselves (only mark it done)');
  await E.p.selectOption('[name=status]', 'done'); await E.p.fill('[name=completion_note]', 'Talked with dispatch: spotter for all yard backing.'); await E.p.click('form[data-form=sf-action-update] button'); await E.p.waitForSelector('text=Saved'); await synced(E.p);
  ok((await q('select status from corrective_actions where id=$1', [ca.id]))[0].status === 'done', 'worker marks the corrective action done');
  // admin verifies + closes, then closes the incident
  await syncNow(A.p); await go(A.p, '#/action/' + ca.id, 'form[data-form=sf-action-update]');
  await A.p.selectOption('[name=status]', 'closed'); await A.p.click('form[data-form=sf-action-update] button'); await A.p.waitForSelector('text=Corrective action closed'); await synced(A.p);
  const ca2 = (await q('select * from corrective_actions where id=$1', [ca.id]))[0];
  ok(ca2.status === 'closed' && ca2.closed_by === owner && ca2.completion_note.includes('spotter'), 'admin signs off and closes the corrective action');
  await go(A.p, '#/incident/' + incId, 'form[data-form=sf-investigate]');
  await A.p.selectOption('[data-form=sf-investigate] [name=status]', 'closed'); await A.p.click('[data-form=sf-investigate] button'); await A.p.waitForSelector('text=incident closed'); await synced(A.p);
  const si2 = (await q('select * from incidents where id=$1', [incId]))[0];
  ok(si2.status === 'closed' && si2.root_cause.includes('spotter') && si2.closed_by === owner && si2.description === si.description, 'incident closed with root cause (the worker\'s report text is unchanged)');

  // ---------- meeting with sign-in ----------
  await go(A.p, '#/meeting/new', 'form[data-form=sf-meeting]');
  await A.p.fill('[name=topic]', 'Winter driving and chaining up'); await A.p.fill('[name=notes]', 'Chain-up areas on Hwy 40, carry extra washer fluid.');
  await A.p.selectOption('[name=att_worker]', wes); await sign(A.p, '#sig-att'); await A.p.click('#att-add'); await A.p.waitForSelector('.att-list li');
  await A.p.fill('[name=att_name]', 'Vic Visitor'); await sign(A.p, '#sig-att'); await A.p.click('#att-add'); await until(A.p, () => document.querySelectorAll('.att-list li').length === 2);
  await A.p.click('form[data-form=sf-meeting] button.big'); await A.p.waitForSelector('text=Meeting saved'); await synced(A.p);
  const mt = (await q('select * from meetings'))[0];
  ok(mt && mt.attendees.length === 2 && mt.attendees[0].worker_id === wes && mt.attendees[1].name === 'Vic Visitor' && mt.attendees.every(a => /^meetings\//.test(a.signature_path)), 'toolbox talk recorded with two signed attendees (worker + visitor)');

  // ---------- compliance dashboard ----------
  await go(A.p, '#/tickets', '#required-tickets-form');
  ok(await A.p.evaluate(() => {
    const tiles = [...document.querySelectorAll('#required-tickets-form [data-act=sf-toggle-required]')];
    const types = tiles.map(t => t.getAttribute('data-type'));
    return types.includes('Hours of Service (HOS)') && types.includes('Common Safety Orientation (CSO)') && types.includes('Commercial Vehicles (Load Securement / Weights & Dimensions)') && !types.includes('Load Securement / Weights & Dimensions') && !types.includes('Load Securement (NSC Std 10)') && !types.some(v => /PST|Petroleum Safety Training/.test(v)) && !document.querySelector('#required-tickets-form input[name=req]');
  }), 'admin required-tickets editor is toggle tiles, including HOS, CSO, and Commercial Vehicles (Load Securement / Weights & Dimensions), not checkboxes');
  await A.p.click('#required-tickets-form [data-act=sf-toggle-required][data-type="TDG (Transportation of Dangerous Goods)"]');
  await A.p.waitForSelector('text=is now required'); await synced(A.p);
  await shot(A.p, 'lr-29-required-tiles-editor', true);
  await go(A.p, '#/compliance', '#compliance-table');
  const pct = await A.p.evaluate(id => document.querySelector('#compliance-table tr[data-worker="' + id + '"] .pct b').textContent, wes);
  ok(pct === '67%', 'compliance: worker at 67% (policy signed, course passed, required TDG missing; non-required H2S does not count) — shown ' + pct);
  ok(await A.p.evaluate(() => /TDG \(Transportation of Dangerous Goods\) — none on file/.test(document.getElementById('overdue-items').textContent) && /Load securement basics/.test(document.getElementById('overdue-items').textContent)),
    'overdue / missing items listed (worker missing TDG; admin has not done the course)');
  await shot(A.p, 'sf-04-compliance-dashboard', true);
  await go(A.p, '#/', '#tile-people'); await shot(A.p, 'sf-06-navigation-desktop');
  await go(E.p, '#/tickets', 'h1');
  ok(await E.p.evaluate(() => !document.getElementById('required-tickets-form') && !document.querySelector('[data-act=sf-toggle-required]')), 'employees do not see the required-tickets editor');
  await syncNow(E.p); await go(E.p, '#/me', '#required-tickets');
  ok(await E.p.evaluate(() => {
    const tile = document.querySelector('#required-tickets a.stat[data-req-type="TDG (Transportation of Dangerous Goods)"]');
    return tile && /Missing/.test(tile.textContent) && tile.classList.contains('s-missing') && tile.closest('.dash-grid') && /none on file/i.test(tile.textContent);
  }), 'employee required tickets are tiles; TDG shows as missing');
  await shot(E.p, 'lr-29-required-tiles-employee', true);
  await E.p.click('#required-tickets a.stat[data-req-type="TDG (Transportation of Dangerous Goods)"]');
  await E.p.waitForSelector('form[data-form=sf-ticket] [name=ticket_type]');
  ok(await E.p.evaluate(() => document.querySelector('form[data-form=sf-ticket] [name=ticket_type]').value === 'TDG (Transportation of Dangerous Goods)'), 'tapping a missing required tile opens the add form prefilled with that type');
  await go(A.p, '#/worker/' + wes, '#required-tickets');
  ok(await A.p.evaluate(() => {
    const tile = document.querySelector('#required-tickets a.stat[data-req-type="TDG (Transportation of Dangerous Goods)"]');
    return tile && /Missing/.test(tile.textContent) && tile.classList.contains('s-missing');
  }), 'admin sees the worker’s required tickets as status tiles');
  await shot(A.p, 'lr-29-required-tiles-admin', true);
  await go(E.p, '#/me', '#add-other-ticket');
  await E.p.click('#add-other-ticket'); await E.p.waitForSelector('form[data-form=sf-ticket] [name=title]');
  await E.p.fill('[name=title]', 'Wilderness First Aid'); await E.p.fill('[name=ticket_number]', 'WFA-22');
  await E.p.fill('[name=issued_on]', addDays(-100)); await E.p.fill('[name=expires_on]', addDays(20));
  await E.p.click('form[data-form=sf-ticket] button'); await E.p.waitForSelector('#other-tickets-list');
  ok(await E.p.evaluate(() => {
    const other = document.getElementById('other-tickets-list').textContent;
    const req = (document.getElementById('required-tickets') || { textContent: '' }).textContent;
    return /Wilderness First Aid/.test(other) && /WFA-22/.test(other) && !/Wilderness First Aid/.test(req);
  }), 'employee can add a non-required ticket on My other tickets (name, number, dates)');
  await shot(E.p, 'lr-28-other-tickets-employee', true);
  await syncNow(E.p); await syncNow(A.p); await go(A.p, '#/worker/' + wes, '#other-tickets-list');
  ok(await A.p.evaluate(() => /Wilderness First Aid/.test(document.getElementById('other-tickets-list').textContent) && /WFA-22/.test(document.getElementById('other-tickets-list').textContent)), 'admin sees the employee’s other ticket on their safety file');
  await shot(A.p, 'lr-28-other-tickets-admin', true);
  await go(A.p, '#/compliance', '#compliance-table');
  ok(await A.p.evaluate(id => document.querySelector('#compliance-table tr[data-worker="' + id + '"] .pct b').textContent === '67%', wes), 'adding an other ticket does not change the compliance score');

  // policy v2 -> must sign again
  await go(A.p, '#/doc/' + pol.id + '/edit', 'form[data-form=sf-doc]'); await A.p.check('[name=new_version]'); await A.p.click('form[data-form=sf-doc] button'); await A.p.waitForSelector('text=now version 2'); await synced(A.p);
  await syncNow(E.p); await go(E.p, '#/', '#todo');
  ok(await E.p.evaluate(() => document.getElementById('todo-docs').classList.contains('t-due')), 'publishing version 2 puts the policy back on the worker\'s to-do list');
  await go(E.p, '#/doc/' + pol.id, '#sign-form');
  ok(await E.p.evaluate(() => /changed since you signed version 1/.test(document.getElementById('sign-form').textContent)), 'the sign form explains the policy changed since they signed');
  await go(E.p, '#/worker/' + owner); ok(/Admins only/.test(await E.p.textContent('main')), "a worker cannot open someone else's safety file");
  await go(E.p, '#/me', '.comp-head'); await shot(E.p, 'sf-07-my-safety-file-mobile', true);

  // stored PST label is shown as CSO
  await db.query("insert into tickets (worker_id, ticket_type, issuer, expires_on) values ($1, 'Petroleum Safety Training (PST)', 'Energy Safety Canada', $2)", [wes, addDays(200)]);
  await syncNow(A.p); await go(A.p, '#/worker/' + wes, '#other-tickets-list');
  ok(await A.p.evaluate(() => /Common Safety Orientation \(CSO\)/.test(document.getElementById('other-tickets-list').textContent) && !/Petroleum Safety Training|\bPST\b/.test(document.getElementById('other-tickets-list').textContent)), 'a stored PST ticket is shown as CSO');


  // ---------- safety ticket photo autofill ----------
  const card = name => __dirname + '/fixtures/safety-cards/' + name;
  const sfOcrDone = (p, ms = 120000) => until(p, () => { const b = document.getElementById('sf-ocr'); return b && !b.hidden && !/Reading the photo/.test(b.textContent); }, null, ms, 'safety card read');
  const ticketCount = async (wid) => (await q('select count(*)::int as n from tickets where worker_id=$1', [wid]))[0].n;

  await go(A.p, '#/ticket/new?worker=' + wes, 'form[data-form=sf-ticket]');
  await shot(A.p, 'sf-ocr-before-fill', true);
  const nBefore = await ticketCount(wes);
  await A.p.setInputFiles('form[data-form=sf-ticket] input[data-sf-file=card]', card('h2s-alive-wes.png'));
  await A.p.waitForSelector('#sf-ocr:not([hidden])');
  await sfOcrDone(A.p);
  ok(await A.p.evaluate(() => {
    const f = document.querySelector('form[data-form=sf-ticket]');
    const box = document.getElementById('sf-ocr');
    return f.elements.ticket_type.value === 'H2S Alive'
      && f.elements.issuer.value === 'Energy Safety Canada'
      && f.elements.ticket_number.value === 'H2S-88421'
      && f.elements.issued_on.value === '2024-03-14'
      && f.elements.expires_on.value === '2027-03-14'
      && /Filled from photo, please check/.test(box.textContent)
      && /Nothing is saved until you press Save/.test(box.textContent)
      && document.querySelectorAll('form[data-form=sf-ticket] label.ocr-filled').length >= 4;
  }), 'admin add: H2S card pre-fills type, issuer, number and dates, highlights fields, and asks the user to check');
  ok((await ticketCount(wes)) === nBefore, 'reading a card does not save a ticket until the user taps Save');
  await shot(A.p, 'sf-ocr-after-fill', true);

  await A.p.click('#sf-ocr [data-act=sf-ocr-undo]');
  ok(await A.p.evaluate(() => {
    const f = document.querySelector('form[data-form=sf-ticket]');
    return f.elements.ticket_number.value === '' && f.elements.issuer.value === '' && f.elements.issued_on.value === '' && f.elements.expires_on.value === '';
  }), 'Undo autofill clears the fields filled from the photo');

  await go(A.p, '#/tickets', 'h1');
  await A.p.evaluate(() => { Object.keys(sessionStorage).forEach(k => { if (k.indexOf('fleet-draft:') === 0) sessionStorage.removeItem(k); }); });
  await go(A.p, '#/ticket/new?worker=' + wes, 'form[data-form=sf-ticket]');
  if (await A.p.$('.draft-note [data-act=draft-discard]')) await A.p.click('.draft-note [data-act=draft-discard]');
  await A.p.waitForSelector('form[data-form=sf-ticket] [name=ticket_type]');
  await A.p.fill('form[data-form=sf-ticket] [name=issuer]', 'I already typed this');
  await A.p.setInputFiles('form[data-form=sf-ticket] input[data-sf-file=card]', card('first-aid-stjohn.png'));
  await A.p.waitForSelector('#sf-ocr:not([hidden])');
  await sfOcrDone(A.p);
  ok(await A.p.evaluate(() => {
    const f = document.querySelector('form[data-form=sf-ticket]');
    const lab = f.elements.expires_on.closest('label');
    return f.elements.ticket_type.value === 'Standard First Aid & CPR'
      && f.elements.ticket_number.value === 'SJA-99210'
      && f.elements.issued_on.value === '2024-11-02'
      && f.elements.expires_on.value === '2027-11-02'
      && lab.classList.contains('ocr-check')
      && /estimated/.test(lab.getAttribute('data-ocr-note') || '')
      && f.elements.issuer.value === 'I already typed this'
      && /Left alone/.test(document.getElementById('sf-ocr').textContent);
  }), 'First Aid card estimates a 3-year expiry, marks it estimated, and leaves a field the admin already typed');
  await shot(A.p, 'sf-ocr-estimated', true);
  ok((await ticketCount(wes)) === nBefore, 'estimated autofill still does not save until Save');

  await syncNow(E.p);
  await go(E.p, '#/ticket/new?other=1', 'form[data-form=sf-ticket]');
  await E.p.setInputFiles('form[data-form=sf-ticket] input[data-sf-file=card]', card('wilderness-other.png'));
  await E.p.waitForSelector('#sf-ocr:not([hidden])');
  await sfOcrDone(E.p);
  ok(await E.p.evaluate(() => {
    const f = document.querySelector('form[data-form=sf-ticket]');
    const box = document.getElementById('sf-ocr');
    return f.elements.ticket_type.value === 'Other'
      && f.elements.title.value === 'Wilderness First Aid'
      && f.elements.ticket_number.value === 'WFA-3301'
      && f.elements.issuer.value === 'Canadian Red Cross'
      && /Jane Doe/.test(box.textContent)
      && /Wes Worker/.test(box.textContent)
      && /Filled from photo, please check/.test(box.textContent);
  }), 'employee other-ticket form: unknown course fills the title, warns when the name on the card is not the worker');
  ok((await ticketCount(wes)) === nBefore, 'employee other-ticket OCR does not save on its own');

  await go(E.p, '#/ticket/new?type=' + encodeURIComponent('TDG (Transportation of Dangerous Goods)'), 'form[data-form=sf-ticket]');
  ok(await E.p.evaluate(() => document.querySelector('form[data-form=sf-ticket] [name=ticket_type]').value === 'TDG (Transportation of Dangerous Goods)'), 'employee required-tile add form still opens on TDG');
  await E.p.setInputFiles('form[data-form=sf-ticket] input[data-sf-file=card]', card('tdg-ddmmyyyy.png'));
  await E.p.waitForSelector('#sf-ocr:not([hidden])');
  await sfOcrDone(E.p);
  ok(await E.p.evaluate(() => {
    const f = document.querySelector('form[data-form=sf-ticket]');
    return f.elements.ticket_type.value === 'TDG (Transportation of Dangerous Goods)'
      && f.elements.ticket_number.value === 'TDG-2024-551'
      && f.elements.issued_on.value === '2023-11-15'
      && f.elements.expires_on.value === '2026-11-15'
      && /Filled from photo, please check/.test(document.getElementById('sf-ocr').textContent);
  }), 'employee required-tile add: TDG card fills number and DD/MM/YYYY dates');

  await go(A.p, '#/tickets', 'h1');
  await A.p.evaluate(() => { Object.keys(sessionStorage).forEach(k => { if (k.indexOf('fleet-draft:') === 0) sessionStorage.removeItem(k); }); });
  await go(A.p, '#/ticket/new?worker=' + wes, 'form[data-form=sf-ticket]');
  if (await A.p.$('.draft-note [data-act=draft-discard]')) await A.p.click('.draft-note [data-act=draft-discard]');
  await A.p.waitForSelector('form[data-form=sf-ticket] [name=ticket_type]');
  ok(await A.p.evaluate(() => {
    const f = document.querySelector('form[data-form=sf-ticket]');
    return !f.elements.ticket_number.value && !f.elements.issuer.value && !f.elements.issued_on.value;
  }), 'admin add form is empty after discarding a previous unsaved draft');
  await A.p.setInputFiles('form[data-form=sf-ticket] input[data-sf-file=card]', { name: 'whmis-wes.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(card('whmis-wes.pdf')) });
  await A.p.waitForSelector('#sf-ocr:not([hidden])');
  await sfOcrDone(A.p);
  const pdfGot = await A.p.evaluate(() => {
    const f = document.querySelector('form[data-form=sf-ticket]');
    const box = document.getElementById('sf-ocr');
    return { type: f.elements.ticket_type.value, number: f.elements.ticket_number.value, issuer: f.elements.issuer.value, issued: f.elements.issued_on.value, exp: f.elements.expires_on.value, check: f.elements.expires_on.closest('label').classList.contains('ocr-check'), box: box ? box.textContent : '' };
  });
  ok(pdfGot.type === 'WHMIS 2015' && pdfGot.number === 'WHM-44109' && pdfGot.issued === '2024-11-12' && pdfGot.exp === '2027-11-12' && pdfGot.check, 'a simple text PDF of a WHMIS card fills the admin form, with estimated expiry — ' + JSON.stringify(pdfGot));
  ok((await ticketCount(wes)) === nBefore, 'PDF autofill does not save until Save');


  // ---------- wallet cards (list visibility + employee sign/save) ----------
  const wcWes = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
  const wcOwn = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';
  const empPath = 'wallet-cards/' + wes + '/' + wcWes + '-employer.pdf';
  const prevPath = 'wallet-cards/' + wes + '/' + wcWes + '-front.png';
  const signedPrevPath = 'wallet-cards/' + wes + '/' + wcWes + '-front-signed-line.png';
  const empPdf = fs.readFileSync(__dirname + '/fixtures/safety-cards/whmis-wes.pdf');
  const prevPng = fs.readFileSync(__dirname + '/fixtures/safety-cards/wallet-hos-front.png');
  const storeRoot = (process.env.FAKE_STORAGE_DIR || '/tmp/fake-storage') + '/safety-files/';
  fs.mkdirSync(require('path').dirname(storeRoot + empPath), { recursive: true });
  fs.writeFileSync(storeRoot + empPath, empPdf);
  fs.writeFileSync(storeRoot + prevPath, prevPng);
  await db.query("insert into storage.objects(bucket_id, name, owner, metadata) values ('safety-files',$1,$2,$3), ('safety-files',$4,$2,$5)", [empPath, owner, { size: empPdf.length, mimetype: 'application/pdf' }, prevPath, { size: prevPng.length, mimetype: 'image/png' }]);
  await db.query("insert into public.wallet_cards(id, worker_id, title, status, employer_file_path, employer_signed_by, employer_signed_at, created_by, preview_path) values ($1,$2,'Alberta Hours of Service','awaiting_driver',$5,$3, now(), $3, $6), ($4,$3,'Wildlife Awareness','awaiting_driver',null,$3, now(), $3, null)", [wcWes, wes, owner, wcOwn, empPath, prevPath]);
  await syncNow(A.p); await syncNow(E.p);
  await go(A.p, '#/wallet-cards/admin', '#wc-admin-stats');
  ok(await A.p.evaluate(() => /2/.test(document.querySelector('#wc-admin-stats').textContent) && /Awaiting driver/.test(document.body.innerText) && /Wes Worker/.test(document.body.innerText) && /Olivia Owner/.test(document.body.innerText) && /Wildlife Awareness/.test(document.body.innerText) && /Alberta Hours of Service/.test(document.body.innerText)),
    'admin wallet status view lists every worker\'s cards');
  await go(E.p, '#/wallet-cards', '#wc-waiting');
  ok(await E.p.evaluate(() => {
    const wait = document.getElementById('wc-waiting');
    const titles = [...wait.querySelectorAll('.bd-title')].map(el => el.textContent.trim());
    return titles.includes('Alberta Hours of Service') && !titles.includes('Wildlife Awareness') && !/Olivia Owner/.test(document.body.innerText);
  }), 'a driver wallet list shows only their own awaiting cards');
  await go(E.p, '#/wallet-cards/' + wcOwn, 'h1');
  ok(await E.p.evaluate(() => !document.getElementById('sign-form') && (/Admins only|Forbidden|do not have permission|Sign my wallet cards/.test(document.body.innerText) || !/Wildlife Awareness/.test(document.body.innerText))),
    'a driver cannot open another worker\'s wallet card to sign it');
  await go(E.p, '#/wallet-cards/' + wcWes, '#sign-form');
  ok(await E.p.evaluate(() => !!document.getElementById('sign-form') && !!document.getElementById('sig-wallet') && !!document.getElementById('sig-attest')),
    'a driver can open the signature pad on their own awaiting card');
  await E.p.setViewportSize({ width: 1280, height: 900 });
  await go(E.p, '#/wallet-cards/' + wcWes, '#sign-form');
  await shot(E.p, 'wallet-sign-01-pad', true);
  await E.p.setViewportSize({ width: 390, height: 844 });
  await go(E.p, '#/wallet-cards/' + wcWes, '#sign-form');
  await until(E.p, () => { const img = document.getElementById('wc-preview'); return !!(img && img.complete && img.naturalWidth > 0); }, null, 15000, 'unsigned wallet preview');
  ok(await E.p.evaluate(() => !!document.getElementById('wc-save-device') && /Save to device/.test(document.getElementById('wc-save-device').textContent)),
    'Save to device is available on the unsigned card view');
  await shot(E.p, 'wallet-stamp-01-before-phone', false);
  await shot(E.p, 'wallet-sign-02-pad-phone', true);
  await sign(E.p, '#sig-wallet');
  await E.p.check('#sig-attest');
  await shot(E.p, 'wallet-sign-03-ready-phone', true);
  await E.p.click('#sig-save');
  await E.p.waitForSelector('#signed-box', { timeout: 20000 });
  ok(await E.p.evaluate(() => !!document.getElementById('signed-box') && /Fully signed/.test(document.body.innerText)),
    'after Sign & save the driver sees the card as fully signed');
  await until(E.p, (path) => {
    const img = document.getElementById('wc-preview');
    return !!(img && img.getAttribute('data-src') === path && img.complete && img.naturalWidth > 0);
  }, signedPrevPath, 15000, 'signed wallet preview');
  ok(await E.p.evaluate(() => !!document.getElementById('wc-save-device') && /Save to device/.test(document.getElementById('wc-save-device').textContent) && document.getElementById('wc-preview')),
    'the signed card shows the stamped picture and a Save to device button');
  await E.p.evaluate(() => window.scrollTo(0, 0));
  await E.p.locator('#wc-preview').scrollIntoViewIfNeeded();
  await shot(E.p, 'wallet-stamp-02-signed-phone', false);
  await E.p.locator('#wc-save-device').scrollIntoViewIfNeeded();
  await shot(E.p, 'wallet-stamp-03-save-phone', false);
  await shot(E.p, 'wallet-sign-04-signed-phone', true);
  await syncNow(E.p);
  const signedRow = (await q("select status, driver_signed_by, driver_attested, signed_file_path, sha256 from public.wallet_cards where id=$1", [wcWes]))[0];
  ok(signedRow && signedRow.status === 'fully_signed' && signedRow.driver_signed_by === wes && signedRow.driver_attested && signedRow.signed_file_path === 'wallet-cards/' + wes + '/' + wcWes + '-signed.pdf' && signedRow.sha256,
    'the signed wallet card is accepted by the server (fully_signed, attested, signed PDF path)');
  ok((await q("select count(*)::int n from storage.objects where bucket_id='safety-files' and name=$1", [signedRow.signed_file_path]))[0].n === 1,
    'the signed PDF is in the private safety-files bucket');
  const previewRow = (await q("select preview_path from public.wallet_cards where id=$1", [wcWes]))[0];
  ok(previewRow && previewRow.preview_path === prevPath,
    'signing keeps the original unsigned preview_path (signed picture is a new file)');
  ok((await q("select count(*)::int n from storage.objects where bucket_id='safety-files' and name=$1", [prevPath]))[0].n === 1,
    'the original unsigned card picture is still in storage');
  ok((await q("select count(*)::int n from storage.objects where bucket_id='safety-files' and name=$1", [signedPrevPath]))[0].n === 1,
    'the signed card picture is in the private safety-files bucket');
  ok(await E.p.evaluate((paths) => {
    return Promise.all([__fleet.store.getFile(paths.orig), __fleet.store.getFile(paths.signed)]).then(([a, b]) => !!(a && a.data && b && b.data && b.data.byteLength > 0 && a.data.byteLength > 0));
  }, { orig: prevPath, signed: signedPrevPath }),
    'the original and signed card pictures are both kept locally');
  ok(await E.p.evaluate(() => (__fleet.store.rejected() || []).length === 0),
    'signing the wallet card does not land on the rejected Sync list');
  const [saved] = await Promise.all([
    E.p.waitForEvent('download', { timeout: 10000 }),
    E.p.click('#wc-save-device')
  ]);
  ok(saved.suggestedFilename() === 'WalletCard_Wes_Worker_Alberta_Hours_of_Service.png',
    'Save to device names the file WalletCard_<worker>_<card>.png — ' + saved.suggestedFilename());
  await E.p.setViewportSize({ width: 1280, height: 900 });
  await go(E.p, '#/wallet-cards/' + wcWes, '#signed-box');
  await shot(E.p, 'wallet-sign-05-signed', true);

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log(`\nALL ${passed} SAFETY BROWSER CHECKS PASSED`);
})().catch(e => { console.error(e); process.exit(1); });
