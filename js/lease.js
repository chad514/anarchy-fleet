/* Lease operators (fleet_45 + fleet_60).
   - A lease admin gets a company switcher between Anarchy Logistics (normal driver mode on Chad's units) and his own company
     (e.g. Fiesel Group) with his own company name, logo upload, colours, address, GST #, fleet dashboard, units, documents,
     loads & revenue, drivers & pay statements, and change log — all scoped strictly to his own units and drivers by RLS.
   - The admin (Chad) still sees all of his info on the Anarchy side and gets "Lease admin changes" with Undo. */
(function () {
  window.FleetLease = function (C, LT) {
    var esc = C.esc;
    var TABLE_LABEL = { units: 'Unit', maintenance_schedules: 'Maintenance schedule', maintenance_logs: 'Maintenance log', maintenance_log_costs: 'Maintenance cost', defects: 'Defect / repair', defect_repair_costs: 'Repair cost', inspections: 'Inspection', binder_docs: 'Document / binder', load_tickets: 'Load (approval)', load_ticket_rates: 'Load rate', lease_company_settings: 'Company branding' };
    var SKIP = { id: 1, created_at: 1, updated_at: 1, synced_at: 1, created_by: 1 };
    function me() { return C.user; }
    function brand() { return C.leaseCompany ? C.leaseCompany(me().id) : { company_name: 'My fleet', logo: '', primary_color: '#2563eb', header_color: '#1e293b', gst_number: '', company_address: '', company_phone: '' }; }
    function myUnits() { return C.DB.units.filter(function (u) { return u.owner_id === me().id && u.status !== 'sold'; }).sort(function (a, b) { return a.unit_number.localeCompare(b.unit_number, 'en', { numeric: true }); }); }
    function myDrivers() {
      var uid = me().id, units = myUnits(), seen = {}, out = [];
      var add = function (p, kind) { if (!p || p.deleted || seen[p.id]) return; seen[p.id] = 1; out.push({ id: p.id, name: p.full_name || p.email || C.driverName(p.id) || 'Driver', email: p.email || '', kind: kind }); };
      var selfP = C.S.get('profiles', uid) || { id: uid, full_name: me().name, email: me().email };
      add(selfP, 'Owner / driver');
      (C.S.list('profiles') || []).forEach(function (p) { if (!p.deleted && p.lease_operator_id === uid) add(p, 'Lease op driver'); });
      units.forEach(function (u) { if (u.driver_id && !seen[u.driver_id]) { var p = C.S.get('profiles', u.driver_id) || { id: u.driver_id, full_name: C.driverName(u.driver_id) }; add(p, 'Assigned driver'); } });
      return out;
    }
    function money(v) { return '$' + (Math.round((+v || 0) * 100) / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

    function pageDash() {
      if (!C.isLeaseAdmin()) return C.denied();
      var b = brand(), units = myUnits(), drivers = myDrivers(), w = C.windows(), month = C.today().slice(0, 7), s = LT && LT.leaseSummary ? LT.leaseSummary(month) : null;
      var items = [], defects = [];
      units.forEach(function (u) { items = items.concat(C.reminders(u.id)); defects = defects.concat(C.openDefects(u.id)); });
      var due = items.filter(function (i) { return i.level === 'expired' || i.level === 'window1' || i.level === 'window2'; });
      var tile = function (id, cls, val, label, href) { return '<a class="stat ' + cls + '" id="' + id + '" href="' + href + '"><b>' + val + '</b>' + esc(label) + '</a>'; };
      C.layout(b.company_name, '<div class="page-head"><div><div class="eyebrow">Company admin · ' + esc(me().name) + '</div><h1>' +
        (b.logo ? '<img src="' + esc(b.logo) + '" alt="logo" style="height:30px;vertical-align:middle;margin-right:.45rem;border-radius:6px;background:#fff;padding:2px">' : '') +
        esc(b.company_name) + ' <span class="muted">' + esc(units.map(function (u) { return u.unit_number; }).join(', ') || 'no units yet') + '</span></h1></div>' +
        '<div class="actions"><a class="btn" href="#/units/new" id="lease-add-unit">+ Add unit</a><a class="btn sec" href="#/workorders" id="lease-wo-link">Work orders</a><a class="btn sec" href="#/rm-history" id="lease-rmh-link">Maint. history</a><a class="btn sec" href="#/lease/loads" id="lease-loads-link">Loads &amp; revenue</a><a class="btn sec" href="#/lease/drivers" id="lease-drivers-link">Drivers (' + drivers.length + ')</a><a class="btn sec" href="#/lease/settings" id="lease-settings-link">Branding</a></div></div>' +
        '<div class="stats" id="lease-tiles">' + tile('lease-tile-units', 's-units', units.length, 'Units I own', '#/units?own=1') +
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
        '<p class="muted" id="lease-scope-note">This is ' + esc(b.company_name) + '\'s admin side: only your own equipment, drivers, branding, documents and loads. Switch back to Anarchy at the top anytime to drive Anarchy\'s units. The office can still view your info and undo admin changes if needed.</p>');
    }

    function pageSettings() {
      if (!C.isLeaseAdmin()) return C.denied();
      var b = brand();
      C.layout('Company branding', '<div class="page-head"><div><div class="eyebrow">Company admin · ' + esc(me().name) + '</div><h1>Company branding &amp; settings</h1></div>' +
        '<div class="actions"><a class="btn sec" href="#/lease">Back to dashboard</a></div></div>' +
        '<form data-form="lease-settings" class="card" id="lease-settings-form"><h2 style="margin-top:0">Name, colours &amp; invoice details</h2><div class="grid">' +
        C.field('Company name *', 'company_name', b.company_name, { required: true, placeholder: 'e.g. Fiesel Group', extra: 'id="lease-company-name"' }) +
        '<label>Primary colour (buttons, links)<input type="color" name="primary_color" value="' + esc(b.primary_color || '#2563eb') + '" style="height:2.6rem;padding:.2rem"></label>' +
        '<label>Header colour<input type="color" name="header_color" value="' + esc(b.header_color || '#1e293b') + '" style="height:2.6rem;padding:.2rem"></label>' +
        C.field('GST / business number', 'gst_number', b.gst_number || '', { placeholder: 'Optional — printed on statements & invoices' }) +
        C.field('Phone', 'company_phone', b.company_phone || '', { placeholder: 'Optional — printed on work orders and schedules' }) +
        '<label>Company address <span class="hint">one line per line</span><textarea name="company_address" rows="3" placeholder="">' + esc(b.company_address || '') + '</textarea></label>' +
        '</div><div class="actions"><button id="lease-settings-save">Save branding</button></div></form>' +
        '<div class="card" id="lease-logo-card"><h2 style="margin-top:0">Company logo</h2>' +
        (b.logo ? '<p><img src="' + esc(b.logo) + '" style="max-height:80px;max-width:240px;border-radius:8px;background:#fff;padding:4px" alt="company logo" id="lease-logo-preview"> <span class="muted">Uploaded logo</span></p>' : '<p class="muted">No logo uploaded yet. Upload your logo to show it in the header and on your statements and invoices.</p>') +
        '<div class="actions"><input type="file" id="lease-logo-file" accept="image/*" style="max-width:320px">' +
        (b.logo ? '<button type="button" class="btn sm sec" data-act="lease-logo-clear" id="lease-logo-clear">Remove logo</button>' : '') +
        '</div><p class="muted">Resized to about 300 px and used only on ' + esc(b.company_name) + ' screens, statements and invoices.</p></div>');
    }

    function pageDrivers(q) {
      if (!C.isLeaseAdmin()) return C.denied();
      var b = brand(), month = /^d{4}-d{2}$/.test((q && q.month) || '') ? q.month : C.today().slice(0, 7);
      var drivers = myDrivers();
      var allRows = LT && LT.leaseDriverRows ? LT.leaseDriverRows(me().id, month) : [];
      C.layout('Drivers & pay', '<div class="page-head"><div><div class="eyebrow">' + esc(b.company_name) + '</div><h1>Drivers &amp; pay <span class="muted">' + esc(month) + '</span></h1></div>' +
        '<div class="actions"><a class="btn sec" href="#/lease/loads?month=' + encodeURIComponent(month) + '">Loads &amp; revenue</a><a class="btn sec" href="#/lease">Dashboard</a></div></div>' +
        '<p class="muted">Drivers assigned to ' + esc(b.company_name) + '\'s units or marked as a Lease op driver under you. Only loads on your units are shown.</p>' +
        '<div class="card table-wrap"><table class="tbl" id="lease-drivers-tbl"><thead><tr><th>Driver</th><th>Role</th><th>Loads (' + esc(month) + ')</th><th class="num">Approved revenue</th><th></th></tr></thead><tbody>' +
        (drivers.map(function (d) {
          var dr = allRows.filter(function (r) { return r.t.driver_id === d.id; });
          var rev = dr.reduce(function (n, r) { return n + (r.amt || 0); }, 0);
          return '<tr data-driver="' + d.id + '"><td><b>' + esc(d.name) + '</b></td><td><span class="badge b-sep">' + esc(d.kind) + '</span></td><td>' + dr.length + '</td><td class="num">' + money(rev) + '</td><td><a class="btn sm sec" href="#/lease/statement/' + d.id + '?month=' + encodeURIComponent(month) + '">Pay statement</a></td></tr>';
        }).join('') || '<tr><td colspan="5" class="muted">No drivers yet.</td></tr>') + '</tbody></table></div>');
    }

    function pageStatement(q, drvId) {
      if (!C.isLeaseAdmin()) return C.denied();
      var b = brand(), month = /^d{4}-d{2}$/.test((q && q.month) || '') ? q.month : C.today().slice(0, 7);
      var drivers = myDrivers(), drv = drivers.filter(function (d) { return d.id === drvId; })[0];
      if (!drv) return C.denied();
      var rows = (LT && LT.leaseDriverRows ? LT.leaseDriverRows(me().id, month) : []).filter(function (r) { return r.t.driver_id === drvId; });
      var totM3 = 0, totH = 0, totRev = 0;
      rows.forEach(function (r) { totM3 += +r.t.volume_m3 || 0; totH += +r.t.hours || 0; totRev += r.amt || 0; });
      var addr = String(b.company_address || '').split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
      C.layout('Statement — ' + drv.name, '<div class="page-head no-print"><div><div class="eyebrow">' + esc(b.company_name) + '</div><h1>Statement — ' + esc(drv.name) + '</h1></div>' +
        '<div class="actions"><button type="button" class="btn" data-act="lt-print">Print / PDF</button><a class="btn sec" href="#/lease/drivers?month=' + encodeURIComponent(month) + '">Back</a></div></div>' +
        '<div class="card print-page" id="lease-statement-card">' +
        '<div style="display:flex;align-items:center;gap:.8rem;border-bottom:2px solid var(--primary);padding-bottom:.75rem;margin-bottom:.9rem">' +
        (b.logo ? '<img src="' + esc(b.logo) + '" alt="logo" style="max-height:58px;max-width:160px;border-radius:6px;background:#fff;padding:3px">' : '') +
        '<div><h2 style="margin:0">' + esc(b.company_name) + '</h2>' +
        (addr.length ? '<div class="muted" style="font-size:.85rem">' + addr.map(esc).join(' · ') + '</div>' : '') +
        (b.gst_number ? '<div class="muted" style="font-size:.82rem">GST #: ' + esc(b.gst_number) + '</div>' : '') +
        '</div></div>' +
        '<p><b>Driver:</b> ' + esc(drv.name) + ' (' + esc(drv.kind) + ') · <b>Month:</b> ' + esc(month) + '</p>' +
        '<div class="table-wrap"><table class="tbl print-items"><thead><tr><th>Date</th><th>Ticket #</th><th>Unit</th><th>Customer</th><th class="num">m³</th><th class="num">Hours</th><th class="num">Revenue</th></tr></thead><tbody>' +
        (rows.map(function (r) {
          return '<tr><td>' + esc(r.t.ticket_date || '') + '</td><td>' + esc(r.t.ticket_number || '') + '</td><td>' + esc(C.unitNo(r.t.unit_id) || '—') + '</td><td>' + esc(r.t.customer || '') + '</td><td class="num">' + (+r.t.volume_m3 || 0) + '</td><td class="num">' + (+r.t.hours || 0) + '</td><td class="num">' + (r.amt != null ? money(r.amt) : '<span class="muted">pending</span>') + '</td></tr>';
        }).join('') || '<tr><td colspan="7" class="muted">No loads on ' + esc(b.company_name) + ' units for ' + esc(month) + '.</td></tr>') +
        '</tbody><tfoot><tr><th colspan="4">Total (' + rows.length + ' load' + (rows.length === 1 ? '' : 's') + ')</th><th class="num">' + (Math.round(totM3 * 100) / 100) + '</th><th class="num">' + (Math.round(totH * 100) / 100) + '</th><th class="num">' + money(totRev) + '</th></tr></tfoot></table></div>' +
        '<p class="muted" style="margin-top:.8rem;font-size:.82rem">Issued by ' + esc(b.company_name) + ' · own-equipment loads only (separate from Anarchy Logistics).</p></div>');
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
        C.layout('Change log', '<div class="page-head"><div><div class="eyebrow">' + (A ? 'Admin · review and overrule' : esc(brand().company_name)) + '</div><h1>' + (A ? 'Lease admin changes' : 'My change log') + '</h1></div></div>' +
          '<p class="muted">' + (A ? 'Every change a lease admin made to their own units, maintenance, repairs, inspections and documents, with who and when. Undo puts the row back the way it was (or removes what they added). You can also edit any of their units directly, or switch their lease admin access off on their Users page.' : 'Every change you made on your company admin side. The office can see and undo these.') + '</p>' +
          '<div class="card table-wrap"><table class="tbl" id="lease-log"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Unit</th><th>Change</th>' + (A ? '<th></th>' : '') + '</tr></thead><tbody>' +
          (rows.map(function (c) {
            return '<tr data-change="' + c.id + '"' + (c.reverted_at ? ' class="lease-reverted"' : '') + '><td class="nw">' + esc(C.fmtDT(c.changed_at)) + '</td><td>' + esc(c.changed_by_name || C.driverName(c.changed_by) || '') + '</td><td>' + esc(TABLE_LABEL[c.table_name] || c.table_name) + ' · ' + (c.action === 'insert' ? 'added' : 'edited') + '</td>' +
              '<td>' + esc(c.unit_id ? C.unitNo(c.unit_id) : '') + '</td><td>' + diffRows(c) + '</td>' +
              (A ? '<td>' + (c.reverted_at ? '<span class="badge b-ok">Undone ' + esc(C.fmtDT(c.reverted_at)) + '</span>' : '<button class="btn sm danger" data-act="lease-revert" data-id="' + c.id + '" id="lease-revert-' + c.id + '">Undo</button>') + '</td>' : '') + '</tr>';
          }).join('') || '<tr><td colspan="6" class="muted">No changes yet.</td></tr>') + '</tbody></table></div>');
      });
    }

    C.forms['lease-settings'] = function (f, d) {
      if (!C.isLeaseAdmin()) return;
      var cur = brand();
      var row = Object.assign({}, cur, {
        id: me().id,
        company_name: C.str(d.company_name) || cur.company_name,
        primary_color: C.str(d.primary_color) || cur.primary_color,
        header_color: C.str(d.header_color) || cur.header_color,
        gst_number: C.str(d.gst_number),
        company_address: C.str(d.company_address),
        company_phone: C.str(d.company_phone),
        deleted: false
      });
      C.S.save('lease_company_settings', row).then(function () {
        if (C.applyTheme) C.applyTheme();
        C.flash('ok', 'Company branding saved.');
        C.render();
      });
    };
    C.acts['lease-logo-clear'] = function () {
      if (!C.isLeaseAdmin()) return;
      var cur = brand();
      C.S.save('lease_company_settings', Object.assign({}, cur, { id: me().id, logo: '', deleted: false })).then(function () {
        if (C.applyTheme) C.applyTheme();
        C.flash('ok', 'Logo removed.');
        C.render();
      });
    };
    document.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || t.id !== 'lease-logo-file' || !t.files || !t.files[0] || !C.isLeaseAdmin()) return;
      var file = t.files[0], r = new FileReader();
      r.onload = function () {
        var img = new Image();
        img.onload = function () {
          var max = 300, sc = Math.min(1, max / Math.max(img.width || 1, img.height || 1));
          var cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(img.width * sc)); cv.height = Math.max(1, Math.round(img.height * sc));
          cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
          var dataUrl = cv.toDataURL('image/png');
          var cur = brand();
          C.S.save('lease_company_settings', Object.assign({}, cur, { id: me().id, logo: dataUrl, deleted: false })).then(function () {
            if (C.applyTheme) C.applyTheme();
            C.flash('ok', 'Company logo updated.');
            C.render();
          });
        };
        img.onerror = function () { C.flash('err', 'Could not read that image.'); C.render(); };
        img.src = r.result;
      };
      r.readAsDataURL(file);
    });
    C.acts['lease-revert'] = function (el) {
      if (!C.isAdmin() || C.needOnline() || !confirm('Undo this change? The row goes back the way it was before the lease admin changed it.')) return;
      C.sb.rpc('admin_revert_lease_change', { p_id: el.dataset.id }).then(function (r) {
        if (r.error) { C.flash('err', r.error.message); return C.render(); }
        return C.S.sync().then(function () { C.flash('ok', 'Change undone.'); C.render(); });
      });
    };

    var UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
    function pageInvoice(q) {
      if (!C.isLeaseAdmin()) return C.denied();
      var b = brand(), month = (q && q.month === 'all') ? 'all' : (/^\d{4}-\d{2}$/.test((q && q.month) || '') ? q.month : C.today().slice(0, 7));
      var year = month !== 'all' ? month.slice(0, 4) : (/^\d{4}$/.test((q && q.year) || '') ? q.year : C.today().slice(0, 4));
      var rows = (LT && LT.leaseDriverRows ? LT.leaseDriverRows(me().id, month, year) : []).filter(function (r) { return r.t.status === 'approved' && r.amt != null; });
      var sub = rows.reduce(function (n, r) { return n + (r.amt || 0); }, 0);
      var gst = Math.round(sub * 5) / 100, grand = Math.round((sub + gst) * 100) / 100;
      var addr = String(b.company_address || '').split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
      C.layout(b.company_name + ' Invoice', '<div class="page-head no-print"><div><div class="eyebrow">' + esc(b.company_name) + '</div><h1>Invoice · ' + esc(month) + '</h1></div>' +
        '<div class="actions"><button type="button" class="btn" data-act="lt-print">Print / PDF</button><a class="btn sec" href="#/lease/loads?month=' + encodeURIComponent(month) + '">Back</a></div></div>' +
        '<div class="card print-page" id="lease-invoice-card">' +
        '<div style="display:flex;align-items:center;gap:.8rem;border-bottom:2px solid var(--primary);padding-bottom:.75rem;margin-bottom:.9rem">' +
        (b.logo ? '<img src="' + esc(b.logo) + '" alt="logo" style="max-height:58px;max-width:160px;border-radius:6px;background:#fff;padding:3px">' : '') +
        '<div><h2 style="margin:0">' + esc(b.company_name) + '</h2>' +
        (addr.length ? '<div class="muted" style="font-size:.85rem">' + addr.map(esc).join(' · ') + '</div>' : '') +
        (b.gst_number ? '<div class="muted" style="font-size:.82rem">GST #: ' + esc(b.gst_number) + '</div>' : '') +
        '</div></div>' +
        '<p><b>Period:</b> ' + esc(month) + ' · <b>Approved loads:</b> ' + rows.length + '</p>' +
        '<div class="table-wrap"><table class="tbl print-items"><thead><tr><th>Date</th><th>Ticket #</th><th>Unit</th><th>Driver</th><th>Customer</th><th class="num">Amount</th></tr></thead><tbody>' +
        (rows.map(function (r) {
          return '<tr><td>' + esc(r.t.ticket_date || '') + '</td><td>' + esc(r.t.ticket_number || '') + '</td><td>' + esc(C.unitNo(r.t.unit_id) || '—') + '</td><td>' + esc(C.driverName(r.t.driver_id) || '') + '</td><td>' + esc(r.t.customer || '') + '</td><td class="num">' + money(r.amt) + '</td></tr>';
        }).join('') || '<tr><td colspan="6" class="muted">No approved loads for ' + esc(month) + '.</td></tr>') +
        '</tbody><tfoot><tr><th colspan="5">Subtotal</th><th class="num">' + money(sub) + '</th></tr>' +
        '<tr><th colspan="5">GST (5%)</th><th class="num">' + money(gst) + '</th></tr>' +
        '<tr><th colspan="5">Total</th><th class="num">' + money(grand) + '</th></tr></tfoot></table></div></div>');
    }
    function route(p, q) {
      var m;
      if (p === '/lease') { pageDash(q); return true; }
      if (p === '/lease/invoice') { pageInvoice(q); return true; }
      if (p === '/lease/settings') { pageSettings(q); return true; }
      if (p === '/lease/drivers') { pageDrivers(q); return true; }
      if ((m = p.match(/^\/lease\/statement\/([0-9a-fA-F-]{36})$/))) { pageStatement(q, m[1]); return true; }
      if (p === '/lease-log') { pageLog(q); return true; }
      return false;
    }
    return { route: route };
  };
})();
