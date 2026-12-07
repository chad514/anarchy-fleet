// Forgot password / reset-link regression. Needs only Chrome + playwright-core (Supabase is mocked in the browser).
// Covers: the reset request shows a clear result (success and each failure), a link that returns the session in the
// address (default Supabase email) and the in-app click-through link both end on the set-new-password screen, and an
// expired link says so instead of dropping the person on the login screen.
const { chromium } = require('playwright-core');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), PORT = 18791, BASE = 'http://localhost:' + PORT + '/';
const mime = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/json' };
const srv = http.createServer((q, s) => { let p = decodeURIComponent(q.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html'; const f = path.join(ROOT, p); if (!f.startsWith(ROOT) || !fs.existsSync(f)) { s.statusCode = 404; return s.end(); } s.setHeader('Content-Type', mime[path.extname(f)] || 'application/octet-stream'); s.end(fs.readFileSync(f)); }).listen(PORT);
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ sub: 'u1', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600, aud: 'authenticated' }) + '.sig';
const USER = { id: '11111111-1111-4111-8111-111111111111', aud: 'authenticated', role: 'authenticated', email: 'drv@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
const PROFILE = { id: USER.id, email: USER.email, full_name: 'Test Driver', role: 'employee', active: true, deleted: false };
const SESSION = { access_token: jwt, refresh_token: 'r1', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: USER };
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  async function mk(rec) {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const p = await c.newPage(), seen = { recover: 0, update: null }; const errors = [];
    p.on('pageerror', e => errors.push(e.message));
    await c.route(/supabase\.co/, async r => {
      const u = new URL(r.request().url()), m = r.request().method();
      const H = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      const j = (st, o) => r.fulfill({ status: st, contentType: 'application/json', headers: H, body: JSON.stringify(o) });
      if (m === 'OPTIONS') return r.fulfill({ status: 200, headers: H });
      if (u.pathname === '/auth/v1/recover') { seen.recover++; return rec(j); }
      if (u.pathname === '/auth/v1/verify') return j(200, SESSION);
      if (u.pathname === '/auth/v1/user') { if (m === 'PUT') { seen.update = JSON.parse(r.request().postData() || '{}'); return j(200, USER); } return j(200, USER); }
      if (u.pathname.startsWith('/rest/v1/profiles') && /id=eq/.test(u.search)) return /object/.test(r.request().headers()['accept'] || '') ? j(200, PROFILE) : j(200, [PROFILE]);
      if (u.pathname.startsWith('/rest/v1/')) return j(200, []);
      return j(200, {});
    });
    return { c, p, seen, errors };
  }
  const txt = p => p.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
  const forgot = async rec => { const t = await mk(rec); await t.p.goto(BASE + '#/forgot'); await t.p.waitForSelector('form[data-form=forgot]'); await t.p.fill('form[data-form=forgot] [name=email]', 'drv@example.com'); await t.p.click('form[data-form=forgot] button'); await t.p.waitForTimeout(800); t.text = await txt(t.p); return t; };

  let t = await forgot(j => j(200, {}));
  ok(t.seen.recover === 1 && /reset link is on its way/.test(t.text) && /Junk or Spam/.test(t.text) && /Junk or Spam/.test(t.text) && /form\[data-form=login\]|Log in/.test(t.text), 'reset request: one call, clear success message, back on the login screen'); await t.c.close();
  t = await forgot(j => j(400, { code: 400, error_code: 'email_address_not_authorized', msg: 'Email address not authorized' }));
  ok(/not set up to send to this address/.test(t.text) && /Copy sign-in link/.test(t.text) && /Email me a reset link/.test(t.text), 'not-authorized mailer error: plain message that points to an admin sign-in link, stays on the form'); await t.c.close();
  t = await forgot(j => j(429, { code: 429, error_code: 'over_email_send_rate_limit', msg: 'email rate limit exceeded' }));
  ok(/Too many reset emails/.test(t.text) && /ask Chad for a sign-in link/.test(t.text), 'rate-limit error: plain message'); await t.c.close();
  t = await forgot(j => j(500, { code: 500, error_code: 'unexpected_failure', msg: 'Error sending recovery email' }));
  ok(/could not be sent/.test(t.text) && /Copy sign-in link/.test(t.text), 'send failure: plain message'); await t.c.close();

  t = await mk(j => j(200, {}));
  await t.p.goto(BASE + '#/signin-link?th=abc&type=recovery&email=drv%40example.com'); await t.p.waitForSelector('#signin-link-tap'); await t.p.click('#signin-link-tap'); await t.p.waitForTimeout(1500);
  ok(/#\/account/.test(t.p.url()) && /Set a new password/.test(await txt(t.p)), 'in-app click-through reset link ends on Set a new password');
  await t.p.fill('form[data-form=password] [name=password]', 'NewPass123!'); await t.p.fill('form[data-form=password] [name=confirm]', 'NewPass123!'); await t.p.click('form[data-form=password] button'); await t.p.waitForTimeout(1000);
  ok(t.seen.update && t.seen.update.password === 'NewPass123!', 'the new password is sent to Supabase'); await t.c.close();

  t = await mk(j => j(200, {}));
  await t.p.goto(BASE + '#access_token=' + jwt + '&expires_in=3600&refresh_token=r1&token_type=bearer&type=recovery'); await t.p.waitForTimeout(2500);
  ok(/#\/account/.test(t.p.url()) && /Set a new password/.test(await txt(t.p)), 'default Supabase email link (session in the address) ends on Set a new password, not the login screen'); await t.c.close();

  t = await mk(j => j(200, {}));
  await t.p.goto(BASE + '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'); await t.p.waitForTimeout(1500);
  const x = await txt(t.p);
  ok(/expired or was already used/.test(x) && /Forgot password\?/.test(x) && /#\/$/.test(t.p.url()), 'expired link: says so and offers a new one'); await t.c.close();
  ok(!t.errors.length, 'no page errors'); await browser.close(); srv.close();
  console.log('PASS e2e-forgot: ' + passed + ' checks');
})().catch(e => { console.error(e.message || e); process.exit(1); });
