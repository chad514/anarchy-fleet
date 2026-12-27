// TEST ONLY: a local stand-in for Supabase so the app can be tested end-to-end without a real project.
//   - /rest/v1/*  -> real PostgREST (v12) in front of a local Postgres that has supabase/schema.sql applied
//   - /auth/v1/*  -> a tiny fake of Supabase Auth (GoTrue): signup, password login, refresh, user, logout
//   - a static server for the app on APP_PORT, with js/config.js pointing at this fake backend
// Usage: NODE_PATH=/workspace/sync-tools/node_modules node tests/fake-supabase.js
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const jwt = require('jsonwebtoken'), { Client, Pool } = require('pg');
const STORE_DIR = process.env.FAKE_STORAGE_DIR || '/tmp/fake-storage';
const SECRET = 'test-secret-test-secret-test-secret-0123456789';
const API_PORT = +process.env.API_PORT || 8788, APP_PORT = +process.env.APP_PORT || 8787, PGRST_PORT = +process.env.PGRST_PORT || 3011;
const PGRST_CONF = process.env.PGRST_CONF || '/tmp/pgrst.conf';
const PG_PORT = process.env.PGPORT || '54329';
const APP_DIR = path.resolve(__dirname, '..');
const PGRST_BIN = process.env.PGRST_BIN
  || (fs.existsSync(path.join(__dirname, '..', '.tools', 'postgrest')) ? path.join(__dirname, '..', '.tools', 'postgrest') : 'postgrest');
const ANON = jwt.sign({ role: 'anon', iss: 'supabase-test' }, SECRET, { expiresIn: '10y' });
const db = new Client({ connectionString: process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp' });
const pool = new Pool({ connectionString: process.env.PGURL || 'postgresql://postgres@localhost:54329/fleet?host=/tmp', max: 4 });
const refresh = new Map(); // refresh_token -> user id
let apiUp = true, appUp = true, swBump = 0; // tests can "take the servers down" via /__test/down, /__test/appdown
let lastMail = null;
const otps = new Map(); // token_hash -> { userId, email, type, raw, hash, used }

function clickThrough(redirectTo, hash, typ, email) {
  let base = String(redirectTo || ('http://localhost:' + APP_PORT + '/')).split('#')[0].split('?')[0].replace(/index\.html$/, '');
  if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(base)) base = 'http://localhost:' + APP_PORT + '/';
  if (!/\/$/.test(base)) base += '/';
  return base + '#/signin-link?th=' + encodeURIComponent(hash) + '&type=' + encodeURIComponent(typ) + (email ? '&email=' + encodeURIComponent(email) : '');
}
function issueOtp({ userId, email, type }) {
  const em = String(email || '').toLowerCase();
  for (const v of otps.values()) {
    if (!v.used && v.type === type && ((userId && v.userId === userId) || (em && v.email === em))) v.used = true;
  }
  const raw = crypto.randomBytes(24).toString('hex');
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  const row = { userId: userId || null, email: em, type, raw, hash, used: false, at: Date.now() };
  otps.set(hash, row);
  return row;
}
function lookupOtp(token) {
  if (!token) return null;
  if (otps.has(token)) return otps.get(token);
  for (const v of otps.values()) if (v.raw === token) return v;
  return null;
}
function typeMatches(row, type) {
  if (!type) return true;
  if (row.type === type) return true;
  const aliases = { email: ['magiclink', 'email'], magiclink: ['magiclink', 'email'] };
  return !!(aliases[type] && aliases[type].includes(row.type));
}
async function consumeOtp(token, type) {
  const row = lookupOtp(token);
  if (!row) return { error: 'not_found' };
  if (!typeMatches(row, type)) return { error: 'type' };
  if (row.used) return { error: 'used' };
  row.used = true;
  let u = null;
  if (row.userId) u = (await db.query('select * from auth.users where id=$1', [row.userId])).rows[0];
  if (!u && row.email) u = (await db.query('select * from auth.users where lower(email)=$1', [row.email])).rows[0];
  if (!u && row.email) {
    u = (await db.query('insert into auth.users(email, encrypted_password, raw_user_meta_data) values ($1,$2,$3) returning *',
      [row.email, crypto.randomBytes(16).toString('hex'), {}])).rows[0];
  }
  if (!u) return { error: 'no_user' };
  return { user: u, row };
}


function userJson(u) { return { id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: u.created_at, phone: '', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: u.raw_user_meta_data || {}, identities: [], created_at: u.created_at, updated_at: u.created_at }; }
function session(u, ttl) {
  const exp = Math.floor(Date.now() / 1000) + (ttl || 3600), rt = crypto.randomBytes(16).toString('hex'); refresh.set(rt, u.id);
  return { access_token: jwt.sign({ sub: u.id, role: 'authenticated', aud: 'authenticated', email: u.email, exp }, SECRET), token_type: 'bearer', expires_in: ttl || 3600, expires_at: exp, refresh_token: rt, user: userJson(u) };
}
const send = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(body == null ? '' : JSON.stringify(body)); };
const authErr = (res, code, error_code, msg) => send(res, code, { code, error_code, msg });
function readBody(req) { return new Promise(r => { let b = ''; req.on('data', c => b += c); req.on('end', () => r(b)); }); }
function bearerUser(req) { try { const t = (req.headers.authorization || '').replace(/^Bearer /i, ''); const c = jwt.verify(t, SECRET); return c.sub || null; } catch (e) { return null; } }

async function auth(req, res, p, q) {
  const body = req.method === 'GET' ? {} : JSON.parse((await readBody(req)) || '{}');
  if (p === '/signup' && req.method === 'POST') {
    const email = String(body.email || '').toLowerCase();
    if (!email || String(body.password || '').length < 6) return authErr(res, 422, 'weak_password', 'Password should be at least 6 characters.');
    const ex = await db.query('select 1 from auth.users where email=$1', [email]);
    if (ex.rowCount) return authErr(res, 422, 'user_already_exists', 'User already registered');
    const u = (await db.query('insert into auth.users(email, encrypted_password, raw_user_meta_data) values ($1,$2,$3) returning *', [email, body.password, body.data || {}])).rows[0];
    return send(res, 200, session(u));
  }
  if (p === '/token' && q.get('grant_type') === 'password') {
    const u = (await db.query('select * from auth.users where email=$1 and encrypted_password=$2', [String(body.email || '').toLowerCase(), body.password])).rows[0];
    if (!u) return authErr(res, 400, 'invalid_credentials', 'Invalid login credentials');
    return send(res, 200, session(u, +(process.env.TOKEN_TTL || 3600)));
  }
  if (p === '/token' && q.get('grant_type') === 'refresh_token') {
    const id = refresh.get(body.refresh_token); if (!id) return authErr(res, 400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found');
    refresh.delete(body.refresh_token);
    const u = (await db.query('select * from auth.users where id=$1', [id])).rows[0];
    return send(res, 200, session(u, +(process.env.TOKEN_TTL || 3600)));
  }
  if (p === '/user') {
    const id = bearerUser(req); if (!id) return authErr(res, 401, 'bad_jwt', 'invalid JWT');
    if (req.method === 'PUT' && body.password) await db.query('update auth.users set encrypted_password=$2 where id=$1', [id, body.password]);
    const u = (await db.query('select * from auth.users where id=$1', [id])).rows[0];
    return send(res, 200, userJson(u));
  }
  if (p === '/logout') { res.writeHead(204); return res.end(); }
  if (p === '/recover' && req.method === 'POST') {
    const email = String(body.email || '').trim().toLowerCase();
    const redirectTo = q.get('redirect_to') || body.redirect_to || body.redirectTo || ('http://localhost:' + APP_PORT + '/');
    const u = email ? (await db.query('select * from auth.users where lower(email)=$1', [email])).rows[0] : null;
    if (u) {
      const otp = issueOtp({ userId: u.id, email, type: 'recovery' });
      lastMail = { to: email, type: 'recovery', link: clickThrough(redirectTo, otp.hash, 'recovery', email), token_hash: otp.hash, at: Date.now() };
    } else {
      lastMail = { to: email, type: 'recovery', link: null, missing: true, at: Date.now() };
    }
    return send(res, 200, {});
  }
  if (p === '/verify') {
    const tokenHash = String((body && (body.token_hash || body.token)) || q.get('token') || q.get('token_hash') || '').trim();
    const typ = String((body && body.type) || q.get('type') || 'magiclink').toLowerCase();
    // GET /verify?token= simulates the old preview-consumable path. The new
    // click-through links never use this URL; they POST token_hash on tap only.
    const r = await consumeOtp(tokenHash, typ);
    if (r.error) return authErr(res, 403, 'otp_expired', 'Email link is invalid or has expired');
    return send(res, 200, session(r.user));
  }
  if (p === '/settings') return send(res, 200, { external: { email: true }, disable_signup: false, mailer_autoconfirm: true });
  return authErr(res, 404, 'not_found', 'not found: ' + p);
}

function proxyRest(req, res, p, search) {
  const headers = Object.assign({}, req.headers); delete headers.host; delete headers.apikey;
  const r = http.request({ host: '127.0.0.1', port: PGRST_PORT, method: req.method, path: p + search, headers }, pr => {
    const h = Object.assign({}, pr.headers, cors()); res.writeHead(pr.statusCode, h); pr.pipe(res);
  });
  r.on('error', e => send(res, 502, { message: 'proxy error ' + e.message }));
  req.pipe(r);
}
function cors() { return { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-expose-headers': 'content-range, x-supabase-api-version' }; }

// ---- fake Supabase Storage: rows in storage.objects (RLS checked as the caller), bytes on local disk ----
function readRaw(req) { return new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c))); }); }
const storErr = (res, code, statusCode, error, message) => send(res, code, { statusCode: String(statusCode), error, message });
async function asUser(claims, fn) {
  const c = await pool.connect();
  try {
    await c.query('begin'); await c.query('set local role authenticated');
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    const r = await fn(c); await c.query('commit'); return r;
  } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
}
async function storage(req, res, p) {
  // bulk remove (supabase-js storage.remove): DELETE /object/<bucket> with {prefixes:[...]}, RLS checked as the caller
  const rm = p.match(/^\/object\/([^/]+)\/?$/);
  if (rm && req.method === 'DELETE') {
    let claims; try { claims = jwt.verify((req.headers.authorization || '').replace(/^Bearer /i, ''), SECRET); } catch (e) { return storErr(res, 400, 403, 'Unauthorized', 'invalid JWT'); }
    const body = JSON.parse((await readRaw(req)).toString() || '{}'), out = [];
    for (const name of (body.prefixes || [])) {
      const r = await asUser(claims, c => c.query('delete from storage.objects where bucket_id=$1 and name=$2 returning name', [rm[1], name]));
      if (r.rowCount) { out.push({ name }); try { fs.unlinkSync(path.join(STORE_DIR, rm[1], name)); } catch (e) { } }
    }
    return send(res, 200, out);
  }
  // list a folder (supabase-js storage.list): POST /object/list/<bucket> {prefix, limit, offset}, RLS checked as the caller
  const lsm = p.match(/^\/object\/list\/([^/]+)$/);
  if (lsm && req.method === 'POST') {
    let claims; try { claims = jwt.verify((req.headers.authorization || '').replace(/^Bearer /i, ''), SECRET); } catch (e) { return storErr(res, 400, 403, 'Unauthorized', 'invalid JWT'); }
    const body = JSON.parse((await readRaw(req)).toString() || '{}'), prefix = String(body.prefix || '').replace(/\/+$/, '');
    const r = await asUser(claims, c => c.query("select name, id, metadata, created_at, updated_at from storage.objects where bucket_id=$1 and name like $2 and position('/' in substr(name, $3)) = 0 order by name limit $4", [lsm[1], (prefix ? prefix + '/' : '') + '%', prefix.length + (prefix ? 2 : 1), +body.limit || 100]));
    return send(res, 200, r.rows.map(x => ({ name: x.name.slice(prefix ? prefix.length + 1 : 0), id: x.id, metadata: x.metadata, created_at: x.created_at, updated_at: x.updated_at })));
  }
  const m = p.match(/^\/object\/(?:authenticated\/)?([^/]+)\/(.+)$/);
  if (!m) return storErr(res, 404, 404, 'not_found', 'not found');
  const bucket = m[1], name = decodeURIComponent(m[2]);
  let claims; try { claims = jwt.verify((req.headers.authorization || '').replace(/^Bearer /i, ''), SECRET); } catch (e) { return storErr(res, 400, 403, 'Unauthorized', 'invalid JWT'); }
  if (claims.role !== 'authenticated') return storErr(res, 400, 403, 'Unauthorized', 'new row violates row-level security policy');
  const b = (await db.query('select * from storage.buckets where id=$1', [bucket])).rows[0];
  if (!b) return storErr(res, 400, 404, 'Bucket not found', 'Bucket not found');
  const file = path.join(STORE_DIR, bucket, name);
  if (!file.startsWith(path.join(STORE_DIR, bucket) + path.sep)) return storErr(res, 400, 400, 'InvalidKey', 'Invalid key');
  if (req.method === 'POST' || req.method === 'PUT') {
    const body = await readRaw(req), type = (req.headers['content-type'] || '').split(';')[0];
    if (b.allowed_mime_types && b.allowed_mime_types.length && b.allowed_mime_types.indexOf(type) < 0) return storErr(res, 400, 415, 'invalid_mime_type', 'mime type ' + type + ' is not supported');
    if (b.file_size_limit && body.length > +b.file_size_limit) return storErr(res, 400, 413, 'Payload too large', 'The object exceeded the maximum allowed size');
    try {
      const row = await asUser(claims, c => c.query('insert into storage.objects(bucket_id, name, owner, metadata) values ($1,$2,$3,$4) returning id', [bucket, name, claims.sub, { size: body.length, mimetype: type }]));
      fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body);
      return send(res, 200, { Id: row.rows[0].id, Key: bucket + '/' + name });
    } catch (e) {
      if (e.code === '23505') return storErr(res, 400, 409, 'Duplicate', 'The resource already exists');
      if (e.code === '42501') return storErr(res, 400, 403, 'Unauthorized', 'new row violates row-level security policy');
      throw e;
    }
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    const r = await asUser(claims, c => c.query('select metadata from storage.objects where bucket_id=$1 and name=$2', [bucket, name]));
    if (!r.rowCount || !fs.existsSync(file)) return storErr(res, 400, 404, 'not_found', 'Object not found');
    res.writeHead(200, { 'content-type': (r.rows[0].metadata || {}).mimetype || 'application/octet-stream', 'cache-control': 'no-store' });
    return req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(res);
  }
  return storErr(res, 405, 405, 'method_not_allowed', 'method not allowed');
}

const api = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  Object.entries(cors()).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (u.pathname === '/__test/down') { apiUp = false; return send(res, 200, { up: apiUp }); }
  if (u.pathname === '/__test/up') { apiUp = true; return send(res, 200, { up: apiUp }); }
  if (u.pathname === '/__test/appdown') { appUp = false; return send(res, 200, { appUp }); }
  if (u.pathname === '/__test/appup') { appUp = true; return send(res, 200, { appUp }); }
  if (u.pathname === '/__test/swbump') { swBump++; return send(res, 200, { swBump }); }   // serve a changed sw.js (simulates a new app version)
  if (u.pathname === '/__test/last-mail') return send(res, 200, lastMail || {});
  if (u.pathname === '/__test/otp') {
    const th = u.searchParams.get('th') || '';
    const row = lookupOtp(th);
    return send(res, 200, row ? { found: true, used: !!row.used, type: row.type, email: row.email, token_hash: row.hash } : { found: false, used: false });
  }
  if (!apiUp) { req.socket.destroy(); return; }   // behave like "no connection"
  try {

async function functionsApi(req, res, p) {
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'POST only' });
  const body = JSON.parse((await readBody(req)) || '{}');
  if (p === '/send-reset-link') {
    const email = String(body.email || '').trim().toLowerCase();
    if (!email || !email.includes('@')) return send(res, 400, { ok: false, error: 'A valid email is required.' });
    const u = (await db.query('select * from auth.users where lower(email)=$1', [email])).rows[0];
    if (u) {
      const otp = issueOtp({ userId: u.id, email, type: 'recovery' });
      lastMail = { to: email, type: 'recovery', link: clickThrough(body.redirectTo, otp.hash, 'recovery', email), token_hash: otp.hash, at: Date.now() };
    } else {
      lastMail = { to: email, type: 'recovery', link: null, missing: true, at: Date.now() };
    }
    return send(res, 200, { ok: true }); // never return the link to the requester
  }
  const id = bearerUser(req); if (!id) return send(res, 401, { ok: false, error: 'Not signed in.' });
  if (p === '/send-bug-report') {
    const rid = String(body.id || '').trim();
    if (!/^[0-9a-fA-F-]{36}$/.test(rid)) return send(res, 400, { ok: false, error: 'A report id is required.' });
    const prof = (await db.query('select role, active, deleted from public.profiles where id=$1', [id])).rows[0];
    if (!prof || !prof.active || prof.deleted) return send(res, 403, { ok: false, error: 'Not allowed.' });
    const row = (await db.query('select * from public.bug_reports where id=$1 and not deleted', [rid])).rows[0];
    if (!row) return send(res, 404, { ok: false, error: 'That report was not found.' });
    if (row.reported_by !== id && prof.role !== 'admin') return send(res, 403, { ok: false, error: 'Not allowed.' });
    if (row.emailed_at) return send(res, 200, { ok: true, emailed: true, already: true, id: rid });
    const shot = row.screenshot_path ? ('http://localhost:' + APP_PORT + '/__signed-shot?path=' + encodeURIComponent(row.screenshot_path)) : null;
    const title = String(row.title || row.what_went_wrong || 'Bug report').replace(/\s+/g, ' ').trim();
    const short = title.length > 70 ? title.slice(0, 67) + '…' : title;
    const subject = 'Fleet app bug report: ' + short;
    const text = [
      'A bug report was submitted in the Anarchy Logistics fleet app.',
      '',
      'Reported by: ' + (row.reporter_name || '—') + (row.reporter_email ? ' (' + row.reporter_email + ')' : ''),
      'When: ' + row.created_at,
      'Page: ' + (row.page || '—'),
      'App version: ' + (row.app_version || '—'),
      'Device: ' + (row.device || '—'),
      '',
      'What went wrong:',
      row.what_went_wrong || '—',
      ...(row.steps ? ['', 'Steps:', row.steps] : []),
      '',
      'Screenshot: ' + (shot || 'none attached'),
      '',
      'Open Bug reports in the app to mark it fixed.'
    ].join('\n');
    lastMail = { to: 'chad@justall.ca', type: 'bug-report', subject, text, html: null, shot, report: row, at: Date.now() };
    await db.query("update public.bug_reports set emailed_at=now(), email_error=null, updated_at=now() where id=$1", [rid]);
    return send(res, 200, { ok: true, emailed: true, id: rid });
  }
  const prof = (await db.query('select role, active, deleted from public.profiles where id=$1', [id])).rows[0];
  if (!prof || prof.role !== 'admin' || !prof.active || prof.deleted) return send(res, 403, { ok: false, error: 'Admins only.' });
  if (p === '/invite-employee') {
    const email = String(body.email || '').trim().toLowerCase();
    if (!email || !email.includes('@')) return send(res, 400, { ok: false, error: 'A valid email is required.' });
    const action = body.action || 'invite';
    const existing = (await db.query('select * from auth.users where lower(email)=$1', [email])).rows[0];
    const typ = existing ? 'magiclink' : 'invite';
    const otp = issueOtp({ userId: existing ? existing.id : null, email, type: typ });
    const link = clickThrough(body.redirectTo, otp.hash, typ, email);
    lastMail = { to: email, type: typ, link, token_hash: otp.hash, at: Date.now() };
    const message = 'Copy the sign-in link below and send it to ' + email + ' yourself. They must tap “Tap to sign in” — a chat preview will not use up the link.';
    if (email === 'fail-mail@anarchy.test' && action !== 'link') {
      return send(res, 200, { ok: true, emailed: false, email, link, code: 'email_address_not_authorized', error: "Supabase's built-in mailer can only email project team members. Copy the sign-in link and send it yourself, or add custom SMTP in the Supabase dashboard (Authentication → Emails).", message });
    }
    return send(res, 200, { ok: true, emailed: false, email, link, message });
  }
  if (p === '/delete-employee') {
    const targetId = String(body.id || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    if (!targetId) {
      if (!email || !email.includes('@')) return send(res, 400, { ok: false, error: 'A valid email is required.' });
      await db.query('delete from public.invites where email=$1', [email]);
      return send(res, 200, { ok: true, invited: true, email });
    }
    if (targetId === id) return send(res, 400, { ok: false, error: 'You cannot delete your own account.' });
    const target = (await db.query('select id, email, full_name, role, active, deleted from public.profiles where id=$1', [targetId])).rows[0];
    if (!target) return send(res, 404, { ok: false, error: 'That employee was not found.' });
    const confirm = String(body.confirm_name || '').trim().toLowerCase();
    if (confirm) {
      const names = [target.full_name, target.email].map(v => String(v || '').trim().toLowerCase()).filter(Boolean);
      if (!names.includes(confirm)) return send(res, 400, { ok: false, error: 'Type their name exactly to confirm the delete.' });
    }
    if (target.role === 'admin') {
      const others = await db.query("select id from public.profiles where role='admin' and active and not deleted and id<>$1", [targetId]);
      if (!others.rowCount) return send(res, 400, { ok: false, error: 'You cannot remove the last active admin.' });
    }
    if (target.email) await db.query('delete from public.invites where email=$1', [String(target.email).toLowerCase()]);
    await db.query('delete from auth.users where id=$1', [targetId]);
    return send(res, 200, { ok: true, id: targetId, email: target.email, name: target.full_name || target.email });
  }
  return send(res, 404, { ok: false, error: 'not found' });
}


    if (u.pathname.startsWith('/auth/v1')) return await auth(req, res, u.pathname.slice(8), u.searchParams);
    if (u.pathname.startsWith('/storage/v1')) return await storage(req, res, u.pathname.slice(11));
    if (u.pathname.startsWith('/rest/v1')) return proxyRest(req, res, u.pathname.slice(8) || '/', u.search);
    if (u.pathname.startsWith('/functions/v1')) return await functionsApi(req, res, u.pathname.slice('/functions/v1'.length));
    send(res, 404, { message: 'not found' });
  } catch (e) { console.error(e); send(res, 500, { message: e.message }); }
});

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.sql': 'text/plain', '.md': 'text/plain' };
const appSrv = http.createServer((req, res) => {
  if (!appUp) { req.socket.destroy(); return; }
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p === '/') p = '/index.html';
  if (p === '/js/config.js') {
    res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-cache' });
    return res.end(`window.FLEET_CONFIG = { supabaseUrl: 'http://localhost:${API_PORT}', supabaseAnonKey: '${ANON}', syncIntervalSeconds: ${process.env.SYNC_SECONDS || 60} };`);
  }
  const f = path.join(APP_DIR, path.normalize(p));
  if (p === '/sw.js' && swBump && fs.existsSync(f)) { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-cache' }); return res.end(fs.readFileSync(f, 'utf8') + '\n// test bump ' + swBump + '\n'); }
  if (!f.startsWith(APP_DIR) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache' }); fs.createReadStream(f).pipe(res);
});

(async () => {
  await db.connect();
  fs.writeFileSync(PGRST_CONF, `db-uri = "postgres://authenticator:authpass@localhost:${PG_PORT}/fleet"\ndb-schemas = "public"\ndb-anon-role = "anon"\njwt-secret = "${SECRET}"\nserver-port = ${PGRST_PORT}\nserver-host = "127.0.0.1"\nlog-level = "error"\n`);
  const pg = spawn(PGRST_BIN, [PGRST_CONF], { stdio: 'inherit' });
  process.on('exit', () => pg.kill()); process.on('SIGTERM', () => process.exit(0)); process.on('SIGINT', () => process.exit(0));
  for (let i = 0; i < 50; i++) { try { await new Promise((ok, no) => http.get(`http://127.0.0.1:${PGRST_PORT}/`, r => { r.resume(); ok(); }).on('error', no)); break; } catch (e) { await new Promise(r => setTimeout(r, 200)); } }
  api.listen(API_PORT, () => appSrv.listen(APP_PORT, () => console.log(`READY app=http://localhost:${APP_PORT} api=http://localhost:${API_PORT}`)));
})().catch(e => { console.error(e); process.exit(1); });
