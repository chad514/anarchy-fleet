// Click-through sign-in links and Forgot password: the token is verified only
// when the person taps “Tap to sign in”. A preview-style GET must not consume it.
// Local only — uses tests/fake-supabase.js, never the live project.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs');
const APP = process.env.APP_URL || 'http://localhost:8787/', API = process.env.API_URL || 'http://localhost:8788', SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
const lastMail = () => fetch(API + '/__test/last-mail').then(r => r.json());
const otpStatus = th => fetch(API + '/__test/otp?th=' + encodeURIComponent(th)).then(r => r.json());
fs.mkdirSync(SHOTS, { recursive: true });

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
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const shot = async (p, name) => {
  await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())).catch(() => {});
  const v = p.viewportSize();
  const h = await p.evaluate(() => document.documentElement.scrollHeight);
  await p.setViewportSize({ width: v.width, height: Math.min(Math.max(h, v.height), 5000) });
  await wait(200);
  await p.screenshot({ path: SHOTS + '/' + name + '.png' });
  await p.setViewportSize(v);
};
function parseLink(link) {
  const hash = String(link || '').split('#')[1] || '';
  const q = new URLSearchParams(hash.split('?')[1] || '');
  return { link: String(link || ''), path: (hash.split('?')[0] || ''), th: q.get('th') || '', type: q.get('type') || '', email: q.get('email') || '' };
}
async function previewDoesNotConsume(link, th, label) {
  const origin = String(link).split('#')[0];
  const res = await fetch(origin, { headers: { 'User-Agent': 'GoogleMessages/20.2 facebookexternalhit/1.1 Facebot Twitterbot/1.0' } });
  ok(res.ok, label + ': preview-style GET of the app URL succeeds');
  const beforeTap = await otpStatus(th);
  ok(beforeTap.found && !beforeTap.used, label + ': preview-style GET does not consume the token');
}

(async () => {
  const db = new Client({ connectionString: process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); db.on('error', function () {}); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');

  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async (opts) => {
    const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, serviceWorkers: 'block' }, opts || {}));
    const p = await c.newPage();
    p.on('pageerror', e => errors.push(e.message));
    p.on('dialog', d => d.accept());
    return { c, p };
  };

  // ---------- login screen shows Forgot password? (actual UI) ----------
  const L = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await go(L.p, '', 'form[data-form=login]');
  const loginUi = await L.p.evaluate(() => {
    const a = document.getElementById('forgot-password-link');
    const r = a ? a.getBoundingClientRect() : null;
    return {
      text: a ? a.textContent.trim() : '',
      href: a ? a.getAttribute('href') : '',
      visible: !!(r && r.width > 0 && r.height > 0)
    };
  });
  ok(loginUi.text === 'Forgot password?' && loginUi.href === '#/forgot' && loginUi.visible, 'login screen shows a visible Forgot password? link');
  await shot(L.p, 'signin-01-login-forgot');
  await L.c.close();

  // ---------- admin signup, then a driver with a password ----------
  const A = await mk();
  await go(A.p, '', 'form[data-form=login]');
  await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Chad Gross');
  await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test');
  await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button');
  await A.p.waitForSelector('text=Reminders'); await synced(A.p);

  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Dan Driver');
  await A.p.fill('form[data-form=user-new] [name=email]', 'driver@anarchy.test');
  await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button');
  await A.p.waitForSelector('text=Account created for Dan Driver');
  const danId = (await q("select id from profiles where email='driver@anarchy.test'"))[0].id;
  await go(A.p, '#/user/' + danId, 'form[data-form=user-edit]');
  await A.p.click('[data-act=copy-invite-link]');
  await A.p.waitForSelector('[data-invite-link]');
  const rawLink = await A.p.evaluate(() => (document.querySelector('[data-invite-link]') || {}).value || '');
  const magic = parseLink(rawLink);
  ok(/#\/signin-link\?/.test(magic.link) && magic.th && magic.type === 'magiclink', 'copyable sign-in link is an in-app click-through URL with type=magiclink');
  ok(!/\/auth\/v1\/verify/.test(magic.link), 'copyable sign-in link is not a /auth/v1/verify URL');
  ok(/driver@anarchy\.test/.test(magic.email), 'sign-in link names the driver email');
  const issued = await otpStatus(magic.th);
  ok(issued.found && !issued.used, 'token exists and is unused before anyone opens the link');
  await previewDoesNotConsume(magic.link, magic.th, 'sign-in link');
  await A.c.close();

  // ---------- employee opens the link: tap page, not auto-signed-in ----------
  const E = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await E.p.goto(magic.link);
  await E.p.waitForSelector('#signin-link-tap');
  const tapPage = await E.p.evaluate(() => ({
    btn: (document.getElementById('signin-link-tap') || {}).textContent || '',
    signedIn: !!(window.__fleet && __fleet.user),
    heading: (document.querySelector('#signin-link-page h2') || {}).textContent || ''
  }));
  ok(tapPage.btn.trim() === 'Tap to sign in' && !tapPage.signedIn, 'click-through page shows Tap to sign in and does not sign in on open');
  await wait(400);
  const stillFresh = await otpStatus(magic.th);
  ok(stillFresh.found && !stillFresh.used, 'opening the tap page does not consume the token');
  await shot(E.p, 'signin-02-tap-page');

  await E.p.click('#signin-link-tap');
  await until(E.p, () => !!(window.__fleet && __fleet.user && __fleet.user.email === 'driver@anarchy.test'), null, 20000, 'signed in as Dan');
  await synced(E.p);
  const signed = await E.p.evaluate(() => ({
    email: __fleet.user && __fleet.user.email,
    portal: !!document.querySelector('.big-actions'),
    hash: location.hash
  }));
  ok(signed.email === 'driver@anarchy.test' && signed.portal, 'after tap, the driver is signed in to the employee home screen');
  await shot(E.p, 'signin-03-signed-in');
  const afterTap = await otpStatus(magic.th);
  ok(afterTap.found && afterTap.used, 'token is consumed only after Tap to sign in');
  await E.c.close();

  // Reusing the same link must fail
  const E2 = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await E2.p.goto(magic.link);
  await E2.p.waitForSelector('#signin-link-tap');
  await E2.p.click('#signin-link-tap');
  await E2.p.waitForSelector('.flash.err');
  ok(await E2.p.evaluate(() => /invalid or has expired/i.test((document.querySelector('.flash.err') || {}).textContent || '')), 'a used sign-in link shows an expired error on tap');
  await E2.c.close();

  // ---------- Forgot password: reset email goes through the same tap page ----------
  const F = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await go(F.p, '', 'form[data-form=login]');
  await F.p.click('#forgot-password-link');
  await F.p.waitForSelector('form[data-form=forgot]');
  ok(await F.p.evaluate(() => !!document.querySelector('form[data-form=forgot] [name=email]') && /Forgot password/.test(document.body.innerText)), 'Forgot password form is the actual UI behind the login link');
  await shot(F.p, 'signin-04-forgot-form');
  await F.p.fill('form[data-form=forgot] [name=email]', 'owner@anarchy.test');
  await F.p.click('form[data-form=forgot] button');
  await F.p.waitForSelector('text=If that email has an account, a reset link is on its way');
  const mail = await lastMail();
  const reset = parseLink(mail.link);
  ok(mail.to === 'owner@anarchy.test' && reset.type === 'recovery' && reset.th && /#\/signin-link\?/.test(reset.link), 'resetPasswordForEmail stores a recovery click-through link (not a /verify URL)');
  ok(!/\/auth\/v1\/verify/.test(reset.link || ''), 'reset link is not a /auth/v1/verify URL');
  await previewDoesNotConsume(reset.link, reset.th, 'reset link');
  await F.c.close();

  const R = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await R.p.goto(reset.link);
  await R.p.waitForSelector('#signin-link-tap');
  ok(await R.p.evaluate(() => /Reset your password/.test((document.querySelector('#signin-link-page h2') || {}).textContent || '') && !(__fleet && __fleet.user)), 'reset click-through page says Reset your password and is not signed in yet');
  const resetFresh = await otpStatus(reset.th);
  ok(resetFresh.found && !resetFresh.used, 'opening the reset tap page does not consume the token');
  await shot(R.p, 'signin-05-reset-tap');

  await R.p.click('#signin-link-tap');
  await until(R.p, () => !!(window.__fleet && __fleet.user && document.body.innerText.includes('Set a new password')), null, 20000, 'set-new-password screen');
  ok(await R.p.evaluate(() => /Set a new password/.test(document.body.innerText) && __fleet.user.email === 'owner@anarchy.test'), 'after tapping a recovery link, the set-new-password screen is shown');
  await shot(R.p, 'signin-06-set-password');

  await R.p.fill('form[data-form=password] [name=password]', 'OwnerPass2!');
  await R.p.fill('form[data-form=password] [name=confirm]', 'OwnerPass2!');
  await R.p.click('form[data-form=password] button');
  await R.p.waitForSelector('text=Password changed');
  await synced(R.p);
  await R.c.close();

  const Pw = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await go(Pw.p, '', 'form[data-form=login]');
  await Pw.p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test');
  await Pw.p.fill('form[data-form=login] [name=password]', 'OwnerPass1!');
  await Pw.p.click('form[data-form=login] button');
  await until(Pw.p, () => {
    const err = ((document.querySelector('.flash.err') || {}).textContent || '');
    return /wrong email or password/i.test(err) && !(__fleet && __fleet.user);
  }, null, 15000, 'old password rejected');
  ok(true, 'the old password no longer works after the reset');
  await Pw.p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test');
  await Pw.p.fill('form[data-form=login] [name=password]', 'OwnerPass2!');
  await Pw.p.click('form[data-form=login] button');
  await until(Pw.p, () => !!(window.__fleet && __fleet.user && __fleet.user.email === 'owner@anarchy.test'), null, 20000, 'login with new password');
  ok(true, 'owner can sign in with the new password after the reset flow');
  await Pw.c.close();

  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); await db.end();
  console.log('\n' + passed + ' e2e-signin-link tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
