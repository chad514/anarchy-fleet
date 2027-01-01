// Admin Loads filters apply to Excel, CSV, the billing report and the Nordic invoice.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const root = path.join(__dirname, '..');

function sample() {
  const r = (hour, fsc) => ({ src: 'approved', basis: 'hourly', rate_hour: hour, rate_wait: 150, chainup_charge: 100, fsc_type: 'percent', fsc_value: fsc, other_charges: [] });
  const base = { status: 'approved', hours: 5, wait_hours: 0, chain_ups: 0, _r: r(200, 10) };
  const t = o => Object.assign({}, base, o);
  return {
    units: [
      { id: 'u1', unit_number: '01/C850', type: 'truck', status: 'active' },
      { id: 'u2', unit_number: '07/C900', type: 'truck', status: 'active' },
      { id: 'tr', unit_number: 'T-01', type: 'trailer', status: 'active' },
      { id: 'lease', unit_number: 'C855', type: 'truck', status: 'active', report_separately: true, owner_id: 'op' }
    ],
    tickets: [
      t({ id: '1', ticket_number: '101', ticket_date: '2026-12-01', unit_id: 'u1', trailer_id: 'tr', driver_id: 'd1', driver_name: 'Ann', customer: 'Kelt' }),
      t({ id: '2', ticket_number: '102', ticket_date: '2026-12-02', unit_id: 'u1', driver_id: 'd2', driver_name: 'Ben', customer: 'Arc', chain_ups: 1 }),
      t({ id: '3', ticket_number: '103', ticket_date: '2026-12-03', unit_id: 'u2', driver_id: 'd2', driver_name: 'Ben', customer: 'Kelt' }),
      t({ id: '4', ticket_number: '104', ticket_date: '2026-12-04', unit_id: 'u2', driver_id: 'd1', driver_name: 'Ann', customer: 'Kelt', status: 'submitted' }),
      t({ id: '5', ticket_number: '105', ticket_date: '2026-12-05', unit_id: 'lease', driver_id: 'op', driver_name: 'Lee', customer: 'Kelt' }),
      t({ id: '6', ticket_number: '106', ticket_date: '2026-11-05', unit_id: 'u1', driver_id: 'd1', driver_name: 'Ann', customer: 'Kelt' }),
      t({ id: '7', ticket_number: '107', ticket_date: '2027-01-05', unit_id: 'u1', driver_id: 'd1', driver_name: 'Ann', customer: 'Kelt' })
    ]
  };
}

function setup(data, isAdmin) {
  const N = require(path.join(root, 'js/nordic-export.js'));
  const X = require(path.join(root, 'js/vendor/xlsx.mini.min.js'));
  const captured = { downloads: [], toasts: [], reports: 0, invoices: 0 };
  const profiles = [{ id: 'op', lease_operator: true, full_name: 'Lee' }];
  const tables = {
    load_tickets: data.tickets,
    load_ticket_rates: data.tickets.map(t => Object.assign({ id: t.id, source: t._r.src }, t._r)),
    units: data.units, profiles: profiles,
    // Whole-month history must not leak into a filtered report.
    nordic_invoices: [],
    load_ticket_import: []
  };
  const S = {
    get: (tb, id) => (tables[tb] || []).find(x => x.id === id) || null,
    list: tb => tables[tb] || [], outbox: {}, pendingFiles: () => []
  };
  const names = {}; data.tickets.forEach(t => { if (t.driver_id) names[t.driver_id] = t.driver_name; });
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  let hash = { path: '/loads', q: {} };
  const wrapped = Object.assign({}, N, {
    runInvoiceExport(ctx) { captured.invoices++; captured.ctx = ctx; return Promise.resolve(); },
    runReportExport(ctx) { captured.reports++; captured.ctx = ctx; return N.runReportExport(ctx); }
  });
  const C = {
    esc, icon: () => '', S, user: { id: 'd1', name: 'Ann' },
    adminView: () => !!isAdmin, isAdmin: () => !!isAdmin,
    today: () => '2027-01-01', pad: n => String(n).padStart(2, '0'),
    fmtDT: () => '1 January 2027', fmtDate: s => s,
    driverName: (id, snap) => names[id] || snap || '',
    unitNo: id => (data.units.find(u => u.id === id) || {}).unit_number || '',
    DB: { settings: { company_name: 'Anarchy Logistics Ltd' }, units: data.units },
    acts: {}, forms: {}, pages: {}, go(h) { captured.go = h; }, on() {},
    toast: m => captured.toasts.push(m), download: (n, b, type) => captured.downloads.push({ n, b, type }),
    csv: (list, cols) => list.map(t => cols.map(c => c[1](t))),
    parseHash: () => hash
  };
  const ctx = {
    window: { FleetNordic: wrapped }, FleetNordic: wrapped, console, Uint8Array, Uint32Array, Math, Date, String, Number, Array, Object, Error, Set, Promise,
    parseInt, parseFloat, isNaN, JSON, document: { addEventListener() {}, body: {}, documentElement: { getAttribute() { return null; } } }
  };
  vm.createContext(ctx);
  const src = fs.readFileSync(path.join(root, 'js/tickets.js'), 'utf8');
  vm.runInContext(src.replace('return { leaseSummary: leaseSummary,', 'return { nordicCtx: nordicCtx, splitTickets: splitTickets, leaseSummary: leaseSummary,'), ctx);
  const api = ctx.window.FleetTickets(C);
  const env = { N, X, C, api, captured, tables };
  env.select = q => { hash = { path: '/loads', q: Object.assign({ view: 'month', year: '2026', month: '2026-12' }, q) }; captured.downloads = []; captured.toasts = []; return api.readFilter(hash.q); };
  return env;
}

const ids = list => Array.from(list, t => t.id).sort().join(',');
const r2 = n => Math.round((n + 1e-9) * 100) / 100;

async function check(env, name, q, extra) {
  const { api, N, C, captured } = env;
  const f = env.select(q);
  const shown = Array.from(api.applyFilter(f));
  const main = Array.from(api.splitTickets(shown, f).main);
  const ctx = api.nordicCtx();
  const approved = t => t.status === 'approved' && !t.deleted;
  const opts = {
    month: ctx.month, year: ctx.year, brokerage_pct: ctx.brokerage_pct, invoice_start: 126,
    unitNumber: ctx.unitNumber, driverName: ctx.driverName, ratesFor: ctx.ratesFor,
    amountsFor: ctx.amountsFor, monthOf: ctx.monthOf, customerOf: ctx.customerOf, idleUnits: ctx.idleUnits
  };
  const input = N.ticketsToInput(ctx.tickets, opts);
  const report = ctx.filters ? N.filteredReportModel(ctx, '') : N.reportModel({ month: ctx.month, summary: N.billingFromTickets(ctx.reportTickets, opts), history: ctx.history });
  const excel = api.buildWorkbook(env.X, shown, f);
  const summary = env.X.utils.sheet_to_json(excel.Sheets.Summary, { header: 1 });
  const excelRows = [];
  excel.SheetNames.filter(n => n !== 'Summary').forEach(n => {
    const rows = env.X.utils.sheet_to_json(excel.Sheets[n], { header: 1 });
    const h = rows[0] || [], ti = h.indexOf('Ticket #');
    rows.slice(1).forEach(rw => { if (rw && rw[0] && rw[0] !== 'Month totals' && rw[ti] != null && rw[ti] !== '') excelRows.push(String(rw[ti])); });
  });
  const nordicTickets = new Set();
  let nordicAmount = 0;
  input.sheets.forEach(s => s.rows.forEach(row => { nordicTickets.add(String(row.ticket)); nordicAmount += (+row.units || 0) * (+row.rate || 0); }));
  const screenAmount = r2(api.sum(main).amt);
  if (ctx.filters) {
    assert.strictEqual(ids(ctx.reportTickets), ids(main), name + ': report uses screen tickets');
    const company = new Set(Array.from(api.splitTickets(env.tables.load_tickets).main, t => t.id));
    assert.strictEqual(ids(ctx.tickets), ids(shown.filter(t => company.has(t.id))), name + ': Nordic uses screen company tickets');
    assert.deepStrictEqual(Array.from(nordicTickets).sort(), shown.filter(t => company.has(t.id) && approved(t)).map(t => String(t.ticket_number)).sort(), name + ': Nordic ticket numbers');
    assert.strictEqual(report.kpis.tickets, main.filter(approved).length, name + ': report count');
  }
  assert.deepStrictEqual(excelRows.slice().sort(), shown.map(t => String(t.ticket_number)).sort(), name + ': Excel ticket numbers');
  const totalRow = summary.find(rw => rw && rw[0] === 'Total');
  assert.strictEqual(r2(+totalRow[totalRow.length - 1]), screenAmount, name + ': Excel total');
  const html = N.reportHtml(report);
  if (ctx.filters) {
    assert(html.includes(ctx.filters.label.replace(/"/g, '&quot;')), name + ': report names filters');
    assert(!html.includes('Payment timeline'), name + ': no whole-month payments');
  }
  C.acts['lt-csv']();
  return {
    name, screen: shown.length, screenAmount, excel: excelRows.length,
    csv: captured.downloads.length ? captured.downloads[0].b.length : 0,
    reportTickets: report.kpis.tickets, reportAmount: r2(report.kpis.gross + report.kpis.chain + (report.kpis.other || 0) + (report.fsc ? report.fsc.amount : 0)),
    nordicSheets: input.sheets.map(s => s.name).join(','), nordicTickets: nordicTickets.size, nordicAmount: r2(nordicAmount),
    title: report.title, report, input, ctx
  };
}

module.exports = { setup, sample, check };

if (require.main === module) (async () => {
  const env = setup(sample(), true);
  const cases = [
    ['unit', { unit: 'u1' }, ['1', '2']],
    ['trailer', { unit: 'tr' }, ['1']],
    ['driver', { driver: 'd2' }, ['2', '3']],
    ['customer', { customer: 'Arc' }, ['2']],
    ['status approved', { status: 'approved' }, ['1', '2', '3']],
    ['status submitted', { status: 'submitted' }, ['4']],
    ['search', { q: '103' }, ['3']],
    ['combined filters', { unit: 'u1', customer: 'Kelt', driver: 'd1' }, ['1']],
    ['separate unit', { unit: 'lease' }, ['5']],
    ['lease view', { rv: 'op' }, ['5']],
    ['all months', { month: 'all', customer: 'Arc' }, ['2']],
    ['no match', { q: '<none>' }, []]
  ];
  for (const [name, q, expected] of cases) {
    env.select(q);
    const ctx = env.api.nordicCtx();
    assert.strictEqual(ids(ctx.reportTickets), expected.join(','), name);
    const model = env.N.filteredReportModel(ctx, '');
    const html = env.N.reportHtml(model);
    assert(!html.includes('<none>'), 'filter text is escaped');
    if (name === 'separate unit' || name === 'lease view') assert.strictEqual(ctx.tickets.length, 0, name + ': lease units stay off Nordic invoice');
    if (!['no match'].includes(name)) await check(env, name, q);
    else assert.strictEqual(model.kpis.tickets, 0);
  }
  env.select({});
  const all = env.api.nordicCtx();
  assert(!all.filters, 'period-only export stays unfiltered');
  assert.strictEqual(env.N.billingFromTickets(all.reportTickets, { month: '2026-12', amountsFor: all.amountsFor }).tickets, 3);
  env.select({ rv: 'all' });
  env.C.forms['lt-filter']({}, { view: 'month', year: '2026', month: '2026-12', unit: 'u1' });
  assert(env.captured.go.includes('rv=all'), 'changing filters keeps the report view');

  const driver = setup(sample(), false);
  driver.select({ unit: 'u1' });
  driver.C.acts['lt-nordic-export'](); driver.C.acts['lt-nordic-report'](); driver.C.acts['lt-csv']();
  assert.strictEqual(driver.captured.reports + driver.captured.invoices, 0, 'drivers cannot open admin exports');
  assert.strictEqual(driver.captured.downloads.length, 0);
  console.log('export-filters tests passed');
})().catch(e => { console.error(e); process.exit(1); });
