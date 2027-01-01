/* Fleet Manager — Work orders.
   Start a work order on ONE unit, tick the open defects and due maintenance items being fixed right now (plus any "other" line),
   note who is doing it, the costs and photos, then complete it. Completing uses the tables that already exist:
     defects -> repaired (log_id set) · maintenance_schedules -> last done date/km moved forward · one maintenance_logs entry
     with the total cost (maintenance_log_costs) so the unit history stays in one place.
   Drivers and the office both use work orders (Chad 2026-12-08). A driver can see every work order, start one, and edit / complete / cancel
   the ones they started while they are open. Dollar amounts live in the admin-only work_order_costs table (like maintenance_log_costs), so a
   driver's phone never gets them; the office can add costs to a work order a driver completed.
   Shop invoice (Chad 2026-12-15): pick the repairs from a checklist (the unit's open defects and maintenance items, common repairs,
   or typed lines); the office prices each line (part, qty, price, labour hours x the shop labour rate) with a live subtotal, GST 5% and
   total. When the office completes any work order (in-house or outside shop), the app makes an Anarchy work order PDF with pdf-lib and
   files it like the Streamline invoices: one maintenance_logs entry on the unit, the total incl. GST in maintenance_log_costs, the PDF at
   safety-files logs/<log id>/invoice-WO-0001.pdf (file_paths). Outside-shop invoices stay separate attachments on that history entry.
   There is NO default labour rate: the office types it (the last rate typed is offered next time).
   New tables: work_orders + work_order_costs (supabase/fleet_52_work_orders.sql). */
(function () {
  'use strict';
  window.FleetWorkOrders = function (C) {
    var esc = C.esc, PH = {}; // wo key ('new' or id) -> photos picked on screen, not saved yet [{blob,url}]
    function S() { return C.S; }
    function A() { return C.adminView(); }          // office view: sees and edits costs
    function me() { return C.user && C.user.id; }
    function mine(w) { return !!w && w.created_by === me(); }
    function canCost(w) { return !!w && (A() || C.leaseOwns(w.unit_id)); }
    function canEdit(w) { return !!w && w.status === 'open' && (A() || C.leaseOwns(w.unit_id) || mine(w)); }   // drivers: only their own, only while open
    function canEditDone(w) { return !!w && w.status === 'completed' && (A() || C.leaseOwns(w.unit_id)); }   // office / lease admin: correct a completed WO
    function svcKindOf(w) {
      var cl = (w && w.service_checklist) || [];
      if (cl.some(function (c) { return c && c.kind === 's1'; })) return 's1';
      if (cl.some(function (c) { return c && c.kind === 's2'; })) return 's2';
      if (!w || !w.unit_id) return '';
      var s1 = C.DB.schedules.filter(function (s) { return s.unit_id === w.unit_id && s.schedule_kind === 's1'; })[0];
      var s2 = C.DB.schedules.filter(function (s) { return s.unit_id === w.unit_id && s.schedule_kind === 's2'; })[0];
      if (s1 && (w.schedule_ids || []).indexOf(s1.id) >= 0) return 's1';
      if (s2 && (w.schedule_ids || []).indexOf(s2.id) >= 0) return 's2';
      return '';
    }
    function numOrNull(v) { return v == null || v === '' ? null : Number(v); }
    function editedLine(row) {
      if (!row || !row.updated_by) return '';
      var who = C.driverName(row.updated_by) || '';
      var when = row.updated_at && C.fmtDT ? C.fmtDT(row.updated_at) : '';
      if (!who && !when) return '';
      return 'Last edited' + (who ? ' by ' + who : '') + (when ? ' · ' + when : '');
    }
    function openedBy(w) { return C.driverName(w.created_by, w.created_by_name) || ''; }
    function num4(n) { return String(n == null ? '' : n).padStart(4, '0'); }
    function isFieselUnit(u) { return !!(u && (u.owner_id || u.report_separately)); }
    function woBrand(u) { return C.unitBrand ? C.unitBrand(u) : { lease: isFieselUnit(u), company_name: isFieselUnit(u) ? 'Fiesel Group' : ((C.DB.settings && C.DB.settings.company_name) || 'Anarchy Logistics Ltd'), logo: isFieselUnit(u) ? '' : (C.logoSrc ? C.logoSrc() : ''), company_address: '', company_phone: '', gst_number: '' }; }
    function woBrandHead(u) { return C.unitBrandHead ? C.unitBrandHead(u) : ''; }
    function woPrefix(w) {
      if (w && w.wo_prefix) return w.wo_prefix;
      var u = w && S().get('units', w.unit_id);
      return isFieselUnit(u) ? 'FG' : 'WO';
    }
    function woNo(w) { return w && w.wo_number != null ? woPrefix(w) + '-' + num4(w.wo_number) : 'Work order'; }
    function hrsText(n) { return n == null || n === '' ? '' : Number(n).toLocaleString('en-CA') + ' h'; }
    function all() { return S().list('work_orders'); }
    // History entries: prefer work_orders.log_id, else the WO-#### in the work text (the only link on older rows).
    function forLog(l) {
      if (!l) return null;
      var list = all().filter(function (w) { return w && !w.deleted; });
      var i, w, text, m, n;
      for (i = 0; i < list.length; i++) { w = list[i]; if (w.log_id && w.log_id === l.id) return w; }
      text = String((C.logWork ? C.logWork(l) : '') || '') + ' ' + String(l.work_done || '');
      m = text.match(/\b(WO|FG)-0*(\d+)\b/i);
      if (!m) return null;
      n = Number(m[2]);
      for (i = 0; i < list.length; i++) { w = list[i]; if (Number(w.wo_number) === n && w.unit_id === l.unit_id && woPrefix(w).toUpperCase() === m[1].toUpperCase()) return w; }
      return null;
    }
    function openHref(id, from) {
      from = from || (typeof location !== 'undefined' ? location.hash : '') || '#/workorders';
      return '#/workorder/' + id + '?from=' + encodeURIComponent(from);
    }
    function units() { return C.DB.units.filter(function (u) { return u.status !== 'sold'; }).sort(C.byUnitType); }
    function unitOpt(u) { return [u.id, u.unit_number + (u.make ? ' — ' + [u.year, u.make, u.model].filter(Boolean).join(' ') : '') + (u.type !== 'truck' ? ' (' + C.typeLabel(u.type) + ')' : '')]; }
    function money(n) { return n == null || n === '' ? '—' : Number(n).toLocaleString('en-CA', { style: 'currency', currency: 'CAD' }); }
    // common repairs offered as ticks on every unit (stored as plain "other" lines, so nothing to set up)
    var COMMON = ['Oil & filter change', 'Grease chassis', 'Brake adjustment', 'Brake pads / shoes', 'Tire repair / replace', 'Lights / wiring', 'Air leak repair', 'Wiper blades', 'Battery', 'Fuel filters', 'Air filter', 'Coolant / DEF top-up'];
    var GST = 0.05;   // Alberta: GST only
    function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
    function nz(v) { return v == null || v === '' ? null : Number(v); }
    function lineAmt(l, rate) { return r2((nz(l.qty) || 0) * (nz(l.price) || 0) + (nz(l.hours) || 0) * (nz(rate) || 0)); }
    function sums(lines, rate, gst) {
      var parts = 0, hours = 0;
      (lines || []).forEach(function (l) { parts += (nz(l.qty) || 0) * (nz(l.price) || 0); hours += nz(l.hours) || 0; });
      parts = r2(parts); var labour = r2(hours * (nz(rate) || 0)), sub = r2(parts + labour), g = r2(sub * (gst == null ? GST : Number(gst)));
      return { parts: parts, labour: labour, hours: Math.round(hours * 100) / 100, sub: sub, gst: g, total: r2(sub + g) };
    }
    function costOf(w) { if (!canCost(w)) return null; var c = S().get('work_order_costs', w.id); return c && !c.deleted ? c : null; }
    function total(w) {   // incl. GST
      var c = costOf(w); if (!c || (c.parts_cost == null && c.labour_cost == null)) return null;
      var sub = r2((Number(c.parts_cost) || 0) + (Number(c.labour_cost) || 0)); return r2(sub + r2(sub * (c.gst_rate == null ? GST : Number(c.gst_rate))));
    }
    function lastRate() {   // the labour rate the office typed last time (never a made-up default)
      var best = null; S().list('work_order_costs').forEach(function (c) { if (c.shop_rate != null && !c.deleted && (!best || String(c.updated_at || '') > String(best.updated_at || ''))) best = c; });
      return best ? Number(best.shop_rate) : null;
    }
    function hasCost(lines, rate) { return rate != null || (lines || []).some(function (l) { return l.part || nz(l.qty) != null || nz(l.price) != null || nz(l.hours) != null; }); }
    function saveWoCost(id, lines, rate) {
      var cur = S().get('work_order_costs', id);
      if (!hasCost(lines, rate)) return cur && !cur.deleted ? S().remove('work_order_costs', id) : Promise.resolve();
      var t = sums(lines, rate, GST);
      return S().save('work_order_costs', Object.assign({}, cur || {}, { id: id, parts_cost: t.parts, labour_cost: t.labour, shop_rate: rate, gst_rate: GST, lines: lines, deleted: false }), 'upsert');
    }
    // the repair lines of a work order, in order: defects, maintenance items, other (common + typed)
    function itemsOf(w) {
      var out = [];
      (w.defect_ids || []).forEach(function (i) { var d = S().get('defects', i); out.push({ key: 'd:' + i, kind: 'Repair', label: d ? d.item_label : '(defect)' }); });
      (w.schedule_ids || []).forEach(function (i) { var sc = S().get('maintenance_schedules', i); out.push({ key: 's:' + i, kind: 'Service', label: sc ? sc.name : '(service)' }); });
      (w.other_items || []).forEach(function (t) { out.push({ key: 'o:' + t, kind: '', label: t }); });
      return out;
    }
    function lineMap(w) { var m = {}, c = costOf(w); ((c && c.lines) || []).forEach(function (l) { m[l.key] = l; }); return m; }
    // v81: extra part lines (e.g. from a Kenworth / Parts for Trucks / supplier invoice), office only, kept in work_order_costs.lines with key 'p:<n>'
    function isPartLine(l) { return !!l && /^p:\d+$/.test(String(l.key || '')); }
    function partLinesOf(w) { var c = w && costOf(w); return ((c && c.lines) || []).filter(isPartLine); }
    function unitDefects(uid) { return C.openDefects(uid).sort(function (a, b) { return (a.severity === 'major' ? 0 : 1) - (b.severity === 'major' ? 0 : 1) || String(a.reported_at).localeCompare(String(b.reported_at)); }); }
    function SS() { return window.FleetSS || null; }
    function unitSchedules(uid) { return C.DB.schedules.filter(function (s) { return s.unit_id === uid && !s.schedule_kind; }).sort(function (a, b) { return a.name.localeCompare(b.name); }); }
    function maintItems(uid) { var m = {}; C.reminders(uid).forEach(function (i) { if (i.cat === 'maintenance' && i.schedule) m[i.schedule.id] = i; }); return m; }
    // Done by (Chad 2026-12-16: work orders for repairs "that don't have someone else do the work").
    // Stored in the existing work_orders.shop text, so no migration: in-house = "In-house (our crew)" or "In-house (our crew) - <crew member>".
    // A new work order defaults to In-house; an older work order with no shop stays "not recorded".
    var IH = 'In-house', IH_MARK = 'In-house (our crew)';   // stored marker: an outside shop typed as just "In-house" (older work orders) stays an outside shop
    function isInHouse(shop) { return /^in-house \(our crew\)/i.test(String(shop || '').trim()); }
    function ihName(shop) { var m = String(shop || '').trim().match(/^in-house \(our crew\)\s*(?:[-–—:]\s*)?(.*)$/i); return m ? m[1].trim() : ''; }
    function doneByText(w) { if (!w.shop) return '—'; return isInHouse(w.shop) ? IH + (ihName(w.shop) ? ' (' + ihName(w.shop) + ')' : '') + ' - our crew' : w.shop; }
    function shops() { var seen = {}, out = []; C.DB.logs.forEach(function (l) { var s = l.shop && String(l.shop).trim(); if (s && !seen[s.toLowerCase()]) { seen[s.toLowerCase()] = 1; out.push(s); } }); return out.sort(); }
    function statusPill(w) { return '<span class="badge ' + (w.status === 'open' ? 'b-window1' : w.status === 'completed' ? 'b-ok' : 'b-unknown') + '">' + (w.status === 'open' ? 'Open' : w.status === 'completed' ? 'Completed' : 'Cancelled') + '</span>'; }
    function itemCount(w) { return (w.defect_ids || []).length + (w.schedule_ids || []).length + (w.other_items || []).length; }
    function startHref(uid) { return '#/workorder/new' + (uid ? '?unit=' + uid : ''); }
    function startButton(uid, cls) { return C.user ? '<a class="btn ' + (cls || '') + '" id="wo-start-btn" href="' + startHref(uid) + '">+ Start work order</a>' : ''; }
    var DONE_PAGE = 20;
    function monthKey(d) {
      if (!d) return '';
      if (d instanceof Date && !isNaN(d.getTime())) return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      var s = String(d); return s.length >= 7 ? s.slice(0, 7) : '';
    }
    function monthLabel(m) {
      if (!m || m === 'all') return 'All';
      var d = new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1);
      return d.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
    }
    function woListHref(q, extra) {
      var copy = Object.assign({}, q || {}, extra || {});
      if (!copy.month || copy.month === 'all') delete copy.month;
      if (!copy.n || +copy.n <= DONE_PAGE) delete copy.n;
      var qs = Object.keys(copy).filter(function (k) { return copy[k] != null && copy[k] !== ''; }).map(function (k) { return k + '=' + encodeURIComponent(copy[k]); }).join('&');
      return '#/workorders' + (qs ? '?' + qs : '');
    }


    // ---------- Anarchy work order PDF (pdf-lib, in the browser) ----------
    function isWoPdf(p) { return /\/invoice-(?:WO|FG)-[^/]*\.pdf$/i.test(p); }
    function attachedShopFiles(w, extra) {
      var out = [];
      (extra || []).concat((w && w.file_paths) || []).forEach(function (p) {
        if (p && !isWoPdf(p) && out.indexOf(p) < 0) out.push(p);
      });
      return out;
    }
    function pdfText(x) {   // the built-in PDF fonts only know Latin-1
      return String(x == null ? '' : x).replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u00d7/g, 'x').replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '');
    }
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
      } catch (e) { return null; }   // no logo is better than no invoice
    }
    async function invoicePdf(w, attached) {
      var L = window.PDFLib; if (!L) throw new Error('pdf-lib did not load');
      var u = S().get('units', w.unit_id) || {}, c = costOf(w) || {}, lm = lineMap(w), items = itemsOf(w), rate = c.shop_rate != null ? Number(c.shop_rate) : null;
      var brand = woBrand(u);
      var co = brand.company_name || (C.DB.settings && C.DB.settings.company_name) || 'Anarchy Logistics Ltd';
      var lines = items.map(function (it) { var l = lm[it.key] || {}; return { label: it.label, kind: it.kind, part: l.part, qty: nz(l.qty), price: nz(l.price), hours: nz(l.hours) }; })
        .concat(partLinesOf(w).map(function (l) { return { label: l.part || l.label || 'Part', kind: 'Part', part: null, qty: nz(l.qty), price: nz(l.price), hours: null }; }));
      var t = sums(lines, rate, c.gst_rate == null ? GST : c.gst_rate);
      // Every completed repair gets an Anarchy WORK ORDER PDF. Priced columns only when the office entered parts / labour.
      var ih = isInHouse(w.shop), pricedAny = lines.some(function (l) { return l.part || l.qty != null || l.price != null || l.hours != null; });   // the remembered labour rate alone is not a cost
      var showMoney = pricedAny, docName = 'work order';
      var shopFiles = attachedShopFiles(w, attached);
      var doc = await L.PDFDocument.create();
      doc.setTitle(pdfText(woNo(w) + ' ' + docName + ' - ' + (u.unit_number || ''))); doc.setAuthor(pdfText(co)); doc.setCreator('Anarchy Fleet'); doc.setProducer('Anarchy Fleet (pdf-lib)');
      var F = await doc.embedFont(L.StandardFonts.Helvetica), B = await doc.embedFont(L.StandardFonts.HelveticaBold), logo = await logoImage(doc, brand.logo);
      var ink = L.rgb(0.07, 0.09, 0.13), mute = L.rgb(0.40, 0.44, 0.50), rule = L.rgb(0.82, 0.85, 0.89), acc = L.rgb(0.10, 0.27, 0.55), band = L.rgb(0.94, 0.95, 0.97);
      var W = 612, H = 792, M = 46, page, y;
      function T(x, xx, yy, o) { o = o || {}; page.drawText(pdfText(x), { x: xx, y: yy, size: o.size || 9.5, font: o.bold ? B : F, color: o.color || ink }); }
      function TR(x, xr, yy, o) { o = o || {}; var f = o.bold ? B : F, sz = o.size || 9.5, s2 = pdfText(x); page.drawText(s2, { x: xr - f.widthOfTextAtSize(s2, sz), y: yy, size: sz, font: f, color: o.color || ink }); }
      function HR(yy, col) { page.drawLine({ start: { x: M, y: yy }, end: { x: W - M, y: yy }, thickness: 0.7, color: col || rule }); }
      function wrap(x, f, sz, maxW) {
        var out = [], cur = ''; pdfText(x).split(/\s+/).filter(Boolean).forEach(function (wd) { var t2 = cur ? cur + ' ' + wd : wd; if (f.widthOfTextAtSize(t2, sz) > maxW && cur) { out.push(cur); cur = wd; } else cur = t2; });
        if (cur) out.push(cur); return out.length ? out : [''];
      }
      function newPage() { page = doc.addPage([W, H]); y = H - M; }
      function footer() { doc.getPages().forEach(function (pg, i, all) { page = pg; T(co + ' - ' + woNo(w) + ' - ' + docName + ' (repairs & maintenance, unit ' + (u.unit_number || '') + ')', M, 26, { size: 7.5, color: mute }); TR('Page ' + (i + 1) + ' of ' + all.length, W - M, 26, { size: 7.5, color: mute }); }); }
      newPage();
      // header: logo + company, SHOP INVOICE + number
      var lx = M;
      if (logo) { var sc = Math.min(62 / logo.height, 150 / logo.width); page.drawImage(logo, { x: M, y: y - logo.height * sc, width: logo.width * sc, height: logo.height * sc }); lx = M + logo.width * sc + 14; }
      T(co, lx, y - 22, { bold: 1, size: 15 });
      // GST / business number and company address from Settings (only printed when filled in)
      var info = C.brandContactLines ? C.brandContactLines(brand) : [];
      if (!info.length) {
        String(brand.company_address || '').split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean).forEach(function (x) { info.push(x); });
        if (brand.company_phone && String(brand.company_phone).trim()) info.push(String(brand.company_phone).trim());
        if (brand.gst_number && String(brand.gst_number).trim()) info.push('GST #: ' + String(brand.gst_number).trim());
      }
      if (!info.length) T('Repairs & maintenance', lx, y - 37, { color: mute });
      else { info.forEach(function (x, k) { T(x, lx, y - 36 - k * 11, { size: 8.5, color: mute }); }); y -= 11 * (info.length - 1); }
      TR('WORK ORDER', W - M, y - 20, { bold: 1, size: 20, color: acc }); TR(woNo(w), W - M, y - 38, { bold: 1, size: 12 });
      TR('Date: ' + (w.completed_on || w.opened_on || ''), W - M, y - 53, { color: mute });
      y -= 76; HR(y, acc); y -= 18;
      // unit + job details, two columns
      var kv = function (k, val, x, yy) { T(k, x, yy, { size: 8, color: mute }); T(val || '-', x + 74, yy, { bold: k === 'Unit' }); };
      var desc = [u.year, u.make, u.model].filter(Boolean).join(' ');
      kv('Unit', (u.unit_number || '') + (u.type && u.type !== 'truck' ? ' (' + C.typeLabel(u.type) + ')' : ''), M, y); kv('Work order', woNo(w), 320, y); y -= 14;
      kv('Year / make', desc, M, y); kv('Opened', w.opened_on + (openedBy(w) ? ' by ' + openedBy(w) : ''), 320, y); y -= 14;
      kv('VIN', u.vin, M, y); kv('Completed', w.completed_on, 320, y); y -= 14;
      kv('Plate', u.plate ? [u.plate, u.province].filter(Boolean).join(' ') : '', M, y); kv('Done by', ih ? IH + ' (our crew)' + (ihName(w.shop) ? ' - ' + ihName(w.shop) : '') : w.shop, 320, y); y -= 14;
      kv('Odometer', w.odometer != null ? Number(w.odometer).toLocaleString('en-CA') + ' km' : 'not recorded', M, y); kv('Engine hours', w.hours != null ? Number(w.hours).toLocaleString('en-CA') + ' h' : 'not recorded', 320, y); y -= 16;
      if (!ih) {
        var shopRef = shopFiles.length ? shopFiles.map(function (p) { return String(p).split('/').pop(); }).join(', ') : 'none attached';
        T('Shop invoice', M, y, { size: 8, color: mute }); wrap(shopRef, F, 9.5, W - M - 120).forEach(function (ln, k) { T(ln, M + 74, y - k * 12); });
        y -= 12 * Math.max(1, wrap(shopRef, F, 9.5, W - M - 120).length) + 10;
      } else y -= 6;
      // line items
      var cx = { qty: 352, price: 420, hrs: 478, amt: W - M };
      var head = function () { page.drawRectangle({ x: M, y: y - 5, width: W - 2 * M, height: 18, color: band }); T('#', M + 4, y, { bold: 1, size: 8.5 }); T(showMoney ? 'Repair / parts' : 'Repair / work done', M + 22, y, { bold: 1, size: 8.5 }); if (showMoney) { TR('Qty', cx.qty, y, { bold: 1, size: 8.5 }); TR('Price', cx.price, y, { bold: 1, size: 8.5 }); TR('Labour h', cx.hrs, y, { bold: 1, size: 8.5 }); TR('Amount', cx.amt, y, { bold: 1, size: 8.5 }); } y -= 20; };
      head();
      lines.forEach(function (l, i) {
        var lab = wrap((l.kind ? l.kind + ': ' : '') + l.label, B, 9.5, 270), pt = l.part ? wrap('Parts: ' + l.part, F, 8.5, 270) : [];
        var need = 14 * lab.length + 11 * pt.length + 8; if (y - need < 150) { newPage(); head(); }
        var priced = l.qty != null || l.price != null || l.hours != null;
        T(String(i + 1), M + 4, y); lab.forEach(function (ln, k) { T(ln, M + 22, y - k * 13, { bold: 1 }); });
        if (showMoney) { if (l.qty != null) TR(String(l.qty), cx.qty, y); if (l.price != null) TR(money(l.price), cx.price, y); if (l.hours != null) TR(String(l.hours), cx.hrs, y);
        TR(priced ? money(lineAmt(l, rate)) : '-', cx.amt, y, { bold: priced }); }
        y -= 13 * lab.length; pt.forEach(function (ln) { T(ln, M + 22, y, { size: 8.5, color: mute }); y -= 11; });
        y -= 5; HR(y + 2); y -= 10;
      });
      if (!lines.length) { T('No repair lines.', M + 22, y, { color: mute }); y -= 18; }
      // service checklist: the work order is the service record (ticked / unticked, who, date, km, hours)
      var cl = Array.isArray(w.service_checklist) ? w.service_checklist : [];
      cl.filter(function (c) { return c && (c.kind === 's1' || c.kind === 's2') && Array.isArray(c.items); }).forEach(function (c) {
        if (y < 140) newPage();
        y -= 8; T((c.kind === 's1' ? 'Schedule 1 - Oil change & grease' : 'Schedule 2 - Grease') + ' checklist', M, y, { bold: 1, size: 11 }); y -= 14;
        T('Done by: ' + (doneByText(w) || '-') + '    Date: ' + (w.completed_on || w.opened_on || '-') + '    Km: ' + (w.odometer != null ? Number(w.odometer).toLocaleString('en-CA') : '-') + '    Hours: ' + (w.hours != null ? Number(w.hours).toLocaleString('en-CA') : '-'), M, y, { size: 8.5, color: mute }); y -= 16;
        c.items.forEach(function (it) {
          if (y < 60) newPage();
          page.drawRectangle({ x: M, y: y - 2, width: 10, height: 10, borderWidth: 1, borderColor: ink });
          if (it.done) { page.drawLine({ start: { x: M + 2, y: y + 2.5 }, end: { x: M + 4.2, y: y - 0.2 }, thickness: 1.4, color: ink }); page.drawLine({ start: { x: M + 4.2, y: y - 0.2 }, end: { x: M + 8.5, y: y + 6.5 }, thickness: 1.4, color: ink }); }
          var ckLines = wrap(it.text, F, 9.5, W - 2 * M - 20);
          ckLines.forEach(function (ln, k) { T(ln, M + 16, y - k * 12); });
          y -= 12 * Math.max(1, ckLines.length) + 2;
        });
        y -= 6;
      });
      // totals (in-house with no costs entered: no amounts)
      if (showMoney) {
      if (y < 190) newPage();
      y -= 4; var tx = 360, tr = function (k, val, big) { T(k, tx, y, { bold: big, size: big ? 11 : 9.5 }); TR(val, W - M, y, { bold: big, size: big ? 11 : 9.5 }); y -= big ? 18 : 14; };
      tr('Parts', money(t.parts)); tr('Labour' + (t.hours ? ' (' + t.hours + ' h x ' + (rate != null ? money(rate) + '/h' : 'rate not set') + ')' : ''), money(t.labour));
      tr('Subtotal', money(t.sub)); tr('GST ' + Math.round((c.gst_rate == null ? GST : Number(c.gst_rate)) * 100) + '%', money(t.gst));
      page.drawLine({ start: { x: tx, y: y + 10 }, end: { x: W - M, y: y + 10 }, thickness: 1, color: ink }); y -= 4; tr('Total (CAD)', money(t.total), true);
      }
      // notes
      if (w.notes) { y -= 8; if (y < 120) newPage(); T('Notes', M, y, { bold: 1 }); y -= 14; wrap(w.notes, F, 9.5, W - 2 * M).forEach(function (ln) { if (y < 60) newPage(); T(ln, M, y); y -= 13; }); }
      footer();
      return { bytes: await doc.save(), total: t.total };
    }
    // make the PDF and queue it for upload; returns its path (logs/<log id>/invoice-WO-0001.pdf, a new name each time it is re-made)
    function fileInvoice(w, logId, existing) {
      var rev = (existing || []).filter(function (p) { return /\/invoice-(?:WO|FG)-/.test(p); }).length + 1;
      var path = 'logs/' + logId + '/invoice-' + woNo(w) + (rev > 1 ? '-' + rev : '') + '.pdf';
      return invoicePdf(w, existing).then(function (r) { return S().putFile(path, new Blob([r.bytes], { type: 'application/pdf' })).then(function () { return path; }); });
    }

    // ---------- one line in a list ----------
    function row(w, showUnit) {
      var u = S().get('units', w.unit_id);
      return '<a class="rp-item wo-row" data-wo="' + w.id + '" href="#/workorder/' + w.id + '"><span class="rp-i-main"><b>' + esc(woNo(w)) + (showUnit ? ' · ' + esc(u ? u.unit_number : '(deleted unit)') : '') + '</b> ' + statusPill(w) + C.pending('work_orders', w.id) +
        '<span class="muted rp-i-note">' + itemCount(w) + (itemCount(w) === 1 ? ' item' : ' items') + ' · ' + (w.status === 'completed' ? 'completed ' + esc(w.completed_on || '') : 'opened ' + esc(w.opened_on || '')) + (w.shop ? ' · ' + esc(w.shop) : '') + (openedBy(w) ? ' · opened by ' + esc(openedBy(w)) : '') + (w.status === 'completed' && total(w) != null ? ' · ' + money(total(w)) : '') + '</span></span><span class="btn sm sec rp-go">' + (w.status === 'open' ? 'Open' : 'View') + '</span></a>';
    }

    // ---------- list page ----------
    function listPage(q) {
      if (!C.user) return C.denied();
      var list = all().filter(function (w) { var u = S().get('units', w.unit_id); return !u || !C.maintUnitInScope || C.maintUnitInScope(u, q && q.mv); }).sort(function (a, b) { return (b.wo_number || 0) - (a.wo_number || 0); });
      var open = list.filter(function (w) { return w.status === 'open'; });
      var doneAll = list.filter(function (w) { return w.status === 'completed'; });
      var months = [], seenM = {};
      doneAll.forEach(function (w) { var k = monthKey(w.completed_on); if (k && !seenM[k]) { seenM[k] = 1; months.push(k); } });
      months.sort().reverse();
      var month = (q && q.month && seenM[q.month]) ? q.month : 'all';
      var filtered = month === 'all' ? doneAll : doneAll.filter(function (w) { return monthKey(w.completed_on) === month; });
      var shownN = Math.max(DONE_PAGE, parseInt(q && q.n, 10) || DONE_PAGE);
      var done = filtered.slice(0, shownN);
      var more = filtered.length > done.length;
      var doneHead = month === 'all'
        ? 'Completed <span class="muted">(latest ' + done.length + ')</span>'
        : 'Completed - ' + esc(monthLabel(month)) + ' <span class="muted">(' + filtered.length + ')</span>';
      var monthPick = doneAll.length
        ? '<label class="wo-done-month">Month<select id="wo-done-month" data-wo-done-month>' +
          '<option value="all"' + (month === 'all' ? ' selected' : '') + '>All</option>' +
          months.map(function (m) { return '<option value="' + esc(m) + '"' + (month === m ? ' selected' : '') + '>' + esc(monthLabel(m)) + '</option>'; }).join('') +
          '</select></label>'
        : '';
      var mineOpen = !A() && open.length ? '<p class="muted" id="wo-mine-note">You can change or complete the open work orders you started. The office can change any.</p>' : '';
      C.layout('Work orders', '<div class="page-head"><div><div class="eyebrow">Maintenance · ' + esc((C.activeBrand ? C.activeBrand().company_name : C.DB.settings.company_name)) + '</div><h1>Work orders</h1></div></div>' + (C.maintScopeBar ? C.maintScopeBar('#/workorders', q) : '') +
        '<p class="muted">Start a work order when a unit goes in for repairs or service, pick what is being fixed, and complete it when the work is done. Completing it marks the defects repaired, the maintenance items done and adds one entry to the unit’s history.</p>' +
        '<div class="actions">' + startButton('', '') + '<a class="btn sec" href="#/repairs">Repairs needed</a></div>' +
        mineOpen + '<h2>Open <span class="muted">(' + open.length + ')</span></h2><div class="card">' + (open.length ? '<div class="rp-items">' + open.map(function (w) { return row(w, true); }).join('') + '</div>' : '<p class="muted">No open work orders.</p>') + '</div>' +
        '<div class="wo-done-bar"><h2 id="wo-done-head">' + doneHead + '</h2>' + monthPick + '</div>' +
        '<div class="card" id="wo-done-card">' + (done.length ? '<div class="rp-items">' + done.map(function (w) { return row(w, true); }).join('') + '</div>' : '<p class="muted">Nothing completed yet.</p>') +
        (more ? '<div class="actions"><button type="button" class="btn sec" id="wo-done-more" data-act="wo-done-more">Show more</button></div>' : '') + '</div>');
    }

    // ---------- the checklist form (start + edit) ----------
    function photoBlock(key, paths) {
      return '<div class="wo-photos"><label class="btn sm sec photo-btn">📷 Add photo / receipt<input type="file" accept="image/*" capture="environment" data-wo-photo="' + key + '" hidden></label>' +
        '<span class="thumbs" id="wo-thumbs">' + (paths || []).map(function (p) { return C.photoTag(p); }).join('') + '</span><span class="thumbs" id="wo-new-thumbs"></span></div>';
    }
    // office-only pricing under one repair line: part, qty, unit price, labour hours, line amount
    function v(n) { return n == null ? '' : esc(String(n)); }
    function costRow(sfx, l) {
      if (!A()) return ''; l = l || {};
      return '<div class="wo-cost" data-sfx="' + sfx + '"><label class="wo-c-part">Parts<input type="text" name="lp_' + sfx + '" value="' + v(l.part) + '" placeholder="part description"></label>' +
        '<label class="wo-c-n">Qty<input type="number" step="any" min="0" inputmode="decimal" name="lq_' + sfx + '" value="' + v(l.qty) + '"></label>' +
        '<label class="wo-c-n">Price $<input type="number" step="0.01" min="0" inputmode="decimal" name="lu_' + sfx + '" value="' + v(l.price) + '"></label>' +
        '<label class="wo-c-n">Labour h<input type="number" step="0.1" min="0" inputmode="decimal" name="lh_' + sfx + '" value="' + v(l.hours) + '"></label>' +
        '<span class="wo-c-amt"><span class="muted">Line</span><b id="lt_' + sfx + '">—</b></span></div>';
    }
    function otherRow(n, text, l) {
      return '<div class="wo-line wo-other"><label class="wo-o-label">' + (A() ? 'Repair' : 'Repair / job') + '<input type="text" name="ot_' + n + '" value="' + esc(text || '') + '" placeholder="e.g. Replace mud flap"></label>' + costRow('o' + n, l) + '</div>';
    }
    function partRow(n, l) {
      l = l || {};
      return '<div class="wo-line wo-partline" data-pn="' + n + '"><label class="wo-c-part wo-pl-part">Part<input type="text" name="pp_' + n + '" value="' + esc(l.part || l.label || '') + '" placeholder="e.g. Accessory belt (from the parts invoice)"></label>' +
        '<label class="wo-c-n">Qty<input type="number" step="any" min="0" inputmode="decimal" name="pq_' + n + '" value="' + v(l.qty) + '"></label>' +
        '<label class="wo-c-n">Price $<input type="number" step="0.01" inputmode="decimal" name="pu_' + n + '" value="' + v(l.price) + '"></label>' +
        '<span class="wo-c-amt"><span class="muted">Line</span><b id="pt_' + n + '">—</b></span>' +
        '<button type="button" class="btn sm sec wo-pl-x" data-act="wo-part-remove" title="Remove this part" aria-label="Remove this part">✕</button></div>';
    }
    function partsBlock(w) {
      if (!A()) return '';
      var pl = partLinesOf(w);
      return '<div class="wo-parts" id="wo-parts-block"><h3>Parts <span class="muted">(one line per part, with its price — e.g. from a Kenworth, Parts for Trucks or other parts invoice)</span></h3>' +
        '<div class="wo-list" id="wo-part-lines">' + (pl.length ? pl : [null, null]).map(function (l, n) { return partRow(n, l); }).join('') + '</div>' +
        '<button type="button" class="btn sm sec" id="wo-add-part" data-act="wo-add-part" style="margin-top:.5rem">+ Add a part</button></div>';
    }
    function readPartLines(d) {
      var out = [];
      Object.keys(d).filter(function (k) { return /^pp_\d+$/.test(k); }).sort(function (a, b) { return +a.slice(3) - +b.slice(3); }).forEach(function (k) {
        var n = k.slice(3), g = function (p) { var x = d[p + n]; return x == null ? '' : String(x).trim(); };
        var part = g('pp_'), qty = C.num(g('pq_')), price = C.num(g('pu_'));
        if (!part && qty == null && price == null) return;
        if (qty == null && price != null) qty = 1;
        out.push({ key: 'p:' + out.length, label: part || 'Part', part: part || null, qty: qty, price: price, hours: null });
      });
      return out;
    }
    function totalsHtml(rate) {
      var r = function (lab, id, big) { return '<div class="wo-t-row' + (big ? ' wo-t-total' : '') + '"><span>' + lab + '</span><b id="' + id + '">—</b></div>'; };
      return '<div class="wo-totals" id="wo-totals">' + r('Parts', 'wo-parts') + r('Labour <span class="muted" id="wo-hrs"></span>', 'wo-labour') + r('Subtotal', 'wo-sub') + r('GST 5%', 'wo-gst') + r('Total', 'wo-total', true) +
        '<p class="muted wo-rate-note" id="wo-rate-note"' + (rate != null ? ' hidden' : '') + '>No shop labour rate yet — type your rate above to price labour hours.</p></div>';
    }
    function rateField(rate) {
      return '<label>Shop labour rate ($/hour)<span class="hint">no default — type your rate; it is kept for the next work order</span><input type="number" step="0.01" min="0" inputmode="decimal" name="shop_rate" id="wo-rate" value="' + v(rate) + '" placeholder="not set"></label>';
    }
    // live line amounts + totals on the open form or the office cost form
    function calc(f) {
      if (!f || !A()) return;
      var rate = nz((f.elements.shop_rate || {}).value), lines = [];
      Array.prototype.forEach.call(f.querySelectorAll('.wo-cost'), function (el) {
        var sfx = el.getAttribute('data-sfx'), wrap = el.closest('.wo-line'), cb = wrap && wrap.querySelector('input[type=checkbox]'), tx = wrap && wrap.querySelector('.wo-o-label input');
        var on = cb ? cb.checked : tx ? !!tx.value.trim() : true, g = function (k) { var x = f.elements[k + sfx]; return x ? x.value : ''; };
        var l = { qty: g('lq_'), price: g('lu_'), hours: g('lh_') }, out = document.getElementById('lt_' + sfx);
        var any = nz(l.qty) != null || nz(l.price) != null || nz(l.hours) != null;
        if (on) lines.push(l);
        if (out) out.textContent = on && any ? money(lineAmt(l, rate)) : '—';
      });
      Array.prototype.forEach.call(f.querySelectorAll('.wo-partline'), function (el) {
        var n = el.getAttribute('data-pn'), g = function (k) { var x = f.elements[k + n]; return x ? x.value : ''; };
        var l = { qty: g('pq_'), price: g('pu_'), hours: null }, out = document.getElementById('pt_' + n), any = nz(l.qty) != null || nz(l.price) != null;
        if (nz(l.qty) == null && nz(l.price) != null) l.qty = 1;
        if (any) lines.push(l);
        if (out) out.textContent = any ? money(lineAmt(l, rate)) : '—';
      });
      var t = sums(lines, rate, GST), set = function (id, x) { var el = document.getElementById(id); if (el) el.textContent = x; };
      set('wo-parts', money(t.parts)); set('wo-labour', money(t.labour)); set('wo-hrs', t.hours ? '(' + t.hours + ' h × ' + (rate != null ? money(rate) + '/h' : 'rate not set') + ')' : '');
      set('wo-sub', money(t.sub)); set('wo-gst', money(t.gst)); set('wo-total', money(t.total));
      var note = document.getElementById('wo-rate-note'); if (note) note.hidden = rate != null;
    }
    // Done by: In-house (our crew, the default for a new work order) or Outside shop
    function doneByHtml(w, pre) {
      var shop = w ? (w.shop || '') : '', ih = w ? isInHouse(shop) : !(pre && pre.done === 'outside');
      var outside = w && shop && !ih;
      var none = w && !shop;   // older open work order with nothing recorded: keep it blank unless someone picks
      var crew = w && ih ? ihName(shop) : '';
      var opt = function (val, label, on) { return '<label class="seg-opt' + (on ? ' on' : '') + '"><input type="radio" name="done_by" value="' + val + '"' + (on ? ' checked' : '') + ' data-wo-done>' + label + '</label>'; };
      return '<div class="wo-doneby" id="wo-doneby"><span class="wo-db-label">Done by</span><div class="seg wo-db-seg" id="wo-db-seg">' + opt('inhouse', 'In-house (our crew)', ih && !none) + opt('outside', 'Outside shop', !!outside) + '</div>' +
        (none ? '<input type="hidden" name="done_by_blank" value="1">' : '') +
        '<label class="wo-db-crew" id="wo-db-crew"' + (ih && !none ? '' : ' hidden') + '>Crew member <span class="hint">optional</span><input type="text" name="crew" value="' + esc(crew) + '" placeholder="who did the work"></label>' +
        '<label class="wo-db-shop" id="wo-db-shop"' + (outside ? '' : ' hidden') + '>Shop / mechanic<input type="text" name="shop" list="wo-shops" value="' + esc(outside ? shop : '') + '" placeholder="e.g. Peace Country Truck Repair"><datalist id="wo-shops">' + shops().map(function (s) { return '<option value="' + esc(s) + '">'; }).join('') + '</datalist></label></div>';
    }
    var PRE = null;   // repairs ticked from the Repairs needed page (?defects=...)
    function formHtml(u, w) {
      var picked = { d: (w && w.defect_ids) || (PRE && PRE.defects) || [], s: (w && w.schedule_ids) || [] };
      var defs = unitDefects(u.id), scheds = unitSchedules(u.id), mi = maintItems(u.id), wnd = C.windows();
      picked.d.forEach(function (id) { if (defs.some(function (d) { return d.id === id; })) return; var d = S().get('defects', id); if (d && d.unit_id === u.id) defs.push(d); });
      // keep a picked item visible even if it is no longer open / due (e.g. fixed in the meantime)
      var due = scheds.filter(function (s) { var i = mi[s.id]; return picked.s.indexOf(s.id) >= 0 || (i && (i.level === 'expired' || i.level === 'window1' || i.level === 'window2')); });
      var rest = scheds.filter(function (s) { return due.indexOf(s) < 0; });
      var lm = w ? lineMap(w) : {}, others = (w && w.other_items) || [];
      var chk = function (name, on, inner, cls, sfx, key) { return '<div class="wo-line"><label class="wo-item ' + (cls || '') + '"><input type="checkbox" name="' + name + '"' + (on ? ' checked' : '') + '><span class="wo-i-main">' + inner + '</span></label>' + costRow(sfx, lm[key]) + '</div>'; };
      var defRow = function (d) {
        return chk('df_' + d.id, picked.d.indexOf(d.id) >= 0, '<b>' + esc(d.item_label) + '</b> <span class="badge ' + (d.severity === 'major' ? 'b-dnd' : 'b-window1') + '">' + (d.severity === 'major' ? 'Do not drive' : 'Needs repair') + '</span>' +
          (d.note ? '<span class="muted rp-i-note">' + esc(d.note) + '</span>' : '') + '<span class="muted rp-i-note">' + (d.inspection_id ? 'From pre-trip' : 'Repair sheet') + ' · ' + esc(C.fmtDT(d.reported_at)) + (C.driverName(d.reported_by, d.reported_by_name) ? ' · ' + esc(C.driverName(d.reported_by, d.reported_by_name)) : '') + '</span>' +
          ((d.photo_paths || []).length ? '<span class="rp-i-photos">' + d.photo_paths.map(function (p) { return C.photoTag(p); }).join('') + '</span>' : ''), 'wo-def', 'd_' + d.id, 'd:' + d.id);
      };
      var schRow = function (s) {
        var i = mi[s.id], n = i ? i.level : 'unknown';
        return chk('sc_' + s.id, picked.s.indexOf(s.id) >= 0, '<b>' + esc(s.name) + '</b> ' + C.badge(n, wnd) + '<span class="muted rp-i-note">' + esc([i && i.due_date ? 'due ' + i.due_date : '', i && i.detail, 'last done ' + (s.last_done_date || 'never') + (s.last_done_km != null ? ' at ' + s.last_done_km.toLocaleString('en-CA') + ' km' : '') + (s.last_done_hours != null ? ' / ' + s.last_done_hours.toLocaleString('en-CA') + ' h' : '')].filter(Boolean).join(' · ')) + '</span>', 'wo-sch', 's_' + s.id, 's:' + s.id);
      };
      var open = w && w.status === 'open', doneEdit = w && w.status === 'completed', typed = others.filter(function (t) { return COMMON.indexOf(t) < 0; }).concat(['']);
      var cmRow = function (t, i) { return chk('cm_' + i, others.indexOf(t) >= 0, '<b>' + esc(t) + '</b>', 'wo-cm', 'c' + i, 'o:' + t); };
      var rate = (function () { var c = w && costOf(w); return c && c.shop_rate != null ? Number(c.shop_rate) : lastRate(); })();
      return '<form data-form="workorder" id="wo-form" class="card" data-unit="' + u.id + '" data-id="' + (w ? w.id : '') + '">' +
        '<div class="grid">' + C.field('Date opened *', 'opened_on', (w && w.opened_on) || C.today(), { type: 'date', required: true }) +
        '<div class="wo-odo-hrs">' + C.field('Odometer (km)', 'odometer', w && w.odometer != null ? w.odometer : u.odometer, { type: 'number' }) + C.field('Engine hours', 'hours', w && w.hours != null ? w.hours : u.engine_hours, { type: 'number', hint: 'optional' }) + '</div>' +
        '</div>' + doneByHtml(w, PRE) +
        (SS() ? SS().formSection(u, w) : '') +
        '<div class="wo-sec"><h2>Open defects on ' + esc(u.unit_number) + ' <span class="muted">(' + defs.length + ')</span></h2>' + (defs.length ? '<div class="wo-list">' + defs.map(defRow).join('') + '</div>' : '<p class="muted">No open defects on this unit.</p>') + '</div>' +
        '<div class="wo-sec"><h2>Maintenance due or overdue' + (scheds.length ? ' <span class="muted">(' + due.length + ')</span>' : '') + '</h2>' + (!scheds.length ? '<p class="muted" id="wo-no-sched">No maintenance schedules set up for this unit.' + (A() ? ' <a href="#/unit/' + u.id + '">Add them on the unit page</a> (e.g. PM-A, PM-B).' : '') + '</p>' : due.length ? '<div class="wo-list">' + due.map(schRow).join('') + '</div>' : '<p class="muted">Nothing due on this unit.</p>') +
        (rest.length ? '<details class="wo-more"' + (rest.some(function (s) { return picked.s.indexOf(s.id) >= 0; }) ? ' open' : '') + '><summary>Other scheduled services (' + rest.length + ')</summary><div class="wo-list">' + rest.map(schRow).join('') + '</div></details>' : '') + '</div>' +
        '<div class="wo-sec"><h2>Common repairs</h2><div class="wo-list wo-cm-list">' + COMMON.map(cmRow).join('') + '</div></div>' +
        '<div class="wo-sec"><h2>Other repairs</h2><div class="wo-list" id="wo-others">' + typed.map(function (t, n) { return otherRow(n, t, t ? lm['o:' + t] : null); }).join('') + '</div>' +
        '<button type="button" class="btn sm sec" id="wo-add-other" data-act="wo-add-other" style="margin-top:.5rem">+ Add another repair</button></div>' +
        (A() ? '<div class="wo-sec" id="wo-costs"><h2>' + (w ? (isInHouse(w.shop) ? 'Parts &amp; labour' : 'Shop invoice') : 'Parts &amp; labour / shop invoice') + ' <span class="muted">(office only)</span></h2>' + partsBlock(w) + '<div class="grid">' + rateField(rate) + '</div>' + totalsHtml(rate) + '<h2 style="margin-top:1rem">Notes &amp; photos</h2>' : '<div class="wo-sec"><h2>Notes &amp; photos</h2>') +
        C.field('Notes', 'notes', w ? w.notes : '', { type: 'textarea' }) + photoBlock(w ? w.id : 'new', w ? w.file_paths : []) + '</div>' +
        (open ? '<div class="wo-sec"><h2>Complete</h2><div class="grid">' + C.field('Completed on', 'completed_on', C.today(), { type: 'date' }) + '</div>' +
          '<p class="muted" style="margin:.2rem 0">Completing marks every ticked defect repaired, resets every ticked maintenance item (last done = the completed date, odometer and engine hours) and adds one entry to the unit’s repairs &amp; maintenance history' + (A() ? ' with the Anarchy work order PDF and the total incl. GST' : '') + '. A Schedule 1 service also resets Schedule 2.</p></div>' : '') +
        (doneEdit ? '<p class="muted" id="wo-edit-note" style="margin:.2rem 0">This work order stays completed. The number does not change. Saving updates the details' + (A() ? ' and remakes the work order PDF' : '') + '. If km, hours or service type change on a Schedule 1 / 2 job, the matching last-done values are corrected too.</p>' : '') +
        '<div class="actions">' + (open ? '<button type="button" id="wo-complete" data-act="wo-complete">✔ Complete work order</button><button class="sec" id="wo-save">Save changes</button><button type="button" class="btn sm danger" id="wo-cancel" data-act="wo-cancel">Cancel work order</button>' :
          doneEdit ? '<button id="wo-save">Save changes</button><a class="btn sec" href="#/workorder/' + w.id + '">Cancel</a>' :
          '<button id="wo-start">Start work order</button><a class="btn sec" href="#/workorders">Cancel</a>') + '</div></form>';
    }

    // ---------- start page ----------
    function unitSelect(us, u) {
      var opt = function (x) { var o = unitOpt(x); return '<option value="' + esc(o[0]) + '"' + (u && u.id === x.id ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; };
      var mineIds = A() ? [] : (C.myUnitList ? C.myUnitList() : []).map(function (x) { return x.id; }).filter(function (id) { return us.some(function (x) { return x.id === id; }); });
      var head = '<option value="">— choose a unit —</option>';
      if (!mineIds.length) return head + us.map(opt).join('');
      var mineU = mineIds.map(function (id) { return us.filter(function (x) { return x.id === id; })[0]; }), others = us.filter(function (x) { return mineIds.indexOf(x.id) < 0; });
      return head + '<optgroup label="My unit' + (mineU.length === 1 ? '' : 's') + '">' + mineU.map(opt).join('') + '</optgroup>' + (others.length ? '<optgroup label="Other units">' + others.map(opt).join('') + '</optgroup>' : '');
    }
    function newPage(q) {
      if (!C.user) return C.denied();
      var us = units(), u = q.unit && us.filter(function (x) { return x.id === q.unit; })[0];
      PRE = null;
      if (SS()) SS().setPre(u ? q.service : null);
      if (u && q.defects) PRE = { defects: String(q.defects).split(',').filter(function (i) { var d = S().get('defects', i); return d && d.unit_id === u.id; }), done: q.done };
      else if (q.done) PRE = { defects: [], done: q.done };
      if (!u) PH['new'] = [];
      C.layout('Start work order', (u ? woBrandHead(u) : '') + '<div class="page-head"><div><div class="eyebrow">Maintenance · ' + esc(u ? woBrand(u).company_name : C.DB.settings.company_name) + '</div><h1>Start work order</h1></div></div>' +
        '<div class="card"><label>Unit being repaired / serviced *<select id="wo-unit" data-wo-unit>' + unitSelect(us, u) + '</select></label>' +
        (u ? '' : '<p class="muted" style="margin-bottom:0">Pick the unit first. Its open defects and due maintenance items then show up to tick.</p>') + '</div>' +
        (u && PRE && PRE.defects.length ? '<div class="flash ok" id="wo-pre-note">' + PRE.defects.length + (PRE.defects.length === 1 ? ' repair' : ' repairs') + ' from Repairs needed ' + (PRE.defects.length === 1 ? 'is' : 'are') + ' ticked below.</div>' : '') +
        (u ? formHtml(u, null) : ''));
      if (u) { thumbs(); calc(document.getElementById('wo-form')); }
      PRE = null;
    }

    // ---------- one work order ----------
    // read-only summary, used for completed / cancelled work orders and for an open one a driver did not start
    function summaryHtml(w, u) {
      var log = w.log_id && S().get('maintenance_logs', w.log_id), c = costOf(w) || {};
      var dRows = (w.defect_ids || []).map(function (i) { var d = S().get('defects', i); return d ? '<li data-defect="' + d.id + '">' + (d.status === 'repaired' ? '✅ ' : '⬜ ') + '<b>' + esc(d.item_label) + '</b> <span class="muted">' + (d.status === 'repaired' ? 'repaired ' + esc(d.repaired_at || '') : 'still open') + '</span></li>' : ''; }).join('');
      var sRows = (w.schedule_ids || []).map(function (i) { var sc = S().get('maintenance_schedules', i); return sc ? '<li data-schedule="' + sc.id + '">' + (w.status === 'completed' ? '✅ ' : '⬜ ') + '<b>' + esc(sc.name) + '</b> <span class="muted">last done ' + esc(sc.last_done_date || '—') + (sc.last_done_km != null ? ' · ' + sc.last_done_km.toLocaleString('en-CA') + ' km' : '') + (sc.last_done_hours != null ? ' · ' + sc.last_done_hours.toLocaleString('en-CA') + ' h' : '') + '</span></li>' : ''; }).join('');
      var oRows = (w.other_items || []).map(function (t) { return '<li>' + (w.status === 'completed' ? '✅ ' : '⬜ ') + esc(t) + '</li>'; }).join('');
      var lm = lineMap(w), logFiles = log ? (log.file_paths || []) : [], invs = logFiles.filter(isWoPdf), inv = invs[invs.length - 1];
      var shopInv = isInHouse(w.shop) ? [] : attachedShopFiles(w, logFiles);
      var rate = c.shop_rate != null ? Number(c.shop_rate) : lastRate();
      var fileBtns = (inv ? '<a class="btn sm" id="wo-inv-link" data-file-link="' + esc(inv) + '">📄 Work order PDF</a>' : '') +
        shopInv.map(function (p, n) { return '<a class="btn sm sec" id="wo-shop-inv-' + n + '" data-file-link="' + esc(p) + '">' + (/\.pdf$/i.test(p) ? '📄 ' : '📷 ') + 'Shop invoice' + (shopInv.length > 1 ? ' ' + (n + 1) : '') + '</a>'; }).join(' ');
      var costs = A() && w.status !== 'cancelled' ? '<h2 id="wo-invoice-h">' + (isInHouse(w.shop) ? 'Parts &amp; labour' : 'Shop invoice') + ' <span class="muted">(office only)</span></h2><form data-form="wo-costs" data-id="' + w.id + '" class="card" id="wo-cost-form">' +
        (fileBtns ? '<div class="wo-inv-file" id="wo-inv-file">' + fileBtns + '<span class="muted">Filed in ' + esc(u.unit_number) + '’s repairs &amp; maintenance history (' + esc(log && log.date || '') + ').</span></div>' : '') +
        (!inv && w.status === 'completed' ? '<p class="muted" id="wo-inv-none">No work order PDF yet' + (log ? '' : ' (no history entry is linked)') + '. Save to make one (parts and labour are optional).</p>' : '') +
        '<div class="wo-list">' + itemsOf(w).map(function (it, i) { return '<div class="wo-line wo-priced"><div class="wo-p-label"><b>' + (i + 1) + '. ' + esc((it.kind ? it.kind + ': ' : '') + it.label) + '</b></div>' + costRow('x' + i, lm[it.key]) + '</div>'; }).join('') + '</div>' +
        partsBlock(w) + '<div class="grid" style="margin-top:.6rem">' + rateField(rate) + '</div>' + totalsHtml(rate) +
        '<div class="actions"><button class="sm" id="wo-cost-save">' + (log ? 'Save &amp; ' + (inv ? 'update' : 'make') + ' work order PDF' : 'Save costs') + '</button><span class="muted">' + (log ? 'Re-makes the Anarchy work order PDF and puts the total incl. GST on the history entry.' : 'No history entry is linked to this work order.') + '</span></div></form>' : '';
      return woBrandHead(u) + '<div class="page-head"><div><div class="eyebrow">Work order · <a href="#/unit/' + u.id + '">' + esc(u.unit_number) + '</a></div><h1>' + esc(woNo(w)) + ' ' + statusPill(w) + '</h1></div></div>' +
        (w.status === 'completed' ? '<div class="flash ok" id="wo-done-msg">Work order completed ' + esc(w.completed_on || '') + '. ' + (itemCount(w)) + (itemCount(w) === 1 ? ' item' : ' items') + ' done, filed in ' + esc(u.unit_number) + '’s repairs &amp; maintenance history' + (total(w) != null ? ' (' + money(total(w)) + ' incl. GST)' : '') + '.</div>'
          : w.status === 'cancelled' ? '<div class="flash warn">This work order was cancelled. Nothing was changed on the unit.</div>'
          : '<div class="flash warn" id="wo-others-note">This work order was started by ' + esc(openedBy(w) || 'someone else') + '. Only they or the office can change or complete it.</div>') +
        '<div class="card"><dl class="kv"><dt>Unit</dt><dd><a href="#/unit/' + u.id + '">' + esc(u.unit_number) + '</a> <span class="muted">' + esc([u.year, u.make, u.model].filter(Boolean).join(' ')) + '</span></dd><dt>Opened</dt><dd>' + esc(w.opened_on || '—') + (openedBy(w) ? ' <span class="muted">by ' + esc(openedBy(w)) + '</span>' : '') + '</dd>' +
        (w.status === 'completed' ? '<dt>Completed</dt><dd>' + esc(w.completed_on || '—') + '</dd>' : '') + '<dt>Odometer</dt><dd>' + (w.odometer != null ? w.odometer.toLocaleString('en-CA') + ' km' : '—') + '</dd><dt>Engine hours</dt><dd>' + (w.hours != null ? w.hours.toLocaleString('en-CA') + ' h' : '—') + '</dd><dt>Done by</dt><dd id="wo-done-by">' + esc(doneByText(w)) + '</dd>' +
        (A() ? '<dt>Parts</dt><dd>' + money(c.parts_cost) + '</dd><dt>Labour</dt><dd>' + money(c.labour_cost) + (c.shop_rate != null ? ' <span class="muted">at ' + money(c.shop_rate) + '/h</span>' : '') + '</dd><dt>Total</dt><dd><b>' + money(total(w)) + '</b>' + (total(w) != null ? ' <span class="muted">incl. GST</span>' : '') + '</dd>' : '') + '<dt>Notes</dt><dd>' + esc(w.notes || '—') + '</dd>' +
        (editedLine(w) ? '<dt>Edited</dt><dd id="wo-edited">' + esc(editedLine(w)) + '</dd>' : '') + '</dl></div>' +
        (SS() ? SS().summarySection(w, u) : '') + '<h2>Items</h2><div class="card"><ul class="wo-done-list">' + (dRows + sRows + oRows || '<li class="muted">No items.</li>') + '</ul>' +
        ((w.file_paths || []).length ? '<div class="rp-i-photos">' + w.file_paths.map(function (p) { return C.photoTag(p); }).join('') + '</div>' : '') + '</div>' + costs +
        '<div class="actions">' + (canEditDone(w) ? '<a class="btn" id="wo-edit" href="#/workorder/' + w.id + '?edit=1">Edit</a>' : '') + (log ? '<a class="btn' + (canEditDone(w) ? ' sec' : '') + '" id="wo-history" href="#/unit/' + u.id + '?log=' + log.id + '">See in ' + esc(u.unit_number) + ' history</a>' : '') + '<a class="btn sec" href="#/workorders">All work orders</a></div>';
    }
    function viewPage(id, q) {
      if (!C.user) return C.denied();
      var w = S().get('work_orders', id); if (!w) return C.go('#/workorders');
      var u = S().get('units', w.unit_id); if (!u) return C.go('#/workorders');
      if (w.status === 'open' && canEdit(w)) {
        C.layout(woNo(w), woBrandHead(u) + '<div class="page-head"><div><div class="eyebrow">Work order · <a href="#/unit/' + u.id + '">' + esc(u.unit_number) + '</a></div><h1>' + esc(woNo(w)) + ' ' + statusPill(w) + C.pending('work_orders', w.id) + '</h1></div></div>' +
          (C.doNotDrive(u.id) ? '<div class="dnd-msg">⛔ ' + esc(u.unit_number) + ' has an open major defect — do not drive until it is repaired.</div>' : '') + formHtml(u, w));
        thumbs(); calc(document.getElementById('wo-form')); return;
      }
      if (w.status === 'completed' && canEditDone(w) && q && q.edit) {
        C.layout(woNo(w), woBrandHead(u) + '<div class="page-head"><div><div class="eyebrow">Work order · <a href="#/unit/' + u.id + '">' + esc(u.unit_number) + '</a></div><h1>' + esc(woNo(w)) + ' ' + statusPill(w) + C.pending('work_orders', w.id) + '</h1></div></div>' +
          formHtml(u, w));
        thumbs(); calc(document.getElementById('wo-form')); return;
      }
      C.layout(woNo(w), summaryHtml(w, u)); calc(document.getElementById('wo-cost-form'));
    }

    // ---------- unit page card ----------
    function unitCard(u) {
      if (!C.user) return '';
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
    // v82: Schedule 1 / 2 picked on the form (creates a missing schedule row for the office), merged into read()
    var SVC = null;
    function svcPrep(f) {
      SVC = null;
      if (!SS() || !f || !document.getElementById('wo-services')) return Promise.resolve(true);
      var u = S().get('units', f.dataset.unit); if (!u) return Promise.resolve(true);
      return SS().readForm(f, u, f.dataset.id ? S().get('work_orders', f.dataset.id) : null).then(function (r) {
        if (r.error) { C.flash('err', r.error); C.render(); return false; }
        SVC = r; return true;
      });
    }
    function svcCount(f) {
      if (!f) return 0;
      var pick = f.querySelector('#wo-svc-type');
      if (pick && (pick.value === 's1' || pick.value === 's2')) return 1;
      return f.querySelectorAll('#wo-services input[name^="svc_"]:checked').length;
    }
    function read(f) {
      var d = {}; new FormData(f).forEach(function (v, k) { d[k] = v; });
      var u = S().get('units', f.dataset.unit), id = f.dataset.id || '', w = id ? S().get('work_orders', id) : null, dIds = [], sIds = [];
      Object.keys(d).forEach(function (k) {
        if (k.indexOf('df_') === 0) { var df = S().get('defects', k.slice(3)); if (df && df.unit_id === u.id && (df.status === 'open' || (w && (w.defect_ids || []).indexOf(df.id) >= 0))) dIds.push(df.id); }
        else if (k.indexOf('sc_') === 0) { var sc = S().get('maintenance_schedules', k.slice(3)); if (sc && sc.unit_id === u.id) sIds.push(sc.id); }
      });
      var other = [], sfxOf = {};   // other line text -> form suffix of its pricing row
      COMMON.forEach(function (t, i) { if (d['cm_' + i] != null && other.indexOf(t) < 0) { other.push(t); sfxOf[t] = 'c' + i; } });
      Object.keys(d).filter(function (k) { return /^ot_\d+$/.test(k); }).sort(function (a, b) { return +a.slice(3) - +b.slice(3); }).forEach(function (k) {
        var t = String(d[k] || '').trim(); if (t && other.indexOf(t) < 0) { other.push(t); sfxOf[t] = 'o' + k.slice(3); }
      });
      var lines = [];
      if (A()) {
        var one = function (key, label, sfx) { var g = function (p) { var x = d[p + sfx]; return x == null ? '' : String(x).trim(); }; lines.push({ key: key, label: label, part: g('lp_') || null, qty: C.num(g('lq_')), price: C.num(g('lu_')), hours: C.num(g('lh_')) }); };
        dIds.forEach(function (i) { one('d:' + i, (S().get('defects', i) || {}).item_label || '', 'd_' + i); });
        sIds.forEach(function (i) { one('s:' + i, (S().get('maintenance_schedules', i) || {}).name || '', 's_' + i); });
        other.forEach(function (t) { one('o:' + t, t, sfxOf[t]); });
        lines = lines.concat(readPartLines(d));
      }
      var svc = null;
      if (SVC) {   // service schedule rows: replace any earlier service picks with what is ticked now
        svc = SVC; SVC = null;
        var svcAll = C.DB.schedules.filter(function (x) { return x.unit_id === u.id && x.schedule_kind; }).map(function (x) { return x.id; }).concat(svc.ids);
        sIds = sIds.filter(function (i) { return svcAll.indexOf(i) < 0; }).concat(svc.ids.filter(function (i) { return sIds.indexOf(i) < 0; }));
        if (A()) svc.ids.forEach(function (i) { if (!lines.some(function (l) { return l.key === 's:' + i; })) lines.push({ key: 's:' + i, label: (S().get('maintenance_schedules', i) || {}).name || '', part: null, qty: null, price: null, hours: null }); });
      }
      return { u: u, w: w, d: d, defect_ids: dIds, schedule_ids: sIds, other_items: other, lines: lines, rate: A() ? C.num(d.shop_rate) : null, svc: svc };
    }
    function nextNumber(u) {
      var fiesel = isFieselUnit(u), owner = u && u.owner_id || null;
      return all().reduce(function (m, w) {
        var wu = S().get('units', w.unit_id), wF = isFieselUnit(wu);
        if (fiesel) {
          if (!wF) return m;
          if (owner && wu && wu.owner_id && wu.owner_id !== owner) return m;
        } else if (wF) return m;
        return Math.max(m, w.wo_number || 0);
      }, 0) + 1;
    }
    function upload(key, id, existing) {
      var paths = (existing || []).slice(), n = paths.length;
      return (PH[key] || []).reduce(function (p, ph) { return p.then(function () { n++; var path = 'repairs/' + id + '/wo-' + n + '.jpg'; paths.push(path); return S().putFile(path, ph.blob); }); }, Promise.resolve()).then(function () { return paths; });
    }
    function shopFrom(d, w) {
      if (d.done_by === 'inhouse') { var n = C.str(d.crew); return n ? IH_MARK + ' - ' + n : IH_MARK; }
      if (d.done_by === 'outside') return C.str(d.shop);
      return w ? (w.shop || null) : IH;   // nothing picked: keep what was recorded (older work orders), new ones are in-house
    }
    function save(f, mode) {
      var r = read(f), u = r.u, d = r.d, w = r.w; if (!u) return Promise.resolve(null);
      var editingDone = w && w.status === 'completed' && canEditDone(w);
      if (w && w.status !== 'open' && !editingDone) { C.flash('err', 'That work order is already ' + w.status + '.'); C.go('#/workorder/' + w.id); return Promise.resolve(null); }
      if (w && !editingDone && !canEdit(w)) { C.flash('err', 'Only ' + (openedBy(w) || 'the person who started it') + ' or the office can change this work order.'); C.go('#/workorder/' + w.id); return Promise.resolve(null); }
      var opened = C.dt(d.opened_on); if (!opened) { C.flash('err', 'Date opened is required.'); C.render(); return Promise.resolve(null); }
      if ((mode !== 'save' || editingDone) && !r.defect_ids.length && !r.schedule_ids.length && !r.other_items.length && !(r.svc && r.svc.ids.length)) { C.flash('err', 'Tick at least one item (or write an other line) for this work order.'); C.render(); return Promise.resolve(null); }
      var id = w ? w.id : window.FleetSync.uuid(), key = w ? w.id : 'new';
      return upload(key, id, w ? w.file_paths : []).then(function (paths) {
        var row = Object.assign({ status: 'open', created_by: C.user.id, created_by_name: C.user.name, wo_number: nextNumber(u), wo_prefix: isFieselUnit(u) ? 'FG' : 'WO' }, w || {}, {
          id: id, unit_id: u.id, opened_on: opened, odometer: C.int(d.odometer), hours: C.int(d.hours), shop: shopFrom(d, w), notes: C.str(d.notes), defect_ids: r.defect_ids, schedule_ids: r.schedule_ids, other_items: r.other_items,
          service_checklist: r.svc ? r.svc.checklist : ((w && w.service_checklist) || []), file_paths: paths });
        if (editingDone) { row.status = 'completed'; row.completed_on = w.completed_on; row.wo_number = w.wo_number; row.wo_prefix = w.wo_prefix; row.log_id = w.log_id; row.updated_by = C.user.id; }
        return S().save('work_orders', row, w ? 'update' : 'insert');
      }).then(function (row) {
        delete PH[key]; r.row = row; r.prev = w;
        if (!A()) return r;   // drivers never send costs
        // in-house with nothing priced: the remembered labour rate alone is not a cost, so no cost row (and no $0.00 on the history entry)
        var lines = r.lines, rate = r.rate;
        if (isInHouse(row.shop) && !lines.some(function (l) { return l.part || nz(l.qty) != null || nz(l.price) != null || nz(l.hours) != null; })) { lines = []; rate = null; }
        return saveWoCost(row.id, lines, rate).then(function () { return r; });
      });
    }
    function resetSvcLastDone(w, kind) {
      var u = S().get('units', w.unit_id); if (!u || !kind) return Promise.resolve();
      var kinds = kind === 's1' ? ['s1', 's2'] : ['s2'], jobs = [];
      kinds.forEach(function (k) {
        var sc = C.DB.schedules.filter(function (s) { return s.unit_id === u.id && s.schedule_kind === k && !s.deleted; })[0];
        if (!sc) return;
        jobs.push(S().save('maintenance_schedules', Object.assign({}, sc, {
          last_done_date: w.completed_on || sc.last_done_date,
          last_done_km: w.odometer != null ? w.odometer : sc.last_done_km,
          last_done_hours: u.type === 'trailer' ? sc.last_done_hours : (w.hours != null ? w.hours : sc.last_done_hours),
          updated_by: C.user.id
        })));
      });
      return Promise.all(jobs);
    }
    function afterCompletedEdit(r) {
      var row = r.row, prev = r.prev || {}, u = S().get('units', row.unit_id), when = row.completed_on, me = C.user;
      var oldKind = svcKindOf(prev), newKind = svcKindOf(row);
      var svcTouch = (oldKind || newKind) && (numOrNull(prev.odometer) !== numOrNull(row.odometer) || numOrNull(prev.hours) !== numOrNull(row.hours) || oldKind !== newKind);
      var jobs = [];
      (row.defect_ids || []).forEach(function (i) {
        var d = S().get('defects', i);
        if (d && d.status === 'open') jobs.push(S().save('defects', Object.assign({}, d, { status: 'repaired', repaired_at: when, repair_note: woNo(row) + (row.shop ? ' (' + row.shop + ')' : '') + (row.notes ? ': ' + row.notes : ''), repaired_by: me.id, log_id: row.log_id }), 'update'));
      });
      var log = row.log_id && S().get('maintenance_logs', row.log_id);
      var defs = (row.defect_ids || []).map(function (i) { return S().get('defects', i); }).filter(Boolean);
      var scs = (row.schedule_ids || []).map(function (i) { return S().get('maintenance_schedules', i); }).filter(Boolean);
      var lines = defs.map(function (d) { return 'Repaired: ' + d.item_label; }).concat(scs.map(function (s) { return 'Service: ' + s.name; })).concat((row.other_items || []).map(function (t) { return 'Other: ' + t; }));
      var work = woNo(row) + ' — ' + lines.join('; ') + (row.notes ? ' — ' + row.notes : '');
      var invErr = null;
      var chain = Promise.all(jobs);
      if (svcTouch && newKind) chain = chain.then(function () { return resetSvcLastDone(row, newKind); });
      if (u) {
        var nu = Object.assign({}, u), uTouch = false;
        if (row.odometer != null && (u.odometer == null || row.odometer > u.odometer)) { nu.odometer = row.odometer; uTouch = true; }
        if (row.hours != null && (u.engine_hours == null || row.hours > u.engine_hours)) { nu.engine_hours = row.hours; uTouch = true; }
        if (uTouch) chain = chain.then(function () { return S().save('units', nu); });
      }
      if (log) {
        chain = chain.then(function () {
          var next = Object.assign({}, log, { odometer: row.odometer, hours: row.hours, work_done: work, shop: row.shop || null, date: when || log.date });
          if (!A()) return S().save('maintenance_logs', next, 'upsert');
          var old = log.file_paths || [];
          return fileInvoice(row, log.id, old).then(function (pdf) {
            next.file_paths = old.filter(function (p) { return !/\/invoice-(?:WO|FG)-/.test(p); }).concat([pdf]);
            return S().save('maintenance_logs', next, 'upsert');
          }).catch(function (e) { invErr = (e && e.message) || String(e); return S().save('maintenance_logs', next, 'upsert'); }).then(function () {
            var tot = total(row);
            return tot != null ? C.saveLogCost(log.id, tot) : null;
          });
        });
      }
      return chain.then(function () { return invErr ? Object.assign({}, row, { _invErr: invErr }) : row; });
    }
    C.forms.workorder = function (f) {
      if (!C.user || !C.S) return;
      svcPrep(f).then(function (okp) { if (!okp) return null; return save(f, f.dataset.id ? 'save' : 'start'); }).then(function (r) {
        if (!r) return;
        var done = r.row.status === 'completed';
        var after = done ? afterCompletedEdit(r) : Promise.resolve(r.row);
        return after.then(function (row) {
          C.flash(row._invErr ? 'warn' : 'ok', (f.dataset.id ? woNo(row) + ' saved.' : woNo(row) + ' started on ' + r.u.unit_number + '.') + (row._invErr ? ' The work order PDF could not be made (' + row._invErr + ').' : done && A() ? ' Work order PDF updated.' : '') + (C.online() ? '' : ' Saved on this device — it will upload when you have service.'));
          C.go('#/workorder/' + row.id);
        });
      }).catch(function (e) { C.flash('err', 'Could not save: ' + C.errText(e)); C.render(); });
    };
    C.acts['wo-complete'] = function (el) {
      var f = el.closest('form'); if (!f || !C.user) return;
      var r = read(f), n = r.defect_ids.length + r.schedule_ids.length + r.other_items.length + svcCount(f), when = C.dt(f.elements.completed_on.value);
      if (!when) { C.flash('err', 'Completed on date is required.'); return C.render(); }
      if (!n) { C.flash('err', 'Tick at least one item (or write an other line) before completing.'); return C.render(); }
      if (A() && r.rate == null && r.lines.some(function (l) { return l.hours; })) { C.flash('err', 'Type the shop labour rate (or clear the labour hours) before completing — the invoice needs it.'); return C.render(); }
      if (!window.confirm('Complete this work order? ' + r.defect_ids.length + ' defect(s) will be marked repaired and ' + (r.schedule_ids.length + svcCount(f)) + ' maintenance / service item(s) marked done.' + (A() ? ' A work order PDF is filed in the unit’s repairs & maintenance history.' : ''))) return;
      el.disabled = true;
      svcPrep(f).then(function (okp) { if (!okp) { el.disabled = false; return null; } return save(f, 'complete'); }).then(function (s) {
        if (!s) { el.disabled = false; return; }
        return complete(s.row, when).then(function (row) {
          C.flash(row._invErr ? 'warn' : 'ok', woNo(row) + ' completed.' + (row._invErr ? ' The work order PDF could not be made (' + row._invErr + ') — use “Save & update work order PDF” to try again.' : A() ? ' Work order PDF filed in ' + ((S().get('units', row.unit_id) || {}).unit_number || 'the unit') + '’s repairs & maintenance history.' : '') + (C.online() ? '' : ' Saved on this device — it will upload when you have service.'));
          C.go('#/workorder/' + row.id);
        });
      }).catch(function (e) { el.disabled = false; C.flash('err', 'Could not complete: ' + C.errText(e)); C.render(); });
    };
    // completing: defects repaired, schedules reset, ONE history entry with the cost
    function complete(w, when) {
      var u = S().get('units', w.unit_id), odo = w.odometer, hrsNow = w.hours, tot = total(w), me = C.user;
      var defs = (w.defect_ids || []).map(function (i) { return S().get('defects', i); }).filter(function (d) { return d && d.status === 'open'; });
      var scs = (w.schedule_ids || []).map(function (i) { return S().get('maintenance_schedules', i); }).filter(Boolean);
      var lines = defs.map(function (d) { return 'Repaired: ' + d.item_label; }).concat(scs.map(function (s) { return 'Service: ' + s.name; })).concat((w.other_items || []).map(function (t) { return 'Other: ' + t; }));
      var work = woNo(w) + ' — ' + lines.join('; ') + (w.notes ? ' — ' + w.notes : '');
      var logId = window.FleetSync.uuid(), invErr = null;
      var logRow = { id: logId, unit_id: u.id, schedule_id: scs.length === 1 ? scs[0].id : null, entry_type: 'maintenance', date: when, odometer: odo, hours: hrsNow, work_done: work, shop: w.shop || null, file_paths: w.file_paths || [], created_by: me.id, created_by_name: me.name };
      // office: make the Anarchy work order PDF and file it with the history entry (logs/<log id>/ in safety-files, office-only)
      var inv = A() ? fileInvoice(Object.assign({}, w, { status: 'completed', completed_on: when }), logId, []).catch(function (e) { invErr = (e && e.message) || String(e); return null; }) : Promise.resolve(null);
      return inv.then(function (pdf) {
        if (pdf) logRow.file_paths = logRow.file_paths.concat([pdf]);
        return S().save('maintenance_logs', logRow, C.isAdmin() ? 'upsert' : 'insert');
      }).then(function (log) {
        var jobs = A() && tot != null ? [C.saveLogCost(log.id, tot)] : [];
        defs.forEach(function (d) { jobs.push(S().save('defects', Object.assign({}, d, { status: 'repaired', repaired_at: when, repair_note: woNo(w) + (w.shop ? ' (' + w.shop + ')' : '') + (w.notes ? ': ' + w.notes : ''), repaired_by: me.id, log_id: log.id }), 'update')); });
        scs.forEach(function (s) {   // same rule as a maintenance entry: only move "last done" forward
          if (s.last_done_date && when < s.last_done_date) return;
          var ns = Object.assign({}, s, { last_done_date: when }); if (odo != null && (s.last_done_km == null || odo >= s.last_done_km)) ns.last_done_km = odo; if (hrsNow != null && (s.last_done_hours == null || hrsNow >= s.last_done_hours)) ns.last_done_hours = hrsNow;
          jobs.push(S().saveLocal('maintenance_schedules', ns));   // local only: the server resets the picked services itself (fleet_52 trigger)
        });
        var nu = Object.assign({}, u), uTouch = false;
        if (odo != null && (u.odometer == null || odo > u.odometer)) { nu.odometer = odo; uTouch = true; }   // the server moves it too
        if (hrsNow != null && (u.engine_hours == null || hrsNow > u.engine_hours)) { nu.engine_hours = hrsNow; uTouch = true; }
        if (uTouch) jobs.push(S().saveLocal('units', nu));
        jobs.push(S().save('work_orders', Object.assign({}, w, { status: 'completed', completed_on: when, log_id: log.id }), 'update'));
        return Promise.all(jobs).then(function (all) { var row = all[all.length - 1]; return invErr ? Object.assign({}, row, { _invErr: invErr }) : row; });
      });
    }
    C.acts['wo-cancel'] = function (el) {
      var f = el.closest('form'), w = f && f.dataset.id && S().get('work_orders', f.dataset.id); if (!w || !canEdit(w)) return;
      if (!window.confirm('Cancel this work order? Nothing on the unit is changed.')) return;
      S().save('work_orders', Object.assign({}, w, { status: 'cancelled' }), 'upsert').then(function () { C.flash('ok', woNo(w) + ' cancelled.'); C.go('#/workorders'); });
    };
    C.forms['wo-costs'] = function (f, d) {
      if (!A()) return;
      var w = S().get('work_orders', f.dataset.id); if (!w) return;
      var rate = C.num(d.shop_rate), lines = itemsOf(w).map(function (it, i) { var g = function (p) { var x = d[p + 'x' + i]; return x == null ? '' : String(x).trim(); }; return { key: it.key, label: it.label, part: g('lp_') || null, qty: C.num(g('lq_')), price: C.num(g('lu_')), hours: C.num(g('lh_')) }; }).concat(readPartLines(d));
      if (isInHouse(w.shop) && !lines.some(function (l) { return l.part || l.qty != null || l.price != null || l.hours != null; })) rate = null;
      if (rate == null && lines.some(function (l) { return l.hours; })) { C.flash('err', 'Type the shop labour rate (or clear the labour hours) — the invoice needs it.'); return C.render(); }
      var log = w.log_id && S().get('maintenance_logs', w.log_id), made = false;
      saveWoCost(w.id, lines, rate).then(function () {
        if (!log) return null;
        return C.saveLogCost(log.id, total(w)).then(function () {
          var old = log.file_paths || [];
          return fileInvoice(w, log.id, old).then(function (pdf) {   // the newest work order PDF replaces the older one on the entry
            made = true; return S().save('maintenance_logs', Object.assign({}, log, { file_paths: old.filter(function (p) { return !/\/invoice-(?:WO|FG)-/.test(p); }).concat([pdf]) }), 'upsert');
          });
        });
      }).then(function () {
        C.flash('ok', 'Costs saved for ' + woNo(w) + '.' + (made ? ' Work order PDF filed in the unit’s repairs & maintenance history.' : '') + (C.online() ? '' : ' Saved on this device — it will upload when you have service.')); C.render();
      }).catch(function (e) { C.flash('err', 'Could not save: ' + C.errText(e)); C.render(); });
    };
    C.acts['wo-photo-remove'] = function (el) { var f = document.getElementById('wo-form'), key = f && f.dataset.id || 'new'; if (PH[key]) { PH[key].splice(+el.dataset.n, 1); thumbs(); } };
    document.addEventListener('change', function (e) {
      var t = e.target; if (!t || !t.hasAttribute) return;
      if (t.hasAttribute('data-wo-done')) {
        var ih = t.value === 'inhouse', c1 = document.getElementById('wo-db-crew'), c2 = document.getElementById('wo-db-shop');
        if (c1) c1.hidden = !ih; if (c2) c2.hidden = ih;
        Array.prototype.forEach.call(document.querySelectorAll('#wo-db-seg .seg-opt'), function (l) { l.classList.toggle('on', l.querySelector('input').checked); });
        var bl = document.querySelector('#wo-doneby input[name=done_by_blank]'); if (bl) bl.remove();
        return;
      }
      if (t.hasAttribute('data-wo-unit')) { C.go('#/workorder/new' + (t.value ? '?unit=' + t.value : '')); return; }
      if (t.hasAttribute('data-wo-done-month')) {
        var hq = (C.parseHash && C.parseHash().q) || {};
        C.go(woListHref(hq, { month: t.value, n: '' }));
        return;
      }
      if (t.hasAttribute('data-wo-photo')) {
        var file = t.files[0], key = t.getAttribute('data-wo-photo'); t.value = ''; if (!file) return;
        C.compressImage(file).then(function (blob) { (PH[key] = PH[key] || []).push({ blob: blob, url: URL.createObjectURL(blob) }); C.setDirty(true); thumbs(); }).catch(function (er) { C.toast(er.message); });
      }
    });
    function live(e) { var f = e.target && e.target.form; if (f && (f.id === 'wo-form' || f.id === 'wo-cost-form')) calc(f); }
    document.addEventListener('input', live);
    document.addEventListener('change', live);
    C.acts['wo-add-part'] = function (el) {
      var box = el.closest('form').querySelector('#wo-part-lines'); if (!box) return;
      var n = Array.prototype.reduce.call(box.querySelectorAll('.wo-partline'), function (m, r) { return Math.max(m, +r.getAttribute('data-pn') + 1); }, 0);
      box.insertAdjacentHTML('beforeend', partRow(n, null)); var inp = box.querySelector('input[name="pp_' + n + '"]'); if (inp) inp.focus(); C.setDirty(true);
    };
    C.acts['wo-part-remove'] = function (el) {
      var row = el.closest('.wo-partline'), f = el.closest('form'); if (!row) return;
      Array.prototype.forEach.call(row.querySelectorAll('input'), function (i) { i.value = ''; });
      row.remove(); C.setDirty(true); if (f) calc(f);
    };
    C.acts['wo-done-more'] = function () {
      var hq = (C.parseHash && C.parseHash().q) || {};
      var n = Math.max(DONE_PAGE, parseInt(hq.n, 10) || DONE_PAGE) + DONE_PAGE;
      C.go(woListHref(hq, { n: String(n) }));
    };
    C.acts['wo-add-other'] = function () {
      var box = document.getElementById('wo-others'); if (!box) return;
      var n = Array.prototype.reduce.call(box.querySelectorAll('input[name^="ot_"]'), function (m, i) { return Math.max(m, +i.name.slice(3) + 1); }, 0);
      box.insertAdjacentHTML('beforeend', otherRow(n, '', null)); var inp = box.querySelector('input[name="ot_' + n + '"]'); if (inp) inp.focus();
    };

    function route(p, q) {
      var m;
      if (p === '/workorders') { listPage(q || {}); return true; }
      if (p === '/workorder/new') { newPage(q); return true; }
      if ((m = p.match(/^\/workorder\/([0-9a-fA-F-]{36})$/))) { viewPage(m[1], q); return true; }
      return false;
    }
    return { route: route, unitCard: unitCard, startButton: startButton, startHref: startHref, forLog: forLog, openHref: openHref };
  };
})();
