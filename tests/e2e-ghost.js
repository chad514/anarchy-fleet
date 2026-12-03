// Stale local "ghost" employee: delete 404 drops the local row; full re-download prunes
// missing server ids. Local only — uses tests/fake-supabase.js, never the live project.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP = 'http://localhost:8787/', API = 'http://localhost:8788', SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
const GHOST_ID = '43f56839-8099-4c69-91f1-067c525315c9';
const STALE_UNIT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); }
  throw new Error('Timed out waiting for ' + what);
}
const synced = p => until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 20000, 'synced');
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
// In-page hash change only: page.goto reloads the app and boot-syncs, which would
// upload a planted outbox row before the unsynced-edit assertion.
const hashGo = async (p, hash, sel) => {
  await p.evaluate((h) => { if (location.hash === h) location.hash = '#/_tmp'; location.hash = h; }, hash);
  if (sel) await p.waitForSelector(sel);
};

const shot = async (p, name) => {
  await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
  const v = p.viewportSize();
  const h = await p.evaluate(() => document.documentElement.scrollHeight);
  await p.setViewportSize({ width: v.width, height: Math.min(Math.max(h, v.height), 5000) });
  await wait(250);
  await p.screenshot({ path: SHOTS + '/' + name + '.png' });
  await p.setViewportSize(v);
};

async function injectGhost(p, name, email) {
  return p.evaluate(({ id, name, email }) => {
    return __fleet.store.saveLocal('profiles', {
      id, full_name: name, email, role: 'employee', active: true, deleted: false
    });
  }, { id: GHOST_ID, name, email });
}

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  await db.query("delete from storage.objects; truncate public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => {
    const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, acceptDownloads: true }, opts || {}));
    const p = await c.newPage();
    p.on('pageerror', e => errors.push(e.message));
    p.on('dialog', d => d.accept());
    return { c, p };
  };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross');
  await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test');
  await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button');
  await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  const adminId = await A.p.evaluate(() => __fleet.user.id);
  ok(!!adminId && adminId !== GHOST_ID, 'signed in as Chad Gross admin, distinct from the ghost id');

  // ---------- 1. delete-employee 404 drops the stale local profile ----------
  await injectGhost(A.p, 'Chad Gross', 'chad.employee@test.ca');
  await go(A.p, '#/users', 'h1');
  const before = await A.p.evaluate((gid) => {
    const rows = [...document.querySelectorAll('table tbody tr')].map(tr => tr.innerText.replace(/\s+/g, ' ').trim());
    return {
      names: rows,
      ghostLink: !!document.querySelector('a[href="#/user/' + gid + '"]'),
      adminRows: rows.filter(t => /Chad Gross/.test(t)).length,
      local: !!((__fleet.store.data.profiles || {})[gid])
    };
  }, GHOST_ID);
  ok(before.ghostLink && before.local && before.adminRows >= 2, 'Users list shows the ghost Chad Gross employee plus the real admin');
  await shot(A.p, 'ghost-01-users-before');

  await A.p.goto(APP + '#/user/' + GHOST_ID);
  await A.p.waitForSelector('#delete-employee-btn');
  ok(await A.p.evaluate(() => !!document.getElementById('delete-employee-btn')), 'ghost employee has a Delete button (it is not the signed-in admin)');
  await A.p.click('#delete-employee-btn');
  await A.p.waitForSelector('#delete-employee-confirm');
  await A.p.fill('#delete-employee-confirm', 'Chad Gross');
  await A.p.click('#delete-employee-confirm-btn');
  await A.p.waitForSelector('text=Removed, it was already deleted');
  await until(A.p, (gid) => {
    const flash = (document.querySelector('.flash.ok') || {}).textContent || '';
    const ghostLink = !!document.querySelector('a[href="#/user/' + gid + '"]');
    const local = !!(__fleet.store.data.profiles || {})[gid];
    return /Removed, it was already deleted/.test(flash) && !ghostLink && !local;
  }, GHOST_ID, 10000, 'ghost gone after 404');
  ok(true, 'delete 404 shows "Removed, it was already deleted" and drops the local ghost');
  ok(await A.p.evaluate((aid) => {
    const me = (__fleet.store.data.profiles || {})[aid];
    const stillAdmin = [...document.querySelectorAll('table tbody tr')].some(tr => /Chad Gross/.test(tr.innerText) && /admin/i.test(tr.innerText));
    return me && me.role === 'admin' && me.email === 'owner@anarchy.test' && stillAdmin && __fleet.user.id === aid;
  }, adminId), 'real admin profile and login are still on the list');
  ok(await A.p.evaluate(() => !/Could not delete the employee/.test(document.body.innerText)), 'the old "does not exist" error is not shown');
  await shot(A.p, 'ghost-02-users-after-delete');

  // Reload: the ghost must stay gone (dropped from IndexedDB, not just memory).
  await A.p.reload();
  await A.p.waitForSelector('h1');
  await go(A.p, '#/users', 'h1');
  ok(await A.p.evaluate((gid) => !((__fleet.store.data.profiles || {})[gid]) && !document.querySelector('a[href="#/user/' + gid + '"]'), GHOST_ID), 'ghost stays gone after a reload');

  // dropLocal will not remove the signed-in profile
  ok(await A.p.evaluate(async (aid) => {
    const r = await __fleet.store.dropLocal('profiles', aid);
    const still = (__fleet.store.data.profiles || {})[aid];
    return r === false && still && still.role === 'admin';
  }, adminId), 'dropLocal refuses to remove the signed-in admin profile');

  // ---------- 2. Full pull prunes stale rows, but never unsynced edits or the signed-in profile ----------
  // Give the real admin a required TDG ticket so the compliance table matches
  // the live picture: real Chad Gross at 100%, the local ghost at 0% (TDG missing).
  await db.query("update public.settings set required_tickets=$1::text[]", [['TDG (Transportation of Dangerous Goods)']]);
  await db.query("insert into public.tickets(id, worker_id, ticket_type, issuer, ticket_number, issued_on, expires_on, created_by) values (gen_random_uuid(), $1, 'TDG (Transportation of Dangerous Goods)', 'Energy Safety Canada', 'TDG-ADMIN', current_date, current_date + 365, $1)", [adminId]);
  await A.p.evaluate(() => __fleet.store.pull(true));
  await injectGhost(A.p, 'Chad Gross', 'chad.employee@test.ca');
  const ids = await A.p.evaluate(async ({ staleId }) => {
    await __fleet.store.saveLocal('units', {
      id: staleId, unit_number: 'STALE-99', type: 'truck', status: 'active', deleted: false
    });
    const pending = await __fleet.store.save('units', { unit_number: 'PENDING-1', type: 'truck', status: 'active' });
    return { pendingId: pending.id, ghost: !!(__fleet.store.data.profiles || {})['43f56839-8099-4c69-91f1-067c525315c9'], stale: !!(__fleet.store.data.units || {})[staleId] };
  }, { staleId: STALE_UNIT });
  ok(ids.ghost && ids.stale && ids.pendingId, 'planted a ghost profile, a stale unit, and an unsynced new unit');

  await hashGo(A.p, '#/compliance', '#compliance-table');
  ok(await A.p.evaluate(() => {
    const names = [...document.querySelectorAll('#compliance-table tbody tr')].map(tr => (tr.querySelector('td') || {}).textContent || '');
    const chads = names.filter(n => /Chad Gross/.test(n));
    const body = document.getElementById('compliance-table').innerText;
    return chads.length === 2 && /0%/.test(body) && /100%/.test(body);
  }), 'compliance By worker lists two Chad Gross rows (ghost 0% and real admin 100%) before sync');
  await shot(A.p, 'ghost-chad-01-compliance-before');

  // Ordinary (incremental) pull must prune a stale profile (hard-deleted users never
  // appear in the cursor). It must not prune other local-only rows. Do not call
  // store.sync() here: that would also upload the pending unit.
  await A.p.evaluate(() => __fleet.store.pull(false));
  ok(await A.p.evaluate((arg) => {
    return !((__fleet.store.data.profiles || {})[arg.gid])
      && !!((__fleet.store.data.units || {})[arg.stale])
      && !!((__fleet.store.data.units || {})[arg.pending])
      && !!__fleet.store.outbox['units:' + arg.pending];
  }, { gid: GHOST_ID, stale: STALE_UNIT, pending: ids.pendingId }), 'incremental pull prunes the ghost profile but leaves the stale unit and the unsynced unit');

  // pull(true) immediately, before a later auto-sync can upload the planted unit.
  // This is what "Re-download everything" uses after pushing the outbox; we call
  // it directly so the pending unit is still unsynced and must be kept.
  const pruned = await A.p.evaluate(async () => { return __fleet.store.pull(true); });
  ok(typeof pruned === 'number' && pruned >= 1, 'a full pull reports pruned/updated local rows');
  const afterPull = await A.p.evaluate((arg) => {
    const profiles = __fleet.store.data.profiles || {};
    const units = __fleet.store.data.units || {};
    return {
      ghost: !!profiles[arg.gid],
      stale: !!units[arg.stale],
      pending: !!(units[arg.pending] && units[arg.pending].unit_number === 'PENDING-1'),
      pendingOutbox: !!__fleet.store.outbox['units:' + arg.pending],
      admin: !!(profiles[arg.aid] && profiles[arg.aid].role === 'admin')
    };
  }, { gid: GHOST_ID, stale: STALE_UNIT, pending: ids.pendingId, aid: adminId });
  ok(!afterPull.ghost, 'full pull prunes the ghost profile from the cache');
  ok(!afterPull.stale, 'full pull prunes a stale unit that is not on the server');
  ok(afterPull.pending && afterPull.pendingOutbox, 'full pull never prunes an unsynced local edit still in the outbox');
  ok(afterPull.admin, 'full pull never removes the signed-in admin profile');

  // Hash-only navigation so we do not boot-sync. Ghost is already pruned.
  await hashGo(A.p, '#/users', 'h1');
  ok(await A.p.evaluate((gid) => !document.querySelector('a[href="#/user/' + gid + '"]'), GHOST_ID), 'Users list no longer shows the ghost after an ordinary pull');
  await shot(A.p, 'ghost-03-users-after-incremental-sync');

  await hashGo(A.p, '#/compliance', '#compliance-table');
  ok(await A.p.evaluate((arg) => {
    const rows = [...document.querySelectorAll('#compliance-table tbody tr')];
    const chads = rows.filter(tr => /Chad Gross/.test(tr.textContent));
    const href = (chads[0] && chads[0].querySelector('a') || {}).getAttribute('href') || '';
    return chads.length === 1 && /100%/.test(chads[0].textContent) && href.indexOf(arg.aid) !== -1
      && !document.querySelector('a[href="#/worker/' + arg.gid + '"]');
  }, { aid: adminId, gid: GHOST_ID }), 'after an ordinary pull, By worker shows only the real Chad Gross at 100%');
  await shot(A.p, 'ghost-chad-02-compliance-after');

  // Isolated prune tests are done. Remove the planted unsynced unit so the Re-download
  // sample screenshot is not cluttered by a test-only upload (the outbox guard is already asserted).
  await A.p.evaluate(async (id) => {
    const key = 'units:' + id;
    delete __fleet.store.outbox[key];
    await new Promise((res, rej) => {
      const tx = __fleet.store.db.transaction(['outbox', 'units'], 'readwrite');
      tx.objectStore('outbox').delete(key);
      tx.objectStore('units').delete(id);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
    if (__fleet.store.data.units) delete __fleet.store.data.units[id];
    await __fleet.store.setMeta('rejected', []);
  }, ids.pendingId);

  // The actual button: re-plant a ghost so the screenshot shows the button clearing it.
  await injectGhost(A.p, 'Chad Gross', 'chad.employee@test.ca');
  await go(A.p, '#/sync', '[data-act=full-sync]');
  await A.p.click('[data-act=full-sync]');
  await A.p.waitForSelector('text=Everything downloaded again.');
  await until(A.p, (gid) => !((__fleet.store.data.profiles || {})[gid]), GHOST_ID, 20000, 'ghost pruned after Re-download');
  await go(A.p, '#/users', 'h1');
  const afterBtn = await A.p.evaluate((arg) => {
    const profiles = __fleet.store.data.profiles || {};
    const units = __fleet.store.data.units || {};
    return {
      ghost: !!profiles[arg.gid],
      ghostLink: !!document.querySelector('a[href="#/user/' + arg.gid + '"]'),
      stale: !!units[arg.stale],
      pending: !!(units[arg.pending] && units[arg.pending].unit_number === 'PENDING-1'),
      admin: !!(profiles[arg.aid] && profiles[arg.aid].role === 'admin'),
      adminOnList: [...document.querySelectorAll('table tbody tr')].some(tr => /Chad Gross/.test(tr.innerText) && /admin/i.test(tr.innerText))
    };
  }, { gid: GHOST_ID, stale: STALE_UNIT, pending: ids.pendingId, aid: adminId });
  ok(!afterBtn.ghost && !afterBtn.ghostLink, 'Re-download everything button prunes the ghost from the Users list');
  ok(!afterBtn.stale, 'Re-download everything still does not restore the pruned stale unit');
  ok(afterBtn.admin && afterBtn.adminOnList, 'Re-download everything button never removes the signed-in admin');
  await shot(A.p, 'ghost-04-users-after-full-sync');

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log('\n' + passed + ' e2e-ghost tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
