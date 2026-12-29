// History tap: office opens the filed Anarchy work order PDF when one exists;
// a work order with no PDF yet still opens the WO view, and Back returns to the same list.
// Drivers never get the priced PDF and open the WO view without costs.
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const APP_PORT = process.env.APP_PORT || 8787, API_PORT = process.env.API_PORT || 8788, PGPORT = process.env.PGPORT || 54329;
const APP = 'http://localhost:' + APP_PORT + '/', API = 'http://localhost:' + API_PORT;
const PGHOST = process.env.PGHOST || '/tmp';
const STORE = process.env.FAKE_STORAGE_DIR || '/tmp/fake-storage';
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
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel, { timeout: 30000 }); };
const hashOf = p => p.evaluate(() => location.hash || '#/');
const scrollY = p => p.evaluate(() => { const el = document.getElementById('page-scroll'); return el ? el.scrollTop : window.scrollY; });
const fileReady = (page, pdfPath) => until(page, path => {
  const a = [...document.querySelectorAll('a[data-file-link]')].find(x => x.getAttribute('data-file-link') === path);
  return !!(a && a.classList.contains('file-ready') && a.getAttribute('href'));
}, pdfPath, 20000, 'PDF button ready ' + pdfPath);
async function tapOpensPdf(page, context, tap, stayHash, pdfPath, label) {
  await fileReady(page, pdfPath);
  const popupP = context.waitForEvent('page', { timeout: 15000 });
  await tap();
  const popup = await popupP;
  await wait(400);
  const hh = await hashOf(page);
  ok(hh.indexOf(stayHash) === 0, label + ' stays on ' + stayHash + ' (' + hh + ')');
  const href = popup.url();
  ok(/^blob:/.test(href) || /invoice-WO-/.test(href), label + ' opens the PDF viewer/link (' + href + ')');
  await popup.close().catch(() => {});
  return href;
}

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:' + PGPORT + '/fleet?host=' + PGHOST });
  await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.work_order_costs, public.work_orders, public.wallet_cards, public.tickets, public.worker_records, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_log_costs, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const c = await browser.newContext(phone);
  const p = await c.newPage();
  p.on('pageerror', e => errors.push(e.message));
  p.on('dialog', d => d.accept());

  await go(p, '', 'form[data-form=login]');
  await p.click('text=Create an account');
  await p.fill('form[data-form=signup] [name=name]', 'Example Admin');
  await p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test');
  await p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await p.click('form[data-form=signup] button');
  await p.waitForSelector('text=Reminders', { timeout: 30000 });
  await synced(p);
  await go(p, '#/users', 'form[data-form=user-new]');
  await p.fill('form[data-form=user-new] [name=name]', 'Example Driver');
  await p.fill('form[data-form=user-new] [name=email]', 'driver@anarchy.test');
  await p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
  await p.click('form[data-form=user-new] button');
  await p.waitForSelector('text=Account created for Example Driver');
  await synced(p);
  const adminId = (await q("select id from profiles where email='owner@anarchy.test'"))[0].id;

  const unit = (await q("insert into units (unit_number, type, year, make, model, status, odometer) values ('T-05','truck',2018,'Kenworth','T800','active',412000) returning id"))[0].id;

  const logWo = (await q("insert into maintenance_logs (unit_id, entry_type, date, odometer, work_done, shop, file_paths, created_by, created_by_name) values ($1,'maintenance','2026-12-22',412000,'WO-0071 — Repaired: Broken tail light housing','In-house (our crew) - Bryce',$2,$3,'Example Admin') returning id", [unit, ['logs/placeholder/invoice-5828.pdf'], adminId]))[0].id;
  await db.query("update maintenance_logs set file_paths = $1 where id = $2", [['logs/' + logWo + '/invoice-5828.pdf'], logWo]);
  const wo71 = (await q("insert into work_orders (wo_number, unit_id, status, opened_on, completed_on, odometer, shop, notes, other_items, log_id, created_by, created_by_name) values (71,$1,'completed','2026-12-22','2026-12-22',412000,'In-house (our crew) - Bryce','Broken tail light housing','{Broken tail light housing}',$2,$3,'Example Admin') returning id", [unit, logWo, adminId]))[0].id;
  await db.query("insert into work_order_costs (id, parts_cost, labour_cost, shop_rate, gst_rate) values ($1, 40, 80, 80, 0.05)", [wo71]);
  await db.query("insert into maintenance_log_costs (id, cost) values ($1, 126)", [logWo]);

  const logText = (await q("insert into maintenance_logs (unit_id, entry_type, date, work_done, shop, created_by, created_by_name) values ($1,'maintenance','2026-12-18','WO-0072 — Other: Marker lamp','In-house (our crew)',$2,'Example Admin') returning id", [unit, adminId]))[0].id;
  const wo72 = (await q("insert into work_orders (wo_number, unit_id, status, opened_on, completed_on, shop, other_items, created_by, created_by_name) values (72,$1,'completed','2026-12-18','2026-12-18','In-house (our crew)','{Marker lamp}',$2,'Example Admin') returning id", [unit, adminId]))[0].id;

  const logPlain = (await q("insert into maintenance_logs (unit_id, entry_type, date, work_done, shop, created_by, created_by_name) values ($1,'note','2026-12-10','Washed the unit after a muddy lease road','Yard',$2,'Example Admin') returning id", [unit, adminId]))[0].id;

  for (let i = 0; i < 18; i++) {
    const day = String(28 - (i % 9)).padStart(2, '0');
    await db.query("insert into maintenance_logs (unit_id, entry_type, date, work_done, shop, created_by) values ($1,'note',$2,$3,'Yard',$4)", [unit, '2026-12-' + day, 'EXAMPLE filler history ' + (i + 1), adminId]);
  }

  await p.evaluate(() => __fleet.store.sync());
  await synced(p);

  // Completed, saved in-house work order so a real invoice-WO PDF is filed.
  await go(p, '#/workorder/new?unit=' + unit, '#wo-form');
  await p.click('.wo-item:has(input[name="cm_5"])');
  await p.fill('[name="lp_c5"]', 'Tail light housing (example)');
  await p.fill('[name="lq_c5"]', '1');
  await p.fill('[name="lu_c5"]', '42.00');
  await p.fill('[name="lh_c5"]', '1');
  await p.fill('[name=shop_rate]', '80');
  await p.fill('[name=crew]', 'Bryce');
  await p.fill('[name=odometer]', '412100');
  await p.fill('[name=notes]', 'EXAMPLE: replaced the tail light housing.');
  await p.click('#wo-start');
  await p.waitForFunction(() => /^#\/workorder\/[0-9a-f-]{36}$/.test(location.hash));
  await p.waitForSelector('#wo-complete');
  await synced(p);
  const woPdfId = (await hashOf(p)).split('/')[2];
  await p.click('#wo-complete');
  await p.waitForSelector('#wo-done-msg', { timeout: 30000 });
  await synced(p);
  const woPdf = (await q('select * from work_orders where id=$1', [woPdfId]))[0];
  const logPdf = (await q('select * from maintenance_logs where id=$1', [woPdf.log_id]))[0];
  const pdfPath = (logPdf.file_paths || []).find(x => /\/invoice-WO-[^/]*\.pdf$/i.test(x));
  ok(woPdf.status === 'completed' && /^In-house \(our crew\)/.test(woPdf.shop) && pdfPath, 'completing the in-house work order filed a work order PDF (' + pdfPath + ')');
  const pdfBytes = fs.readFileSync(path.join(STORE, 'safety-files', pdfPath));
  ok(pdfBytes.slice(0, 5).toString() === '%PDF-' && pdfBytes.length > 1000, 'the filed work order PDF is a real PDF (' + pdfBytes.length + ' bytes)');

  // Outside-shop work order files an Anarchy work order PDF; the shop invoice stays a separate attachment.
  await go(p, '#/workorder/new?unit=' + unit, '#wo-form');
  await p.click('.wo-item:has(input[name="cm_6"])');
  await p.fill('[name="lp_c6"]', 'Air line fitting (example)');
  await p.fill('[name="lq_c6"]', '1');
  await p.fill('[name="lu_c6"]', '18.00');
  await p.fill('[name="lh_c6"]', '0.5');
  await p.fill('[name=shop_rate]', '80');
  await p.click('#wo-doneby label:has(input[value=outside])');
  await p.fill('[name=shop]', 'Example Truck Repair Ltd (example)');
  await p.fill('[name=odometer]', '412120');
  await p.setInputFiles('[data-wo-photo="new"]', __dirname + '/fixtures/defect-photo.jpg');
  await p.waitForSelector('#wo-new-thumbs img.thumb');
  await p.click('#wo-start');
  await p.waitForFunction(() => /^#\/workorder\/[0-9a-f-]{36}$/.test(location.hash));
  await p.waitForSelector('#wo-complete');
  await synced(p);
  const woInvId = (await hashOf(p)).split('/')[2];
  await p.click('#wo-complete');
  await p.waitForSelector('#wo-done-msg', { timeout: 30000 });
  await synced(p);
  const woInv = (await q('select * from work_orders where id=$1', [woInvId]))[0];
  const logInv = (await q('select * from maintenance_logs where id=$1', [woInv.log_id]))[0];
  const invPath = (logInv.file_paths || []).find(x => /\/invoice-WO-[^/]*\.pdf$/i.test(x));
  ok(woInv.status === 'completed' && invPath && !/^In-house \(our crew\)/.test(woInv.shop), 'completing the outside-shop work order filed an Anarchy work order PDF (' + invPath + ')');
  const shopInvFile = (logInv.file_paths || []).find(x => x && !/\/invoice-WO-/i.test(x));
  ok(!!shopInvFile, 'the outside-shop history entry still holds the attached shop invoice separately (' + shopInvFile + ')');
  const invTxt = require('child_process').execFileSync('pdftotext', ['-layout', path.join(STORE, 'safety-files', invPath), '-']).toString();
  ok(/WORK ORDER/.test(invTxt) && /Example Truck Repair Ltd/.test(invTxt) && /Shop invoice/.test(invTxt) && /wo-1\.jpg/.test(invTxt), 'the outside-shop Anarchy PDF says the shop did the work and lists the attached shop invoice');
  const woTxt = require('child_process').execFileSync('pdftotext', ['-layout', path.join(STORE, 'safety-files', pdfPath), '-']).toString();
  ok(/WORK ORDER/.test(woTxt) && /Anarchy Logistics Ltd/.test(woTxt) && /In-house/.test(woTxt), 'the in-house PDF is an Anarchy WORK ORDER');

  await go(p, '#/rm-history', '#rmh-list');
  await until(p, () => document.querySelectorAll('.rmh-item').length >= 20, null, 15000, 'history entries');
  const woItem = p.locator('.rmh-item[data-log="' + logWo + '"]');
  const textItem = p.locator('.rmh-item[data-log="' + logText + '"]');
  const plainItem = p.locator('.rmh-item[data-log="' + logPlain + '"]');
  const pdfItem = p.locator('.rmh-item[data-log="' + logPdf.id + '"]');
  const invItem = p.locator('.rmh-item[data-log="' + logInv.id + '"]');
  ok(await woItem.count() === 1 && await woItem.getAttribute('data-wo') === wo71, 'history entry linked by log_id is tappable and carries the work order id');
  ok(!(await woItem.getAttribute('data-wo-pdf')) && !!(await woItem.getAttribute('data-wo-open')), 'Invoice 5828 is not a work order PDF, so that row still opens the work order');
  ok(await textItem.count() === 1 && await textItem.getAttribute('data-wo') === wo72 && !(await textItem.getAttribute('data-wo-pdf')), 'history entry with only WO-#### in the text is linked and has no PDF yet');
  ok(await plainItem.count() === 1 && !(await plainItem.getAttribute('data-wo')) && !(await plainItem.getAttribute('data-wo-open')) && !(await plainItem.getAttribute('data-wo-pdf')), 'entry with no work order stays untappable');
  ok(await woItem.locator('a[data-file-link]').count() === 1 && /Invoice 5828/.test(await woItem.locator('a[data-file-link]').innerText()), 'the WO history entry still has the Invoice 5828 button');
  ok(await pdfItem.getAttribute('data-wo-pdf') === pdfPath && !(await pdfItem.getAttribute('data-wo-open')), 'in-house history entry with a work order PDF opens that PDF');
  ok(/Work order PDF/.test(await pdfItem.locator('a[data-file-link]').innerText()), 'the in-house entry still has the Work order PDF button');
  ok(await invItem.getAttribute('data-wo-pdf') === invPath, 'outside-shop history entry opens the Anarchy work order PDF');
  ok(/Work order PDF/.test(await invItem.locator('a[data-file-link="' + invPath + '"]').innerText()), 'the outside-shop entry has the Work order PDF button');
  ok(await invItem.locator('a[data-file-link="' + shopInvFile + '"]').count() === 1 && /Shop invoice/.test(await invItem.locator('a[data-file-link="' + shopInvFile + '"]').innerText()), 'the shop invoice stays its own button');

  await tapOpensPdf(p, c, () => pdfItem.locator('.rmh-work').tap(), '#/rm-history', pdfPath, 'tapping the in-house history entry');
  ok(await p.evaluate(() => !!document.querySelector('#rmh-list')), 'the history list is still on screen after the work order PDF opens');

  await tapOpensPdf(p, c, () => invItem.locator('.rmh-work').tap(), '#/rm-history', invPath, 'tapping the outside-shop history entry');
  await invItem.locator('a[data-file-link="' + shopInvFile + '"]').tap();
  await wait(400);
  ok(/^#\/rm-history/.test(await hashOf(p)), 'tapping the shop invoice button does not leave the history list');

  await go(p, '#/workorder/' + woInvId, '#wo-inv-link');
  ok(await p.locator('#wo-inv-link').count() === 1 && /Work order PDF/.test(await p.locator('#wo-inv-link').innerText()), 'the outside-shop work order view has the Work order PDF button');
  ok(await p.locator('#wo-inv-file a[data-file-link="' + shopInvFile + '"]').count() === 1 && /Shop invoice/.test(await p.locator('#wo-inv-file').innerText()), 'the outside-shop work order view also has the shop invoice button');

  await go(p, '#/rm-history', '#rmh-list');
  await pdfItem.locator('a[data-file-link]').tap();
  await wait(400);
  ok(/^#\/rm-history/.test(await hashOf(p)), 'tapping the Work order PDF button does not leave the history list');

  await woItem.locator('.rmh-work').scrollIntoViewIfNeeded();
  await wait(200);
  const before = await scrollY(p);
  await woItem.locator('.rmh-work').tap();
  await until(p, id => location.hash.indexOf('#/workorder/' + id) === 0 && /WO-0071/.test((document.querySelector('h1') || {}).textContent || ''), wo71, 15000, 'WO-0071 detail');
  let hh = await hashOf(p);
  ok(hh.indexOf('#/workorder/' + wo71) === 0, 'tapping a work order with no PDF yet opens that work order (' + hh + ')');
  ok(/WO-0071/.test(await p.evaluate(() => document.querySelector('h1').textContent)), 'the opened page is the existing work order detail view');
  ok(/Broken tail light housing/.test(await p.evaluate(() => document.querySelector('main').innerText)), 'WO detail shows the work from that order');

  await p.click('#app-back');
  await until(p, () => /^#\/rm-history/.test(location.hash) && !!document.querySelector('#rmh-list'), null, 15000, 'Back to history list');
  hh = await hashOf(p);
  ok(/^#\/rm-history/.test(hh) && await p.evaluate(() => !!document.querySelector('#rmh-list')), 'Back returns to the history list (' + hh + ')');
  await wait(250);
  const after = await scrollY(p);
  ok(before > 80, 'the history list was scrolled before opening the work order (' + before + ')');
  ok(Math.abs(after - before) < 40, 'Back keeps the history list scroll position (before ' + before + ', after ' + after + ')');
  ok(await p.locator('.rmh-item[data-log="' + logWo + '"]').count() === 1, 'the same history list is still on screen after Back');

  await woItem.locator('a[data-file-link]').tap();
  await wait(400);
  hh = await hashOf(p);
  ok(/^#\/rm-history/.test(hh), 'tapping Invoice 5828 does not open the work order (' + hh + ')');
  ok(await p.evaluate(() => !!document.querySelector('#rmh-list') && !/WO-0071/.test((document.querySelector('h1') || {}).textContent || '')), 'Invoice tap stays on the history list');

  const plainHash = await hashOf(p);
  await plainItem.locator('.rmh-work').tap();
  await wait(400);
  hh = await hashOf(p);
  ok(hh === plainHash && /^#\/rm-history/.test(hh), 'tapping an entry with no work order does not leave the history list (' + hh + ')');

  await textItem.locator('.rmh-work').tap();
  await until(p, id => location.hash.indexOf('#/workorder/' + id) === 0 && /WO-0072/.test((document.querySelector('h1') || {}).textContent || ''), wo72, 15000, 'WO-0072 from text');
  ok((await hashOf(p)).indexOf('#/workorder/' + wo72) === 0, 'WO-#### in the history text opens that work order when there is no PDF');
  await p.click('#app-back');
  await until(p, () => /^#\/rm-history/.test(location.hash) && !!document.querySelector('#rmh-list'), null, 15000, 'Back from text-linked WO');

  await go(p, '#/unit/' + unit, '#log-history');
  const unitPdf = p.locator('tr[data-log="' + logPdf.id + '"]');
  const unitRow = p.locator('tr[data-log="' + logWo + '"]');
  ok(await unitPdf.getAttribute('data-wo-pdf') === pdfPath, 'unit page history row with a work order PDF opens that PDF');
  ok(await unitRow.getAttribute('data-wo') === wo71 && !(await unitRow.getAttribute('data-wo-pdf')), 'unit page history row with no PDF yet still opens the work order');
  ok(!(await p.locator('tr[data-log="' + logPlain + '"]').getAttribute('data-wo')) && !(await p.locator('tr[data-log="' + logPlain + '"]').getAttribute('data-wo-pdf')), 'unit page history row with no work order stays untappable');
  await tapOpensPdf(p, c, () => unitPdf.locator('td').nth(0).tap(), '#/unit/' + unit, pdfPath, 'tapping the unit history row with a work order PDF');
  await unitRow.scrollIntoViewIfNeeded();
  await unitRow.locator('td').nth(0).tap();
  await until(p, id => location.hash.indexOf('#/workorder/' + id) === 0, wo71, 15000, 'WO from unit history');
  ok((await hashOf(p)).indexOf('#/workorder/' + wo71) === 0, 'tapping the unit history row with no PDF yet opens the work order');
  await p.click('#app-back');
  await until(p, id => location.hash.indexOf('#/unit/' + id) === 0 && !!document.querySelector('#log-history'), unit, 15000, 'Back to unit history');
  ok((await hashOf(p)).indexOf('#/unit/' + unit) === 0, 'Back from the work order returns to the unit history');

  await go(p, '#/unit/' + unit, '#log-history');
  const inv = p.locator('tr[data-log="' + logWo + '"] a[data-file-link]');
  if (await inv.count()) {
    await inv.tap();
    await wait(400);
    ok((await hashOf(p)).indexOf('#/unit/' + unit) === 0, 'Invoice on the unit history row does not open the work order');
  }

  await c.close();
  const dc = await browser.newContext(phone);
  const d = await dc.newPage();
  d.on('pageerror', e => errors.push(e.message));
  d.on('dialog', dlg => dlg.accept());
  await go(d, '', 'form[data-form=login]');
  await d.fill('form[data-form=login] [name=email]', 'driver@anarchy.test');
  await d.fill('form[data-form=login] [name=password]', 'Driver123!');
  await d.click('form[data-form=login] button');
  await d.waitForSelector('.tabbar', { timeout: 30000 });
  await synced(d);
  await go(d, '#/rm-history', '#rmh-list');
  const dItem = d.locator('.rmh-item[data-log="' + logWo + '"]');
  const dPdf = d.locator('.rmh-item[data-log="' + logPdf.id + '"]');
  const dInv = d.locator('.rmh-item[data-log="' + logInv.id + '"]');
  ok(await dItem.getAttribute('data-wo') === wo71, 'driver sees the history entry linked to the work order');
  ok(await dItem.locator('a[data-file-link]').count() === 0, 'driver does not see the invoice attachment');
  ok(!(await dPdf.getAttribute('data-wo-pdf')) && !!(await dPdf.getAttribute('data-wo-open')), 'driver history row with a work order PDF does not offer that PDF');
  ok(await dPdf.locator('a[data-file-link]').count() === 0 && await dInv.locator('a[data-file-link]').count() === 0, 'driver does not see the work order PDF or shop invoice PDF buttons');
  ok(await d.evaluate(() => (__fleet.store.list('work_order_costs') || []).length === 0), 'driver phone holds no work_order_costs');
  let driverPopup = false;
  dc.on('page', () => { driverPopup = true; });
  await dPdf.locator('.rmh-work').tap();
  await until(d, id => location.hash.indexOf('#/workorder/' + id) === 0, woPdfId, 15000, 'driver opens WO from PDF history entry');
  const dPdfText = await d.evaluate(() => document.querySelector('main').innerText);
  ok(/WO-/.test(dPdfText), 'driver tapping a history entry with a work order PDF opens the work order view');
  ok(!driverPopup, 'driver tap does not open the work order PDF');
  ok(!/\$42|\$80|\$126|GST|incl\. GST/i.test(dPdfText), 'driver work order view shows no costs');
  ok(await d.locator('#wo-inv-link, #wo-cost-form').count() === 0, 'driver work order view has no PDF link and no cost form');
  await d.click('#app-back');
  await until(d, () => /^#\/rm-history/.test(location.hash) && !!document.querySelector('#rmh-list'), null, 15000, 'driver Back to history');
  await dItem.locator('.rmh-work').tap();
  await until(d, id => location.hash.indexOf('#/workorder/' + id) === 0, wo71, 15000, 'driver opens WO');
  const dText = await d.evaluate(() => document.querySelector('main').innerText);
  ok(/WO-0071/.test(dText), 'driver can open the work order from history');
  ok(!/\$126|\$40|\$80|GST|incl\. GST/i.test(dText), 'driver work order view shows no costs');
  await go(d, '#/unit/' + unit, '#log-history');
  const dUnitPdf = d.locator('tr[data-log="' + logPdf.id + '"]');
  ok(!(await dUnitPdf.getAttribute('data-wo-pdf')) && !!(await dUnitPdf.getAttribute('data-wo-open')), 'driver unit history row does not offer the work order PDF');
  driverPopup = false;
  await dUnitPdf.locator('td').nth(0).tap();
  await until(d, id => location.hash.indexOf('#/workorder/' + id) === 0, woPdfId, 15000, 'driver opens WO from unit history');
  ok(!driverPopup, 'driver unit history tap does not open the work order PDF');
  ok(!/\$42|\$80|GST|incl\. GST/i.test(await d.evaluate(() => document.querySelector('main').innerText)), 'driver unit-history work order view shows no costs');
  await dc.close();

  ok(errors.length === 0, 'no page errors (' + errors.join('; ') + ')');
  await browser.close();
  await db.end();
  console.log(passed + ' checks passed');
})().catch(e => { console.error(e); process.exit(1); });
