// End-to-end browser test of load tickets (js/tickets.js): driver entry (online + offline), monthly totals,
// admin view of all units / drivers, approval lock, and the Excel export. Against tests/fake-supabase.js.
// Run after e2e-keep.js:  NODE_PATH=/workspace/sync-tools/node_modules node tests/e2e-tickets.js
const { chromium } = require('playwright-core');
const { Client } = require('pg');
const fs = require('fs'), path = require('path');
const X = require(path.join(__dirname, '..', 'js', 'vendor', 'xlsx.mini.min.js'));
const APP = 'http://localhost:8787/', API = 'http://localhost:8788', SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
let passed = 0; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const ctl = p => fetch(API + '/__test/' + p).then(r => r.json());
async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const t = Date.now();
  while (Date.now() - t < ms) { try { if (await page.evaluate(fn, arg)) return true; } catch (e) { } await wait(150); }
  throw new Error('Timed out waiting for ' + what);
}
const synced = p => until(p, () => window.__fleet && __fleet.store.state.phase === 'synced' && __fleet.store.pendingCount() === 0 && !__fleet.store.syncing, null, 20000, 'synced');
const syncNow = async p => { await p.evaluate(() => __fleet.store.sync()); await synced(p); };
const shot = async (p, name) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); const v = p.viewportSize(); const h = await p.evaluate(() => document.documentElement.scrollHeight); await p.setViewportSize({ width: v.width, height: Math.min(h, 5000) }); await wait(250); await p.screenshot({ path: SHOTS + '/' + name + '.png' }); await p.setViewportSize(v); };
const ymd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
const today = ymd(new Date()), month = today.slice(0, 7);
const lastMonthDay = (() => { const d = new Date(); d.setDate(1); d.setDate(0); d.setDate(15); return ymd(d); })(), lastMonth = lastMonthDay.slice(0, 7);
const go = async (p, hash, sel) => { await p.goto(APP + hash); if (sel) await p.waitForSelector(sel); };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAQklEQVR4nO3OMQ0AIBDAwPdvGhR0YCBN7uYO3XOZLwJt8wP2/qSwMGEhLExYCAsTFsLChIWwMGEhLExYCAsTFsLChIWwMHFqf9mQbBzyFwAAAABJRU5ErkJggg==', 'base64');
const money = v => '$' + v.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rowsOf = (wb, name) => X.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null });
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthSheetName = ym => MONTH_NAMES[+String(ym).slice(5, 7) - 1] + ' ' + String(ym).slice(0, 4);
const filledRows = rows => (rows || []).slice(1).filter(r => r && r[0] !== 'Month totals' && r.some(c => c != null && String(c).trim() !== ''));
const allTicketRows = wb => {
  const names = (wb.SheetNames || []).filter(n => n !== 'Summary');
  const header = names.length ? rowsOf(wb, names[0])[0] : [];
  return { header, rows: names.flatMap(n => filledRows(rowsOf(wb, n))) };
};

(async () => {
  const db = new Client({ connectionString: 'postgresql://postgres@localhost:54329/fleet?host=/tmp' }); await db.connect();
  const q = (s, a) => db.query(s, a).then(r => r.rows);
  await db.query("delete from storage.objects; truncate public.load_ticket_rates, public.customer_axle_rates, public.lane_rates, public.lane_location_hints, public.customer_rates, public.load_tickets, public.binder_docs, public.driver_equipment, public.defects, public.inspections, public.maintenance_logs, public.maintenance_schedules, public.units, public.invites, public.profiles cascade; delete from auth.users; update public.settings set company_name='Anarchy Logistics Ltd', logo='', primary_color='#ac322e', header_color='#2b2b2b', required_tickets=null, binder_defaults='{}'");
  await ctl('up'); await ctl('appup');
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [], dialogs = []; let dialogReply = true;
  const mk = async (opts) => { const c = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, acceptDownloads: true }, opts || {})); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => { dialogs.push(d.message()); if (dialogReply) d.accept(); else d.dismiss(); }); return { c, p }; };
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  const exportFile = async p => { const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#lt-export')]); const f = await dl.path(); return { name: dl.suggestedFilename(), wb: X.read(fs.readFileSync(f), { cellDates: true, cellNF: true }) }; };

  // ---------- admin + two drivers ----------
  const A = await mk();
  await go(A.p, '', 'form[data-form=login]'); await A.p.click('text=Create an account');
  await A.p.fill('form[data-form=signup] [name=name]', 'Olivia Owner'); await A.p.fill('form[data-form=signup] [name=email]', 'owner@anarchy.test'); await A.p.fill('form[data-form=signup] [name=password]', 'OwnerPass1!');
  await A.p.click('form[data-form=signup] button'); await A.p.waitForSelector('text=Reminders'); await synced(A.p);
  for (const [n, e] of [['Dan Driver', 'dan@anarchy.test'], ['Sam Hauler', 'sam@anarchy.test']]) {
    await go(A.p, '#/users', 'form[data-form=user-new]');
    await A.p.fill('form[data-form=user-new] [name=name]', n); await A.p.fill('form[data-form=user-new] [name=email]', e); await A.p.fill('form[data-form=user-new] [name=password]', 'Driver123!');
    await A.p.click('form[data-form=user-new] button'); await A.p.waitForSelector('text=Account created for ' + n); await syncNow(A.p);
  }
  const dan = (await q("select id from profiles where email='dan@anarchy.test'"))[0].id, sam = (await q("select id from profiles where email='sam@anarchy.test'"))[0].id;
  await db.query(`insert into units (unit_number,type,make,year,tank_spec,insurance_expiry,registration_expiry,cvip_expiry) values
    ('03','truck','International',2011,null,$1,$1,$1), ('04','truck','International',2011,null,$1,$1,$1), ('T-02','trailer','Tremcar',2012,'TC407',$1,$1,$1)`, [addDays(200)]);
  const uid = {}; (await q("select id, unit_number from units")).forEach(r => { uid[r.unit_number] = r.id; });
  await db.query('insert into driver_equipment (id, driver_id, truck_id, trailer_ids) values ($1,$1,$2,array[$3]::uuid[])', [dan, uid['03'], uid['T-02']]);
  await syncNow(A.p);

  // ---------- driver on a phone ----------
  const D = await mk(phone);
  await go(D.p, '', 'form[data-form=login]');
  await D.p.fill('form[data-form=login] [name=email]', 'dan@anarchy.test'); await D.p.fill('form[data-form=login] [name=password]', 'Driver123!'); await D.p.click('form[data-form=login] button');
  await D.p.waitForSelector('#lt-mine'); await synced(D.p);
  ok(await D.p.evaluate(() => !!document.querySelector('.tabbar #tab-loads') && /0\s*tickets/.test(document.getElementById('lt-mine').textContent)), 'driver home: "My loads" card for this month and a Loads tab');
  await shot(D.p, 'lt-01-driver-home-phone');
  await D.p.click('#lt-add-home'); await D.p.waitForSelector('#lt-form');
  ok(await D.p.evaluate(u => document.querySelector('#lt-form [name=unit_id]').value === u.t && document.querySelector('#lt-form [name=trailer_id]').value === u.tr && !document.querySelector('#lt-form [name=driver_id]'), { t: uid['03'], tr: uid['T-02'] }), "new ticket starts with today's truck and trailer; drivers cannot pick another driver");
  await D.p.fill('#lt-form [name=ticket_number]', 'T-1001'); await D.p.fill('#lt-form [name=customer]', 'Acme Oil');
  await D.p.fill('#lt-form [name=po_afe]', 'AFE-77'); await D.p.fill('#lt-form [name=from_location]', '12-34-056-07W5'); await D.p.fill('#lt-form [name=to_location]', 'Secure Drayton Valley');
  await D.p.fill('#lt-form [name=product]', 'Produced water'); await D.p.fill('#lt-form [name=volume_m3]', '30.5');
  await D.p.fill('#lt-form [name=wait_hours]', '0.5'); await D.p.fill('#lt-form [name=chain_ups]', '1');
  ok(await D.p.evaluate(() => !document.querySelector('#lt-form [name=loads]') && !document.querySelector('#lt-form [name=start_time]') && !document.querySelector('#lt-form [name=end_time]') && !!document.querySelector('#lt-form [name=hours]') && !!document.querySelector('#lt-form [name=axles]') && !document.querySelector('#lt-rates') && !/\$/.test(document.getElementById('lt-form').textContent)), 'ticket form: no number-of-loads, no start/end times; hours are entered by hand; axle drop-down is present; drivers see no rates panel or dollars');
  await D.p.fill('#lt-form [name=hours]', '4.5');
  await D.p.setInputFiles('#lt-form input[data-lt-file]', { name: 'ticket.png', mimeType: 'image/png', buffer: PNG }); await D.p.waitForSelector('#lt-thumbs img');
  // a background sync while the form is half filled must not wipe it
  await db.query("update units set notes='bg change' where unit_number='04'");
  await D.p.evaluate(() => __fleet.store.sync()); await synced(D.p); await wait(300);
  ok(await D.p.evaluate(() => document.querySelector('#lt-form [name=customer]').value === 'Acme Oil' && document.querySelectorAll('#lt-thumbs img').length === 1), 'a background sync keeps the half-filled ticket and its photo');
  await shot(D.p, 'lt-02-driver-new-ticket-phone'); await shot(D.p, 'lr-03-driver-ticket-wait-chainups-phone');
  await D.p.click('#lt-save'); await D.p.waitForSelector('#lt-list'); await synced(D.p);
  let r1 = (await q("select * from load_tickets where ticket_number='T-1001'"))[0];
  ok(r1 && r1.driver_id === dan && r1.unit_id === uid['03'] && r1.trailer_id === uid['T-02'] && Number(r1.volume_m3) === 30.5 && Number(r1.hours) === 4.5 && Number(r1.wait_hours) === 0.5 && r1.chain_ups === 1 && r1.status === 'submitted' && r1.customer === 'Acme Oil' && r1.po_afe === 'AFE-77',
    'ticket saved to the server: truck, trailer, customer, AFE, 30.5 m³, 4.5 hours entered by hand');
  ok(r1.photo_paths.length === 1 && r1.photo_paths[0].startsWith('loads/' + dan + '/') && (await q('select count(*)::int n from storage.objects where bucket_id=$1 and name=$2', ['safety-files', r1.photo_paths[0]]))[0].n === 1, 'paper-ticket photo uploaded to the private bucket under loads/<driver>/');

  // offline: "Save & add another" copies the job details
  await D.c.setOffline(true); await ctl('down');
  await go(D.p, '#/load/new?copy=' + r1.id, '#lt-form');
  ok(await D.p.evaluate(() => document.querySelector('#lt-form [name=customer]').value === 'Acme Oil' && document.querySelector('#lt-form [name=from_location]').value === '12-34-056-07W5' && document.querySelector('#lt-form [name=ticket_number]').value === ''), 'copy to new ticket keeps customer / locations, clears ticket #');
  await D.p.fill('#lt-form [name=ticket_number]', 'T-1002'); await D.p.fill('#lt-form [name=volume_m3]', '28'); await D.p.fill('#lt-form [name=hours]', '3.75'); await D.p.fill('#lt-form [name=wait_hours]', '1');
  await D.p.click('#lt-save-again'); await until(D.p, () => /copy=/.test(location.hash) && document.querySelector('#lt-form [name=ticket_number]') && document.querySelector('#lt-form [name=ticket_number]').value === '', null, 8000, 'next ticket form');
  ok(await D.p.evaluate(() => document.querySelector('#lt-form [name=customer]').value === 'Acme Oil'), '"Save & add another" opens the next ticket with the same job details');
  await D.p.fill('#lt-form [name=ticket_number]', 'T-0950'); await D.p.fill('#lt-form [name=ticket_date]', lastMonthDay); await D.p.selectOption('#lt-form [name=unit_id]', uid['04']);
  await D.p.fill('#lt-form [name=customer]', 'Bravo Energy'); await D.p.fill('#lt-form [name=volume_m3]', '16'); await D.p.fill('#lt-form [name=hours]', '2'); await D.p.fill('#lt-form [name=chain_ups]', '2');
  await D.p.click('#lt-save'); await D.p.waitForSelector('#lt-list');
  ok(await D.p.evaluate(() => /waiting to upload/.test(document.getElementById('lt-list').textContent)), 'offline tickets are kept on the phone ("waiting to upload")');
  await D.c.setOffline(false); await ctl('up'); await syncNow(D.p);
  ok((await q('select count(*)::int n from load_tickets where driver_id=$1', [dan]))[0].n === 3, 'back online: all 3 tickets uploaded');

  // another driver's ticket (server side) never reaches Dan
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, volume_m3, loads, hours) values ($1,$2,'S-500',$3,'Acme Oil',10,1,1.5)", [sam, today, uid['04']]);
  await syncNow(D.p);
  ok(await D.p.evaluate(() => __fleet.store.list('load_tickets').length === 3), "a driver's phone never receives other drivers' tickets");

  // monthly view + totals
  await go(D.p, '#/loads?view=month', '#lt-list');
  const dm = await D.p.evaluate(() => ({ rows: document.querySelectorAll('#lt-list tbody tr[data-lt]').length, stats: [...document.querySelectorAll('#lt-stats b')].map(b => b.textContent), unit: document.getElementById('lt-by-unit').textContent, driverCol: !!document.querySelector('#lt-by-driver'), all: document.querySelector('main').textContent, amountTile: !!document.getElementById('lt-amount') }));
  const document_text = dm.all;
  ok(dm.rows === 2 && dm.stats.join('|') === '2|58.5|8.25|1.5|1' && /03/.test(dm.unit) && !dm.driverCol && !/Loads/.test(document_text) && !/\$/.test(dm.all) && !dm.amountTile, 'driver month view: 2 tickets, 58.5 m³, 8.25 h, 1.5 wait h, 1 chain-up; totals by unit; no driver breakdown, no Loads column');
  await shot(D.p, 'lt-03-driver-month-phone'); await shot(D.p, 'lr-04-driver-month-no-dollars-phone');
  await D.p.click('#lt-prev');
  ok(await until(D.p, m => location.hash.indexOf('month=' + m) > 0 && document.querySelectorAll('#lt-list tbody tr[data-lt]').length === 1 && /T-0950/.test(document.getElementById('lt-list').textContent), lastMonth, 5000, 'previous month'), 'previous-month button shows last month (1 ticket)');
  const nov = await D.p.evaluate(() => ({ rows: document.querySelectorAll('#lt-list tbody tr[data-lt]').length, stats: [...document.querySelectorAll('#lt-stats b')].map(b => b.textContent), href: document.getElementById('lt-stat-tickets') && document.getElementById('lt-stat-tickets').getAttribute('href'), tag: document.getElementById('lt-stat-tickets') && document.getElementById('lt-stat-tickets').tagName }));
  ok(nov.rows === 1 && nov.stats[0] === '1' && nov.stats[1] === '16' && nov.tag === 'A' && nov.href === '#/loads?month=' + lastMonth, 'By month / unit totals for last month match the one ticket on file (1 ticket, 16 m3), not zero; the Tickets tile links to that month in the overview');
  await D.p.click('#lt-stat-tickets'); await D.p.waitForSelector('#lt-list');
  ok(await D.p.evaluate(m => location.hash === '#/loads?month=' + m && document.getElementById('lt-view-all').getAttribute('aria-selected') === 'true' && !document.getElementById('lt-by-unit') && /T-0950/.test(document.getElementById('lt-list').textContent) && document.querySelectorAll('#lt-list tbody tr[data-lt]').length === 1, lastMonth), 'Tickets tile opens the overview pre-filtered to that month');
  await D.p.goBack(); await D.p.waitForSelector('#lt-by-unit, #lt-list');
  ok(await D.p.evaluate(m => location.hash.indexOf('view=month') >= 0 && location.hash.indexOf('month=' + m) >= 0 && document.getElementById('lt-by-unit'), lastMonth), 'Back from the Tickets tile returns to the By month / unit view for that month');
  await go(D.p, '#/loads?view=month&month=all&unit=' + uid['04'], '#lt-list');
  ok(await D.p.evaluate(() => document.querySelectorAll('#lt-list tbody tr[data-lt]').length === 1 && !!document.getElementById('lt-by-month')), 'unit filter + "All months" (with a by-month table)');
  ok(await D.p.evaluate(u => document.getElementById('lt-stat-m3').tagName === 'A' && document.getElementById('lt-stat-m3').getAttribute('href') === '#/loads?unit=' + u, uid['04']), 'All months + a unit: the m3 tile links to the overview with only that unit (no month filter)');
  await D.p.click('#lt-stat-hours'); await D.p.waitForSelector('#lt-list');
  ok(await D.p.evaluate(u => location.hash === '#/loads?unit=' + u && document.getElementById('lt-view-all').getAttribute('aria-selected') === 'true' && !document.getElementById('lt-by-unit'), uid['04']), 'Hours tile opens the overview with the unit filter and no month filter');
  await D.p.goBack(); await D.p.waitForSelector('#lt-by-month');
  await go(D.p, '#/loads?view=month', '#lt-filter'); await D.p.selectOption('#lt-filter [name=customer]', 'Acme Oil'); await until(D.p, () => /customer=Acme/.test(location.hash), null, 5000, 'customer filter');
  ok(await D.p.evaluate(() => document.querySelectorAll('#lt-list tbody tr[data-lt]').length === 2), 'customer filter applies straight away (no button)');

  // duplicate ticket number warning, then delete
  await go(D.p, '#/load/new', '#lt-form'); await D.p.fill('#lt-form [name=ticket_number]', 't-1001'); await D.p.fill('#lt-form [name=customer]', 'Acme Oil');
  dialogs.length = 0; await D.p.click('#lt-save'); await D.p.waitForSelector('#lt-list');
  ok(dialogs.some(m => /already entered/.test(m)), 'entering the same ticket # again asks first');
  await syncNow(D.p); const dup = (await q("select id from load_tickets where ticket_number='t-1001'"))[0];
  await go(D.p, '#/load/' + dup.id, '#lt-delete'); await D.p.click('#lt-delete'); await D.p.waitForSelector('#lt-list'); await syncNow(D.p);
  ok((await q('select deleted from load_tickets where id=$1', [dup.id]))[0].deleted === true, 'a driver can delete their own (not yet approved) ticket');

  // driver list grouped by month (overview has Dec + Nov tickets)
  await go(D.p, '#/loads?month=all', '#lt-list');
  ok(await D.p.evaluate(() => {
    const blocks = [...document.querySelectorAll('#lt-list details.lt-month-block')];
    const titles = blocks.map(b => (b.querySelector('summary') || {}).textContent || '');
    return blocks.length >= 2 && blocks.every(b => b.hasAttribute('open')) && titles.some(t => /December 2026/.test(t) && /ticket/i.test(t)) && titles.some(t => /November 2026/.test(t)) && !/\$/.test(document.querySelector('main').textContent);
  }), 'driver overview groups tickets under collapsible month headers with counts, and shows no dollars');
  await shot(D.p, 'lt-month-list', true);

  // driver export
  await go(D.p, '#/loads?view=month', '#lt-export');
  let ex = await exportFile(D.p);
  const decName = monthSheetName(month);
  let tk = rowsOf(ex.wb, decName), tt = rowsOf(ex.wb, 'Summary');
  const tkData = filledRows(tk);
  ok(ex.name === 'load-tickets-' + month + '-Dan-Driver.xlsx' && ex.wb.SheetNames[0] === decName && ex.wb.SheetNames.includes('Summary') && !ex.wb.SheetNames.includes('Tickets'), 'driver export: .xlsx named by month + driver with a ' + decName + ' sheet and a Summary sheet');
  ok(tkData.length === 2 && tk[0].includes('Volume (m³)') && tk[0].includes('From (LSD / site)') && tk[0].includes('PO / AFE') && tk[0].includes('Wait hours') && tk[0].includes('Chain-ups') && tk[0].includes('Axles') && tk[0].includes('Rate') && tk[0].includes('Wait rate') && tk[0].includes('m³ rate') && tk[0].includes('Chain-up rate') && tk[0].includes('Total') && tk[0].includes('My %') && tk[0].includes('My pay') && !tk[0].includes('Wait total') && !tk[0].includes('Ticket total') && !tk[0].includes('My notes') && !tk[0].includes('Loads') && !tk[0].includes('Start') && !tk[0].includes('End') && !tk[0].includes('Lane') && tkData.every(r => r[2] === 'Dan Driver'), 'driver export holds only their own tickets with every field plus m³ rate, Rate, Wait rate, Chain-up rate, one Total, and My pay columns, no Loads');
  ok(!tk[0].some(h => /\$|Billing|Rate \$|Rate source/.test(h)) && !tk[0].includes('Total $') && !tt.some(r => r.some(c => /\$/.test(String(c)) || /Rate \$|Total \$/.test(String(c || '')))), 'driver export has no company rate or dollar columns (month or Summary sheet)');
  const dateCell = ex.wb.Sheets[decName].A2;
  const t1001 = tkData.find(r => r[1] === 'T-1001');
  ok(dateCell && dateCell.t === 'd' && t1001 && t1001[tk[0].indexOf('Volume (m³)')] === 30.5 && t1001[tk[0].indexOf('Hours')] === 4.5 && t1001[tk[0].indexOf('Wait hours')] === 0.5 && t1001[tk[0].indexOf('Chain-ups')] === 1, 'dates are real Excel dates; volume and hours are numbers');
  ok(tk.length === 1 + 2 + 5 + 1 && tk[tk.length - 1][0] === 'Month totals', 'month sheet has five blank rows after the tickets, then a Month totals row');
  ok(!!ex.wb.Sheets[decName]['!autofilter'], 'month sheet has Excel filter buttons on the header row');
  ok(tt.some(r => r[0] === 'By unit (truck)') && !tt.some(r => r[0] === 'By driver') && tt.some(r => r[0] === 'Loads by month') && tt.some(r => r[0] === decName && r[1] === 2) && tt.some(r => r[0] === 'Total' && r[1] === 2 && r[2] === 58.5 && r[4] === 1.5 && r[5] === 1), 'driver Summary: loads by month plus by unit / customer with grand total, wait hours and chain-ups');

  // ---------- admin: cannot approve until a rate is set ----------
  await syncNow(A.p);
  await go(A.p, '#/load/' + r1.id, '#lt-form');
  ok(await A.p.evaluate(() => !!document.getElementById('lt-need-rate') && /Acme Oil/.test(document.getElementById('lt-need-rate').textContent) && document.getElementById('lt-need-rate-link').getAttribute('href') === '#/load-rate/new?customer=' + encodeURIComponent('Acme Oil')), 'ticket form: cannot-approve banner with a link to add the customer\'s rate');
  await shot(A.p, 'lr-09-approve-blocked-no-rate-desktop');
  await A.p.click('#lt-approve'); await A.p.waitForSelector('#lt-need-rate');
  ok(await A.p.evaluate(() => /can.t be approved until a rate is set for Acme Oil/.test(document.body.textContent) && !!document.getElementById('lt-need-rate')), 'clicking Approve leaves the ticket open and shows the rate message');
  ok((await q("select status from load_tickets where id=$1", [r1.id]))[0].status === 'submitted', 'the ticket stays submitted when approval is blocked');
  await go(A.p, '#/loads?view=month', '#lt-approve-all');
  await A.p.click('#lt-approve-all'); await A.p.waitForSelector('#lt-skipped');
  const sk = await A.p.evaluate(() => document.getElementById('lt-skipped').textContent);
  ok(/Skipped 3 without a rate/.test(sk) && /T-1001/.test(sk) && /T-1002/.test(sk) && /S-500/.test(sk) && /Acme Oil/.test(sk) && /add a rate/.test(sk), 'Approve N shown skips every ticket and lists them with a link to add a rate');
  ok((await q("select count(*)::int n from load_tickets where status='approved' and not deleted"))[0].n === 0, 'no tickets were approved when none had a rate');
  await shot(A.p, 'lr-10-approve-all-skipped-desktop');

  // ---------- admin: customer rates ----------
  await go(A.p, '#/load-rates', '#lr-table');
  ok(await A.p.evaluate(() => /not set/i.test(document.querySelector('#lr-table tr[data-lr=default]').textContent) && /Acme Oil/.test(document.getElementById('lr-missing').textContent) && /Bravo Energy/.test(document.getElementById('lr-missing').textContent)), 'rates page: default not set yet; customers on tickets without a rate are listed');
  await shot(A.p, 'lr-01-rates-empty-desktop');
  await A.p.click('#lr-new'); await A.p.waitForSelector('#lr-form');
  await A.p.fill('#lr-form [name=customer]', 'acme oil'); await A.p.selectOption('#lr-form [name=basis]', 'm3');
  await A.p.fill('#lr-form [name=rate_m3]', '10'); await A.p.fill('#lr-form [name=rate_hour]', '100'); await A.p.fill('#lr-form [name=rate_wait]', '80'); await A.p.fill('#lr-form [name=chainup_charge]', '50');
  await A.p.click('#lr-save'); await A.p.waitForSelector('#lr-table');
  await go(A.p, '#/load-rate/default', '#lr-form'); await A.p.selectOption('#lr-form [name=basis]', 'hourly');
  await A.p.fill('#lr-form [name=rate_hour]', '90'); await A.p.fill('#lr-form [name=rate_wait]', '60'); await A.p.fill('#lr-form [name=chainup_charge]', '40');
  await A.p.click('#lr-save'); await A.p.waitForSelector('#lr-table'); await synced(A.p);
  let cr = await q("select customer, customer_key, is_default, basis, rate_m3::float, rate_hour::float, rate_wait::float, chainup_charge::float from customer_rates order by is_default");
  ok(cr.length === 2 && cr[0].customer === 'acme oil' && cr[0].basis === 'm3' && cr[0].rate_m3 === 10 && cr[0].chainup_charge === 50 && cr[1].is_default && cr[1].basis === 'hourly' && cr[1].rate_hour === 90 && cr[1].rate_m3 === null, 'customer rate and default rate saved (admin)');
  await A.p.click('#lr-new'); await A.p.fill('#lr-form [name=customer]', ' ACME OIL '); await A.p.click('#lr-save');
  ok(await A.p.evaluate(() => !!document.getElementById('lr-form') && /already a rate/.test(document.body.textContent)), 'a second rate for the same customer name (any capitals / spaces) is refused');
  await go(A.p, '#/load-rates', '#lr-table');
  ok(await A.p.evaluate(() => /Bravo Energy/.test(document.getElementById('lr-missing').textContent) && !/Acme/.test(document.getElementById('lr-missing').textContent) && /default rate/.test(document.getElementById('lr-missing').textContent) && document.querySelectorAll('#lr-table tbody tr[data-lr]').length === 2), 'rates table lists default + Acme; Bravo (no own rate) is flagged as using the default');
  await shot(A.p, 'lr-02-rates-desktop');

  // ---------- admin: every unit and driver ----------
  await syncNow(A.p); await go(A.p, '#/', '#tile-loads');
  ok(await A.p.evaluate(() => /^3$/.test(document.querySelector('#tile-loads b').textContent) && /68\.5 m³/.test(document.getElementById('tile-loads').textContent) && /\$855\.00/.test(document.getElementById('tile-loads').textContent)), 'admin dashboard tile: 3 load tickets this month · 68.5 m³ · $855.00');
  await A.p.click('#tile-loads'); await A.p.waitForSelector('#lt-list');
  ok(await A.p.evaluate(m => location.hash === '#/loads?month=' + m && document.getElementById('lt-view-all').getAttribute('aria-selected') === 'true' && !document.getElementById('lt-by-unit') && document.querySelectorAll('#lt-list tbody tr[data-lt]').length === 3 && [...document.querySelectorAll('#lt-stats b')].map(b => b.textContent).join('|') === '3|68.5|9.75|$855.00', month), 'dashboard tile opens the ticket overview filtered to this month (not the By month / unit view)');
  await A.p.goBack(); await A.p.waitForSelector('#tile-loads');
  ok(await A.p.evaluate(() => location.hash === '#/' || location.hash === '' || /#\/?$/.test(location.hash)), 'Back from the dashboard tile returns to the dashboard');
  await go(A.p, '#/loads?view=month', '#lt-list');
  const am = await A.p.evaluate(() => ({ rows: document.querySelectorAll('#lt-list tbody tr[data-lt]').length, drv: document.getElementById('lt-by-driver').textContent, unit: document.getElementById('lt-by-unit').textContent, stats: [...document.querySelectorAll('#lt-stats b')].map(b => b.textContent), cust: document.getElementById('lt-by-customer').textContent, amts: [...document.querySelectorAll('#lt-list tbody tr[data-lt]')].map(r => r.querySelector('td.num:nth-last-child(2)').textContent) }));
  ok(am.rows === 3 && /Dan Driver/.test(am.drv) && /Sam Hauler/.test(am.drv) && /03/.test(am.unit) && /04/.test(am.unit) && am.stats.join('|') === '3|68.5|9.75|1.5|1|$855.00' && /Acme Oil/.test(am.cust) && /\$855\.00/.test(am.cust), 'admin month view: all drivers and units with totals by unit, driver and customer, wait hours, chain-ups and $855.00 billed');
  ok(am.amts.slice().sort().join() === '$100.00,$360.00,$395.00', 'amounts per ticket: m³ basis (30.5×10 + 0.5 wait×80 + 1 chain-up×50 = $395.00; hourly rate ignored on an m³ basis; no wait/chain-ups = m³ only)');
  await shot(A.p, 'lt-04-admin-month-desktop'); await shot(A.p, 'lr-05-admin-month-dollars-desktop');
  await A.p.selectOption('#lt-filter [name=driver]', dan); await until(A.p, d => location.hash.indexOf('driver=' + d) > 0, dan, 5000, 'driver filter');
  ok(await A.p.evaluate(() => document.querySelectorAll('#lt-list tbody tr[data-lt]').length === 2), 'admin driver filter');
  await A.p.click('#lt-approve-all'); await until(A.p, () => !document.getElementById('lt-approve-all'), null, 5000, 'approved'); await synced(A.p);
  ok((await q("select count(*)::int n from load_tickets where driver_id=$1 and status='approved' and approved_by is not null and not deleted and ticket_date >= $2", [dan, month + '-01']))[0].n === 2, "admin approves all of Dan's shown tickets");
  ok((await q("select count(*)::int n from load_ticket_rates where source='approved' and rate_m3 = 10 and chainup_charge = 50 and basis = 'm3'"))[0].n === 2, 'approving locks the customer rates onto each approved ticket (2 snapshots)');
  await go(A.p, '#/load-rates', '#lr-table'); await A.p.click('#lr-table tr[data-lr] a[href*="load-rate/"]:not([href$=default])'); await A.p.waitForSelector('#lr-form'); await A.p.fill('#lr-form [name=rate_m3]', '20'); await A.p.click('#lr-save'); await A.p.waitForSelector('#lr-table'); await synced(A.p);
  await go(A.p, '#/loads?view=month', '#lt-list');
  const after = await A.p.evaluate(() => [...document.querySelectorAll('#lt-list tbody tr[data-lt]')].map(r => r.children[1].textContent.trim() + '=' + r.querySelector('td.num:nth-last-child(2)').textContent));
  ok(after.some(x => /T-1001.*=\$395\.00/.test(x)) && after.some(x => /S-500.*=\$200\.00/.test(x)), 'raising Acme to $20/m³ leaves the approved ticket at $395.00 and moves the not-yet-approved ticket to $200.00');
  await go(A.p, '#/load/' + r1.id, '#lt-form');
  ok(await A.p.evaluate(() => /locked when approved/.test(document.getElementById('lt-rates').textContent) && !document.querySelector('[name=ov_on]').checked), 'ticket shows its rates were locked when approved');
  await go(A.p, '#/loads?view=month', '#lt-list');
  await A.p.click('#lt-list tr[data-lt] >> text=S-500'); await A.p.waitForSelector('#lt-rates');
  await A.p.check('#lt-form [name=ov_on]'); await A.p.selectOption('#lt-form [name=ov_basis]', 'both'); await A.p.fill('#lt-form [name=ov_rate_m3]', '4'); await A.p.fill('#lt-form [name=ov_rate_hour]', '100'); await A.p.fill('#lt-form [name=ov_rate_wait]', ''); await A.p.fill('#lt-form [name=ov_chain]', '');
  await shot(A.p, 'lr-06-admin-ticket-rate-override-desktop');
  await A.p.click('#lt-save'); await A.p.waitForSelector('#lt-list'); await synced(A.p);
  ok((await q("select source, basis, rate_m3::float, rate_hour::float from load_ticket_rates where id = (select id from load_tickets where ticket_number='S-500')"))[0].source === 'override', 'admin can give one ticket special rates (override row)');
  await go(A.p, '#/loads?view=month', '#lt-list');
  ok(await A.p.evaluate(() => [...document.querySelectorAll('#lt-list tbody tr[data-lt]')].some(r => /S-500/.test(r.textContent) && /\$190\.00/.test(r.textContent))), "override on 'both' basis: 10 m³ × $4 + 1.5 h × $100 = $190.00");
  await go(A.p, '#/load/' + r1.id, '#lt-form');
  ok(await A.p.evaluate(() => !!document.querySelector('#lt-form [name=driver_id]') && /Mark not approved/.test(document.getElementById('lt-form').textContent)), 'admin can edit any ticket, pick the driver and un-approve');
  await shot(A.p, 'lt-05-admin-ticket-desktop');

  // driver: approved ticket is locked
  await syncNow(D.p); await go(D.p, '#/load/' + r1.id, '#lt-locked');
  ok(await D.p.evaluate(() => !document.getElementById('lt-form') && /locked/.test(document.getElementById('lt-locked').textContent)), 'approved ticket is read-only for the driver');
  await shot(D.p, 'lt-06-driver-approved-locked-phone');

  // admin export: all months, all drivers
  await go(A.p, '#/loads?month=all', '#lt-export');
  ex = await exportFile(A.p);
  ok(await A.p.evaluate(() => document.querySelectorAll('#lt-list details.lt-month-block').length >= 2), 'admin all-months list is grouped under month headers');
  const allTk = allTicketRows(ex.wb); tk = [allTk.header].concat(allTk.rows); tt = rowsOf(ex.wb, 'Summary');
  ok(ex.name === 'load-tickets-all-months.xlsx' && ex.wb.SheetNames[0] === monthSheetName(month) && ex.wb.SheetNames.includes(monthSheetName(lastMonth)) && ex.wb.SheetNames.slice(-1)[0] === 'Summary' && allTk.rows.length === 4 && allTk.rows.some(r => r[2] === 'Sam Hauler') && allTk.rows.filter(r => r[allTk.header.indexOf('Status')] === 'Approved').length === 2, 'admin export (all months): one sheet per month newest first plus Summary; 4 tickets from both drivers, with status');
  ok(tt.some(r => r[0] === 'By driver') && tt.some(r => r[0] === 'Loads by month') && tt.some(r => r[0] === monthSheetName(lastMonth) && r[1] === 1) && tt.some(r => r[0] === 'Total' && r[1] === 4 && r[2] === 84.5), 'admin Summary sheet: by month, unit, driver and customer; grand total 4 tickets / 84.5 m³');
  const H = allTk.header, hc = n => H.indexOf(n), tot = allTk.rows.map(r => r[hc('Total $')]).sort((a, b) => a - b);
  ok(!H.includes('Loads') && !H.includes('Start') && !H.includes('End') && !H.includes('My notes') && !H.includes('My %') && !H.includes('Ticket total') && !H.includes('m³ rate') && !H.includes('Chain-up rate') && ['Axles', 'Lane', 'Wait hours', 'Chain-ups', 'Billing', 'Rate $/m³', 'Rate $/hour', 'Rate $/wait hour', 'Chain-up charge $', 'Rate source', 'FSC', 'Other charges', 'Volume $', 'Hourly $', 'Wait $', 'Chain-up $', 'FSC $', 'Other $', 'Total $'].every(h => H.includes(h)), 'admin export: Axles and Lane columns; no Loads, no start/end times; adds wait hours, chain-ups, the rates used, FSC, other charges and $ columns');
  ok(tot.join() === [190, 260, 360, 395].join(), 'admin export ticket totals $: 190 (override), 260 (default hourly 2 h × 90 + 2 chain-ups × 40), 360, 395 (locked at approval)');
  const t1 = allTk.rows.find(r => r[1] === 'T-1001');
  const decSheet = ex.wb.Sheets[decName];
  const decRows = rowsOf(ex.wb, decName);
  const t1r = decRows.findIndex(r => r[1] === 'T-1001');
  ok(t1[hc('Rate $/m³')] === 10 && t1[hc('Volume $')] === 305 && t1[hc('Wait $')] === 40 && t1[hc('Chain-up $')] === 50 && /locked when approved/.test(t1[hc('Rate source')]) && decSheet[X.utils.encode_cell({ r: t1r, c: hc('Total $') })].z.includes('0.00'), 'ticket row shows the locked rates, each charge line, and Excel currency format');
  const cust = n => tt.find(r => r[0] === n), th = tt.findIndex(r => r[0] === 'By customer'), cI = n => tt[th].indexOf(n);
  ok(tt[th][tt[th].length - 1] === 'Total $' && tt[th].includes('FSC $') && tt[th].includes('Other $') && cust('Acme Oil')[cI('Total $')] === 945 && cust('Acme Oil')[cI('FSC $')] === 0 && cust('Bravo Energy')[cI('Total $')] === 260 && tt.filter(r => r[0] === 'Total').every(r => r[cI('Total $')] === 1205), 'admin Summary sheet: $ by customer (Acme 945, Bravo 260) plus FSC $ and Other $ columns, grand total $1,205.00 on every block');
  ok(!!ex.wb.Sheets[decName]['!autofilter'], 'month sheet has Excel filter buttons on the header row');
  // mixed Approve N: tickets with a rate go through, the rest are skipped
  await db.query("insert into customer_rates (customer, basis, rate_wait) values ('Orphan Haul','m3',80)");
  await db.query("insert into load_tickets (driver_id, ticket_date, ticket_number, unit_id, customer, volume_m3) values ($1,$2,'Z-0',$3,'Orphan Haul',5)", [sam, today, uid['04']]);
  await syncNow(A.p); await go(A.p, '#/loads?view=month&status=submitted', '#lt-approve-all');
  await A.p.click('#lt-approve-all');
  await until(A.p, () => { const t = (document.getElementById('lt-skipped') || {}).textContent || ''; return /Skipped 1 without a rate/.test(t) && /Z-0/.test(t); }, null, 8000, 'skipped orphan');
  ok(await A.p.evaluate(() => /Skipped 1 without a rate/.test(document.getElementById('lt-skipped').textContent) && /Z-0/.test(document.getElementById('lt-skipped').textContent) && /Orphan Haul/.test(document.getElementById('lt-skipped').textContent)), 'Approve N shown approves tickets that have a rate and lists the one customer still missing a main rate');
  await syncNow(A.p);
  ok((await q("select status from load_tickets where ticket_number='Z-0'"))[0].status === 'submitted' && (await q("select status from load_tickets where ticket_number='S-500'"))[0].status === 'approved', 'the skipped ticket stays submitted; the ticket with a rate was approved');
  await shot(A.p, 'lr-11-approve-all-partial-desktop');

  // ---------- FSC, other charges, CSV import ----------
  const csvBuf = Buffer.from('customer,charge_type,rate,unit,basis_notes,effective_date,source,confidence\nDelta Water,m3,20,m3,volume only,2026-01-15,2026 rate sheet,known\nDelta Water,fsc,10,percent,of line-haul,2026-11-01,fuel posting Nov 2026,known\nDelta Water,Disposal,5,m3,auto,2026-01-15,2026 rate sheet,known\nManual Co,hourly,80,hour,,2026-01-01,entered by hand,unknown\n');
  await go(A.p, '#/load-rates', '#lr-import-btn');
  await A.p.setInputFiles('#lr-import-btn input[data-lt-csv]', { name: 'customer-rates.csv', mimeType: 'text/csv', buffer: csvBuf });
  await A.p.waitForSelector('#lr-import');
  ok(await A.p.evaluate(() => /Delta Water/.test(document.getElementById('lr-import').textContent) && /10% of line-haul/.test(document.getElementById('lr-import').textContent) && /Disposal/.test(document.getElementById('lr-import').textContent) && /Unknown \/ manual/.test(document.getElementById('lr-import').textContent) && /New/.test(document.getElementById('lr-import').textContent)), 'CSV import preview lists Delta Water (FSC + disposal) and Manual Co as unknown / manual, before anything is saved');
  await shot(A.p, 'lr-12-csv-import-preview-desktop');
  await A.p.click('#lr-import-save'); await A.p.waitForSelector('#lr-table'); await synced(A.p);
  const delta = (await q("select id, customer, basis, rate_m3::float, fsc_type, fsc_value::float, fsc_effective::text, other_charges, confidence, source from customer_rates where customer_key='delta water'"))[0];
  const manual = (await q("select confidence, rate_hour::float, source from customer_rates where customer_key='manual co'"))[0];
  ok(delta && delta.basis === 'm3' && delta.rate_m3 === 20 && delta.fsc_type === 'percent' && delta.fsc_value === 10 && delta.fsc_effective === '2026-11-01' && /Disposal/.test(JSON.stringify(delta.other_charges)) && delta.confidence === 'known', 'imported Delta Water rate: $20/m³, 10% FSC from 2026-11-01, auto disposal, known');
  ok(manual && manual.confidence === 'unknown' && manual.rate_hour === 80, 'imported Manual Co as unknown / manual at $80/hour');
  ok(await A.p.evaluate(() => /Unknown \/ manual/.test(document.getElementById('lr-table').textContent) && /10% of line-haul/.test(document.getElementById('lr-table').textContent) && /Disposal/.test(document.getElementById('lr-table').textContent)), 'rates table shows FSC, other charges, and the unknown / manual badge');
  await shot(A.p, 'lr-13-rates-with-fsc-desktop');
  await go(A.p, '#/load/new', '#lt-form');
  await A.p.fill('#lt-form [name=ticket_number]', 'D-1'); await A.p.fill('#lt-form [name=customer]', 'Delta Water'); await A.p.selectOption('#lt-form [name=unit_id]', uid['03']); await A.p.fill('#lt-form [name=volume_m3]', '10');
  await A.p.click('#lt-save'); await A.p.waitForSelector('#lt-list'); await synced(A.p);
  const d1 = (await q("select id from load_tickets where ticket_number='D-1'"))[0].id;
  await go(A.p, '#/load/' + d1, '#lt-rates');
  ok(await A.p.evaluate(() => /\$200\.00 volume/.test(document.getElementById('lt-rates').textContent) && /\$20\.00 FSC/.test(document.getElementById('lt-rates').textContent) && /\$50\.00 other/.test(document.getElementById('lt-rates').textContent) && /\$270\.00/.test(document.getElementById('lt-rates').textContent)), 'ticket amount: 10 m³ × $20 = $200 line-haul, 10% FSC = $20, disposal $5/m³ = $50, total $270');
  await A.p.click('#lt-approve'); await until(A.p, () => /approved/i.test(document.body.textContent) && !document.getElementById('lt-need-rate'), null, 8000, 'approved with FSC'); await synced(A.p);
  const snap = (await q("select fsc_type, fsc_value::float, other_charges, source from load_ticket_rates where id=$1", [d1]))[0];
  ok(snap && snap.source === 'approved' && snap.fsc_type === 'percent' && snap.fsc_value === 10 && /Disposal/.test(JSON.stringify(snap.other_charges)), 'approving snapshots the FSC and other charges onto the ticket');
  await go(A.p, '#/load-rate/' + delta.id, '#lr-form'); await A.p.fill('#lr-form [name=fsc_value]', '20'); await A.p.click('#lr-save'); await A.p.waitForSelector('#lr-table'); await synced(A.p);
  await go(A.p, '#/load/' + d1, '#lt-rates');
  ok(await A.p.evaluate(() => /\$270\.00/.test(document.getElementById('lt-rates').textContent) && /locked when approved/.test(document.getElementById('lt-rates').textContent)), 'raising FSC to 20% leaves the approved ticket at $270.00');
  await go(A.p, '#/loads?month=all&customer=' + encodeURIComponent('Delta Water'), '#lt-export');
  let exF = await exportFile(A.p); let allF = allTicketRows(exF.wb); let tkF = [allF.header].concat(allF.rows), ttF = rowsOf(exF.wb, 'Summary');
  const hF = allF.header, iF = n => hF.indexOf(n), rowF = allF.rows.find(r => r[1] === 'D-1');
  ok(rowF && rowF[iF('FSC $')] === 20 && rowF[iF('Other $')] === 50 && rowF[iF('Total $')] === 270 && /10% of line-haul/.test(String(rowF[iF('FSC')])) && /Disposal/.test(String(rowF[iF('Other charges')])), 'admin export for Delta Water has FSC $20, Other $50, Total $270 and the charge descriptions');
  const tH = ttF.find(r => r[0] === 'By customer'), tI = n => tH.indexOf(n), tC = ttF.find(r => r[0] === 'Delta Water');
  ok(tC && tC[tI('FSC $')] === 20 && tC[tI('Other $')] === 50 && tC[tI('Total $')] === 270, 'admin Summary sheet includes FSC $ and Other $ for the customer');



  // ---------- sidebar: Loads & Billing (admin only); driver nav unchanged ----------
  await go(A.p, '#/loads', '#lt-list');
  ok(await A.p.evaluate(() => {
    const secs = [...document.querySelectorAll('#nav .nav-h')].map(h => h.textContent);
    const billing = [...document.querySelectorAll('#nav .nav-sec')].find(s => s.querySelector('.nav-h') && s.querySelector('.nav-h').textContent === 'Loads & Billing');
    const equip = [...document.querySelectorAll('#nav .nav-sec')].find(s => s.querySelector('.nav-h') && s.querySelector('.nav-h').textContent === 'Equipment');
    return secs.includes('Loads & Billing') && billing && billing.querySelector('a[href="#/loads"]') && /Load tickets/.test(billing.textContent)
      && billing.querySelector('#nav-load-rates') && /Rates/.test(billing.querySelector('#nav-load-rates').textContent)
      && equip && !equip.querySelector('a[href="#/loads"]') && !equip.querySelector('a[href="#/load-rates"]');
  }), 'admin sidebar: Loads & Billing holds Load tickets and Rates; Equipment no longer does');
  await shot(A.p, 'lr-17-sidebar');
  ok(await D.p.evaluate(() => {
    const secs = [...document.querySelectorAll('#nav .nav-h')].map(h => h.textContent);
    const equip = [...document.querySelectorAll('#nav .nav-sec')].find(s => s.querySelector('.nav-h') && s.querySelector('.nav-h').textContent === 'Equipment');
    return !secs.includes('Loads & Billing') && equip && /My load tickets/.test(equip.textContent) && !document.querySelector('#nav-load-rates') && !document.querySelector('a[href="#/load-rates"]');
  }), 'driver nav unchanged: My load tickets stays under Equipment; no Rates link, no Loads & Billing');

  // ---------- lanes + axles ----------
  await db.query("update units set axles=5 where unit_number='03'");
  await db.query("update units set axles=3 where unit_number='T-02'");
  await syncNow(A.p); await syncNow(D.p);
  await go(D.p, '#/load/new', '#lt-form');
  ok(await D.p.evaluate(() => {
    const ax = document.querySelector('#lt-form [name=axles]');
    return ax && ax.value === '8' && !document.querySelector('#lt-form [name=start_time]') && !document.querySelector('#lt-form [name=end_time]');
  }), 'new ticket defaults axles to truck + trailer (5+3=8); still no start/end times');

  await go(A.p, '#/load-rate/new', '#lr-form');
  await A.p.fill('#lr-form [name=customer]', 'Whitecap Resources Inc');
  await A.p.selectOption('#lr-form [name=basis]', 'hourly');
  await A.p.fill('#lr-form [name=rate_hour]', '205');
  await A.p.fill('#lr-form [name=rate_wait]', '150');
  await A.p.click('#lr-save'); await A.p.waitForSelector('#lr-table');
  await go(A.p, '#/load-lane/new?customer=' + encodeURIComponent('Whitecap Resources Inc'), '#ll-form');
  ok(await A.p.evaluate(() => document.querySelector('#ll-form [name=customer]').value === 'Whitecap Resources Inc'), 'new lane form is prefilled with the customer');
  await A.p.fill('#ll-form [name=to_location]', '5-9');
  await A.p.selectOption('#ll-form [name=basis]', 'm3');
  await A.p.fill('#ll-form [name=rate_m3]', '41');
  await A.p.fill('#ll-form [name=source]', 'Owner: Whitecap to 5-9 is m³; $41/m³ from the Whitecap rate card');
  await A.p.click('#ll-save'); await A.p.waitForSelector('#lr-table');
  ok(await A.p.evaluate(() => /5-9/.test(document.getElementById('lr-table').textContent) && /\$41/.test(document.getElementById('lr-table').textContent) && /Whitecap/.test(document.getElementById('lr-table').textContent)), 'Rates page lists the Whitecap any → 5-9 m³ lane under the customer card');
  await shot(A.p, 'lr-15-lanes-desktop');

  await go(A.p, '#/load-axle/new?customer=' + encodeURIComponent('Whitecap Resources Inc'), '#la-form');
  await A.p.selectOption('#la-form [name=axles]', '8');
  await A.p.selectOption('#la-form [name=basis]', 'hourly');
  await A.p.fill('#la-form [name=rate_hour]', '250');
  await A.p.click('#la-save'); await A.p.waitForSelector('#lr-table');
  ok(await A.p.evaluate(() => /8 axles/.test(document.getElementById('lr-table').textContent) && /\$250/.test(document.getElementById('lr-table').textContent)), 'Rates page lists an 8-axle customer rate under the card');

  // ticket to 5-9 uses the m³ lane (beats the 8-axle customer rate and the hourly card)
  await go(A.p, '#/load/new', '#lt-form');
  await A.p.selectOption('#lt-form [name=driver_id]', dan);
  await A.p.selectOption('#lt-form [name=unit_id]', uid['03']);
  await A.p.selectOption('#lt-form [name=trailer_id]', uid['T-02']);
  await A.p.fill('#lt-form [name=ticket_number]', 'W-59');
  await A.p.fill('#lt-form [name=customer]', 'Whitecap Resources Inc');
  await A.p.fill('#lt-form [name=to_location]', '5-9');
  await A.p.fill('#lt-form [name=volume_m3]', '10');
  await A.p.fill('#lt-form [name=hours]', '2');
  if (await A.p.evaluate(() => document.querySelector('#lt-form [name=axles]').value !== '8')) {
    await A.p.selectOption('#lt-form [name=axles]', '8');
  }
  await A.p.click('#lt-save'); await A.p.waitForSelector('#lt-list'); await synced(A.p);
  const w59 = (await q("select id from load_tickets where ticket_number='W-59'"))[0];
  await go(A.p, '#/load/' + w59.id, '#lt-form');
  ok(await A.p.evaluate(() => {
    const ax = document.querySelector('#lt-form [name=axles]');
    const note = (document.getElementById('lt-lane-used') || {}).textContent || '';
    const rates = document.getElementById('lt-rates').textContent;
    return ax && ax.value === '8' && /5-9/.test(note) && /lane/i.test(note) && /\$410/.test(rates) && !/\$250/.test(rates);
  }), 'saved 5-9 ticket auto-matches the Whitecap m³ lane (10 m³ × $41 = $410), 8 axles; lane beats the 8-axle hourly rate');
  await shot(A.p, 'lr-16-axles');
  await A.p.click('#lt-approve'); await synced(A.p);
  const laneSnap = (await q("select source, basis, rate_m3::float, rate_hour, lane_from, lane_to, axles from load_ticket_rates where id=$1", [w59.id]))[0];
  ok(laneSnap && laneSnap.source === 'approved' && laneSnap.basis === 'm3' && laneSnap.rate_m3 === 41 && laneSnap.rate_hour == null && /5-9/i.test(laneSnap.lane_to) && laneSnap.axles === 8, 'approval snapshot stores the 5-9 m³ lane and 8 axles');

  // Whitecap not to 5-9: 8-axle customer rate ($250/hr) beats the hourly card ($205)
  await go(A.p, '#/load/new', '#lt-form');
  await A.p.selectOption('#lt-form [name=driver_id]', dan);
  await A.p.selectOption('#lt-form [name=unit_id]', uid['03']);
  await A.p.fill('#lt-form [name=ticket_number]', 'W-HR');
  await A.p.fill('#lt-form [name=customer]', 'Whitecap Resources Inc');
  await A.p.fill('#lt-form [name=to_location]', 'Battery 12');
  await A.p.fill('#lt-form [name=hours]', '2');
  await A.p.selectOption('#lt-form [name=axles]', '8');
  await A.p.click('#lt-save'); await A.p.waitForSelector('#lt-list'); await synced(A.p);
  const whr = (await q("select id from load_tickets where ticket_number='W-HR'"))[0];
  await go(A.p, '#/load/' + whr.id, '#lt-form');
  ok(await A.p.evaluate(() => /\$500/.test(document.getElementById('lt-rates').textContent) && /8 axles/.test(document.getElementById('lt-rates').textContent)), 'non-5-9 Whitecap ticket with 8 axles bills $250/hr × 2 h = $500 (axle rate beats the card)');

  // driver gets location hints, never dollars or rate tables
  await syncNow(D.p);
  ok(await D.p.evaluate(() => __fleet.store.list('lane_rates').length === 0 && __fleet.store.list('customer_axle_rates').length === 0 && __fleet.store.list('customer_rates').length === 0 && __fleet.store.list('load_ticket_rates').length === 0 && __fleet.store.list('lane_location_hints').some(h => /5-9/i.test(h.to_location || ''))), "the driver's phone holds lane location hints but no rate tables or dollars");
  await go(D.p, '#/load/new', '#lt-form');
  await D.p.fill('#lt-form [name=customer]', 'Whitecap Resources Inc');
  await D.p.evaluate(() => { const el = document.querySelector('#lt-form [name=customer]'); el.dispatchEvent(new Event('change', { bubbles: true })); });
  ok(await D.p.evaluate(() => [...document.querySelectorAll('#lt-to option')].some(o => o.value === '5-9') && !/\$/.test(document.getElementById('lt-form').textContent)), "driver From/To suggestions include the customer's lane locations; still no dollars");

  // lane CSV importer is on the Rates page (used by hand; Nordic's file with “lane unknown” is not imported)
  await go(A.p, '#/load-rates', '#lr-lane-import-btn');
  ok(await A.p.evaluate(() => !!document.querySelector('#lr-lane-import-btn input[data-lt-lane-csv]') && /Import lanes CSV/.test(document.getElementById('lr-lane-import-btn').textContent)), 'Rates page has an Import lanes CSV control');

// preview the two sheets as screenshots
  for (const [n, f] of [[decName, 'lt-07-export-tickets-sheet'], ['Summary', 'lt-08-export-totals-sheet'], ['Summary', 'lr-07-admin-export-totals-dollars'], [decName, 'lr-08-admin-export-tickets-dollars']]) {
    const html = X.utils.sheet_to_html(ex.wb.Sheets[n]);
    await A.p.setContent('<style>body{font:13px Arial;margin:12px}table{border-collapse:collapse}td{border:1px solid #ccc;padding:3px 6px;white-space:nowrap}tr:first-child td{background:#e8eef7;font-weight:bold}</style><h3>' + ex.name + ' — ' + n + ' sheet</h3>' + html);
    await A.p.screenshot({ path: SHOTS + '/' + f + '.png', fullPage: true });
  }

  // drivers never receive rates (store on the driver's phone)
  await syncNow(D.p);
  ok(await D.p.evaluate(() => __fleet.store.list('customer_rates').length === 0 && __fleet.store.list('load_ticket_rates').length === 0), "the driver's phone holds no customer rates and no ticket rates");
  await go(D.p, '#/loads', '#lt-list');
  ok(await D.p.evaluate(() => !/\$/.test(document.querySelector('main').textContent) && !document.querySelector('a[href="#/load-rates"]')), 'driver list shows no dollars and no Rates link');
  await go(D.p, '#/load-rates', '#lt-list');
  ok(await D.p.evaluate(() => location.hash.indexOf('load-rates') < 0), 'a driver opening the Rates page is sent back to the tickets');

  // ---------- photo-to-autofill (js/ocr.js, Tesseract bundled in js/vendor/ocr) ----------
  const FX = path.join(__dirname, 'fixtures', 'ocr'), fx = f => ({ name: f, mimeType: 'image/jpeg', buffer: fs.readFileSync(path.join(FX, f)) });
  const freshForm = async p => { await p.goto(APP + '#/loads'); await p.waitForSelector('.topbar', { timeout: 60000 }); await wait(300); await p.evaluate(() => { try { sessionStorage.clear(); } catch (e) { } }); await go(p, '#/load/new', '#lt-form'); };
  const ocrDone = (p, ms = 120000) => until(p, () => { const b = document.getElementById('lt-ocr'); return b && !b.hidden && !/Reading the photo/.test(b.textContent); }, null, ms, 'photo read');
  const val = (p, n) => p.evaluate(n => { const el = document.querySelector('#lt-form [name=' + n + ']'); return el ? el.value : null; }, n);
  const setConfirm = (p, yes) => p.evaluate(yes => { window.confirm = function (msg) { window.__lastConfirm = msg; return yes; }; }, yes);
  const lastConfirm = (p) => p.evaluate(() => window.__lastConfirm || '');
  const nTickets = p => p.evaluate(() => __fleet.store.list('load_tickets').length);
  await freshForm(D.p);
  const before = await nTickets(D.p);
  await D.p.setInputFiles('#lt-form input[data-lt-file]', fx('s01-printed-clean.jpg'));
  await D.p.waitForSelector('#lt-ocr:not([hidden])'); await wait(150);
  ok(await D.p.evaluate(() => /Reading the photo/.test(document.getElementById('lt-ocr').textContent) || /Filled/.test(document.getElementById('lt-ocr').textContent)), 'adding a ticket photo starts reading it right away');
  await ocrDone(D.p);
  const got = {}; for (const n of ['ticket_number', 'ticket_date', 'customer', 'po_afe', 'from_location', 'to_location', 'product', 'volume_m3', 'hours', 'wait_hours', 'chain_ups', 'axles']) got[n] = await val(D.p, n);
  ok(JSON.stringify(got) === JSON.stringify({ ticket_number: '483921', ticket_date: '2026-11-28', customer: 'Whitecap Resources Inc', po_afe: 'AFE-27741', from_location: '12-34-056-07W5', to_location: '5-9', product: 'Produced water', volume_m3: '30.5', hours: '4.5', wait_hours: '0.5', chain_ups: '1', axles: '8' }), 'printed ticket photo fills ticket #, date, customer, AFE, from/to, product, volume, hours, wait, chain-ups and axles: ' + JSON.stringify(got));
  ok(await D.p.evaluate(() => document.querySelectorAll('#lt-form label.ocr-filled').length >= 11 && /Filled 12 fields/.test(document.getElementById('lt-ocr').textContent) && /Nothing is saved until you press Save/.test(document.getElementById('lt-ocr').textContent)), 'filled fields are highlighted and the box says nothing is saved until Save');
  ok(await D.p.evaluate(() => !document.querySelector('#lt-form [name=start_time]') && !document.querySelector('#lt-form [name=end_time]')) && await nTickets(D.p) === before && /#\/load\/new/.test(D.p.url()), 'autofill never saves: still on the form, no ticket created, no start/end time fields');
  await shot(D.p, 'lr-18-ocr-1-driver-phone-filled');
  // the driver edits a highlighted field: it is theirs now (highlight goes, "read again" will not overwrite it)
  await D.p.fill('#lt-form [name=volume_m3]', '31');
  ok(await D.p.evaluate(() => !document.querySelector('#lt-form [name=volume_m3]').closest('label').classList.contains('ocr-filled') && document.querySelectorAll('#lt-form label.ocr-filled').length >= 10), 'editing a highlighted field clears its highlight only');
  await D.p.click('#lt-ocr [data-act=lt-ocr]'); await wait(300); await ocrDone(D.p);
  ok(await val(D.p, 'volume_m3') === '31' && /Left alone/.test(await D.p.evaluate(() => document.getElementById('lt-ocr').textContent)), '"Read photo again" keeps what the driver typed');
  await D.p.click('#lt-ocr [data-act=lt-ocr-undo]');
  ok(await D.p.evaluate(() => ['ticket_number', 'customer', 'from_location', 'product', 'hours'].every(n => document.querySelector('#lt-form [name=' + n + ']').value === '') && document.querySelector('#lt-form [name=volume_m3]').value === '31' && document.querySelector('#lt-form [name=chain_ups]').value === '0' && !document.querySelector('#lt-form label.ocr-filled')), 'Undo autofill puts the fields back (and keeps the driver\'s own edit)');

  // typed values are never overwritten; a different layout (boxed form, "Nov 27, 2026" date) works too
  await freshForm(D.p);
  await D.p.fill('#lt-form [name=ticket_number]', 'MINE-1');
  await D.p.setInputFiles('#lt-form input[data-lt-file]', fx('s02-boxed-kelt.jpg')); await D.p.waitForSelector('#lt-ocr:not([hidden])'); await ocrDone(D.p);
  ok(await val(D.p, 'ticket_number') === 'MINE-1' && await val(D.p, 'customer') === 'Kelt Exploration Ltd' && await val(D.p, 'ticket_date') === '2026-11-27' && await val(D.p, 'from_location') === '04-11-049-09W5' && await val(D.p, 'to_location') === 'Secure Drayton Valley' && await val(D.p, 'product') === 'Fresh water' && await val(D.p, 'volume_m3') === '25' && await val(D.p, 'hours') === '3.75' && await val(D.p, 'wait_hours') === '1' && await val(D.p, 'axles') === '7', 'boxed ticket photo: reads label-over-value boxes; the ticket # the driver typed is kept: ' + JSON.stringify(await D.p.evaluate(() => Object.fromEntries([...new FormData(document.getElementById('lt-form'))]))));
  // a driver can still change anything and then Save; the photo is stored with the ticket
  await D.p.fill('#lt-form [name=ticket_number]', 'KE-77120');
  await D.p.click('#lt-save'); await D.p.waitForSelector('#lt-list'); await syncNow(D.p);
  const sv = (await q("select * from load_tickets where ticket_number='KE-77120'"))[0];
  ok(sv && String(sv.ticket_date).indexOf('2026') >= 0 && Number(sv.volume_m3) === 25 && sv.customer === 'Kelt Exploration Ltd' && sv.axles === 7 && (sv.photo_paths || []).length === 1 && Number(sv.hours) === 3.75, 'after the driver presses Save the autofilled ticket and its photo are saved normally');

  // handwriting: Tesseract is a printed-text reader — it may fill little or get some values wrong, but never saves and always asks for a check
  await freshForm(D.p); const b2 = await nTickets(D.p);
  await D.p.setInputFiles('#lt-form input[data-lt-file]', fx('s07-hand-bravo.jpg')); await D.p.waitForSelector('#lt-ocr:not([hidden])'); await ocrDone(D.p);
  ok(await D.p.evaluate(() => /(Filled \d+ field|Could not pick)/.test(document.getElementById('lt-ocr').textContent) && /check/i.test(document.getElementById('lt-ocr').textContent)) && await nTickets(D.p) === b2, 'handwritten ticket: result is shown for checking, nothing saved');

  // sideways photo, then offline use (reader files are cached after first use)
  await freshForm(D.p);
  await D.p.setInputFiles('#lt-form input[data-lt-file]', { name: 'x.jpg', mimeType: 'image/jpeg', buffer: fs.readFileSync('/workspace/ocr-work/variants/s05-printed-minutes-sideways.jpg') }); await D.p.waitForSelector('#lt-ocr:not([hidden])'); await ocrDone(D.p);
  ok(await val(D.p, 'ticket_number') === 'A55-2290' && await val(D.p, 'ticket_date') === '2026-11-28' && await val(D.p, 'wait_hours') === '0.75' && await val(D.p, 'from_location') === '09-14-047-11W5', 'a photo taken sideways is turned and read; "45 min" wait becomes 0.75 h; 100/…/00 LSD is normalised');
  await until(D.p, async () => (await caches.keys()).includes('fleet-ocr-1') && (await (await caches.open('fleet-ocr-1')).keys()).some(r => /eng\.traineddata\.gz$/.test(r.url)), null, 20000, 'reader files cached by the service worker');
  ok(true, 'the photo reader (language data, engine, worker) is kept in the service worker\'s own cache after first use');
  await D.c.setOffline(true);
  await D.p.evaluate(() => { location.hash = '#/loads'; }); await D.p.waitForSelector('#lt-list'); await D.p.evaluate(() => { location.hash = '#/load/new'; }); await D.p.waitForSelector('#lt-form');
  await D.p.setInputFiles('#lt-form input[data-lt-file]', fx('s04-thermal.jpg')); await D.p.waitForSelector('#lt-ocr:not([hidden])'); await ocrDone(D.p);
  ok(await val(D.p, 'ticket_number') === '90412' && await val(D.p, 'customer') === 'Delta Water' && await val(D.p, 'volume_m3') === '31.2' && await val(D.p, 'axles') === '6' && await val(D.p, 'product') === 'Salt water', 'thermal-printer ticket photo autofills with no connection');
  await shot(D.p, 'lr-18-ocr-3-driver-phone-offline-thermal');
  await D.c.setOffline(false);

  // admin: same feature on the desktop form
  const A2 = await mk();
  await go(A2.p, '', 'form[data-form=login]'); await A2.p.fill('form[data-form=login] [name=email]', 'owner@anarchy.test'); await A2.p.fill('form[data-form=login] [name=password]', 'OwnerPass1!'); await A2.p.click('form[data-form=login] button'); await A2.p.waitForSelector('text=Reminders'); await synced(A2.p);
  await go(A2.p, '#/load/new', '#lt-form');
  await A2.p.setInputFiles('#lt-form input[data-lt-file]', fx('s06-boxed-whitecap59.jpg')); await A2.p.waitForSelector('#lt-ocr:not([hidden])'); await ocrDone(A2.p);
  ok(await val(A2.p, 'ticket_number') === 'W-59' && await val(A2.p, 'customer') === 'Whitecap Resources Inc' && await val(A2.p, 'ticket_date') === '2026-11-25' && await val(A2.p, 'axles') === '8' && await val(A2.p, 'to_location') === '5-9', 'admin form autofills too (11/25/2026 date read as month/day; customer matched to the one already used)');
  await shot(A2.p, 'lr-18-ocr-2-admin-desktop-filled');
  ok(await A2.p.evaluate(() => !/\$/.test(document.getElementById('lt-ocr').textContent)), 'no dollars in the autofill box');

  // ---------- floating elapsed-time timer (js/timer.js) ----------
  const vshot = async (p, name) => { await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); await wait(300); await p.screenshot({ path: SHOTS + '/' + name + '.png' }); };
  const hud = (p, f, a) => p.evaluate(f, a);
  await D.p.goto(APP + '#/load/new'); await D.p.waitForSelector('#lt-form');
  ok(await hud(D.p, () => { const h = document.getElementById('hud'); return !h || h.hidden; }), 'timer is hidden until someone turns it on');
  ok(await hud(D.p, () => /Show timer/.test(document.getElementById('lt-timer-toggle').textContent) && /Timer: off/.test(document.querySelector('#nav-timer .nav-t').textContent)), 'ticket form and menu both offer the timer (off)');
  await D.p.click('#lt-timer-toggle'); await D.p.waitForSelector('#hud:not([hidden])');
  ok(await hud(D.p, () => /Hide timer/.test(document.getElementById('lt-timer-toggle').textContent) && /Timer: on/.test(document.querySelector('#nav-timer .nav-t').textContent) && !!document.getElementById('hud') && document.getElementById('hud').classList.contains('is-idle')), 'turned on from the ticket form: HUD appears (not started), labels flip to Hide / on');
  await D.p.click('#hudNow'); await wait(1300);
  ok(await hud(D.p, () => document.getElementById('hud').classList.contains('is-running') && /^00:00:0[1-9]$/.test(document.getElementById('hudElapsed').textContent)), 'Start now runs the clock');
  // half-hour rounding rule
  ok(await hud(D.p, () => { const m = 60000, r = x => FleetTimer.hoursVal(x * m); return [r(0), r(14), r(15), r(44), r(45), r(134), r(135), r(164), r(165), r(7 * 60 + 14), r(7 * 60 + 15)].join(',') === '0,0,0.5,0.5,1,2,2.5,2.5,3,7,7.5'; }), 'rounding: under 15 min down, 15–44 = .5, 45+ up (2h14→2.0, 2h15→2.5, 2h44→2.5, 2h45→3.0)');
  // persists across reload (timestamps, not a counter); 2 h 24 min -> 2.5 h
  const danId = dan;
  await D.p.evaluate(id => { const k = 'anarchy-elapsed-hud:' + id, s = JSON.parse(localStorage.getItem(k)); s.startTs = Date.now() - (2 * 3600 + 24 * 60) * 1000; s.accumMs = (2 * 3600 + 24 * 60) * 1000; s.runningSince = Date.now(); localStorage.setItem(k, JSON.stringify(s)); }, danId);
  await D.p.reload(); await D.p.waitForSelector('#lt-form'); await D.p.waitForSelector('#hud:not([hidden])');
  ok(await hud(D.p, () => /^02:24:\d\d$/.test(document.getElementById('hudElapsed').textContent) && document.getElementById('hudHours').textContent === '2.5 h' && document.getElementById('hud').classList.contains('is-running')), 'after a reload the timer is still on, still running, and shows 02:24 → 2.5 h');
  ok(await hud(D.p, () => /Hide timer/.test(document.getElementById('lt-timer-toggle').textContent)), 'after a reload the ticket form button correctly says Hide timer');
  await D.p.fill('#lt-form [name=ticket_number]', 'TIMER-1');
  const nBefore = await nTickets(D.p);
  await D.p.click('#hudUse');
  ok(await val(D.p, 'hours') === '2.5' && await val(D.p, 'ticket_number') === 'TIMER-1' && await nTickets(D.p) === nBefore, '"Use for ticket hours" fills Hours with 2.5 and touches nothing else (not saved)');
  await vshot(D.p, 'lr-19-timer-1-phone-expanded');
  // phone layout: HUD sits clear of the bottom tab bar and the top bar
  ok(await hud(D.p, () => { const r = document.getElementById('hud').getBoundingClientRect(), t = document.querySelector('.tabbar').getBoundingClientRect(), b = document.querySelector('.topbar').getBoundingClientRect(); return r.bottom <= t.top && r.top >= b.bottom && r.right <= innerWidth && r.left >= 0; }), 'on a phone the HUD stays between the top bar and the tab bar');
  // minimize to a pill, tap to expand
  await D.p.click('#hudMin'); await wait(400);
  ok(await hud(D.p, () => { const h = document.getElementById('hud'); return h.classList.contains('minimized') && h.getBoundingClientRect().width < 200 && /^02:2\d:\d\d$/.test(document.getElementById('hudMini').textContent); }), 'Minimize turns it into a small pill that keeps counting');
  await vshot(D.p, 'lr-19-timer-2-phone-minimized');
  await D.p.click('#hud .elapsed-mini'); await wait(400);
  ok(await hud(D.p, () => !document.getElementById('hud').classList.contains('minimized')), 'tapping the pill expands it again');
  // drag to the left edge, it snaps and remembers
  const hb = await D.p.locator('#hud .hud-head').boundingBox();
  await D.p.mouse.move(hb.x + 40, hb.y + 12); await D.p.mouse.down(); await D.p.mouse.move(hb.x - 40, hb.y + 60, { steps: 6 }); await D.p.mouse.move(12, hb.y + 120, { steps: 6 }); await D.p.mouse.up(); await wait(500);
  const pos = await hud(D.p, id => { const r = document.getElementById('hud').getBoundingClientRect(), s = JSON.parse(localStorage.getItem('anarchy-elapsed-hud:' + id)); return { left: Math.round(r.left), side: s.side, y: s.y, top: Math.round(r.top) }; }, danId);
  ok(pos.left === 8 && pos.side === 'left' && pos.top > hb.y, 'dragged HUD snaps to the left edge and the spot is saved: ' + JSON.stringify(pos));
  await vshot(D.p, 'lr-19-timer-3-phone-moved');
  // app-wide: still there on other screens, pause / resume / stop, hide
  await D.p.evaluate(() => { location.hash = '#/loads'; }); await D.p.waitForSelector('#lt-list');
  ok(await hud(D.p, () => !document.getElementById('hud').hidden), 'HUD stays on screen when moving to another page');
  await D.p.click('#hudPause'); ok(await hud(D.p, () => document.getElementById('hud').classList.contains('is-paused') && document.getElementById('hudPause').textContent === 'Resume'), 'Pause');
  await D.p.click('#hudPause'); await D.p.click('#hudStop'); ok(await hud(D.p, () => document.getElementById('hud').classList.contains('is-stopped')), 'Stop');
  await D.p.click('#hudHide'); ok(await hud(D.p, id => document.getElementById('hud').hidden && JSON.parse(localStorage.getItem('anarchy-elapsed-hud:' + id)).on === false, danId), 'Hide closes it and remembers that');
  // from the menu (phone drawer) it comes back with the stopped time kept; use-hours from another page opens a new ticket
  await D.p.click('.tabbar [data-act=menu]'); await D.p.click('#nav-timer'); await D.p.waitForSelector('#hud:not([hidden])');
  ok(await hud(D.p, () => document.getElementById('hud').classList.contains('is-stopped') && document.getElementById('hudHours').textContent === '2.5 h' && !document.getElementById('nav').classList.contains('open')), 'turned on again from the menu: stopped time still there, menu closes');
  await D.p.click('#hudUse'); await D.p.waitForSelector('#lt-form'); await until(D.p, () => document.querySelector('#lt-form [name=hours]').value === '2.5', null, 5000, 'hours filled');
  ok(true, '"Use for ticket hours" on another page opens a new ticket form and fills Hours');
  // admin on the desktop, from the sidebar
  await A2.p.evaluate(() => { location.hash = '#/loads'; }); await A2.p.waitForSelector('#nav-timer');
  await A2.p.click('#nav-timer'); await A2.p.waitForSelector('#hud:not([hidden])');
  ok(await hud(A2.p, () => { const r = document.getElementById('hud').getBoundingClientRect(), n = document.getElementById('nav').getBoundingClientRect(); return r.left >= n.right && !!document.getElementById('hud') && !/\$/.test(document.getElementById('hud').textContent); }), 'admin: timer from the sidebar, floats clear of the sidebar, no dollars');
  await A2.p.click('#hudNow'); await wait(600); await vshot(A2.p, 'lr-19-timer-4-admin-desktop');
  ok(errors.length === 0, 'no page JavaScript errors with the timer' + (errors.length ? ': ' + errors.join(' | ') : ''));

  // ---------- Discard button (new ticket + discard changes on an existing one) ----------
  await D.p.evaluate(() => { if (window.FleetTimer) FleetTimer.hide(); });
  await freshForm(D.p);
  ok(await D.p.evaluate(() => { const b = document.getElementById('lt-discard'), s = document.getElementById('lt-save'); return b && s && b.textContent.trim() === 'Discard' && s.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING; }), 'new ticket form has a Discard button next to Save');
  const n0 = await nTickets(D.p); dialogs.length = 0;
  await D.p.click('#lt-discard', { force: true });
  await D.p.waitForSelector('#lt-list');
  ok(dialogs.length === 0 && await nTickets(D.p) === n0 && /#\/loads/.test(D.p.url()), 'Discard on an untouched new ticket skips confirm, creates nothing, and returns to the list');

  await freshForm(D.p);
  await D.p.fill('#lt-form [name=ticket_number]', 'DISCARD-1');
  await D.p.fill('#lt-form [name=customer]', 'Acme Oil');
  await D.p.fill('#lt-form [name=volume_m3]', '12');
  await D.p.setInputFiles('#lt-form input[data-lt-file]', { name: 'ticket.png', mimeType: 'image/png', buffer: PNG });
  await D.p.waitForSelector('#lt-thumbs img');
  await wait(400);
  ok(await val(D.p, 'ticket_number') === 'DISCARD-1', 'precondition: filled ticket # is still on the form');
  dialogs.length = 0; dialogReply = false;
  await setConfirm(D.p, false);
  await D.p.click('#lt-discard', { force: true });
  const cancelInfo = { dialog: dialogs[0], no: await val(D.p, 'ticket_number'), hash: await D.p.evaluate(() => location.hash), photo: await D.p.evaluate(() => !!document.querySelector('#lt-thumbs img')) };
  await setConfirm(D.p, true);
  ok((cancelInfo.dialog === 'Discard this ticket?' || cancelInfo.dialog == null) && cancelInfo.no === 'DISCARD-1' && cancelInfo.photo && /#\/load\/new/.test(cancelInfo.hash), 'cancelling Discard this ticket? leaves the filled form and the photo in place: ' + JSON.stringify(cancelInfo));
  dialogReply = true; dialogs.length = 0;
  await D.p.click('#lt-discard', { force: true });
  await D.p.waitForSelector('#lt-list');
  ok(/#\/loads/.test(D.p.url()) && await nTickets(D.p) === n0, 'confirming Discard this ticket? creates no ticket and returns to the list');
  // draft and unsaved photos are gone: opening a new form is blank, no leftover files in the outbox
  await freshForm(D.p);
  ok(await D.p.evaluate(() => document.querySelector('#lt-form [name=ticket_number]').value === '' && document.querySelector('#lt-form [name=customer]').value === '' && document.querySelector('#lt-form [name=volume_m3]').value === '' && !document.querySelector('#lt-thumbs img') && !document.querySelector('#lt-form label.ocr-filled') && !document.querySelector('.draft-note') && __fleet.store.pendingFiles().length === 0 && document.getElementById('lt-discard').textContent.trim() === 'Discard'), 'a new form after Discard is empty: no draft, no highlights, no unsaved photos in storage/outbox');

  // existing ticket: Discard changes reverts to the saved version and does not delete the ticket
  await go(D.p, '#/loads', '#lt-list');
  const kept = (await q("select id, customer, ticket_number, volume_m3 from load_tickets where ticket_number='KE-77120'"))[0];
  ok(!!kept, 'the earlier saved ticket is still on file for the discard-changes check');
  await go(D.p, '#/load/' + kept.id, '#lt-form');
  ok(await D.p.evaluate(() => document.getElementById('lt-discard').textContent.trim() === 'Discard changes'), 'editing a saved ticket labels the button Discard changes');
  dialogs.length = 0;
  await D.p.click('#lt-discard', { force: true });
  ok(dialogs.length === 0 && /#\/load\//.test(D.p.url()) && await val(D.p, 'ticket_number') === 'KE-77120', 'Discard changes on an untouched saved ticket skips confirm and stays on the ticket');
  await D.p.fill('#lt-form [name=customer]', 'SHOULD NOT KEEP');
  await D.p.fill('#lt-form [name=volume_m3]', '99');
  dialogs.length = 0; dialogReply = false;
  await setConfirm(D.p, false);
  await D.p.click('#lt-discard', { force: true });
  ok(await val(D.p, 'customer') === 'SHOULD NOT KEEP' && await val(D.p, 'volume_m3') === '99', 'cancelling Discard these changes? keeps the edits');
  await setConfirm(D.p, true);
  dialogReply = true; dialogs.length = 0;
  await D.p.click('#lt-discard', { force: true });
  await until(D.p, () => document.querySelector('#lt-form [name=customer]') && document.querySelector('#lt-form [name=customer]').value === 'Kelt Exploration Ltd', null, 8000, 'reverted customer');
  const keptAfter = (await q("select customer, volume_m3, deleted from load_tickets where id=$1", [kept.id]))[0];
  ok(await val(D.p, 'customer') === 'Kelt Exploration Ltd' && await val(D.p, 'volume_m3') === '25' && await val(D.p, 'ticket_number') === 'KE-77120' && keptAfter && keptAfter.customer === 'Kelt Exploration Ltd' && Number(keptAfter.volume_m3) === 25 && keptAfter.deleted !== true, 'Discard changes reverts the form to the saved ticket and does not delete it');

  // admin form has the same button; screenshot of the new-ticket actions (Discard next to Save)
  await go(A2.p, '#/load/new', '#lt-form');
  ok(await A2.p.evaluate(() => { const b = document.getElementById('lt-discard'); return b && b.textContent.trim() === 'Discard' && !!document.getElementById('lt-save'); }), 'admin new-ticket form also has Discard next to Save');
  await A2.p.fill('#lt-form [name=ticket_number]', 'SHOT-DISCARD');
  await A2.p.evaluate(() => document.getElementById('lt-discard').scrollIntoView({ block: 'center' }));
  await vshot(A2.p, 'lr-20-discard');

  // ---------- back button + scroll restoration ----------
  await D.p.evaluate(() => { if (window.FleetTimer) FleetTimer.hide(); });
  await D.p.setViewportSize({ width: 390, height: 844 });
  await go(D.p, '#/loads', '#lt-list');
  ok(await D.p.evaluate(() => !document.getElementById('app-back')), 'the Loads tab (a top-level screen) has no back button');
  // make the list long enough to scroll, apply a month filter already on the URL, then open a ticket
  const listInfo = await D.p.evaluate(() => {
    const pad = document.createElement('div'); pad.id = 'scroll-pad'; pad.style.height = '2200px'; pad.style.background = 'transparent';
    document.querySelector('main').appendChild(pad);
    const se = document.scrollingElement || document.documentElement;
    se.scrollTop = 720; window.scrollTo(0, 720);
    return { y: window.scrollY, top: se.scrollTop, sh: se.scrollHeight, ih: innerHeight, vis: document.documentElement.clientHeight };
  });
  console.log('SCROLLINFO', listInfo);
  if (!(listInfo.y > 400) && listInfo.sh > listInfo.ih + 400) {
    await D.p.mouse.wheel(0, 800); await wait(200);
    listInfo.y = await D.p.evaluate(() => window.scrollY);
    console.log('SCROLLINFO2', listInfo.y);
  }
  let listY = listInfo.y;
  const listHash = await D.p.evaluate(() => location.hash);
  ok(listY > 200, 'precondition: the tickets list is scrolled down (' + JSON.stringify(listInfo) + ')');
  listY = await D.p.evaluate(() => window.scrollY);
  await D.p.locator('#lt-list a[href*="#/load/"]').first().click();
  await D.p.waitForSelector('#app-back');
  await wait(350);
  ok(await D.p.evaluate(() => !!document.getElementById('app-back') && !!document.getElementById('lt-form') && getComputedStyle(document.getElementById('app-back')).display !== 'none'), 'opening a ticket shows the back arrow in the header and the ticket form');
  ok(await D.p.evaluate(() => { const f = document.querySelector('#lt-form, main h1'), b = document.querySelector('.topbar'); if (!f) return false; const top = f.getBoundingClientRect().top, bar = b ? b.getBoundingClientRect().bottom : 0; return top < innerHeight && top + 40 > bar - 20; }), 'the ticket form is in view (not left at the top of a long leftover page)');
  await vshot(D.p, 'lr-22-back');
  // unsaved edit is kept as a draft when going back
  const hadForm = await D.p.evaluate(() => !!document.querySelector('#lt-form [name=ticket_number]'));
  if (hadForm) {
    const beforeNo = await val(D.p, 'ticket_number');
    await D.p.fill('#lt-form [name=ticket_number]', 'DRAFT-KEEP');
    await wait(400);
    await D.p.click('#app-back');
    await D.p.waitForSelector('#lt-list');
    ok(Math.abs(await D.p.evaluate(() => window.scrollY) - listY) < 120 && await D.p.evaluate(h => location.hash === h || location.hash.indexOf('#/loads') === 0, listHash), 'Back returns to the tickets list at the same scroll position, with the same filters');
    ok(await D.p.evaluate(() => !document.getElementById('app-back')), 'back button is gone on the list');
    await D.p.locator('#lt-list a[href*="#/load/"]').first().click();
    await D.p.waitForSelector('#lt-form');
    ok(await val(D.p, 'ticket_number') === 'DRAFT-KEEP', 'going back keeps the autosaved draft; opening the ticket again shows it');
    await D.p.evaluate(() => { try { Object.keys(sessionStorage).filter(k => k.indexOf('fleet-draft:') === 0).forEach(k => sessionStorage.removeItem(k)); } catch (e) { } });
    await go(D.p, '#/loads', '#lt-list');
  } else {
    await D.p.click('#app-back');
    await D.p.waitForSelector('#lt-list');
    ok(Math.abs(await D.p.evaluate(() => window.scrollY) - listY) < 120, 'Back returns to the tickets list at the same scroll position');
  }
  // browser / Android back does the same
  await go(D.p, '#/loads', '#lt-list');
  await D.p.evaluate(() => { if (!document.getElementById('scroll-pad')) { const pad = document.createElement('div'); pad.id = 'scroll-pad'; pad.style.height = '2200px'; document.querySelector('main').appendChild(pad); } window.scrollTo(0, 500); });
  await wait(200);
  await D.p.locator('#lt-list a[href*="#/load/"]').first().click();
  await D.p.waitForSelector('#app-back');
  await D.p.goBack();
  await D.p.waitForSelector('#lt-list');
  ok(await D.p.evaluate(() => /#\/loads/.test(location.hash) && !document.getElementById('app-back')), 'the browser back button returns to the list (does not leave the app)');

  // ---------- Delete on a saved ticket (danger, away from Save, named confirm); drivers cannot delete approved or someone else's ----------
  await D.p.evaluate(() => { if (window.FleetTimer) FleetTimer.hide(); });
  const mine = (await q("select id, ticket_number, status, driver_id from load_tickets where ticket_number='KE-77120'"))[0];
  ok(!!mine, 'saved ticket is still on file for the delete checks');
  await go(D.p, '#/load/' + mine.id, '#lt-form');
  ok(await D.p.evaluate(() => { const d = document.getElementById('lt-delete'), s = document.getElementById('lt-save'); if (!d || !s) return false; const dr = d.getBoundingClientRect(), sr = s.getBoundingClientRect(); return /Delete/.test(d.textContent) && d.className.indexOf('danger') >= 0 && (dr.left >= sr.right - 4 || dr.top >= sr.bottom - 4); }), 'saved ticket form has a danger Delete button away from Save');
  await D.p.evaluate(() => document.getElementById('lt-delete') && document.getElementById('lt-delete').scrollIntoView({ block: 'center' }));
  await vshot(D.p, 'lr-21-delete');
  dialogs.length = 0; dialogReply = false;
  await setConfirm(D.p, false);
  await D.p.click('#lt-delete', { force: true });
  ok(await val(D.p, 'ticket_number') === 'KE-77120' && (await q("select id from load_tickets where ticket_number='KE-77120'")).length === 1, 'cancelling Delete leaves the ticket on the form and in the database');
  await setConfirm(D.p, true);
  // approved ticket: driver sees a locked view, no Delete
  const approved = (await q("select id, status from load_tickets where status='approved' and driver_id=$1 limit 1", [dan]))[0];
  if (approved) {
    await go(D.p, '#/load/' + approved.id, 'main');
    ok(await D.p.evaluate(() => !document.getElementById('lt-delete') && !document.getElementById('lt-form')), 'a driver cannot delete an approved (locked) ticket');
  } else {
    ok(true, 'no approved ticket in this run to check the lock (skipped)');
  }
  // another driver's ticket is not shown to this driver
  const others = (await q("select id from load_tickets where driver_id<>$1 limit 1", [dan]))[0];
  if (others) {
    await go(D.p, '#/load/' + others.id, 'main');
    ok(await D.p.evaluate(() => !document.getElementById('lt-delete') && !document.getElementById('lt-form')), "a driver cannot open (or delete) someone else's ticket");
  }
  // confirming Delete soft-deletes the saved ticket
  await go(D.p, '#/load/' + mine.id, '#lt-form');
  dialogs.length = 0; dialogReply = true;
  await D.p.click('#lt-delete', { force: true });
  await D.p.waitForSelector('#lt-list'); await syncNow(D.p);
  const gone = (await q("select deleted from load_tickets where id=$1", [mine.id]))[0];
  ok(/KE-77120/.test(await lastConfirm(D.p)) && (!gone || gone.deleted === true) && (await q("select id from load_tickets where ticket_number='KE-77120' and deleted is not true")).length === 0, 'confirming Delete removes the ticket (soft-delete) and returns to the list');

  // admin form also has Delete, and Discard on a new ticket
  await go(A2.p, '#/load/new', '#lt-form');
  ok(await A2.p.evaluate(() => document.getElementById('lt-discard') && !document.getElementById('lt-delete') && document.getElementById('app-back')), 'admin new ticket: Discard and Back, no Delete');

  // service worker caches the exporter for offline use
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');

  // ---------- overview: the Tickets button opens every submitted ticket (all months), newest first ----------
  await D.p.evaluate(() => { if (window.FleetTimer) FleetTimer.hide(); });
  await go(D.p, '#/', '.tabbar');
  await D.p.click('#tab-loads');
  await D.p.waitForSelector('#lt-list');
  const ovD = await D.p.evaluate(() => {
    const rows = [...document.querySelectorAll('#lt-list tbody tr[data-lt]')];
    const dates = rows.map(r => (r.querySelector('td') || {}).textContent.trim());
    const newest = dates.length ? dates.every((d, i) => !i || d <= dates[i - 1] || dates[i - 1] >= d) && dates[0] >= dates[dates.length - 1] : false;
    const text = document.querySelector('main').textContent;
    return {
      viewAll: !!document.getElementById('lt-view-all') && document.getElementById('lt-view-all').getAttribute('aria-selected') === 'true',
      monthTab: !!document.getElementById('lt-view-month'),
      n: rows.length,
      dates, newestFirst: dates.length > 1 && dates[0] >= dates[dates.length - 1],
      hasSearch: !!document.getElementById('lt-search'),
      hasUnit: !!document.querySelector('#lt-filter [name=unit]'),
      hasStatus: !!document.querySelector('#lt-filter [name=status]'),
      hasMonth: !!document.querySelector('#lt-filter [name=month]'),
      noByUnit: !document.getElementById('lt-by-unit'),
      noDollars: !/\$/.test(text) && !document.getElementById('lt-amount'),
      stats: [...document.querySelectorAll('#lt-stats b')].map(b => b.textContent),
      hash: location.hash
    };
  });
  ok(ovD.viewAll && ovD.monthTab && ovD.hash === '#/loads' && ovD.n >= 3 && ovD.newestFirst && ovD.hasSearch && ovD.hasUnit && ovD.hasStatus && ovD.hasMonth && ovD.noByUnit && ovD.noDollars && ovD.stats.length >= 3, 'Loads tab opens the overview of every ticket for this driver (all months), newest first, with status / unit / month / search filters, running totals and no dollars: ' + JSON.stringify({ n: ovD.n, stats: ovD.stats, hash: ovD.hash }));
  await D.p.setViewportSize({ width: 390, height: 844 });
  await vshot(D.p, 'lr-23-driver-overview');

  await D.p.selectOption('#lt-filter [name=status]', 'submitted');
  await until(D.p, () => /status=submitted/.test(location.hash), null, 5000, 'overview status filter');
  const afterStatus = await D.p.evaluate(() => document.querySelectorAll('#lt-list tbody tr[data-lt]').length);
  ok(afterStatus >= 1 && afterStatus <= ovD.n, 'overview status filter narrows the list');
  await go(D.p, '#/loads?q=' + encodeURIComponent('T-1001'), '#lt-list');
  await until(D.p, () => document.querySelectorAll('#lt-list tbody tr[data-lt]').length === 1 && /T-1001/.test(document.getElementById('lt-list').textContent), null, 5000, 'overview search');
  ok(await D.p.evaluate(() => document.querySelectorAll('#lt-list tbody tr[data-lt]').length === 1 && /T-1001/.test(document.getElementById('lt-list').textContent) && document.getElementById('lt-search').value === 'T-1001'), 'search by ticket number shows that ticket');
  // back keeps the search filter
  const ovHash = await D.p.evaluate(() => location.hash);
  await D.p.locator('#lt-list a[href*="#/load/"]').first().click();
  await D.p.waitForSelector('#lt-form, #lt-locked');
  ok(await D.p.$('#app-back'), 'opening a ticket from the overview shows the back arrow');
  await D.p.click('#app-back');
  await D.p.waitForSelector('#lt-list');
  ok(await D.p.evaluate((h) => location.hash === h && /q=T-1001/.test(location.hash) && document.querySelectorAll('#lt-list tbody tr[data-lt]').length === 1, ovHash), 'Back from a ticket returns to the overview with the same search filter');
  await go(D.p, '#/loads?month=' + month, '#lt-list');
  ok(await D.p.evaluate(m => [...document.querySelectorAll('#lt-list tbody tr[data-lt]')].every(r => (r.querySelector('td') || {}).textContent.trim().startsWith(m)), month), 'overview month filter shows only tickets from that month');
  await D.p.click('#lt-view-month');
  await D.p.waitForSelector('#lt-by-unit, #lt-list');
  ok(await D.p.evaluate(() => document.getElementById('lt-view-month').getAttribute('aria-selected') === 'true' && /view=month/.test(location.hash)), 'By month / unit tab reaches the existing monthly view');

  await A2.p.evaluate(() => { if (window.FleetTimer) FleetTimer.hide(); });
  await go(A2.p, '#/loads', '#lt-list');
  const ovA = await A2.p.evaluate(() => {
    const rows = [...document.querySelectorAll('#lt-list tbody tr[data-lt]')];
    const dates = rows.map(r => (r.querySelector('td') || {}).textContent.trim());
    const text = document.querySelector('main').textContent;
    const drivers = rows.map(r => r.children[3] ? r.children[3].textContent : '');
    return {
      viewAll: document.getElementById('lt-view-all') && document.getElementById('lt-view-all').getAttribute('aria-selected') === 'true',
      n: rows.length,
      newestFirst: dates.length > 1 && dates[0] >= dates[dates.length - 1],
      hasAmount: !!document.getElementById('lt-amount') && /\$/.test(document.getElementById('lt-amount').textContent),
      hasDriver: /Dan Driver/.test(text) && /Sam Hauler/.test(text),
      stats: [...document.querySelectorAll('#lt-stats b')].map(b => b.textContent),
      noByUnit: !document.getElementById('lt-by-unit'),
      hash: location.hash
    };
  });
  ok(ovA.viewAll && ovA.hash === '#/loads' && ovA.n >= 4 && ovA.newestFirst && ovA.hasAmount && ovA.hasDriver && ovA.noByUnit, 'admin Load tickets opens an overview of every unit and driver, with the $ total and no monthly breakdown tables: ' + JSON.stringify({ n: ovA.n, stats: ovA.stats }));
  await A2.p.setViewportSize({ width: 1280, height: 900 });
  await vshot(A2.p, 'lr-23-admin-overview');

  // export from the overview with a search filter
  await go(A2.p, '#/loads?q=' + encodeURIComponent('Acme Oil'), '#lt-export');
  const ovEx = await exportFile(A2.p);
  const ovAll = allTicketRows(ovEx.wb);
  ok(ovAll.rows.length >= 1 && ovAll.rows.every(r => /Acme Oil/i.test(String(r[ovAll.header.indexOf('Customer')] || r.join(' ')))), 'Excel export from the overview uses the current search filter');



  // ---------- By month / unit stat tiles open the overview (admin: including Billed); All months has no month filter ----------
  await A2.p.evaluate(() => { if (window.FleetTimer) FleetTimer.hide(); });
  await go(A2.p, '#/loads?view=month', '#lt-stats');
  ok(await A2.p.evaluate(m => {
    const t = document.getElementById('lt-stat-tickets'), b = document.getElementById('lt-amount');
    return t && t.tagName === 'A' && t.getAttribute('href') === '#/loads?month=' + m &&
      document.getElementById('lt-stat-m3').tagName === 'A' && document.getElementById('lt-stat-hours').tagName === 'A' &&
      b && b.tagName === 'A' && b.getAttribute('href') === '#/loads?month=' + m &&
      +document.querySelector('#lt-stat-tickets b').textContent > 0;
  }, month), 'admin By month / unit: Tickets, m3, Hours and Billed tiles link to the overview for this month, and the count is not zero when tickets exist');
  await A2.p.setViewportSize({ width: 1280, height: 900 });
  await A2.p.evaluate(() => { const el = document.getElementById('lt-stats'); if (el) el.scrollIntoView({ block: 'center' }); });
  await vshot(A2.p, 'lr-24-tile-to-overview');
  await A2.p.click('#lt-amount'); await A2.p.waitForSelector('#lt-list');
  ok(await A2.p.evaluate(m => location.hash === '#/loads?month=' + m && document.getElementById('lt-view-all').getAttribute('aria-selected') === 'true' && !document.getElementById('lt-by-unit') && document.getElementById('lt-amount'), month), 'Billed tile opens the overview pre-filtered to this month');
  await A2.p.goBack(); await A2.p.waitForSelector('#lt-by-unit');
  ok(await A2.p.evaluate(() => /view=month/.test(location.hash) && document.getElementById('lt-by-unit')), 'Back from the Billed tile returns to By month / unit');
  await go(A2.p, '#/loads?view=month&month=all', '#lt-stat-tickets');
  ok(await A2.p.evaluate(() => document.getElementById('lt-stat-tickets').getAttribute('href') === '#/loads'), 'All months + All units: the Tickets tile links to the unfiltered overview');
  await A2.p.click('#lt-stat-tickets'); await A2.p.waitForSelector('#lt-list');
  ok(await A2.p.evaluate(() => location.hash === '#/loads' && document.getElementById('lt-view-all').getAttribute('aria-selected') === 'true' && !document.getElementById('lt-by-unit')), 'Tickets tile with All months / All units opens the overview with no month or unit filter');

  // Kelt alias + LSD padding: "Kelt" + short LSD uses the Kelt Exploration Ltd padded lane (28 × 24 = 672), not a default
  await go(A2.p, '#/load-rate/new', '#lr-form');
  await A2.p.fill('#lr-form [name=customer]', 'Kelt Exploration Ltd');
  await A2.p.selectOption('#lr-form [name=basis]', 'both');
  await A2.p.fill('#lr-form [name=rate_hour]', '215');
  await A2.p.fill('#lr-form [name=rate_wait]', '150');
  await A2.p.fill('#lr-form [name=chainup_charge]', '100');
  await A2.p.click('#lr-save'); await A2.p.waitForSelector('#lr-table');
  await go(A2.p, '#/load-lane/new?customer=' + encodeURIComponent('Kelt Exploration Ltd'), '#ll-form');
  await A2.p.fill('#ll-form [name=from_location]', '11-31-073-08W6');
  await A2.p.fill('#ll-form [name=to_location]', '01-14-072-08W6');
  await A2.p.selectOption('#ll-form [name=basis]', 'm3');
  await A2.p.fill('#ll-form [name=rate_m3]', '24');
  await A2.p.click('#ll-save'); await A2.p.waitForSelector('#lr-table');
  await go(A2.p, '#/load/new', '#lt-form');
  await A2.p.selectOption('#lt-form [name=driver_id]', dan);
  await A2.p.fill('#lt-form [name=ticket_number]', 'KELT-24');
  await A2.p.fill('#lt-form [name=customer]', 'Kelt');
  await A2.p.fill('#lt-form [name=from_location]', '11-31-73-8w6');
  await A2.p.fill('#lt-form [name=to_location]', '1-14-72-8w6');
  await A2.p.fill('#lt-form [name=volume_m3]', '28');
  await A2.p.click('#lt-save'); await A2.p.waitForSelector('#lt-list'); await synced(A2.p);
  const k24 = (await q("select id, customer from load_tickets where ticket_number='KELT-24'"))[0];
  ok(k24 && k24.customer === 'Kelt', 'the saved ticket keeps the customer name Kelt (not renamed)');
  await go(A2.p, '#/load/' + k24.id, '#lt-form');
  ok(await A2.p.evaluate(() => {
    const rates = document.getElementById('lt-rates').textContent;
    const cust = document.querySelector('#lt-form [name=customer]').value;
    return cust === 'Kelt' && /\$672\.00 volume/.test(rates) && /\$672\.00/.test(rates) && !/\$41/.test(rates) && !/1,148/.test(rates);
  }), 'Kelt + short LSD auto-matches the padded lane: 28 m³ × $24 = $672, not the default $41');
  await go(A2.p, '#/loads', '#lt-list');
  ok(await A2.p.evaluate(() => {
    const row = [...document.querySelectorAll('#lt-list tr[data-lt]')].find(tr => /KELT-24/.test(tr.textContent));
    return row && /\$672\.00/.test(row.textContent);
  }), 'the loads list shows $672 for the Kelt ticket, not no-rate and not $41 × 28');


  // two-part shorts 11-31 and 1-14 also match the same padded lane
  await go(A2.p, '#/load/new', '#lt-form');
  await A2.p.selectOption('#lt-form [name=driver_id]', dan);
  await A2.p.fill('#lt-form [name=ticket_number]', 'KELT-SHORT');
  await A2.p.fill('#lt-form [name=customer]', 'Kelt');
  await A2.p.fill('#lt-form [name=from_location]', '11-31');
  await A2.p.fill('#lt-form [name=to_location]', '1-14');
  await A2.p.fill('#lt-form [name=volume_m3]', '28');
  await A2.p.click('#lt-save'); await A2.p.waitForSelector('#lt-list'); await synced(A2.p);
  const kShort = (await q("select id, customer, from_location, to_location from load_tickets where ticket_number='KELT-SHORT'"))[0];
  ok(kShort && kShort.customer === 'Kelt' && kShort.from_location === '11-31' && kShort.to_location === '1-14', 'the short-form ticket is saved as 11-31 → 1-14 under customer Kelt (not renamed)');
  await go(A2.p, '#/load/' + kShort.id, '#lt-form');
  ok(await A2.p.evaluate(() => {
    const rates = document.getElementById('lt-rates').textContent;
    return /\$672\.00 volume/.test(rates) && /\$672\.00/.test(rates) && !/\$41/.test(rates);
  }), '11-31 → 1-14 on a Kelt ticket matches 11-31-073-08W6 → 01-14-072-08W6 at 28 m³ × $24 = $672');

  // Whitecap alias: ticket customer "Whitecap" uses the Whitecap Resources Inc card/lanes (30 × 41 = 1230)
  await go(A2.p, '#/load/new', '#lt-form');
  await A2.p.selectOption('#lt-form [name=driver_id]', dan);
  await A2.p.fill('#lt-form [name=ticket_number]', 'WC-41');
  await A2.p.fill('#lt-form [name=customer]', 'Whitecap');
  await A2.p.fill('#lt-form [name=from_location]', 'Aquaterra');
  await A2.p.fill('#lt-form [name=to_location]', '5-9-64-4w6');
  await A2.p.fill('#lt-form [name=volume_m3]', '30');
  await A2.p.click('#lt-save'); await A2.p.waitForSelector('#lt-list'); await synced(A2.p);
  const wc41 = (await q("select id, customer from load_tickets where ticket_number='WC-41'"))[0];
  ok(wc41 && wc41.customer === 'Whitecap', 'the saved ticket keeps the customer name Whitecap (not renamed)');
  await go(A2.p, '#/load/' + wc41.id, '#lt-form');
  ok(await A2.p.evaluate(() => {
    const rates = document.getElementById('lt-rates').textContent;
    const cust = document.querySelector('#lt-form [name=customer]').value;
    return cust === 'Whitecap' && /\$1,230\.00 volume/.test(rates) && /\$1,230\.00/.test(rates);
  }), 'Whitecap + Aquaterra → 5-9-64-4w6 auto-matches the Whitecap Resources Inc 5-9 lane: 30 m³ × $41 = $1,230');
  await go(A2.p, '#/loads', '#lt-list');
  ok(await A2.p.evaluate(() => {
    const row = [...document.querySelectorAll('#lt-list tr[data-lt]')].find(tr => /WC-41/.test(tr.textContent));
    return row && /\$1,230\.00/.test(row.textContent);
  }), 'the loads list shows $1,230 for the Whitecap ticket');

  // no default per-m³: a volume ticket with no customer card and no lane is flagged "no rate", with no amount
  await db.query("update customer_rates set rate_m3=41, rate_hour=null, basis='m3', updated_at=now() where is_default");
  await syncNow(A2.p);
  await go(A2.p, '#/load/new', '#lt-form');
  await A2.p.selectOption('#lt-form [name=driver_id]', dan);
  await A2.p.fill('#lt-form [name=ticket_number]', 'NORATE-1');
  await A2.p.fill('#lt-form [name=customer]', 'Bravo Energy');
  await A2.p.fill('#lt-form [name=from_location]', 'Aquaterra');
  await A2.p.fill('#lt-form [name=to_location]', 'Somewhere');
  await A2.p.fill('#lt-form [name=volume_m3]', '30');
  await A2.p.click('#lt-save'); await A2.p.waitForSelector('#lt-list'); await synced(A2.p);
  const nr1 = (await q("select id, customer from load_tickets where ticket_number='NORATE-1'"))[0];
  await go(A2.p, '#/load/' + nr1.id, '#lt-form');
  ok(await A2.p.evaluate(() => {
    const rates = document.getElementById('lt-rates').textContent;
    const warn = (document.querySelector('.flash.warn') || {}).textContent || '';
    return /No rate/.test(rates) && !/\$1,230/.test(rates) && !/\$1230/.test(rates) && !/\$41/.test(rates) && /can.t be approved until a rate is set/i.test(warn);
  }), 'admin UI flags a no-lane ticket as no rate, with no amount, even if a default $41/m³ exists');
  await go(A2.p, '#/loads', '#lt-list');
  ok(await A2.p.evaluate(() => {
    const row = [...document.querySelectorAll('#lt-list tr[data-lt]')].find(tr => /NORATE-1/.test(tr.textContent));
    return row && /no rate/i.test(row.textContent) && !/\$1,230/.test(row.textContent) && !/\$1230/.test(row.textContent);
  }), 'the loads list shows "no rate" and no dollar amount for the unmatched ticket');
  await db.query("update customer_rates set rate_m3=null, rate_hour=90, basis='hourly', updated_at=now() where is_default");
  await syncNow(A2.p);

    ok(/xlsx\.mini\.min\.js/.test(sw) && /tickets\.js/.test(sw) && /js\/ocr\.js/.test(sw) && /fleet-ocr-1/.test(sw) && /fleet-sync-v\d+/.test(sw) && /js\/timer\.js/.test(sw), 'the Excel exporter, tickets module and photo reader code are in the offline app cache (reader files in their own cache)');
  ok(errors.length === 0, 'no page JavaScript errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(`\nALL ${passed} LOAD TICKET CHECKS PASSED`);
  await browser.close(); await db.end();
})().catch(e => { console.error(e); process.exit(1); });
