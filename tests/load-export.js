// Unit tests + sample file for the monthly, editable driver load-ticket Excel export.
// NODE_PATH=/workspace/sync-tools/node_modules node tests/load-export.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const X = require(path.join(__dirname, '..', 'js', 'vendor', 'xlsx.mini.min.js'));

const SHOTS = process.env.SHOTS || '/workspace/fleet-app-sync-screens';
const SAMPLE = path.join(SHOTS, 'sample-driver-load-export.xlsx');
const BLANK = 5;
let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };

function loadApi(isAdmin) {
  const ctx = {
    window: {}, console, Uint8Array, Uint32Array, Math, Date, String, Number, Array, Object, Error,
    parseInt, parseFloat, isNaN, JSON,
    document: { addEventListener() {}, body: {} }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'tickets.js'), 'utf8'), ctx);
  const units = { u3: '03', u4: '04', t2: 'T-02' };
  const C = {
    esc: s => s, icon: () => '', S: { get: () => null, list: () => [], outbox: {}, pendingFiles: () => [] },
    user: { id: 'd1', name: 'Dan Driver' },
    adminView: () => !!isAdmin, isAdmin: () => !!isAdmin,
    today: () => '2026-12-02', pad: n => String(n).padStart(2, '0'),
    fmtDT: () => '2 December 2026, 9:00 p.m.',
    driverName: (id, snap) => snap || 'Dan Driver',
    unitNo: id => units[id] || '',
    DB: { settings: { company_name: 'Anarchy Logistics Ltd' } },
    acts: {}, forms: {}, pages: {}, go() {}, on() {}, toast() {}, download() {},
    parseHash: () => ({ q: {} }), fmtDate: s => s
  };
  return ctx.window.FleetTickets(C);
}

const tickets = [
  { id: 'a1', ticket_date: '2026-12-01', ticket_number: 'T-1201', driver_id: 'd1', driver_name: 'Dan Driver', unit_id: 'u3', trailer_id: 't2', axles: 7, customer: 'Acme Oil', po_afe: 'AFE-77', from_location: '12-34-056-07W5', to_location: 'Nisku terminal', product: 'Produced water', volume_m3: 30.5, hours: 4.5, wait_hours: 0.5, chain_ups: 1, status: 'submitted', notes: '', photo_paths: [] },
  { id: 'a2', ticket_date: '2026-12-02', ticket_number: 'T-1202', driver_id: 'd1', unit_id: 'u3', trailer_id: 't2', axles: 7, customer: 'Acme Oil', po_afe: 'AFE-77', from_location: '12-34-056-07W5', to_location: 'Nisku terminal', product: 'Produced water', volume_m3: 28, hours: 3.75, wait_hours: 1, chain_ups: 0, status: 'submitted', notes: '', photo_paths: [] },
  { id: 'a3', ticket_date: '2026-12-15', ticket_number: 'T-1215', driver_id: 'd1', unit_id: 'u4', trailer_id: 't2', axles: 8, customer: 'Bravo Energy', po_afe: '', from_location: '04-11-049-09W5', to_location: 'Secure Drayton Valley', product: 'Fresh water', volume_m3: 25, hours: 3.75, wait_hours: 0, chain_ups: 0, status: 'submitted', notes: '', photo_paths: [] },
  { id: 'b1', ticket_date: '2026-11-15', ticket_number: 'T-0950', driver_id: 'd1', unit_id: 'u4', trailer_id: 't2', axles: 7, customer: 'Bravo Energy', po_afe: '', from_location: '09-14-047-11W5', to_location: 'Nisku terminal', product: 'Condensate', volume_m3: 16, hours: 2, wait_hours: 0, chain_ups: 2, status: 'submitted', notes: '', photo_paths: [] },
  { id: 'b2', ticket_date: '2026-11-28', ticket_number: 'T-0928', driver_id: 'd1', unit_id: 'u3', trailer_id: 't2', axles: 7, customer: 'Acme Oil', po_afe: 'AFE-77', from_location: '12-34-056-07W5', to_location: 'Nisku terminal', product: 'Produced water', volume_m3: 22, hours: 3, wait_hours: 0.75, chain_ups: 0, status: 'submitted', notes: '', photo_paths: [] }
];

const api = loadApi(false);
ok(api.monthSheetName('2026-12') === 'Dec 2026' && api.monthSheetName('2026-11') === 'Nov 2026', 'month sheet names are short English month + year');
ok(api.EXPORT_BLANK_ROWS === BLANK, 'export still adds five blank rows per month');

const buf = Buffer.from(api.writeWorkbook(X, api.buildWorkbook(X, tickets, { month: 'all' })));
fs.mkdirSync(SHOTS, { recursive: true });
fs.writeFileSync(SAMPLE, buf);
ok(fs.existsSync(SAMPLE) && buf.length > 1000, 'wrote sample driver export to ' + SAMPLE);

const read = X.read(buf, { cellDates: true, cellNF: true });
ok(read.SheetNames.join() === 'Dec 2026,Nov 2026,Summary', 'workbook opens on newest month, then earlier months, then Summary');

const headerOf = name => X.utils.sheet_to_json(read.Sheets[name], { header: 1, raw: true, defval: null })[0];
const rowsOf = name => X.utils.sheet_to_json(read.Sheets[name], { header: 1, raw: true, defval: null });
const decH = headerOf('Dec 2026');
const novH = headerOf('Nov 2026');
const dec = rowsOf('Dec 2026');
const nov = rowsOf('Nov 2026');
const sum = rowsOf('Summary');
const idx = h => decH.indexOf(h);

ok(decH.indexOf('Volume (m³)') >= 0 && decH[idx('Volume (m³)') + 1] === 'm³ rate' && decH[idx('Hours') + 1] === 'Rate' && decH[idx('Wait hours') + 1] === 'Wait rate' && decH[idx('Chain-ups') + 1] === 'Chain-up rate', 'm³ rate, Rate, Wait rate and Chain-up rate sit immediately after their quantity columns');
ok(decH.includes('Total') && decH.includes('My %') && decH.includes('My pay') && !decH.includes('Wait total') && !decH.includes('Ticket total') && decH.filter(h => h === 'Total').length === 1 && decH.indexOf('Total') === decH.indexOf('Chain-up rate') + 1 && decH.indexOf('My pay') === decH.indexOf('Total') + 2, 'one Total column at the end of the hours block, then My % and My pay');
ok(!decH.includes('My notes') && !novH.includes('My notes'), 'My notes column is gone');
ok(!decH.some(h => /\$|Billing|Rate source|Rate \//.test(String(h))) && !decH.includes('Total $') && !decH.includes('Rate $/m³'), 'driver month sheets have no company rate or dollar columns');
ok(!sum.some(r => (r || []).some(c => /\$/.test(String(c || '')) || /Rate \$|Total \$|Volume \$/.test(String(c || '')))), 'Summary has no company $ labels');

const decData = dec.slice(1).filter(r => r[1]);
const novData = nov.slice(1).filter(r => r[1]);
ok(decData.length === 3 && decData.map(r => r[1]).join() === 'T-1201,T-1202,T-1215', 'December tickets are sorted by date, oldest first');
ok(novData.length === 2 && novData[0][1] === 'T-0950' && novData[1][1] === 'T-0928', 'November tickets are sorted by date, oldest first');
ok(dec.some(r => r[0] === 'Month totals') && nov.some(r => r[0] === 'Month totals'), 'each month has a Month totals row');
ok(dec.length === 1 + 3 + BLANK + 1 && nov.length === 1 + 2 + BLANK + 1, 'each month has five blank rows after the tickets, then a totals row');
ok(!!read.Sheets['Dec 2026']['!autofilter'] && read.Sheets['Dec 2026']['!autofilter'].ref === 'A1:AD9', 'autofilter covers tickets and blank rows, not the totals row');
ok(sum.some(r => r[0] === 'Dec 2026' && r[1] === 3) && sum.some(r => r[0] === 'Nov 2026' && r[1] === 2) && sum.some(r => r[0] === 'Total' && r[1] === 5), 'Summary lists load counts per month and a grand total');
ok(sum.some(r => (r || []).includes('Est. total')) && sum.some(r => (r || []).includes('Est. my pay')), 'Summary has estimated pay columns');
ok(String(sum[0][0]).indexOf('Default rate') >= 0 && String(sum[0][2]).indexOf('Default %') >= 0 && String(sum[0][4]).indexOf('Default m³ rate') >= 0 && String(sum[0][6]).indexOf('Default chain-up rate') >= 0, 'Summary has default hourly, m³, chain-up and % input cells at the top');

// openpyxl: formulas, no protection, freeze, no pre-filled company $, then fill 2 example rows
const py = execFileSync('python3', ['-c', `
import zipfile, openpyxl, sys
from openpyxl.comments import Comment
path = ${JSON.stringify(SAMPLE)}
raw = open(path, 'rb').read()
assert b'sheetProtection' not in raw and b'workbookProtection' not in raw and b'fileSharing' not in raw and b'readOnlyRecommended' not in raw, 'protection flags present in xml'
assert b'#NUM!' not in raw, 'error values leaked into the workbook'
z = zipfile.ZipFile(path)
assert z.testzip() is None
# formulas live in uncompressed sheet xml
s1 = z.read('xl/worksheets/sheet1.xml').decode()
assert '<f>' in s1 and 'Summary!$B$1' in s1 and 'Summary!$F$1' in s1 and 'Summary!$H$1' in s1 and 'SUM(T2:T9)' in s1 and 'SUM(V2:V9)' in s1 and 'SUM(R2:R9)' not in s1
assert 'Summary!$B$1' in s1 and 'Summary!$D$1' in s1
s3 = z.read('xl/worksheets/sheet3.xml').decode()
assert "'Dec 2026'!T10" in s3.replace('&apos;', "'") or "&apos;Dec 2026&apos;!T10" in s3
assert "'Dec 2026'!V10" in s3.replace('&apos;', "'") or "&apos;Dec 2026&apos;!V10" in s3
assert 'SUM(G11:G12)' in s3 and 'SUM(H11:H12)' in s3
wb = openpyxl.load_workbook(path)
assert wb.security is None or (not getattr(wb.security, 'lockStructure', False) and not getattr(wb.security, 'workbookPassword', None))
assert wb.sheetnames == ['Dec 2026', 'Nov 2026', 'Summary']
for name in wb.sheetnames:
    ws = wb[name]
    assert ws.protection.sheet is False, name + ' is protected'
    if name != 'Summary':
        assert ws.freeze_panes == 'A2', name + ' freeze is ' + str(ws.freeze_panes)
        headers = [c.value for c in ws[1]]
        assert 'My notes' not in headers
        assert headers[headers.index('Volume (m³)') + 1] == 'm³ rate'
        assert headers[headers.index('Hours') + 1] == 'Rate'
        assert headers[headers.index('Wait hours') + 1] == 'Wait rate'
        assert headers[headers.index('Chain-ups') + 1] == 'Chain-up rate'
        assert 'Wait total' not in headers and 'Ticket total' not in headers
        assert headers.count('Total') == 1 and headers[headers.index('Chain-up rate') + 1] == 'Total'
        i_m3, i_rate = headers.index('m³ rate') + 1, headers.index('Rate') + 1
        i_wr, i_cr = headers.index('Wait rate') + 1, headers.index('Chain-up rate') + 1
        i_tot, i_pct, i_pay = headers.index('Total') + 1, headers.index('My %') + 1, headers.index('My pay') + 1
        # tickets + 5 blank rows have formulas; last row is Month totals
        last = ws.max_row
        assert ws.cell(last, 1).value == 'Month totals'
        for r in range(2, last):
            tot = str(ws.cell(r, i_tot).value or '').lstrip('=')
            pay = str(ws.cell(r, i_pay).value or '').lstrip('=')
            assert tot.startswith('IF(') and f'L{r}' in tot and f'M{r}' in tot and f'N{r}' in tot and f'O{r}' in tot and f'P{r}' in tot and f'Q{r}' in tot and f'R{r}' in tot and f'S{r}' in tot, tot
            assert 'Summary!$F$1' in tot and 'Summary!$H$1' in tot and 'Summary!$B$1' in tot
            assert f'T{r}' in pay and f'U{r}' in pay, pay
            # rate / % / company $ are not pre-filled
            assert ws.cell(r, i_m3).value in (None, '')
            assert ws.cell(r, i_rate).value in (None, '')
            assert ws.cell(r, i_wr).value in (None, '')
            assert ws.cell(r, i_cr).value in (None, '')
            assert ws.cell(r, i_pct).value in (None, '')
        assert str(ws.cell(last, i_tot).value).lstrip('=') == f'SUM(T2:T{last-1})'
        assert str(ws.cell(last, i_pay).value).lstrip('=') == f'SUM(V2:V{last-1})'
    else:
        assert ws['B1'].value in (None, '')
        assert ws['D1'].value in (None, '')
        assert ws['F1'].value in (None, '')
        assert ws['H1'].value in (None, '')
        # month rows reference the month-sheet totals
        found = False
        for row in ws.iter_rows(min_row=1, max_row=ws.max_row, max_col=8):
            if row[0].value == 'Dec 2026':
                assert row[6].value and "Dec 2026" in str(row[6].value) and 'T10' in str(row[6].value)
                assert row[7].value and 'V10' in str(row[7].value)
                found = True
            if row[0].value == 'Total' and row[6].value:
                assert str(row[6].value).lstrip('=').startswith('SUM(G')
                assert str(row[7].value).lstrip('=').startswith('SUM(H')
        assert found, 'missing Dec 2026 summary formula'

# Fill two example rows on the sample so the calculation is visible (not company rates)
dec = wb['Dec 2026']
headers = [c.value for c in dec[1]]
i_rate, i_wr = headers.index('Rate') + 1, headers.index('Wait rate') + 1
i_m3, i_cr = headers.index('m³ rate') + 1, headers.index('Chain-up rate') + 1
i_pct = headers.index('My %') + 1
note = Comment('Example only — not a company rate. Enter your own estimates here.', 'Example')
note2 = Comment('Example only — not a company rate. Enter your own estimates here.', 'Example')
# T-1201 (row 2): hours rate $150, wait rate $80, m³ rate $10, chain-up rate $50, 25% (has 1 chain-up)
dec.cell(2, i_rate).value = 150
dec.cell(2, i_rate).number_format = '"$"#,##0.00'
dec.cell(2, i_rate).comment = note
dec.cell(2, i_wr).value = 80
dec.cell(2, i_wr).number_format = '"$"#,##0.00'
dec.cell(2, i_m3).value = 10
dec.cell(2, i_m3).number_format = '"$"#,##0.00'
dec.cell(2, i_m3).comment = Comment('Example only — not a company rate. Enter your own estimates here.', 'Example')
dec.cell(2, i_cr).value = 50
dec.cell(2, i_cr).number_format = '"$"#,##0.00'
dec.cell(2, i_cr).comment = Comment('Example only — not a company rate. Enter your own estimates here.', 'Example')
dec.cell(2, i_pct).value = 0.25
dec.cell(2, i_pct).number_format = '0%'
dec.cell(2, i_pct).comment = Comment('Example only — not a company percentage.', 'Example')
# T-1202 (row 3): hours rate $150, no wait / m³ / chain-up rate, 30%
dec.cell(3, i_rate).value = 150
dec.cell(3, i_rate).number_format = '"$"#,##0.00'
dec.cell(3, i_rate).comment = note2
dec.cell(3, i_pct).value = 0.30
dec.cell(3, i_pct).number_format = '0%'
dec.cell(3, i_pct).comment = Comment('Example only — not a company percentage.', 'Example')
# leave T-1215 and all November rows blank
wb.save(path)
print('openpyxl ok')
`]).toString();
ok(/openpyxl ok/.test(py), 'openpyxl: formulas on data and blank rows, month totals, Summary refs, no protection, no company $, examples labelled');

console.log('\nALL ' + passed + ' LOAD EXPORT CHECKS PASSED');
console.log('SAMPLE', SAMPLE);
