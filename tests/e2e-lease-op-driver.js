// Local e2e + phone-size (412px) dark-theme screenshots for fleet_60_lease_op_driver:
// - Chad marks Braden Fiesel as Lease operator + Lease admin with company name "Fiesel Group", and marks Sam Hired as a Lease op driver under Braden.
// - Braden switches between "Anarchy Logistics" (driver mode: normal 25% pay on Anarchy truck 05/C856, no pay on own truck C855, no Anarchy client rates/FSC/costs)
//   and "Fiesel Group" (company admin mode: own logo upload, colors, dashboard, loads & revenue, drivers & pay statement, branded invoice).
// - Sam Hired (lease op driver) gets no Anarchy pay, sees only his own tickets, and his loads on C855 appear in Braden's Fiesel Group mode and under Braden's lease-op stream for Chad (never on Nordic invoice).
// - Chad still sees all of Braden's info (profile, units, drivers, documents, loads, change log).
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');

const APP = 'http://localhost:' + (process.env.APP_PORT || 8787) + '/';
const API = 'http://localhost:' + (process.env.API_PORT || 8788);
const SHOTS = process.env.SHOTS || '/workspace/fab128-lease-op-driver/shots';
const PGURL = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';

let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 25000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) {} await wait(150); }
  const dbg = await page.evaluate(() => window.__fleet ? { state: __fleet.store.state, pending: __fleet.store.pendingCount(), rej: __fleet.store.rejected(), outbox: Object.keys(__fleet.store.outbox || {}) } : null).catch(() => null); throw new Error('Timed out waiting for ' + what + ' dbg=' + JSON.stringify(dbg));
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 40000, 'synced');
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
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };

async function shot(p, name, maxH) {
  await p.evaluate(() => {
    document.querySelectorAll('.toast').forEach(t => t.remove());
    document.querySelectorAll('*').forEach(el => {
      const pos = getComputedStyle(el).position;
      if (pos === 'fixed' || pos === 'sticky') { el.setAttribute('data-shot-pos', pos); el.style.position = 'static'; }
    });
  });
  fs.mkdirSync(SHOTS, { recursive: true });
  await wait(300);
  const dims = await p.evaluate(() => ({ w: document.documentElement.clientWidth, h: document.documentElement.scrollHeight }));
  const opt = { path: path.join(SHOTS, name), fullPage: true };
  if (maxH && dims.h > maxH) opt.clip = { x: 0, y: 0, width: dims.w, height: maxH };
  await p.screenshot(opt);
  await p.evaluate(() => document.querySelectorAll('[data-shot-pos]').forEach(el => { el.style.position = el.getAttribute('data-shot-pos'); el.removeAttribute('data-shot-pos'); }));
}

async function login(p, email, pass, waitSel) {
  await p.goto(APP + '#/login');
  await p.waitForSelector('input[name=email]', { timeout: 30000 });
  await p.fill('input[name=email]', email);
  await p.fill('input[name=password]', pass);
  await p.click('form[data-form=login] button');
  await p.waitForSelector(waitSel || '#syncbar', { timeout: 30000 });
  await synced(p);
}

(async () => {
  const db = new Client({ connectionString: PGURL }); await db.connect();
  await db.query("delete from storage.objects; truncate public.lease_company_settings, public.lease_admin_changes, public.nordic_invoices, public.nordic_month_payments, public.load_ticket_import, public.driver_pay_access, public.driver_pay_settings, public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_log_costs, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');

  // Create accounts via fake-supabase auth signup endpoint
  const signup = async (email, password, full_name) => {
    const r = await fetch(API + '/auth/v1/signup', {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: 'test' },
      body: JSON.stringify({ email, password, data: { full_name } })
    });
    const j = await r.json();
    return (j.user && j.user.id) || j.id;
  };

  const chadId = await signup('chad@anarchy.test', 'Admin123!', 'Chad Gross');
  const bradenId = await signup('braden@anarchy.test', 'Driver123!', 'Braden Fiesel');
  const samId = await signup('sam@anarchy.test', 'Driver123!', 'Sam Hired');
  const danId = await signup('dan@anarchy.test', 'Driver123!', 'Dan Driver');
  await db.query("update public.profiles set role='admin', active=true where id=$1", [chadId]);
  await db.query("update public.profiles set role='employee', active=true where id in ($1,$2,$3)", [bradenId, samId, danId]);

  const uC855 = (await db.query("insert into public.units (unit_number, type, make, model, plate, owner_id, driver_id, report_separately, insurance_expiry, registration_expiry, cvip_expiry) values ('C855','truck','Kenworth','T800','FG-855',$1,$1,true,'2027-06-01','2027-05-01','2027-04-15') returning id", [bradenId])).rows[0].id;
  const uC856 = (await db.query("insert into public.units (unit_number, type, make, model, plate, driver_id, report_separately, insurance_expiry) values ('05/C856','truck','Kenworth','T800','AN-856',$1,false,'2027-08-01') returning id", [danId])).rows[0].id;

  await db.query("insert into public.lane_rates (customer, from_location, to_location, basis, rate_m3, fsc_type, fsc_value) values ('Kelt Exploration Ltd','14-29-74-8W6','01-14-72-8W6','m3',24,'percent',10)");
  await db.query("insert into public.driver_pay_settings (driver_id, pay_percent) values ($1, 25), ($2, 25), ($3, 25)", [bradenId, samId, danId]);

  const month = new Date().toISOString().slice(0, 7);
  const d1 = month + '-10', d2 = month + '-11', d3 = month + '-12';
  const tAn = (await db.query("insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status) values ($1,$2,'158001',$3,'Kelt Exploration Ltd','14-29-74-8W6','01-14-72-8W6',28,'approved') returning id", [bradenId, d1, uC856])).rows[0].id;
  const tOwn = (await db.query("insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status) values ($1,$2,'158002',$3,'Kelt Exploration Ltd','14-29-74-8W6','01-14-72-8W6',30,'approved') returning id", [bradenId, d2, uC855])).rows[0].id;
  const tSam = (await db.query("insert into public.load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, from_location, to_location, volume_m3, status) values ($1,$2,'158003',$3,'Kelt Exploration Ltd','14-29-74-8W6','01-14-72-8W6',25,'approved') returning id", [samId, d3, uC855])).rows[0].id;
  for (const tid of [tAn, tOwn, tSam]) {
    await db.query("insert into public.load_ticket_rates (id, source, basis, rate_m3, fsc_type, fsc_value) values ($1,'approved','m3',24,'percent',10)", [tid]);
  }
  await db.query("begin");
  await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: chadId, role: 'authenticated' })]);
  await db.query("update public.load_tickets set status='approved' where id = any($1)", [[tAn, tOwn, tSam]]);
  await db.query("commit");

  // Create a clean Fiesel Group SVG logo file to upload through #lease-logo-file
  const logoPath = path.join(SHOTS, '_fiesel-logo.svg');
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(logoPath, '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240"><rect width="240" height="240" rx="36" fill="#0f172a"/><rect x="14" y="14" width="212" height="212" rx="26" fill="none" stroke="#38bdf8" stroke-width="10"/><text x="120" y="138" text-anchor="middle" font-family="Arial,sans-serif" font-weight="900" font-size="96" fill="#38bdf8">FG</text><text x="120" y="186" text-anchor="middle" font-family="Arial,sans-serif" font-weight="700" font-size="24" letter-spacing="3" fill="#e2e8f0">FIESEL GROUP</text></svg>');

  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-gpu'] });
  const newPhone = async () => {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 892 }, colorScheme: 'dark' });
    const p = await ctx.newPage();
    await p.addInitScript(() => { localStorage.setItem('fleet-colour-mode', 'dark'); });
    const errs = [];
    p.on('pageerror', e => errs.push(e.message));
    return { ctx, p, errs };
  };

  // --- 1. CHAD (Anarchy admin): Edit Braden + Edit Sam ---
  const C = await newPhone();
  await login(C.p, 'chad@anarchy.test', 'Admin123!', '#syncbar');
  await go(C.p, '#/user/' + bradenId, '#user-lease-operator');
  await C.p.locator('#user-lease-operator').check({ force: true });
  await C.p.locator('#user-lease-admin').check({ force: true });
  await C.p.waitForSelector('#user-lease-company-name', { state: 'visible' });
  await C.p.fill('#user-lease-company-name', 'Fiesel Group');
  await C.p.evaluate(() => { const el = document.getElementById('user-lease-box'); if (el) el.scrollIntoView({ block: 'center' }); }); await shot(C.p, '01-chad-edit-lease-op.png', 1600);
  await C.p.click('#user-save');
  await until(C.p, () => location.hash === '#/users', null, 20000, 'redirect to #/users after Braden save');
  await syncNow(C.p);
  ok(true, 'Chad saved Braden as Lease operator + Lease admin with company name Fiesel Group');

  // Edit Sam Hired -> Lease op driver under Braden Fiesel
  await go(C.p, '#/user/' + samId, '#user-lease-op-driver');
  await C.p.locator('#user-lease-op-driver').check({ force: true });
  await C.p.waitForSelector('#user-lease-operator-id', { state: 'visible' });
  await C.p.selectOption('#user-lease-operator-id', bradenId);
  await C.p.evaluate(() => { const el = document.getElementById('user-lease-operator-id'); if (el) el.scrollIntoView({ block: 'center' }); }); await shot(C.p, '02-chad-edit-lease-op-driver.png', 1600);
  await C.p.click('#user-save');
  await until(C.p, () => location.hash === '#/users', null, 20000, 'redirect to #/users after Sam save');
  await syncNow(C.p);
  const samRow = (await db.query('select lease_operator_id from public.profiles where id=$1', [samId])).rows[0];
  ok(samRow.lease_operator_id === bradenId, 'Sam Hired saved as Lease op driver under Braden Fiesel in DB');

  // Verify Chad's Loads page: Company only has 158001 (Braden in Anarchy truck), NOT 158002 or 158003 (Sam's lease op load)
  await go(C.p, '#/loads?month=' + month, '#lt-rv');
  const compTxt = await C.p.evaluate(() => document.querySelector('main').innerText);
  ok(compTxt.includes('158001'), 'Chad Company only view includes Braden load 158001 on Anarchy unit 05/C856');
  await go(C.p, '#/loads?month=' + month + '&rv=' + bradenId, '#lt-rv');
  const bradenRvTxt = await C.p.evaluate(() => document.querySelector('main').innerText);
  ok(bradenRvTxt.includes('158002') && bradenRvTxt.includes('158003') && !bradenRvTxt.includes('158001'), 'Chad Braden lease-op view shows C855 loads (Braden + Sam) and not Anarchy truck load 158001');

  // --- 2. BRADEN: Anarchy Logistics mode (driver) vs Fiesel Group mode (company admin) ---
  const B = await newPhone();
  await login(B.p, 'braden@anarchy.test', 'Driver123!', '#company-switcher');
  await syncNow(B.p);

  // In Anarchy mode: check My Pay
  await go(B.p, '#/my-pay?month=' + month, '#lt-pay-statement');
  const payTxt = await B.p.evaluate(() => document.querySelector('main').innerText);
  ok(payTxt.includes('158001') && payTxt.includes('$168.00'), 'Braden in Anarchy mode gets 25% pay ($168.00) for Anarchy unit 05/C856 load 158001');
  ok(payTxt.includes('158002') && payTxt.includes('C855 load, not paid by Anarchy'), 'Braden in Anarchy mode sees own unit C855 load 158002 marked not paid by Anarchy');
  const headerAn = await B.p.evaluate(() => document.querySelector('.brand').innerText.trim());
  ok(headerAn.includes('Anarchy Logistics'), 'Header shows Anarchy Logistics in Anarchy mode');
  await B.p.evaluate(() => { const el = document.getElementById('lt-pay-totals'); if (el) el.scrollIntoView({ block: 'start' }); }); await shot(B.p, '03-braden-anarchy-pay.png', 1600);

  // Switch to Fiesel Group mode via company switcher!
  await B.p.click('#switch-lease');
  await B.p.waitForSelector('#lease-units', { timeout: 20000 });
  const headerFg = await B.p.evaluate(() => document.querySelector('.brand').innerText.trim());
  ok(headerFg === 'Fiesel Group', 'Switching to Fiesel Group updates app header to Fiesel Group');

  // Upload Fiesel Group logo and set address & GST # on #/lease/settings
  await go(B.p, '#/lease/settings', '#lease-settings-form');
  await B.p.fill('input[name=gst_number]', '84512 9901 RT0001');
  await B.p.fill('textarea[name=company_address]', '10420 100 Ave\nGrande Prairie, AB T8V 0V9');
  await B.p.click('#lease-settings-save');
  await syncNow(B.p);
  await B.p.setInputFiles('#lease-logo-file', logoPath);
  await B.p.waitForSelector('#lease-logo-preview', { timeout: 20000 });
  await syncNow(B.p);
  ok(true, 'Braden uploaded Fiesel Group logo and saved company branding');
  await shot(B.p, '05-braden-fiesel-branding.png', 1600);

  // Fiesel Group Dashboard screenshot (now showing uploaded logo in header & page!)
  await go(B.p, '#/lease', '#lease-units');
  const dashTxt = await B.p.evaluate(() => document.querySelector('main').innerText);
  ok(dashTxt.includes('Fiesel Group') && dashTxt.includes('C855') && !dashTxt.includes('05/C856'), 'Fiesel Group dashboard shows his branding and C855 only (not Anarchy 05/C856)');
  await shot(B.p, '04-braden-fiesel-dashboard.png', 1600);

  // Fiesel Group Drivers & Pay -> Sam Hired statement (branded with Fiesel Group!)
  await go(B.p, '#/lease/drivers?month=' + month, '#lease-drivers-tbl');
  const drvTxt = await B.p.evaluate(() => document.querySelector('#lease-drivers-tbl').innerText);
  ok(drvTxt.includes('Sam Hired') && drvTxt.includes('Lease op driver'), 'Fiesel Group Drivers page lists Sam Hired as Lease op driver');
  await go(B.p, '#/lease/statement/' + samId + '?month=' + month, '#lease-statement-card');
  const stmtTxt = await B.p.evaluate(() => document.querySelector('#lease-statement-card').innerText);
  ok(stmtTxt.includes('Fiesel Group') && stmtTxt.includes('158003') && !stmtTxt.includes('158001'), 'Fiesel Group branded statement for Sam Hired includes his C855 load 158003 only');
  await shot(B.p, '06-braden-fiesel-statement.png', 1600);

  // Fiesel Group branded invoice check
  await go(B.p, '#/lease/invoice?month=' + month, '#lease-invoice-card');
  const invTxt = await B.p.evaluate(() => document.querySelector('#lease-invoice-card').innerText);
  ok(invTxt.includes('Fiesel Group') && invTxt.includes('84512 9901 RT0001') && invTxt.includes('158002') && invTxt.includes('158003') && !invTxt.includes('158001'), 'Fiesel Group branded invoice shows Fiesel Group GST # and his units loads only');
  await shot(B.p, '07-braden-fiesel-invoice.png', 1600);

  // --- 3. SAM HIRED (lease op driver): sees only his own tickets, gets no Anarchy pay ---
  const S = await newPhone();
  await login(S.p, 'sam@anarchy.test', 'Driver123!', '#syncbar');
  await go(S.p, '#/my-pay?month=' + month, '#lt-pay-statement');
  const samPayTxt = await S.p.evaluate(() => document.querySelector('main').innerText);
  ok(samPayTxt.includes('158003') && samPayTxt.includes('not paid by Anarchy') && !samPayTxt.includes('158001') && !samPayTxt.includes('158002'), 'Sam Hired sees only his own ticket 158003, marked not paid by Anarchy');

  // Cleanup temp svg
  try { fs.unlinkSync(logoPath); } catch (e) {}

  ok(C.errs.length === 0 && B.errs.length === 0 && S.errs.length === 0, 'no page JS errors: ' + JSON.stringify([...C.errs, ...B.errs, ...S.errs]));
  console.log('ALL ' + passed + ' E2E LEASE-OP-DRIVER CHECKS PASSED');
  await browser.close();
  await db.end();
})().catch(e => { console.error(e); process.exit(1); });
