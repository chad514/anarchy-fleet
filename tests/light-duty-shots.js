// Phone (390×844) screenshots of the Light duty unit group: Units list, a light
// duty binder, and the unit edit form. Run against the test stack:
//   NODE_PATH=/workspace/sync-tools/node_modules node tests/light-duty-shots.js
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788';
const SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); }
  throw new Error('Timed out waiting for ' + what);
}
const synced = p => until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 20000, 'synced');
const syncNow = async p => { await p.evaluate(() => __fleet.store.sync()); await synced(p); };
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
async function phoneShot(p, name, sel) {
  await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
  if (sel) {
    const el = await p.$(sel);
    if (el) await el.scrollIntoViewIfNeeded();
  }
  await wait(300);
  await p.screenshot({ path: SHOTS + '/' + name + '.png' });
  console.log('wrote', name + '.png');
}

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  await db.query("delete from storage.objects; truncate public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const p = await c.newPage();
  await go(p, '', 'form[data-form=login]'); await p.click('text=Create an account');
  await p.fill('form[data-form=signup] [name=name]', 'Chad Gross');
  await p.fill('form[data-form=signup] [name=email]', 'chad@anarchy.test');
  await p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await p.click('form[data-form=signup] button'); await p.waitForSelector('text=Reminders'); await synced(p);

  const ins = addDays(200), reg = addDays(400);
  const savana = '8fbb0c5a-35fd-4653-91ba-2ce5c74f478d';
  const silv = 'c924ddd9-eedd-4651-bcd3-9a75cfc98bbc';
  const k20 = '4579311d-560e-4f01-b8bf-092bbd1aa106';
  await db.query(`insert into units (id,unit_number,type,make,model,year,vin,plate,province,status,insurance_expiry,registration_expiry,cvip_expiry,insurance_policy) values
    (gen_random_uuid(),'01/C850','truck','Kenworth',null,2009,null,null,'AB','active',$4,null,null,null),
    (gen_random_uuid(),'05/C856','truck','Kenworth','Construct',2013,null,null,'AB','active',$4,null,null,null),
    ($1,'2016 Savana','light','GMC','Savana',2016,'1GJZ27PFL5G1334499',null,'AB','active',$4,null,null,'64044737'),
    ($2,'2024 Silv 3500','light','Chevrolet','Silverado 3500',2024,'2GC4YUEY5R1102038',null,'AB','active',$4,null,null,'64044737'),
    ($3,'CKJ6257','light','Chevrolet','K20',1979,'CKL2491169963','CKJ6257','AB','active',$4,$5,null,'64044737'),
    (gen_random_uuid(),'T-02','trailer','Heil Trailer International',null,2011,null,null,'AB','active',$4,null,null,null)`,
    [savana, silv, k20, ins, reg]);
  await syncNow(p);

  await go(p, '#/units', 'tr.unit-sec');
  await p.evaluate(() => {
    const h = [...document.querySelectorAll('tr.unit-sec th')].find(th => th.textContent.trim() === 'Light duty');
    if (h) h.scrollIntoView({ block: 'start' });
  });
  await wait(200);
  await p.evaluate(() => window.scrollBy(0, -80));
  await phoneShot(p, 'light-duty-01-units-phone');

  await go(p, '#/binder/' + savana, '#binder-summary');
  await phoneShot(p, 'light-duty-02-binder-phone', '#binder-summary');

  await go(p, '#/unit/' + savana + '/edit', 'form[data-form=unit]');
  await phoneShot(p, 'light-duty-03-edit-phone', 'form[data-form=unit] [name=type]');

  await browser.close(); await db.end();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
