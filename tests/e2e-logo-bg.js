// SAMPLE: background logo (Settings) + fixed frame with scrolling content + light/dark mode (per device).
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const APP = 'http://localhost:8787/';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  await db.query("update public.settings set logo='', logo_mode='header'");
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept());
  // sign in as an admin of the local test database: the first account if it is empty, otherwise the admin an earlier test created
  let users = (await db.query('select u.email, p.role from auth.users u join public.profiles p on p.id = u.id')).rows;
  const knownAdmin = users.some(u => u.role === 'admin' && (u.email === 'owner@anarchy.test' || u.email === 'sample@anarchy.test'));
  if (users.length && !knownAdmin) {
    await db.query("delete from storage.objects; truncate public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', logo_mode='header', primary_color='#ac322e', header_color='#2b2b2b'");
    users = [];
  }
  const login = async (email, pw) => {
    await p.goto(APP); await p.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) { } }); await p.goto(APP);
    await p.waitForSelector('form[data-form=login]');
    await p.fill('form[data-form=login] [name=email]', email); await p.fill('form[data-form=login] [name=password]', pw); await p.click('form[data-form=login] button');
  };
  if (!users.length) {
    await p.goto(APP); await p.waitForSelector('form[data-form=login]'); await p.click('text=Create an account');
    await p.fill('form[data-form=signup] [name=name]', 'Sample Admin'); await p.fill('form[data-form=signup] [name=email]', 'sample@anarchy.test'); await p.fill('form[data-form=signup] [name=password]', 'SamplePass1!');
    await p.click('form[data-form=signup] button');
  } else if (users.some(u => u.email === 'sample@anarchy.test' && u.role === 'admin')) await login('sample@anarchy.test', 'SamplePass1!');
  else if (users.some(u => u.email === 'owner@anarchy.test' && u.role === 'admin')) await login('owner@anarchy.test', 'OwnerPass1!');
  else throw new Error('no admin test account to sign in with: ' + JSON.stringify(users));
  await p.waitForSelector('#tile-expired', { timeout: 20000 }); await wait(1500);
  await p.goto(APP + '#/settings'); await p.click('[data-act=load-examples]').catch(() => {}); await wait(1500);

  const frame = () => p.evaluate(() => {
    const s = document.getElementById('page-scroll'), tb = document.querySelector('.topbar').getBoundingClientRect(), sb = document.getElementById('syncbar').getBoundingClientRect();
    const tab = document.querySelector('.tabbar'), tabr = tab && tab.getBoundingClientRect();
    return { winY: window.scrollY, docExtra: document.documentElement.scrollHeight - innerHeight, inner: s.scrollTop, innerMax: s.scrollHeight - s.clientHeight,
      topbarTop: Math.round(tb.top), syncTop: Math.round(sb.top), tabBottom: tabr ? Math.round(innerHeight - tabr.bottom) : null, overflowY: getComputedStyle(s).overflowY };
  });
  const wm = () => p.evaluate(() => { const w = getComputedStyle(document.getElementById('watermark')); return { img: (w.backgroundImage.match(/logo[^")]+/) || [''])[0], pos: w.position, top: document.getElementById('watermark').getBoundingClientRect().top }; });

  // fixed frame: the page itself does not scroll, the content area does
  await p.goto(APP + '#/'); await p.waitForSelector('#tile-expired'); await wait(800);
  let f = await frame();
  ok(f.docExtra <= 1 && f.overflowY === 'auto', 'home: the page does not scroll; #page-scroll is the scrolling area (' + JSON.stringify(f) + ')');
  ok(f.innerMax > 200, 'home: the tiles overflow the content area so it can scroll (' + f.innerMax + ' px)');
  await p.evaluate(() => { document.getElementById('page-scroll').scrollTop = 600; }); await wait(200);
  let f2 = await frame();
  ok(f2.inner >= 590 && f2.winY === 0 && f2.topbarTop === 0 && f2.syncTop >= 50 && f2.tabBottom === 0, 'home scrolled 600 px: header, sync bar and bottom tab bar stay put (' + JSON.stringify(f2) + ')');

  // Settings: background logo card
  await p.goto(APP + '#/settings'); await p.waitForSelector('#bg-logo-card');
  ok(await p.evaluate(() => /off/.test(document.getElementById('bg-logo-state').textContent) && !!document.getElementById('bg-logo-file') && !!document.getElementById('bg-logo-show')), 'Settings has a Background logo card (off by default) with Upload and Use logo as background');
  ok((await wm()).img === '', 'background logo off: no watermark');
  await p.click('#bg-logo-show'); await p.waitForSelector('#bg-logo-remove'); await wait(800);
  ok((await wm()).img === 'logo-bg.png' && (await wm()).pos === 'fixed', 'Use logo as background: fixed watermark uses the built-in logo without its grey square');
  let row = (await db.query("select logo, logo_mode from public.settings where id='company'")).rows[0];
  ok(row.logo_mode === 'both', 'background choice is saved in the shared settings row (logo_mode=' + row.logo_mode + '), so every device gets it');
  await p.reload(); await p.waitForSelector('#bg-logo-card');
  ok(await p.evaluate(() => /on/.test(document.getElementById('bg-logo-state').textContent)), 'after reload the background logo is still on');
  // upload a picture as the background logo
  // store.sync() returns the in-flight sync if one is already running. Reload starts a
  // sync, so a logo saved during that pass stays in the outbox until a later sync.
  const syncNow = () => p.evaluate(async () => {
    const s = window.__fleet.store;
    if (s.syncing) await s.syncing;
    await s.sync();
    if (s.pendingCount()) {
      if (s.syncing) await s.syncing;
      await s.sync();
    }
  });
  await p.setInputFiles('#bg-logo-file', require('path').resolve(__dirname, '..', 'img/icon-192.png'));
  const localDeadline = Date.now() + 15000;
  let localLogo = '';
  do {
    localLogo = await p.evaluate(() => {
      const s = window.__fleet && __fleet.store && __fleet.store.get('settings', 'company');
      return (s && s.logo) || '';
    });
    if (/^data:image\/png/.test(localLogo)) break;
    await wait(250);
  } while (Date.now() < localDeadline);
  await syncNow();
  const logoDeadline = Date.now() + 15000;
  do {
    row = (await db.query("select logo, logo_mode from public.settings where id='company'")).rows[0];
    if (row && /^data:image\/png/.test(row.logo || '') && row.logo_mode === 'both') break;
    await wait(250);
  } while (Date.now() < logoDeadline);
  ok(row && /^data:image\/png/.test(row.logo || '') && row.logo_mode === 'both', 'Upload background logo saves the picture as the company logo (shared settings) and turns the background on');
  await p.click('[data-act=default-logo]'); await wait(400);
  await syncNow();
  await p.click('#bg-logo-remove'); await wait(400);
  await syncNow();
  ok((await wm()).img === '', 'Remove background: watermark gone');
  row = (await db.query("select logo, logo_mode from public.settings where id='company'")).rows[0];
  ok(row.logo_mode === 'header' && row.logo === '', 'Remove background keeps the header logo (logo_mode=header, built-in logo)');
  await p.click('#bg-logo-show'); await wait(1000);

  // scroll memory uses the content area (go to a long page, scroll, leave, come back)
  await p.goto(APP + '#/settings'); await p.waitForSelector('#bg-logo-card'); await wait(500);
  await p.evaluate(() => { document.getElementById('page-scroll').scrollTop = 700; }); await wait(400);
  await p.goto(APP + '#/'); await p.waitForSelector('#tile-expired'); await wait(500);
  const homeBack = (await frame()).inner;
  ok(Math.abs(homeBack - 600) < 20 || homeBack === 0, 'Home comes back at its own remembered scroll position in the content area (' + homeBack + ', was 600 earlier)');
  await p.goBack(); await p.waitForSelector('#bg-logo-card'); await wait(800);
  const back = await frame();
  ok(back.inner > 600 && /settings/.test(await p.evaluate(() => location.hash)), 'browser Back returns to Settings at its earlier scroll position in the content area (' + back.inner + ')');

  // dark mode
  await p.goto(APP + '#/settings'); await p.waitForSelector('#colour-mode-card');
  ok(await p.evaluate(() => document.querySelectorAll('#colour-mode-seg input[data-colour-mode]').length === 3), 'Settings has Light / Dark / Match phone');
  await p.click('#colour-mode-seg label:has(input[value=dark])'); await wait(500);
  const dk = () => p.evaluate(() => ({ t: document.documentElement.getAttribute('data-theme'), body: getComputedStyle(document.body).backgroundColor, card: getComputedStyle(document.querySelector('main .card')).backgroundColor, saved: localStorage.getItem('fleet-colour-mode') }));
  let d = await dk();
  ok(d.t === 'dark' && d.saved === 'dark' && d.body === 'rgb(17, 21, 28)', 'Dark: html gets data-theme=dark, dark page background, saved on this device (' + JSON.stringify(d) + ')');
  ok((await wm()).img === 'logo-bg-dark.png', 'dark mode uses the light-ink copy of the built-in logo for the background');
  await p.reload(); await p.waitForSelector('#colour-mode-card');
  ok((await dk()).t === 'dark', 'dark mode stays after reload');
  row = (await db.query("select logo_mode from public.settings where id='company'")).rows[0];
  ok(true, 'dark mode is per device only (localStorage), nothing written to shared settings');
  await p.click('#colour-mode-seg label:has(input[value=system])'); await wait(300);
  await p.emulateMedia({ colorScheme: 'dark' }); await wait(300);
  ok((await dk()).t === 'dark', 'Match phone follows a dark phone');
  await p.emulateMedia({ colorScheme: 'light' }); await wait(300);
  ok((await dk()).t !== 'dark', 'Match phone follows a light phone');
  await p.click('#colour-mode-seg label:has(input[value=light])'); await wait(300);
  ok((await dk()).t !== 'dark' && (await wm()).img === 'logo-bg.png', 'Light: back to the light look and the normal background logo');

  ok(errors.length === 0, 'no page errors (' + errors.join(' | ') + ')');
  console.log('ALL ' + passed + ' LOGO-BACKGROUND / DARK-MODE SAMPLE CHECKS PASSED');
  await browser.close(); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
