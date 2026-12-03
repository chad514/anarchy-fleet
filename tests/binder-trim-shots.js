// Phone (390×844) screenshots of a unit binder list, before/after trimming EP/US/lease/oversize items.
// Run against the test stack: NODE_PATH=/workspace/sync-tools/node_modules BINDER_TRIM_PHASE=before|after node tests/binder-trim-shots.js
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788';
const SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
const PHASE = process.env.BINDER_TRIM_PHASE || 'after';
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
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const p = await c.newPage();
  await go(p, '', 'form[data-form=login]'); await p.click('text=Create an account');
  await p.fill('form[data-form=signup] [name=name]', 'Olivia Owner');
  await p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test');
  await p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await p.click('form[data-form=signup] button'); await p.waitForSelector('text=Reminders'); await synced(p);
  await db.query(`insert into units (unit_number,type,make,model,year,vin,plate,insurance_expiry,registration_expiry,cvip_expiry) values
    ('01/C850','truck','Kenworth','W900',2020,'1XKWD49X0LJ301301','B30101',$1,$2,$3)`,
    [addDays(200), addDays(150), addDays(12)]);
  const u = (await q("select id from units where unit_number='01/C850'"))[0].id;
  await syncNow(p);
  await go(p, '#/binder/' + u, '#binder-summary');
  const keys = await p.evaluate(() => [...document.querySelectorAll('.bd-row')].map(r => ({
    key: r.dataset.item,
    title: (r.querySelector('b') || r).textContent.trim().split('\n')[0],
    st: (r.querySelector('.pill') || {}).dataset && r.querySelector('.pill').dataset.st,
    note: (r.querySelector('.muted') && r.querySelector('.muted').textContent) || ''
  })));
  console.log('PHASE', PHASE, 'rows', JSON.stringify(keys, null, 2));
  await phoneShot(p, 'binder-trim-' + PHASE + '-top', '#binder-summary');
  // Prefer the first N/A / removed-scope item (ELD, paper logs, MCS-90, lease, oversize, trip permit)
  const naSel = ['.bd-row[data-item="eld"]', '.bd-row[data-item="blank_logs"]', '.bd-row[data-item="mcs90"]',
    '.bd-row[data-item="lease"]', '.bd-row[data-item="oversize"]', '.bd-row[data-item="trip_permit"]',
    '.bd-row[data-item="tdg_doc"]', '.bd-row[data-item="hos"]'].join(', ');
  const hasNa = await p.$(naSel);
  await phoneShot(p, 'binder-trim-' + PHASE + '-na', hasNa ? naSel : '.bd-row:last-of-type');
  await browser.close(); await db.end();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
