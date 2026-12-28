// Admin Pay page: Deductions list is filtered to the chosen pay period.
// Move takes a row off the current period and it shows on the next period.
// Drivers see only their own deductions, read-only. Local test users only.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const PGHOST = process.env.PGHOST || '/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
const pad = n => String(n).padStart(2, '0');
async function until(page, fn, arg, ms = 20000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) {} await wait(150); }
  throw new Error('Timed out waiting for ' + what);
}
const synced = async p => {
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 25000, 'synced');
};
const go = async (p, hash, sel) => {
  if (!hash) await p.goto(APP);
  else await p.evaluate(h => { location.hash = h; }, hash);
  if (sel) await p.waitForSelector(sel, { timeout: 30000 });
};

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_pay_deductions, public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (who, email, pw) => { await go(who.p, '', 'form[data-form=login]'); await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button'); await who.p.waitForSelector('.tabbar', { timeout: 30000 }); await synced(who.p); };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Pat Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dana Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'dana@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Dana Driver'); await synced(A.p);
  const bid = (await q("select id from profiles where email='dana@anarchy.test'"))[0].id;
  await db.query("insert into driver_pay_settings (driver_id, pay_percent) values ($1, 27)", [bid]);

  const now = new Date(), ym = now.getFullYear() + '-' + pad(now.getMonth() + 1);
  const ny = now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear();
  const nm = now.getMonth() === 11 ? 1 : now.getMonth() + 2;
  const nym = ny + '-' + pad(nm);
  const P1 = ym + '-01', P16 = ym + '-16', N1 = nym + '-01';
  const fut = new Date(now.getFullYear() + 1, 0, 1);
  await db.query("insert into units (unit_number,type,make,year,insurance_expiry,registration_expiry,cvip_expiry) values ('05','truck','Kenworth',2014,$1,$1,$1)", [fut.toISOString().slice(0, 10)]);
  const unit = (await q("select id from units where unit_number='05'"))[0].id;
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, status) values ($1,$2,'PD-01',$3,'Kelt','A','B',10,1,'submitted')", [bid, ym + '-08', unit]);

  const addDed = async (amount, note, period) => {
    await go(A.p, '#/driver-pay/' + bid + '?month=' + ym, '#ded-add');
    await A.p.fill('#ded-add [name=amount]', amount);
    await A.p.selectOption('#ded-add select[name=type]', 'Fuel card');
    await A.p.fill('#ded-add [name=note]', note);
    await A.p.selectOption('#ded-add select[name=pay_period_start]', period);
    await A.p.click('#ded-add-btn');
    await until(A.p, n => document.body.innerText.indexOf('Deduction added') >= 0, null, 15000, 'added ' + note);
    await synced(A.p);
  };
  await addDed('100.00', 'TEST period A', P1);
  await addDed('50.25', 'TEST period B', P16);
  await addDed('12.00', 'TEST next month', N1);

  const listNotes = () => A.p.evaluate(() => [...document.querySelectorAll('#ded-list .ded-item .ded-top b:first-child')].map(b => b.textContent));
  const pickPart = async (part) => {
    await go(A.p, '#/driver-pay/' + bid + '?month=' + ym + (part === 'month' ? '' : '&part=' + part), '#lt-deductions');
    await until(A.p, p => document.getElementById('lt-deductions') && document.getElementById('lt-deductions').getAttribute('data-part') === p, part, 15000, 'part ' + part);
  };

  await pickPart('1-15');
  let notes = await listNotes();
  ok(notes.length === 1 && /TEST period A/.test(notes[0]) && !notes.some(t => /TEST period B|TEST next month/.test(t)), '1st-15th list shows only that period (' + notes.join(' | ') + ')');
  ok(await A.p.evaluate(() => document.querySelector('#lt-pay-stmt-pick select[name=part]').value) === '1-15', 'Period picker matches the 1st-15th list');

  await pickPart('16-end');
  notes = await listNotes();
  ok(notes.length === 1 && /TEST period B/.test(notes[0]) && !notes.some(t => /TEST period A|TEST next month/.test(t)), '16th-end list shows only that period (' + notes.join(' | ') + ')');

  await pickPart('month');
  notes = await listNotes();
  ok(notes.length === 2 && notes.some(t => /TEST period A/.test(t)) && notes.some(t => /TEST period B/.test(t)) && !notes.some(t => /TEST next month/.test(t)), 'whole month lists both halves of this month and hides next month (' + notes.join(' | ') + ')');

  await pickPart('1-15');
  const idA = (await q("select id from driver_pay_deductions where note='TEST period A' and deleted=false"))[0].id;
  await A.p.click('#ded-list .ded-item[data-ded="' + idA + '"] [data-act=ded-next]');
  await until(A.p, () => document.body.innerText.indexOf('Deduction moved') >= 0, null, 15000, 'moved A');
  await synced(A.p);
  await until(A.p, () => ![...document.querySelectorAll('#ded-list .ded-item')].some(li => /TEST period A/.test(li.textContent)), null, 10000, 'A gone from 1st-15th');
  notes = await listNotes();
  ok(!notes.some(t => /TEST period A/.test(t)), 'moved deduction disappears from the current period list (' + notes.join(' | ') + ')');
  const moved = (await q("select pay_period_start::text as p from driver_pay_deductions where id=$1", [idA]))[0];
  ok(moved.p === P16, 'Move to next period saved the 16th as the new period (' + moved.p + ')');

  await pickPart('16-end');
  notes = await listNotes();
  ok(notes.some(t => /TEST period A/.test(t)) && notes.some(t => /TEST period B/.test(t)), 'moved deduction shows when viewing the next period (' + notes.join(' | ') + ')');

  // edit amount on the current period, then delete
  const ed = '#ded-list .ded-item[data-ded="' + idA + '"]';
  await A.p.click(ed + ' summary');
  await A.p.fill(ed + ' [name=amount]', '110');
  await A.p.fill(ed + ' [name=note]', 'TEST period A edited');
  await A.p.click(ed + ' button:not([data-act])');
  await until(A.p, () => document.body.innerText.indexOf('Deduction saved') >= 0, null, 15000, 'edited A');
  await synced(A.p);
  const edited = (await q("select amount::float as amount, note from driver_pay_deductions where id=$1", [idA]))[0];
  ok(edited.amount === 110 && edited.note === 'TEST period A edited', 'edit still saves amount and note (' + edited.amount + ', ' + edited.note + ')');
  await pickPart('16-end');
  ok((await listNotes()).some(t => /TEST period A edited/.test(t)), 'edited deduction still listed on its period');

  await A.p.click('#ded-list .ded-item[data-ded="' + idA + '"] [data-act=ded-delete]');
  await until(A.p, () => document.body.innerText.indexOf('Deduction deleted') >= 0, null, 15000, 'deleted A');
  await synced(A.p);
  ok((await q("select deleted from driver_pay_deductions where id=$1", [idA]))[0].deleted === true, 'delete still soft-deletes the deduction');
  await pickPart('16-end');
  ok(!(await listNotes()).some(t => /TEST period A/.test(t)), 'deleted deduction is gone from the period list');

  const D = await mk();
  await login(D, 'dana@anarchy.test', 'Driver123!');
  ok(await D.p.evaluate(id => (__fleet.store.list('driver_pay_deductions') || []).every(r => r.driver_id === id), bid), 'driver phone holds only her own deduction rows');
  await go(D.p, '#/my-pay?month=' + ym + '&part=16-end', '#lt-deductions');
  const mine = await D.p.evaluate(() => ({ txt: document.getElementById('lt-deductions').innerText, edit: !!document.querySelector('#lt-deductions [data-act=ded-next], #ded-add') }));
  ok(/TEST period B/.test(mine.txt) && !/TEST period A/.test(mine.txt) && !mine.edit, 'driver My pay shows own deductions for the chosen period, read-only');
  await go(D.p, '#/driver-pay/' + bid + '?month=' + ym + '&part=16-end', '#lt-deductions');
  ok(await D.p.evaluate(() => /TEST period B/.test(document.getElementById('lt-deductions').innerText) && !document.querySelector('#ded-add')), 'driver opening own driver-pay URL sees own deductions read-only');
  const ownerId = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;
  await go(D.p, '#/driver-pay/' + ownerId, 'h1');
  ok(await D.p.evaluate(() => /Admins only/.test(document.body.innerText) && !document.querySelector('#lt-deductions')), 'driver cannot open another person\'s admin pay page or deductions');
  await db.query('begin'); await db.query('set local role authenticated');
  await db.query("select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)", [bid, JSON.stringify({ sub: bid, role: 'authenticated' })]);
  let drvSeen = null; try { drvSeen = (await db.query('select count(*)::int as n from driver_pay_deductions where not deleted')).rows[0].n; } catch (e) { drvSeen = 'denied'; }
  let drvOther = null; try { drvOther = (await db.query("select count(*)::int as n from driver_pay_deductions where driver_id <> $1", [bid])).rows[0].n; } catch (e) { drvOther = 'denied'; }
  await db.query('rollback');
  ok(drvSeen !== 'denied' && drvSeen >= 1 && (drvOther === 0 || drvOther === 'denied'), 'driver can read own deductions and not another driver\'s (' + drvSeen + ', other ' + drvOther + ')');

  ok(errors.length === 0, 'no page errors: ' + errors.join('; '));
  await browser.close(); await db.end();
  console.log(passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });

function documentHasDed(t) { return /Deductions \(fuel card\)|TEST period|Move to next period/i.test(t || ''); }
