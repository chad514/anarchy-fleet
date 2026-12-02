/* Fleet Manager — load tickets (field / truck tickets) for vac and tank hauling.
   One row per paper ticket: date, ticket #, truck, trailer, customer, PO / AFE, from (LSD / site), to (facility),
   product, volume (m³), start / end time, hours, wait hours, chain-ups, notes and a photo of the paper ticket.
   Drivers see and enter only their own tickets; admins see every unit and driver with monthly totals.
   Admin only: customer rates (per m³, hourly, wait, chain-up), dollar amounts, rates locked onto a ticket when it is approved.
   Drivers never receive rates or dollars (admin-only tables). Export to Excel (.xlsx) with SheetJS, bundled in js/vendor so it works offline. Plugs into app.js like binder.js. */
(function () {
  'use strict';
  window.FleetTickets = function (C) {
    var esc = C.esc, icon = C.icon, S = function () { return C.S; };
    var PRODUCTS = ['Produced water', 'Fresh water', 'Flowback', 'Crude oil', 'Condensate', 'Emulsion', 'Drilling fluid / mud', 'Sludge', 'Rinse water', 'Brine', 'Other'];
    var DRAFT = null; // photos picked on the ticket form on screen: { id, files: [{blob,url}], keep: [paths] }

    function me() { return C.user; }
    function admin() { return C.isAdmin(); }
    function month0() { return C.today().slice(0, 7); }
    function shiftMonth(m, n) { var y = +m.slice(0, 4), mo = +m.slice(5, 7) - 1 + n; y += Math.floor(mo / 12); mo = ((mo % 12) + 12) % 12; return y + '-' + C.pad(mo + 1); }
    function monthLabel(m) { if (m === 'all') return 'All months'; var d = new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1); return d.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' }); }
    function n2(v) { return v == null || v === '' ? '' : (Math.round(+v * 100) / 100).toLocaleString('en-CA', { minimumFractionDigits: 0, maximumFractionDigits: 2 }); }
    function r2(v) { return Math.round((+v || 0) * 100) / 100; }
    function money(v) { return '$' + (Math.round((+v || 0) * 100) / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
    var DEFAULT_ID = '00000000-0000-4000-8000-0000000000d1';
    var BASIS = [['both', 'Both — charge each rate that is set'], ['m3', 'Volume only (per m³)'], ['hourly', 'Hourly only (per hour)']];
    var BASIS_SHORT = { both: 'm³ + hourly', m3: 'per m³', hourly: 'hourly' };
    function pickRates(row, src) { return row ? { src: src, basis: row.basis || 'both', rate_m3: row.rate_m3, rate_hour: row.rate_hour, rate_wait: row.rate_wait, chainup_charge: row.chainup_charge } : null; }
    function custKey(c) { return String(c || '').trim().toLowerCase(); }
    function customerRow(name) {
      var key = custKey(name), rows = S().list('customer_rates');
      return (key && rows.filter(function (r) { return !r.is_default && custKey(r.customer) === key; })[0]) || null;
    }
    function defaultRow() { return S().list('customer_rates').filter(function (r) { return r.is_default; })[0] || null; }
    // rates for the customer on a ticket (their own row, else the default row); null = none set up
    function liveRates(t) { var c = customerRow(t.customer); return c ? pickRates(c, 'customer') : pickRates(defaultRow(), 'default'); }
    // rates a ticket is charged at: its own locked row (override / approval snapshot), else the live customer / default rates. Admin only.
    function ratesFor(t) { if (!admin()) return null; var o = S().get('load_ticket_rates', t.id); return o ? pickRates(o, o.source) : liveRates(t); }
    function amounts(t) {
      var z = { vol: 0, hr: 0, wait: 0, chain: 0, total: 0, rates: null };
      var r = ratesFor(t); if (!r) return z; z.rates = r;
      if (r.basis !== 'hourly' && r.rate_m3 != null) z.vol = r2((+t.volume_m3 || 0) * r.rate_m3);
      if (r.basis !== 'm3' && r.rate_hour != null) z.hr = r2((+t.hours || 0) * r.rate_hour);
      if (r.rate_wait != null) z.wait = r2((+t.wait_hours || 0) * r.rate_wait);
      if (r.chainup_charge != null) z.chain = r2((+t.chain_ups || 0) * r.chainup_charge);
      z.total = r2(z.vol + z.hr + z.wait + z.chain);
      return z;
    }
    function rateSrcLabel(r) { return !r ? 'no rate set' : r.src === 'override' ? 'special rates for this ticket' : r.src === 'approved' ? 'locked when approved' : r.src === 'customer' ? 'customer rates' : 'default rates'; }
    function hm(t) { return t ? String(t).slice(0, 5) : ''; }
    function liveUnits() { return C.DB.units.filter(function (u) { return u.status !== 'sold'; }).sort(function (a, b) { return a.unit_number.localeCompare(b.unit_number, 'en', { numeric: true }); }); }
    function trucks() { return liveUnits().filter(function (u) { return u.type !== 'trailer'; }); }
    function trailers() { return liveUnits().filter(function (u) { return u.type === 'trailer'; }); }
    function unitLabel(id) { return id ? C.unitNo(id) : ''; }
    function driverLabel(id) { return C.driverName(id) || (id === me().id ? me().name : '(unknown driver)'); }
    // tickets this user may see (the server already limits drivers to their own; this also guards a shared phone)
    function all() { var A = admin(), uid = me().id; return S().list('load_tickets').filter(function (t) { return A || t.driver_id === uid; }); }
    function sortT(l) { return l.sort(function (a, b) { return String(b.ticket_date).localeCompare(String(a.ticket_date)) || String(b.created_at || b.updated_at).localeCompare(String(a.created_at || a.updated_at)); }); }
    function pending(t) { return !!S().outbox['load_tickets:' + t.id] || S().pendingFiles().some(function (p) { return (t.photo_paths || []).indexOf(p) >= 0; }); }
    function syncTag(t) { return pending(t) ? '<span class="pending-tag">waiting to upload</span>' : ''; }
    function statusPill(t) { return t.status === 'approved' ? '<span class="badge b-ok">Approved</span>' : '<span class="badge b-window2">Submitted</span>'; }

    // ---------- filtering + totals ----------
    function readFilter(q) {
      var m = q.month === 'all' || /^\d{4}-\d{2}$/.test(q.month || '') ? q.month : month0();
      return { month: m, unit: q.unit || '', driver: admin() ? q.driver || '' : '', customer: q.customer || '', status: q.status === 'submitted' || q.status === 'approved' ? q.status : '' };
    }
    function applyFilter(f) {
      return sortT(all().filter(function (t) {
        if (f.month !== 'all' && String(t.ticket_date).slice(0, 7) !== f.month) return false;
        if (f.unit && t.unit_id !== f.unit && t.trailer_id !== f.unit) return false;
        if (f.driver && t.driver_id !== f.driver) return false;
        if (f.customer && (t.customer || '').toLowerCase() !== f.customer.toLowerCase()) return false;
        if (f.status && t.status !== f.status) return false;
        return true;
      }));
    }
    function sum(list) {
      var A = admin();
      return list.reduce(function (s, t) {
        s.n++; s.m3 += +t.volume_m3 || 0; s.hours += +t.hours || 0; s.wait += +t.wait_hours || 0; s.chain += +t.chain_ups || 0;
        if (A) { var a = amounts(t); s.av += a.vol; s.ah += a.hr; s.aw += a.wait; s.ac += a.chain; s.amt += a.total; }
        return s;
      }, { n: 0, m3: 0, hours: 0, wait: 0, chain: 0, av: 0, ah: 0, aw: 0, ac: 0, amt: 0 });
    }
    function groupBy(list, key, label) {
      var g = {};
      list.forEach(function (t) { var k = key(t) || ''; (g[k] = g[k] || []).push(t); });
      return Object.keys(g).map(function (k) { var s = sum(g[k]); s.key = k; s.label = label(k); return s; })
        .sort(function (a, b) { return String(a.label).localeCompare(String(b.label), 'en', { numeric: true }); });
    }
    function byUnit(list) { return groupBy(list, function (t) { return t.unit_id; }, function (k) { return k ? unitLabel(k) : '(no truck)'; }); }
    function byDriver(list) { return groupBy(list, function (t) { return t.driver_id; }, driverLabel); }
    function byCustomer(list) { return groupBy(list, function (t) { return (t.customer || '').trim(); }, function (k) { return k || '(no customer)'; }); }
    function byMonth(list) { return groupBy(list, function (t) { return String(t.ticket_date).slice(0, 7); }, function (k) { return k; }); }
    function distinct(field) {
      var seen = {}, out = [];
      sortT(all()).forEach(function (t) { var v = (t[field] || '').trim(); if (v && !seen[v.toLowerCase()]) { seen[v.toLowerCase()] = 1; out.push(v); } });
      return out.sort(function (a, b) { return a.localeCompare(b); });
    }
    function datalist(id, values) { return '<datalist id="' + id + '">' + values.map(function (v) { return '<option value="' + esc(v) + '">'; }).join('') + '</datalist>'; }
    function qs(f, over) {
      var o = Object.assign({}, f, over || {});
      var s = ['month', 'unit', 'driver', 'customer', 'status'].filter(function (k) { return o[k]; }).map(function (k) { return k + '=' + encodeURIComponent(o[k]); }).join('&');
      return '#/loads' + (s ? '?' + s : '');
    }
    function totTable(title, rows, id, link) {
      var A = admin(), t = sum([]); rows.forEach(function (r) { ['n', 'm3', 'hours', 'wait', 'chain', 'amt'].forEach(function (k) { t[k] += r[k]; }); });
      var cells = function (r, th) { var c = th ? 'th' : 'td'; return '<' + c + ' class="num">' + r.n + '</' + c + '><' + c + ' class="num">' + n2(r.m3) + '</' + c + '><' + c + ' class="num">' + n2(r.hours) + '</' + c + '><' + c + ' class="num">' + n2(r.wait) + '</' + c + '><' + c + ' class="num">' + r.chain + '</' + c + '>' + (A ? '<' + c + ' class="num">' + money(r.amt) + '</' + c + '>' : ''); };
      return '<div class="card table-wrap lt-tot" id="' + id + '"><div class="card-h"><b>' + esc(title) + '</b></div><table class="tbl"><thead><tr><th></th><th class="num">Tickets</th><th class="num">m³</th><th class="num">Hours</th><th class="num">Wait h</th><th class="num">Chain-ups</th>' + (A ? '<th class="num">Amount</th>' : '') + '</tr></thead><tbody>' +
        (rows.length ? rows.map(function (r) { return '<tr><td>' + (link && r.key ? '<a href="' + link(r.key) + '">' + esc(r.label) + '</a>' : esc(r.label)) + '</td>' + cells(r) + '</tr>'; }).join('') : '<tr><td colspan="' + (A ? 7 : 6) + '" class="muted">No tickets.</td></tr>') +
        '</tbody>' + (rows.length > 1 ? '<tfoot><tr><th>Total</th>' + cells(t, true) + '</tr></tfoot>' : '') + '</table></div>';
    }

    // ---------- list page ----------
    function pageList(q) {
      var f = readFilter(q), A = admin(), list = applyFilter(f), tot = sum(list);
      var unitOpts = [['', 'All units']].concat(liveUnits().map(function (u) { return [u.id, u.unit_number + ' (' + u.type + ')']; }));
      var drivers = {}; all().forEach(function (t) { drivers[t.driver_id] = 1; });
      S().list('profiles').forEach(function (p) { if (p.active) drivers[p.id] = 1; });
      var driverOpts = [['', 'All drivers']].concat(Object.keys(drivers).map(function (id) { return [id, driverLabel(id)]; }).sort(function (a, b) { return a[1].localeCompare(b[1]); }));
      var custOpts = [['', 'All customers']].concat(distinct('customer').map(function (c) { return [c, c]; }));
      var waiting = list.filter(function (t) { return t.status !== 'approved'; });
      var head = '<div class="page-head"><div><div class="eyebrow">' + (A ? 'All units and drivers' : 'My loads') + '</div><h1>Load tickets <span class="muted">' + esc(monthLabel(f.month)) + '</span></h1></div>' +
        '<div class="actions"><a class="btn" href="#/load/new' + (f.unit ? '?unit=' + f.unit : '') + '" id="lt-new">' + icon('plus') + ' New ticket</a>' + (A ? '<a class="btn sec" href="#/load-rates" id="lt-rates-link">' + icon('settings') + ' Rates</a>' : '') +
        '<button class="btn sec" data-act="lt-export" id="lt-export">' + icon('download') + ' Export to Excel</button></div></div>';
      var filt = '<form data-form="lt-filter" class="filters card" id="lt-filter">' +
        '<div class="lt-month"><a class="btn sm sec" href="' + qs(f, { month: shiftMonth(f.month === 'all' ? month0() : f.month, -1) }) + '" id="lt-prev" aria-label="Previous month">‹</a>' +
        C.field('Month', 'month', f.month === 'all' ? '' : f.month, { type: 'month', extra: 'data-lt-auto' }) +
        '<a class="btn sm sec" href="' + qs(f, { month: shiftMonth(f.month === 'all' ? month0() : f.month, 1) }) + '" id="lt-next" aria-label="Next month">›</a>' +
        '<a class="btn sm ' + (f.month === 'all' ? '' : 'sec') + '" href="' + qs(f, { month: 'all' }) + '" id="lt-allmonths">All months</a></div>' +
        C.select('Unit', 'unit', unitOpts, f.unit).replace('<select', '<select data-lt-auto') +
        (A ? C.select('Driver', 'driver', driverOpts, f.driver).replace('<select', '<select data-lt-auto') : '') +
        C.select('Customer', 'customer', custOpts, f.customer).replace('<select', '<select data-lt-auto') +
        C.select('Status', 'status', [['', 'Any status'], ['submitted', 'Submitted'], ['approved', 'Approved']], f.status).replace('<select', '<select data-lt-auto') +
        '<noscript><button class="btn sm">Filter</button></noscript>' + ((f.unit || f.driver || f.customer || f.status) ? '<a class="btn sm sec" href="' + qs({ month: f.month }) + '">Clear filters</a>' : '') + '</form>';
      var stats = '<div class="stats lt-stats" id="lt-stats"><div class="stat s-units">' + icon('fileText', 'stat-ic') + '<b>' + tot.n + '</b>Tickets</div>' +
        '<div class="stat s-comp">' + icon('flask', 'stat-ic') + '<b>' + n2(tot.m3) + '</b>m³ hauled</div><div class="stat s-mine">' + icon('clock', 'stat-ic') + '<b>' + n2(tot.hours) + '</b>Hours</div>' +
        '<div class="stat s-window2">' + icon('stop', 'stat-ic') + '<b>' + n2(tot.wait) + '</b>Wait hours</div><div class="stat s-ca">' + icon('wrench', 'stat-ic') + '<b>' + tot.chain + '</b>Chain-ups</div>' +
        (A ? '<div class="stat s-loads" id="lt-amount">' + icon('chart', 'stat-ic') + '<b>' + money(tot.amt) + '</b>Billed</div>' : '') + '</div>';
      var unitLink = function (k) { return qs(f, { unit: k }); }, drvLink = function (k) { return qs(f, { driver: k }); };
      var totals = '<div class="lt-grid">' + totTable(A ? 'By unit (truck)' : 'My totals by unit', byUnit(list), 'lt-by-unit', unitLink) +
        (A ? totTable('By driver', byDriver(list), 'lt-by-driver', drvLink) + totTable('By customer', byCustomer(list), 'lt-by-customer', function (k) { return qs(f, { customer: k }); }) : '') + (f.month === 'all' ? totTable('By month', byMonth(list), 'lt-by-month', function (k) { return qs(f, { month: k }); }) : '') + '</div>';
      var table = '<h2>Tickets (' + list.length + ')' + (A && waiting.length ? ' <button class="btn sm sec" data-act="lt-approve-all" id="lt-approve-all">' + icon('check') + ' Approve ' + waiting.length + ' shown</button>' : '') + '</h2>' +
        '<div class="card table-wrap"><table class="tbl lt-list" id="lt-list"><thead><tr><th>Date</th><th>Ticket #</th>' + (A ? '<th>Driver</th>' : '') + '<th>Unit</th><th class="hide-sm">Customer</th><th class="hide-sm">From → To</th><th class="hide-sm hide-md">Product</th><th class="num">m³</th><th class="num">Hours</th><th class="num hide-sm">Wait h</th><th class="num hide-sm">Chain-ups</th>' + (A ? '<th class="num">Amount</th>' : '') + '<th>Status</th></tr></thead><tbody>' +
        (list.length ? list.map(function (t) {
          return '<tr data-lt="' + t.id + '"><td><a href="#/load/' + t.id + '"><b>' + esc(t.ticket_date) + '</b></a></td><td><a href="#/load/' + t.id + '">' + (esc(t.ticket_number) || '<span class="muted">—</span>') + '</a>' + ((t.photo_paths || []).length ? ' <span title="photo of the paper ticket">📷</span>' : '') + '</td>' +
            (A ? '<td>' + esc(driverLabel(t.driver_id)) + '</td>' : '') +
            '<td>' + esc(unitLabel(t.unit_id)) + (t.trailer_id ? '<div class="muted">+ ' + esc(unitLabel(t.trailer_id)) + '</div>' : '') + '</td>' +
            '<td class="hide-sm">' + esc(t.customer || '') + (t.po_afe ? '<div class="muted">' + esc(t.po_afe) + '</div>' : '') + '</td>' +
            '<td class="hide-sm">' + esc(t.from_location || '') + (t.to_location ? ' → ' + esc(t.to_location) : '') + '</td><td class="hide-sm hide-md">' + esc(t.product || '') + '</td>' +
            '<td class="num">' + n2(t.volume_m3) + '</td><td class="num">' + n2(t.hours) + '</td><td class="num hide-sm">' + n2(t.wait_hours) + '</td><td class="num hide-sm">' + (+t.chain_ups ? t.chain_ups : '') + '</td>' +
            (A ? '<td class="num">' + (amounts(t).rates ? money(amounts(t).total) : '<span class="muted">no rate</span>') + '</td>' : '') + '<td>' + statusPill(t) + ' ' + syncTag(t) + '</td></tr>';
        }).join('') : '<tr><td colspan="' + (A ? 12 : 10) + '" class="muted">No tickets for this filter. <a href="#/load/new">Add one</a>.</td></tr>') + '</tbody></table></div>' +
        '<p class="muted">Volumes are in cubic metres (m³). Export gives every ticket in this filter with all fields, plus a Totals sheet' + (A ? ' (by month, unit, driver and customer, with dollar amounts).' : ' (by month, unit and customer).') + '</p>';
      C.layout('Load tickets', head + filt + stats + totals + table);
    }

    // ---------- add / edit form ----------
    function pageForm(q, id) {
      var A = admin(), uid = me().id, t = id ? S().get('load_tickets', id) : null;
      if (id && (!t || (!A && t.driver_id !== uid))) return C.layout('Load ticket', '<h1>Load ticket</h1><div class="card muted">This ticket is not on this device (or it is not yours). <a href="#/loads">Back to tickets</a></div>');
      var locked = t && t.status === 'approved' && !A;
      if (!t) {
        var src = q.copy ? S().get('load_tickets', q.copy) : null, eq = C.myEquipToday();
        if (src && !A && src.driver_id !== uid) src = null;
        var last = sortT(all().filter(function (x) { return x.driver_id === uid; }))[0];
        t = { id: null, driver_id: src && A ? src.driver_id : uid, ticket_date: C.today(), loads: 1, chain_ups: 0, photo_paths: [],
          unit_id: q.unit && S().get('units', q.unit) && S().get('units', q.unit).type !== 'trailer' ? q.unit : src ? src.unit_id : eq && eq.truck_id ? eq.truck_id : last ? last.unit_id : null,
          trailer_id: src ? src.trailer_id : eq && (eq.trailer_ids || []).length ? eq.trailer_ids[0] : last ? last.trailer_id : null };
        if (src) ['customer', 'po_afe', 'from_location', 'to_location', 'product', 'volume_m3'].forEach(function (k) { t[k] = src[k]; });
      }
      if (!(C.isRerender() && DRAFT && DRAFT.id === (t.id || 'new'))) DRAFT = { id: t.id || 'new', files: [], keep: (t.photo_paths || []).slice() };
      var title = t.id ? 'Load ticket ' + (t.ticket_number || t.ticket_date) : 'New load ticket';
      if (locked) return pageView(t);
      var truckOpts = [['', '— pick truck —']].concat(trucks().map(function (u) { return [u.id, u.unit_number + (u.make ? ' — ' + u.make : '')]; }));
      var trailerOpts = [['', '— none —']].concat(trailers().map(function (u) { return [u.id, u.unit_number + (u.tank_spec ? ' — ' + u.tank_spec : '')]; }));
      var drivers = S().list('profiles').filter(function (p) { return p.active || p.id === t.driver_id; }).map(function (p) { return [p.id, p.full_name || p.email]; }).sort(function (a, b) { return a[1].localeCompare(b[1]); });
      var keepHtml = DRAFT.keep.length ? '<div class="muted" style="margin-top:.4rem">Photos on file (untick to remove):</div><div class="lt-photos">' + DRAFT.keep.map(function (p, n) {
        return '<label class="check"><input type="checkbox" name="lt_keep_' + n + '" data-lt-keep="' + n + '" checked> ' + C.photoTag(p) + '</label>'; }).join('') + '</div>' : '';
      C.layout(title, '<div class="page-head"><div><div class="eyebrow"><a href="#/loads?month=' + String(t.ticket_date).slice(0, 7) + '">Load tickets</a></div><h1>' + esc(title) + '</h1></div>' + (t.id ? '<div>' + statusPill(t) + ' ' + syncTag(t) + '</div>' : '') + '</div>' +
        '<form data-form="lt" data-id="' + (t.id || '') + '" class="card" id="lt-form"><input type="hidden" name="again" value="">' +
        '<div class="grid">' +
        C.field('Date *', 'ticket_date', t.ticket_date || C.today(), { type: 'date', required: true }) +
        C.field('Ticket #', 'ticket_number', t.ticket_number || '', { placeholder: 'number on the paper ticket', extra: 'autocapitalize="characters"' }) +
        (A ? C.select('Driver *', 'driver_id', drivers, t.driver_id) : '') +
        C.select('Truck *', 'unit_id', truckOpts, t.unit_id || '') + C.select('Trailer', 'trailer_id', trailerOpts, t.trailer_id || '') +
        C.field('Customer', 'customer', t.customer || '', { placeholder: 'operator / customer', extra: 'list="lt-customers" autocomplete="off"' }) +
        C.field('PO / AFE / cost centre', 'po_afe', t.po_afe || '', {}) +
        C.field('From (LSD / site)', 'from_location', t.from_location || '', { placeholder: 'e.g. 12-34-056-07W5', extra: 'list="lt-from" autocomplete="off"' }) +
        C.field('To (facility / LSD)', 'to_location', t.to_location || '', { placeholder: 'disposal / facility', extra: 'list="lt-to" autocomplete="off"' }) +
        C.field('Product / fluid', 'product', t.product || '', { extra: 'list="lt-products" autocomplete="off"' }) +
        C.field('Volume (m³)', 'volume_m3', t.volume_m3 == null ? '' : t.volume_m3, { type: 'number', step: '0.01', extra: 'min="0" max="1000" inputmode="decimal"' }) +
        C.field('Start time', 'start_time', hm(t.start_time), { type: 'time' }) + C.field('End time', 'end_time', hm(t.end_time), { type: 'time' }) +
        C.field('Hours', 'hours', t.hours == null ? '' : t.hours, { type: 'number', step: '0.01', hint: 'blank = worked out from start / end', extra: 'min="0" max="48" inputmode="decimal"' }) +
        C.field('Wait hours', 'wait_hours', t.wait_hours == null ? '' : t.wait_hours, { type: 'number', step: '0.25', hint: 'waiting on location (not in hours)', extra: 'min="0" max="48" inputmode="decimal"' }) +
        C.field('Chain-ups', 'chain_ups', t.chain_ups || 0, { type: 'number', step: '1', hint: 'how many', extra: 'min="0" max="20" inputmode="numeric"' }) +
        '</div>' + C.field('Notes', 'notes', t.notes || '', { type: 'textarea', placeholder: 'wait time and why, extra charges, anything the office should know' }) +
        (A ? ratesPanel(t) : '') +
        '<label>Photo of the paper ticket</label><div class="photo-row"><label class="btn sm sec photo-btn">' + icon('camera') + ' Add photo<input type="file" accept="image/*" capture="environment" data-lt-file hidden></label><span class="thumbs" id="lt-thumbs"></span></div>' + keepHtml +
        datalist('lt-customers', distinct('customer')) + datalist('lt-from', distinct('from_location')) + datalist('lt-to', distinct('to_location')) + datalist('lt-products', PRODUCTS.concat(distinct('product').filter(function (p) { return PRODUCTS.indexOf(p) < 0; }))) +
        '<div class="actions"><button class="btn" id="lt-save">' + icon('check') + ' Save ticket</button>' + (t.id ? '' : '<button type="button" class="btn sec" data-act="lt-save-again" id="lt-save-again">Save &amp; add another</button>') +
        (t.id ? '<a class="btn sec" href="#/load/new?copy=' + t.id + '">Copy to new ticket</a>' : '') +
        (t.id && A ? (t.status === 'approved' ? '<button type="button" class="btn sec" data-act="lt-unapprove" data-id="' + t.id + '">Mark not approved</button>' : '<button type="button" class="btn sec" data-act="lt-approve" data-id="' + t.id + '" id="lt-approve">' + icon('check') + ' Approve</button>') : '') +
        (t.id ? '<button type="button" class="btn sec danger" data-act="lt-delete" data-id="' + t.id + '" id="lt-delete">Delete</button>' : '') + '</div>' +
        (t.id && t.approved_by ? '<p class="muted">Approved by ' + esc(C.driverName(t.approved_by)) + ' ' + esc(C.fmtDT(t.approved_at)) + '.</p>' : '') +
        '</form><p class="muted">Saved on this phone first and uploaded when there is service. Only you and the office can see your tickets.</p>');
      thumbs();
    }
    // office only: what this ticket is charged at, with an optional special rate just for this ticket
    function ratesPanel(t) {
      var o = t.id ? S().get('load_ticket_rates', t.id) : null, r = (o && pickRates(o, o.source)) || liveRates(t) || { basis: 'both' }, a = t.id ? amounts(t) : null;
      var v = function (x) { return x == null ? '' : x; }, nf = function (l, n, x) { return C.field(l, n, v(x), { type: 'number', step: '0.01', extra: 'min="0" max="100000" inputmode="decimal"' }); };
      return '<fieldset class="lt-rates" id="lt-rates"><legend>Rates and amount (office only)</legend>' +
        '<p class="muted" style="margin-top:0">' + (a && a.rates ? esc(rateSrcLabel(a.rates)) + ': ' + money(a.vol) + ' volume + ' + money(a.hr) + ' hourly + ' + money(a.wait) + ' wait + ' + money(a.chain) + ' chain-ups = <b>' + money(a.total) + '</b> (as last saved)' : 'Rates come from the customer (or default) on the Rates page' + (a ? ' — none set for this customer yet.' : ' once the ticket is saved.')) + '</p>' +
        '<label class="check"><input type="checkbox" name="ov_on"' + (o && o.source === 'override' ? ' checked' : '') + '> Use special rates for this ticket</label>' +
        '<div class="grid">' + C.select('Billing', 'ov_basis', BASIS, r.basis) + nf('$ per m³', 'ov_rate_m3', r.rate_m3) + nf('$ per hour', 'ov_rate_hour', r.rate_hour) + nf('$ per wait hour', 'ov_rate_wait', r.rate_wait) + nf('$ per chain-up', 'ov_chain', r.chainup_charge) + '</div>' +
        (o && o.source === 'approved' ? '<p class="muted">These rates were locked when the ticket was approved. Tick the box and save to change them for this ticket only.</p>' : '') + '</fieldset>';
    }
    function pageView(t) {
      var row = function (l, v) { return v === '' || v == null ? '' : '<tr><th>' + esc(l) + '</th><td>' + esc(v) + '</td></tr>'; };
      C.layout('Load ticket', '<div class="page-head"><div><div class="eyebrow"><a href="#/loads?month=' + String(t.ticket_date).slice(0, 7) + '">Load tickets</a></div><h1>Load ticket ' + esc(t.ticket_number || t.ticket_date) + '</h1></div><div>' + statusPill(t) + '</div></div>' +
        '<div class="flash ok" id="lt-locked">Approved by the office' + (t.approved_by ? ' (' + esc(C.driverName(t.approved_by)) + ')' : '') + ' — this ticket is locked. Ask the office if something needs changing.</div>' +
        '<div class="card table-wrap"><table class="tbl lt-kv">' + row('Date', t.ticket_date) + row('Ticket #', t.ticket_number) + row('Truck', unitLabel(t.unit_id)) + row('Trailer', unitLabel(t.trailer_id)) + row('Customer', t.customer) + row('PO / AFE', t.po_afe) +
        row('From', t.from_location) + row('To', t.to_location) + row('Product', t.product) + row('Volume (m³)', n2(t.volume_m3)) + row('Start', hm(t.start_time)) + row('End', hm(t.end_time)) + row('Hours', n2(t.hours)) + row('Wait hours', n2(t.wait_hours)) + row('Chain-ups', t.chain_ups ? t.chain_ups : '') + row('Notes', t.notes) + '</table>' +
        ((t.photo_paths || []).length ? '<div class="lt-photos">' + t.photo_paths.map(function (p) { return C.photoTag(p); }).join('') + '</div>' : '') + '</div>' +
        '<div class="actions"><a class="btn sec" href="#/load/new?copy=' + t.id + '">Copy to new ticket</a></div>');
    }
    function thumbs() {
      var el = document.getElementById('lt-thumbs'); if (!el || !DRAFT) return;
      el.innerHTML = DRAFT.files.map(function (f, n) { return '<span class="thumb-wrap"><img class="thumb" src="' + f.url + '" alt=""><button type="button" class="thumb-x" data-act="lt-file-remove" data-n="' + n + '">✕</button></span>'; }).join('');
    }
    document.addEventListener('change', function (e) {
      var t = e.target; if (!t || !t.hasAttribute) return;
      if (t.hasAttribute('data-lt-auto')) { var f = t.closest('form'); if (f) { if (f.requestSubmit) f.requestSubmit(); else f.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); } return; }
      if (!t.hasAttribute('data-lt-file') || !DRAFT) return;
      var file = t.files[0]; t.value = ''; if (!file) return;
      if (!/^image\//.test(file.type)) return C.toast('Please choose a photo.');
      C.compressImage(file).then(function (b) { DRAFT.files.push({ blob: b, url: URL.createObjectURL(b) }); C.setDirty(true); thumbs(); }).catch(function (er) { C.toast(er.message); });
    });
    C.acts['lt-file-remove'] = function (el) { if (DRAFT) { DRAFT.files.splice(+el.dataset.n, 1); thumbs(); } };
    C.acts['lt-save-again'] = function () { var f = document.getElementById('lt-form'); if (!f) return; f.elements.again.value = '1'; if (f.requestSubmit) f.requestSubmit(); else f.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); };
    C.forms['lt-filter'] = function (f, d) { C.go(qs({ month: d.month || month0(), unit: d.unit, driver: d.driver, customer: d.customer, status: d.status })); };
    function timeDiff(a, b) {
      if (!a || !b) return null; var p = function (s) { var x = s.split(':'); return (+x[0]) * 60 + (+x[1] || 0); };
      var m = p(b) - p(a); if (m < 0) m += 1440; return r2(m / 60);
    }
    C.forms.lt = function (f, d) {
      var A = admin(), uid = me().id, id = f.dataset.id || null, old = id ? S().get('load_tickets', id) : null, again = d.again === '1';
      f.elements.again.value = '';
      if (old && !A && (old.driver_id !== uid || old.status === 'approved')) return C.toast('This ticket is locked.');
      if (!C.dt(d.ticket_date)) return C.toast('Enter the ticket date.');
      if (!d.unit_id) return C.toast('Pick the truck.');
      var vol = C.num(d.volume_m3), hours = C.num(d.hours), wait = C.num(d.wait_hours), chain = C.int(d.chain_ups) || 0;
      if (vol != null && (vol < 0 || vol > 1000)) return C.toast('Volume must be between 0 and 1000 m³.');
      if (wait != null && (wait < 0 || wait > 48)) return C.toast('Wait hours must be between 0 and 48.');
      if (chain < 0 || chain > 20) return C.toast('Chain-ups must be between 0 and 20.');
      var ov = A && d.ov_on === 'on' ? { basis: ['m3', 'hourly'].indexOf(d.ov_basis) >= 0 ? d.ov_basis : 'both', rate_m3: C.num(d.ov_rate_m3), rate_hour: C.num(d.ov_rate_hour), rate_wait: C.num(d.ov_rate_wait), chainup_charge: C.num(d.ov_chain) } : null;
      if (ov && [ov.rate_m3, ov.rate_hour, ov.rate_wait, ov.chainup_charge].some(function (x) { return x != null && (x < 0 || x > 100000); })) return C.toast('Rates must be between 0 and 100000.');
      if (hours == null) hours = timeDiff(d.start_time, d.end_time);
      if (hours != null && (hours < 0 || hours > 48)) return C.toast('Hours must be between 0 and 48.');
      var tn = C.str(d.ticket_number), driver = A && d.driver_id ? d.driver_id : old ? old.driver_id : uid;
      var dup = tn && all().filter(function (x) { return x.id !== id && (x.ticket_number || '').toLowerCase() === tn.toLowerCase() && (x.customer || '').toLowerCase() === (C.str(d.customer) || '').toLowerCase(); })[0];
      if (dup && !window.confirm('Ticket # ' + tn + ' is already entered (' + dup.ticket_date + ', ' + unitLabel(dup.unit_id) + '). Save anyway?')) return;
      var rid = id || window.FleetSync.uuid(), keep = DRAFT ? DRAFT.keep.filter(function (p, n) { var c = f.querySelector('[data-lt-keep="' + n + '"]'); return !c || c.checked; }) : (old ? old.photo_paths || [] : []);
      var files = DRAFT ? DRAFT.files.slice() : [], paths = [];
      files.reduce(function (p, file, n) {
        return p.then(function () { var path = 'loads/' + driver + '/' + rid + '-' + Date.now().toString(36) + '-' + (n + 1) + '.jpg'; paths.push(path); return S().putFile(path, file.blob); });
      }, Promise.resolve()).then(function () {
        var row = Object.assign({}, old || {}, {
          id: rid, driver_id: driver, ticket_date: d.ticket_date, ticket_number: tn, unit_id: d.unit_id || null, trailer_id: d.trailer_id || null,
          customer: C.str(d.customer), po_afe: C.str(d.po_afe), from_location: C.str(d.from_location), to_location: C.str(d.to_location), product: C.str(d.product),
          volume_m3: vol, loads: old && old.loads != null ? old.loads : 1, wait_hours: wait, chain_ups: chain, start_time: d.start_time || null, end_time: d.end_time || null, hours: hours, notes: C.str(d.notes),
          photo_paths: keep.concat(paths), deleted: false
        });
        if (!old) { row.status = 'submitted'; row.created_by = uid; }
        return S().save('load_tickets', row).then(function () {
          if (!A) return;
          var cur = S().get('load_ticket_rates', rid);
          if (ov) return S().save('load_ticket_rates', Object.assign({}, cur || {}, ov, { id: rid, source: 'override', deleted: false }));
          if (cur && cur.source === 'override') return S().remove('load_ticket_rates', rid).then(function () { if (row.status === 'approved') return snapshot(row); });
        }).then(function () { return row; });
      }).then(function (row) {
        DRAFT = null;
        C.flash('ok', 'Ticket saved' + (row.ticket_number ? ' (# ' + row.ticket_number + ')' : '') + '.');
        C.go(again ? '#/load/new?copy=' + row.id : '#/loads?month=' + row.ticket_date.slice(0, 7));
      }).catch(function (e) { C.toast('Could not save: ' + (e && e.message || e)); });
    };
    // when a ticket is approved, copy the rates it is charged at onto it (later rate changes then leave it alone)
    function snapshot(t) {
      if (S().get('load_ticket_rates', t.id)) return Promise.resolve();
      var r = liveRates(t) || { basis: 'both' };
      return S().save('load_ticket_rates', { id: t.id, source: 'approved', basis: r.basis, rate_m3: r.rate_m3 == null ? null : r.rate_m3, rate_hour: r.rate_hour == null ? null : r.rate_hour, rate_wait: r.rate_wait == null ? null : r.rate_wait, chainup_charge: r.chainup_charge == null ? null : r.chainup_charge, created_by: me().id, deleted: false });
    }
    function setStatus(ids, st) {
      var stamp = new Date().toISOString();
      return ids.reduce(function (p, id) {
        return p.then(function () {
          var t = S().get('load_tickets', id); if (!t) return;
          var nt = Object.assign({}, t, { status: st, approved_by: st === 'approved' ? me().id : null, approved_at: st === 'approved' ? stamp : null });
          return S().save('load_tickets', nt).then(function () {
            if (st === 'approved') return snapshot(nt);
            var cur = S().get('load_ticket_rates', id); if (cur && cur.source === 'approved') return S().remove('load_ticket_rates', id);
          });
        });
      }, Promise.resolve());
    }
    C.acts['lt-approve'] = function (el) { if (!admin()) return; setStatus([el.dataset.id], 'approved').then(function () { C.flash('ok', 'Ticket approved.'); C.render(); }); };
    C.acts['lt-unapprove'] = function (el) { if (!admin()) return; setStatus([el.dataset.id], 'submitted').then(function () { C.flash('ok', 'Ticket set back to submitted.'); C.render(); }); };
    C.acts['lt-approve-all'] = function () {
      if (!admin()) return; var ids = applyFilter(readFilter(C.parseHash().q)).filter(function (t) { return t.status !== 'approved'; }).map(function (t) { return t.id; });
      if (!ids.length || !window.confirm('Approve ' + ids.length + ' ticket' + (ids.length === 1 ? '' : 's') + '? Drivers can no longer change approved tickets.')) return;
      setStatus(ids, 'approved').then(function () { C.flash('ok', ids.length + ' ticket' + (ids.length === 1 ? '' : 's') + ' approved.'); C.render(); });
    };
    C.acts['lt-delete'] = function (el) {
      var t = S().get('load_tickets', el.dataset.id); if (!t) return;
      if (!admin() && (t.driver_id !== me().id || t.status === 'approved')) return C.toast('This ticket is locked.');
      if (!window.confirm('Delete this ticket?')) return;
      S().remove('load_tickets', t.id).then(function () { DRAFT = null; C.flash('ok', 'Ticket deleted.'); C.go('#/loads?month=' + String(t.ticket_date).slice(0, 7)); });
    };

    // ---------- customer rates (admin) ----------
    function rateLine(r) {
      var x = function (v) { return v == null ? '<span class="muted">—</span>' : money(v); };
      return '<td>' + (r.is_default ? '<b>Default</b> <span class="muted">(customers without their own rate)</span>' : '<b>' + esc(r.customer) + '</b>') + '</td><td>' + esc(BASIS_SHORT[r.basis] || r.basis) + '</td><td class="num">' + x(r.rate_m3) + '</td><td class="num">' + x(r.rate_hour) + '</td><td class="num">' + x(r.rate_wait) + '</td><td class="num">' + x(r.chainup_charge) + '</td>';
    }
    function pageRates() {
      if (!admin()) return C.go('#/loads');
      var rows = S().list('customer_rates').filter(function (r) { return !r.is_default; }).sort(function (a, b) { return String(a.customer).localeCompare(String(b.customer)); }), def = defaultRow();
      var missing = distinct('customer').filter(function (c) { return !customerRow(c); });
      C.layout('Load ticket rates', '<div class="page-head"><div><div class="eyebrow"><a href="#/loads">Load tickets</a></div><h1>Rates</h1></div><div class="actions"><a class="btn" href="#/load-rate/new" id="lr-new">' + icon('plus') + ' Add customer rate</a></div></div>' +
        '<div class="card table-wrap"><table class="tbl" id="lr-table"><thead><tr><th>Customer</th><th>Billing</th><th class="num">$ / m³</th><th class="num">$ / hour</th><th class="num">$ / wait hour</th><th class="num">$ / chain-up</th><th></th></tr></thead><tbody>' +
        (def ? '<tr data-lr="default">' + rateLine(def) + '<td><a href="#/load-rate/default">Edit</a></td></tr>' : '<tr data-lr="default"><td><b>Default</b> <span class="muted">(customers without their own rate)</span></td><td colspan="5" class="muted">Not set</td><td><a href="#/load-rate/default">Set</a></td></tr>') +
        rows.map(function (r) { return '<tr data-lr="' + r.id + '">' + rateLine(r) + '<td><a href="#/load-rate/' + r.id + '">Edit</a></td></tr>'; }).join('') + '</tbody></table></div>' +
        (missing.length ? '<h2>Customers on tickets without their own rate</h2><div class="card" id="lr-missing"><div class="chips">' + missing.map(function (c) { return '<a class="chip" href="#/load-rate/new?customer=' + encodeURIComponent(c) + '">' + esc(c) + ' <span class="muted">+ add rate</span></a>'; }).join('') + '</div><p class="muted">These use the default rate' + (def ? '' : ' (not set, so they are not charged)') + '.</p></div>' : '') +
        '<div class="card"><b>How billing works</b><ul class="muted" style="margin:.4rem 0 0 1rem"><li>A ticket uses its customer\'s rate row (name matched ignoring capitals and spaces), else the Default row.</li>' +
        '<li><b>Billing</b> decides the main charge: <i>Volume only</i> = m³ × $/m³; <i>Hourly only</i> = hours × $/hour; <i>Both</i> = both lines (only use it if you really bill both).</li>' +
        '<li>Wait hours × $/wait hour and chain-ups × $/chain-up are always added when those rates are filled in. Wait hours are separate from hours. A blank rate is not charged.</li>' +
        '<li>When you approve a ticket its rates are locked onto it, so changing a rate later only affects tickets not yet approved. You can give one ticket special rates on the ticket itself.</li>' +
        '<li>Drivers never see rates or dollar amounts.</li></ul></div>');
    }
    function pageRateForm(q, id) {
      if (!admin()) return C.go('#/loads');
      var isDef = id === 'default', r = isDef ? defaultRow() : id === 'new' ? null : S().get('customer_rates', id);
      if (id !== 'new' && !isDef && !r) return C.layout('Rates', '<h1>Rates</h1><div class="card muted">That rate is not on this device. <a href="#/load-rates">Back to rates</a></div>');
      r = r || { customer: id === 'new' ? q.customer || '' : '', basis: 'both' };
      var nf = function (l, n, x, hint) { return C.field(l, n, x == null ? '' : x, { type: 'number', step: '0.01', hint: hint, extra: 'min="0" max="100000" inputmode="decimal"' }); };
      C.layout(isDef ? 'Default rate' : r.id ? 'Rate for ' + r.customer : 'New customer rate',
        '<div class="page-head"><div><div class="eyebrow"><a href="#/load-rates">Rates</a></div><h1>' + (isDef ? 'Default rate' : r.id ? esc(r.customer) : 'New customer rate') + '</h1></div></div>' +
        '<form data-form="lt-rate" data-id="' + (isDef ? DEFAULT_ID : r.id || '') + '" data-default="' + (isDef ? '1' : '') + '" class="card" id="lr-form"><div class="grid">' +
        (isDef ? '' : C.field('Customer *', 'customer', r.customer || '', { required: true, placeholder: 'as written on the tickets', extra: 'list="lr-customers" autocomplete="off"' })) +
        C.select('Billing', 'basis', BASIS, r.basis) + nf('$ per m³', 'rate_m3', r.rate_m3) + nf('$ per hour', 'rate_hour', r.rate_hour) + nf('$ per wait hour', 'rate_wait', r.rate_wait) + nf('$ per chain-up', 'chainup_charge', r.chainup_charge, 'flat, each') + '</div>' +
        C.field('Notes', 'notes', r.notes || '', { type: 'textarea' }) + datalist('lr-customers', distinct('customer')) +
        '<p class="muted">Leave a rate blank to not charge that line. Changes apply to tickets that are not approved yet.</p>' +
        '<div class="actions"><button class="btn" id="lr-save">' + icon('check') + ' Save rate</button>' + (r.id && !isDef ? '<button type="button" class="btn sec danger" data-act="lt-rate-delete" data-id="' + r.id + '" id="lr-delete">Delete</button>' : '') + '</div></form>');
    }
    C.forms['lt-rate'] = function (f, d) {
      if (!admin()) return;
      var isDef = f.dataset['default'] === '1', id = f.dataset.id || null, name = isDef ? null : C.str(d.customer);
      if (!isDef && !name) return C.toast('Enter the customer name.');
      var clash = !isDef && customerRow(name); if (clash && clash.id !== id) return C.toast('There is already a rate for ' + clash.customer + '.');
      var m = { rate_m3: C.num(d.rate_m3), rate_hour: C.num(d.rate_hour), rate_wait: C.num(d.rate_wait), chainup_charge: C.num(d.chainup_charge) };
      if (Object.keys(m).some(function (k) { return m[k] != null && (m[k] < 0 || m[k] > 100000); })) return C.toast('Rates must be between 0 and 100000.');
      var old = id ? S().get('customer_rates', id) : null;
      S().save('customer_rates', Object.assign({}, old || {}, m, { id: id || window.FleetSync.uuid(), customer: name, is_default: isDef, basis: ['m3', 'hourly'].indexOf(d.basis) >= 0 ? d.basis : 'both', notes: C.str(d.notes), created_by: old ? old.created_by : me().id, deleted: false }))
        .then(function () { C.flash('ok', 'Rate saved.'); C.go('#/load-rates'); }).catch(function (e) { C.toast('Could not save: ' + (e && e.message || e)); });
    };
    C.acts['lt-rate-delete'] = function (el) {
      if (!admin() || !window.confirm('Delete this rate? Tickets that are not approved yet will use the default rate.')) return;
      S().remove('customer_rates', el.dataset.id).then(function () { C.flash('ok', 'Rate deleted.'); C.go('#/load-rates'); });
    };

    // ---------- Excel export (SheetJS, loaded on demand from the app files so it works offline) ----------
    function loadXLSX() {
      if (window.XLSX) return Promise.resolve(window.XLSX);
      return new Promise(function (res, rej) {
        var s = document.createElement('script'); s.src = 'js/vendor/xlsx.mini.min.js';
        s.onload = function () { window.XLSX ? res(window.XLSX) : rej(new Error('Excel exporter did not load')); };
        s.onerror = function () { rej(new Error('Could not load the Excel exporter. Open the app once with service, then try again.')); };
        document.head.appendChild(s);
      });
    }
    function asDate(s) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; }
    function asDT(s) { if (!s) return null; var d = new Date(s); return isNaN(d) ? null : d; }
    var MONEY = '"$"#,##0.00';
    function cols() {
      var A = admin(), rt = function (k) { return function (t) { var r = ratesFor(t); return r && r[k] != null ? +r[k] : null; }; }, am = function (k) { return function (t) { return ratesFor(t) ? amounts(t)[k] : null; }; };
      var c = [
        ['Date', function (t) { return asDate(t.ticket_date); }, 11], ['Ticket #', function (t) { return t.ticket_number || ''; }, 12], ['Driver', function (t) { return driverLabel(t.driver_id); }, 18],
        ['Truck', function (t) { return unitLabel(t.unit_id); }, 9], ['Trailer', function (t) { return unitLabel(t.trailer_id); }, 9], ['Customer', function (t) { return t.customer || ''; }, 20],
        ['PO / AFE', function (t) { return t.po_afe || ''; }, 14], ['From (LSD / site)', function (t) { return t.from_location || ''; }, 22], ['To (facility / LSD)', function (t) { return t.to_location || ''; }, 22],
        ['Product', function (t) { return t.product || ''; }, 16], ['Volume (m³)', function (t) { return t.volume_m3 == null ? null : +t.volume_m3; }, 11],
        ['Start', function (t) { return hm(t.start_time); }, 7], ['End', function (t) { return hm(t.end_time); }, 7], ['Hours', function (t) { return t.hours == null ? null : +t.hours; }, 7],
        ['Wait hours', function (t) { return t.wait_hours == null ? null : +t.wait_hours; }, 10], ['Chain-ups', function (t) { return +t.chain_ups || 0; }, 10]];
      if (A) c = c.concat([
        ['Billing', function (t) { var r = ratesFor(t); return r ? BASIS_SHORT[r.basis] : ''; }, 12], ['Rate $/m³', rt('rate_m3'), 10], ['Rate $/hour', rt('rate_hour'), 11], ['Rate $/wait hour', rt('rate_wait'), 15], ['Chain-up charge $', rt('chainup_charge'), 17],
        ['Rate source', function (t) { var r = ratesFor(t); return r ? rateSrcLabel(r) : 'no rate set'; }, 24],
        ['Volume $', am('vol'), 11], ['Hourly $', am('hr'), 11], ['Wait $', am('wait'), 10], ['Chain-up $', am('chain'), 11], ['Total $', am('total'), 12]]);
      return c.concat([
        ['Status', function (t) { return t.status === 'approved' ? 'Approved' : 'Submitted'; }, 10], ['Approved by', function (t) { return t.approved_by ? C.driverName(t.approved_by) : ''; }, 16],
        ['Approved at', function (t) { return asDT(t.approved_at); }, 17], ['Notes', function (t) { return t.notes || ''; }, 40], ['Photos', function (t) { return (t.photo_paths || []).length; }, 7],
        ['Entered', function (t) { return asDT(t.created_at); }, 17], ['Last changed', function (t) { return asDT(t.updated_at); }, 17], ['Ticket ID', function (t) { return t.id; }, 37]]);
    }
    function buildWorkbook(X, list, f) {
      var A = admin(), wb = X.utils.book_new(), COLS = cols();
      var aoa = [COLS.map(function (c) { return c[0]; })].concat(list.slice().reverse().map(function (t) { return COLS.map(function (c) { return c[1](t); }); }));
      var ws = X.utils.aoa_to_sheet(aoa, { cellDates: true });
      // date / number formats
      var range = X.utils.decode_range(ws['!ref']);
      for (var r = 1; r <= range.e.r; r++) {
        COLS.forEach(function (c, ci) {
          var cell = ws[X.utils.encode_cell({ r: r, c: ci })]; if (!cell) return;
          if (cell.t === 'd') cell.z = ci === 0 ? 'yyyy-mm-dd' : 'yyyy-mm-dd hh:mm';
          else if (cell.t === 'n' && /\$/.test(c[0])) cell.z = MONEY;
          else if (cell.t === 'n' && /^(Volume \(m³\)|Hours|Wait hours)$/.test(c[0])) cell.z = '0.00';
        });
      }
      ws['!cols'] = COLS.map(function (c) { return { wch: c[2] }; });
      ws['!autofilter'] = { ref: ws['!ref'] };
      X.utils.book_append_sheet(wb, ws, 'Tickets');
      // totals sheet
      var desc = ['Month: ' + monthLabel(f.month)];
      if (f.unit) desc.push('Unit: ' + unitLabel(f.unit)); if (f.driver) desc.push('Driver: ' + driverLabel(f.driver));
      if (f.customer) desc.push('Customer: ' + f.customer); if (f.status) desc.push('Status: ' + f.status);
      if (!A) desc.push('Driver: ' + me().name);
      var T = [[(C.DB.settings.company_name || 'Fleet') + ' — load ticket totals'], [desc.join(' · ')], ['Exported ' + C.fmtDT(new Date().toISOString()) + ' by ' + me().name], []], moneyRows = [];
      var line = function (label, x) { var l = [label, x.n, r2(x.m3), r2(x.hours), r2(x.wait), x.chain]; if (A) l = l.concat([r2(x.av), r2(x.ah), r2(x.aw), r2(x.ac), r2(x.amt)]); return l; };
      var block = function (title, rows) {
        T.push([title, 'Tickets', 'Volume (m³)', 'Hours', 'Wait hours', 'Chain-ups'].concat(A ? ['Volume $', 'Hourly $', 'Wait $', 'Chain-up $', 'Total $'] : []));
        rows.forEach(function (x) { T.push(line(x.label, x)); if (A) moneyRows.push(T.length - 1); });
        T.push(line('Total', sum(list))); if (A) moneyRows.push(T.length - 1); T.push([]);
      };
      block('By month', byMonth(list)); block('By unit (truck)', byUnit(list)); if (A) block('By driver', byDriver(list)); block('By customer', byCustomer(list));
      var ws2 = X.utils.aoa_to_sheet(T);
      if (A) moneyRows.forEach(function (ri) { for (var ci = 6; ci <= 10; ci++) { var cell = ws2[X.utils.encode_cell({ r: ri, c: ci })]; if (cell) cell.z = MONEY; } });
      ws2['!cols'] = [{ wch: 34 }, { wch: 9 }, { wch: 12 }, { wch: 9 }, { wch: 11 }, { wch: 10 }].concat(A ? [{ wch: 12 }, { wch: 12 }, { wch: 11 }, { wch: 12 }, { wch: 13 }] : []);
      X.utils.book_append_sheet(wb, ws2, 'Totals');
      return wb;
    }
    function fileName(f) {
      var bits = ['load-tickets', f.month === 'all' ? 'all-months' : f.month];
      if (f.unit) bits.push(unitLabel(f.unit)); if (f.driver) bits.push(driverLabel(f.driver)); if (!admin()) bits.push(me().name);
      if (f.customer) bits.push(f.customer);
      return bits.join('-').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').slice(0, 120) + '.xlsx';
    }
    C.acts['lt-export'] = function () {
      var f = readFilter(C.parseHash().q), list = applyFilter(f);
      if (!list.length) return C.toast('No tickets in this filter to export.');
      loadXLSX().then(function (X) {
        var buf = X.write(buildWorkbook(X, list, f), { bookType: 'xlsx', type: 'array', compression: true });
        C.download(fileName(f), buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        C.toast('Exported ' + list.length + ' ticket' + (list.length === 1 ? '' : 's') + ' to Excel.');
      }).catch(function (e) { C.toast(e.message || String(e)); });
    };

    // ---------- tiles for home / dashboard ----------
    function monthSum(uid) { var m = month0(); return sum(all().filter(function (t) { return String(t.ticket_date).slice(0, 7) === m && (!uid || t.driver_id === uid); })); }
    function adminTile() { var s = monthSum(); return '<a class="stat s-loads" href="#/loads" id="tile-loads">' + icon('fileText', 'stat-ic') + '<b>' + s.n + '</b>Load tickets this month · ' + n2(s.m3) + ' m³' + (s.amt ? ' · ' + money(s.amt) : '') + '</a>'; }
    function driverCard() {
      var s = monthSum(me().id);
      return '<div class="card lt-mine" id="lt-mine"><div class="card-h"><b>' + icon('fileText') + ' My loads — ' + esc(monthLabel(month0())) + '</b><a href="#/loads">All my tickets →</a></div>' +
        '<div class="lt-mine-n"><span><b>' + s.n + '</b> tickets</span><span><b>' + n2(s.m3) + '</b> m³</span><span><b>' + n2(s.hours) + '</b> h</span><span><b>' + n2(s.wait) + '</b> wait h</span><span><b>' + s.chain + '</b> chain-ups</span></div>' +
        '<div class="actions"><a class="btn" href="#/load/new" id="lt-add-home">' + icon('plus') + ' Add load ticket</a></div></div>';
    }
    function route(p, q) {
      var m;
      if (p === '/loads') { pageList(q); return true; }
      if (p === '/load/new') { pageForm(q, null); return true; }
      if ((m = p.match(/^\/load\/([0-9a-fA-F-]{36})$/))) { pageForm(q, m[1]); return true; }
      if (p === '/load-rates') { pageRates(); return true; }
      if ((m = p.match(/^\/load-rate\/(new|default|[0-9a-fA-F-]{36})$/))) { pageRateForm(q, m[1]); return true; }
      return false;
    }
    return { route: route, adminTile: adminTile, driverCard: driverCard, sum: sum, applyFilter: applyFilter, readFilter: readFilter, buildWorkbook: buildWorkbook, loadXLSX: loadXLSX };
  };
})();
