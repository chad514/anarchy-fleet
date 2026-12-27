// Leave unit for drivers. Driver sees his units (picked in My equipment today, or assigned by
// the office), taps Leave unit, confirms, and the unit is no longer his. A driver cannot leave another
// driver's unit (no button, and leave_unit() / direct updates are refused by the database).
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
  await wait(300);
  await synced(p);
};

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); return { c, p }; };
  const login = async (who, email, pw) => {
    await who.p.goto(APP); await who.p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) { } }); await who.p.goto(APP);
    await who.p.waitForSelector('form[data-form=login]');
    await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button');
    await who.p.waitForSelector('.tabbar, #tile-pretrip, #tile-expired', { timeout: 20000 }); await synced(who.p);
  };
  const A = await mk();
  let users = await q('select u.email, p.role from auth.users u join public.profiles p on p.id = u.id');
  const knownAdmin = users.find(u => u.role === 'admin' && (u.email === 'owner@anarchy.test' || u.email === 'sample@anarchy.test'));
  if (users.length && !knownAdmin) {
    // Earlier suite files (lease-op-driver) leave chad@, whose password this file does not know.
    await db.query("delete from storage.objects; truncate public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
    users = [];
  }
  if (!users.length) {
    await A.p.goto(APP); await A.p.waitForSelector('form[data-form=login]'); await A.p.click('text=Create an account');
    await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
    await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders');
  } else {
    const admin = users.find(u => u.role === 'admin' && u.email === 'owner@anarchy.test') || users.find(u => u.role === 'admin' && u.email === 'sample@anarchy.test');
    if (!admin) throw new Error('no admin test account: ' + JSON.stringify(users));
    A.adminEmail = admin.email; await login(A, admin.email, admin.email === 'owner@anarchy.test' ? 'OwnerPass1!' : 'SamplePass1!');
  }
  for (const [n, e] of [['Dan Driver', 'dan@anarchy.test'], ['Sam Hauler', 'sam@anarchy.test']]) {
    if ((await q('select 1 from profiles where email=$1', [e])).length) continue;
    await A.p.goto(APP + '#/users'); await A.p.waitForSelector('form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await syncNow(A.p);
  }
  const id = async e => (await q('select id from profiles where email=$1', [e]))[0].id;
  const dan = await id('dan@anarchy.test'), sam = await id('sam@anarchy.test');

  // demo fleet: Dan picked truck L-01 + trailer L-T1 today; L-02 is assigned to Dan by the office; Sam picked L-03 and L-04 is assigned to Sam
  await db.query("delete from driver_equipment where driver_id in ($1,$2)", [dan, sam]);
  await db.query("delete from units where unit_number like 'L-%'");
  const unit = async (no, type, drv) => (await q("insert into units (unit_number, type, make, status, driver_id) values ($1,$2,'Kenworth','active',$3) returning id", [no, type, drv || null]))[0].id;
  const L01 = await unit('L-01', 'truck'), LT1 = await unit('L-T1', 'trailer'), L02 = await unit('L-02', 'truck', dan), L03 = await unit('L-03', 'truck'), L04 = await unit('L-04', 'truck', sam);
  await db.query('insert into driver_equipment (id, driver_id, truck_id, trailer_ids, selected_at) values ($1,$1,$3,array[$4]::uuid[],now()), ($2,$2,$5,array[]::uuid[],now())', [dan, sam, L01, LT1, L03]);
  const urow = async u => (await q('select driver_id, odometer, updated_at from units where id=$1', [u]))[0];
  const erow = async d => (await q('select truck_id, trailer_ids from driver_equipment where driver_id=$1 and not deleted', [d]))[0];

  const D = await mk(); await login(D, 'dan@anarchy.test', 'Driver123!');
  await D.p.goto(APP + '#/'); await D.p.waitForSelector('#my-units-card'); await wait(500);
  const cardText = () => D.p.evaluate(() => (document.getElementById('my-units-card') || {}).textContent || '');
  let ct = await cardText();
  ok(/L-01/.test(ct) && /L-T1/.test(ct) && /L-02/.test(ct), 'driver Home "My units" card lists his picked truck, trailer and office-assigned unit: ' + ct.replace(/\s+/g, ' ').slice(0, 160));
  ok(!/L-03|L-04/.test(ct), "driver Home does not list Sam's units");
  ok(await D.p.evaluate(() => document.querySelectorAll('#my-units-card [data-act=leave-ask]').length === 3), 'each of his units has a Leave unit button');

  // confirmation: cancel changes nothing
  await D.p.click('#my-units-card [data-leave-unit="' + L01 + '"] [data-act=leave-ask]'); await D.p.waitForSelector('#leave-confirm');
  ok(/Leave unit L-01\?/.test(await D.p.textContent('#leave-confirm')), 'tapping Leave unit asks "Leave unit L-01?" first');
  await D.p.click('#leave-no'); await wait(300);
  ok(!(await D.p.$('#leave-confirm')) && (await erow(dan)).truck_id === L01, 'Cancel closes the question and keeps the unit');

  // leave the picked truck
  await D.p.click('#my-units-card [data-leave-unit="' + L01 + '"] [data-act=leave-ask]'); await D.p.waitForSelector('#leave-yes');
  await D.p.click('#leave-yes'); await until(D.p, () => !/L-01/.test((document.getElementById('my-units-card') || {}).textContent || ''), null, 10000, 'L-01 gone');
  await syncNow(D.p);
  let e = await erow(dan);
  ok(e.truck_id === null && e.trailer_ids.length === 1 && e.trailer_ids[0] === LT1, 'after leaving the truck, his equipment pick has no truck and keeps the trailer');
  ok(!/L-01/.test(await cardText()) && /L-T1/.test(await cardText()), 'Home no longer shows L-01 as his; the trailer is still his');

  // leave the office-assigned unit (through leave_unit)
  await D.p.goto(APP + '#/unit/' + L02); await D.p.waitForSelector('[data-act=leave-ask]');
  await D.p.click('[data-act=leave-ask]'); await D.p.waitForSelector('#leave-yes'); await D.p.click('#leave-yes');
  await until(D.p, () => !document.querySelector('[data-act=leave-ask]'), null, 10000, 'leave button gone');
  await syncNow(D.p);
  let r = await urow(L02);
  ok(r.driver_id === null, 'office-assigned unit L-02: driver_id cleared on the server');
  ok(/left unit L-02/i.test(await D.p.evaluate(() => document.body.textContent)), 'a "You left unit L-02" message is shown');

  // leave the trailer from My equipment today
  await D.p.goto(APP + '#/equipment'); await D.p.waitForSelector('#eq-leave-list');
  ok(await D.p.evaluate(id => !!document.querySelector('#eq-leave-list [data-leave-unit="' + id + '"] [data-act=leave-ask]'), LT1), 'My equipment today shows Leave unit beside the trailer');
  await D.p.click('#eq-leave-list [data-leave-unit="' + LT1 + '"] [data-act=leave-ask]'); await D.p.waitForSelector('#leave-yes'); await D.p.click('#leave-yes');
  await wait(800); await syncNow(D.p);
  e = await erow(dan);
  ok(e.truck_id === null && e.trailer_ids.length === 0, 'after leaving the trailer his equipment pick is empty');

  // offline leave, then upload on reconnect
  await db.query('update driver_equipment set truck_id=$2, trailer_ids=array[]::uuid[], selected_at=now() where driver_id=$1', [dan, L01]);
  await db.query('update units set driver_id=$2 where id=$1', [L02, dan]);
  await syncNow(D.p);
  await D.c.setOffline(true); await D.p.evaluate(() => window.dispatchEvent(new Event('offline')));
  await D.p.goto(APP + '#/'); await D.p.waitForSelector('#my-units-card'); await wait(400);
  await D.p.click('#my-units-card [data-leave-unit="' + L02 + '"] [data-act=leave-ask]'); await D.p.waitForSelector('#leave-yes'); await D.p.click('#leave-yes'); await wait(800);
  await D.p.goto(APP + '#/'); await D.p.waitForSelector('#my-units-card');
  ok(!/L-02/.test(await cardText()) && (await urow(L02)).driver_id === dan, 'offline: L-02 is left on the phone while the server still has it');
  await D.p.reload(); await D.p.waitForSelector('#my-units-card'); await wait(500);
  ok(!/L-02/.test(await cardText()), 'offline after reopening the app: L-02 still shows as left');
  await D.c.setOffline(false); await D.p.evaluate(() => window.dispatchEvent(new Event('online'))); await syncNow(D.p); await wait(500);
  ok((await urow(L02)).driver_id === null, 'back online: the offline leave uploaded and L-02 is unassigned on the server');

  // another driver's unit
  await D.p.goto(APP + '#/unit/' + L03); await D.p.waitForSelector('h1'); await wait(400);
  ok(!(await D.p.$('[data-act=leave-ask]')), "Dan sees no Leave unit button on Sam's picked truck L-03");
  await D.p.goto(APP + '#/unit/' + L04); await D.p.waitForSelector('h1'); await wait(400);
  ok(!(await D.p.$('[data-act=leave-ask]')), "Dan sees no Leave unit button on Sam's assigned truck L-04");
  const rpc = (uid, unit, extra) => D.p.evaluate(async ([unit, extra]) => { const r = await __fleet.client.rpc('leave_unit', Object.assign({ p_unit_id: unit }, extra || {})); return { data: r.data, err: r.error && r.error.message }; }, [unit, extra]);
  let x = await rpc(dan, L04);
  ok(x.data === false && (await urow(L04)).driver_id === sam, "leave_unit() called by Dan on Sam's assigned unit does nothing (returns false)");
  x = await rpc(dan, L03);
  ok((await erow(sam)).truck_id === L03, "Dan cannot change Sam's equipment pick");
  const direct = await D.p.evaluate(async u => { const r = await __fleet.client.from('units').update({ driver_id: null }).eq('id', u).select(); return { n: (r.data || []).length, err: r.error && r.error.message }; }, L04);
  ok((await urow(L04)).driver_id === sam, 'a direct units update by a driver is still refused (' + JSON.stringify(direct) + ')');
  const other = await D.p.evaluate(async u => { const r = await __fleet.client.from('units').update({ odometer: 1 }).eq('id', u).select(); return (r.data || []).length; }, L02);
  ok(other === 0, 'drivers still cannot edit unit fields');

  // older offline leave does not undo a newer office assignment
  await db.query('update units set driver_id=$2, updated_at=now() where id=$1', [L02, dan]);
  x = await rpc(dan, L02, { p_left_at: new Date(Date.now() - 3600e3).toISOString() });
  ok(x.data === false && (await urow(L02)).driver_id === dan, 'a leave made offline before the office re-assigned the unit does not clear the newer assignment');
  x = await rpc(dan, L02);
  ok(x.data === true && (await urow(L02)).driver_id === null, 'leave_unit() clears the driver\'s own assignment');
  const anon = await fetch(API + '/rest/v1/rpc/leave_unit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ p_unit_id: L02 }) });
  ok(anon.status === 401 || anon.status === 403 || anon.status === 404, 'signed-out visitors cannot call leave_unit (HTTP ' + anon.status + ')');

  // Sam still has his units
  const Sm = await mk(); await login(Sm, 'sam@anarchy.test', 'Driver123!');
  await Sm.p.goto(APP + '#/'); await Sm.p.waitForSelector('#my-units-card'); await wait(400);
  const st = await Sm.p.evaluate(() => document.getElementById('my-units-card').textContent);
  ok(/L-03/.test(st) && /L-04/.test(st), "Sam still sees his own units L-03 and L-04");

  // Back still works from the unit page after leaving
  await D.p.goto(APP + '#/'); await D.p.waitForSelector('#my-units-card');
  await D.p.goto(APP + '#/unit/' + L01); await D.p.waitForSelector('h1'); await D.p.goBack(); await wait(600);
  ok(await D.p.evaluate(() => location.hash === '' || location.hash === '#/'), 'phone Back from a unit page returns Home');

  ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
  console.log('e2e-leave-unit: ' + passed + ' checks passed');
  await browser.close(); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
