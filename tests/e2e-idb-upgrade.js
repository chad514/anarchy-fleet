// Regression: a device that still has the v40 IndexedDB schema (version 11, no
// driver_pay stores) must upgrade in place when this code loads — no wiped data
// or outbox, sync must run, and the driver Home pay tiles must render.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788';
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

// Stores a v40 (pre-driver-pay) device had. IndexedDB version was 11.
const V40_STORES = ['profiles', 'settings', 'units', 'maintenance_schedules', 'maintenance_logs', 'maintenance_log_costs', 'inspections', 'defects', 'defect_repair_costs', 'driver_equipment', 'binder_docs', 'load_tickets', 'customer_rates', 'customer_axle_rates', 'lane_rates', 'lane_location_hints', 'load_ticket_rates',
  'worker_records', 'tickets', 'documents', 'bulletins', 'acknowledgements', 'meetings', 'hazard_assessments', 'incidents', 'corrective_actions', 'courses', 'course_keys', 'course_attempts', 'training_records', 'wallet_cards'];

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };

  const A = await mk({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dan@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dan Driver'); await syncNow(A.p);
  const dan = (await q("select id from profiles where email='dan@anarchy.test'"))[0].id;
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry,driver_id,notes) values ('03','truck','International',2011,$1,$1,$1,$2,'on the truck')", [addDays(200), dan]);
  const unit = (await q("select * from units where unit_number='03'"))[0];
  await syncNow(A.p);

  // Keep a local unit edit as evidence the v40 row survived the upgrade.
  // The pending outbox row must be something a driver can actually push
  // (employees cannot update units under RLS).
  const crypto = require('crypto');
  const pendingNotes = 'pending edit from v40 outbox';
  const pendingTicketId = crypto.randomUUID();
  const pendingTicketNotes = 'pending ticket from v40 outbox';
  const nowIso = new Date().toISOString();
  const seed = {
    stores: V40_STORES,
    settings: { id: 'company', company_name: 'Anarchy Logistics Ltd', primary_color: '#ac322e', header_color: '#2b2b2b', deleted: false, updated_at: nowIso },
    profile: { id: dan, email: 'dan@anarchy.test', full_name: 'Dan Driver', role: 'employee', active: true, deleted: false, updated_at: nowIso },
    unit: Object.assign({}, unit, { notes: pendingNotes, updated_at: nowIso, deleted: false }),
    ticket: {
      id: pendingTicketId, worker_id: dan, ticket_type: 'H2S Alive', title: 'H2S Alive',
      issuer: 'Energy Safety Canada', notes: pendingTicketNotes, expires_on: addDays(200),
      photo_paths: [], verified: false, deleted: false, created_by: dan, created_at: nowIso, updated_at: nowIso
    },
    outbox: { key: 'tickets:' + pendingTicketId, table: 'tickets', id: pendingTicketId, op: 'upsert', at: nowIso, seq: Date.now() }
  };

  const D = await mk();
  await D.p.addInitScript(function (seed) {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open('fleet-sync', 11);
      req.onupgradeneeded = function () {
        var d = req.result;
        seed.stores.forEach(function (t) { if (!d.objectStoreNames.contains(t)) d.createObjectStore(t, { keyPath: 'id' }); });
        if (!d.objectStoreNames.contains('outbox')) d.createObjectStore('outbox', { keyPath: 'key' });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'k' });
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'path' });
      };
      req.onsuccess = function () {
        var db = req.result;
        if (db.objectStoreNames.contains('driver_pay_settings') || db.version !== 11) {
          db.close();
          reject(new Error('seed expected a v40 IDB (version 11, no pay stores); got version ' + db.version));
          return;
        }
        var tx = db.transaction(['units', 'profiles', 'settings', 'tickets', 'outbox'], 'readwrite');
        tx.objectStore('settings').put(seed.settings);
        tx.objectStore('profiles').put(seed.profile);
        tx.objectStore('units').put(seed.unit);
        tx.objectStore('tickets').put(seed.ticket);
        tx.objectStore('outbox').put(seed.outbox);
        tx.oncomplete = function () { db.close(); resolve(); };
        tx.onerror = function () { reject(tx.error); };
      };
      req.onerror = function () { reject(req.error); };
    });
  }, seed);

  await go(D.p, '', 'form[data-form=login]');
  await D.p.waitForFunction(() => window.__fleet && __fleet.store && __fleet.store.db, null, { timeout: 20000 });
  const afterInit = await D.p.evaluate(({ unitId, ticketId }) => {
    const db = __fleet.store.db;
    const names = [];
    for (let i = 0; i < db.objectStoreNames.length; i++) names.push(db.objectStoreNames.item(i));
    const u = (__fleet.store.list('units') || []).find(x => x.id === unitId) || (__fleet.store.data.units || {})[unitId];
    const tk = (__fleet.store.list('tickets') || []).find(x => x.id === ticketId) || ((__fleet.store.data.tickets || {})[ticketId]);
    return {
      version: db.version,
      expected: (window.FleetSync && FleetSync.IDB_VERSION) || null,
      hasPay: names.indexOf('driver_pay_settings') >= 0,
      hasLanes: names.indexOf('driver_line_haul_lanes') >= 0,
      hasExtras: names.indexOf('driver_customer_pay_rates') >= 0,
      hasOutboxStore: names.indexOf('outbox') >= 0,
      unitNotes: u && u.notes,
      unitNumber: u && u.unit_number,
      ticketNotes: tk && tk.notes,
      outbox: Object.keys(__fleet.store.outbox),
      error: (__fleet.store.state && __fleet.store.state.error) || null,
      phase: __fleet.store.state && __fleet.store.state.phase,
      body: document.body.innerText
    };
  }, { unitId: unit.id, ticketId: pendingTicketId });
  ok(afterInit.version === afterInit.expected && afterInit.expected >= 13, 'upgrade bumped IndexedDB to ' + afterInit.version + ' (IDB_VERSION ' + afterInit.expected + ')');
  ok(afterInit.hasPay && afterInit.hasLanes && afterInit.hasExtras, 'upgrade created driver_pay_settings, driver_line_haul_lanes and driver_customer_pay_rates without wiping the DB');
  ok(afterInit.unitNumber === '03' && afterInit.unitNotes === pendingNotes, 'existing unit data survived the upgrade: ' + JSON.stringify({ n: afterInit.unitNumber, notes: afterInit.unitNotes }));
  ok(afterInit.ticketNotes === pendingTicketNotes, 'pending outbox ticket data survived the upgrade');
  ok(afterInit.outbox.indexOf('tickets:' + pendingTicketId) >= 0, 'pending outbox row survived the upgrade');
  ok(!/Storage problem|object stores was not found/i.test(afterInit.body) && !afterInit.error, 'init did not fail or show a storage/sync object-store error');

  await D.p.fill('form[data-form=login] [name=email]', 'dan@anarchy.test');
  await D.p.fill('form[data-form=login] [name=password]', 'Driver123!');
  await D.p.click('form[data-form=login] button');
  await D.p.waitForSelector('#tile-pretrip, #lt-pay-month');
  await syncNow(D.p);
  const afterSync = await D.p.evaluate((ticketId) => {
    const bar = (document.getElementById('sync-text') || {}).textContent || '';
    const main = (document.querySelector('main') || document.body).textContent || '';
    const tk = (__fleet.store.list('tickets') || []).find(t => t.id === ticketId) || ((__fleet.store.data.tickets || {})[ticketId]);
    return {
      phase: __fleet.store.state.phase,
      error: __fleet.store.state.error,
      bar: bar,
      pending: __fleet.store.pendingCount(),
      outbox: Object.keys(__fleet.store.outbox),
      hasTiles: !!(document.getElementById('lt-pay-month') && document.getElementById('tile-pay-loads') && document.getElementById('tile-pay-pct') && document.getElementById('lt-pay-pie')),
      hasEditor: !!document.getElementById('lt-pay-pct-edit'),
      ticketNotes: tk && tk.notes,
      problem: /Sync problem|Storage problem|object stores was not found/i.test(bar + ' ' + main)
    };
  }, pendingTicketId);
  ok(afterSync.phase === 'synced' && !afterSync.error && !afterSync.problem, 'sync ran after the upgrade with no Sync problem (' + afterSync.phase + ' / ' + afterSync.bar + ')');
  ok(afterSync.pending === 0 && afterSync.outbox.length === 0, 'pending outbox was uploaded by sync');
  ok(afterSync.ticketNotes === pendingTicketNotes, 'the pending ticket made it through sync: ' + afterSync.ticketNotes);
  ok((await q('select notes, ticket_type from tickets where id=$1', [pendingTicketId]))[0].notes === pendingTicketNotes, 'server has the outbox ticket after sync');
  ok(afterSync.hasTiles && afterSync.hasEditor, 'driver Home pay tiles, pie, and pay % editor rendered');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log('\nALL ' + passed + ' IDB-UPGRADE CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
