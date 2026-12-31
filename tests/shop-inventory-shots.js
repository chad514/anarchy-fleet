// Screenshot helper for the Shop inventory sample. Not part of npm test.
// Needs the local fake harness. Writes 390px light and dark shots.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const APP = 'http://localhost:' + (process.env.APP_PORT || 8787) + '/';
const API = 'http://localhost:' + (process.env.API_PORT || 8788);
const PGPORT = process.env.PGPORT || 54329, PGHOST = process.env.PGHOST || '/tmp';
const OUT = process.env.SHOTS || '/tmp/shop-inventory-shots';
const wait = ms => new Promise(r => setTimeout(r, ms));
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
    if (s.pendingCount()) { if (s.syncing) await s.syncing; await s.sync(); }
  });
  await until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 25000, 'synced');
};
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const receiptPath = path.join(OUT, 'sample-receipt.jpg');
  execFileSync('python3', ['-c', `
from PIL import Image, ImageDraw, ImageFont
W, H = 1000, 1180
im = Image.new("RGB", (W, H), (255, 255, 255))
d = ImageDraw.Draw(im)
bold = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 42)
title = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 36)
body = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 32)
small = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 26)
mono = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf", 30)
monob = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf", 32)
d.rectangle((18, 18, W - 18, H - 18), outline=(30, 30, 30), width=4)
y = 48
d.text((48, y), "SAMPLE RECEIPT", font=bold, fill=(20, 20, 20)); y += 56
d.text((48, y), "not a real invoice", font=small, fill=(80, 80, 80)); y += 52
d.line((48, y, W - 48, y), fill=(30, 30, 30), width=2); y += 28
d.text((48, y), "Unified Valve Group Ltd.", font=title, fill=(20, 20, 20)); y += 50
d.text((48, y), "Invoice W15015265", font=body, fill=(20, 20, 20)); y += 44
d.text((48, y), "29 Dec 2026", font=body, fill=(20, 20, 20)); y += 44
d.text((48, y), "Bill to: Anarchy Logistics Ltd", font=body, fill=(20, 20, 20)); y += 56
d.line((48, y, W - 48, y), fill=(30, 30, 30), width=2); y += 28
for name, serial, price in [
    ("Fort Vale 3in FNPT PSV", "s/n 22066014", "$397.81"),
    ("Fort Vale 3in FNPT PSV", "s/n 22066010", "$442.81"),
    ("Girard DOT-407 3in RF PSV", "s/n 69235-01", "$422.12"),
]:
    d.text((48, y), name, font=body, fill=(20, 20, 20))
    d.text((W - 48, y), price, font=mono, fill=(20, 20, 20), anchor="ra"); y += 42
    d.text((48, y), serial, font=small, fill=(70, 70, 70)); y += 52
d.line((48, y, W - 48, y), fill=(30, 30, 30), width=2); y += 28
for label, amount, strong in [
    ("Subtotal", "$1,262.74", False),
    ("GST 5%", "$63.14", False),
    ("Invoice total", "$1,325.88", True),
    ("Card processing fee", "$31.82", False),
    ("Amount paid", "$1,357.70", True),
]:
    d.text((48, y), label, font=title if strong else body, fill=(20, 20, 20))
    d.text((W - 48, y), amount, font=monob if strong else mono, fill=(20, 20, 20), anchor="ra"); y += 50
y += 20
d.line((48, y, W - 48, y), fill=(30, 30, 30), width=2); y += 28
d.text((48, y), "Serviced valves. Not on a unit yet.", font=small, fill=(70, 70, 70))
im.save("${receiptPath}", "JPEG", quality=90)
`.replace(/\n/g, '\n')]);

  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await fetch(API + '/__test/up'); await fetch(API + '/__test/appup');

  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  p.on('dialog', d => d.accept());

  // Ensure local admin + driver exist (reuse e2e users if present).
  let admin = (await q("select id from profiles where email='owner@anarchy.test'"))[0];
  if (!admin) {
    await go(p, '', 'form[data-form=login]'); await p.click('text=Create an account');
    await p.fill('form[data-form=signup] [name=name]', 'Example Admin');
    await p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test');
    await p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
    await p.click('form[data-form=signup] button'); await p.waitForSelector('text=Reminders'); await synced(p);
  } else {
    await go(p, '', 'form[data-form=login]');
    await p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test');
    await p.fill('form[data-form=login] [name=password]', 'OwnerPass1!');
    await p.click('form[data-form=login] button'); await p.waitForSelector('.tabbar', { timeout: 30000 }); await synced(p);
  }

  let unit = (await q("select id from units where unit_number='T-101'"))[0];
  if (!unit) unit = (await q("insert into units (unit_number, type, year, make, model, status, odometer) values ('T-101','truck',2021,'Kenworth','T880','active',412350) returning id"))[0];
  let wo = (await q("select id from work_orders where wo_number=1"))[0];
  if (!wo) wo = (await q("insert into work_orders (wo_number, unit_id, status, shop, other_items) values (1, $1, 'open', 'In-house (our crew)', array['PSV service']) returning id", [unit.id]))[0];

  await p.evaluate(async (receiptB64) => {
    const S = __fleet.store;
    const uuid = () => window.FleetSync.uuid();
    const items = [
      { item: 'Fort Vale 3" FNPT PSV', serial: '22066014', supplier: 'Unified Valve Group Ltd.', invoice_number: 'W15015265', purchase_date: '2026-12-29', location: 'Shop shelf', notes: 'Serviced valve, not on a unit yet', unit_cost: 397.81, gst: 19.89, extra_fees: 31.82, total: 449.52, receipt: true },
      { item: 'Fort Vale 3" FNPT PSV', serial: '22066010', supplier: 'Unified Valve Group Ltd.', invoice_number: 'W15015265', purchase_date: '2026-12-29', location: 'Shop shelf', notes: 'Serviced valve, not on a unit yet', unit_cost: 442.81, gst: 22.14, extra_fees: 0, total: 464.95 },
      { item: 'Girard DOT-407 3" RF PSV', serial: '69235-01', supplier: 'Unified Valve Group Ltd.', invoice_number: 'W15015265', purchase_date: '2026-12-29', location: 'Shop shelf', notes: 'Serviced valve, not on a unit yet', unit_cost: 422.12, gst: 21.11, extra_fees: 0, total: 443.23 },
      { item: 'Kenworth power steering pump', serial: '', part_number: '', supplier: 'Great West Kenworth', invoice_number: 'PG3617926', purchase_date: '2026-12-21', location: 'Parts cage', notes: 'Bought for the shop, not on a unit yet', unit_cost: 918.23, gst: 45.91, extra_fees: 0, total: 964.14 }
    ];
    const existing = S.list('shop_inventory');
    for (const row of existing) { await S.save('shop_inventory', Object.assign({}, row, { deleted: true })); }
    let firstId = null;
    for (const it of items) {
      const id = uuid();
      if (!firstId) firstId = id;
      const paths = [];
      if (it.receipt) {
        const bin = Uint8Array.from(atob(receiptB64), c => c.charCodeAt(0));
        const blob = new Blob([bin], { type: 'image/jpeg' });
        const fp = 'inventory/' + id + '/receipt-1.jpg';
        await S.putFile(fp, blob); paths.push(fp);
      }
      await S.save('shop_inventory', { id, item: it.item, part_number: it.part_number || null, serial: it.serial || null, qty: 1, supplier: it.supplier, invoice_number: it.invoice_number, purchase_date: it.purchase_date, location: it.location, notes: it.notes, status: 'in_stock', used_on_work_order_id: null, file_paths: paths, created_by: __fleet.user.id, deleted: false });
      await S.save('shop_inventory_costs', { id, unit_cost: it.unit_cost, gst: it.gst, extra_fees: it.extra_fees, total: it.total, deleted: false });
    }
    window.__invFirst = firstId;
    if (S.syncing) await S.syncing;
    await S.sync();
  }, fs.readFileSync(receiptPath).toString('base64'));
  await synced(p);
  const firstId = await p.evaluate(() => window.__invFirst || (__fleet.store.list('shop_inventory').find(r => r.serial === '22066014') || {}).id);

  const shot = async (name, unframe) => {
    await p.evaluate((unframe) => {
      document.querySelectorAll('.toast').forEach(t => t.remove());
      if (unframe && !document.getElementById('shot-unframe')) {
        const st = document.createElement('style'); st.id = 'shot-unframe';
        st.textContent = 'html,body{height:auto!important;overflow:visible!important}#app{height:auto!important;display:block!important;overflow:visible!important}.page-scroll,#page-scroll{overflow:visible!important;display:block!important;height:auto!important}.tabbar,nav#nav{display:none!important}';
        document.head.appendChild(st);
      }
    }, !!unframe);
    await wait(250);
    await p.screenshot({ path: path.join(OUT, name), fullPage: true });
    await p.evaluate(() => { const us = document.getElementById('shot-unframe'); if (us) us.remove(); });
  };
  const setTheme = async (mode) => {
    await p.evaluate((mode) => { localStorage.setItem('fleet-colour-mode', mode); }, mode);
    await p.reload();
    await p.waitForSelector('.tabbar', { timeout: 30000 });
    await synced(p);
  };

  for (const mode of ['light', 'dark']) {
    await setTheme(mode);
    const theme = await p.evaluate(() => document.documentElement.getAttribute('data-theme') || 'light');
    if (mode === 'dark' && theme !== 'dark') throw new Error('dark shots missing data-theme=dark, got ' + theme);
    if (mode === 'light' && theme === 'dark') throw new Error('light shots unexpectedly dark');

    await go(p, '#/shop-inventory', '#inv-list');
    await shot('list-' + mode + '-390.png');

    await go(p, '#/shop-inventory/' + firstId + '/edit', '#inv-form');
    await shot('form-' + mode + '-390.png', true);

    await go(p, '#/shop-inventory/' + firstId, '#inv-receipt');
    await until(p, () => { const img = document.querySelector('#inv-receipt img[data-file]'); return img && img.src && img.src.indexOf('blob:') === 0; }, null, 15000, 'receipt image');
    await shot('detail-receipt-' + mode + '-390.png', true);

    await go(p, '#/shop-inventory/' + firstId + '/use', '#inv-use-form');
    await p.evaluate(() => { const b = document.querySelector('[data-act=draft-discard], button'); const btns = [...document.querySelectorAll('button')]; const d = btns.find(x => /Discard them/i.test(x.textContent || '')); if (d) d.click(); });
    await p.selectOption('#inv-use-form select', { index: 1 }).catch(() => {});
    await p.evaluate(() => { const d = [...document.querySelectorAll('button')].find(x => /Discard them/i.test(x.textContent || '')); if (d) d.click(); });
    await shot('use-wo-' + mode + '-390.png');
  }

  const darkCheck = [];
  for (const f of fs.readdirSync(OUT).filter(n => n.includes('-dark-'))) darkCheck.push(f);
  console.log('shots', fs.readdirSync(OUT).filter(n => n.endsWith('.png')).join(', '));
  console.log('firstId', firstId);
  await browser.close(); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
