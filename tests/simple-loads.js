// Simple Loads tables, billing-report tiles, and admin Excel/CSV columns.
// Example data only. Numbers come from FleetNordic.priceTicket.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const X = require(path.join(__dirname, '..', 'js', 'vendor', 'xlsx.mini.min.js'));
const FleetNordic = require(path.join(__dirname, '..', 'js', 'nordic-export.js'));

let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const r2 = n => Math.round((+n || 0) * 100) / 100;
const near = (a, b) => Math.abs((+a || 0) - (+b || 0)) < 0.005;

const rates = {
  t1: { id: 't1', source: 'approved', basis: 'm3', rate_m3: 24, rate_wait: 150, chainup_charge: 100, fsc_type: 'percent', fsc_value: 10 },
  t2: { id: 't2', source: 'approved', basis: 'hourly', rate_hour: 175, rate_wait: 150, chainup_charge: 100, fsc_type: 'percent', fsc_value: 12 }
};
const tickets = [
  { id: 't1', ticket_date: '2026-12-02', ticket_number: 'EX-1', driver_id: 'd1', driver_name: 'Casey Driver', unit_id: 'u1', customer: 'Example Oil', volume_m3: 20, hours: 3, wait_hours: 1, chain_ups: 2, status: 'approved' },
  { id: 't2', ticket_date: '2026-12-04', ticket_number: 'EX-2', driver_id: 'd2', driver_name: 'Riley Hauler', unit_id: 'u2', customer: 'Example Oil', volume_m3: 0, hours: 4, wait_hours: 0.5, chain_ups: 0, status: 'approved' }
];

function loadApi(isAdmin) {
  const store = {
    load_tickets: tickets,
    load_ticket_rates: Object.keys(rates).map(k => rates[k]),
    units: [{ id: 'u1', unit_number: 'EX-03', type: 'truck' }, { id: 'u2', unit_number: 'EX-04', type: 'truck' }],
    profiles: [{ id: 'd1', full_name: 'Casey Driver' }, { id: 'd2', full_name: 'Riley Hauler' }]
  };
  const ctx = {
    window: { FleetNordic }, FleetNordic, console, Uint8Array, Uint32Array, Math, Date, String, Number, Array, Object, Error,
    parseInt, parseFloat, isNaN, JSON,
    document: { addEventListener() {}, body: {}, documentElement: { getAttribute: () => 'dark' } }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'tickets.js'), 'utf8'), ctx);
  const C = {
    esc: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    icon: () => '',
    S: {
      get: (table, id) => (store[table] || []).filter(r => r.id === id)[0] || null,
      list: table => store[table] || [],
      outbox: {}, pendingFiles: () => []
    },
    user: { id: isAdmin ? 'admin' : 'd1', name: isAdmin ? 'Example Admin' : 'Casey Driver' },
    adminView: () => !!isAdmin, isAdmin: () => !!isAdmin,
    today: () => '2026-12-10', pad: n => String(n).padStart(2, '0'),
    fmtDT: () => '10 December 2026, 9:00 p.m.',
    driverName: (id, snap) => snap || ({ d1: 'Casey Driver', d2: 'Riley Hauler' }[id] || ''),
    unitNo: id => ({ u1: 'EX-03', u2: 'EX-04' }[id] || ''),
    DB: { settings: { company_name: 'Anarchy Logistics Ltd' }, units: store.units },
    acts: {}, forms: {}, pages: {}, go() {}, on() {}, toast() {}, download() {},
    parseHash: () => ({ q: { month: '2026-12', year: '2026', view: 'month' } }), fmtDate: s => s,
    csv: (rows, cols) => [cols.map(c => c[0]).join(',')].concat(rows.map(t => cols.map(c => c[1](t)).join(','))).join('\n')
  };
  return ctx.window.FleetTickets(C);
}

const a1 = FleetNordic.priceTicket(tickets[0], rates.t1);
const a2 = FleetNordic.priceTicket(tickets[1], rates.t2);
ok(near(a1.vol + a1.hr + a1.wait, 20 * 24 + 150), 'ticket EX-1 billed is line-haul + wait');
ok(near(a1.total, a1.vol + a1.hr + a1.wait + a1.chain + a1.other + a1.fsc), 'ticket EX-1 total folds chain-ups, other and FSC');

const admin = loadApi(true);
const priced1 = admin.amounts(tickets[0]);
ok(near(priced1.total, a1.total) && near(priced1.fsc, a1.fsc), 'Loads amounts() uses the same per-ticket pricing as the billing report');

const wb = admin.buildWorkbook(X, tickets, { month: '2026-12', year: '2026' });
const month = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null });
ok(month[0].join('|') === 'Date|Ticket #|Unit|Driver|Customer|Hours|m³|Billed|FSC|Total', 'admin month sheet uses the simple ticket columns');
ok(!month[0].includes('Wait hours') && !month[0].includes('Chain-ups') && !month[0].includes('Rate $/m³'), 'admin month sheet drops wait, chain-up and rate columns');
const row1 = month.filter(r => r[1] === 'EX-1')[0];
ok(near(row1[7], r2(a1.vol + a1.hr + a1.wait)) && near(row1[8], a1.fsc) && near(row1[9], a1.total), 'admin month sheet billed / FSC / total match priceTicket');
const totals = month.filter(r => r[0] === 'Month totals')[0];
ok(near(totals[7], r2((a1.vol + a1.hr + a1.wait) + (a2.vol + a2.hr + a2.wait))) && near(totals[9], r2(a1.total + a2.total)), 'month totals equal the sum of the ticket rows');

const summary = X.utils.sheet_to_json(wb.Sheets.Summary, { header: 1, raw: true, defval: null });
const unitHead = summary.filter(r => r[0] === 'By unit (truck)')[0];
ok(unitHead && unitHead.slice(1).join('|') === 'Tickets|Hours|m³|Billed|FSC|Total', 'Summary By unit uses the simple columns');
const drvHead = summary.filter(r => r[0] === 'By driver')[0];
ok(drvHead && drvHead.slice(1).join('|') === 'Tickets|Hours|m³|Billed|FSC|Total', 'Summary By driver uses the simple columns');
ok(!summary.some(r => (r || []).includes('Wait hours') || (r || []).includes('Chain-ups') || (r || []).includes('Volume $')), 'Summary drops wait, chain-up and split dollar columns');

const driver = loadApi(false);
const dwb = driver.buildWorkbook(X, tickets.filter(t => t.driver_id === 'd1'), { month: '2026-12', year: '2026' });
const dHead = X.utils.sheet_to_json(dwb.Sheets[dwb.SheetNames[0]], { header: 1, raw: true, defval: null })[0];
ok(!dHead.includes('FSC') && !dHead.includes('Billed') && dHead.includes('My pay'), 'driver Excel still has no FSC or client billed amounts');

const bill = FleetNordic.billingFromTickets(tickets, {
  month: '2026-12', year: '2026', brokerage_pct: 0.16,
  unitNumber: id => ({ u1: 'EX-03', u2: 'EX-04' }[id] || id),
  driverName: (id, snap) => snap,
  ratesFor: t => rates[t.id],
  customerOf: t => t.customer
});
ok(near(bill.gross, r2((a1.vol + a1.hr + a1.wait) + (a2.vol + a2.hr + a2.wait))), 'billing report Billed is line-haul + wait from the same pricing');
ok(near(bill.fsc, r2(a1.fsc + a2.fsc)), 'billing report FSC is counted once from the same pricing');
const html = FleetNordic.reportHtml(FleetNordic.attachFsc(FleetNordic.reportModel({ month: '2026-12', summary: bill, logo: '' }), {}, '2026-12', bill));
ok(/>Billed</.test(html) && />FSC</.test(html) && />Brokerage 16%</.test(html) && />GST</.test(html) && />Total due</.test(html), 'billing report keeps the plain tiles');
ok(!/>Invoices</.test(html) && !/>Payment</.test(html) && !/>FSC as typed</.test(html), 'billing report drops empty dash tiles');

console.log('\n' + passed + ' simple-loads tests passed');
