// Unit tests for the admin-only Nordic invoice builder and billing report.
// Run: NODE_PATH=/workspace/sync-tools/node_modules node tests/nordic-export.js
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const FleetNordic = require(path.join(__dirname, '..', 'js/nordic-export.js'));

let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };

ok(FleetNordic.fileName('2026-10') === '2026-10 ContractorInvoice_AnarchyLogisticsLtd_.xlsx', 'invoice file name matches Nordic\'s monthly format');
ok(FleetNordic.billingFor('2026-10') === '(OCTOBER)' && FleetNordic.invoiceDate('2026-10') === '2026-11-01', 'billing-for and invoice date are the first of the following month');
ok(FleetNordic.invoiceDate('2026-12') === '2027-01-01', 'December invoice date rolls to January');
ok(FleetNordic.nordicCustomer('Kelt Exploration Ltd.') === 'Kelt' && FleetNordic.nordicCustomer('Whitecap Resources Inc') === 'Whitecap', 'customer names alias to the Nordic short names');
ok(FleetNordic.nordicCustomer('New Customer LLC') === 'New Customer LLC', 'unknown customers are left unchanged');

const m3 = FleetNordic.linesFromTicket({ date: '2026-10-01', customer: 'Kelt', ticket: 149268, driver: 'Kyle', volume_m3: 28, rate_m3: 24, wait_hours: 0.5, rate_wait: 150, chain_ups: 1, chainup_charge: 100 });
ok(m3.length === 4 && m3[0].customer === 'Kelt' && m3[0].units === 28 && m3[0].rate === 24
  && m3[1].customer === 'Wait Time' && m3[1].units === 0.5 && m3[1].rate === 150
  && m3[2].customer === 'Chain Up' && m3[2].units === 1 && m3[2].rate === 100
  && m3[3].customer === 'Fuel Surcharge' && m3[3].units === 28 * 24 + 0.5 * 150 && m3[3].rate == null,
  'linesFromTicket: volume line, wait, chain-up, then FSC with a blank rate (base = line + wait)');

const both = FleetNordic.linesFromTicket({ date: '2026-10-02', customer: 'Arc', ticket: 1, driver: 'Bryce', basis: 'both', volume_m3: 10, rate_m3: 20, hours: 2, rate_hour: 150 });
ok(both.length === 3 && both[0].units === 10 && both[0].rate === 20 && both[1].units === 2 && both[1].rate === 150 && both[2].customer === 'Fuel Surcharge' && both[2].units === 10 * 20 + 2 * 150,
  'linesFromTicket: basis "both" emits a volume row and an hourly row, then one FSC');

const hourly = FleetNordic.linesFromTicket({ date: '2026-10-03', customer: 'CNRL', ticket: 2, driver: 'Chad', hours: 8, rate_hour: 175 });
ok(hourly.length === 2 && hourly[0].units === 8 && hourly[0].rate === 175 && hourly[1].units === 8 * 175,
  'linesFromTicket: hourly-only ticket');

const tickets = [
  { status: 'approved', ticket_date: '2026-10-05', ticket_number: '100', customer: 'Kelt Exploration Ltd.', volume_m3: 20, hours: null, wait_hours: 0, chain_ups: 0, unit_id: 'u1', driver_id: 'd1', driver_name: 'Kyle Swift' },
  { status: 'submitted', ticket_date: '2026-10-05', ticket_number: '101', customer: 'Kelt', volume_m3: 20, unit_id: 'u1', driver_id: 'd1' },
  { status: 'approved', ticket_date: '2026-09-01', ticket_number: '99', customer: 'Kelt', volume_m3: 20, unit_id: 'u1', driver_id: 'd1' }
];
const rates = { basis: 'm3', rate_m3: 24, rate_hour: null, rate_wait: 150, chainup_charge: 100 };
const input = FleetNordic.ticketsToInput(tickets, {
  month: '2026-10', invoice_start: 122,
  unitNumber: id => ({ u1: 'C850', u2: 'C851' }[id] || id),
  driverName: (id, snap) => snap || 'Kyle',
  ratesFor: () => rates,
  idleUnits: ['C850', 'C851']
});
ok(input.billing_for === '(OCTOBER)' && input.invoice_date === '2026-11-01' && input.sheets.length === 2, 'ticketsToInput builds a sheet per truck, including idle trucks');
ok(input.sheets[0].name === 'C850' && input.sheets[0].invoice_no === 122 && input.sheets[0].rows.some(r => r.customer === 'Kelt' && r.ticket === 100), 'only approved October tickets are billed; invoice starts at 122');
ok(input.sheets[1].name === 'C851' && input.sheets[1].invoice_no === 0 && input.sheets[1].rows.length === 0, 'idle trucks keep invoice number 0 and an empty body');
ok(input.next_invoice_no === 123, 'next invoice number advances only for billed truck tabs');
ok(!input.sheets[0].rows.some(r => String(r.ticket) === '101'), 'submitted (not approved) tickets are excluded');

(async () => {
  const sample = JSON.parse(fs.readFileSync('/workspace/nordic-export/sample/2026-10_input.json', 'utf8'));
  const sum = FleetNordic.summarizeSheets(sample);
  ok(sum.tickets === 216 && sum.subject === 214186.8 && sum.lines === 209536.8 && sum.wait === 4650 && sum.chain === 300, 'Oct 2026 sample summarizes to the submitted reference totals');
  ok(sum.byTruck[0].label === 'C850' && sum.byTruck[0].value === 107895, 'C850 subject-to-brokerage is $107,895.00');

  const html = FleetNordic.reportHtml(FleetNordic.reportModel({ month: '2026-10', summary: sum, logo: '' }));
  ok(/October 2026 billing report/.test(html) && /\$189,227\.76/.test(html) && /Pending/.test(html) && /\$214,186\.80/.test(html), 'billing report HTML includes October KPIs and pending net paid');
  ok(/Kyle/.test(html) && /C850/.test(html) && /Kelt/.test(html), 'report includes by-truck, by-driver and customer charts');

  const outDir = '/tmp/nordic-work';
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'test-oct.xlsx');
  const buf = await FleetNordic.buildWorkbook(ExcelJS, fs.readFileSync('/workspace/nordic-export/templates/2026-10 ContractorInvoice_AnarchyLogisticsLtd_.xlsx'), sample);
  fs.writeFileSync(outPath, Buffer.from(buf));
  const py = spawnSync('python3', ['-c', `
from openpyxl import load_workbook
from datetime import datetime, date
a = load_workbook('/workspace/nordic-export/templates/2026-10 ContractorInvoice_AnarchyLogisticsLtd_.xlsx', data_only=False)
b = load_workbook(${JSON.stringify(outPath)}, data_only=False)
def norm(v):
    if v is None: return None
    if isinstance(v, datetime): return ('d', v.date().isoformat())
    if isinstance(v, date): return ('d', v.isoformat())
    if isinstance(v, str) and v.startswith('='): return ('f', v)
    return ('v', v)
assert a.sheetnames == b.sheetnames, a.sheetnames
n = 0
for name in a.sheetnames:
    wa, wb = a[name], b[name]
    max_r = max(wa.max_row or 1, wb.max_row or 1)
    max_c = max(wa.max_column or 1, wb.max_column or 1)
    for r in range(1, max_r+1):
        for c in range(1, max_c+1):
            if norm(wa.cell(r,c).value) != norm(wb.cell(r,c).value):
                n += 1
print(n)
`], { encoding: 'utf8' });
  if (py.status !== 0) throw new Error('diff script failed: ' + (py.stderr || py.stdout));
  const diffs = String(py.stdout).trim();
  ok(diffs === '0', 'generated Oct 2026 workbook has 0 value/formula cell diffs vs the real submitted invoice (got ' + diffs + ')');

  const live = FleetNordic.ticketsToInput([
    { status: 'approved', ticket_date: '2026-12-01', ticket_number: '149268', customer: 'Kelt', volume_m3: 28, wait_hours: 0.5, chain_ups: 1, unit_id: 'u1', driver_id: 'd1', driver_name: 'Dan Driver' }
  ], { month: '2026-12', invoice_start: 122, unitNumber: () => 'C850', driverName: () => 'Dan', ratesFor: () => ({ basis: 'm3', rate_m3: 24, rate_wait: 150, chainup_charge: 100 }), idleUnits: ['C850', 'C851'] });
  const liveBuf = await FleetNordic.buildWorkbook(ExcelJS, fs.readFileSync(path.join(__dirname, '..', 'templates/Nordic_ContractorInvoice_TEMPLATE.xlsx')), live);
  fs.writeFileSync(path.join(outDir, 'test-live.xlsx'), Buffer.from(liveBuf));
  const liveWb = new ExcelJS.Workbook();
  await liveWb.xlsx.load(liveBuf);
  ok(liveWb.getWorksheet('C850') && liveWb.getWorksheet('C850').getCell('G3').value === 122 && liveWb.getWorksheet('C851').getCell('G3').value === 0, 'in-app skeleton template builds a billed C850 tab and an idle C851 tab');

  console.log('\n' + passed + ' nordic-export tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
