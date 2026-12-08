/* Fleet Manager — Work orders (sample).
   Start a work order on ONE unit, tick the open defects and due maintenance items being fixed right now (plus any "other" line),
   note who is doing it, the costs and photos, then complete it. Completing uses the tables that already exist:
     defects -> repaired (log_id set) · maintenance_schedules -> last done date/km moved forward · one maintenance_logs entry
     with the total cost (maintenance_log_costs) so the unit history stays in one place.
   Only the work_orders table itself is new (supabase/fleet_48_work_orders.sql). Office (admin) only. */
(function () {
  'use strict';
  window.FleetWorkOrders = function (C) {
    var esc = C.esc, PH = {}; // wo key ('new' or id) -> photos picked on screen, not saved yet [{blob,url}]
    function S() { return C.S; }
    function A() { return C.adminView(); }
    function num4(n) { return String(n == null ? '' : n).padStart(4, '0'); }
    function woNo(w) { return w.wo_number != null ? 'WO-' + num4(w.wo_number) : 'Work order'; }
    function all() { return S().list('work_orders'); }
    function units() { return C.DB.units.filter(function (u) { return u.status !== 'sold'; }).sort(C.byUnitType); }
    function unitOpt(u) { return [u.id, u.unit_number + (u.make ? ' — ' + [u.year, u.make, u.model].filter(Boolean).join(' ') : '') + (u.type !== 'truck' ? ' (' + C.typeLabel(u.type) + ')' : '')]; }
    function money(n) { return n == null || n === '' ? '—' : Number(n).toLocaleString('en-CA', { style: 'currency', currency: 'CAD' }); }
    function total(w) { return w.parts_cost == null && w.labour_cost == null ? null : (Number(w.parts_cost) || 0) + (Number(w.labour_cost) || 0); }
    function unitDefects(uid) { return C.openDefects(uid).sort(function (a, b) { return (a.severity === 'major' ? 0 : 1) - (b.severity === 'major' ? 0 : 1) || String(a.reported_at).localeCompare(String(b.reported_at)); }); }
    function unitSchedules(uid) { return C.DB.schedules.filter(function (s) { return s.unit_id === uid; }).sort(function (a, b) { return a.name.localeCompare(b.name); }); }
    function maintItems(uid) { var m = {}; C.reminders(uid).forEach(function (i) { if (i.cat === 'maintenance' && i.schedule) m[i.schedule.id] = i; }); return m; }
    function shops() { var seen = {}, out = []; C.DB.logs.forEach(function (l) { var s = l.shop && String(l.shop).trim(); if (s && !seen[s.toLowerCase()]) { seen[s.toLowerCase()] = 1; out.push(s); } }); return out.sort(); }
    function statusPill(w) { return '<span class="badge ' + (w.status === 'open' ? 'b-window1' : w.status === 'completed' ? 'b-ok' : 'b-unknown') + '">' + (w.status === 'open' ? 'Open' : w.status === 'completed' ? 'Completed' : 'Cancelled') + '</span>'; }
    function itemCount(w) { return (w.defect_ids || []).length + (w.schedule_ids || []).length + (w.other_items || []).length; }
    function startHref(uid) { return '#/workorder/new' + (uid ? '?unit=' + uid : ''); }
    function startButton(uid, cls) { return A() ? '<a class="btn ' + (cls || '') + '" id="wo-start-btn" href="' + startHref(uid) + '">+ Start work order</a>' : ''; }

    // ---------- one line in a list ----------
    function row(w, showUnit) {
      var u = S().get('units', w.unit_id);
      return '<a class="rp-item wo-row" data-wo="' + w.id + '" href="#/workorder/' + w.id + '"><span class="rp-i-main"><b>' + esc(woNo(w)) + (showUnit ? ' · ' + esc(u ? u.unit_number : '(deleted unit)') : '') + '</b> ' + statusPill(w) + C.pending('work_orders', w.id) +
        '<span class="muted rp-i-note">' + itemCount(w) + (itemCount(w) === 1 ? ' item' : ' items') + ' · ' + (w.status === 'completed' ? 'completed ' + esc(w.completed_on || '') : 'opened ' + esc(w.opened_on || '')) + (w.shop ? ' · ' + esc(w.shop) : '') + (w.status === 'completed' && total(w) != null ? ' · ' + money(total(w)) : '') + '</span></span><span class="btn sm sec rp-go">' + (w.status === 'open' ? 'Open' : 'View') + '</span></a>';
    }

    // ---------- list page ----------
    function listPage() {
      if (!A()) return C.denied();
      var list = all().sort(function (a, b) { return (b.wo_number || 0) - (a.wo_number || 0); });
      var open = list.filter(function (w) { return w.status === 'open'; }), done = list.filter(function (w) { return w.status === 'completed'; }).slice(0, 20);
      C.layout('Work orders', '<div class="page-head"><div><div class="eyebrow">Maintenance · ' + esc(C.DB.settings.company_name) + '</div><h1>Work orders</h1></div></div>' +
        '<p class="muted">Start a work order when a unit goes in for repairs or service, pick what is being fixed, and complete it when the work is done. Completing it marks the defects repaired, the maintenance items done and adds one entry to the unit’s history.</p>' +
        '<div class="actions">' + startButton('', '') + '<a class="btn sec" href="#/repairs">Repairs needed</a></div>' +
        '<h2>Open <span class="muted">(' + open.length + ')</span></h2><div class="card">' + (open.length ? '<div class="rp-items">' + open.map(function (w) { return row(w, true); }).join('') + '</div>' : '<p class="muted">No open work orders.</p>') + '</div>' +
        '<h2>Completed <span class="muted">(latest ' + done.length + ')</span></h2><div class="card">' + (done.length ? '<div class="rp-items">' + done.map(function (w) { return row(w, true); }).join('') + '</div>' : '<p class="muted">Nothing completed yet.</p>') + '</div>');
    }

    // ---------- the checklist form (start + edit) ----------
    function photoBlock(key, paths) {
      return '<div class="wo-photos"><label class="btn sm sec photo-btn">📷 Add photo / receipt<input type="file" accept="image/*" capture="environment" data-wo-photo="' + key + '" hidden></label>' +
        '<span class="thumbs" id="wo-thumbs">' + (paths || []).map(function (p) { return C.photoTag(p); }).join('') + '</span><span class="thumbs" id="wo-new-thumbs"></span></div>';
    }
    function formHtml(u, w) {
      var picked = { d: (w && w.defect_ids) || [], s: (w && w.schedule_ids) || [] };
      var defs = unitDefects(u.id), scheds = unitSchedules(u.id), mi = maintItems(u.id), wnd = C.windows();
      // keep a picked item visible even if it is no longer open / due (e.g. fixed in the meantime)
      var due = scheds.filter(function (s) { var i = mi[s.id]; return picked.s.indexOf(s.id) >= 0 || (i && (i.level === 'expired' || i.level === 'window1' || i.level === 'window2')); });
      var rest = scheds.filter(function (s) { return due.indexOf(s) < 0; });
      var chk = function (name, on, inner, cls) { return '<label class="wo-item ' + (cls || '') + '"><input type="checkbox" name="' + name + '"' + (on ? ' checked' : '') + '><span class="wo-i-main">' + inner + '</span></label>'; };
      var defRow = function (d) {
        return chk('df_' + d.id, picked.d.indexOf(d.id) >= 0, '<b>' + esc(d.item_label) + '</b> <span class="badge ' + (d.severity === 'major' ? 'b-dnd' : 'b-window1') + '">' + (d.severity === 'major' ? 'Do not drive' : 'Needs repair') + '</span>' +
          (d.note ? '<span class="muted rp-i-note">' + esc(d.note) + '</span>' : '') + '<span class="muted rp-i-note">' + (d.inspection_id ? 'From pre-trip' : 'Repair sheet') + ' · ' + esc(C.fmtDT(d.reported_at)) + (C.driverName(d.reported_by, d.reported_by_name) ? ' · ' + esc(C.driverName(d.reported_by, d.reported_by_name)) : '') + '</span>' +
          ((d.photo_paths || []).length ? '<span class="rp-i-photos">' + d.photo_paths.map(function (p) { return C.photoTag(p); }).join('') + '</span>' : ''), 'wo-def');
      };
      var schRow = function (s) {
        var i = mi[s.id], n = i ? i.level : 'unknown';
        return chk('sc_' + s.id, picked.s.indexOf(s.id) >= 0, '<b>' + esc(s.name) + '</b> ' + C.badge(n, wnd) + '<span class="muted rp-i-note">' + esc([i && i.due_date ? 'due ' + i.due_date : '', i && i.detail, 'last done ' + (s.last_done_date || 'never') + (s.last_done_km != null ? ' at ' + s.last_done_km.toLocaleString('en-CA') + ' km' : '')].filter(Boolean).join(' · ')) + '</span>', 'wo-sch');
      };
      var open = w && w.status === 'open';
      return '<form data-form="workorder" id="wo-form" class="card" data-unit="' + u.id + '" data-id="' + (w ? w.id : '') + '">' +
        '<div class="grid">' + C.field('Date opened *', 'opened_on', (w && w.opened_on) || C.today(), { type: 'date', required: true }) + C.field('Odometer (km)', 'odometer', w && w.odometer != null ? w.odometer : u.odometer, { type: 'number' }) +
        '<label>Who is doing the work <span class="hint">shop / mechanic, or In-house</span><input type="text" name="shop" list="wo-shops" value="' + esc(w ? w.shop : '') + '" placeholder="e.g. Peace Country Truck Repair, or In-house"><datalist id="wo-shops">' + shops().map(function (s) { return '<option value="' + esc(s) + '">'; }).join('') + '</datalist></label></div>' +
        '<div class="wo-sec"><h2>Open defects on ' + esc(u.unit_number) + ' <span class="muted">(' + defs.length + ')</span></h2>' + (defs.length ? '<div class="wo-list">' + defs.map(defRow).join('') + '</div>' : '<p class="muted">No open defects on this unit.</p>') + '</div>' +
        '<div class="wo-sec"><h2>Maintenance due or overdue <span class="muted">(' + due.length + ')</span></h2>' + (due.length ? '<div class="wo-list">' + due.map(schRow).join('') + '</div>' : '<p class="muted">Nothing due on this unit.</p>') +
        (rest.length ? '<details class="wo-more"' + (rest.some(function (s) { return picked.s.indexOf(s.id) >= 0; }) ? ' open' : '') + '><summary>Other scheduled services (' + rest.length + ')</summary><div class="wo-list">' + rest.map(schRow).join('') + '</div></details>' : '') + '</div>' +
        '<div class="wo-sec"><h2>Other work</h2>' + C.field('Anything else being done — one per line', 'other_items', ((w && w.other_items) || []).join('\n'), { type: 'textarea', placeholder: 'e.g. Replace wiper blades' }) + '</div>' +
        '<div class="wo-sec"><h2>Costs &amp; notes</h2><div class="grid">' + C.field('Parts (CAD)', 'parts_cost', w && w.parts_cost != null ? w.parts_cost : '', { type: 'number', step: '0.01' }) + C.field('Labour (CAD)', 'labour_cost', w && w.labour_cost != null ? w.labour_cost : '', { type: 'number', step: '0.01' }) +
        '<div class="wo-total"><span class="muted">Total</span><b id="wo-total">' + money(w ? total(w) : null) + '</b></div></div>' +
        C.field('Notes', 'notes', w ? w.notes : '', { type: 'textarea' }) + photoBlock(w ? w.id : 'new', w ? w.file_paths : []) + '</div>' +
        (open ? '<div class="wo-sec"><h2>Complete</h2><div class="grid">' + C.field('Completed on', 'completed_on', C.today(), { type: 'date' }) + '</div>' +
          '<p class="muted" style="margin:.2rem 0">Completing marks every ticked defect repaired, resets every ticked maintenance item (last done = the completed date and odometer) and adds one maintenance-history entry with the total cost.</p></div>' : '') +
        '<div class="actions">' + (open ? '<button type="button" id="wo-complete" data-act="wo-complete">✔ Complete work order</button><button class="sec" id="wo-save">Save changes</button><button type="button" class="btn sm danger" id="wo-cancel" data-act="wo-cancel">Cancel work order</button>' :
          '<button id="wo-start">Start work order</button><a class="btn sec" href="#/workorders">Cancel</a>') + '</div></form>';
    }

    // ---------- start page ----------
    function newPage(q) {
      if (!A()) return C.denied();
      var us = units(), u = q.unit && us.filter(function (x) { return x.id === q.unit; })[0];
      if (!u) PH['new'] = [];
      C.layout('Start work order', '<div class="page-head"><div><div class="eyebrow">Maintenance · ' + esc(C.DB.settings.company_name) + '</div><h1>Start work order</h1></div></div>' +
        '<div class="card"><label>Unit being repaired / serviced *<select id="wo-unit" data-wo-unit>' + '<option value="">— choose a unit —</option>' + us.map(function (x) { var o = unitOpt(x); return '<option value="' + esc(o[0]) + '"' + (u && u.id === x.id ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></label>' +
        (u ? '' : '<p class="muted" style="margin-bottom:0">Pick the unit first. Its open defects and due maintenance items then show up to tick.</p>') + '</div>' +
        (u ? formHtml(u, null) : ''));
      if (u) thumbs();
    }

    // ---------- one work order ----------
    function viewPage(id) {
      if (!A()) return C.denied();
      var w = S().get('work_orders', id); if (!w) return C.go('#/workorders');
      var u = S().get('units', w.unit_id); if (!u) return C.go('#/workorders');
      if (w.status === 'open') {
        C.layout(woNo(w), '<div class="page-head"><div><div class="eyebrow">Work order · <a href="#/unit/' + u.id + '">' + esc(u.unit_number) + '</a></div><h1>' + esc(woNo(w)) + ' ' + statusPill(w) + C.pending('work_orders', w.id) + '</h1></div></div>' +
          (C.doNotDrive(u.id) ? '<div class="dnd-msg">⛔ ' + esc(u.unit_number) + ' has an open major defect — do not drive until it is repaired.</div>' : '') + formHtml(u, w));
        thumbs(); return;
      }
      // completed / cancelled: read-only summary
      var log = w.log_id && S().get('maintenance_logs', w.log_id);
      var dRows = (w.defect_ids || []).map(function (i) { var d = S().get('defects', i); return d ? '<li data-defect="' + d.id + '">' + (d.status === 'repaired' ? '✅ ' : '⬜ ') + '<b>' + esc(d.item_label) + '</b> <span class="muted">' + (d.status === 'repaired' ? 'repaired ' + esc(d.repaired_at || '') : 'still open') + '</span></li>' : ''; }).join('');
      var sRows = (w.schedule_ids || []).map(function (i) { var s = S().get('maintenance_schedules', i); return s ? '<li data-schedule="' + s.id + '">' + (w.status === 'completed' ? '✅ ' : '⬜ ') + '<b>' + esc(s.name) + '</b> <span class="muted">last done ' + esc(s.last_done_date || '—') + (s.last_done_km != null ? ' · ' + s.last_done_km.toLocaleString('en-CA') + ' km' : '') + '</span></li>' : ''; }).join('');
      var oRows = (w.other_items || []).map(function (t) { return '<li>' + (w.status === 'completed' ? '✅ ' : '⬜ ') + esc(t) + '</li>'; }).join('');
      C.layout(woNo(w), '<div class="page-head"><div><div class="eyebrow">Work order · <a href="#/unit/' + u.id + '">' + esc(u.unit_number) + '</a></div><h1>' + esc(woNo(w)) + ' ' + statusPill(w) + '</h1></div></div>' +
        (w.status === 'completed' ? '<div class="flash ok" id="wo-done-msg">Work order completed ' + esc(w.completed_on || '') + '. ' + (itemCount(w)) + (itemCount(w) === 1 ? ' item' : ' items') + ' done, one entry added to ' + esc(u.unit_number) + '’s maintenance history' + (total(w) != null ? ' (' + money(total(w)) + ')' : '') + '.</div>' : '<div class="flash warn">This work order was cancelled. Nothing was changed on the unit.</div>') +
        '<div class="card"><dl class="kv"><dt>Unit</dt><dd><a href="#/unit/' + u.id + '">' + esc(u.unit_number) + '</a> <span class="muted">' + esc([u.year, u.make, u.model].filter(Boolean).join(' ')) + '</span></dd><dt>Opened</dt><dd>' + esc(w.opened_on || '—') + '</dd>' +
        (w.status === 'completed' ? '<dt>Completed</dt><dd>' + esc(w.completed_on || '—') + '</dd>' : '') + '<dt>Odometer</dt><dd>' + (w.odometer != null ? w.odometer.toLocaleString('en-CA') + ' km' : '—') + '</dd><dt>Done by</dt><dd>' + esc(w.shop || '—') + '</dd>' +
        '<dt>Parts</dt><dd>' + money(w.parts_cost) + '</dd><dt>Labour</dt><dd>' + money(w.labour_cost) + '</dd><dt>Total</dt><dd><b>' + money(total(w)) + '</b></dd><dt>Notes</dt><dd>' + esc(w.notes || '—') + '</dd></dl></div>' +
        '<h2>Items</h2><div class="card"><ul class="wo-done-list">' + (dRows + sRows + oRows || '<li class="muted">No items.</li>') + '</ul>' +
        ((w.file_paths || []).length ? '<div class="rp-i-photos">' + w.file_paths.map(function (p) { return C.photoTag(p); }).join('') + '</div>' : '') + '</div>' +
        '<div class="actions">' + (log ? '<a class="btn" id="wo-history" href="#/unit/' + u.id + '">See in ' + esc(u.unit_number) + ' history</a>' : '') + '<a class="btn sec" href="#/workorders">All work orders</a>' + '</div>');
    }

    // ---------- unit page card ----------
    function unitCard(u) {
      if (!A()) return '';
      var list = all().filter(function (w) { return w.unit_id === u.id; }).sort(function (a, b) { return (b.wo_number || 0) - (a.wo_number || 0); });
      return '<h2 id="unit-workorders">Work orders <span class="muted">(' + list.length + ')</span></h2><div class="card">' + (list.length ? '<div class="rp-items">' + list.slice(0, 6).map(function (w) { return row(w, false); }).join('') + '</div>' : '<p class="muted" style="margin-top:0">No work orders on this unit yet.</p>') +
        '<div class="actions" style="margin-top:.6rem">' + startButton(u.id, '') + '</div></div>';
    }

    // ---------- saving ----------
    function thumbs() {
      var el = document.getElementById('wo-new-thumbs'); if (!el) return;
      var key = (document.getElementById('wo-form') || {}).dataset ? (document.getElementById('wo-form').dataset.id || 'new') : 'new';
      el.innerHTML = (PH[key] || []).map(function (p, n) { return '<span class="thumb-wrap"><img class="thumb" src="' + p.url + '" alt="new photo ' + (n + 1) + '"><button type="button" class="thumb-x" data-act="wo-photo-remove" data-n="' + n + '">✕</button></span>'; }).join('');
    }
    function read(f) {
      var d = {}; new FormData(f).forEach(function (v, k) { d[k] = v; });
      var u = S().get('units', f.dataset.unit), id = f.dataset.id || '', w = id ? S().get('work_orders', id) : null, dIds = [], sIds = [];
      Object.keys(d).forEach(function (k) {
        if (k.indexOf('df_') === 0) { var df = S().get('defects', k.slice(3)); if (df && df.unit_id === u.id && (df.status === 'open' || (w && (w.defect_ids || []).indexOf(df.id) >= 0))) dIds.push(df.id); }
        else if (k.indexOf('sc_') === 0) { var sc = S().get('maintenance_schedules', k.slice(3)); if (sc && sc.unit_id === u.id) sIds.push(sc.id); }
      });
      var other = String(d.other_items || '').split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
      return { u: u, w: w, d: d, defect_ids: dIds, schedule_ids: sIds, other_items: other };
    }
    function nextNumber() { return all().reduce(function (m, w) { return Math.max(m, w.wo_number || 0); }, 0) + 1; }
    function upload(key, id, existing) {
      var paths = (existing || []).slice(), n = paths.length;
      return (PH[key] || []).reduce(function (p, ph) { return p.then(function () { n++; var path = 'repairs/' + id + '/wo-' + n + '.jpg'; paths.push(path); return S().putFile(path, ph.blob); }); }, Promise.resolve()).then(function () { return paths; });
    }
    function save(f, mode) {
      var r = read(f), u = r.u, d = r.d, w = r.w; if (!u) return Promise.resolve(null);
      if (w && w.status !== 'open') { C.flash('err', 'That work order is already ' + w.status + '.'); C.go('#/workorder/' + w.id); return Promise.resolve(null); }
      var opened = C.dt(d.opened_on); if (!opened) { C.flash('err', 'Date opened is required.'); C.render(); return Promise.resolve(null); }
      if (mode !== 'save' && !r.defect_ids.length && !r.schedule_ids.length && !r.other_items.length) { C.flash('err', 'Tick at least one item (or write an other line) for this work order.'); C.render(); return Promise.resolve(null); }
      var id = w ? w.id : window.FleetSync.uuid(), key = w ? w.id : 'new';
      return upload(key, id, w ? w.file_paths : []).then(function (paths) {
        var row = Object.assign({ status: 'open', created_by: C.user.id, created_by_name: C.user.name, wo_number: nextNumber() }, w || {}, {
          id: id, unit_id: u.id, opened_on: opened, odometer: C.int(d.odometer), shop: C.str(d.shop), notes: C.str(d.notes), defect_ids: r.defect_ids, schedule_ids: r.schedule_ids, other_items: r.other_items,
          parts_cost: C.num(d.parts_cost), labour_cost: C.num(d.labour_cost), file_paths: paths });
        return S().save('work_orders', row, 'upsert');
      }).then(function (row) { delete PH[key]; r.row = row; return r; });
    }
    C.forms.workorder = function (f) {
      if (!A() || !C.S) return;
      save(f, f.dataset.id ? 'save' : 'start').then(function (r) {
        if (!r) return;
        C.flash('ok', (f.dataset.id ? woNo(r.row) + ' saved.' : woNo(r.row) + ' started on ' + r.u.unit_number + '.') + (C.online() ? '' : ' Saved on this device — it will upload when you have service.'));
        C.go('#/workorder/' + r.row.id);
      }).catch(function (e) { C.flash('err', 'Could not save: ' + C.errText(e)); C.render(); });
    };
    C.acts['wo-complete'] = function (el) {
      var f = el.closest('form'); if (!f || !A()) return;
      var r = read(f), n = r.defect_ids.length + r.schedule_ids.length + r.other_items.length, when = C.dt(f.elements.completed_on.value);
      if (!when) { C.flash('err', 'Completed on date is required.'); return C.render(); }
      if (!n) { C.flash('err', 'Tick at least one item (or write an other line) before completing.'); return C.render(); }
      if (!window.confirm('Complete this work order? ' + r.defect_ids.length + ' defect(s) will be marked repaired and ' + r.schedule_ids.length + ' maintenance item(s) marked done.')) return;
      el.disabled = true;
      save(f, 'complete').then(function (s) {
        if (!s) { el.disabled = false; return; }
        return complete(s.row, when).then(function (row) {
          C.flash('ok', woNo(row) + ' completed.' + (C.online() ? '' : ' Saved on this device — it will upload when you have service.'));
          C.go('#/workorder/' + row.id);
        });
      }).catch(function (e) { el.disabled = false; C.flash('err', 'Could not complete: ' + C.errText(e)); C.render(); });
    };
    // completing: defects repaired, schedules reset, ONE history entry with the cost
    function complete(w, when) {
      var u = S().get('units', w.unit_id), odo = w.odometer, tot = total(w), me = C.user;
      var defs = (w.defect_ids || []).map(function (i) { return S().get('defects', i); }).filter(function (d) { return d && d.status === 'open'; });
      var scs = (w.schedule_ids || []).map(function (i) { return S().get('maintenance_schedules', i); }).filter(Boolean);
      var lines = defs.map(function (d) { return 'Repaired: ' + d.item_label; }).concat(scs.map(function (s) { return 'Service: ' + s.name; })).concat((w.other_items || []).map(function (t) { return 'Other: ' + t; }));
      var work = woNo(w) + ' — ' + lines.join('; ') + (w.notes ? ' — ' + w.notes : '');
      var logRow = { unit_id: u.id, schedule_id: scs.length === 1 ? scs[0].id : null, entry_type: 'maintenance', date: when, odometer: odo, work_done: work, shop: w.shop || null, file_paths: w.file_paths || [], created_by: me.id, created_by_name: me.name };
      return S().save('maintenance_logs', logRow, 'upsert').then(function (log) {
        var jobs = [C.saveLogCost(log.id, tot)];
        defs.forEach(function (d) { jobs.push(S().save('defects', Object.assign({}, d, { status: 'repaired', repaired_at: when, repair_note: woNo(w) + (w.shop ? ' (' + w.shop + ')' : '') + (w.notes ? ': ' + w.notes : ''), repaired_by: me.id, log_id: log.id }), 'upsert')); });
        scs.forEach(function (s) {   // same rule as a maintenance entry: only move "last done" forward
          if (s.last_done_date && when < s.last_done_date) return;
          var ns = Object.assign({}, s, { last_done_date: when }); if (odo != null && (s.last_done_km == null || odo >= s.last_done_km)) ns.last_done_km = odo;
          jobs.push(S().save('maintenance_schedules', ns, 'upsert'));
        });
        if (odo != null && (u.odometer == null || odo > u.odometer)) jobs.push(S().saveLocal('units', Object.assign({}, u, { odometer: odo })));   // the server moves it too
        jobs.push(S().save('work_orders', Object.assign({}, w, { status: 'completed', completed_on: when, log_id: log.id }), 'upsert'));
        return Promise.all(jobs).then(function (all) { return all[all.length - 1]; });
      });
    }
    C.acts['wo-cancel'] = function (el) {
      var f = el.closest('form'), w = f && f.dataset.id && S().get('work_orders', f.dataset.id); if (!w || w.status !== 'open' || !A()) return;
      if (!window.confirm('Cancel this work order? Nothing on the unit is changed.')) return;
      S().save('work_orders', Object.assign({}, w, { status: 'cancelled' }), 'upsert').then(function () { C.flash('ok', woNo(w) + ' cancelled.'); C.go('#/workorders'); });
    };
    C.acts['wo-photo-remove'] = function (el) { var f = document.getElementById('wo-form'), key = f && f.dataset.id || 'new'; if (PH[key]) { PH[key].splice(+el.dataset.n, 1); thumbs(); } };
    document.addEventListener('change', function (e) {
      var t = e.target; if (!t || !t.hasAttribute) return;
      if (t.hasAttribute('data-wo-unit')) { C.go('#/workorder/new' + (t.value ? '?unit=' + t.value : '')); return; }
      if (t.hasAttribute('data-wo-photo')) {
        var file = t.files[0], key = t.getAttribute('data-wo-photo'); t.value = ''; if (!file) return;
        C.compressImage(file).then(function (blob) { (PH[key] = PH[key] || []).push({ blob: blob, url: URL.createObjectURL(blob) }); C.setDirty(true); thumbs(); }).catch(function (er) { C.toast(er.message); });
      }
    });
    document.addEventListener('input', function (e) {
      var t = e.target; if (!t || !t.name || (t.name !== 'parts_cost' && t.name !== 'labour_cost')) return;
      var f = t.form, el = document.getElementById('wo-total'); if (!f || !el) return;
      var p = C.num(f.elements.parts_cost.value), l = C.num(f.elements.labour_cost.value);
      el.textContent = p == null && l == null ? '—' : money((p || 0) + (l || 0));
    });

    function route(p, q) {
      var m;
      if (p === '/workorders') { listPage(); return true; }
      if (p === '/workorder/new') { newPage(q); return true; }
      if ((m = p.match(/^\/workorder\/([0-9a-fA-F-]{36})$/))) { viewPage(m[1]); return true; }
      return false;
    }
    return { route: route, unitCard: unitCard, startButton: startButton, startHref: startHref };
  };
})();
