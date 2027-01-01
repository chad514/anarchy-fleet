// Regression: employee-view My pay includes hourly tickets in Total, Hourly, Wait, pie, Hours, and wait hours.
// Same dollar amounts as Chad's December numbers: Cube $7,380, Hourly $7,040, Wait $375, Total $14,795.00, Pay $3,698.75, pie 25%/75%, Hours 34, wait 2.5.
// Tickets are dated in the current month so the Home pay card (this month) still lists them after December.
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
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const pad = n => String(n).padStart(2, '0');
const now = new Date();
const ym = now.getFullYear() + '-' + pad(now.getMonth() + 1);
const day = n => ym + '-' + pad(n);

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(e.message));
  p.on('dialog', d => d.accept());

  await go(p, '', 'form[data-form=login]');
  await p.click('text=Create an account');
  await p.fill('form[data-form=signup] [name=name]', 'Chad Test');
  await p.fill('form[data-form=signup] [name=email]', 'chad-test@anarchy.test');
  await p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await p.click('form[data-form=signup] button');
  await p.waitForSelector('text=Reminders');
  await synced(p);

  const admin = (await q("select id from profiles where email='chad-test@anarchy.test'"))[0].id;
  await db.query("insert into public.driver_pay_settings (driver_id, pay_percent) values ($1, 25)", [admin]);
  await db.query("insert into public.units (unit_number, type, make, year, insurance_expiry, registration_expiry, cvip_expiry, driver_id) values ('03','truck','International',2011,'2027-06-01','2027-06-01','2027-06-01',$1)", [admin]);
  const unit = (await q("select id from units where unit_number='03'"))[0].id;
  await db.query("insert into public.lane_rates (customer, from_location, to_location, basis, rate_m3) values ('Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6','m3',24)");
  await db.query("insert into public.customer_rates (customer, basis, rate_hour, rate_wait, chainup_charge, effective_date, fsc_type, fsc_value) values ('CNRL','both',185,150,100,'2026-01-01','percent',18.7)");
  await db.query("insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, wait_hours, chain_ups, status, source) values ($1,$2,'C-DEC',$3,'Kelt Exploration Ltd','11-31-073-08W6','01-14-072-08W6',307.5,2,0,0,'approved','app')", [admin, day(4), unit]);
  const h1 = (await q("insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, wait_hours, chain_ups, status, source) values ($1,$2,'H-DEC-1',$3,'CNRL','6-3-78-12w6','14-17-77-9w6',null,20,1.5,0,'approved','app') returning id", [admin, day(10), unit]))[0].id;
  const h2 = (await q("insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, hours, wait_hours, chain_ups, status, source) values ($1,$2,'H-DEC-2',$3,'CNRL','6-3-78-12w6','14-17-77-9w6',null,12,1,0,'approved','app') returning id", [admin, day(18), unit]))[0].id;
  await db.query("insert into public.load_ticket_rates (id, source, basis, rate_hour, rate_wait, fsc_type, fsc_value) values ($1,'override','hourly',220,150,'percent',18.7), ($2,'override','hourly',220,150,'percent',18.7)", [h1, h2]);
  await synced(p);

  await p.evaluate(() => { localStorage.setItem('fleet-colour-mode', 'dark'); localStorage.setItem('fleet-view-as', 'employee'); });
  await go(p, '#/my-pay?month=' + ym, '#lt-pay-totals');
  await p.reload();
  await p.waitForSelector('#lt-pay-totals');
  await until(p, () => /\$14,795\.00/.test((document.getElementById('lt-pay-totals') || {}).textContent || ''), null, 15000, 'fixed pay totals');

  const my = await p.evaluate(() => ({
    totals: document.getElementById('lt-pay-totals').textContent.replace(/\s+/g, ' '),
    pie: (document.getElementById('lt-pay-pie') || {}).textContent || '',
    hours: (document.getElementById('lt-pay-hours') || {}).textContent || '',
    waitHours: (document.getElementById('lt-pay-wait-hours') || {}).textContent || '',
    view: localStorage.getItem('fleet-view-as'),
    theme: document.documentElement.getAttribute('data-theme'),
    rates: __fleet.store.list('load_ticket_rates').length,
    own: (__fleet.store.list('driver_ticket_pay') || []).filter(r => r.matched).map(r => ({ pay: +r.driver_pay, base: r.pay_base == null ? null : +r.pay_base, hourly: r.hourly == null ? null : +r.hourly, wait: r.wait == null ? null : +r.wait, cube: r.cube == null ? null : +r.cube })),
    fsc: /FSC|fuel surcharge/i.test(document.querySelector('main').textContent.replace(/pre-FSC/gi, ''))
  }));
  ok(my.view === 'employee' && my.theme === 'dark', 'My pay is open in employee view and dark mode');
  ok(/Cube\$7,380\.00/.test(my.totals.replace(/\s/g, '')) && /Hourly\$7,040\.00/.test(my.totals.replace(/\s/g, '')) && /Wait\$375\.00/.test(my.totals.replace(/\s/g, '')), 'My pay lists Cube $7,380, Hourly $7,040, Wait $375');
  ok(/Total\$14,795\.00/.test(my.totals.replace(/\s/g, '')) && /Pay\(25%\)\$3,698\.75/.test(my.totals.replace(/\s/g, '')), 'My pay Total $14,795.00 and Pay (25%) $3,698.75');
  ok(my.hours === '34' && my.waitHours === '2.5', 'My pay Hours 34 and wait hours 2.5');
  ok(/Driver share \$3,698\.75 \(25%\)/.test(my.pie) && /Truck share \$11,096\.25 \(75%\)/.test(my.pie), 'pie is 25% driver / 75% truck');
  ok(!my.fsc, 'My pay shows no FSC');
  ok(my.own.some(r => r.base === 4625 && r.hourly === 4400 && r.wait === 225) && my.own.some(r => r.base === 2790 && r.hourly === 2640 && r.wait === 150), 'own-pay rows carry hourly ticket pay base, hourly, and wait amounts');

  await go(p, '#/', '#lt-pay-overview');
  const home = await p.evaluate(() => ({
    overview: document.getElementById('lt-pay-overview').textContent.replace(/\s+/g, ' '),
    hours: (document.getElementById('lt-pay-home-hours') || {}).textContent || '',
    waitHours: (document.getElementById('lt-pay-home-wait-hours') || {}).textContent || '',
    cube: (document.getElementById('lt-pay-home-cube') || {}).textContent || '',
    hourly: (document.getElementById('lt-pay-home-hourly') || {}).textContent || '',
    wait: (document.getElementById('lt-pay-home-wait') || {}).textContent || '',
    total: (document.getElementById('lt-pay-home-total') || {}).textContent || '',
    mine: (document.getElementById('lt-pay-home-mine') || {}).textContent || '',
    pie: (document.getElementById('lt-pay-pie') || {}).textContent || ''
  }));
  ok(home.cube === '$7,380.00' && home.hourly === '$7,040.00' && home.wait === '$375.00' && home.total === '$14,795.00' && home.mine === '$3,698.75', 'Home pay card lists Cube, Hourly, Wait, Total $14,795.00, My pay $3,698.75');
  ok(home.hours === '34' && home.waitHours === '2.5', 'Home pay card Hours 34 and wait hours 2.5');
  ok(/Driver share \$3,698\.75 \(25%\)/.test(home.pie) && /Truck share \$11,096\.25 \(75%\)/.test(home.pie), 'Home pie is 25% / 75%');
  ok(!/\$220|\/h|FSC/i.test(home.overview), 'Home pay card hours have no rates and no FSC');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log('\nALL ' + passed + ' PAY-TOTALS CHECKS PASSED');
})().catch(e => { console.error(e); process.exit(1); });
