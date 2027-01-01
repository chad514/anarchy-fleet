// Billing report + Nordic invoice share Loads ticket pricing. FSC is counted once.
// Example data only. Does not read the live database.
const path = require('path');
const FleetNordic = require(path.join(__dirname, '..', 'js/nordic-export.js'));

let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const r2 = n => Math.round((+n || 0) * 100) / 100;
const near = (a, b) => Math.abs((+a || 0) - (+b || 0)) < 0.005;

const rates = {
  kelt: { basis: 'm3', rate_m3: 24, rate_wait: 150, chainup_charge: 100, fsc_type: 'percent', fsc_value: 18 },
  whitecap: { basis: 'm3', rate_m3: 41, rate_wait: 150, chainup_charge: 100, fsc_type: 'percent', fsc_value: 8 },
  nordic: { basis: 'hourly', rate_hour: 175, rate_wait: 150, chainup_charge: 100, fsc_type: 'percent', fsc_value: 12 },
  arc: { basis: 'hourly', rate_hour: 197.12, rate_wait: 150, chainup_charge: 100, fsc_type: 'none', fsc_value: null }
};

function ticket(o) {
  return Object.assign({ status: 'approved', unit_id: 'u1', driver_id: 'd1', driver_name: 'Casey Driver', wait_hours: 0, chain_ups: 0 }, o);
}

// Dec-like sample: saved FSC on each ticket. Ticket 156978 is billed to Nordic and has no client rate card;
// its FSC lives on the ticket's saved rates.
const tickets = [
  ticket({ ticket_date: '2026-12-02', ticket_number: '156901', customer: 'Kelt', volume_m3: 28, wait_hours: 1, chain_ups: 2, _r: rates.kelt }),
  ticket({ ticket_date: '2026-12-04', ticket_number: '156938', customer: 'Whitecap', volume_m3: 30, wait_hours: 0.5, chain_ups: 2, _r: rates.whitecap }),
  ticket({ ticket_date: '2026-12-08', ticket_number: '156978', customer: 'Nordic', hours: 6.5, wait_hours: 0.5, _r: rates.nordic }),
  ticket({ ticket_date: '2026-12-11', ticket_number: '156990', customer: 'Arc', hours: 7.5, _r: rates.arc, unit_id: 'u2' }),
  ticket({ ticket_date: '2026-11-30', ticket_number: '156800', customer: 'Kelt', volume_m3: 40, _r: rates.kelt }),
  ticket({ ticket_date: '2027-01-03', ticket_number: '157001', customer: 'Kelt', volume_m3: 22, _r: rates.kelt }),
  ticket({ status: 'submitted', ticket_date: '2026-12-12', ticket_number: '156991', customer: 'Kelt', volume_m3: 20, _r: rates.kelt })
];

const opts = {
  month: '2026-12',
  year: '2026',
  brokerage_pct: 0.16,
  unitNumber: id => ({ u1: 'C850', u2: 'C856' }[id] || id),
  driverName: (id, snap) => snap,
  ratesFor: t => t._r,
  customerOf: t => t.customer
};

function loadsAmount(list) {
  return r2(list.reduce((n, t) => n + FleetNordic.priceTicket(t, t._r).total, 0));
}
function loadsChain(list) {
  return r2(list.reduce((n, t) => n + FleetNordic.priceTicket(t, t._r).chain, 0));
}

const dec = tickets.filter(t => t.status === 'approved' && String(t.ticket_date).slice(0, 7) === '2026-12');
const bill = FleetNordic.billingFromTickets(tickets, opts);
const loads = loadsAmount(dec);
const chain = loadsChain(dec);

ok(bill.tickets === 4, 'December report counts the four approved December tickets');
ok(near(bill.gross, r2(bill.lines + bill.wait)), 'Gross billed is lines + wait');
ok(near(bill.gross + bill.fsc, r2(loads - chain)), 'Dec-like sample: report gross + FSC = Loads amount minus chain-ups (' + bill.gross + ' + ' + bill.fsc + ' = ' + loads + ' - ' + chain + ')');
ok(near(bill.gross + bill.fsc, r2(loads - chain)) && !near(bill.gross, r2(loads - chain)), 'FSC is not already inside Gross billed');
ok(!near(bill.gross + bill.fsc + bill.fsc, r2(loads - chain)), 'adding FSC twice would not match the Loads amount');

const t978 = tickets.filter(t => t.ticket_number === '156978')[0];
const a978 = FleetNordic.priceTicket(t978, t978._r);
ok(near(a978.fsc, r2((6.5 * 175 + 0.5 * 150) * 0.12)), 'ticket 156978 keeps its saved FSC even with no client rate card ($' + a978.fsc + ')');
ok(bill.fscByCustomer.some(c => c.customer === 'Nordic' && near(c.fsc, a978.fsc)), 'FSC-by-client includes Nordic ticket 156978');
ok(near(bill.fscByCustomer.reduce((n, c) => n + c.fsc, 0), bill.fsc), 'FSC-by-client totals equal report FSC');

const off = FleetNordic.billingKpis(bill, 0.16);
ok(near(off.brokerage, r2((bill.gross + bill.other) * 0.16)), 'FSC off: brokerage is 16% of lines + wait + other');
ok(near(off.gst, r2((bill.gross + bill.other - off.brokerage + bill.chain) * 0.05)), 'GST is 5% of (amount after brokerage + chain-ups)');
ok(near(off.totalDue, r2(bill.gross + bill.other - off.brokerage + bill.chain + off.gst)), 'FSC off invoice total due follows brokerage, chain-ups and GST');

const model = FleetNordic.attachFsc(FleetNordic.reportModel({ month: '2026-12', summary: bill, logo: '' }), {}, '2026-12', bill);
ok(near(model.kpis.gross, bill.gross), 'report Gross billed excludes FSC');
ok(near(model.fsc.amount, bill.fsc), 'FSC tile is the ticket FSC once');
ok(near(model.fsc.brokerageIncl, r2((bill.gross + bill.other + bill.fsc) * 0.16)), 'FSC on: brokerage is 16% of lines + wait + other + FSC');
ok(near(model.fsc.dueIncl, off.dueOn), 'FSC on invoice total due adds FSC once');
ok(near(model.kpis.gross + model.fsc.amount, r2(loads - chain)), 'turning FSC on does not add FSC into Gross billed');

const htmlOff = FleetNordic.reportHtml(model);
ok(/>Billed</.test(htmlOff) && /Line-haul \+ wait/.test(htmlOff), 'billed tile uses the plain line-haul + wait label');
ok(/>Brokerage 16%</.test(htmlOff) && />GST</.test(htmlOff) && />Total due</.test(htmlOff), 'report keeps Brokerage 16%, GST and Total due');
ok(/>FSC</.test(htmlOff) && />Tickets</.test(htmlOff) && />Hours</.test(htmlOff) && />m³</.test(htmlOff), 'report keeps FSC, Tickets, Hours and m³');
const kpiLabs = [...htmlOff.matchAll(/class="k-lab">([^<]+)/g)].map(m => m[1].replace(/<sup>.*$/, '').trim());
ok(!kpiLabs.includes('Gross billed (lines + wait)') && !kpiLabs.includes('Chain-ups + GST') && !kpiLabs.includes('Invoice total due') && !kpiLabs.includes('Brokerage withheld'), 'old long tile labels are gone');
ok(!kpiLabs.includes('Invoices') && !kpiLabs.includes('Payment') && !kpiLabs.includes('FSC as typed') && !kpiLabs.includes('Nordic deductions'), 'empty dash tiles stay off the December sample report');
ok(/FSC: off/.test(htmlOff), 'report starts with FSC off');

const input = FleetNordic.ticketsToInput(tickets, Object.assign({ invoice_start: 122, idleUnits: ['C850', 'C856'] }, opts));
const invFsc = [];
input.sheets.forEach(sh => (sh.rows || []).forEach(row => {
  if (row.customer === 'Fuel Surcharge' && row.rate) invFsc.push(r2(row.units * row.rate));
}));
ok(near(invFsc.reduce((n, v) => n + v, 0), bill.fsc), 'Nordic invoice FSC dollars match the shared ticket pricing');
const inv978 = input.sheets.reduce((rows, sh) => rows.concat(sh.rows || []), []).filter(r => String(r.ticket) === '156978');
ok(inv978.some(r => r.customer === 'Fuel Surcharge' && r.rate === 0.12), 'invoice export uses ticket 156978 saved FSC %, not a missing rate card');

const jan = FleetNordic.billingFromTickets(tickets, Object.assign({}, opts, { month: '2027-01', year: '2027' }));
ok(jan.tickets === 1 && jan.gross > 0, 'January 2027 filter keeps only that month');
const nov = FleetNordic.billingFromTickets(tickets, Object.assign({}, opts, { month: '2026-11' }));
ok(nov.tickets === 1, 'November filter does not include December tickets');
const yearAll = FleetNordic.billingFromTickets(tickets, Object.assign({}, opts, { month: 'all', year: '2026' }));
ok(yearAll.tickets === 5, 'All months of 2026 includes November and December, not January 2027');

// Acceptance math for the December 2026 live figures (formula only; no live database).
const live = FleetNordic.billingKpis({ lines: 201710.22, wait: 0, chain: 400, other: 0, fsc: 38238.23 }, 0.16);
ok(near(live.gross, 201710.22), 'Dec 2026 FSC off gross is $201,710.22');
ok(near(live.brokerage, 32273.64), 'Dec 2026 FSC off brokerage is $32,273.64');
ok(near(live.totalDue, 178328.41), 'Dec 2026 FSC off invoice total due is $178,328.41');
ok(near(live.fsc, 38238.23), 'Dec 2026 FSC is $38,238.23');
ok(near(live.brokerageOn, 38391.75), 'Dec 2026 FSC on brokerage is $38,391.75');
ok(near(live.dueOn, 212054.54), 'Dec 2026 FSC on invoice total due is $212,054.54');
ok(near(live.gross + live.fsc, 239948.45), 'lines + wait + FSC is the Loads billed amount without chain-ups');

console.log('\n' + passed + ' billing-fsc tests passed');
