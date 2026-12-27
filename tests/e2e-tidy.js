// Tidy pass (Dec 3): phone header fits, dates stay on one line, Workers summary strip, and the
// "Add a charge" / ✕ buttons on the other-charges editor work. Self-contained (own owner account).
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

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  await db.query("delete from storage.objects; truncate public.training_records, public.tickets, public.worker_records, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const c = await browser.newContext({ viewport: { width: 473, height: 860 }, isMobile: true, hasTouch: true });
  const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept());
  await go(p, '', 'form[data-form=login]'); await p.click('text=Create an account');
  await p.fill('form[data-form=signup] [name=name]', 'Chad Gross'); await p.fill('form[data-form=signup] [name=email]', 'chad@tidy.test'); await p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await p.click('form[data-form=signup] button'); await p.waitForSelector('text=Reminders'); await synced(p);
  await p.goto(APP + '#/settings'); await p.click('[data-act=load-examples]'); await p.waitForSelector('text=EXAMPLE data loaded'); await synced(p);

  // 1. header: nothing wider than the phone; company name fully visible; View as lives in the menu
  for (const h of ['#/', '#/workers', '#/units', '#/tickets', '#/compliance', '#/load-rates']) {
    await go(p, h, '.topbar'); await wait(300);
    const m = await p.evaluate(() => { const b = document.querySelector('.brand span'); return { sw: document.documentElement.scrollWidth, iw: innerWidth, clipped: b.scrollWidth > b.clientWidth, toggle: getComputedStyle(document.querySelector('.topbar .view-as')).display }; });
    ok(m.sw <= m.iw && !m.clipped && m.toggle === 'none', 'phone header fits and shows the full company name on ' + h + ' (' + m.sw + '/' + m.iw + ')');
  }
  ok(await p.evaluate(() => !!document.querySelector('nav#nav #nav-view-as-employee')), 'the Admin / Employee switch is still in the menu on phones');
  await p.click('[data-act=menu]');
  await p.waitForSelector('nav#nav.open .view-as');
  ok(await p.evaluate(() => {
    const box = document.querySelector('nav#nav .view-as');
    if (!box) return false;
    const h = box.getBoundingClientRect().height;
    return h > 40 && h < 120;
  }), 'the View as box in the phone menu is only as tall as the label and buttons');
  await p.click('[data-act=menu]'); // close the drawer
  const wide = await browser.newContext({ viewport: { width: 1280, height: 800 } }); const dp = await wide.newPage();
  await go(dp, '', 'form[data-form=login]'); await dp.fill('form[data-form=login] [name=email]', 'chad@tidy.test'); await dp.fill('form[data-form=login] [name=password]', 'OwnerPass1!'); await dp.click('form[data-form=login] button');
  await dp.waitForSelector('.topbar #view-as-employee');
  ok(await dp.evaluate(() => getComputedStyle(document.querySelector('.topbar .view-as')).display !== 'none'), 'the View as switch is still in the top bar on desktop');
  await wide.close();

  // 2. dates and unit numbers do not break across lines
  const ids = await p.evaluate(() => Object.values(__fleet.store.data.profiles)[0].id);
  await db.query("insert into tickets(worker_id,ticket_type,title,issued_on,expires_on) values($1,'WHMIS 2015','WHMIS 2015','2026-01-01','2028-02-04')", [ids]);
  await db.query("insert into training_records(worker_id,title,completed_on,expires_on,source) values($1,'Fire Safety','2025-03-21','2028-03-21','manual')", [ids]);
  await ctl('up'); await syncNow(p);
  await go(p, '#/tickets', 'tr[data-ticket]');
  ok(await p.evaluate(() => { const td = document.querySelector('tr[data-ticket] td.nw'); return !!td && getComputedStyle(td).whiteSpace === 'nowrap' && td.getBoundingClientRect().height < 80; }), 'ticket expiry dates stay on one line');
  await go(p, '#/training', 'tr[data-record]');
  ok(await p.evaluate(() => [...document.querySelectorAll('tr[data-record] td.nw')].length >= 2), 'training completed / renew-by dates stay on one line');
  await go(p, '#/units', 'form[data-form=unit-filter]');
  ok(await p.evaluate(() => { const bs = [...document.querySelectorAll('.card.table-wrap tbody a[href^="#/unit/"] b')]; return bs.length > 0 && bs.every(b => getComputedStyle(b).whiteSpace === 'nowrap' && b.getBoundingClientRect().height < 30); }), 'unit numbers (EX-101) stay on one line in the Units list');

  // 3. Workers list summary strip
  await go(p, '#/workers', '#workers-summary');
  ok(await p.evaluate(() => { const s = document.getElementById('workers-summary'); return /^\d+ workers?/.test(s.textContent.trim()) && /team compliance/.test(s.textContent) && !!s.querySelector('.pct'); }), 'Workers list shows the worker count and team compliance bar');
  ok(await p.evaluate(() => { const n = document.querySelectorAll('tr[data-worker]').length; return document.querySelector('#workers-summary .ws-n b').textContent === String(n); }), 'the worker count matches the rows');

  // 4. other charges: Add a charge / remove
  await go(p, '#/load-rate/new', '#rc_list');
  const rows = () => p.evaluate(() => document.querySelectorAll('#rc_list .lt-oc-row').length);
  ok(await rows() === 1, 'starts with one empty charge row');
  await p.click('#rc_add'); await p.click('#rc_add');
  ok(await rows() === 3, 'Add a charge adds rows');
  const names = await p.evaluate(() => [...document.querySelectorAll('#rc_list .lt-oc-row')].map(r => r.querySelector('input').name));
  ok(JSON.stringify(names) === JSON.stringify(['rc_name_0', 'rc_name_1', 'rc_name_2']), 'new rows are numbered in order (' + names.join(',') + ')');
  await p.fill('[name=customer]', 'Tidy Haul');
  const fill = async (i, n, a, u, auto) => { await p.fill('[name=rc_name_' + i + ']', n); await p.fill('[name=rc_amount_' + i + ']', a); await p.selectOption('[name=rc_unit_' + i + ']', u); if (auto) await p.check('[name=rc_auto_' + i + ']'); };
  await fill(0, 'Disposal', '25', 'flat', true); await fill(1, 'Pad', '10', 'hour', false); await fill(2, 'Toll', '5', 'ticket', false);
  await p.click('#rc_list .lt-oc-row:nth-child(2) [data-act=lt-oc-remove]');
  ok(await rows() === 2, 'the ✕ button removes that row');
  const after = await p.evaluate(() => [...document.querySelectorAll('#rc_list .lt-oc-row')].map(r => r.querySelector('input').name + '=' + r.querySelector('input').value));
  ok(after.join('|') === 'rc_name_0=Disposal|rc_name_1=Toll', 'the right row went and the rest were renumbered (' + after.join(', ') + ')');
  await p.click('#lr-form button:has-text("Save rate")'); await p.waitForSelector('#lr-table'); await synced(p);
  const cr = (await db.query("select other_charges from customer_rates where customer_key='tidy haul'")).rows[0];
  ok(cr && cr.other_charges.length === 2 && cr.other_charges[0].name === 'Disposal' && cr.other_charges[0].auto === true && cr.other_charges[1].name === 'Toll' && cr.other_charges[1].unit === 'ticket', 'both charges saved on the customer rate (' + JSON.stringify(cr && cr.other_charges) + ')');
  await go(p, '#/load-rate/' + (await db.query("select id from customer_rates where customer_key='tidy haul'")).rows[0].id, '#rc_list');
  await p.click('#rc_list .lt-oc-row:nth-child(1) [data-act=lt-oc-remove]'); await p.click('#rc_list .lt-oc-row:nth-child(1) [data-act=lt-oc-remove]');
  ok(await rows() === 1 && await p.evaluate(() => document.querySelector('#rc_list [name=rc_name_0]').value === ''), 'removing the last row leaves one empty row');

  ok(errors.length === 0, 'no page errors (' + errors.join('; ') + ')');
  console.log('\n' + passed + ' tidy checks passed');
  await browser.close(); await db.end(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
