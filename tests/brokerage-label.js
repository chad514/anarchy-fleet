// The billing report brokerage tile names the rate used for its amount. Example data only.
const path = require('path'), assert = require('assert');
const N = require(path.join(__dirname, '..', 'js', 'nordic-export.js'));
const { setup, sample } = require('./export-filters');

function tile(model) {
  const html = N.reportHtml(model);
  const i = html.search(/<div class="k-lab[^"]*">Brokerage/);
  assert(i >= 0, 'brokerage tile exists');
  const j = html.indexOf('<div class="k-lab">GST</div>', i);
  assert(j > i, 'GST tile follows brokerage');
  return html.slice(i, j);
}
const history = months => ({ months, detailMonths: months.map(m => m.month), customers: [] });
const hm = (month, rate, amount) => ({
  month, label: month, detail: true, lines: amount || 1000, wait: 0, chain: 0,
  subject: amount || 1000, brokerage: Math.round((amount || 1000) * rate * 100) / 100,
  brokerageRate: rate, brokerageRates: [rate], due: 1000, gst: 0, tickets: 1
});
const d = sample();
const july = Object.assign({}, d.tickets[0], { id: 'july', ticket_date: '2026-07-02' });
d.tickets = [july];
const data = Object.assign({}, d);
const e = setup(data, true);
e.tables.nordic_invoices.push({
  id: 'inv109', invoice_no: 109, work_month: '2026-07', unit_id: 'u1',
  gross_lines: 1000, wait_amount: 0, chain_ups: 0, subject_to_brokerage: 1000,
  brokerage_rate: '0.3000', brokerage_amount: 300, total_due_submitted: 735
});

function check(name, model, expectedLabel, expectedSub) {
  const t = tile(model);
  const labels = [...t.matchAll(/<div class="k-lab[^"]*">([^<]*)<\/div>/g)].map(x => x[1]);
  assert(labels.length && labels.every(l => l === expectedLabel), name + ': ' + t);
  if (expectedSub) assert(t.includes('<div class="k-sub">' + expectedSub + '</div>') || t.includes('k-sub fsc-only">' + expectedSub), name + ': ' + t);
  else assert(!t.includes('effective'), name + ': ' + t);
  console.log('PASS:', name, '-', expectedLabel, expectedSub || '');
}

for (const filters of [false, true]) {
  const q = { month: '2026-07', year: '2026' };
  if (filters) q.unit = 'u1';
  e.select(q);
  const ctx = e.api.nordicCtx();
  assert.strictEqual(ctx.brokerage_pct, 0.3);
  const sum = N.billingFromTickets(ctx.reportTickets, ctx);
  const model = filters ? N.filteredReportModel(ctx, '') : N.attachFsc(N.reportModel({ month: ctx.month, summary: sum, history: ctx.history }), ctx, ctx.month, sum);
  assert.strictEqual(model.kpis.brokerage, 300);
  check(filters ? 'filtered July uses 30%' : 'July invoice uses 30%', model, 'Brokerage 30%');
}

function live(month, rate, fsc) {
  const list = [Object.assign({}, july, { ticket_date: month + '-02' })];
  return N.billingFromTickets(list, {
    month, year: month.slice(0, 4), brokerage_pct: rate,
    ratesFor: () => ({ src: 'approved', basis: 'hourly', rate_hour: 200, rate_wait: 150, chainup_charge: 100, fsc_type: fsc ? 'percent' : 'none', fsc_value: fsc || 0 })
  });
}
const dec = live('2026-12', 0.3);
check('live month uses 30%', N.reportModel({ month: '2026-12', summary: dec }), 'Brokerage 30%');

const decFsc = live('2026-12', 0.3, 10);
const fscModel = N.filteredReportModel({
  month: '2026-12', year: '2026', brokerage_pct: 0.3, filters: { label: 'Example' },
  tickets: [Object.assign({}, july, { ticket_date: '2026-12-02' })],
  ratesFor: () => ({ src: 'approved', basis: 'hourly', rate_hour: 200, fsc_type: 'percent', fsc_value: 10 })
}, '');
assert.strictEqual(fscModel.kpis.brokerage, 300);
assert.strictEqual(fscModel.fsc.brokerageIncl, 330);
check('FSC included and excluded use 30%', fscModel, 'Brokerage 30%');

check('default live 16%', N.reportModel({ month: '2026-12', summary: live('2026-12', undefined) }), 'Brokerage 16%');
check('historical 30%', N.reportModel({ month: '2026-07', summary: {}, history: history([hm('2026-07', .3)]) }), 'Brokerage 30%');
check('historical zero', N.reportModel({ month: '2026-07', summary: {}, history: history([hm('2026-07', 0)]) }), 'Brokerage 0%');

const mixed = N.allMonthsModel({ month: 'all', year: '2026', tickets: [], history: history([hm('2026-07', .3), hm('2026-08', .16)]) }, '');
check('mixed historical months', mixed, 'Brokerage', '23% effective (16%, 30%)');

const same = N.allMonthsModel({ month: 'all', year: '2026', tickets: [], history: history([hm('2026-07', .3), hm('2026-08', .3)]) }, '');
check('same rate across months', same, 'Brokerage 30%');

const zero = live('2026-12', 0);
const z = N.filteredReportModel({
  month: '2026-12', year: '2026', brokerage_pct: 0, filters: { label: 'Example' },
  tickets: [Object.assign({}, july, { ticket_date: '2026-12-02' })],
  ratesFor: () => ({ src: 'approved', basis: 'hourly', rate_hour: 200, fsc_type: 'none' })
}, '');
assert.strictEqual(zero.brokerage, 0);
delete z.fsc;
check('filtered zero rate', z, 'Brokerage 0%');

const mixedFsc = N.attachFsc(mixed, {}, 'all', { amount: 200, byCustomer: [] });
assert(tile(mixedFsc).includes('23% effective (16%, 30%)'));
assert(tile(mixedFsc).includes('>Brokerage</div>'));
console.log('PASS: mixed months with FSC');
