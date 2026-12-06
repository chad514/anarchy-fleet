// The Nordic contractor invoice must open in Excel without the "We found a problem with some content" prompt, with real dates, real formulas and
// working totals. Builds the workbook exactly as the app does (the shipped template + the vendored ExcelJS) and lints the file.
// Run: node tests/nordic-xlsx-valid.js        (needs python3 + openpyxl; LibreOffice is used too when it is installed)
const { spawnSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const root = path.join(__dirname, '..');
const LINT = path.join(__dirname, 'nordic-xlsx-lint.py');

function input() {
  const FleetNordic = require(path.join(root, 'js/nordic-export.js'));
  const t = (o) => Object.assign({ status: 'approved', unit_id: 'u1', driver_id: 'd1', driver_name: 'Kyle Gross', wait_hours: 0, chain_ups: 0 }, o);
  const tickets = [
    t({ ticket_date: '2026-12-01', ticket_number: '156933', customer: 'Kelt Exploration Ltd.', volume_m3: 28, _r: { basis: 'm3', rate_m3: 24 } }),
    t({ ticket_date: '2026-12-02', ticket_number: '156938', customer: 'Whitecap', volume_m3: 30, wait_hours: 0.5, chain_ups: 2, _r: { basis: 'm3', rate_m3: 41, rate_wait: 150, chainup_charge: 100, fsc_type: 'percent', fsc_value: 8 } }),
    t({ ticket_date: '2026-12-03', ticket_number: '156950', customer: 'Arc', hours: 7.5, _r: { basis: 'hourly', rate_hour: 197.12 }, unit_id: 'u2', driver_name: 'Brandon Pike' }),
    t({ ticket_date: '2026-12-03', ticket_number: '', customer: 'Kelt', volume_m3: 20, hours: 2, _r: { basis: 'both', rate_m3: 24, rate_hour: 215 }, unit_id: 'u3' }),
    t({ ticket_date: '2026-11-30', ticket_number: '1', customer: 'Kelt', volume_m3: 20, _r: { basis: 'm3', rate_m3: 24 } }), // another month
    t({ status: 'submitted', ticket_date: '2026-12-04', ticket_number: '2', customer: 'Kelt', volume_m3: 20, _r: { basis: 'm3', rate_m3: 24 } })
  ];
  return FleetNordic.ticketsToInput(tickets, {
    month: '2026-12', invoice_start: 122, brokerage_pct: 0.16,
    unitNumber: (id) => ({ u1: 'C850', u2: '379', u3: 'C895' }[id]),
    driverName: (id, snap) => snap,
    ratesFor: (x) => x._r,
    idleUnits: ['C850', '379', 'C895', 'C851', 'C852', 'C856', 'C866', 'C900']
  });
}

if (process.argv[2] === '--build') { // child: build with this process's TZ
  const FleetNordic = require(path.join(root, 'js/nordic-export.js'));
  const ExcelJS = require(path.join(root, 'js/vendor/exceljs.min.js'));
  FleetNordic.buildWorkbook(ExcelJS, fs.readFileSync(path.join(root, FleetNordic.BLANK_TEMPLATE)), input())
    .then((b) => { fs.writeFileSync(process.argv[3], Buffer.from(b)); })
    .catch((e) => { console.error(e); process.exit(1); });
  return;
}

let passed = 0;
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); passed++; console.log('PASS:', m); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nordic-valid-'));

['America/Edmonton', 'UTC', 'Pacific/Auckland', 'Asia/Kolkata'].forEach((tz) => {
  const out = path.join(dir, 'invoice-' + tz.replace('/', '_') + '.xlsx');
  const b = spawnSync(process.execPath, [__filename, '--build', out], { env: Object.assign({}, process.env, { TZ: tz }), encoding: 'utf8' });
  ok(b.status === 0 && fs.existsSync(out), 'builds in time zone ' + tz + (b.status ? ' (' + b.stderr + ')' : ''));
  const lint = spawnSync('python3', [LINT, out], { encoding: 'utf8' });
  ok(lint.status === 0 && /\nOK\n$/.test('\n' + lint.stdout), 'workbook lints clean in ' + tz + (lint.status ? ':\n' + String(lint.stdout).split('\n').slice(0, 12).join('\n') : ''));
  const totals = {}; String(lint.stdout).split('\n').forEach((l) => { const m = /^TOTAL (\S+) (\S+)$/.exec(l); if (m) totals[m[1]] = +m[2]; });
  // C850: Kelt 28x24 = 672 (no FSC on file, row left blank); Whitecap 30x41 + wait 0.5x150 = 1305, plus 8% FSC on that base (104.40). Chain-ups stay out of FSC and out of subject-to-brokerage.
  ok(totals.C850 === 672 + 1230 + 75 + 104.4, 'C850 total subject to brokerage is lines + wait + filled FSC (' + totals.C850 + ') in ' + tz);
  ok(totals['379'] === 7.5 * 197.12 && Math.abs(totals.C895 - (20 * 24 + 2 * 215)) < 0.005 && totals.C851 === 0, 'other tabs total correctly, idle tabs are 0 in ' + tz);
  if (tz === 'America/Edmonton') fs.copyFileSync(out, path.join(dir, 'main.xlsx'));
});

// the cells themselves (read back through ExcelJS the way the app's own tests do)
(async () => {
  const ExcelJS = require(path.join(root, 'js/vendor/exceljs.min.js'));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(fs.readFileSync(path.join(dir, 'main.xlsx')));
  const ws = wb.getWorksheet('C850');
  const dayNo = (d) => Math.round(d.getTime() / 86400000);
  ok(ws.getCell('A13').value instanceof Date && dayNo(ws.getCell('A13').value) === dayNo(new Date(Date.UTC(2026, 11, 1))) && ws.getCell('A13').value.getTime() % 86400000 === 0, 'Date cell is a whole calendar date (2026-12-01), not a time-of-day value');
  ok(ws.getCell('B13').value === 'Kelt' && ws.getCell('C13').value === 156933 && ws.getCell('D13').value === 28 && ws.getCell('E13').value === 24, 'Customer is text; Ticket #, Units and Rate are plain numbers');
  const f = ws.getCell('F13').value, g = ws.getCell('G13').value;
  ok(f && f.formula === 'IF(ISNUMBER(SEARCH("CHAIN",B13)),D13*E13,0)' && g && g.formula === 'D13*E13-F13' && g.result === 672, 'Chain Up and Amount are real formulas with a cached result');
  ok(ws.getCell('H13').value === 'Kyle', 'driver first name sits in the hidden-from-print column H');
  const fsc = [ws.getCell('B14').value, ws.getCell('D14').value, ws.getCell('E14').value];
  ok(fsc[0] === 'Fuel Surcharge' && fsc[1] === 672 && fsc[2] == null, 'Kelt Fuel Surcharge row: base dollars of the line, rate left blank (no FSC on file for Kelt)');
  // Whitecap ticket 156938: 30 m3 x $41 = $1,230 line, 0.5 h wait x $150, 2 chain-ups x $100. FSC base is line + wait; rate is 8%.
  let found = false;
  for (let r = 13; r <= 40; r++) {
    if (ws.getCell(r, 2).value === 'Whitecap' && ws.getCell(r, 3).value === 156938) {
      ok(ws.getCell(r + 1, 2).value === 'Wait Time' && ws.getCell(r + 1, 4).value === 0.5 && ws.getCell(r + 1, 5).value === 150, 'Whitecap wait row is present and billed');
      ok(ws.getCell(r + 2, 2).value === 'Chain Up' && ws.getCell(r + 2, 4).value === 2 && ws.getCell(r + 2, 5).value === 100, 'Whitecap chain-up row is present and billed');
      const fscCell = ws.getCell(r + 3, 5).value, fscAmt = ws.getCell(r + 3, 7).value;
      ok(ws.getCell(r + 3, 2).value === 'Fuel Surcharge' && ws.getCell(r + 3, 4).value === 1230 + 75,
        'FSC base is line-haul + wait ($1,305), excluding chain-ups (got ' + ws.getCell(r + 3, 4).value + ')');
      ok(fscCell === 0.08 || (fscCell && fscCell.result == null && +fscCell === 0.08), 'Whitecap FSC rate is filled as 8% (0.08), got ' + JSON.stringify(fscCell));
      ok(fscAmt && Math.abs((fscAmt.result != null ? fscAmt.result : fscAmt) - 104.4) < 0.005, 'Whitecap FSC amount is $104.40 (1305 × 8%)');
      found = true; break;
    }
  }
  ok(found, 'Whitecap ticket 156938 is on the C850 tab');
  const FleetNordic = require(path.join(root, 'js/nordic-export.js'));
  ok(FleetNordic.ticketsToInput([], {}).blank_fsc_customers, 'ticketsToInput reports blank_fsc_customers');
  const miss = FleetNordic.ticketsToInput([
    { status: 'approved', ticket_date: '2026-12-01', ticket_number: '1', customer: 'Kelt', volume_m3: 28, unit_id: 'u1', driver_id: 'd1', _r: { basis: 'm3', rate_m3: 24 } }
  ], { month: '2026-12', unitNumber: () => 'C850', ratesFor: (t) => t._r });
  ok(miss.blank_fsc_customers.join() === 'Kelt', 'customers with no FSC on file are listed (got ' + miss.blank_fsc_customers.join() + ')');
  ok(Object.keys(ws.tables).length === 1 && ws.tables[Object.keys(ws.tables)[0]].table.columns.length === 8 && ws.tables[Object.keys(ws.tables)[0]].table.headerRow === true, 'one table per tab, 8 columns, with its header row');

  // LibreOffice recalculates every formula from scratch: the totals it computes must equal ours
  if (spawnSync('which', ['soffice']).status === 0) {
    // drop every cached formula result first, so LibreOffice has to calculate the totals itself
    const strip = spawnSync('python3', ['-c', 'import re,sys,zipfile\nsrc,dst=sys.argv[1:3]\nzi=zipfile.ZipFile(src)\nzo=zipfile.ZipFile(dst,"w",zipfile.ZIP_DEFLATED)\nfor i in zi.infolist():\n    d=zi.read(i.filename)\n    if i.filename.startswith("xl/worksheets/sheet"): d=re.sub(rb"(</f>)<v>[^<]*</v>",rb"\\1",d)\n    zo.writestr(i,d)\nzo.close()', path.join(dir, 'main.xlsx'), path.join(dir, 'nocache.xlsx')], { encoding: 'utf8' });
    ok(strip.status === 0, 'cached formula results stripped for the recalculation check' + (strip.stderr || ''));
    const lo = spawnSync('soffice', ['-env:UserInstallation=file://' + dir + '/lo', '--headless', '--convert-to', 'csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,1', '--outdir', dir, path.join(dir, 'nocache.xlsx')], { encoding: 'utf8', timeout: 120000 });
    const csvs = fs.readdirSync(dir).filter((x) => /^nocache-C850\.csv$/.test(x));
    ok(lo.status === 0 && csvs.length === 1, 'LibreOffice opens and converts every tab');
    const rows = fs.readFileSync(path.join(dir, csvs[0]), 'utf8').split('\n');
    const line = rows.find((l) => /Total Amt/.test(l));
    ok(line && /,2081\.4\b|,\$?2,081\.40/.test(line), 'LibreOffice\'s own recalculation gives total subject to brokerage $2,081.40 including filled FSC (' + (line || 'no total row') + ')');
    ok(rows.some((l) => /TOTAL DUE/.test(l)) && !rows.some((l) => /^=/.test(l) || /,=[A-Z]/.test(l)), 'no formula text shows up as cell content');
  } else console.log('SKIP: LibreOffice not installed');

  console.log('\n' + passed + ' nordic-xlsx-valid tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
