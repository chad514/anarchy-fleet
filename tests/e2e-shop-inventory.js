// SAMPLE e2e for admin-only Shop inventory: add an item, driver sees no page / tab / rows,
// Use on work order adds a cost line. Local fake harness only.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const PGHOST = process.env.PGHOST || '/tmp';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 20000, what = 'condition') {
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
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 25000, 'synced');
};
const go = async (p, hash, sel) => {
  if (!hash) await p.goto(APP);
  else {
    await p.evaluate(() => { const n = document.getElementById('nav'); if (n && n.classList.contains('open')) document.querySelector('.tabbar .tab[data-act=menu]')?.click(); }).catch(() => {});
    await p.goto(APP + hash);
  }
  if (sel) await p.waitForSelector(sel, { timeout: 30000 });
};

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.shop_inventory_costs, public.shop_inventory, public.work_order_costs, public.work_orders, public.units, public.invites, public.profiles cascade; delete from auth.users;");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 844 } }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept()); return { c, p }; };
  const login = async (who, email, pw) => { await go(who.p, '', 'form[data-form=login]'); await who.p.fill('form[data-form=login] [name=email]', email); await who.p.fill('form[data-form=login] [name=password]', pw); await who.p.click('form[data-form=login] button'); await who.p.waitForSelector('.tabbar', { timeout: 30000 }); await synced(who.p); };

  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Example Admin'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  await go(A.p, '#/users', 'form[data-form=user-new]');
  await A.p.fill('form[data-form=user-new] [name=name]', 'Example Driver'); await A.p.fill('form[data-form=user-new] [name=email]', 'driver@anarchy.test'); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for Example Driver'); await synced(A.p);

  const unit = (await q("insert into units (unit_number, type, year, make, model, status, odometer) values ('T-101','truck',2021,'Kenworth','T880','active',412350) returning id"))[0].id;
  const wo = (await q("insert into work_orders (wo_number, unit_id, status, shop, other_items) values (1, $1, 'open', 'In-house (our crew)', array['PSV service']) returning id", [unit]))[0].id;
  await synced(A.p);

  await go(A.p, '#/', '#tile-expired');
  await A.p.click('#more-fleet > summary');
  ok(await A.p.locator('#tile-shop-inv').count() === 1, 'admin dashboard Fleet More has Shop inventory');
  await go(A.p, '#/cat/equipment', '#cat-landing');
  ok(await A.p.locator('#cat-landing a[href="#/shop-inventory"]').count() === 1, 'admin Equipment landing lists Shop inventory');

  await go(A.p, '#/shop-inventory', '#inv-add');
  ok(await A.p.locator('h1').innerText() === 'Shop inventory', 'admin can open Shop inventory');
  await A.p.click('#inv-add');
  await A.p.waitForSelector('#inv-form');
  await A.p.fill('#inv-form [name=item]', 'Fort Vale 3" FNPT PSV');
  await A.p.fill('#inv-form [name=serial]', '22066014');
  await A.p.fill('#inv-form [name=qty]', '1');
  await A.p.fill('#inv-form [name=supplier]', 'Unified Valve Group Ltd.');
  await A.p.fill('#inv-form [name=invoice_number]', 'W15015265');
  await A.p.fill('#inv-form [name=purchase_date]', '2026-12-29');
  await A.p.fill('#inv-form [name=location]', 'Shop shelf');
  await A.p.fill('#inv-form [name=notes]', 'Serviced valve, not on a unit yet');
  await A.p.fill('#inv-form [name=unit_cost]', '397.81');
  await A.p.fill('#inv-form [name=gst]', '19.89');
  await A.p.fill('#inv-form [name=extra_fees]', '31.82');
  const receiptPath = path.join('/tmp', 'inv-receipt.jpg');
  execFileSync('python3', ['-c', 'from PIL import Image, ImageDraw; im=Image.new("RGB",(640,400),(255,255,255)); d=ImageDraw.Draw(im); d.rectangle((20,20,620,380), outline=(40,40,40), width=3); d.text((40,50),"SAMPLE RECEIPT", fill=(20,20,20)); d.text((40,90),"Unified Valve Group Ltd.", fill=(20,20,20)); d.text((40,130),"Invoice W15015265", fill=(20,20,20)); d.text((40,170),"Fort Vale 3in FNPT PSV", fill=(20,20,20)); d.text((40,210),"Serial 22066014", fill=(20,20,20)); im.save("/tmp/inv-receipt.jpg", "JPEG", quality=85)']);
  await A.p.setInputFiles('#inv-form input[data-inv-file]', receiptPath);
  try {
    await until(A.p, () => document.querySelector('#inv-new-thumbs img, #inv-new-thumbs .thumb-wrap'), null, 12000, 'receipt thumb');
  } catch (e) {
    const dump = await A.p.evaluate(() => ({ toast: [...document.querySelectorAll('.toast')].map(t => t.textContent), html: (document.getElementById('inv-new-thumbs') || {}).innerHTML, files: (document.querySelector('#inv-form input[data-inv-file]') || {}).files && document.querySelector('#inv-form input[data-inv-file]').files.length }));
    throw new Error(e.message + ' dump=' + JSON.stringify(dump));
  }
  await A.p.click('#inv-save');
  await A.p.waitForSelector('#inv-use', { timeout: 15000 });
  await synced(A.p);
  const saved = (await q("select id, item, serial, status, file_paths, location, notes from shop_inventory where serial='22066014'"))[0];
  ok(saved && saved.item.indexOf('Fort Vale') >= 0 && saved.status === 'in_stock', 'admin add item saves the Fort Vale PSV');
  ok(saved.file_paths && saved.file_paths[0] && saved.file_paths[0].indexOf('inventory/' + saved.id + '/') === 0, 'receipt path is inventory/<id>/...');
  ok(!/\$/.test(saved.location || '') && !/\$/.test(saved.notes || ''), 'location and notes have no prices');
  const cost = (await q("select unit_cost, total from shop_inventory_costs where id=$1", [saved.id]))[0];
  ok(cost && Number(cost.unit_cost) === 397.81, 'admin add item saves the unit cost in the admin-only costs table');

  await go(A.p, '#/shop-inventory/' + saved.id + '/use', '#inv-use-form');
  await A.p.selectOption('#inv-wo', wo);
  await A.p.click('#inv-use-save');
  await until(A.p, () => /Used/.test(document.body.innerText) && /WO-0001/.test(document.body.innerText), null, 15000, 'item marked used');
  await synced(A.p);
  const after = (await q("select status, used_on_work_order_id from shop_inventory where id=$1", [saved.id]))[0];
  const lines = (await q("select lines, parts_cost from work_order_costs where id=$1", [wo]))[0];
  ok(after.status === 'used' && after.used_on_work_order_id === wo, 'use-on-WO marks the item used and links the work order');
  ok(lines && lines.lines && lines.lines.some(l => /22066014/.test(l.part || l.label || '') && Number(l.price) === 397.81), 'use-on-WO adds the part, qty and price to work_order_costs.lines');

  const D = await mk();
  await login(D, 'driver@anarchy.test', 'Driver123!');
  const driverUi = await D.p.evaluate(() => ({
    store: (window.__fleet && __fleet.store.list('shop_inventory') || []).length,
    costs: (window.__fleet && __fleet.store.list('shop_inventory_costs') || []).length,
    tab: !!document.querySelector('.tabbar a[href="#/shop-inventory"]'),
    dash: !!document.getElementById('tile-shop-inv')
  }));
  ok(driverUi.store === 0 && driverUi.costs === 0, 'driver phone holds 0 inventory rows and 0 cost rows');
  ok(!driverUi.tab && !driverUi.dash, 'driver bottom bar and dashboard have no Shop inventory tab or tile');
  await D.p.click('.tabbar .tab[data-act=menu]');
  await D.p.waitForSelector('nav#nav.open');
  ok(await D.p.locator('nav#nav a[href="#/shop-inventory"]').count() === 0, 'driver menu has no Shop inventory item');
  await go(D.p, '#/cat/equipment', 'h1');
  ok(await D.p.locator('a[href="#/shop-inventory"]').count() === 0, 'driver Equipment landing has no Shop inventory tile');
  await go(D.p, '#/shop-inventory', 'main');
  const denied = await D.p.evaluate(() => document.body.innerText);
  ok(/Admins only|do not have permission/i.test(denied) && !/Fort Vale/.test(denied), 'driver opening #/shop-inventory sees no inventory page');
  const apiRows = await D.p.evaluate(async () => {
    const r = await __fleet.client.from('shop_inventory').select('id');
    const c = await __fleet.client.from('shop_inventory_costs').select('id');
    return { n: (r.data || []).length, c: (c.data || []).length, err: r.error || c.error };
  });
  ok(apiRows.n === 0 && apiRows.c === 0, 'driver API read of shop inventory returns 0 rows');

  ok(errors.length === 0, 'no page errors: ' + errors.join('; '));
  await browser.close(); await db.end();
  console.log(passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
