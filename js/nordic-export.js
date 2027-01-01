/* Fleet Manager — Nordic contractor invoice + billing report (admin only).
   Ports /workspace/nordic-export/build_nordic_xlsx.py. Drivers never see this. */
(function (root) {
  'use strict';
  var FIRST = 12;
  var CHAIN_F = '=IF(ISNUMBER(SEARCH("CHAIN",B{r})),D{r}*E{r},0)';
  var AMT_F = '=D{r}*E{r}-F{r}';
  var BLANK_TEMPLATE = 'templates/Nordic_ContractorInvoice_TEMPLATE.xlsx';
  var MONTHS_EN = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  var CUSTOMER_ALIAS = {
    'kelt exploration': 'Kelt', 'kelt exploration ltd': 'Kelt', 'kelt exploration ltd.': 'Kelt',
    'whitecap resources': 'Whitecap', 'whitecap resources inc': 'Whitecap', 'whitecap resources inc.': 'Whitecap',
    'arc resources': 'Arc', 'arc resources ltd': 'Arc', 'arc resources ltd.': 'Arc',
    'canadian natural': 'CNRL', 'canadian natural resources': 'CNRL', 'cnrl': 'CNRL',
    'advantage energy': 'Advantage', 'advantage oil': 'Advantage',
    'ovintiv inc': 'Ovintiv', 'ovintiv inc.': 'Ovintiv',
    'horizon north': 'Horizon North', 'alta gas': 'Alta Gas', 'altagas': 'Alta Gas'
  };

  function nordicCustomer(name) {
    var s = String(name || '').trim();
    if (!s) return s;
    var k = s.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
    return CUSTOMER_ALIAS[k] || s;
  }
  function fileName(ym) { return String(ym || '') + ' ContractorInvoice_AnarchyLogisticsLtd_.xlsx'; }
  function billingFor(ym) {
    var m = /^(\d{4})-(\d{2})$/.exec(ym || '');
    return m ? '(' + MONTHS_EN[+m[2] - 1].toUpperCase() + ')' : '';
  }
  function invoiceDate(ym) {
    var m = /^(\d{4})-(\d{2})$/.exec(ym || '');
    if (!m) return null;
    var y = +m[1], mo = +m[2];
    return (mo === 12 ? (y + 1) + '-01-01' : y + '-' + String(mo + 1).padStart(2, '0') + '-01');
  }
  function parseISODate(s) {
    if (s instanceof Date) return s;
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || '');
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  }
  // Excel stores a date as whole days counted in UTC; a local-midnight Date lands on the wrong day (or carries a .25 time) away from UTC
  function excelDate(s) {
    var d = parseISODate(s);
    return d ? new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) : null;
  }
  // a REAL formula cell (a string starting with "=" is only text); result = the value to show until Excel recalculates
  function fx(f, result) { return { formula: String(f).replace(/^=/, ''), result: result }; }
  function r2(n) { return Math.round((+n || 0) * 100) / 100; }
  // Nordic stores the FSC % as a fraction in the Rate column (8 → 0.08) so Amount = base × rate.
  function fscFraction(r) {
    if (!r || r.fsc_type !== 'percent' || r.fsc_value == null || r.fsc_value === '') return null;
    var v = +r.fsc_value;
    if (isNaN(v) || v <= 0) return null;
    return r2(v) / 100;
  }
  function hasPercentFsc(r) { return fscFraction(r) != null; }
  function firstName(label) {
    var s = String(label || '').trim();
    if (!s) return '';
    var parts = s.split(/\s+/);
    return parts.length > 1 && parts[1].length === 1 ? parts[0] + ' ' + parts[1] : parts[0];
  }
  function chargeAmt(c, t) {
    if (!c) return 0;
    if (c.unit === 'm3') return r2((+t.volume_m3 || 0) * c.amount);
    if (c.unit === 'hour') return r2((+t.hours || 0) * c.amount);
    return r2(c.amount);
  }
  function fscAmt(r, t, base) {
    if (!r || r.fsc_type === 'none' || r.fsc_type == null || r.fsc_value == null) return 0;
    if (r.fsc_type === 'percent') return r2(base * r.fsc_value / 100); // line-haul + wait; never chain-ups
    if (r.fsc_type === 'hour') return r2((+t.hours || 0) * r.fsc_value);
    if (r.fsc_type === 'm3') return r2((+t.volume_m3 || 0) * r.fsc_value);
    return 0;
  }
  function hasMainRate(r) {
    if (!r) return false;
    if (r.basis === 'm3') return r.rate_m3 != null;
    if (r.basis === 'hourly') return r.rate_hour != null;
    return r.rate_m3 != null || r.rate_hour != null;
  }
  // Same per-ticket pricing as Loads totals in js/tickets.js: saved rate × m³ or hours, wait, chain-ups, other,
  // and FSC from the ticket's saved / dated client FSC on line-haul + wait, once.
  function priceTicket(t, given) {
    var z = { vol: 0, hr: 0, wait: 0, chain: 0, fsc: 0, other: 0, total: 0, rates: null, charges: [] };
    var r = given !== undefined ? given : t;
    if (!r) return z;
    z.rates = r;
    if (r.basis !== 'hourly' && r.rate_m3 != null) z.vol = r2((+t.volume_m3 || 0) * r.rate_m3);
    if (r.basis !== 'm3' && r.rate_hour != null) z.hr = r2((+t.hours || 0) * r.rate_hour);
    if (r.rate_wait != null) z.wait = r2((+t.wait_hours || 0) * r.rate_wait);
    if (r.chainup_charge != null) z.chain = r2((+(t.chain_ups != null ? t.chain_ups : t.chainups) || 0) * r.chainup_charge);
    z.charges = (r.other_charges || []).map(function (c) { return Object.assign({}, c, { dollars: chargeAmt(c, t) }); });
    z.other = r2(z.charges.reduce(function (n, c) { return n + c.dollars; }, 0));
    z.fsc = fscAmt(r, t, z.vol + z.hr + z.wait);
    if (r.src === 'imported') {
      var typed = r2(z.charges.reduce(function (n, c) { return n + (/^FSC as submitted/.test(c.name) ? c.dollars : 0); }, 0));
      z.fsc = r2(z.fsc + typed); z.other = r2(z.other - typed);
    }
    z.total = r2(z.vol + z.hr + z.wait + z.chain + z.other + z.fsc);
    return z;
  }
  function ratesOnTicket(t) {
    if (!t) return null;
    if (t.rate_m3 != null || t.rate_hour != null || t.rate_wait != null || t.fsc_type || t.basis) {
      return {
        src: t.src, basis: t.basis, rate_m3: t.rate_m3, rate_hour: t.rate_hour, rate_wait: t.rate_wait,
        chainup_charge: t.chainup_charge, fsc_type: t.fsc_type, fsc_value: t.fsc_value,
        other_charges: t.other_charges
      };
    }
    return null;
  }
  function pricedFor(t, opts) {
    opts = opts || {};
    if (typeof opts.amountsFor === 'function') {
      var a = opts.amountsFor(t);
      if (a) return a;
    }
    var r = (opts.ratesFor && opts.ratesFor(t)) || ratesOnTicket(t);
    return priceTicket(t, r);
  }

  function linesFromTicket(t) {
    var rows = [], common = {
      date: t.date || t.ticket_date,
      ticket: t.ticket != null ? t.ticket : t.ticket_number,
      driver: t.driver
    };
    function add(customer, units, rate) {
      if (units == null || units === '' || rate == null || rate === '') return;
      units = +units; rate = +rate;
      if (isNaN(units) || isNaN(rate)) return;
      rows.push({ date: common.date, ticket: common.ticket, driver: common.driver, customer: customer, units: units, rate: rate });
    }
    var priced = t._priced || priceTicket(t, t._rates || ratesOnTicket(t) || t);
    var r = priced.rates || t;
    var hasM3 = r.rate_m3 != null && t.volume_m3 != null && t.volume_m3 !== '';
    var hasHr = r.rate_hour != null && t.hours != null && t.hours !== '';
    var basis = r.basis || t.basis || (hasM3 && hasHr ? 'both' : hasM3 ? 'm3' : hasHr ? 'hourly' : null);
    if (basis === 'both') {
      if (hasM3) add(t.customer, t.volume_m3, r.rate_m3);
      if (hasHr) add(t.customer, t.hours, r.rate_hour);
    } else if (basis === 'm3') {
      add(t.customer, t.volume_m3, r.rate_m3);
    } else if (basis === 'hourly') {
      add(t.customer, t.hours, r.rate_hour);
    } else {
      var qty = r.rate_m3 != null ? t.volume_m3 : t.hours;
      var rate = r.rate_m3 != null ? r.rate_m3 : r.rate_hour;
      add(t.customer, qty, rate);
    }
    if (t.wait_hours && (r.rate_wait != null || t.rate_wait != null)) add('Wait Time', t.wait_hours, r.rate_wait != null ? r.rate_wait : t.rate_wait);
    var chain = t.chainups != null ? t.chainups : t.chain_ups;
    var chainRate = r.chainup_charge != null ? r.chainup_charge : t.chainup_charge;
    if (chain) add('Chain Up', chain, chainRate);
    (priced.charges || []).forEach(function (c) {
      if (!c || !c.dollars) return;
      if (/^FSC as submitted/.test(c.name || '')) return;
      rows.push({ date: common.date, ticket: common.ticket, driver: common.driver, customer: c.name || 'Other', units: 1, rate: c.dollars, other: true });
    });
    var fscBase = r2((priced.vol || 0) + (priced.hr || 0) + (priced.wait || 0));
    var fsc = fscFraction(r) != null ? fscFraction(r) : fscFraction(t);
    rows.push({ date: common.date, ticket: common.ticket, driver: common.driver, customer: 'Fuel Surcharge', units: fscBase, rate: fsc });
    return rows;
  }

  function ticketsToInput(tickets, opts) {
    opts = opts || {};
    var month = opts.month, brokerage = opts.brokerage_pct == null ? 0.16 : +opts.brokerage_pct;
    var inv = opts.invoice_start == null ? 122 : +opts.invoice_start;
    var unitNo = opts.unitNumber || function (id) { return id; };
    var monthOf = opts.monthOf || function (t) { return String(t.ticket_date || '').slice(0, 7); }; // imported history is billed by its Nordic work month
    var driverNm = opts.driverName || function (id, snap) { return snap || ''; };
    var ratesFor = opts.ratesFor || function () { return null; };
    var year = opts.year;
    var list = (tickets || []).filter(function (t) {
      if (t.status && t.status !== 'approved') return false;
      var ym = monthOf(t);
      if (month && month !== 'all' && ym !== month) return false;
      if ((!month || month === 'all') && year && String(ym || '').slice(0, 4) !== String(year)) return false;
      return true;
    });
    var groups = {}, order = [];
    list.forEach(function (t) {
      var name = unitNo(t.unit_id) || '(no truck)';
      if (!groups[name]) { groups[name] = []; order.push(name); }
      groups[name].push(t);
    });
    order.sort();
    (opts.idleUnits || []).forEach(function (n) {
      if (!groups[n]) { groups[n] = []; order.push(n); }
    });
    order.sort();
    function sortKey(t) {
      return firstName(driverNm(t.driver_id, t.driver_name)) + '\t' + (t.ticket_date || '') + '\t' + (t.ticket_number || '') + '\t' + (t.created_at || '');
    }
    var sheets = order.map(function (name) {
      var ts = groups[name].slice().sort(function (a, b) { return sortKey(a).localeCompare(sortKey(b)); });
      var rows = [];
      ts.forEach(function (t) {
        var priced = pricedFor(t, opts);
        var r = (priced && priced.rates) || ratesFor(t) || {};
        var ticket = t.ticket_number;
        if (ticket != null && /^\d+$/.test(String(ticket))) ticket = +ticket;
        var custName = (opts.customerOf && opts.customerOf(t)) || nordicCustomer(t.customer);
        rows = rows.concat(linesFromTicket({
          date: t.ticket_date, customer: custName, ticket_number: ticket,
          driver: firstName(driverNm(t.driver_id, t.driver_name)),
          volume_m3: t.volume_m3, hours: t.hours, wait_hours: t.wait_hours, chain_ups: t.chain_ups,
          basis: r.basis, rate_m3: r.rate_m3, rate_hour: r.rate_hour,
          rate_wait: r.rate_wait, chainup_charge: r.chainup_charge,
          fsc_type: r.fsc_type, fsc_value: r.fsc_value, other_charges: r.other_charges, src: r.src,
          _priced: priced, _rates: r
        }));
      });
      var empty = !ts.length;
      var invoice_no = empty ? 0 : inv;
      if (!empty) inv += 1;
      return { name: name, invoice_no: invoice_no, rows: rows };
    });
    var blankFsc = [];
    sheets.forEach(function (sh) {
      (sh.rows || []).forEach(function (row) {
        if (row && row.customer === 'Fuel Surcharge' && (row.rate == null || row.rate === '')) {
          // the customer is on the line-haul row of the same ticket
          var prev = sh.rows.filter(function (x) { return x && x.ticket === row.ticket && x.customer !== 'Fuel Surcharge' && x.customer !== 'Wait Time' && x.customer !== 'Chain Up'; })[0];
          var name = (prev && prev.customer) || 'unknown';
          if (blankFsc.indexOf(name) < 0) blankFsc.push(name);
        }
      });
    });
    blankFsc.sort();
    return {
      billing_for: billingFor(month),
      invoice_date: invoiceDate(month),
      brokerage_pct: brokerage,
      sheets: sheets,
      next_invoice_no: inv,
      blank_ticket_numbers: list.filter(function (t) { return !t.ticket_number; }).length,
      blank_fsc_customers: blankFsc
    };
  }

  function cellText(cell) {
    var v = cell && cell.value;
    if (v == null) return '';
    if (typeof v === 'string' || typeof v === 'number') return String(v);
    if (v.richText) return v.richText.map(function (p) { return p.text; }).join('');
    if (v.text) return String(v.text);
    return '';
  }
  function cloneValue(v) {
    if (v == null) return null;
    if (typeof v === 'object') {
      try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
    }
    return v;
  }
  function cloneStyle(cell) {
    var s = cell && cell.style ? cell.style : {};
    var out = {};
    try { out = JSON.parse(JSON.stringify(s)); } catch (e) { out = {}; }
    if (cell && cell.numFmt && !out.numFmt) out.numFmt = cell.numFmt;
    if (cell && cell.font && !out.font) {
      try { out.font = JSON.parse(JSON.stringify(cell.font)); } catch (e) {}
    }
    return out;
  }
  function copyObj(o) {
    if (!o) return o;
    try { return JSON.parse(JSON.stringify(o)); } catch (e) { return o; }
  }
  function applyStyle(cell, st) {
    if (!st) return;
    if (st.font) cell.font = copyObj(st.font);
    if (st.alignment) cell.alignment = copyObj(st.alignment);
    if (st.border) cell.border = copyObj(st.border);
    if (st.fill) cell.fill = copyObj(st.fill);
    if (st.numFmt) cell.numFmt = st.numFmt;
    if (st.protection) cell.protection = copyObj(st.protection);
  }
  function styleRow(ws, r) {
    var out = [];
    for (var c = 1; c <= 8; c++) out.push(cloneStyle(ws.getCell(r, c)));
    return out;
  }
  function applyRowStyle(ws, r, styles) {
    for (var c = 1; c <= 8; c++) applyStyle(ws.getCell(r, c), styles[c - 1]);
  }
  function mergesOf(ws) { return (ws.model && ws.model.merges ? ws.model.merges.slice() : []); }
  function unmergeFrom(ws, minRow) {
    mergesOf(ws).forEach(function (m) {
      var a = String(m).split(':')[0];
      var row = parseInt(String(a).replace(/[A-Z]/g, ''), 10);
      if (row >= minRow) { try { ws.unMergeCells(m); } catch (e) {} }
    });
  }
  function tableOf(ws) {
    var t = ws.tables || {};
    var k = Object.keys(t)[0];
    return k ? t[k] : null;
  }
  // The template's table was damaged when it was first round-tripped (it said "no header row" and listed 6 columns for an 8-column range),
  // which makes Excel offer to repair the file. Every sheet gets a fresh, valid table: header row 10 (hidden), 8 columns, to the last line row.
  var TABLE_HEAD = ['DATE', 'Customer Name', 'Ticket #', 'No. of Units \n(Cube/Hrs)', 'Rate', 'Chain Up', 'AMOUNT', 'Column1'];
  function rebuildTable(ws, last, style) {
    Object.keys(ws.tables || {}).forEach(function (k) { ws.removeTable(k); });
    var ref = 'A10:H' + last;
    var tb = ws.addTable({
      name: 'Invoice_' + ws.id, ref: 'A10', headerRow: true, totalsRow: false, rows: [],
      style: { theme: null, showFirstColumn: false, showLastColumn: false, showRowStripes: !!(style && style.showRowStripes), showColumnStripes: false },
      columns: TABLE_HEAD.map(function (h) { return { name: h.replace(/\n/g, '_x000a_'), filterButton: false }; }) // a line break in a table column name is written _x000a_
    });
    tb.table.tableRef = ref;
    tb.table.autoFilterRef = ref;
    TABLE_HEAD.forEach(function (h, i) { ws.getCell(10, i + 1).value = h; }); // the header cells must read exactly like the column names
  }

  function copySheet(wb, src, name) {
    var dest = wb.addWorksheet(name);
    try { dest.properties = JSON.parse(JSON.stringify(src.properties || {})); } catch (e) {}
    try { dest.pageSetup = JSON.parse(JSON.stringify(src.pageSetup || {})); } catch (e) {}
    try { dest.headerFooter = JSON.parse(JSON.stringify(src.headerFooter || {})); } catch (e) {}
    try { dest.views = JSON.parse(JSON.stringify(src.views || [])); } catch (e) {}
    if (src.columns && src.columns.length) {
      dest.columns = src.columns.map(function (c) {
        var o = {};
        if (c.width != null) o.width = c.width;
        if (c.hidden) o.hidden = c.hidden;
        if (c.style) o.style = c.style;
        return o;
      });
    }
    src.eachRow({ includeEmpty: true }, function (row, n) {
      var d = dest.getRow(n);
      if (row.height != null) d.height = row.height;
      if (row.hidden) d.hidden = true;
      row.eachCell({ includeEmpty: true }, function (cell, c) {
        var t = d.getCell(c);
        t.value = cell.value;
        applyStyle(t, cloneStyle(cell));
      });
      d.commit && d.commit();
    });
    mergesOf(src).forEach(function (m) { try { dest.mergeCells(m); } catch (e) {} });
    dest.pageSetup.printArea = src.pageSetup && src.pageSetup.printArea;
    dest.pageSetup.printTitlesRow = src.pageSetup && src.pageSetup.printTitlesRow;
    return dest;
  }

  function clearBody(ws) {
    unmergeFrom(ws, FIRST);
    var max = ws.rowCount || FIRST;
    for (var r = FIRST; r <= max; r++) {
      var row = ws.getRow(r);
      row.eachCell({ includeEmpty: true }, function (cell) { cell.value = null; });
      if (r > FIRST) { row.hidden = false; }
    }
  }

  // Column formats of the Nordic line table (as in their own file): the template's data row is "$" currency in every column, which made
  // dates, ticket numbers and units show as dollars.
  var COL_FMT = ['mm-dd-yy', 'General', 'General', 'General', 'General'];
  // ExcelJS cells in a row can share one style object, so a number format is set on a fresh copy (never in place)
  function setFmt(cell, fmt) { cell.style = Object.assign({}, cell.style, { numFmt: fmt }); }
  function putRow(ws, r, row, stBlank, stData) {
    applyRowStyle(ws, r, (r === FIRST) ? stBlank : stData);
    for (var c = 0; c < COL_FMT.length; c++) setFmt(ws.getCell(r, c + 1), COL_FMT[c]);
    var g = stData[6] || {};
    ws.getCell(r, 6).style = Object.assign({}, ws.getCell(r, 6).style, { numFmt: g.numFmt, font: copyObj(g.font), alignment: copyObj(g.alignment) }); // Chain Up shows like Amount (accounting $)
    var units = row && row.units != null ? +row.units : 0, rate = row && row.rate != null ? +row.rate : 0;
    var chain = row && /chain/i.test(String(row.customer || '')) ? units * rate : 0, amt = units * rate - chain;
    ws.getCell(r, 6).value = fx(CHAIN_F.replace(/\{r\}/g, String(r)), chain);
    ws.getCell(r, 7).value = fx(AMT_F.replace(/\{r\}/g, String(r)), amt);
    if (row) {
      var d = excelDate(row.date);
      if (d) { ws.getCell(r, 1).value = d; }
      ws.getCell(r, 2).value = row.customer;
      ws.getCell(r, 3).value = row.ticket == null || row.ticket === '' ? null : row.ticket;
      ws.getCell(r, 4).value = row.units == null ? null : row.units;
      ws.getCell(r, 5).value = row.rate == null ? null : row.rate;
      if (row.customer === 'Fuel Surcharge' && row.rate != null) setFmt(ws.getCell(r, 5), '0.00%'); // 0.08 displays as 8.00%
      ws.getCell(r, 8).value = row.driver == null ? null : row.driver;
      applyStyle(ws.getCell(r, 8), stData[7]);
    }
    return { chain: chain, amt: amt };
  }

  function fillSheet(ws, sheet, data, styles) {
    clearBody(ws);
    var sumG = 0, sumF = 0, got;
    putRow(ws, FIRST, null, styles.blank, styles.data);
    ws.getRow(FIRST).hidden = true;
    var r = FIRST + 1, rows = sheet.rows || [];
    for (var i = 0; i < rows.length; i++) { got = putRow(ws, r, rows[i], styles.blank, styles.data); sumG += got.amt; sumF += got.chain; r++; }
    putRow(ws, r, null, styles.blank, styles.data);
    var last = r; r += 1;
    var t = r, pct = data.brokerage_pct == null ? 0.16 : data.brokerage_pct;
    var brok = sumG * pct, lessB = sumG - brok, subT = lessB + sumF, gst = subT * 0.05;
    var labels = [
      ['Total Amt (Subject to Brokerage)', fx('SUM(G' + FIRST + ':G' + last + ')', sumG)],
      [pct, fx('G' + t + '*E' + (t + 1), brok)],
      ['Less Brokerage', fx('G' + t + '-G' + (t + 1), lessB)],
      ['Chain Up', fx('SUM(F' + FIRST + ':F' + last + ')', sumF)],
      ['Sub-total', fx('G' + (t + 2) + '+G' + (t + 3), subT)],
      ['GST', fx('G' + (t + 4) + '*0.05', gst)],
      ['TOTAL DUE', fx('G' + (t + 4) + '+G' + (t + 5), subT + gst)]
    ];
    for (var s = 0; s < labels.length; s++) {
      applyRowStyle(ws, t + s, styles.sum[s]);
      var labelVal = labels[s][0];
      if (typeof labelVal === 'string' && styles.sumVals && styles.sumVals[s] && styles.sumVals[s][4] != null) {
        var protoE = styles.sumVals[s][4];
        if (protoE && (protoE.richText || typeof protoE === 'string') && typeof labelVal === 'string') labelVal = cloneValue(protoE);
        if (s === 1) labelVal = labels[s][0];
      }
      ws.getCell(t + s, 5).value = labelVal;
      if (s === 1) setFmt(ws.getCell(t + s, 5), (Math.round(pct * 10000) % 100 === 0) ? '0%' : '0.00%'); // the brokerage rate is a percent, not dollars
      ws.getCell(t + s, 7).value = labels[s][1];
      try { ws.mergeCells(t + s, 5, t + s, 6); } catch (e) {}
    }
    var feet = [fx('"Make all checks payable to  "&  A2', 'Make all checks payable to  ' + cellText(ws.getCell('A2'))), 'THANK YOU FOR YOUR BUSINESS!'];
    for (var f = 0; f < feet.length; f++) {
      var rr = t + 9 + f;
      applyRowStyle(ws, rr, styles.foot[f]);
      var fv = feet[f];
      if (styles.footVals && styles.footVals[f] && styles.footVals[f][0] != null) {
        var protoA = styles.footVals[f][0];
        if (protoA && (protoA.formula || protoA.richText || typeof protoA === 'string')) fv = cloneValue(protoA);
        if (typeof fv === 'object' && fv.formula && fv.formula.charAt(0) !== '=' && f === 0) {
          /* keep formula; ExcelJS accepts with or without = */
        }
      }
      ws.getCell(rr, 1).value = fv;
      try { ws.mergeCells(rr, 1, rr, 7); } catch (e) {}
    }
    applyStyle(ws.getCell(t + 11, 7), styles.foot[2] && styles.foot[2][6]);
    var rev = 'rev.05132022';
    if (styles.footVals && styles.footVals[2] && styles.footVals[2][6] != null) rev = cloneValue(styles.footVals[2][6]);
    ws.getCell(t + 11, 7).value = rev;
    var invDate = excelDate(data.invoice_date);
    ws.getCell('G3').value = sheet.invoice_no;
    if (invDate) ws.getCell('G4').value = invDate;
    ws.getCell('G7').value = data.billing_for;
    rebuildTable(ws, last, styles.tableStyle);
    if (ws.pageSetup) ws.pageSetup.printArea = 'A1:G' + (t + 10);
    return { last: last, summary: t };
  }

  function captureStyles(proto) {
    var tot = null, r, txt;
    for (r = 1; r <= (proto.rowCount || 1); r++) {
      txt = cellText(proto.getCell(r, 5));
      if (txt.indexOf('Total Amt') !== -1 || txt.indexOf('Subject to Brokerage') !== -1) { tot = r; break; }
    }
    if (tot == null) tot = 20;
    function rowValues(rr) {
      var out = [];
      for (var c = 1; c <= 8; c++) out.push(cloneValue(proto.getCell(rr, c).value));
      return out;
    }
    var tb0 = tableOf(proto);
    return {
      tableStyle: tb0 && tb0.table ? copyObj(tb0.table.style) : null,
      blank: styleRow(proto, FIRST),
      data: styleRow(proto, FIRST + 1),
      sum: [0,1,2,3,4,5,6].map(function (i) { return styleRow(proto, tot + i); }),
      sumVals: [0,1,2,3,4,5,6].map(function (i) { return rowValues(tot + i); }),
      foot: [styleRow(proto, tot + 9), styleRow(proto, tot + 10), styleRow(proto, tot + 11)],
      footVals: [rowValues(tot + 9), rowValues(tot + 10), rowValues(tot + 11)]
    };
  }

  function reorderSheets(wb, names) {
    var by = {};
    wb.worksheets.forEach(function (ws) { by[ws.name] = ws; });
    if (wb._worksheets) {
      var next = [undefined];
      names.forEach(function (n) { if (by[n]) next.push(by[n]); });
      wb._worksheets = next;
    }
  }

  async function buildWorkbook(ExcelJS, templateBuf, data) {
    var wb = new ExcelJS.Workbook();
    await wb.xlsx.load(templateBuf);
    var proto = wb.worksheets[0];
    var styles = captureStyles(proto);
    var keep = {};
    (data.sheets || []).forEach(function (s) { keep[s.name] = s; });
    (data.sheets || []).forEach(function (s) {
      if (!wb.getWorksheet(s.name)) copySheet(wb, proto, s.name);
    });
    wb.worksheets.slice().forEach(function (ws) {
      if (!keep[ws.name]) wb.removeWorksheet(ws.id);
    });
    reorderSheets(wb, (data.sheets || []).map(function (s) { return s.name; }));
    (data.sheets || []).forEach(function (s) { fillSheet(wb.getWorksheet(s.name), s, data, styles); });
    wb.calcProperties = wb.calcProperties || {};
    wb.calcProperties.fullCalcOnLoad = true; // Excel recalculates every formula when the file opens
    var out = await wb.xlsx.writeBuffer();
    return out;
  }

  function loadExcelJS() {
    if (root.ExcelJS) return Promise.resolve(root.ExcelJS);
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = 'js/vendor/exceljs.min.js';
      s.onload = function () { root.ExcelJS ? res(root.ExcelJS) : rej(new Error('Excel library did not load')); };
      s.onerror = function () { rej(new Error('Could not load the Excel library.')); };
      document.head.appendChild(s);
    });
  }
  function loadTemplate(url) {
    return fetch(url || BLANK_TEMPLATE, { cache: 'reload' }).then(function (r) {
      if (!r.ok) throw new Error('Could not load the Nordic invoice template.');
      return r.arrayBuffer();
    });
  }

  /* ---------- presentation report (HTML, print-to-PDF) ---------- */
  function money(n) {
    if (n == null || n === '') return '—';
    var v = +n, sign = v < 0 ? '-' : '';
    return sign + '$' + Math.abs(v).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function moneyShort(n) { // $164.8k for the narrow bar labels on a phone
    var v = +n || 0, a = Math.abs(v);
    return (v < 0 ? '-' : '') + '$' + (a >= 1000 ? (a / 1000).toFixed(a >= 100000 ? 0 : 1) + 'k' : a.toFixed(0));
  }
  function nfmt(n, d) {
    if (n == null || n === '') return '—';
    return (+n).toLocaleString('en-CA', { maximumFractionDigits: d == null ? 0 : d });
  }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

  function hbar(items, max, color) {
    max = max || Math.max.apply(null, items.map(function (x) { return +x.value || 0; })) || 1;
    return '<div class="bars">' + items.map(function (x) {
      var pct = Math.max(0.4, 100 * ((+x.value || 0) / max));
      return '<div class="bar-row"><span class="bar-lab">' + esc(x.label) + '</span>' +
        '<span class="bar-track"><span class="bar-fill" style="width:' + pct + '%;background:' + (x.color || color || '#ac322e') + '"></span></span>' +
        '<span class="bar-val">' + money(x.value) + '</span></div>';
    }).join('') + '</div>';
  }
  function colStack(months, keys, colors, moneyVals) {
    var max = 0;
    months.forEach(function (m) {
      var s = 0; keys.forEach(function (k) { s += +m[k] || 0; });
      if (s > max) max = s;
    });
    max = max || 1;
    return '<div class="cols">' + months.map(function (m) {
      var inner = keys.map(function (k, i) {
        var h = 100 * ((+m[k] || 0) / max);
        return '<span class="col-seg" style="height:' + h + '%;background:' + colors[i] + '" title="' + esc(k) + '"></span>';
      }).join('');
      var total = 0; keys.forEach(function (k) { total += +m[k] || 0; });
      return '<div class="col"><div class="col-stack">' + inner + '</div><div class="col-lab">' + esc(m.label) + '</div><div class="col-n">' + (moneyVals ? '<span class="n-full">' + money(total) + '</span><span class="n-short">' + moneyShort(total) + '</span>' : nfmt(total)) + '</div></div>';
    }).join('') + '</div>';
  }
  function donut(items, colors) {
    var total = items.reduce(function (s, x) { return s + (+x.value || 0); }, 0) || 1;
    var acc = 0, stops = items.map(function (x, i) {
      var a = acc, b = acc + 100 * ((+x.value || 0) / total); acc = b;
      return (colors[i % colors.length] + ' ' + a.toFixed(2) + '% ' + b.toFixed(2) + '%');
    }).join(',');
    return '<div class="donut-wrap"><div class="donut" style="background:conic-gradient(' + stops + ')"></div><ul class="donut-leg">' +
      items.map(function (x, i) {
        return '<li><i style="background:' + colors[i % colors.length] + '"></i>' + esc(x.label) + ' <b>' + money(x.value) + '</b></li>';
      }).join('') + '</ul></div>';
  }

  function reportHtml(model) {
    model = model || {};
    var c = model.colors || { red: '#ac322e', dark: '#2b2b2b', grey: '#6b6b6b', bg: '#f4f2f0', mid: '#8a4a47' };
    var pal = ['#ac322e','#2b2b2b','#8a4a47','#c47a4a','#5c6b73','#3d5a45','#6b4f71','#4a5d8a','#7a6a3a','#888'];
    var k = model.kpis || {};
    var logo = model.logo ? '<img class="logo" src="' + model.logo + '" alt="Anarchy Logistics">' : '<div class="logo-ph">A</div>';
    var notes = (model.footnotes || []).map(function (t, i) { return '<p class="fn"><sup>' + (i + 1) + '</sup> ' + esc(t) + '</p>'; }).join('');
    function kpi(label, val, sub, foot) {
      return '<div class="kpi"><div class="k-lab">' + esc(label) + (foot ? '<sup>' + foot + '</sup>' : '') + '</div><div class="k-val">' + val + '</div>' + (sub ? '<div class="k-sub">' + esc(sub) + '</div>' : '') + '</div>';
    }
    function kpiFilled(val) {
      var s = String(val == null ? '' : val).replace(/<[^>]+>/g, '').trim();
      return !!s && s !== '—' && s !== '-';
    }
    function extraKpiHtml(list) {
      return (list || []).filter(function (x) { return kpiFilled(x.val); }).map(function (x) { return kpi(x.label, x.val, x.sub, x.foot); }).join('');
    }
    function brokerageText(rate) { return String(r2((+rate || 0) * 100)) + '%'; }
    function brokerageLabel(rates, amount, base) {
      var unique = [];
      (rates || []).forEach(function (x) { if (x != null && isFinite(+x) && unique.indexOf(+x) < 0) unique.push(+x); });
      if (unique.length > 1) {
        var effective = base ? (+amount || 0) / base : 0;
        return { label: 'Brokerage', sub: brokerageText(effective) + ' effective (' + unique.sort(function (a, b) { return a - b; }).map(brokerageText).join(', ') + ')' };
      }
      var rate = unique.length ? unique[0] : (k.brokeragePct != null ? +k.brokeragePct : 0.16);
      return { label: 'Brokerage ' + brokerageText(rate), sub: '' };
    }
    var brOff = brokerageLabel(k.brokerageRates, k.brokerage, (+k.gross || 0) + (+k.other || 0));
    var brOn = brOff;
    if (model.fsc) {
      var onPct = model.fsc.pct != null ? +model.fsc.pct : (k.brokeragePct != null ? +k.brokeragePct : 0.16);
      var offRates = k.brokerageRates || [];
      var nominal = offRates.length === 1 ? +offRates[0] : (k.brokeragePct != null ? +k.brokeragePct : 0.16);
      // Rounded monthly totals can make the derived FSC-on rate differ by a tiny fraction.
      brOn = brokerageLabel(offRates.length === 1 && Math.abs(onPct - nominal) < 0.00005 ? offRates : (offRates.length > 1 ? offRates : [onPct]),
        model.fsc.brokerageIncl, (+k.gross || 0) + (+k.other || 0) + (+model.fsc.amount || 0));
    }
    var sameBr = !model.fsc || (brOff.label === brOn.label && brOff.sub === brOn.sub);
    var brokerageHead = sameBr ? '<div class="k-lab">' + esc(brOff.label) + '</div>' :
      '<div class="k-lab fsc-off-only">' + esc(brOff.label) + '</div><div class="k-lab fsc-only">' + esc(brOn.label) + '</div>';
    var brokerageSub = sameBr ? (brOff.sub ? '<div class="k-sub">' + esc(brOff.sub) + '</div>' : '') :
      (brOff.sub ? '<div class="k-sub fsc-off-only">' + esc(brOff.sub) + '</div>' : '') + (brOn.sub ? '<div class="k-sub fsc-only">' + esc(brOn.sub) + '</div>' : '');

    var heat = model.heat || [];
    var months = model.monthCols || [];
    var heatHead = '<th>Customer</th>' + months.map(function (m) { return '<th>' + esc(m) + '</th>'; }).join('') + '<th>Total</th>';
    var heatBody = heat.map(function (row) {
      return '<tr><td>' + esc(row.customer) + '</td>' + (row.vals || []).map(function (v) { return '<td class="num">' + (v == null || v === 0 ? '—' : money(v)) + '</td>'; }).join('') + '<td class="num"><b>' + money(row.total) + '</b></td></tr>';
    }).join('');
    var hasInv = (model.payments || []).some(function (p) { return p.invNos != null; });
    var pays = (model.payments || []).map(function (p) {
      return '<tr><td>' + esc(p.month) + '</td>' + (hasInv ? '<td>' + esc(p.invNos || '—') + '</td>' : '') + '<td>' + esc(p.invoiceDate || '—') + '</td><td>' + esc(p.paidDate || '—') + '</td><td class="num">' + money(p.invoiced) + '</td><td class="num">' + money(p.deductions) + '</td><td class="num">' + (p.paid == null ? '<span class="pending">' + esc(p.status && p.status !== 'Paid' ? p.status : 'Pending') + '</span>' : money(p.paid)) + '</td></tr>';
    }).join('');
    var dark = !!model.dark;
    if (dark) c = { red: '#e07a76', dark: '#f2f2f2', grey: '#b7b1ad', bg: '#1b1b1b', mid: '#c47a4a' };
    var trucks = hbar(model.byTruck || [], null, c.dark);
    var drivers = hbar(model.byDriver || [], null, c.red);
    return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(model.title || 'Billing report') + '</title>' +
      '<style>' +
      '@page{size:landscape;margin:9mm}*{box-sizing:border-box}' +
      'body{margin:0;background:' + c.bg + ';color:' + c.dark + ';font:11px/1.4 "Aptos",Calibri,Segoe UI,sans-serif}' +
      '.page{padding:10px 16px 8px;max-width:1400px;margin:0 auto}' +
      'header.top{display:flex;align-items:center;gap:16px;border-bottom:4px solid ' + c.red + ';padding-bottom:12px;margin-bottom:14px}' +
      '.logo{width:64px;height:64px;object-fit:contain;background:#2b2b2b;border-radius:6px;padding:4px}' +
      '.logo-ph{width:64px;height:64px;background:#2b2b2b;color:#fff;border-radius:6px;display:flex;align-items:center;justify-content:center;font:700 28px/1 Aptos,sans-serif}' +
      'h1{margin:0;font-size:22px;color:' + c.dark + '} .sub{color:' + c.grey + ';margin-top:2px}' +
      '.brand{margin-left:auto;text-align:right;font-weight:700;color:' + c.red + ';letter-spacing:.04em}' +
      '.kpis{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin:8px 0 10px}' +
      '.kpi{background:' + (dark ? '#2b2b2b' : '#fff') + ';border:1px solid ' + (dark ? '#3d3d3d' : '#e2ddd9') + ';border-top:3px solid ' + c.red + ';padding:8px 10px}' +
      '.k-lab{font-size:10px;text-transform:uppercase;letter-spacing:.04em;color:' + c.grey + '} .k-val{font-size:16px;font-weight:700;margin-top:2px} .k-sub{font-size:10px;color:' + c.grey + '}' +
      '.grid{display:grid;grid-template-columns:1.2fr .8fr;gap:10px;margin-bottom:8px}' +
      '.card{background:' + (dark ? '#2b2b2b' : '#fff') + ';border:1px solid ' + (dark ? '#3d3d3d' : '#e2ddd9') + ';padding:12px 14px} h2{margin:0 0 10px;font-size:13px;color:' + c.red + ';text-transform:uppercase;letter-spacing:.05em}' +
      '.bars{display:flex;flex-direction:column;gap:5px}' +
      '.bar-row{display:grid;grid-template-columns:120px 1fr 90px;gap:8px;align-items:center}' +
      '.bar-lab{text-align:right;font-size:10px} .bar-track{height:10px;background:#eee;position:relative}' +
      '.bar-fill{display:block;height:100%} .bar-val{font-size:10px;text-align:right;font-variant-numeric:tabular-nums}' +
      '.cols{display:flex;align-items:flex-end;gap:14px;height:150px;padding:0 8px}' +
      '.col{flex:1;display:flex;flex-direction:column;align-items:center;height:100%;justify-content:flex-end}' +
      '.col-stack{width:42px;height:110px;display:flex;flex-direction:column-reverse;background:#f0eeeb}' +
      '.col-seg{width:100%;display:block} .col-lab{margin-top:4px;font-size:10px} .col-n{font-size:9px;color:' + c.grey + '}' +
      '.donut-wrap{display:flex;gap:16px;align-items:center}' +
      '.donut{width:120px;height:120px;border-radius:50%;background:#ddd;mask:radial-gradient(transparent 52%,#000 53%);-webkit-mask:radial-gradient(transparent 52%,#000 53%)}' +
      '.donut-leg{list-style:none;margin:0;padding:0;font-size:11px} .donut-leg li{display:flex;gap:6px;align-items:center;margin:3px 0} .donut-leg i{width:9px;height:9px;display:inline-block}' +
      'table{width:100%;border-collapse:collapse;font-size:10px} th,td{padding:4px 6px;border-bottom:1px solid #eee;text-align:left} th{color:' + c.grey + ';font-weight:600} td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}' +
      '.split{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:8px}' +
      'footer{margin-top:10px;border-top:1px solid #ddd;padding-top:8px;color:' + c.grey + ';font-size:9px}' +
      '.fn{margin:2px 0} .pending{color:' + c.red + ';font-weight:700} .mark{color:' + c.red + '}' +
      '.n-short{display:none}' +
      '@media (max-width:700px){.kpis{grid-template-columns:repeat(2,1fr)!important}.grid,.split{grid-template-columns:1fr!important}.page{padding:8px}.bar-row{grid-template-columns:90px 1fr 74px}table{font-size:9px}.card{overflow-x:auto}.cols{gap:3px;padding:0}.col-stack{width:100%;max-width:30px}.col-lab{font-size:9px}.col-n{font-size:9px}.n-full{display:none}.n-short{display:inline}}' +
      '.fsc-only{display:none}body.fsc-on .fsc-only{display:grid}body.fsc-on .card.fsc-only,body.fsc-on .kpi.fsc-only{display:block}body.fsc-on .k-lab.fsc-only,body.fsc-on .k-val.fsc-only,body.fsc-on .k-sub.fsc-only{display:block}body.fsc-on .fsc-off-only{display:none}.fsc-btn{white-space:nowrap;margin-top:6px;border:1px solid #ac322e;background:' + (dark ? '#2b2b2b' : '#fff') + ';color:#ac322e;border-radius:6px;padding:4px 10px;font-weight:700;cursor:pointer}body.fsc-on .fsc-btn{background:#ac322e;color:#fff}.brand{text-align:right}' +
      '@media print{body{background:#fff}.page{padding:0} .kpi,.card{break-inside:avoid} .grid,.split,.kpis{break-inside:auto}}' +
      '</style></head><body><div class="page"><header class="top">' + logo +
      '<div><h1>' + esc(model.title || 'Billing report') + '</h1><div class="sub">' + esc(model.subtitle || '') + '</div></div>' +
      '<div class="brand">ANARCHY LOGISTICS LTD.<div class="sub" style="font-weight:400">Confidential — owner / lender</div>' +
        (model.fsc ? '<button type="button" class="fsc-btn" id="fsc-toggle" aria-pressed="false" onclick="var on=document.body.classList.toggle(\'fsc-on\');this.setAttribute(\'aria-pressed\',on?\'true\':\'false\');this.textContent=on?\'FSC: on\':\'FSC: off\'">FSC: off</button>' : '') +
        '</div></header>' +
      '<section class="kpis">' +
        kpi('Billed', money(k.gross), 'Line-haul + wait', k.grossFoot) +
        (model.fsc ? kpi('FSC', money(model.fsc.amount), 'Once per ticket') : '') +
        '<div class="kpi">' + brokerageHead +
          '<div class="k-val fsc-off-only">' + money(k.brokerage) + '</div>' +
          (model.fsc ? '<div class="k-val fsc-only">' + money(model.fsc.brokerageIncl) + '</div>' : '') +
          brokerageSub +
        '</div>' +
        '<div class="kpi"><div class="k-lab">GST</div>' +
          '<div class="k-val fsc-off-only">' + money(k.gst) + '</div>' +
          (model.fsc ? '<div class="k-val fsc-only">' + money(model.fsc.gstIncl) + '</div>' : '') +
          '<div class="k-sub">5%</div>' +
        '</div>' +
        '<div class="kpi"><div class="k-lab">Total due</div>' +
          '<div class="k-val fsc-off-only">' + money(k.totalDue) + '</div>' +
          (model.fsc ? '<div class="k-val fsc-only">' + money(model.fsc.dueIncl) + '</div>' : '') +
          ((+k.chain || 0) ? '<div class="k-sub">Includes chain-ups ' + money(k.chain) + '</div>' : '') +
        '</div>' +
        (k.netPaid != null ? kpi('Net paid', money(k.netPaid), k.netNote || 'After Nordic deductions', k.netFoot) : '') +
      '</section>' +
      (model.fsc && (model.fsc.byCustomer || []).length ? '<div class="card fsc-only" id="fsc-by-customer" style="margin-bottom:12px"><h2>FSC by client</h2><table><thead><tr><th>Client</th><th>FSC %</th><th class="num">Tickets</th><th class="num">Line-haul + wait</th><th class="num">FSC</th></tr></thead><tbody>' +
          model.fsc.byCustomer.map(function (row) { return '<tr><td>' + esc(row.customer) + '</td><td>' + esc(row.pcts) + '</td><td class="num">' + row.tickets + '</td><td class="num">' + money(row.base) + '</td><td class="num">' + money(row.fsc) + '</td></tr>'; }).join('') +
          '<tr><td><b>Total</b></td><td></td><td class="num"><b>' + (model.fsc.tickets || 0) + '</b></td><td></td><td class="num"><b>' + money(model.fsc.amount) + '</b></td></tr>' +
          '</tbody></table><p class="k-sub">Each ticket\'s saved FSC, or the client card in effect on the ticket date. Counted once.</p></div>'
        : '') +
      '<div class="kpis">' +
        kpi('Tickets', nfmt(k.tickets), 'Approved only') +
        kpi('Hours', nfmt(k.hours, 2) + ' h') +
        kpi('m³', nfmt(k.m3, 1)) +
        (k.deductions == null ? '' : kpi('Nordic deductions', money(k.deductions), k.deductNote || 'Tracker, fuel +5%, admin 15%')) +
        extraKpiHtml(model.extraKpis) +
      '</div>' +
      '<div class="grid"><div class="card"><h2>' + esc(model.customerTitle || 'Revenue by customer (lines, Jul–Oct 2026)') + '</h2>' +
        donut(model.byCustomer || [], pal) + '</div>' +
        '<div class="card"><h2>Revenue by month (lines + wait)</h2>' +
        colStack(model.byMonth || [], ['lines','wait','chain'], [c.red, c.dark, '#c47a4a'], true) +
        '<p class="k-sub">FSC not included — Anarchy submits FSC rows with a blank rate.</p></div></div>' +
      '<div class="grid"><div class="card"><h2>Where each dollar goes (as submitted)</h2>' +
        hbar(model.waterfall || [], null, c.red) +
        '<p class="k-sub">' + esc(model.balanceNote || 'Net paid uses Nordic’s month-end invoice (tracker / fuel / admin). October 2026 payment is not on file yet.') + '</p></div>' +
        '<div class="card"><h2>Line-haul / wait / chain-up split</h2>' +
        colStack(model.split || model.byMonth || [], ['lines','wait','chain'], [c.dark, c.red, '#c47a4a'], true) +
        '</div></div>' +
      '<div class="card" style="margin-bottom:12px"><h2>Customer × month (line $)</h2><table><thead><tr>' + heatHead + '</tr></thead><tbody>' + heatBody + '</tbody></table></div>' +
      '<div class="split"><div class="card"><h2>' + esc(model.truckTitle || 'By truck (Oct 2026 subject-to-brokerage)') + '</h2>' + trucks + '</div>' +
        '<div class="card"><h2>' + esc(model.driverTitle || 'By driver (Oct 2026 line + wait)') + '</h2>' + drivers + '</div></div>' +
      (model.filtered ? '' : '<div class="card"><h2>Payment timeline</h2><table><thead><tr><th>Work month</th>' + (hasInv ? '<th>Invoices</th>' : '') + '<th>Invoice date</th><th>Paid (~15th, ≈45 days)</th><th class="num">Invoice total due</th><th class="num">Nordic deductions</th><th class="num">Net paid</th></tr></thead><tbody>' + pays + '</tbody></table></div>') +
      '<footer><p>' + esc(model.sourceNote || 'Source: Anarchy Fleet App tickets, approved only, and the submitted Nordic contractor invoices for Jul–Oct 2026. FSC shown only where Nordic’s % is on file (none on these submissions). Figures that depend on an unknown are footnoted.') + '</p>' + notes +
      '<p>Anarchy Logistics Ltd. · 9716 62 Ave, Grande Prairie, AB  ·  Generated for internal review — not a tax invoice.</p></footer></div></body></html>';
  }


  /* ---------- submitted-invoice reference (Jul–Oct 2026) + AR paid ---------- */
  var SUBMITTED_MONTHS = [
    { month: '2026-07', label: 'Jul', lines: 175500.81, wait: 5092.5, chain: 0, subject: 180593.31, brokerage: 28894.93, gst: 7584.92, due: 159283.30 },
    { month: '2026-08', label: 'Aug', lines: 305537.93, wait: 10400.0, chain: 300.0, subject: 315937.93, brokerage: 50550.07, gst: 13284.39, due: 278972.26 },
    { month: '2026-09', label: 'Sep', lines: 231496.48, wait: 7187.5, chain: 1050.0, subject: 238683.98, brokerage: 38189.44, gst: 10077.23, due: 211621.77 },
    { month: '2026-10', label: 'Oct', lines: 209536.80, wait: 4650.0, chain: 300.0, subject: 214186.80, brokerage: 34269.89, gst: 9010.85, due: 189227.76 }
  ];
  var SUBMITTED_CUSTOMERS = [
    { customer: 'Kelt', vals: [41762.0, 68814.5, 121390.6, 94850.0], total: 326817.1 },
    { customer: 'Whitecap', vals: [61151.5, 96222.9, 56611.5, 47710.0], total: 261695.9 },
    { customer: 'Arc', vals: [22274.56, 119553.28, 2266.88, 7392.0], total: 151486.72 },
    { customer: 'CNRL', vals: [0, 2960.0, 25622.5, 50227.5], total: 78810.0 },
    { customer: 'Advantage', vals: [13027.75, 11632.25, 2460.0, 7922.3], total: 35042.3 },
    { customer: 'Ovintiv', vals: [13530.0, 3690.0, 8200.0, 1435.0], total: 26855.0 },
    { customer: 'Horizon North', vals: [20102.5, 0, 0, 0], total: 20102.5 },
    { customer: 'CSV', vals: [2255.0, 0, 8712.5, 0], total: 10967.5 },
    { customer: 'Cenovus', vals: [0, 2665.0, 1332.5, 0], total: 3997.5 },
    { customer: 'Absolute - Whitecap', vals: [0, 0, 2800.0, 0], total: 2800.0 },
    { customer: 'Aquatera - Whitecap', vals: [0, 0, 2100.0, 0], total: 2100.0 },
    { customer: 'Alta Gas', vals: [1397.5, 0, 0, 0], total: 1397.5 }
  ];
  var AR_PAYMENTS = [
    { month: 'Jul 2026', workMonth: '2026-07', invoiceDate: '1 Aug 2026', paidDate: '15 Sep 2026', invoiced: 159283.30, deductions: 26679.83, paid: 135280.12 },
    { month: 'Aug 2026', workMonth: '2026-08', invoiceDate: '1 Sep 2026', paidDate: '15 Oct 2026', invoiced: 278972.26, deductions: 50035.60, paid: 256604.86 },
    { month: 'Sep 2026', workMonth: '2026-09', invoiceDate: '1 Oct 2026', paidDate: '15 Nov 2026', invoiced: 211621.77, deductions: 46283.56, paid: 203133.20 },
    { month: 'Oct 2026', workMonth: '2026-10', invoiceDate: '1 Nov 2026', paidDate: null, invoiced: 189227.76, deductions: null, paid: null }
  ];
  var INVOICE_STORE = 'anarchy-nordic-next-invoice';

  function summarizeSheets(data) {
    var byTruck = [], byDriver = {}, byCust = {}, tickets = 0, m3 = 0, hours = 0, waitH = 0, chainN = 0;
    var lines = 0, wait = 0, chain = 0, fsc = 0, other = 0;
    (data.sheets || []).forEach(function (sh) {
      var tLine = 0, tWait = 0, tChain = 0, seen = {};
      (sh.rows || []).forEach(function (row) {
        if (!row || !row.customer) return;
        var u = +row.units || 0, rate = row.rate, amt = (rate == null || rate === '') ? 0 : u * (+rate);
        var c = row.customer, d = row.driver;
        if (c === 'Wait Time') { wait += amt; tWait += amt; waitH += u; if (d) byDriver[d] = (byDriver[d] || 0) + amt; }
        else if (c === 'Chain Up') { chain += amt; tChain += amt; chainN += u; }
        else if (c === 'Fuel Surcharge') { /* FSC is kept apart from Gross billed (lines + wait) */ fsc += amt; }
        else if (row.other) { other += amt; }
        else {
          lines += amt; tLine += amt; byCust[c] = (byCust[c] || 0) + amt;
          if (d) byDriver[d] = (byDriver[d] || 0) + amt;
          if (rate != null && +rate < 80) m3 += u; else hours += u;
          if (row.ticket != null && row.ticket !== '' && !seen[row.ticket]) { seen[row.ticket] = 1; tickets += 1; }
        }
      });
      if (sh.invoice_no) byTruck.push({ label: sh.name, value: r2(tLine + tWait), dueNote: r2(tLine + tWait + tChain) });
    });
    var drivers = Object.keys(byDriver).map(function (k) { return { label: k, value: r2(byDriver[k]) }; })
      .sort(function (a, b) { return b.value - a.value; });
    byTruck.sort(function (a, b) { return b.value - a.value; });
    return { tickets: tickets, m3: r2(m3), hours: r2(hours), waitHours: r2(waitH), chainCount: chainN,
      lines: r2(lines), wait: r2(wait), chain: r2(chain), other: r2(other), fsc: r2(fsc),
      gross: r2(lines + wait), subject: r2(lines + wait + fsc), byTruck: byTruck, byDriver: drivers,
      byCustomer: Object.keys(byCust).map(function (k) { return { customer: k, value: r2(byCust[k]) }; }) };
  }

  function ticketInPick(t, opts) {
    opts = opts || {};
    if (!t || t.deleted) return false;
    if (t.status && t.status !== 'approved') return false;
    var monthOf = opts.monthOf || function (x) { return String(x.ticket_date || '').slice(0, 7); };
    var ym = monthOf(t);
    if (opts.month && opts.month !== 'all' && ym !== opts.month) return false;
    if ((!opts.month || opts.month === 'all') && opts.year && String(ym || '').slice(0, 4) !== String(opts.year)) return false;
    return true;
  }

  function billingKpis(sum, pct) {
    pct = pct == null ? 0.16 : +pct;
    var gross = r2((sum && sum.lines || 0) + (sum && sum.wait || 0));
    var other = r2(sum && sum.other || 0);
    var chain = r2(sum && sum.chain || 0);
    var fsc = r2(sum && sum.fsc || 0);
    var brokerage = r2((gross + other) * pct);
    var after = r2(gross + other - brokerage);
    var gst = r2((after + chain) * 0.05);
    var totalDue = r2(after + chain + gst);
    var brokerageOn = r2((gross + other + fsc) * pct);
    var afterOn = r2(gross + other + fsc - brokerageOn);
    var gstOn = r2((afterOn + chain) * 0.05);
    var dueOn = r2(afterOn + chain + gstOn);
    return {
      gross: gross, other: other, chain: chain, fsc: fsc, brokeragePct: pct,
      brokerage: brokerage, gst: gst, totalDue: totalDue,
      brokerageOn: brokerageOn, gstOn: gstOn, dueOn: dueOn,
      loadsAmount: r2(gross + chain + other + fsc)
    };
  }

  function billingFromTickets(tickets, opts) {
    opts = opts || {};
    var byTruck = {}, byDriver = {}, byCust = {}, fscBy = {};
    var ticketsN = 0, m3 = 0, hours = 0, waitH = 0, chainN = 0;
    var lines = 0, wait = 0, chain = 0, other = 0, fsc = 0, loads = 0;
    var unitNo = opts.unitNumber || function (id) { return id; };
    var driverNm = opts.driverName || function (id, snap) { return snap || ''; };
    (tickets || []).forEach(function (t) {
      if (!ticketInPick(t, opts)) return;
      var a = pricedFor(t, opts);
      if (!hasMainRate(a && a.rates)) return;
      ticketsN += 1;
      m3 += +t.volume_m3 || 0; hours += +t.hours || 0; waitH += +t.wait_hours || 0; chainN += +t.chain_ups || 0;
      var line = r2((a.vol || 0) + (a.hr || 0));
      lines = r2(lines + line); wait = r2(wait + (a.wait || 0)); chain = r2(chain + (a.chain || 0));
      other = r2(other + (a.other || 0)); fsc = r2(fsc + (a.fsc || 0)); loads = r2(loads + (a.total || 0));
      var truck = unitNo(t.unit_id) || '(no truck)';
      byTruck[truck] = r2((byTruck[truck] || 0) + line + (a.wait || 0));
      var drv = firstName(driverNm(t.driver_id, t.driver_name));
      if (drv) byDriver[drv] = r2((byDriver[drv] || 0) + line + (a.wait || 0));
      var cust = (opts.customerOf && opts.customerOf(t)) || nordicCustomer(t.customer) || '(no customer)';
      byCust[cust] = r2((byCust[cust] || 0) + line);
      var pct = a.rates && a.rates.fsc_type === 'percent' && a.rates.fsc_value != null ? +a.rates.fsc_value : null;
      var row = fscBy[cust] || (fscBy[cust] = { customer: cust, tickets: 0, base: 0, fsc: 0, pctSet: {} });
      row.tickets += 1; row.base = r2(row.base + line + (a.wait || 0)); row.fsc = r2(row.fsc + (a.fsc || 0));
      if (pct != null) row.pctSet[r2(pct)] = 1;
    });
    var k = billingKpis({ lines: lines, wait: wait, chain: chain, other: other, fsc: fsc }, opts.brokerage_pct);
    return {
      tickets: ticketsN, m3: r2(m3), hours: r2(hours), waitHours: r2(waitH), chainCount: chainN,
      lines: r2(lines), wait: r2(wait), chain: r2(chain), other: r2(other), fsc: r2(fsc),
      gross: k.gross, loadsAmount: loads, subject: r2(lines + wait + fsc),
      brokerage: k.brokerage, gst: k.gst, totalDue: k.totalDue,
      brokerageOn: k.brokerageOn, gstOn: k.gstOn, dueOn: k.dueOn, brokeragePct: k.brokeragePct,
      byTruck: Object.keys(byTruck).map(function (n) { return { label: n, value: byTruck[n] }; }).sort(function (a, b) { return b.value - a.value; }),
      byDriver: Object.keys(byDriver).map(function (n) { return { label: n, value: byDriver[n] }; }).sort(function (a, b) { return b.value - a.value; }),
      byCustomer: Object.keys(byCust).map(function (n) { return { customer: n, value: byCust[n] }; }),
      fscByCustomer: Object.keys(fscBy).map(function (n) {
        var c = fscBy[n];
        return { customer: c.customer, tickets: c.tickets, base: c.base, fsc: c.fsc, pcts: Object.keys(c.pctSet).map(Number).sort(function (a, b) { return a - b; }).map(function (p) { return p + '%'; }).join(', ') || '—' };
      }).sort(function (a, b) { return b.fsc - a.fsc; })
    };
  }

  var SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function monthTitle(ym) {
    var m = /^(\d{4})-(\d{2})$/.exec(ym || '');
    return m ? (MONTHS_EN[+m[2] - 1] + ' ' + m[1]) : String(ym || '');
  }

  /* Past months imported from the Nordic invoice workbooks (fleet_39): same report, filled from the imported tickets with their own rates
     (customers, trucks, drivers) and from the imported invoices (totals as submitted, invoice numbers, FSC as typed, paid status). */
  function shortDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    return m ? (+m[3]) + ' ' + MONTHS_EN[+m[2] - 1].slice(0, 3) + ' ' + m[1] : null;
  }
  function historyReportModel(opts, H) {
    var month = opts.month, sum = opts.summary || {};
    var hf = H.months.filter(function (x) { return x.month === month; })[0] || null;
    var pct = hf && hf.subject && hf.brokerage != null ? hf.brokerage / hf.subject : 0.16;
    var gross = hf && hf.subject != null ? hf.subject : sum.subject;
    var notes = [], noteIx = {};
    function note(key, text) { notes.push(text); noteIx[key] = notes.length; }
    var fscMonths = H.months.filter(function (x) { return x.fscN; });
    if (fscMonths.length) {
      var fn = fscMonths.reduce(function (n, x) { return n + x.fscN; }, 0), fa = fscMonths.reduce(function (n, x) { return n + (x.fscAmount || 0); }, 0);
      note('fsc', 'Fuel surcharge is shown only where Anarchy typed a % on the workbook (' + fscMonths.map(function (x) { return x.label; }).join(', ') + ': ' + fn + ' tickets, ' + money(fa) + '). It is not in the totals above; Nordic sets the final % when it approves. Every other month was submitted with a blank FSC rate.');
    } else note('fsc', 'Fuel surcharge rows were submitted with a blank rate, so FSC dollars are not in these totals. Nordic’s FSC % is not on file.');
    if (hf && !hf.detail) note('nodetail', 'No ticket detail for ' + monthTitle(month) + ': the invoice workbook was not available, so only the invoice-level figures from Nordic are shown. Customer, truck and driver breakdowns are not available for this month.');
    if (hf && hf.approved != null && hf.due != null && Math.abs(hf.approved - hf.due) >= 0.5) note('appr', 'Nordic’s approved copy of these invoices totals ' + money(hf.approved) + ' against ' + money(hf.due) + ' submitted (difference ' + money(hf.approved - hf.due) + ').');
    else if (hf && hf.approved != null && hf.due == null) note('appr', 'Nordic’s approved copy of these invoices totals ' + money(hf.approved) + '; the as-submitted totals are not on file.');
    if (hf && hf.detail && hf.subject != null && sum.subject != null && Math.abs(sum.subject - hf.subject) >= 0.5) note('gap', 'Ticket detail adds to ' + money(sum.subject) + ' (lines + wait) against ' + money(hf.subject) + ' on the invoices (difference ' + money(sum.subject - hf.subject) + '); the tickets are as imported, see their flags.');
    if (hf && hf.pay) {
      if (hf.pay.status === 'paid') note('pay', 'Nordic pays one EFT per work month, net of its month-end invoice' + (hf.pay.paidDate ? ' (paid ' + shortDate(hf.pay.paidDate) + ')' : '') + '.' + (hf.pay.note ? ' ' + hf.pay.note : ''));
      else note('pay', (hf.pay.note || 'No Nordic payment stub is on file for this month.'));
    } else if (hf) note('pay', 'No Nordic payment record for this month.');
    var ticketGross = sum.gross != null ? sum.gross : r2((sum.lines || 0) + (sum.wait || 0));
    var histGross = hf && (hf.lines != null || hf.wait != null) ? r2((hf.lines || 0) + (hf.wait || 0)) : (hf && hf.subject != null ? hf.subject : ticketGross);
    var liveK = (sum.totalDue != null && (sum.tickets || sum.lines || sum.wait)) ? sum : null;
    var k = {
      gross: liveK ? liveK.gross : histGross,
      brokerage: liveK ? liveK.brokerage : (hf && hf.brokerage != null ? hf.brokerage : r2((histGross || 0) * 0.16)), brokeragePct: pct,
      brokerageRates: liveK ? [liveK.brokeragePct != null ? +liveK.brokeragePct : +r2(pct * 100) / 100] :
        (hf && hf.brokerageRates && hf.brokerageRates.length ? hf.brokerageRates.slice() : [hf && hf.brokerageRate != null ? +hf.brokerageRate : +r2(pct * 100) / 100]),
      chain: hf && hf.chain != null ? hf.chain : sum.chain,
      other: sum.other || 0,
      gst: liveK ? liveK.gst : (hf && hf.gst != null ? hf.gst : (hf ? null : r2(((ticketGross || 0) * 0.84 + (sum.chain || 0)) * 0.05))),
      totalDue: liveK ? liveK.totalDue : (hf ? hf.due : (sum.totalDue != null ? sum.totalDue : null)),
      tickets: hf ? (hf.detail ? hf.tickets : null) : sum.tickets, // imported months: every ticket row (the live month counts distinct ticket numbers)
       m3: hf && !hf.detail ? null : sum.m3, hours: hf && !hf.detail ? null : sum.hours,
      netPaid: hf && hf.pay && hf.pay.status === 'paid' ? hf.pay.eft : null, deductions: hf && hf.pay && hf.pay.status === 'paid' ? hf.pay.monthEnd : null,
      grossFoot: noteIx.fsc, netFoot: noteIx.pay
    };
    k.netNote = hf ? (k.netPaid != null ? 'After Nordic month-end deductions' : (hf.pay && hf.pay.status !== 'paid' ? 'No payment stub on file' : 'Not on file')) : 'Not invoiced yet';
    var cols = H.detailMonths.slice(), labels = cols.map(function (m) { return SHORT[+m.slice(5, 7) - 1]; });
    var heat = H.customers.map(function (c) { return { customer: c.customer, vals: c.vals.slice(), total: c.total }; });
    var byMonth = H.months.filter(function (x) { return x.detail && x.lines != null; }).map(function (x) { return { label: x.label, lines: x.lines, wait: x.wait, chain: x.chain }; });
    if (!hf && (sum.lines || sum.wait || sum.chain)) { // the live month, from its approved tickets
      byMonth.push({ label: SHORT[+month.slice(5, 7) - 1], lines: sum.lines, wait: sum.wait, chain: sum.chain });
      labels.push(SHORT[+month.slice(5, 7) - 1]);
      var seen = {};
      (sum.byCustomer || []).forEach(function (x) {
        seen[x.customer] = 1; var row = heat.filter(function (h) { return h.customer === x.customer; })[0];
        if (!row) { row = { customer: x.customer, vals: cols.map(function () { return 0; }), total: 0 }; heat.push(row); }
        row.vals.push(x.value); row.total = r2(row.total + x.value);
      });
      heat.forEach(function (h) { if (h.vals.length < labels.length) h.vals.push(0); });
      heat.sort(function (a, b) { return b.total - a.total; });
    }
    var focusLabel = monthTitle(month);
    var truckItems = (sum.byTruck || []).map(function (t) {
      var no = hf && hf.invByUnit ? hf.invByUnit[t.label] : null;
      return no ? { label: t.label + ' · inv ' + no, value: t.value } : t;
    });
    var extra = [
      { label: 'Invoices', val: hf && hf.invRange ? esc(hf.invRange) : '—', sub: hf ? (hf.invoices + ' invoice' + (hf.invoices === 1 ? '' : 's') + ' · work month ' + monthTitle(month)) : 'Not invoiced yet' },
      { label: 'FSC as typed', val: hf && hf.fscAmount != null ? money(hf.fscAmount) : '—', sub: hf ? (hf.fscN ? hf.fscN + ' tickets · not in totals' : 'blank on the workbook') : '', foot: noteIx.fsc },
      { label: 'Payment', val: hf ? esc(hf.pay && hf.pay.status === 'paid' ? 'Paid ' + (shortDate(hf.pay.paidDate) || '') : (hf.pay ? 'No stub found' : 'No record')) : '—', sub: hf ? 'One EFT for the whole month' : '', foot: noteIx.pay }
    ];
    return {
      title: monthTitle(month) + ' billing report',
      subtitle: 'Anarchy Logistics Ltd.  ·  Nordic contractor invoices  ·  as submitted (FSC only as typed)',
      logo: opts.logo || '',
      kpis: k,
      extraKpis: extra,
      byCustomer: heat.map(function (c) { return { label: c.customer, value: c.total }; }),
      byMonth: byMonth,
      split: byMonth,
      waterfall: [
        { label: 'Line-haul', value: hf ? (hf.lines != null ? hf.lines : null) : sum.lines },
        { label: 'Wait time', value: hf ? (hf.wait != null ? hf.wait : null) : sum.wait },
        { label: 'Subject to brokerage', value: k.gross },
        { label: 'Less ' + r2(pct * 100) + '% brokerage', value: k.brokerage },
        { label: 'Chain-ups (kept)', value: k.chain },
        { label: 'GST 5%', value: k.gst },
        { label: 'Invoice total due', value: k.totalDue }
      ],
      heat: heat, monthCols: labels,
      byTruck: truckItems, byDriver: sum.byDriver || [],
      customerTitle: 'Revenue by customer (lines, ' + (H.detailMonths.length ? SHORT[+H.detailMonths[0].slice(5, 7) - 1] + '–' + SHORT[+H.detailMonths[H.detailMonths.length - 1].slice(5, 7) - 1] + ' ' + H.detailMonths[0].slice(0, 4) : '') + (!hf && labels.length > H.detailMonths.length ? ' + ' + monthTitle(month) : '') + ')',
      truckTitle: 'By truck (' + focusLabel + ' subject-to-brokerage)', driverTitle: 'By driver (' + focusLabel + ' line + wait)',
      balanceNote: k.netPaid != null ? 'Net paid is the one EFT Nordic made for ' + focusLabel + ', after its month-end invoice (tracker / fuel / admin).' : 'Net paid is not on file for ' + focusLabel + '.',
      sourceNote: 'Source: Anarchy Fleet App tickets, approved only, and the Nordic contractor invoices for Jan–Oct 2026 as Anarchy submitted them (February at invoice level only). FSC is shown only where Anarchy typed a % on the workbook. Figures that depend on an unknown are footnoted.',
      payments: H.months.map(function (x) {
        return { month: SHORT[+x.month.slice(5, 7) - 1] + ' ' + x.month.slice(0, 4), workMonth: x.month, invoiceDate: shortDate(x.invDate), paidDate: x.pay && x.pay.status === 'paid' ? shortDate(x.pay.paidDate) : null,
          invoiced: x.due, deductions: x.pay && x.pay.status === 'paid' ? x.pay.monthEnd : null, paid: x.pay && x.pay.status === 'paid' ? x.pay.eft : null, invNos: x.invRange, status: x.pay ? (x.pay.status === 'paid' ? 'Paid' : 'No stub found') : 'No record' };
      }),
      footnotes: notes
    };
  }

  function reportModel(opts) {
    opts = opts || {};
    var month = opts.month || '2026-10';
    if (opts.history && opts.history.months && opts.history.months.length) return historyReportModel(Object.assign({}, opts, { month: month }), opts.history);
    var focus = SUBMITTED_MONTHS.filter(function (x) { return x.month === month; })[0];
    var sum = opts.summary || {};
    var live = billingKpis({ lines: sum.lines, wait: sum.wait, chain: sum.chain, other: sum.other, fsc: sum.fsc }, 0.16);
    var k = {
      gross: focus ? r2((focus.lines || 0) + (focus.wait || 0)) : (sum.gross != null ? sum.gross : live.gross),
      brokerage: focus ? focus.brokerage : (sum.brokerage != null ? sum.brokerage : live.brokerage),
      brokeragePct: 0.16,
      brokerageRates: [!focus && sum.brokerage != null && sum.brokeragePct != null ? +sum.brokeragePct : 0.16],
      chain: focus ? focus.chain : sum.chain,
      other: sum.other || 0,
      gst: focus ? focus.gst : (sum.gst != null ? sum.gst : live.gst),
      totalDue: focus ? focus.due : (sum.totalDue != null ? sum.totalDue : live.totalDue),
      tickets: sum.tickets, m3: sum.m3, hours: sum.hours
    };
    var pay = AR_PAYMENTS.filter(function (p) { return p.workMonth === month; })[0];
    k.netPaid = pay ? pay.paid : null;
    k.deductions = pay ? pay.deductions : null;
    k.netNote = k.netPaid == null ? (focus ? 'October payment is not on file yet' : 'Not invoiced yet') : 'After Nordic month-end deductions';
    k.netFoot = k.netPaid == null ? 3 : 2;
    k.grossFoot = 1;
    var waterfall = [
      { label: 'Line-haul', value: focus ? focus.lines : sum.lines },
      { label: 'Wait time', value: focus ? focus.wait : sum.wait },
      { label: 'Subject to brokerage', value: k.gross },
      { label: 'Less 16% brokerage', value: k.brokerage },
      { label: 'Chain-ups (kept)', value: k.chain },
      { label: 'GST 5%', value: k.gst },
      { label: 'Invoice total due', value: k.totalDue }
    ];
    var footnotes = [
      'Fuel surcharge rows were submitted with a blank rate, so FSC dollars are not in these totals. Nordic’s FSC % for these months is not on file.',
      'AR / approved-copy totals include FSC and one July invoice (109) billed at 30% brokerage, so they do not match as-submitted total due.',
      'October 2026 has no Nordic month-end deduction invoice on file yet, so net paid and tracker / fuel / admin deductions are unknown.',
      'Invoice numbers on the October 2026 submission were 119 (C850), 120 (C856) and 121 (C900). Unused truck tabs were left at invoice 0.'
    ];
    return {
      title: monthTitle(month) + ' billing report',
      subtitle: 'Anarchy Logistics Ltd.  ·  Nordic contractor invoices  ·  as submitted (FSC excluded)',
      logo: opts.logo || '',
      kpis: k,
      byCustomer: SUBMITTED_CUSTOMERS.map(function (c) { return { label: c.customer, value: c.total }; }),
      byMonth: SUBMITTED_MONTHS.map(function (m) { return { label: m.label, lines: m.lines, wait: m.wait, chain: m.chain }; }),
      split: SUBMITTED_MONTHS.map(function (m) { return { label: m.label, lines: m.lines, wait: m.wait, chain: m.chain }; }),
      waterfall: waterfall,
      heat: SUBMITTED_CUSTOMERS.map(function (c) { return { customer: c.customer, vals: c.vals, total: c.total }; }),
      monthCols: ['Jul', 'Aug', 'Sep', 'Oct'],
      byTruck: sum.byTruck || opts.byTruck || [],
      byDriver: sum.byDriver || opts.byDriver || [],
      payments: AR_PAYMENTS,
      footnotes: footnotes
    };
  }

  function nextInvoiceNo(explicit) {
    if (explicit != null && explicit !== '') return +explicit;
    try {
      var n = +(typeof localStorage !== 'undefined' && localStorage.getItem(INVOICE_STORE));
      return n > 0 ? n : 122;
    } catch (e) { return 122; }
  }
  function saveNextInvoice(n) {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(INVOICE_STORE, String(n)); } catch (e) {}
  }
  function logoDataUri() {
    return fetch('img/logo.jpg', { cache: 'reload' }).then(function (r) { return r.ok ? r.arrayBuffer() : Promise.reject(); })
      .then(function (b) {
        var u = new Uint8Array(b), s = '';
        for (var i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
        return 'data:image/jpeg;base64,' + (typeof btoa === 'function' ? btoa(s) : Buffer.from(b).toString('base64'));
      }).catch(function () { return ''; });
  }
  function openHtml(html, filename, downloadFn) {
    try {
      var blob = new Blob([html], { type: 'text/html' });
      var url = URL.createObjectURL(blob);
      var w = typeof window !== 'undefined' ? window.open(url, '_blank') : null;
      if (!w && downloadFn) downloadFn(filename, html, 'text/html');
    } catch (e) {
      if (downloadFn) downloadFn(filename, html, 'text/html');
    }
  }

  function closeExportDialog() {
    var el = typeof document !== 'undefined' && document.getElementById('lt-nordic-dialog');
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }
  function ensureDialogStyle() {
    if (typeof document === 'undefined' || document.getElementById('lt-nordic-dialog-css')) return;
    var css = document.createElement('style');
    css.id = 'lt-nordic-dialog-css';
    css.textContent = '#lt-nordic-dialog{position:fixed;inset:0;z-index:80;display:flex;align-items:center;justify-content:center;background:rgba(27,32,41,.45);padding:16px}' +
      '#lt-nordic-dialog .lt-nordic-card{background:#fff;border-radius:10px;box-shadow:0 8px 32px rgba(16,24,40,.18);max-width:420px;width:100%;padding:1.1rem 1.2rem}' +
      '#lt-nordic-dialog h2{margin:0 0 .35rem;font-size:1.15rem}#lt-nordic-dialog .muted{margin:0 0 1rem}' +
      '#lt-nordic-dialog form{display:grid;gap:.75rem}#lt-nordic-dialog label{display:flex;flex-direction:column;gap:.25rem;font-weight:600;font-size:.9rem}' +
      '#lt-nordic-dialog input{font-weight:400}#lt-nordic-dialog .actions{display:flex;gap:.5rem;justify-content:flex-end;margin-top:.4rem}';
    document.head.appendChild(css);
  }
  function showExportDialog(ctx) {
    closeExportDialog();
    ensureDialogStyle();
    var month = ctx.month;
    var inv = nextInvoiceNo(ctx.invoice_start);
    var pct = ctx.brokerage_pct == null ? 16 : (ctx.brokerage_pct <= 1 ? r2(ctx.brokerage_pct * 100) : r2(ctx.brokerage_pct));
    var wrap = document.createElement('div');
    wrap.id = 'lt-nordic-dialog';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-labelledby', 'lt-nordic-dialog-title');
    wrap.innerHTML = '<div class="lt-nordic-card card">' +
      '<h2 id="lt-nordic-dialog-title">Nordic invoice</h2>' +
      '<p class="muted">' + (ctx.filters && ctx.filters.label
          ? 'Exports the approved tickets shown on Loads in ' + esc(monthTitle(month)) + ' matching: ' + esc(ctx.filters.label) + '. One tab per truck.'
          : 'Exports every approved ticket in ' + esc(monthTitle(month)) + ', one tab per truck. Idle trucks stay at invoice 0. Fuel surcharge rate is left blank.') + '</p>' +
      '<form id="lt-nordic-form">' +
      '<label>First invoice number<input type="number" id="lt-nordic-invoice-no" name="invoice_start" min="1" step="1" required value="' + inv + '"></label>' +
      '<label>Brokerage %<input type="number" id="lt-nordic-brokerage" name="brokerage_pct" min="0" max="100" step="0.01" required value="' + pct + '"><span class="hint">Default 16. Used on every billed tab for this file.</span></label>' +
      '<div class="actions"><button type="button" class="btn sec" id="lt-nordic-cancel">Cancel</button>' +
      '<button type="submit" class="btn" id="lt-nordic-go">Export invoice</button></div>' +
      '</form></div>';
    document.body.appendChild(wrap);
    var invEl = document.getElementById('lt-nordic-invoice-no');
    if (invEl) invEl.focus();
    return new Promise(function (resolve) {
      function done(val) { closeExportDialog(); resolve(val); }
      wrap.addEventListener('click', function (e) { if (e.target === wrap) done(null); });
      document.getElementById('lt-nordic-cancel').addEventListener('click', function (e) { e.preventDefault(); done(null); });
      document.getElementById('lt-nordic-form').addEventListener('submit', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var n = +document.getElementById('lt-nordic-invoice-no').value;
        var b = +document.getElementById('lt-nordic-brokerage').value;
        if (!n || n < 1 || n !== Math.floor(n)) { if (ctx.toast) ctx.toast('Enter a whole invoice number.'); return; }
        if (isNaN(b) || b < 0 || b > 100) { if (ctx.toast) ctx.toast('Enter a brokerage percent between 0 and 100.'); return; }
        done({ invoice_start: n, brokerage_pct: r2(b) / 100 });
      });
    });
  }

  function doInvoiceExport(ctx, invoiceStart, brokeragePct) {
    var month = ctx.month;
    var input = ticketsToInput(ctx.tickets || [], {
      month: month,
      brokerage_pct: brokeragePct,
      invoice_start: nextInvoiceNo(invoiceStart),
      unitNumber: ctx.unitNumber,
      driverName: ctx.driverName,
      ratesFor: ctx.ratesFor,
      amountsFor: ctx.amountsFor,
      monthOf: ctx.monthOf,
      customerOf: ctx.customerOf,
      year: ctx.year,
      idleUnits: ctx.idleUnits
    });
    var billed = input.sheets.filter(function (s) { return s.invoice_no; }).length;
    if (!billed) {
      if (ctx.toast) ctx.toast('No approved tickets in ' + month + ' to bill.');
      return Promise.resolve();
    }
    return loadExcelJS().then(function (ExcelJS) {
      return loadTemplate(ctx.templateUrl).then(function (buf) {
        return buildWorkbook(ExcelJS, buf, input).then(function (out) {
          if (!ctx.noSaveNext) saveNextInvoice(input.next_invoice_no); // a re-made past month must not move the live month's next invoice number
          ctx.download(fileName(month), out, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
          var msg = 'Nordic invoice exported for ' + month + ' (' + billed + ' truck tab' + (billed === 1 ? '' : 's') + ').';
          if (input.blank_ticket_numbers) msg += ' ' + input.blank_ticket_numbers + ' ticket(s) had no ticket number.';
          if (input.blank_fsc_customers && input.blank_fsc_customers.length) {
            msg += ' No FSC on file for ' + input.blank_fsc_customers.join(', ') + ' — those Fuel Surcharge rows were left blank.';
          }
          if (ctx.toast) ctx.toast(msg);
        });
      });
    }).catch(function (e) { if (ctx.toast) ctx.toast(e.message || String(e)); });
  }

  function runInvoiceExport(ctx) {
    ctx = ctx || {};
    var month = ctx.month;
    if (!month || month === 'all') {
      if (ctx.toast) ctx.toast('Pick a month for the Nordic invoice.');
      return Promise.resolve();
    }
    var preview = ticketsToInput(ctx.tickets || [], {
      month: month,
      invoice_start: 1,
      unitNumber: ctx.unitNumber,
      driverName: ctx.driverName,
      ratesFor: ctx.ratesFor,
      amountsFor: ctx.amountsFor,
      monthOf: ctx.monthOf,
      customerOf: ctx.customerOf,
      year: ctx.year,
      idleUnits: ctx.idleUnits
    });
    var billed = preview.sheets.filter(function (s) { return s.invoice_no; }).length;
    if (!billed) {
      if (ctx.toast) ctx.toast('No approved tickets in ' + month + ' to bill.');
      return Promise.resolve();
    }
    var canDialog = typeof document !== 'undefined' && !ctx.noDialog;
    if (!canDialog) return doInvoiceExport(ctx, ctx.invoice_start, ctx.brokerage_pct == null ? 0.16 : ctx.brokerage_pct);
    return showExportDialog(ctx).then(function (opts) {
      if (!opts) return;
      return doInvoiceExport(ctx, opts.invoice_start, opts.brokerage_pct);
    });
  }


  /* v88 fix (Chad, Dec 22: 'When I go to billing report on all months I want the totals for everything'). All months used to fall back to
     October. The all-months report builds each month's report exactly as that month's own report does (same Report view), then adds the
     cards up, so every figure is the sum of the single-month reports. */
  function monthsInReport(ctx) {
    var set = {}, monthOf = ctx.monthOf || function (t) { return String(t.ticket_date || '').slice(0, 7); };
    if (ctx.history && ctx.history.months) ctx.history.months.forEach(function (x) { if (/^\d{4}-\d{2}$/.test(x.month)) set[x.month] = 1; });
    (ctx.reportTickets || ctx.tickets || []).forEach(function (t) {
      if (t.deleted || (t.status && t.status !== 'approved')) return;
      var m = monthOf(t); if (/^\d{4}-\d{2}$/.test(m || '')) set[m] = 1;
    });
    return Object.keys(set).sort();
  }
  function summaryForMonth(ctx, month) {
    return billingFromTickets(ctx.reportTickets || ctx.tickets || [], {
      month: month, year: ctx.year, brokerage_pct: ctx.brokerage_pct, unitNumber: ctx.unitNumber, driverName: ctx.driverName,
      ratesFor: ctx.ratesFor, amountsFor: ctx.amountsFor, monthOf: ctx.monthOf, customerOf: ctx.customerOf
    });
  }
  function allMonthsModel(ctx, logo) {
    var months = monthsInReport(ctx), H = ctx.history && ctx.history.months && ctx.history.months.length ? ctx.history : null;
    var per = months.map(function (m) { return { month: m, sum: summaryForMonth(ctx, m) }; });
    per.forEach(function (p) { p.model = reportModel({ month: p.month, summary: p.sum, logo: logo, history: H }); });
    var notes = [], noteIx = {};
    function note(key, text) { notes.push(text); noteIx[key] = notes.length; }
    function addN(a, b) { return b == null || b === '' || isNaN(+b) ? a : r2((a || 0) + (+b)); }
    var k = { gross: null, brokerage: null, chain: null, other: null, gst: null, totalDue: null, tickets: null, m3: null, hours: null, netPaid: null, deductions: null };
    var missDue = [], missTix = [], missNet = [], unpaidDue = 0, liveMonths = [];
    per.forEach(function (p) {
      var mk = p.model.kpis || {}, label = monthTitle(p.month);
      ['gross', 'brokerage', 'chain', 'other', 'gst', 'totalDue', 'tickets', 'm3', 'hours', 'netPaid', 'deductions'].forEach(function (f) { k[f] = addN(k[f], mk[f]); });
      var hf = H ? H.months.filter(function (x) { return x.month === p.month; })[0] : null;
      if (mk.totalDue == null) missDue.push(label + (hf ? ' (not on file)' : ' (not invoiced yet)'));
      if (mk.tickets == null) missTix.push(label);
      if (mk.netPaid == null) { missNet.push(label); if (mk.totalDue != null) unpaidDue = r2(unpaidDue + mk.totalDue); }
      if (!hf) liveMonths.push(label);
    });
    k.brokeragePct = k.gross ? k.brokerage / k.gross : 0.16;
    k.brokerageRates = [];
    per.forEach(function (p) {
      var mk = p.model.kpis || {};
      if (!mk.gross && !mk.other && !mk.brokerage) return;
      (mk.brokerageRates || []).forEach(function (rate) { if (k.brokerageRates.indexOf(rate) < 0) k.brokerageRates.push(rate); });
    });
    var span = months.length ? monthTitle(months[0]) + ' – ' + monthTitle(months[months.length - 1]) : '';
    note('sum', 'Every figure is the sum of the single-month billing reports' + (span ? ' for ' + span : '') + ' (' + months.length + ' month' + (months.length === 1 ? '' : 's') + '), in the same Report view.');
    if (missDue.length) note('due', 'Invoice total due leaves out ' + missDue.join(', ') + '.');
    if (missTix.length) note('tix', 'Tickets, volume and hours leave out ' + missTix.join(', ') + ' (no ticket detail on file).');
    if (missNet.length) note('net', 'Net paid and Nordic deductions count only the months Nordic has paid. Not paid yet or no payment on file: ' + missNet.join(', ') + '.');
    k.netNote = missNet.length ? 'Paid months only' : 'After Nordic month-end deductions';
    k.netFoot = noteIx.net; k.grossFoot = noteIx.sum;
    // invoices: first to last number over every invoiced month
    var nos = [], invCount = 0, fscAmt = null, fscN = 0, paidN = 0, invMonths = 0;
    if (H) H.months.forEach(function (x) {
      invMonths++; invCount += x.invoices || 0;
      String(x.invRange || '').replace(/\d+/g, function (n) { nos.push(+n); return n; });
      if (x.fscAmount != null) fscAmt = r2((fscAmt || 0) + x.fscAmount);
      fscN += x.fscN || 0;
      if (x.pay && x.pay.status === 'paid') paidN++;
    });
    nos.sort(function (a, b) { return a - b; });
    var extra = [
      { label: 'Invoices', val: nos.length ? (nos[0] === nos[nos.length - 1] ? String(nos[0]) : nos[0] + '–' + nos[nos.length - 1]) : '—', sub: invCount + ' invoice' + (invCount === 1 ? '' : 's') + ' · ' + invMonths + ' invoiced month' + (invMonths === 1 ? '' : 's') + (liveMonths.length ? ' · ' + liveMonths.join(', ') + ' not invoiced yet' : '') },
      { label: 'FSC as typed', val: fscAmt != null ? money(fscAmt) : '—', sub: fscN ? fscN + ' tickets · not in totals' : 'blank on the workbooks' },
      { label: 'Payment', val: H ? paidN + ' of ' + invMonths + ' months paid' : '—', sub: 'One EFT per work month', foot: noteIx.net }
    ];
    // breakdowns: trucks and drivers added up over the months; months without ticket detail add nothing
    var trucks = {}, drivers = {}, byMonth = [];
    per.forEach(function (p) {
      var hf = H ? H.months.filter(function (x) { return x.month === p.month; })[0] : null;
      if (hf && !hf.detail) return;
      (p.sum.byTruck || []).forEach(function (t) { if (t.value || !hf) trucks[t.label] = r2((trucks[t.label] || 0) + (t.value || 0)); });
      (p.sum.byDriver || []).forEach(function (d) { drivers[d.label] = r2((drivers[d.label] || 0) + (d.value || 0)); });
    });
    per.forEach(function (p) {
      var hf = H ? H.months.filter(function (x) { return x.month === p.month; })[0] : null;
      var lab = SHORT[+p.month.slice(5, 7) - 1] + (p.month.slice(0, 4) !== months[0].slice(0, 4) ? ' ' + p.month.slice(2, 4) : '');
      if (hf) byMonth.push({ label: lab, lines: hf.lines != null ? hf.lines : 0, wait: hf.wait != null ? hf.wait : 0, chain: hf.chain != null ? hf.chain : 0 });
      else byMonth.push({ label: lab, lines: p.sum.lines, wait: p.sum.wait, chain: p.sum.chain });
    });
    var heat = [], labels = [];
    if (H) {
      labels = H.detailMonths.map(function (m) { return SHORT[+m.slice(5, 7) - 1]; });
      heat = H.customers.map(function (c) { return { customer: c.customer, vals: c.vals.slice(), total: c.total }; });
      per.forEach(function (p) {
        if (H.months.some(function (x) { return x.month === p.month; })) return;
        labels.push(SHORT[+p.month.slice(5, 7) - 1]);
        (p.sum.byCustomer || []).forEach(function (x) {
          var row = heat.filter(function (h) { return h.customer === x.customer; })[0];
          if (!row) { row = { customer: x.customer, vals: labels.slice(0, -1).map(function () { return 0; }), total: 0 }; heat.push(row); }
          while (row.vals.length < labels.length - 1) row.vals.push(0);
          row.vals.push(x.value); row.total = r2(row.total + x.value);
        });
        heat.forEach(function (h) { while (h.vals.length < labels.length) h.vals.push(0); });
      });
      heat.sort(function (a, b) { return b.total - a.total; });
    }
    var payments = H ? H.months.map(function (x) {
      return { month: SHORT[+x.month.slice(5, 7) - 1] + ' ' + x.month.slice(0, 4), workMonth: x.month, invoiceDate: shortDate(x.invDate), paidDate: x.pay && x.pay.status === 'paid' ? shortDate(x.pay.paidDate) : null,
        invoiced: x.due, deductions: x.pay && x.pay.status === 'paid' ? x.pay.monthEnd : null, paid: x.pay && x.pay.status === 'paid' ? x.pay.eft : null, invNos: x.invRange, status: x.pay ? (x.pay.status === 'paid' ? 'Paid' : 'No stub found') : 'No record' };
    }) : [];
    if (H) per.forEach(function (p) { if (!H.months.some(function (x) { return x.month === p.month; })) payments.push({ month: monthTitle(p.month), workMonth: p.month, invoiced: null, status: 'Not invoiced yet' }); });
    var linesAll = null, waitAll = null;
    byMonth.forEach(function (b) { linesAll = addN(linesAll, b.lines); waitAll = addN(waitAll, b.wait); });
    var lines = Object.keys(trucks).map(function (n) { return { label: n, value: trucks[n] }; }).sort(function (a, b) { return b.value - a.value; });
    var drvs = Object.keys(drivers).map(function (n) { return { label: n, value: drivers[n] }; }).sort(function (a, b) { return b.value - a.value; });
    return {
      title: 'All months billing report',
      subtitle: 'Anarchy Logistics Ltd.  ·  Nordic contractor invoices  ·  as submitted (FSC only as typed)' + (span ? '  ·  ' + span : ''),
      logo: logo || '',
      kpis: k,
      extraKpis: extra,
      byCustomer: heat.map(function (c) { return { label: c.customer, value: c.total }; }),
      byMonth: byMonth, split: byMonth,
      waterfall: [
        { label: 'Line-haul', value: linesAll },
        { label: 'Wait time', value: waitAll },
        { label: 'Subject to brokerage', value: k.gross },
        { label: 'Less ' + r2(k.brokeragePct * 100) + '% brokerage', value: k.brokerage },
        { label: 'Chain-ups (kept)', value: k.chain },
        { label: 'GST 5%', value: k.gst },
        { label: 'Invoice total due', value: k.totalDue }
      ],
      heat: heat, monthCols: labels,
      byTruck: lines, byDriver: drvs,
      customerTitle: 'Revenue by customer (lines, all months)',
      truckTitle: 'By truck (all months subject-to-brokerage)', driverTitle: 'By driver (all months line + wait)',
      balanceNote: 'Net paid is every Nordic EFT on file added together, after Nordic’s month-end invoices (tracker / fuel / admin).',
      sourceNote: 'Source: Anarchy Fleet App tickets, approved only, and the Nordic contractor invoices as Anarchy submitted them. FSC is shown only where Anarchy typed a % on the workbook. Figures that depend on an unknown are footnoted.',
      payments: payments,
      footnotes: notes
    };
  }


  /* SAMPLE (branch fsc-button-sample, not live): admin-only FSC toggle on the billing report. ctx.fscCalc(month) returns the app's
     computed FSC for that month ('all' = every month) from each client's dated FSC rate. */
  function attachFsc(model, ctx, month, bill) {
    var f = bill ? { amount: bill.fsc || 0, tickets: bill.tickets || 0, byCustomer: bill.fscByCustomer || [] }
      : (ctx && typeof ctx.fscCalc === 'function' ? (ctx.fscCalc(month) || { amount: 0 }) : null);
    if (!f) return model;
    var k = model.kpis || {}, pct = k.brokeragePct || 0.16;
    var on = billingKpis({ lines: k.gross, wait: 0, chain: k.chain, other: k.other, fsc: f.amount }, pct);
    f.grossIncl = k.gross; // gross stays lines + wait; FSC is its own tile
    f.pct = pct;
    f.brokerageIncl = on.brokerageOn;
    f.dueIncl = on.dueOn;
    f.gstIncl = on.gstOn;
    model.fsc = f;
    if (ctx && ctx.dark) model.dark = true;
    return model;
  }

  // A filtered billing report is built only from the approved tickets shown on Loads.
  // Monthly Nordic invoices and payments cover whole months, so they are not shown here.
  function filteredReportModel(ctx, logo) {
    var list = (ctx.reportTickets || ctx.tickets || []).filter(function (t) { return t && !t.deleted && (!t.status || t.status === 'approved'); });
    var monthOf = ctx.monthOf || function (t) { return String(t.ticket_date || '').slice(0, 7); };
    var opts = {
      month: ctx.month || 'all', year: ctx.year, brokerage_pct: ctx.brokerage_pct,
      unitNumber: ctx.unitNumber, driverName: ctx.driverName, ratesFor: ctx.ratesFor,
      amountsFor: ctx.amountsFor, monthOf: monthOf, customerOf: ctx.customerOf
    };
    var bill = billingFromTickets(list, opts);
    var monthSet = {};
    list.forEach(function (t) {
      if (!ticketInPick(t, opts)) return;
      var a = pricedFor(t, opts);
      if (hasMainRate(a && a.rates)) monthSet[monthOf(t)] = 1;
    });
    var months = Object.keys(monthSet).sort();
    var per = months.map(function (m) { return { month: m, sum: billingFromTickets(list, Object.assign({}, opts, { month: m })) }; });
    var k = {
      gross: bill.gross, brokerage: bill.brokerage, brokeragePct: bill.brokeragePct, brokerageRates: [bill.brokeragePct],
      chain: bill.chain, other: bill.other, gst: bill.gst, totalDue: bill.totalDue,
      tickets: bill.tickets, m3: bill.m3, hours: bill.hours, netPaid: null, deductions: null,
      netNote: 'Nordic payments are recorded per month, not per filter', deductNote: 'Recorded per month, not per filter'
    };
    if (ctx.month === 'all' && per.length) {
      // Keep the existing all-months method: add up each month's own figures.
      ['gross', 'brokerage', 'chain', 'other', 'gst', 'totalDue'].forEach(function (key) {
        k[key] = r2(per.reduce(function (n, x) { return n + (+x.sum[key] || 0); }, 0));
      });
      k.brokeragePct = k.gross ? k.brokerage / k.gross : bill.brokeragePct;
    }
    var heat = {};
    per.forEach(function (x, i) {
      x.sum.byCustomer.forEach(function (c) {
        if (!heat[c.customer]) heat[c.customer] = { customer: c.customer, vals: months.map(function () { return 0; }), total: 0 };
        heat[c.customer].vals[i] = r2(heat[c.customer].vals[i] + c.value);
        heat[c.customer].total = r2(heat[c.customer].total + c.value);
      });
    });
    var heatRows = Object.keys(heat).map(function (c) { return heat[c]; }).sort(function (a, b) { return b.total - a.total; });
    var byMonth = per.map(function (x) {
      return { label: (SHORT[+x.month.slice(5, 7) - 1] || '') + ' ' + x.month.slice(0, 4), lines: x.sum.lines, wait: x.sum.wait, chain: x.sum.chain };
    });
    var period = ctx.month && ctx.month !== 'all' ? monthTitle(ctx.month) : ('All months' + (ctx.year ? ' of ' + ctx.year : ''));
    var label = ctx.filters.label;
    var notes = ['Filtered to the tickets shown on Loads: ' + label + '. Only approved tickets with a rate are included.'];
    if (ctx.filters.status === 'submitted') notes.push('Submitted tickets are not billed until they are approved.');
    notes.push('Nordic payments and month-end deductions are recorded for whole months and are left out of filtered reports.');
    if (ctx.separate && ctx.separate.note) notes.push(ctx.separate.note);
    var model = {
      title: period + ' billing report — ' + label,
      subtitle: 'Anarchy Logistics Ltd.  ·  ' + period + '  ·  Filters: ' + label,
      logo: logo || '',
      kpis: k,
      byCustomer: bill.byCustomer.map(function (c) { return { label: c.customer, value: c.value }; }),
      byMonth: byMonth, split: byMonth,
      waterfall: [
        { label: 'Line-haul', value: bill.lines },
        { label: 'Wait time', value: bill.wait },
        { label: 'Subject to brokerage', value: k.gross },
        { label: 'Less ' + r2(k.brokeragePct * 100) + '% brokerage', value: k.brokerage },
        { label: 'Chain-ups (kept)', value: k.chain },
        { label: 'GST 5%', value: k.gst },
        { label: 'Invoice total due', value: k.totalDue }
      ],
      heat: heatRows,
      monthCols: months.map(function (m) { return (SHORT[+m.slice(5, 7) - 1] || '') + ' ' + m.slice(0, 4); }),
      byTruck: bill.byTruck, byDriver: bill.byDriver,
      customerTitle: 'Revenue by customer (lines, filtered)',
      truckTitle: 'By truck (filtered, line + wait)', driverTitle: 'By driver (filtered, line + wait)',
      balanceNote: 'Nordic payments are recorded per month, not per filter.',
      sourceNote: 'Source: Anarchy Fleet App tickets matching the Loads filters, approved only.',
      payments: [], filtered: true,
      footnotes: notes
    };
    return attachFsc(model, ctx, ctx.month, bill);
  }

  function runReportExport(ctx) {
    ctx = ctx || {};
    if (ctx.filters && ctx.filters.label) {
      return logoDataUri().then(function (logo) {
        var model = filteredReportModel(ctx, logo);
        if (ctx.dark) model.dark = true;
        openHtml(reportHtml(model), 'report-' + (ctx.month === 'all' ? 'all-months-' + (ctx.year || '') : (ctx.month || '')) + '-filtered.html', ctx.download);
        if (ctx.toast) ctx.toast('Opened the filtered billing report (' + ctx.filters.label + '). Print it to save a PDF.');
      }).catch(function (e) { if (ctx.toast) ctx.toast(e.message || String(e)); });
    }
    if (ctx.month === 'all') { // v88: All months = totals over every month, not October
      return logoDataUri().then(function (logo) {
        var allBill = billingFromTickets(ctx.reportTickets || ctx.tickets || [], {
          month: 'all', year: ctx.year, brokerage_pct: ctx.brokerage_pct, unitNumber: ctx.unitNumber, driverName: ctx.driverName,
          ratesFor: ctx.ratesFor, amountsFor: ctx.amountsFor, monthOf: ctx.monthOf, customerOf: ctx.customerOf
        });
        var all = attachFsc(allMonthsModel(ctx, logo), ctx, 'all', allBill);
        if (ctx.dark) all.dark = true;
        if (ctx.separate && ctx.separate.note) all.footnotes = (all.footnotes || []).concat([ctx.separate.note]);
        openHtml(reportHtml(all), 'report-all-months.html', ctx.download);
        if (ctx.toast) ctx.toast('Opened the all months billing report. Print it to save a PDF.');
      }).catch(function (e) { if (ctx.toast) ctx.toast(e.message || String(e)); });
    }
    var month = ctx.month || '2026-10';
    var sum = billingFromTickets(ctx.reportTickets || ctx.tickets || [], {
      month: month,
      year: ctx.year,
      brokerage_pct: ctx.brokerage_pct,
      unitNumber: ctx.unitNumber,
      driverName: ctx.driverName,
      ratesFor: ctx.ratesFor,
      amountsFor: ctx.amountsFor,
      monthOf: ctx.monthOf,
      customerOf: ctx.customerOf
    });
    return logoDataUri().then(function (logo) {
      var model = attachFsc(reportModel({ month: month, summary: sum, logo: logo, history: ctx.history }), ctx, month, sum);
      if (ctx.dark) model.dark = true;
      if (ctx.separate && ctx.separate.note) model.footnotes = (model.footnotes || []).concat([ctx.separate.note]);
      var html = reportHtml(model);
      openHtml(html, 'report-' + month + '.html', ctx.download);
      if (ctx.toast) ctx.toast('Opened the ' + monthTitle(month) + ' billing report. Print it to save a PDF.');
    }).catch(function (e) { if (ctx.toast) ctx.toast(e.message || String(e)); });
  }

  var api = {
    FIRST: FIRST, fileName: fileName, billingFor: billingFor, invoiceDate: invoiceDate,
    nordicCustomer: nordicCustomer, linesFromTicket: linesFromTicket, ticketsToInput: ticketsToInput,
    buildWorkbook: buildWorkbook, loadExcelJS: loadExcelJS, loadTemplate: loadTemplate,
    reportHtml: reportHtml, reportModel: reportModel, allMonthsModel: allMonthsModel, summarizeSheets: summarizeSheets,
    priceTicket: priceTicket, filteredReportModel: filteredReportModel, billingFromTickets: billingFromTickets, billingKpis: billingKpis, attachFsc: attachFsc,
    runInvoiceExport: runInvoiceExport, runReportExport: runReportExport,
    nextInvoiceNo: nextInvoiceNo, saveNextInvoice: saveNextInvoice, closeExportDialog: closeExportDialog,
    money: money, BLANK_TEMPLATE: BLANK_TEMPLATE, firstName: firstName,
    SUBMITTED_MONTHS: SUBMITTED_MONTHS
  };
  root.FleetNordic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : global);
