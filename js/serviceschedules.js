/* Fleet Manager — Schedule 1 & Schedule 2 service schedules (v82, hours + auto attach in v120).
   Chad 2026-12-16: "Build a schedule 1 and 2 maintenance for the equipment ... where we can start a work order and select defects
   or a checklist of things for oil change and grease and just a grease service."
     Schedule 1 = oil change & grease service, power units (trucks and pickups / light units)
     Schedule 2 = grease-only service, trucks, pickups, trailers (and equipment with grease points)
   Built on the existing maintenance_schedules table (schedule_kind 's1' / 's2', interval_months, interval_hours). Checklist items and the default
   intervals per unit type live in settings.service_schedules (editable by the office). A work order keeps its checklist + ticks in
   work_orders.service_checklist. No prices anywhere here, so drivers can see schedules, due status and checklists.
   Hours: whichever of km / date / engine hours comes first is due. Setup leaves interval_hours empty; the office types it.
   EXAMPLE data uses Schedule 1 = 300 h and Schedule 2 = 100 h on powered units; trailers have no hours.
   A work order Service type picker (None / Schedule 1 / Schedule 2) attaches the matching schedule. Completing Schedule 1
   also resets Schedule 2, because Schedule 1 includes grease.
   No reminders: Schedule 1 / 2 rows are left out of the reminders and the dashboard Maintenance list; the due status is only shown
   on the schedules themselves. Checklists print / download as a PDF (blank sheet, or a work order's checklist with its ticks). */
(function () {
  'use strict';
  window.FleetServiceSchedules = function (C) {
    var esc = C.esc;
    function S() { return C.S; }
    function A() { return C.adminView(); }
    function office() { return C.isAdmin(); }
    var KINDS = {
      s1: { name: 'Schedule 1', title: 'Schedule 1 — Oil change & grease', short: 'Schedule 1 service', what: 'Oil change and grease', types: ['truck', 'light'],
        checklist: ['Engine oil and filter changed', 'Fuel filters / water separator checked (drained)', 'Air filter checked', 'Coolant level and condition checked', 'Belts and hoses checked',
          'Chassis, driveline and fifth wheel greased', 'Brake adjustment checked', 'Air dryer checked', 'Lights checked', 'Tires checked (tread, pressure, damage)', 'Fluid leaks checked'] },
      s2: { name: 'Schedule 2', title: 'Schedule 2 — Grease service', short: 'Schedule 2 service', what: 'Grease only', types: ['truck', 'light', 'trailer'],
        checklist: ['Chassis grease points greased', 'Driveline / U-joints greased', 'Fifth wheel greased', 'Steering / kingpins greased', 'Suspension and spring pins greased',
          'Trailer grease points greased (landing gear, slack adjusters)', 'Quick visual: lights', 'Quick visual: tires', 'Quick visual: fluid leaks', 'Quick visual: brakes'] }
    };
    var KIND_ORDER = ['s1', 's2'];
    // Placeholder defaults (Chad has not given intervals yet): simple editable defaults.
    var DEF_INTERVALS = { s1: { truck: { km: 25000, months: 6 }, light: { km: 25000, months: 6 } },
      s2: { truck: { km: 10000, months: 3 }, light: { km: 10000, months: 3 }, trailer: { km: 10000, months: 3 } } };
    var TYPE_LABEL = { truck: 'Trucks', light: 'Pickups / light units', trailer: 'Trailers' };

    function cfg() { var s = (C.DB.settings && C.DB.settings.service_schedules) || {}; return s && typeof s === 'object' ? s : {}; }
    function checklist(kind) { var c = cfg()[kind]; return c && Array.isArray(c.checklist) && c.checklist.length ? c.checklist.map(String) : KINDS[kind].checklist.slice(); }
    function typeDefault(kind, type) {
      var c = cfg()[kind], d = c && c.defaults && c.defaults[type], base = (DEF_INTERVALS[kind] || {})[type] || { km: null, months: null };
      if (!d) return { km: base.km, months: base.months, hours: null };
      return { km: d.km == null || d.km === '' ? null : Number(d.km), months: d.months == null || d.months === '' ? null : Number(d.months),
        hours: d.hours == null || d.hours === '' ? null : Number(d.hours) };
    }
    function isService(s) { return !!s && (s.schedule_kind === 's1' || s.schedule_kind === 's2'); }
    function applies(kind, u) { return !!u && KINDS[kind].types.indexOf(u.type) >= 0; }
    function units(mv) { return C.DB.units.filter(function (u) { return u.status !== 'sold' && (!C.maintUnitInScope || C.maintUnitInScope(u, mv)) && (!C.isLeaseAdmin() || C.leaseOwns(u.id) || u.driver_id === (C.user && C.user.id)); }).sort(C.byUnitType); }
    function canManage(u) { return C.adminView() || C.leaseOwns(u.id); }
    function editedLine(sc) {
      if (!sc || !sc.updated_by) return '';
      var who = C.driverName(sc.updated_by) || '';
      var when = sc.updated_at && C.fmtDT ? C.fmtDT(sc.updated_at) : '';
      if (!who && !when) return '';
      return 'Last edited' + (who ? ' by ' + who : '') + (when ? ' · ' + when : '');
    }
    function rowFor(uid, kind) { return C.DB.schedules.filter(function (s) { return s.unit_id === uid && s.schedule_kind === kind; })[0] || null; }
    function missing() {
      var out = [];
      units().forEach(function (u) { if (!canManage(u)) return; KIND_ORDER.forEach(function (k) { if (applies(k, u) && !rowFor(u.id, k)) out.push({ u: u, kind: k }); }); });
      return out;
    }
    function setUp() {
      var jobs = missing().map(function (m) { var d = typeDefault(m.kind, m.u.type); return S().save('maintenance_schedules', { unit_id: m.u.id, name: KINDS[m.kind].title, schedule_kind: m.kind, interval_km: d.km, interval_months: d.months, interval_hours: d.hours || null, interval_days: null, last_done_date: null, last_done_km: null, last_done_hours: null, created_by: C.user.id }); });
      return Promise.all(jobs).then(function () { return jobs.length; });
    }

    // ---------- due status (shown on the schedules only, never as a reminder) ----------
    function addMonths(iso, m) {
      var p = String(iso).split('-').map(Number), y = p[0], mo = p[1] - 1 + m, d = p[2];
      var ny = y + Math.floor(mo / 12), nm = ((mo % 12) + 12) % 12, last = new Date(ny, nm + 1, 0).getDate();
      return ny + '-' + C.pad(nm + 1) + '-' + C.pad(Math.min(d, last));
    }
    // latest odometer the app has: the unit's own, its inspections, work orders and history entries
    function latestOdo(u) {
      var best = u.odometer != null ? Number(u.odometer) : null, at = u.odometer != null ? 'unit' : null;
      var take = function (v, src) { if (v == null || v === '') return; v = Number(v); if (isFinite(v) && (best == null || v > best)) { best = v; at = src; } };
      (C.inspections ? C.inspections() : S().list('inspections')).forEach(function (i) { if (i.unit_id === u.id) take(i.odometer, 'inspection'); });
      S().list('work_orders').forEach(function (w) { if (w.unit_id === u.id && w.status !== 'cancelled') take(w.odometer, 'work order'); });
      C.DB.logs.forEach(function (l) { if (l.unit_id === u.id) take(l.odometer, 'history'); });
      return { km: best, src: at };
    }
    function latestHours(u) {
      if (!u || u.type === 'trailer') return { hours: null, src: null };
      var best = u.engine_hours != null ? Number(u.engine_hours) : null, at = u.engine_hours != null ? 'unit' : null;
      var take = function (v, src) { if (v == null || v === '') return; v = Number(v); if (isFinite(v) && (best == null || v > best)) { best = v; at = src; } };
      S().list('work_orders').forEach(function (w) { if (w.unit_id === u.id && w.status !== 'cancelled') take(w.hours, 'work order'); });
      C.DB.logs.forEach(function (l) { if (l.unit_id === u.id) take(l.hours, 'history'); });
      return { hours: best, src: at };
    }
    function status(sc, u) {
      var o = { level: 'unknown', label: 'Not serviced yet', due_date: null, days_left: null, due_km: null, km_left: null, due_hours: null, hours_left: null, odo: latestOdo(u), hrs: latestHours(u) }, w = C.windows(), lv = [];
      if (sc.interval_months && sc.last_done_date) o.due_date = addMonths(sc.last_done_date, sc.interval_months);
      else if (sc.interval_days && sc.last_done_date) o.due_date = C.addDays(sc.last_done_date, sc.interval_days);
      if (o.due_date) { o.days_left = C.daysBetween(C.today(), o.due_date); lv.push(o.days_left < 0 ? 'expired' : o.days_left <= w.w1 ? 'window1' : o.days_left <= w.w2 ? 'window2' : 'ok'); }
      if (sc.interval_km && sc.last_done_km != null) { o.due_km = sc.last_done_km + sc.interval_km; if (o.odo.km != null) o.km_left = o.due_km - o.odo.km; }
      if (o.km_left != null) lv.push(o.km_left <= 0 ? 'expired' : o.km_left <= w.k1 ? 'window1' : o.km_left <= w.k2 ? 'window2' : 'ok');
      if (sc.interval_hours && sc.last_done_hours != null) { o.due_hours = sc.last_done_hours + sc.interval_hours; if (o.hrs.hours != null) o.hours_left = o.due_hours - o.hrs.hours; }
      if (o.hours_left != null) lv.push(o.hours_left <= 0 ? 'expired' : o.hours_left <= (w.h1 || 50) ? 'window1' : o.hours_left <= (w.h2 || 100) ? 'window2' : 'ok');
      if (lv.length) {
        o.level = lv.sort(function (a, b) { return C.RANK[a] - C.RANK[b]; })[0];
        o.label = { expired: 'Overdue', window1: 'Due soon', window2: 'Coming up', ok: 'OK' }[o.level];
      }
      return o;
    }
    function statusBadge(st) { return '<span class="badge b-' + st.level + ' ss-status">' + esc(st.label) + '</span>'; }
    function kmf(n) { return n == null ? '' : Number(n).toLocaleString('en-CA') + ' km'; }
    function hrf(n) { return n == null ? '' : Number(n).toLocaleString('en-CA') + ' h'; }
    function intervalText(sc) { return [sc.interval_km ? 'every ' + kmf(sc.interval_km) : '', sc.interval_months ? 'every ' + sc.interval_months + (sc.interval_months === 1 ? ' month' : ' months') : '', !sc.interval_months && sc.interval_days ? 'every ' + sc.interval_days + ' days' : '', sc.interval_hours ? 'every ' + hrf(sc.interval_hours) : ''].filter(Boolean).join(' or ') || '—'; }
    function dueText(st) {
      var p = [];
      if (st.due_date) p.push('due ' + st.due_date + (st.days_left != null ? ' (' + C.ago(st.days_left) + ')' : ''));
      if (st.due_km != null) p.push('due at ' + kmf(st.due_km) + (st.km_left != null ? ' (' + (st.km_left <= 0 ? kmf(-st.km_left) + ' over' : kmf(st.km_left) + ' left') + ')' : ''));
      if (st.due_hours != null) p.push('due at ' + hrf(st.due_hours) + (st.hours_left != null ? ' (' + (st.hours_left <= 0 ? hrf(-st.hours_left) + ' over' : hrf(st.hours_left) + ' left') + ')' : ''));
      return p.join(' · ');
    }
    function startHref(uid, kind) { return '#/workorder/new?unit=' + uid + (kind ? '&service=' + kind : ''); }

    // ---------- printable / downloadable checklist PDF ----------
    function pdfText(x) { return String(x == null ? '' : x).replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/[^\x20-\x7E\u00A0-\u00FF]/g, ''); }
    function ssBrand(u) { return C.unitBrand ? C.unitBrand(u) : { lease: false, company_name: (C.DB.settings && C.DB.settings.company_name) || 'Anarchy Logistics Ltd', logo: C.logoSrc ? C.logoSrc() : '', company_address: '', company_phone: '', gst_number: '' }; }
    function ssBrandHead(u) { return C.unitBrandHead ? C.unitBrandHead(u) : ''; }
    async function logoImage(doc, src) {
      if (src == null) src = C.logoSrc ? C.logoSrc() : '';
      if (!src) return null;
      try {
        var b = new Uint8Array(await (await fetch(src)).arrayBuffer());
        if (b[0] === 0x89 && b[1] === 0x50) return await doc.embedPng(b);
        if (b[0] === 0xFF && b[1] === 0xD8) return await doc.embedJpg(b);
        var img = await new Promise(function (res, rej) { var i = new Image(); i.onload = function () { res(i); }; i.onerror = rej; i.src = URL.createObjectURL(new Blob([b])); });
        var cv = document.createElement('canvas'); cv.width = img.naturalWidth; cv.height = img.naturalHeight; cv.getContext('2d').drawImage(img, 0, 0);
        var png = await new Promise(function (res) { cv.toBlob(res, 'image/png'); });
        return await doc.embedPng(new Uint8Array(await png.arrayBuffer()));
      } catch (e) { return null; }
    }
    // sheets: [{kind, items:[{text, done}], defects:[labels]}] ; head: {unit, date, odo, tech, wo}
    async function checklistPdf(sheets, head) {
      var L = window.PDFLib; if (!L) throw new Error('pdf-lib did not load');
      var brandU = head.unit_id ? S().get('units', head.unit_id) : null;
      var brand = ssBrand(brandU);
      var co = brand.company_name || (C.DB.settings && C.DB.settings.company_name) || 'Anarchy Logistics Ltd';
      var doc = await L.PDFDocument.create();
      doc.setTitle(pdfText(sheets.map(function (s) { return KINDS[s.kind].title; }).join(' + ') + ' checklist' + (head.unit ? ' - ' + head.unit : ''))); doc.setAuthor(pdfText(co)); doc.setCreator('Anarchy Fleet');
      var F = await doc.embedFont(L.StandardFonts.Helvetica), B = await doc.embedFont(L.StandardFonts.HelveticaBold), logo = await logoImage(doc, brand.logo);
      var ink = L.rgb(0.07, 0.09, 0.13), mute = L.rgb(0.40, 0.44, 0.50), rule = L.rgb(0.6, 0.63, 0.68), acc = L.rgb(0.67, 0.2, 0.18);
      var W = 612, H = 792, M = 46;
      for (var si = 0; si < sheets.length; si++) {
        var sh = sheets[si], page = doc.addPage([W, H]), y = H - M;
        var T = function (x, xx, yy, o) { o = o || {}; page.drawText(pdfText(x), { x: xx, y: yy, size: o.size || 10, font: o.bold ? B : F, color: o.color || ink }); };
        var lx = M;
        if (logo) { var sca = Math.min(50 / logo.height, 120 / logo.width); page.drawImage(logo, { x: M, y: y - logo.height * sca, width: logo.width * sca, height: logo.height * sca }); lx = M + logo.width * sca + 12; }
        T(co, lx, y - 18, { bold: 1, size: 14 });
        var contact = C.brandContactLines ? C.brandContactLines(brand) : [];
        if (contact.length) { contact.slice(0, 3).forEach(function (ln, k) { T(ln, lx, y - 32 - k * 11, { size: 8.5, color: mute }); }); y -= 11 * Math.min(3, contact.length); }
        T('Service checklist' + (head.wo ? '  ·  ' + head.wo : ''), lx, y - 34, { size: 9.5, color: mute });
        y -= 64;
        T(KINDS[sh.kind].title, M, y, { bold: 1, size: 17, color: acc }); y -= 14;
        page.drawLine({ start: { x: M, y: y }, end: { x: W - M, y: y }, thickness: 1, color: acc }); y -= 26;
        var field = function (lab, val, x, yy, len) {
          T(lab, x, yy, { size: 10, color: mute }); var vx = x + F.widthOfTextAtSize(lab, 10) + 6;
          page.drawLine({ start: { x: vx, y: yy - 3 }, end: { x: vx + len, y: yy - 3 }, thickness: 0.7, color: rule });
          if (val != null && val !== '') T(String(val), vx + 4, yy, { bold: 1, size: 11 });
        };
        field('Unit:', head.unit, M, y, 190); field('Date:', head.date, M + 280, y, 190); y -= 28;
        field('Odometer (km):', head.odo, M, y, 150); field('Engine hours:', head.hours, M + 280, y, 150); y -= 28;
        field('Tech name:', head.tech, M, y, 190); y -= 34;
        T('Tick each item when it is done. Write anything found in the notes.', M, y, { size: 9, color: mute }); y -= 20;
        var items = sh.items || [];
        for (var i = 0; i < items.length; i++) {
          var it = items[i];
          page.drawRectangle({ x: M, y: y - 3, width: 13, height: 13, borderWidth: 1, borderColor: ink });
          if (it.done) { page.drawLine({ start: { x: M + 2.5, y: y + 3 }, end: { x: M + 5.5, y: y - 0.5 }, thickness: 1.6, color: ink }); page.drawLine({ start: { x: M + 5.5, y: y - 0.5 }, end: { x: M + 11, y: y + 8 }, thickness: 1.6, color: ink }); }
          T((i + 1) + '.', M + 22, y, { size: 11 });
          T(it.text, M + 44, y, { size: 11 });
          page.drawLine({ start: { x: M + 380, y: y - 3 }, end: { x: W - M, y: y - 3 }, thickness: 0.4, color: rule });   // small note line per item
          y -= 26;
        }
        if (sh.defects && sh.defects.length) {
          y -= 6; T('Defects / repairs on this work order', M, y, { bold: 1, size: 11 }); y -= 20;
          sh.defects.forEach(function (d) {
            page.drawRectangle({ x: M, y: y - 3, width: 13, height: 13, borderWidth: 1, borderColor: ink });
            if (d.done) { page.drawLine({ start: { x: M + 2.5, y: y + 3 }, end: { x: M + 5.5, y: y - 0.5 }, thickness: 1.6, color: ink }); page.drawLine({ start: { x: M + 5.5, y: y - 0.5 }, end: { x: M + 11, y: y + 8 }, thickness: 1.6, color: ink }); }
            T(d.label, M + 22, y, { size: 11 }); y -= 24;
          });
        }
        y -= 10; T('Notes', M, y, { bold: 1, size: 11 }); y -= 8;
        for (var n = 0; n < 4 && y > 90; n++) { y -= 20; page.drawLine({ start: { x: M, y: y }, end: { x: W - M, y: y }, thickness: 0.5, color: rule }); }
        y = 64; field('Tech signature:', '', M, y, 200); field('Date:', '', M + 300, y, 150);
      }
      return doc.save();
    }
    function blankSheets(kind) { return [{ kind: kind, items: checklist(kind).map(function (t) { return { text: t, done: false }; }) }]; }
    function woSheets(w) {
      var cl = Array.isArray(w.service_checklist) ? w.service_checklist : [];
      var defs = (w.defect_ids || []).map(function (i) { var d = S().get('defects', i); return { label: 'Defect: ' + (d ? d.item_label : '(defect)'), done: w.status === 'completed' }; })
        .concat((w.other_items || []).map(function (t) { return { label: t, done: w.status === 'completed' }; }));
      return cl.filter(function (c) { return KINDS[c.kind]; }).map(function (c, n) {
        return { kind: c.kind, items: (c.items || []).map(function (it) { return { text: it.text, done: !!it.done }; }), defects: n === 0 ? defs : [] };
      });
    }
    function woNo(w) { return w.wo_number != null ? ((w.wo_prefix || 'WO') + '-' + String(w.wo_number).padStart(4, '0')) : 'Work order'; }
    function saveBlob(bytes, name) { C.download(name, bytes, 'application/pdf'); }
    function printBytes(bytes) {
      var url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      var win = window.open(url, '_blank');
      if (!win) { var a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove(); return; }
      setTimeout(function () { try { win.focus(); win.print(); } catch (e) { } }, 900);
    }
    function fileSafe(s) { return String(s || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
    C.acts['ss-pdf'] = function (el) {
      var kind = el.dataset.kind, mode = el.dataset.mode, uid = el.dataset.unit, sheets, head = {}, name;
      if (el.dataset.wo) {
        var w = S().get('work_orders', el.dataset.wo); if (!w) return;
        var u = S().get('units', w.unit_id) || {};
        sheets = woSheets(w); head = { unit: u.unit_number, unit_id: u.id, date: w.status === 'completed' ? w.completed_on : w.opened_on, odo: w.odometer != null ? Number(w.odometer).toLocaleString('en-CA') : '', hours: w.hours != null ? Number(w.hours).toLocaleString('en-CA') : '', tech: w.created_by_name || '', wo: woNo(w) };
        name = woNo(w) + '-checklist.pdf';
      } else {
        var un = uid && S().get('units', uid);
        sheets = blankSheets(kind); head = { unit: un ? un.unit_number : '', unit_id: un ? un.id : '' };
        name = fileSafe(KINDS[kind].title) + '-checklist' + (un ? '-' + fileSafe(un.unit_number) : '-blank') + '.pdf';
      }
      if (!sheets.length) { C.toast('No service checklist on this work order.'); return; }
      el.disabled = true;
      checklistPdf(sheets, head).then(function (bytes) { el.disabled = false; if (mode === 'print') printBytes(bytes); else saveBlob(bytes, name); })
        .catch(function (e) { el.disabled = false; C.toast('Could not make the PDF: ' + C.errText(e)); });
    };
    function pdfButtons(attrs, cls) {
      return '<button type="button" class="btn sm sec ss-dl" data-act="ss-pdf" data-mode="download" ' + attrs + '>⬇ Download PDF</button> ' +
        '<button type="button" class="btn sm sec ss-pr" data-act="ss-pdf" data-mode="print" ' + attrs + '>🖨 Print</button>';
    }

    // ---------- schedules list page ----------
    function listPage(q) {
      if (!C.user) return C.denied();
      var us = units(q && q.mv), unitF = q.unit && us.some(function (u) { return u.id === q.unit; }) ? q.unit : '';
      var miss = missing(), rows = [];
      us.filter(function (u) { return !unitF || u.id === unitF; }).forEach(function (u) {
        KIND_ORDER.forEach(function (k) { var sc = rowFor(u.id, k); if (sc) rows.push({ u: u, k: k, sc: sc, st: status(sc, u) }); });
      });
      var any = C.DB.schedules.some(isService);
      var setup = miss.length && (office() || C.isLeaseAdmin()) ? '<div class="card ss-setup" id="ss-setup"><b>' + miss.length + ' Schedule 1 / 2 ' + (miss.length === 1 ? 'row is' : 'rows are') + ' not set up yet.</b> ' +
        '<span class="muted">Setting them up adds Schedule 1 (oil change &amp; grease) to each truck and pickup, and Schedule 2 (grease) to each truck, pickup and trailer, with the default intervals. No last-service dates are filled in.</span>' +
        '<div class="actions"><button type="button" id="ss-setup-btn" data-act="ss-setup">Set up Schedule 1 &amp; 2</button></div></div>' : '';
      var table = !rows.length ? '<div class="card"><p class="muted" id="ss-none">No Schedule 1 or Schedule 2 services set up yet.</p></div>' :
        '<div class="ss-cards" id="ss-table">' +
        rows.map(function (r) {
          return '<div class="card ss-card r-' + r.st.level + '" data-ss-unit="' + esc(r.u.unit_number) + '" data-ss-kind="' + r.k + '">' +
            '<div class="ss-card-head"><div><a href="#/unit/' + r.u.id + '"><b>' + esc(r.u.unit_number) + '</b></a> <span class="muted">' + esc(C.typeLabel(r.u.type)) + '</span><div><b>' + esc(KINDS[r.k].name) + '</b> <span class="muted">' + esc(KINDS[r.k].what) + '</span></div></div>' + statusBadge(r.st) + '</div>' +
            '<dl class="kv ss-kv"><dt>Interval</dt><dd>' + esc(intervalText(r.sc)) + (r.u.type !== 'trailer' && !r.sc.interval_hours ? ' <span class="muted">· hours not set</span>' : '') + '</dd>' +
            '<dt>Last done</dt><dd>' + esc(r.sc.last_done_date || '—') + (r.sc.last_done_km != null ? ' <span class="muted">at ' + kmf(r.sc.last_done_km) + '</span>' : '') + (r.sc.last_done_hours != null ? ' <span class="muted">/ ' + hrf(r.sc.last_done_hours) + '</span>' : '') + '</dd>' +
            '<dt>Next due</dt><dd>' + esc(dueText(r.st) || '—') + (r.st.odo.km != null ? '<div class="muted">latest odometer ' + kmf(r.st.odo.km) + '</div>' : '') + (r.st.hrs && r.st.hrs.hours != null ? '<div class="muted">latest engine hours ' + hrf(r.st.hrs.hours) + '</div>' : '') + '</dd>' +
            (editedLine(r.sc) ? '<dt>Edited</dt><dd class="ss-edited">' + esc(editedLine(r.sc)) + '</dd>' : '') + '</dl>' +
            '<div class="actions ss-card-acts"><a class="btn sm" href="' + startHref(r.u.id, r.k) + '">Start service</a>' +
            '<button type="button" class="btn sm sec" data-act="ss-pdf" data-mode="download" data-kind="' + r.k + '" data-unit="' + r.u.id + '">Checklist PDF</button>' +
            (canManage(r.u) ? '<details class="ss-edit"><summary class="btn sm sec">Edit</summary>' + unitIntervalForm(r.sc, r.u) + '</details>' : '') + '</div></div>';
        }).join('') + '</div>';
      var filter = '<form class="card ss-filter" onsubmit="return false"><label>Unit<select id="ss-unit-filter" data-ss-filter><option value="">All units</option>' + us.map(function (u) { return '<option value="' + u.id + '"' + (u.id === unitF ? ' selected' : '') + '>' + esc(u.unit_number) + '</option>'; }).join('') + '</select></label></form>';
      var filterU = unitF ? S().get('units', unitF) : null;
      var scopeBrandU = filterU || ((q && q.mv && q.mv !== 'all') ? { owner_id: q.mv, report_separately: true } : null);
      C.layout('Service schedules', (scopeBrandU && C.isLeaseBrandUnit && C.isLeaseBrandUnit(scopeBrandU) ? ssBrandHead(scopeBrandU) : '') + '<div class="page-head"><div><div class="eyebrow">Maintenance · ' + esc(scopeBrandU && C.unitBrand ? C.unitBrand(scopeBrandU).company_name : (C.activeBrand ? C.activeBrand().company_name : C.DB.settings.company_name)) + '</div><h1>Service schedules</h1></div>' +
        (scopeBrandU ? '<div class="actions no-print"><button type="button" class="btn sm sec" data-act="print-page" id="ss-print">Print schedules</button></div>' : '') + '</div>' + (C.maintScopeBar ? C.maintScopeBar('#/service-schedules', q) : '') +
        '<p class="muted">Schedule 1 is the oil change &amp; grease service (trucks and pickups). Schedule 2 is the grease-only service (trucks, pickups and trailers). Due is whichever of km, date or engine hours comes first. Completing a Schedule 1 work order resets Schedule 1 and Schedule 2. Completing a grease-only work order resets Schedule 2. Due status is shown here only; it does not send reminders.</p>' +
        setup + filter + table + checklistCards() + (office() ? defaultsCard() : defaultsView()));
    }
    function unitIntervalForm(sc, u) {
      return '<form data-form="ss-unit-interval" data-id="' + sc.id + '" class="grid ss-unit-form" style="margin-top:.4rem;min-width:220px">' +
        C.field('Every (km)', 'interval_km', sc.interval_km, { type: 'number', extra: 'min="1" inputmode="numeric"' }) +
        C.field('Every (months)', 'interval_months', sc.interval_months, { type: 'number', extra: 'min="1" max="120" inputmode="numeric"' }) +
        (u.type === 'trailer' ? '' : C.field('Every (hours)', 'interval_hours', sc.interval_hours, { type: 'number', extra: 'min="1" inputmode="numeric"', placeholder: 'e.g. 300' })) +
        C.field('Last done date', 'last_done_date', sc.last_done_date, { type: 'date' }) +
        C.field('Last done odometer (km)', 'last_done_km', sc.last_done_km, { type: 'number' }) +
        (u.type === 'trailer' ? '' : C.field('Last done hours', 'last_done_hours', sc.last_done_hours, { type: 'number' })) +
        '<button class="sm">Save</button></form>';
    }
    function checklistCards() {
      return '<h2 id="ss-checklists">Checklists</h2>' + KIND_ORDER.map(function (k) {
        var items = checklist(k);
        return '<div class="card ss-cl" id="ss-cl-' + k + '"><h3 style="margin-top:0">' + esc(KINDS[k].title) + ' <span class="muted">(' + items.length + ' items)</span></h3>' +
          '<ol class="ss-cl-list">' + items.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ol>' +
          '<div class="actions">' + pdfButtons('data-kind="' + k + '"') + '</div>' +
          (office() ? '<details style="margin-top:.6rem"><summary class="btn sm sec">Edit checklist</summary><form data-form="ss-checklist" data-kind="' + k + '" style="margin-top:.5rem">' +
            '<label>Items <span class="hint">one per line</span><textarea name="items" rows="' + Math.max(6, items.length + 1) + '">' + esc(items.join('\n')) + '</textarea></label>' +
            '<div class="actions"><button class="sm">Save checklist</button></div></form></details>' : '') + '</div>';
      }).join('');
    }
    function defaultsCard() {
      return '<h2 id="ss-defaults">Default intervals</h2><div class="card"><p class="muted" style="margin-top:0">Placeholder km / month defaults until you set your own: Schedule 1 every 25,000 km or 6 months, Schedule 2 every 10,000 km or 3 months. Hours stay blank until you type them. Saving also updates the units of that type. Trailers have no engine hours.</p>' +
        KIND_ORDER.map(function (k) {
          return '<form data-form="ss-defaults" data-kind="' + k + '" class="ss-def-form"><h3>' + esc(KINDS[k].title) + '</h3><div class="table-wrap"><table><thead><tr><th>Unit type</th><th>Every (km)</th><th>Every (months)</th><th>Every (hours)</th></tr></thead><tbody>' +
            KINDS[k].types.map(function (t) { var d = typeDefault(k, t); return '<tr><td>' + esc(TYPE_LABEL[t]) + '</td><td><input type="number" min="1" inputmode="numeric" name="km_' + t + '" value="' + (d.km == null ? '' : d.km) + '" aria-label="' + esc(TYPE_LABEL[t]) + ' km"></td>' +
              '<td><input type="number" min="1" max="120" inputmode="numeric" name="mo_' + t + '" value="' + (d.months == null ? '' : d.months) + '" aria-label="' + esc(TYPE_LABEL[t]) + ' months"></td>' +
              '<td>' + (t === 'trailer' ? '<span class="muted">—</span>' : '<input type="number" min="1" inputmode="numeric" name="hr_' + t + '" value="' + (d.hours == null ? '' : d.hours) + '" aria-label="' + esc(TYPE_LABEL[t]) + ' hours" placeholder="not set">') + '</td></tr>'; }).join('') +
            '</tbody></table></div><div class="actions"><button class="sm">Save ' + esc(KINDS[k].name) + ' defaults</button></div></form>';
        }).join('') + '</div>';
    }
    function defaultsView() {
      return '<h2>Default intervals</h2><div class="card"><ul class="ss-cl-list">' + KIND_ORDER.map(function (k) { return '<li><b>' + esc(KINDS[k].title) + ':</b> ' + KINDS[k].types.map(function (t) { var d = typeDefault(k, t); return esc(TYPE_LABEL[t]) + ' ' + esc([d.km ? 'every ' + kmf(d.km) : '', d.months ? 'every ' + d.months + ' months' : '', d.hours ? 'every ' + hrf(d.hours) : ''].filter(Boolean).join(' or ')); }).join('; ') + '</li>'; }).join('') + '</ul></div>';
    }
    document.addEventListener('change', function (e) {
      var t = e.target; if (!t || !t.hasAttribute) return;
      if (t.hasAttribute('data-ss-filter')) C.go('#/service-schedules' + (t.value ? '?unit=' + t.value : ''));
      if (t.hasAttribute('data-ss-svc')) { var box = document.getElementById('ss-wo-' + t.getAttribute('data-ss-svc')); if (box) box.hidden = !t.checked; }
      if (t.id === 'wo-svc-type' || t.hasAttribute('data-ss-svc-type')) applySvcType(t.value);
      if (t.name === 'cm_0' || t.name === 'cm_1') autoSvcFromCommon();
    });
    function applySvcType(kind) {
      KIND_ORDER.forEach(function (k) {
        var box = document.getElementById('ss-wo-' + k); if (box) box.hidden = kind !== k;
        var hid = document.querySelector('#wo-services input[name="svc_' + k + '"]'); if (hid) hid.checked = kind === k;
      });
    }
    function autoSvcFromCommon() {
      var pick = document.getElementById('wo-svc-type'); if (!pick || pick.value) return;
      var oil = document.querySelector('#wo-form input[name=cm_0]'), grease = document.querySelector('#wo-form input[name=cm_1]');
      var next = oil && oil.checked && pick.querySelector('option[value=s1]') ? 's1' : grease && grease.checked && pick.querySelector('option[value=s2]') ? 's2' : '';
      if (!next) return;
      pick.value = next; applySvcType(next);
    }
    C.acts['ss-setup'] = function (el) {
      el.disabled = true;
      setUp().then(function (n) { C.flash('ok', n + ' Schedule 1 / 2 ' + (n === 1 ? 'row' : 'rows') + ' set up.' + (C.online() ? '' : ' Saved on this device — it will upload when you have service.')); C.render(); })
        .catch(function (e) { el.disabled = false; C.flash('err', 'Could not set up: ' + C.errText(e)); C.render(); });
    };
    function fd(f) { var d = {}; new FormData(f).forEach(function (v, k) { d[k] = v; }); return d; }
    C.forms['ss-unit-interval'] = function (f) {
      var sc = S().get('maintenance_schedules', f.dataset.id), u = sc && S().get('units', sc.unit_id); if (!sc || !u || !canManage(u)) return;
      var d = fd(f), km = C.int(d.interval_km), mo = C.int(d.interval_months), hrs = u.type === 'trailer' ? null : C.int(d.interval_hours);
      if (km != null && km < 1) km = null; if (mo != null && (mo < 1 || mo > 120)) { C.flash('err', 'Months must be between 1 and 120.'); return C.render(); }
      if (hrs != null && hrs < 1) hrs = null;
      S().save('maintenance_schedules', Object.assign({}, sc, { interval_km: km, interval_months: mo, interval_hours: hrs, last_done_date: C.dt(d.last_done_date), last_done_km: C.int(d.last_done_km), last_done_hours: u.type === 'trailer' ? sc.last_done_hours : C.int(d.last_done_hours), updated_by: C.user.id }))
        .then(function () { C.flash('ok', KINDS[sc.schedule_kind].name + ' saved for ' + u.unit_number + '.'); C.render(); }).catch(function (e) { C.flash('err', 'Could not save: ' + C.errText(e)); C.render(); });
    };
    C.forms['ss-checklist'] = function (f) {
      if (!office()) return;
      var k = f.dataset.kind, items = String(fd(f).items || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
      if (!items.length) { C.flash('err', 'Keep at least one checklist item.'); return C.render(); }
      var all = JSON.parse(JSON.stringify(cfg())); all[k] = Object.assign({}, all[k] || {}, { checklist: items });
      C.saveSettings(Object.assign({}, C.DB.settings, { service_schedules: all }), KINDS[k].name + ' checklist saved (' + items.length + ' items).');
    };
    C.forms['ss-defaults'] = function (f) {
      if (!office()) return;
      var k = f.dataset.kind, d = fd(f), all = JSON.parse(JSON.stringify(cfg())), defs = {}, jobs = [];
      KINDS[k].types.forEach(function (t) {
        var km = C.int(d['km_' + t]), mo = C.int(d['mo_' + t]), hrs = t === 'trailer' ? null : C.int(d['hr_' + t]);
        if (km != null && km < 1) km = null; if (mo != null && (mo < 1 || mo > 120)) mo = null; if (hrs != null && hrs < 1) hrs = null;
        defs[t] = { km: km, months: mo, hours: hrs };
      });
      all[k] = Object.assign({}, all[k] || {}, { defaults: defs });
      C.DB.schedules.filter(function (s) { return s.schedule_kind === k; }).forEach(function (s) {
        var u = S().get('units', s.unit_id); if (!u || !defs[u.type]) return;
        var nextHrs = defs[u.type].hours != null ? defs[u.type].hours : s.interval_hours;   // blank hours default leaves a unit's hours as they are
        if (s.interval_km === defs[u.type].km && s.interval_months === defs[u.type].months && s.interval_hours === nextHrs) return;
        jobs.push(S().save('maintenance_schedules', Object.assign({}, s, { interval_km: defs[u.type].km, interval_months: defs[u.type].months, interval_hours: nextHrs })));
      });
      Promise.all(jobs).then(function () { return S().save('settings', Object.assign({}, C.DB.settings, { service_schedules: all })); })
        .then(function () { C.flash('ok', KINDS[k].name + ' default intervals saved' + (jobs.length ? ' and applied to ' + jobs.length + ' unit' + (jobs.length === 1 ? '' : 's') : '') + '.'); C.render(); })
        .catch(function (e) { C.flash('err', 'Could not save: ' + C.errText(e)); C.render(); });
    };

    // ---------- unit page card ----------
    function unitCard(u) {
      if (!C.user || !u) return '';
      var rows = KIND_ORDER.map(function (k) { return { k: k, sc: rowFor(u.id, k) }; }).filter(function (r) { return r.sc; });
      if (!rows.length && !KIND_ORDER.some(function (k) { return applies(k, u); })) return '';
      return '<h2 id="unit-services">Service schedules</h2>' + (C.isLeaseBrandUnit && C.isLeaseBrandUnit(u) ? ssBrandHead(u) : '') + '<div class="card" id="unit-ss-card">' + (rows.length ? '<div class="ss-unit-list">' + rows.map(function (r) { var st = status(r.sc, u); return '<div class="ss-unit-row" data-ss-kind="' + r.k + '"><div class="ss-card-head"><b>' + esc(KINDS[r.k].title) + '</b>' + statusBadge(st) + '</div>' +
          '<div class="muted">' + esc(intervalText(r.sc)) + ' · last done ' + esc(r.sc.last_done_date || 'never') + (r.sc.last_done_km != null ? ' at ' + kmf(r.sc.last_done_km) : '') + (r.sc.last_done_hours != null ? ' / ' + hrf(r.sc.last_done_hours) : '') + (dueText(st) ? ' · ' + esc(dueText(st)) : '') + '</div>' +
          '<div class="actions" style="margin-top:.3rem"><a class="btn sm" href="' + startHref(u.id, r.k) + '">Start service</a> <button type="button" class="btn sm sec" data-act="ss-pdf" data-mode="download" data-kind="' + r.k + '" data-unit="' + u.id + '">Checklist PDF</button></div></div>'; }).join('') + '</div>' : '<p class="muted" style="margin-top:0">Schedule 1 / 2 not set up for this unit yet.' + (canManage(u) ? ' <a href="#/service-schedules">Set them up on Service schedules</a>.' : '') + '</p>') +
        '<div class="actions" style="margin-top:.5rem"><a class="btn sm sec" href="#/service-schedules?unit=' + u.id + '">All service schedules</a></div></div>';
    }

    // ---------- work order integration ----------
    var PRE_KIND = null;
    function setPre(kind) { PRE_KIND = kind === 's1' || kind === 's2' ? kind : null; }
    function woChecklist(w) { return w && Array.isArray(w.service_checklist) ? w.service_checklist : []; }
    function defaultKind(u, w) {
      var saved = woChecklist(w);
      if (saved.some(function (c) { return c.kind === 's1'; })) return 's1';
      if (saved.some(function (c) { return c.kind === 's2'; })) return 's2';
      if (w && w.schedule_ids) {
        var s1 = rowFor(u.id, 's1'), s2 = rowFor(u.id, 's2');
        if (s1 && w.schedule_ids.indexOf(s1.id) >= 0) return 's1';
        if (s2 && w.schedule_ids.indexOf(s2.id) >= 0) return 's2';
      }
      if (!w && PRE_KIND && (applies(PRE_KIND, u) || rowFor(u.id, PRE_KIND))) return PRE_KIND;
      return '';
    }
    function formSection(u, w) {
      var kinds = KIND_ORDER.filter(function (k) { return applies(k, u) || rowFor(u.id, k); });
      if (!kinds.length) return '';
      var saved = woChecklist(w), pick = defaultKind(u, w);
      var opts = '<option value="">None</option>' + kinds.map(function (k) {
        return '<option value="' + k + '"' + (pick === k ? ' selected' : '') + '>' + esc(k === 's1' ? 'Schedule 1 oil change & grease' : 'Schedule 2 grease') + '</option>';
      }).join('');
      return '<div class="wo-sec" id="wo-services"><h2>Service schedules</h2>' +
        '<label class="ss-svc-type">Service type<select name="svc_type" id="wo-svc-type" data-ss-svc-type>' + opts + '</select></label>' +
        '<p class="muted" style="margin:.2rem 0 .5rem">Schedule 1 is oil change and grease (resets Schedule 1 and Schedule 2). Schedule 2 is grease only. Ticking Oil &amp; filter change or Grease chassis picks the matching type; set Service type back to None if this is only a repair line.</p>' +
        '<div class="wo-list">' + kinds.map(function (k) {
        var sc = rowFor(u.id, k), on = pick === k;
        var st = sc ? status(sc, u) : null;
        var prev = saved.filter(function (c) { return c.kind === k; })[0];
        var items = prev ? prev.items.map(function (it) { return { text: it.text, done: !!it.done }; }) : checklist(k).map(function (t) { return { text: t, done: false }; });
        var canStart = !!sc || canManage(u);
        return '<div class="wo-line ss-wo-line"><input type="checkbox" name="svc_' + k + '" data-ss-svc="' + k + '"' + (on ? ' checked' : '') + (canStart ? '' : ' disabled') + ' hidden>' +
          '<div class="muted rp-i-note"><b>' + esc(KINDS[k].short) + '</b> (' + esc(KINDS[k].what) + ')' +
          (st ? ' ' + statusBadge(st) + ' ' + esc(['last done ' + (sc.last_done_date || 'never') + (sc.last_done_km != null ? ' at ' + kmf(sc.last_done_km) : '') + (sc.last_done_hours != null ? ' / ' + hrf(sc.last_done_hours) : ''), dueText(st)].filter(Boolean).join(' · ')) : ' — ' + (canStart ? 'not set up yet — it is added for this unit when the work order is saved' : 'not set up yet — the office sets it up')) + '</div>' +
          '<div class="ss-wo-cl" id="ss-wo-' + k + '"' + (on ? '' : ' hidden') + '><div class="muted ss-wo-cl-h">' + esc(KINDS[k].title) + ' checklist — tick each item done</div>' +
          items.map(function (it, i) { return '<label class="ss-ck"><input type="checkbox" name="ck_' + k + '_' + i + '"' + (it.done ? ' checked' : '') + '><span>' + esc(it.text) + '</span></label>'; }).join('') +
          (w ? '<div class="actions" style="margin-top:.4rem">' + pdfButtons('data-wo="' + w.id + '"') + '</div>' : '') + '</div></div>';
      }).join('') + '</div></div>';
    }
    function ensureRow(u, k, jobs, ids) {
      var sc = rowFor(u.id, k);
      if (sc) { if (ids.indexOf(sc.id) < 0) ids.push(sc.id); return sc; }
      if (!canManage(u)) return null;
      var dd = typeDefault(k, u.type);
      jobs.push(S().save('maintenance_schedules', { unit_id: u.id, name: KINDS[k].title, schedule_kind: k, interval_km: dd.km, interval_months: dd.months, interval_hours: dd.hours || null, created_by: C.user.id }).then(function (row) { if (ids.indexOf(row.id) < 0) ids.push(row.id); return row; }));
      return null;
    }
    // returns a promise of { ids: [schedule ids to add], checklist: [...] , error }
    function readForm(f, u, w) {
      var d = fd(f), ids = [], cl = [], jobs = [], err = null, saved = woChecklist(w);
      var kind = d.svc_type === 's1' || d.svc_type === 's2' ? d.svc_type : '';
      if (!kind && d.svc_s1 != null) kind = 's1';
      else if (!kind && d.svc_s2 != null) kind = 's2';
      if (kind === 's1' && !(applies('s1', u) || rowFor(u.id, 's1'))) kind = applies('s2', u) ? 's2' : '';
      if (kind) {
        var sc = rowFor(u.id, kind);
        if (!sc && !canManage(u)) err = KINDS[kind].name + ' is not set up for ' + u.unit_number + ' yet. The office sets it up on Service schedules.';
        else {
          ensureRow(u, kind, jobs, ids);
          if (kind === 's1' && (applies('s2', u) || rowFor(u.id, 's2'))) ensureRow(u, 's2', jobs, ids);   // S1 includes grease, so S2 is reset too
          var prev = saved.filter(function (c) { return c.kind === kind; })[0];
          var texts = prev ? prev.items.map(function (it) { return it.text; }) : checklist(kind);
          cl.push({ kind: kind, items: texts.map(function (t, i) { return { text: t, done: d['ck_' + kind + '_' + i] != null }; }) });
        }
      }
      return Promise.all(jobs).then(function () { return { ids: ids, checklist: cl, error: err }; });
    }
    function summarySection(w, u) {
      var cl = woChecklist(w); if (!cl.length) return '';
      return cl.filter(function (c) { return KINDS[c.kind]; }).map(function (c) {
        var done = c.items.filter(function (it) { return it.done; }).length;
        return '<h2 class="ss-sum-h">' + esc(KINDS[c.kind].title) + ' checklist <span class="muted">(' + done + ' of ' + c.items.length + ' ticked)</span></h2><div class="card ss-sum" data-ss-kind="' + c.kind + '"><ul class="wo-done-list">' +
          c.items.map(function (it) { return '<li>' + (it.done ? '☑ ' : '☐ ') + esc(it.text) + '</li>'; }).join('') + '</ul><div class="actions" style="margin-top:.5rem">' + pdfButtons('data-wo="' + w.id + '"') + '</div></div>';
      }).join('');
    }

    function route(p, q) { if (p === '/service-schedules') { listPage(q || {}); return true; } return false; }
    var api = { route: route, unitCard: unitCard, isService: isService, formSection: formSection, readForm: readForm, summarySection: summarySection, setPre: setPre, status: status };
    window.FleetSS = api;
    return api;
  };
})();
