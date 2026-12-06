/* Lease operators (fleet_45).
   - A lease admin (a lease operator the admin gave a limited admin side) gets "My fleet": a dashboard for the units he owns, the loads and
     revenue on them (tickets.js #/lease/loads) and his own change log. The database decides what he can read and change (RLS); this file
     only shows it.
   - The admin gets "Lease admin changes": every change a lease admin made, who and when, with Undo (admin_revert_lease_change). */
(function () {
  window.FleetLease = function (C, LT) {
    var esc = C.esc;
    var TABLE_LABEL = { units: 'Unit', maintenance_schedules: 'Maintenance schedule', maintenance_logs: 'Maintenance log', maintenance_log_costs: 'Maintenance cost', defects: 'Defect / repair', defect_repair_costs: 'Repair cost', inspections: 'Inspection', binder_docs: 'Document / binder', load_tickets: 'Load (approval)', load_ticket_rates: 'Load rate' };
    var SKIP = { id: 1, created_at: 1, updated_at: 1, synced_at: 1, created_by: 1 };
    function me() { return C.user; }
    function myUnits() { return C.DB.units.filter(function (u) { return u.owner_id === me().id && u.status !== 'sold'; }).sort(function (a, b) { return a.unit_number.localeCompare(b.unit_number, 'en', { numeric: true }); }); }
    function money(v) { return '$' + (Math.round((+v || 0) * 100) / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

    function pageDash() {
      if (!C.isLeaseAdmin()) return C.denied();
      var units = myUnits(), w = C.windows(), month = C.today().slice(0, 7), s = LT && LT.leaseSummary ? LT.leaseSummary(month) : null;
      var items = [], defects = [];
      units.forEach(function (u) { items = items.concat(C.reminders(u.id)); defects = defects.concat(C.openDefects(u.id)); });
      var due = items.filter(function (i) { return i.level === 'expired' || i.level === 'window1' || i.level === 'window2'; });
      var tile = function (id, cls, val, label, href) { return '<a class="stat ' + cls + '" id="' + id + '" href="' + href + '"><b>' + val + '</b>' + esc(label) + '</a>'; };
      C.layout('My fleet', '<div class="page-head"><div><div class="eyebrow">Lease admin · ' + esc(me().name) + '</div><h1>My fleet <span class="muted">' + esc(units.map(function (u) { return u.unit_number; }).join(', ') || 'no units yet') + '</span></h1></div>' +
        '<div class="actions"><a class="btn" href="#/units/new" id="lease-add-unit">+ Add unit</a><a class="btn sec" href="#/lease/loads" id="lease-loads-link">Loads &amp; revenue</a></div></div>' +
        '<div class="stats" id="lease-tiles">' + tile('lease-tile-units', 's-units', units.length, 'Units I own', '#/units') +
        tile('lease-tile-due', due.length ? 's-inc' : 's-comp', due.length, 'Expiries / service due', '#/lease') +
        tile('lease-tile-defects', defects.length ? 's-inc' : 's-comp', defects.length, 'Open repairs', '#/repairs') +
        tile('lease-tile-loads', 's-loads', s ? s.n : 0, 'Loads this month', '#/lease/loads') +
        tile('lease-tile-rev', 's-mine', s ? money(s.amt) : '$0.00', 'Revenue this month (approved)', '#/lease/loads') + '</div>' +
        '<h2>My units</h2><div class="card table-wrap"><table class="tbl" id="lease-units"><thead><tr><th>Unit</th><th>Type</th><th>Plate</th><th>Driver</th><th>Insurance</th><th>Registration</th><th>CVIP</th><th>Open repairs</th></tr></thead><tbody>' +
        (units.map(function (u) {
          var d = function (v) { return v ? esc(v) : '<span class="muted">—</span>'; };
          return '<tr data-unit="' + esc(u.unit_number) + '"><td><a href="#/unit/' + u.id + '"><b>' + esc(u.unit_number) + '</b></a></td><td>' + esc(u.type) + '</td><td>' + d(u.plate) + '</td><td>' + d(C.driverName(u.driver_id)) + '</td><td>' + d(u.insurance_expiry) + '</td><td>' + d(u.registration_expiry) + '</td><td>' + d(u.cvip_expiry) + '</td><td>' + C.openDefects(u.id).length + '</td></tr>';
        }).join('') || '<tr><td colspan="8" class="muted">No units are marked as yours yet. The office picks the owner on Edit unit.</td></tr>') + '</tbody></table></div>' +
        '<h2 id="lease-due">Expiries and service due</h2><div class="card table-wrap"><table class="tbl"><thead><tr><th>Unit</th><th>Item</th><th>Due</th><th>Status</th></tr></thead><tbody>' +
        (due.map(function (i) { return '<tr><td><a href="#/unit/' + i.unit.id + '">' + esc(i.unit.unit_number) + '</a></td><td>' + esc(i.kind) + '</td><td>' + esc(i.due_date || i.detail || '') + '</td><td>' + C.badge(i.level, w) + '</td></tr>'; }).join('') || '<tr><td colspan="4" class="muted">Nothing due soon.</td></tr>') + '</tbody></table></div>' +
        '<p class="muted" id="lease-scope-note">This is your own admin side: only the equipment you own and the loads on it. Anarchy\'s other units, company totals, rate cards and other drivers\' pay are not shown. The office can see and undo every change you make here.</p>');
    }

    function diffRows(c) {
      var o = c.old_row || {}, n = c.new_row || {}, keys = Object.keys(n).filter(function (k) { return !SKIP[k] && (c.action === 'insert' ? n[k] != null && n[k] !== '' && n[k] !== false : JSON.stringify(o[k]) !== JSON.stringify(n[k])); });
      var v = function (x) { return x == null || x === '' ? '—' : typeof x === 'object' ? JSON.stringify(x) : String(x); };
      return keys.map(function (k) { return '<div class="lease-diff"><b>' + esc(k.replace(/_/g, ' ')) + '</b>: ' + (c.action === 'insert' ? esc(v(n[k])) : '<s>' + esc(v(o[k])) + '</s> → ' + esc(v(n[k]))) + '</div>'; }).join('') || '<span class="muted">no field change</span>';
    }
    function pageLog() {
      var A = C.isAdmin(), L = C.isLeaseAdmin();
      if (!A && !L) return C.denied();
      if (!C.online()) return C.layout('Change log', '<h1>Change log</h1><div class="flash warn">The change log needs service.</div>');
      C.layout('Change log', '<h1>' + (A ? 'Lease admin changes' : 'My change log') + '</h1><p class="muted">Loading…</p>');
      C.sb.from('lease_admin_changes').select('*').order('changed_at', { ascending: false }).limit(300).then(function (r) {
        if (r.error) return C.layout('Change log', '<h1>Change log</h1><div class="flash err">' + esc(r.error.message) + '</div>');
        var rows = r.data || [];
        C.layout('Change log', '<div class="page-head"><div><div class="eyebrow">' + (A ? 'Admin · review and overrule' : 'Lease admin') + '</div><h1>' + (A ? 'Lease admin changes' : 'My change log') + '</h1></div></div>' +
          '<p class="muted">' + (A ? 'Every change a lease admin made to their own units, maintenance, repairs, inspections and documents, with who and when. Undo puts the row back the way it was (or removes what they added). You can also edit any of their units directly, or switch their lease admin access off on their Users page.' : 'Every change you made on your lease admin side. The office can see and undo these.') + '</p>' +
          '<div class="card table-wrap"><table class="tbl" id="lease-log"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Unit</th><th>Change</th>' + (A ? '<th></th>' : '') + '</tr></thead><tbody>' +
          (rows.map(function (c) {
            return '<tr data-change="' + c.id + '"' + (c.reverted_at ? ' class="lease-reverted"' : '') + '><td class="nw">' + esc(C.fmtDT(c.changed_at)) + '</td><td>' + esc(c.changed_by_name || C.driverName(c.changed_by) || '') + '</td><td>' + esc(TABLE_LABEL[c.table_name] || c.table_name) + ' · ' + (c.action === 'insert' ? 'added' : 'edited') + '</td>' +
              '<td>' + esc(c.unit_id ? C.unitNo(c.unit_id) : '') + '</td><td>' + diffRows(c) + '</td>' +
              (A ? '<td>' + (c.reverted_at ? '<span class="badge b-ok">Undone ' + esc(C.fmtDT(c.reverted_at)) + '</span>' : '<button class="btn sm danger" data-act="lease-revert" data-id="' + c.id + '" id="lease-revert-' + c.id + '">Undo</button>') + '</td>' : '') + '</tr>';
          }).join('') || '<tr><td colspan="6" class="muted">No changes yet.</td></tr>') + '</tbody></table></div>');
      });
    }
    C.acts['lease-revert'] = function (el) {
      if (!C.isAdmin() || C.needOnline() || !confirm('Undo this change? The row goes back the way it was before the lease admin changed it.')) return;
      C.sb.rpc('admin_revert_lease_change', { p_id: el.dataset.id }).then(function (r) {
        if (r.error) { C.flash('err', r.error.message); return C.render(); }
        return C.S.sync().then(function () { C.flash('ok', 'Change undone.'); C.render(); });
      });
    };
    function route(p, q) {
      if (p === '/lease') { pageDash(q); return true; }
      if (p === '/lease-log') { pageLog(q); return true; }
      return false;
    }
    return { route: route };
  };
})();
