/* Fleet Manager — Repairs & maintenance history.
   One list of every maintenance / repair history entry (maintenance_logs) across all units, newest first, with the unit picker
   ("All units" or one unit), sort by date or by unit, search (work done, shop, invoice number) and an entry-type filter.
   Each entry shows the unit, date, work done, shop, and the attached invoices / photos as buttons.
   Access follows the existing rules, nothing new:
     entries  maintenance_logs: every member can read them (lease operators only their own units) -> everyone signed in gets the list
     costs    maintenance_log_costs: admin only (lease operators: their own units)
     files    safety-files logs/<log id>/: admin only (lease operators: their own units) — invoices can show dollar amounts,
              so drivers see the entries but not the attachments, exactly as on the unit page. */
(function () {
  'use strict';
  window.FleetRMHistory = function (C) {
    var esc = C.esc;
    function S() { return C.S; }
    var TYPE = { maintenance: 'Maintenance / repair', inspection: 'Inspection', note: 'Note' };
    function typeLabel(t) { return TYPE[t] || (t ? t.charAt(0).toUpperCase() + t.slice(1) : '—'); }
    function money(n) { return n == null || n === '' ? '' : Number(n).toLocaleString('en-CA', { style: 'currency', currency: 'CAD' }); }
    function seesUnit(u) { return !C.isLeaseAdmin() || !!(u && C.leaseOwns(u.id)); }
    function canSeeMoney(unitId) { return C.adminView() || C.leaseOwns(unitId); }   // same rule as the unit page history
    function units() { return C.DB.units.filter(seesUnit).sort(C.byUnitType); }
    function unitNo(id) { var u = S().get('units', id); return u ? u.unit_number : '(deleted unit)'; }
    function work(l) { return C.logWork ? C.logWork(l) : (l.work_done || ''); }   // office: full text incl. costs (fleet_54); drivers: the work description only
    function invoiceNo(p) { var m = String(p).split('/').pop().match(/^(?:invoice|receipt)[-_ ]?(.+?)(?:-\d+)?\.[a-z0-9]+$/i); return m ? m[1] : ''; }
    function entries() { return C.DB.logs.filter(function (l) { return seesUnit(S().get('units', l.unit_id)); }); }
    function haystack(l) {
      return [work(l), l.shop, unitNo(l.unit_id), l.date, (l.file_paths || []).map(function (p) { var n = invoiceNo(p); return n + ' ' + (n ? 'invoice ' + n + ' #' + n : ''); }).join(' ')].join(' ').toLowerCase();
    }
    function href(q, over) {
      var o = Object.assign({}, q, over || {}), s = Object.keys(o).filter(function (k) { return o[k] != null && o[k] !== '' && !(k === 'unit' && o[k] === 'all') && !(k === 'sort' && o[k] === 'date'); }).map(function (k) { return k + '=' + encodeURIComponent(o[k]); }).join('&');
      return '#/rm-history' + (s ? '?' + s : '');
    }
    function button(cls, label) { return C.user ? '<a class="btn ' + (cls || 'sec') + '" id="rmh-btn" href="#/rm-history">' + C.icon('clock') + ' ' + (label || 'History') + '</a>' : ''; }

    function fileButtons(l) {
      var files = l.file_paths || []; if (!files.length) return '';
      if (!canSeeMoney(l.unit_id)) return '';   // attachments are admin-only (storage rules)
      var pdfs = files.filter(function (p) { return /\.pdf$/i.test(p); }).length, img = 0, pdf = 0;
      return '<div class="rmh-files">' + files.map(function (p) {
        var isPdf = /\.pdf$/i.test(p), n = invoiceNo(p), lab;
        if (isPdf) { pdf++; lab = /\/invoice-(?:WO|FG)-/i.test(p) ? 'Work order PDF' : /\/receipt[-_]/i.test(p) ? 'Receipt PDF' + (n ? ' ' + n : '') : (!/^in-house \(our crew\)/i.test(String(l.shop || '').trim()) && woFor(l) ? 'Shop invoice PDF' : (n ? 'Invoice ' + n : 'Invoice PDF') + (pdfs > 1 && !n ? ' ' + pdf : '')); }
        else { img++; lab = (!/^in-house \(our crew\)/i.test(String(l.shop || '').trim()) && woFor(l) ? 'Shop invoice' : 'Photo ' + img); }
        return '<a class="btn sm sec" data-file-link="' + esc(p) + '">' + (isPdf ? '📄 ' : '📷 ') + esc(lab) + '</a>';
      }).join(' ') + '</div>';
    }
    function woFor(l) { return C.woForLog ? C.woForLog(l) : null; }
    function woHref(w) { return C.woOpenHref ? C.woOpenHref(w.id) : ('#/workorder/' + w.id); }
    function entryHtml(l, showUnit) {
      var u = S().get('units', l.unit_id), sc = l.schedule_id && S().get('maintenance_schedules', l.schedule_id);
      var cost = canSeeMoney(l.unit_id) ? C.logCost(l.id) : null;
      var wo = woFor(l), open = wo ? woHref(wo) : '';
      var pdf = C.historyWoPdf ? C.historyWoPdf(l) : '', tap = !!(pdf || wo);
      var aria = pdf ? 'Open work order PDF' : (wo ? 'Open ' + (wo.wo_number != null ? ((wo.wo_prefix || 'WO') + '-' + String(wo.wo_number).padStart(4, '0')) : 'work order') : '');
      return '<div class="rmh-item' + (tap ? ' rmh-item-wo' : '') + '" data-log="' + l.id + '" data-unit="' + l.unit_id + '"' +
        (wo ? ' data-wo="' + wo.id + '"' : '') + (pdf ? ' data-wo-pdf="' + esc(pdf) + '"' : (wo ? ' data-wo-open="' + esc(open) + '"' : '')) +
        (tap ? ' tabindex="0" role="link" aria-label="' + esc(aria) + '"' : '') + '><div class="rmh-top">' +
        (showUnit ? '<a class="rmh-unit" href="' + href({}, { unit: l.unit_id }) + '">' + esc(u ? u.unit_number : '(deleted unit)') + '</a>' : '') +
        '<span class="rmh-date">' + esc(l.date || '') + '</span><span class="badge b-unknown rmh-type">' + esc(typeLabel(l.entry_type)) + (sc ? ' · ' + esc(sc.name) : '') + '</span>' + C.pending('maintenance_logs', l.id) +
        (cost != null ? '<b class="rmh-cost">' + money(cost) + '</b>' : '') + '</div>' +
        '<div class="rmh-work">' + esc(work(l)) + '</div>' +
        '<div class="muted rmh-meta">' + [l.shop ? esc(l.shop) : '', l.odometer != null ? Number(l.odometer).toLocaleString('en-CA') + ' km' : '', l.hours != null ? Number(l.hours).toLocaleString('en-CA') + ' h' : '', l.created_by_name ? 'entered by ' + esc(l.created_by_name) : ''].filter(Boolean).join(' · ') + '</div>' +
        fileButtons(l) + '</div>';
    }

    function page(q) {
      if (!C.user) return C.denied();
      q = q || {};
      var us = units().filter(function (u) { return !C.maintUnitInScope || C.maintUnitInScope(u, q && q.mv); }), allowIds = {}; us.forEach(function (u) { allowIds[u.id] = 1; });
      var all = entries().filter(function (l) { return allowIds[l.unit_id]; }), sel = q.unit && us.filter(function (u) { return u.id === q.unit; })[0];
      var list = sel ? all.filter(function (l) { return l.unit_id === sel.id; }) : all;
      var types = []; all.forEach(function (l) { if (l.entry_type && types.indexOf(l.entry_type) < 0) types.push(l.entry_type); }); types.sort();
      if (q.type) list = list.filter(function (l) { return l.entry_type === q.type; });
      var words = String(q.q || '').toLowerCase().split(/\s+/).filter(Boolean);
      if (words.length) list = list.filter(function (l) { var h = haystack(l); return words.every(function (w) { return h.indexOf(w.replace(/^#/, '')) >= 0; }); });
      var byUnit = q.sort === 'unit';
      var newest = function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')) || String(b.created_at || '').localeCompare(String(a.created_at || '')); };
      list.sort(byUnit ? function (a, b) { return unitNo(a.unit_id).localeCompare(unitNo(b.unit_id), 'en', { numeric: true }) || newest(a, b); } : newest);
      var files = 0; list.forEach(function (l) { if (canSeeMoney(l.unit_id)) files += (l.file_paths || []).length; });
      var total = null; if (list.some(function (l) { return canSeeMoney(l.unit_id); })) total = list.reduce(function (s, l) { return s + (canSeeMoney(l.unit_id) ? Number(C.logCost(l.id)) || 0 : 0); }, 0);
      var opt = function (u) { return '<option value="' + u.id + '"' + (sel && sel.id === u.id ? ' selected' : '') + '>' + esc(u.unit_number + (u.make ? ' — ' + [u.year, u.make, u.model].filter(Boolean).join(' ') : '')) + '</option>'; };
      var body = '', lastUnit = null;
      list.forEach(function (l) {
        if (byUnit && l.unit_id !== lastUnit) {
          lastUnit = l.unit_id; var n = list.filter(function (x) { return x.unit_id === l.unit_id; }).length;
          body += '<h3 class="rmh-group" data-unit-group="' + l.unit_id + '">' + esc(unitNo(l.unit_id)) + ' <span class="muted">(' + n + ')</span></h3>';
        }
        body += entryHtml(l, !byUnit && !sel);
      });
      var filtered = !!(sel || q.q || q.type);
      C.layout('Repairs & maintenance history', '<div class="page-head"><div><div class="eyebrow">' + (C.adminView() ? 'Maintenance' : 'Equipment') + ' · ' + esc((C.activeBrand ? C.activeBrand().company_name : C.DB.settings.company_name)) + '</div><h1>Repairs &amp; maintenance history</h1></div></div>' + (C.maintScopeBar ? C.maintScopeBar('#/rm-history', q) : '') +
        '<div class="card rmh-filters" id="rmh-filters"><div class="grid">' +
        '<label>Unit<select id="rmh-unit" data-rmh="unit"><option value="all"' + (sel ? '' : ' selected') + '>All units</option>' + us.map(opt).join('') + '</select></label>' +
        '<label>Sort by<select id="rmh-sort" data-rmh="sort"><option value="date"' + (byUnit ? '' : ' selected') + '>Date (newest first)</option><option value="unit"' + (byUnit ? ' selected' : '') + '>Unit</option></select></label>' +
        '<label class="rmh-search">Search<input type="search" id="rmh-q" data-rmh="q" value="' + esc(q.q || '') + '" placeholder="work done, shop or invoice #"></label>' +
        (types.length > 1 ? '<label>Type<select id="rmh-type" data-rmh="type"><option value="">All types</option>' + types.map(function (t) { return '<option value="' + esc(t) + '"' + (q.type === t ? ' selected' : '') + '>' + esc(typeLabel(t)) + '</option>'; }).join('') + '</select></label>' : '') +
        '</div>' + (filtered ? '<div class="actions" style="margin-bottom:0"><a class="btn sm sec" id="rmh-clear" href="#/rm-history">Clear filters</a></div>' : '') + '</div>' +
        '<p class="muted" id="rmh-count">' + list.length + (list.length === 1 ? ' entry' : ' entries') + (sel ? ' for ' + esc(sel.unit_number) : ' across all units') + (files ? ' · ' + files + (files === 1 ? ' attachment' : ' attachments') : '') + (total ? ' · total ' + money(total) : '') + '</p>' +
        '<div class="card rmh-list" id="rmh-list">' + (body || '<p class="muted">No history entries' + (filtered ? ' match these filters' : ' yet') + '.</p>') + '</div>');
    }

    function current() { var r = C.parseHash(); return Object.assign({}, r && r.q || {}); }
    function setParam(k, v) {
      var q = current(); q[k] = v; if (!v || v === 'all') delete q[k];
      var s = Object.keys(q).filter(function (x) { return q[x] != null && q[x] !== ''; }).map(function (x) { return x + '=' + encodeURIComponent(q[x]); }).join('&');
      var next = '#/rm-history' + (s ? '?' + s : '');
      if (k === 'q') { try { history.replaceState(history.state, '', location.pathname + location.search + next); } catch (e) { } C.render(); }
      else C.go(next);
    }
    var timer = null;
    document.addEventListener('change', function (e) {
      var t = e.target; if (!t || !t.hasAttribute || !t.hasAttribute('data-rmh')) return;
      var k = t.getAttribute('data-rmh'); if (k === 'q') return; setParam(k, t.value);
    });
    document.addEventListener('input', function (e) {
      var t = e.target; if (!t || !t.hasAttribute || t.getAttribute('data-rmh') !== 'q') return;
      var v = t.value; clearTimeout(timer);
      timer = setTimeout(function () { var pos = t.selectionStart; setParam('q', v); var n = document.getElementById('rmh-q'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (er) { } } }, 250);
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target && e.target.id === 'rmh-q') e.preventDefault(); });

    function route(p, q) { if (p === '/rm-history') { page(q || {}); return true; } return false; }
    return { route: route, button: button };
  };
})();
