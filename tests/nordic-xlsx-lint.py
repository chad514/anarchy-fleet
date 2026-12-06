#!/usr/bin/env python3
"""Structural checks for the Nordic contractor invoice .xlsx (the things Excel's "We found a problem with some content" repair prompt is about,
plus the things that made the old export unreadable). usage: nordic-xlsx-lint.py file.xlsx [expected-total-amount-subject-to-brokerage ...]
Prints one problem per line; prints OK and exits 0 when clean."""
import re, sys, zipfile
import xml.etree.ElementTree as ET
from openpyxl import load_workbook
from openpyxl.utils import range_boundaries, get_column_letter
from openpyxl.utils.datetime import from_excel
from openpyxl.styles.numbers import is_date_format

NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
problems = []
def bad(msg): problems.append(msg)

path = sys.argv[1]
z = zipfile.ZipFile(path)
for n in z.namelist():  # 1. every part is well-formed XML
    if n.endswith('.xml') or n.endswith('.rels'):
        try: ET.fromstring(z.read(n))
        except Exception as e: bad('not well-formed XML: %s (%s)' % (n, e))

# 2. no text cell that is really a formula ("=D13*E13-F13" typed as a string)
ss = ET.fromstring(z.read('xl/sharedStrings.xml')) if 'xl/sharedStrings.xml' in z.namelist() else None
shared = []
if ss is not None:
    for si in ss.findall('m:si', NS):
        shared.append(''.join(t.text or '' for t in si.iter('{%s}t' % NS['m'])))
for i, t in enumerate(shared):
    if t.startswith('='): bad('shared string #%d is formula text, not a formula: %r' % (i, t[:50]))

wbx = ET.fromstring(z.read('xl/workbook.xml'))
sheets = [(s.get('name'), s.get('{%s}id' % NS['r'])) for s in wbx.find('m:sheets', NS)]
rels = {r.get('Id'): r.get('Target') for r in ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))}
names_seen = set()
for name, rid in sheets:  # 3. sheet names
    if len(name) > 31 or re.search(r'[:\\/?*\[\]]', name) or not name.strip(): bad('invalid sheet name %r' % name)
    if name.lower() in names_seen: bad('duplicate sheet name %r' % name)
    names_seen.add(name.lower())
calc = wbx.find('m:calcPr', NS)
if calc is None or calc.get('fullCalcOnLoad') != '1': bad('workbook does not ask Excel to recalculate on open (fullCalcOnLoad)')

table_names = set()
wb = load_workbook(path)  # openpyxl must open it
wbv = load_workbook(path, data_only=True)
for name, rid in sheets:
    part = 'xl/' + rels[rid].lstrip('/').replace('xl/', '')
    sx = ET.fromstring(z.read(part))
    # 4. cell types: formulas are <f> cells; no inline/shared string starting "="
    for c in sx.iter('{%s}c' % NS['m']):
        f = c.find('m:f', NS); t = c.get('t')
        if f is None and t in ('s', 'inlineStr', 'str'):
            v = c.find('m:v', NS); txt = ''
            if t == 's' and v is not None: txt = shared[int(v.text)]
            elif t == 'inlineStr': txt = ''.join(x.text or '' for x in c.iter('{%s}t' % NS['m']))
            elif v is not None: txt = v.text or ''
            if txt.startswith('='): bad('%s!%s is text that looks like a formula: %r' % (name, c.get('r'), txt[:40]))
        if f is not None and (f.text or '').startswith('='): bad('%s!%s formula text must not start with "="' % (name, c.get('r')))
        if f is not None and (f.text or '').count('"') % 2: bad('%s!%s formula has unbalanced quotes' % (name, c.get('r')))
    # 5. merges: no overlaps
    merges = [m.get('ref') for m in sx.iter('{%s}mergeCell' % NS['m'])]
    boxes = [range_boundaries(m) for m in merges]
    for i in range(len(boxes)):
        for j in range(i + 1, len(boxes)):
            a, b = boxes[i], boxes[j]
            if not (a[2] < b[0] or b[2] < a[0] or a[3] < b[1] or b[3] < a[1]): bad('%s: merged ranges overlap %s / %s' % (name, merges[i], merges[j]))
    # 6. tables
    ws = wb[name]; wv = wbv[name]
    for tp in sx.iter('{%s}tablePart' % NS['m']):
        srels = {r.get('Id'): r.get('Target') for r in ET.fromstring(z.read(part.replace('worksheets/', 'worksheets/_rels/') + '.rels'))}
        tpart = 'xl/' + srels[tp.get('{%s}id' % NS['r'])].replace('../', '')
        tx = ET.fromstring(z.read(tpart))
        tname = tx.get('name'); ref = tx.get('ref')
        if tname in table_names: bad('duplicate table name %s' % tname)
        table_names.add(tname)
        c1, r1, c2, r2 = range_boundaries(ref)
        cols = tx.find('m:tableColumns', NS).findall('m:tableColumn', NS)
        if int(tx.find('m:tableColumns', NS).get('count')) != len(cols): bad('%s: tableColumns count attribute is wrong' % tname)
        if len(cols) != c2 - c1 + 1: bad('%s (%s): %d table columns for a %d-column range' % (tname, name, len(cols), c2 - c1 + 1))
        hdr = int(tx.get('headerRowCount', '1'))
        if hdr == 1:
            for k, col in enumerate(cols):
                want = col.get('name').replace('_x000a_', '\n')
                got = ws.cell(r1, c1 + k).value
                if got != want: bad('%s: header cell %s%d is %r but the table column is %r' % (name, get_column_letter(c1 + k), r1, got, want))
        if hdr == 0 and tx.find('m:autoFilter', NS) is not None: bad('%s: autoFilter on a table with no header row' % tname)
        if r2 < r1 + hdr: bad('%s: table has no body rows' % tname)
        for b, m in zip(boxes, merges):
            if not (b[2] < c1 or c2 < b[0] or b[3] < r1 or r2 < b[1]): bad('%s: merged range %s sits inside table %s' % (name, m, ref))
    # 7. line items: real dates, plain numbers, working formulas, matching cached values
    totals = None
    for row in ws.iter_rows(min_row=12, max_col=8):
        r = row[0].row
        lab = row[4].value
        if isinstance(lab, str) and lab.startswith('Total Amt'): totals = r; break
        a, b, c, d, e, f, g, h = row
        for cell in (f, g):
            if cell.data_type != 'f': bad('%s!%s is not a formula cell' % (name, cell.coordinate))
        if not (isinstance(f.value, str) and f.value.startswith('=IF(ISNUMBER(SEARCH("CHAIN",B%d)),D%d*E%d,0)' % (r, r, r))): bad('%s!F%d has the wrong formula %r' % (name, r, f.value))
        if g.value != '=D%d*E%d-F%d' % (r, r, r): bad('%s!G%d has the wrong formula %r' % (name, r, g.value))
        if b.value not in (None, ''):  # a filled row
            av = a.value
            if not hasattr(av, 'year') or not is_date_format(a.number_format): bad('%s!A%d is not a real date (%r, %s)' % (name, r, av, a.number_format))
            elif av.hour or av.minute or av.second: bad('%s!A%d date carries a time of day (%r)' % (name, r, av))
            for cell in (c, d, e):
                if cell.value is not None and (not isinstance(cell.value, (int, float)) or is_date_format(cell.number_format) or '$' in cell.number_format):
                    bad('%s!%s should be a plain number but is %r (%s)' % (name, cell.coordinate, cell.value, cell.number_format))
            if not isinstance(b.value, str): bad('%s!B%d customer should be text' % (name, r))
            if f.number_format == 'General' or g.number_format == 'General': bad('%s!F/G%d should show as money' % (name, r))
            num = lambda x: x if isinstance(x, (int, float)) else 0
            dv, ev = num(d.value), num(e.value)
            cv, gv = wv.cell(r, 6).value, wv.cell(r, 7).value
            chain = dv * ev if 'chain' in str(b.value).lower() else 0
            if not isinstance(cv, (int, float)) or not isinstance(gv, (int, float)) or abs(cv - chain) > 0.005 or abs(gv - (dv * ev - chain)) > 0.005: bad('%s row %d cached results (%r, %r) do not match the numbers' % (name, r, cv, gv))
    if totals is None: bad('%s: no "Total Amt" row' % name); continue
    t = totals
    expect = ['=SUM(G12:G%d)' % (t - 1), '=G%d*E%d' % (t, t + 1), '=G%d-G%d' % (t, t + 1), '=SUM(F12:F%d)' % (t - 1), '=G%d+G%d' % (t + 2, t + 3), '=G%d*0.05' % (t + 4), '=G%d+G%d' % (t + 4, t + 5)]
    for k, ex in enumerate(expect):
        if ws.cell(t + k, 7).value != ex: bad('%s!G%d is %r, expected %s' % (name, t + k, ws.cell(t + k, 7).value, ex))
    pct = ws.cell(t + 1, 5)
    if not isinstance(pct.value, float) or '%' not in pct.number_format: bad('%s!E%d brokerage rate should be a percent (%r, %s)' % (name, t + 1, pct.value, pct.number_format))
    foot = ws.cell(t + 9, 1)
    if foot.data_type != 'f': bad('%s!A%d "Make all checks payable" is not a formula' % (name, t + 9))
    inv = ws['G3'].value
    if not isinstance(inv, int): bad('%s!G3 invoice number should be a number (%r)' % (name, inv))
    d4 = ws['G4'].value
    if not hasattr(d4, 'year') or d4.hour: bad('%s!G4 invoice date should be a whole date (%r)' % (name, d4))
    tot = wv.cell(t, 7).value
    print('TOTAL %s %s' % (name, tot))

print('OK' if not problems else '\n'.join(problems))
sys.exit(1 if problems else 0)
