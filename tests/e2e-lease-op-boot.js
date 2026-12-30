// Regression test for FAB-131 ("LE is not defined" crash when a lease admin boots the app at #/):
// 1. Fresh lease admin profile boots straight into Fiesel Group mode at #/ (no error screen, no pageerrors),
//    switches cleanly between Fiesel Group and Anarchy Logistics modes, and opens all lease/maint pages.
// 2. Stale v97 IndexedDB cache (IDB v21, no lease_company_settings store yet) with cached lease admin identity
//    upgrades cleanly on v100 boot at #/ with no error screen in either mode.
const { chromium } = require('playwright-core');
const { Client } = require('pg');

const APP = 'http://localhost:' + (process.env.APP_PORT || 8787) + '/';
const API = 'http://localhost:' + (process.env.API_PORT || 8788);
const PGURL = process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp';

let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(page, fn, arg, ms = 25000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) {} await wait(150); }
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 30000, 'synced');
};

async function signUp(page, email, pass, name) {
  await page.goto(APP + '#/signup');
  await page.waitForSelector('form[data-form=signup]');
  await page.fill('input[name=name]', name);
  await page.fill('input[name=email]', email);
  await page.fill('input[name=password]', pass);
  await page.click('form[data-form=signup] button');
  await page.waitForSelector('.flash.ok, .card h1', { timeout: 20000 });
}

async function signIn(page, email, pass) {
  await page.goto(APP + '#/login');
  await page.waitForSelector('form[data-form=login]');
  await page.fill('input[name=email]', email);
  await page.fill('input[name=password]', pass);
  await page.click('form[data-form=login] button');
}

(async () => {
  const pg = new Client({ connectionString: PGURL });
  await pg.connect();
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-gpu'] });

  const email = 'leaseboot.' + Date.now() + '@test.local';
  const pass = 'TestPass123!';

  try {
    // Seed an admin first (so lease admin is not the last admin), then sign up the lease admin in a clean context
    for (const [em, nm] of [['admin.' + Date.now() + '@test.local', 'Admin Seed'], [email, 'Lease Boot Op']]) {
      const c = await browser.newContext();
      const p = await c.newPage();
      await signUp(p, em, pass, nm);
      await c.close();
    }

    const r = await pg.query("update public.profiles set active = true, role = 'employee', lease_operator = true, lease_admin = true where email = $1 returning id", [email]);
    ok(r.rows.length === 1, 'promoted fresh lease admin in DB');
    const uid = r.rows[0].id;
    await pg.query("insert into public.lease_company_settings (id, company_name, primary_color, header_color) values ($1, 'Fiesel Group', '#2563eb', '#1e293b') on conflict (id) do update set company_name = excluded.company_name", [uid]);
    await pg.query("insert into public.units (unit_number, type, status, owner_id, driver_id, report_separately) values ('C855', 'truck', 'active', $1, $1, true)", [uid]);

    // --- Scenario 1: Fresh lease admin boots straight into Fiesel Group mode at #/ ---
    const ctx1 = await browser.newContext({ viewport: { width: 412, height: 915 } });
    const p1 = await ctx1.newPage();
    const errs1 = [];
    p1.on('pageerror', e => errs1.push(String(e)));

    await signIn(p1, email, pass);
    await until(p1, () => !!document.querySelector('#switch-lease'), null, 25000, 'company switcher on fresh sign-in');
    await synced(p1);

    // Cold boot at root URL (empty hash -> p === '/') with default Anarchy mode
    await p1.goto(APP);
    await until(p1, () => !!document.querySelector('#switch-anarchy.on'), null, 20000, 'root boot in default Anarchy mode');
    ok(!/Storage problem|App error|LE is not defined/i.test(await p1.evaluate(() => document.body.innerText)), 'fresh lease admin boot at #/ (Anarchy mode) has no error screen');

    // Switch to Fiesel Group (persists fleet-company-mode=lease), then cold-boot directly at root URL (empty hash -> p === '/') — this is the exact crash path Braden hit!
    await p1.click('#switch-lease');
    await until(p1, () => !!document.querySelector('#switch-lease.on'), null, 15000, 'switch to Fiesel Group');
    await p1.goto(APP);
    await until(p1, () => document.body.innerText.includes('Fiesel Group') && !!document.querySelector('#switch-lease.on'), null, 20000, 'cold root boot into Fiesel Group');
    const body1 = await p1.evaluate(() => document.body.innerText);
    ok(!/Storage problem|App error|LE is not defined/i.test(body1), 'cold root boot at #/ in Fiesel Group mode has no error screen');
    ok(body1.includes('Fiesel Group'), 'cold root boot lands straight in Fiesel Group dashboard');
    ok(errs1.length === 0, 'zero pageerrors on cold root boot in Fiesel Group mode: ' + errs1.join('; '));

    // Switch to Anarchy Logistics mode and verify root boot works there too
    await p1.click('#switch-anarchy');
    await until(p1, () => !!document.querySelector('#switch-anarchy.on'), null, 15000, 'switch to Anarchy mode');
    await p1.goto(APP);
    await until(p1, () => !!document.querySelector('#switch-anarchy.on'), null, 15000, 'root boot in Anarchy mode');
    const bodyAn = await p1.evaluate(() => document.body.innerText);
    ok(!/Storage problem|App error|LE is not defined/i.test(bodyAn), 'Anarchy mode boot at #/ has no error screen');

    // Switch back to Fiesel Group and visit all key pages
    await p1.click('#switch-lease');
    await until(p1, () => !!document.querySelector('#switch-lease.on'), null, 15000, 'switch back to Fiesel Group');
    for (const h of ['#/workorders', '#/rm-history', '#/service-schedules', '#/repairs', '#/lease/loads', '#/lease/drivers', '#/lease/settings']) {
      await p1.goto(APP + h);
      await wait(300);
      const txt = await p1.evaluate(() => document.body.innerText);
      ok(!/Storage problem|App error|is not defined/i.test(txt), 'page ' + h + ' renders without error');
    }
    ok(errs1.length === 0, 'zero pageerrors across both modes & all lease pages: ' + errs1.join('; '));
    await ctx1.close();

    // --- Scenario 2: Stale v97 IndexedDB cache (IDB v21, missing lease_company_settings) upgrades & boots v100 ---
    const ctx2 = await browser.newContext({ viewport: { width: 412, height: 915 } });
    const p2 = await ctx2.newPage();
    const errs2 = [];
    p2.on('pageerror', e => errs2.push(String(e)));

    // Open blank page on APP origin to seed a stale v97 (IDB version 21) database + saved lease mode
    await p2.goto(APP + 'manifest.webmanifest');
    await p2.evaluate(async ({ uid, email }) => {
      localStorage.setItem('fleet-company-mode', 'lease');
      await new Promise((resolve, reject) => {
        const del = indexedDB.deleteDatabase('fleet-sync');
        del.onsuccess = del.onerror = del.onblocked = () => resolve();
      });
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('fleet-sync', 21);
        req.onupgradeneeded = () => {
          const db = req.result;
          for (const name of ['meta', 'outbox', 'profiles', 'settings', 'units', 'work_orders', 'maintenance_logs', 'maintenance_schedules', 'defects']) {
            if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: name === 'meta' ? 'k' : 'id' });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['meta', 'profiles', 'settings'], 'readwrite');
          tx.objectStore('meta').put({ k: 'identity', v: { id: uid, email: email, full_name: 'Lease Boot Op', role: 'employee', lease_operator: true, lease_admin: true } });
          tx.objectStore('meta').put({ k: 'owner', v: uid });
          tx.objectStore('profiles').put({ id: uid, email: email, full_name: 'Lease Boot Op', role: 'employee', active: true, lease_operator: true, lease_admin: true, deleted: false });
          tx.objectStore('settings').put({ id: 1, company_name: 'Anarchy Logistics Ltd', primary_color: '#ac322e', header_color: '#2b2b2b' });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    }, { uid, email });

    // Now boot v100 straight at root URL (empty hash) from the stale v97 cache!
    await p2.goto(APP);
    await until(p2, () => !!document.querySelector('#switch-lease.on') && window.__fleet && __fleet.store && __fleet.store.db && __fleet.store.db.version === 25, null, 20000, 'stale v97 cache upgrade & boot');
    const upg = await p2.evaluate(() => ({
      ver: __fleet.store.db.version,
      hasLeaseSettings: __fleet.store.db.objectStoreNames.contains('lease_company_settings'),
      hasReimb: __fleet.store.db.objectStoreNames.contains('driver_pay_reimbursements'),
      hasBill: __fleet.store.db.objectStoreNames.contains('pay_billing_discrepancies'),
      hasInv: __fleet.store.db.objectStoreNames.contains('shop_inventory'),
      body: document.body.innerText
    }));
    ok(upg.ver === 25 && upg.hasLeaseSettings && upg.hasReimb && upg.hasBill && upg.hasInv, 'stale v97 IDB upgraded to v25 with lease_company_settings, driver_pay_reimbursements, pay_billing_discrepancies and shop_inventory stores');
    ok(!/Storage problem|App error|LE is not defined/i.test(upg.body), 'stale v97 cache boot at #/ has no error screen');

    // Toggle to Anarchy mode on the upgraded stale cache too
    await p2.click('#switch-anarchy');
    await until(p2, () => !!document.querySelector('#switch-anarchy.on'), null, 15000, 'stale cache switch to Anarchy');
    const bodyStaleAn = await p2.evaluate(() => document.body.innerText);
    ok(!/Storage problem|App error|LE is not defined/i.test(bodyStaleAn), 'stale cache Anarchy mode has no error screen');
    ok(errs2.length === 0, 'zero pageerrors on stale v97 upgrade boot: ' + errs2.join('; '));
    await ctx2.close();

    console.log('\nALL PASS (' + passed + ' checks)');
  } finally {
    await browser.close();
    await pg.end();
  }
})().catch(e => { console.error(e); process.exit(1); });
