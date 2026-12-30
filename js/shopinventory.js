/* Fleet Manager — Shop inventory (SAMPLE, fleet_65).
   Admin-only list of parts and serviced items bought but not tied to a unit yet.
   Shop inventory never goes on a work order until it is actually used on a job.
   Dollar amounts live in shop_inventory_costs (admin-only). Drivers never see this page. */
(function () {
  'use strict';
  window.FleetShopInventory = function (C) {
    var esc = C.esc, PH = {}; // item key ('new' or id) -> receipts picked, not saved yet [{blob,url,type,name}]
    var GST = 0.05;
    function S() { return C.S; }
    function office() { return C.adminView && C.adminView(); }
    function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
    function money(n) { return n == null || n === '' ? '—' : Number(n).toLocaleString('en-CA', { style: 'currency', currency: 'CAD' }); }
    function statusLabel(s) { return s === 'used' ? 'Used' : s === 'returned' ? 'Returned' : 'In stock'; }
    function statusBadge(s) { return '<span class="badge ' + (s === 'used' ? 'b-ok' : s === 'returned' ? 'b-unknown' : 'b-window1') + '">' + statusLabel(s) + '</span>'; }
    function all() { return S().list('shop_inventory'); }
    function costOf(id) { var c = S().get('shop_inventory_costs', id); return c && !c.deleted ? c : null; }
    function woNo(w) { return w && w.wo_number != null ? 'WO-' + String(w.wo_number).padStart(4, '0') : 'Work order'; }
    function unitNo(id) { var u = id && S().get('units', id); return u ? u.unit_number : ''; }
    function hay(row) {
      return [row.item, row.part_number, row.serial, row.supplier, row.invoice_number, row.location, row.notes, statusLabel(row.status)].join(' ').toLowerCase();
    }
    function lineAmt(qty, price) { return r2((Number(qty) || 0) * (Number(price) || 0)); }
    function sums(lines, rate) {
      var parts = 0, hours = 0;
      (lines || []).forEach(function (l) { parts += (Number(l.qty) || 0) * (Number(l.price) || 0); hours += Number(l.hours) || 0; });
      parts = r2(parts); var labour = r2(hours * (Number(rate) || 0)), sub = r2(parts + labour), g = r2(sub * GST);
      return { parts: parts, labour: labour, gst: g, total: r2(sub + g) };
    }
    function nextPartKey(lines) {
      var m = -1;
      (lines || []).forEach(function (l) { var x = /^p:(\d+)$/.exec(String(l && l.key || '')); if (x) m = Math.max(m, +x[1]); });
      return 'p:' + (m + 1);
    }
    function partText(row) {
      return [row.item, row.part_number ? '(' + row.part_number + ')' : '', row.serial ? 's/n ' + row.serial : ''].filter(Boolean).join(' ');
    }
    function fileBtn(p, n) {
      var pdf = /\.pdf$/i.test(p);
      return pdf
        ? '<a class="btn sm sec" data-file-link="' + esc(p) + '">📄 Receipt' + (n ? ' ' + n : '') + '</a>'
        : C.photoTag(p);
    }
    function receiptBlock(key, paths) {
      return '<div class="wo-photos"><label class="btn sm sec photo-btn">📷 Add receipt<input type="file" accept="image/*,application/pdf" data-inv-file="' + key + '" hidden></label>' +
        '<span class="thumbs" id="inv-thumbs">' + (paths || []).map(function (p) { return fileBtn(p); }).join(' ') + '</span>' +
        '<span class="thumbs" id="inv-new-thumbs"></span></div>';
    }
    function thumbs() {
      var el = document.getElementById('inv-new-thumbs'); if (!el) return;
      var f = document.getElementById('inv-form'), key = f && f.dataset.id || 'new';
      el.innerHTML = (PH[key] || []).map(function (p, n) {
        return p.type === 'application/pdf'
          ? '<span class="thumb-wrap"><span class="muted">PDF ' + esc(p.name || (n + 1)) + '</span><button type="button" class="thumb-x" data-act="inv-file-remove" data-n="' + n + '">✕</button></span>'
          : '<span class="thumb-wrap"><img class="thumb" src="' + p.url + '" alt="new receipt ' + (n + 1) + '"><button type="button" class="thumb-x" data-act="inv-file-remove" data-n="' + n + '">✕</button></span>';
      }).join('');
    }
    function upload(key, id, existing) {
      var paths = (existing || []).slice(), n = paths.length;
      return (PH[key] || []).reduce(function (p, fl) {
        return p.then(function () {
          n++;
          var ext = fl.type === 'application/pdf' ? 'pdf' : 'jpg';
          var path = 'inventory/' + id + '/receipt-' + n + '.' + ext;
          paths.push(path);
          return S().putFile(path, fl.blob);
        });
      }, Promise.resolve()).then(function () { return paths; });
    }
    function costTotal(qty, unit, gst, extra) {
      return r2(lineAmt(qty, unit) + (Number(gst) || 0) + (Number(extra) || 0));
    }

    function listPage(q) {
      if (!office()) return C.denied();
      q = q || {};
      var st = q.status === 'used' || q.status === 'returned' || q.status === 'in_stock' ? q.status : '';
      var term = String(q.q || '').trim().toLowerCase();
      var list = all().filter(function (r) {
        if (st && r.status !== st) return false;
        if (term && hay(r).indexOf(term) < 0) return false;
        return true;
      }).sort(function (a, b) { return String(b.purchase_date || b.created_at || '').localeCompare(String(a.purchase_date || a.created_at || '')) || String(a.item).localeCompare(String(b.item)); });
      var rows = list.map(function (r) {
        var c = costOf(r.id);
        return '<tr data-inv="' + r.id + '"><td><a href="#/shop-inventory/' + r.id + '"><b>' + esc(r.item) + '</b></a>' +
          (r.serial ? '<div class="muted">s/n ' + esc(r.serial) + '</div>' : '') +
          (r.part_number ? '<div class="muted">' + esc(r.part_number) + '</div>' : '') + '</td>' +
          '<td class="hide-sm">' + esc(r.supplier || '—') + (r.invoice_number ? '<div class="muted">' + esc(r.invoice_number) + '</div>' : '') + '</td>' +
          '<td>' + statusBadge(r.status) + '</td>' +
          '<td>' + money(c && c.total) + '</td>' +
          '<td class="hide-sm">' + esc(r.purchase_date || '—') + '</td></tr>';
      }).join('');
      C.layout('Shop inventory',
        '<div class="page-head"><div><div class="eyebrow">Maintenance · ' + esc(C.DB.settings.company_name) + '</div><h1>Shop inventory</h1></div>' +
        '<div class="actions"><a class="btn" href="#/shop-inventory/new" id="inv-add">+ Add item</a></div></div>' +
        '<p class="muted">Parts and serviced items bought for the shop that are not on a unit yet. Nothing goes on a work order until it is used on a job. Office only.</p>' +
        '<form data-form="inv-filter" class="filters card">' +
        C.field('Search', 'q', q.q || '', { placeholder: 'Item, serial, supplier, invoice…' }) +
        C.select('Status', 'status', [['', 'All'], ['in_stock', 'In stock'], ['used', 'Used'], ['returned', 'Returned']], st) +
        '<button class="sm">Filter</button></form>' +
        '<div class="card table-wrap" id="inv-list">' + (list.length
          ? '<table><thead><tr><th>Item</th><th class="hide-sm">Supplier</th><th>Status</th><th>Total</th><th class="hide-sm">Bought</th></tr></thead><tbody>' + rows + '</tbody></table>'
          : '<p class="muted" style="margin:0">No items' + (st || term ? ' match that filter' : ' in shop inventory yet') + '.</p>') + '</div>');
    }

    function formPage(id) {
      if (!office()) return C.denied();
      var row = id ? S().get('shop_inventory', id) : null;
      if (id && !row) return C.go('#/shop-inventory');
      var c = row ? costOf(row.id) || {} : {};
      var key = row ? row.id : 'new';
      if (!PH[key]) PH[key] = [];
      C.layout(row ? 'Edit inventory item' : 'Add inventory item',
        '<div class="page-head"><div><div class="eyebrow">Shop inventory</div><h1>' + (row ? 'Edit item' : 'Add item') + '</h1></div></div>' +
        '<form data-form="shop-inventory" id="inv-form" class="card" data-id="' + (row ? row.id : '') + '">' +
        '<div class="grid">' +
        C.field('Item *', 'item', row ? row.item : '', { required: true, placeholder: 'e.g. Fort Vale 3" FNPT PSV' }) +
        C.field('Part number', 'part_number', row ? row.part_number : '') +
        C.field('Serial', 'serial', row ? row.serial : '') +
        C.field('Qty', 'qty', row && row.qty != null ? row.qty : 1, { type: 'number', extra: 'step="any" min="0.01" inputmode="decimal"' }) +
        C.field('Supplier', 'supplier', row ? row.supplier : '') +
        C.field('Invoice #', 'invoice_number', row ? row.invoice_number : '') +
        C.field('Purchase date', 'purchase_date', row ? row.purchase_date : C.today(), { type: 'date' }) +
        C.select('Status', 'status', [['in_stock', 'In stock'], ['used', 'Used'], ['returned', 'Returned']], row ? row.status : 'in_stock') +
        '</div>' +
        C.field('Location', 'location', row ? row.location : '', { placeholder: 'e.g. Shop shelf', hint: 'no prices' }) +
        C.field('Notes', 'notes', row ? row.notes : '', { type: 'textarea', hint: 'no prices' }) +
        '<h2>Cost <span class="muted">(office only)</span></h2><div class="grid">' +
        C.field('Unit cost $', 'unit_cost', c.unit_cost != null ? c.unit_cost : '', { type: 'number', extra: 'step="0.01" min="0" inputmode="decimal"' }) +
        C.field('GST $', 'gst', c.gst != null ? c.gst : '', { type: 'number', extra: 'step="0.01" min="0" inputmode="decimal"' }) +
        C.field('Extra fees $', 'extra_fees', c.extra_fees != null ? c.extra_fees : '', { type: 'number', extra: 'step="0.01" min="0" inputmode="decimal"' }) +
        C.field('Total $', 'total', c.total != null ? c.total : '', { type: 'number', extra: 'step="0.01" min="0" inputmode="decimal" id="inv-total"' }) +
        '</div>' +
        '<h2>Receipt</h2>' + receiptBlock(key, row ? row.file_paths : []) +
        '<div class="actions"><button id="inv-save">Save</button><a class="btn sec" href="' + (row ? '#/shop-inventory/' + row.id : '#/shop-inventory') + '">Cancel</a></div></form>');
      thumbs();
    }

    function detailPage(id) {
      if (!office()) return C.denied();
      var row = S().get('shop_inventory', id); if (!row) return C.go('#/shop-inventory');
      var c = costOf(id) || {};
      var wo = row.used_on_work_order_id ? S().get('work_orders', row.used_on_work_order_id) : null;
      var files = row.file_paths || [];
      C.layout(row.item, '<div class="page-head"><div><div class="eyebrow">Shop inventory</div><h1>' + esc(row.item) + ' ' + statusBadge(row.status) + '</h1></div>' +
        '<div class="actions"><a class="btn sec" href="#/shop-inventory/' + row.id + '/edit" id="inv-edit">Edit</a>' +
        (row.status === 'in_stock' ? '<a class="btn" href="#/shop-inventory/' + row.id + '/use" id="inv-use">Use on work order</a>' : '') +
        '</div></div>' +
        '<div class="card"><dl class="kv">' +
        '<dt>Part number</dt><dd>' + esc(row.part_number || '—') + '</dd>' +
        '<dt>Serial</dt><dd>' + esc(row.serial || '—') + '</dd>' +
        '<dt>Qty</dt><dd>' + esc(row.qty != null ? row.qty : '—') + '</dd>' +
        '<dt>Supplier</dt><dd>' + esc(row.supplier || '—') + '</dd>' +
        '<dt>Invoice</dt><dd>' + esc(row.invoice_number || '—') + '</dd>' +
        '<dt>Bought</dt><dd>' + esc(row.purchase_date || '—') + '</dd>' +
        '<dt>Location</dt><dd>' + esc(row.location || '—') + '</dd>' +
        '<dt>Notes</dt><dd>' + esc(row.notes || '—') + '</dd>' +
        '<dt>Unit cost</dt><dd>' + money(c.unit_cost) + '</dd>' +
        '<dt>GST</dt><dd>' + money(c.gst) + '</dd>' +
        '<dt>Extra fees</dt><dd>' + money(c.extra_fees) + '</dd>' +
        '<dt>Total</dt><dd><b>' + money(c.total) + '</b></dd>' +
        (wo ? '<dt>Used on</dt><dd><a href="#/workorder/' + wo.id + '">' + esc(woNo(wo)) + '</a>' + (unitNo(wo.unit_id) ? ' · ' + esc(unitNo(wo.unit_id)) : '') + '</dd>' : '') +
        '</dl></div>' +
        '<h2>Receipt</h2><div class="card" id="inv-receipt">' + (files.length
          ? '<div class="rp-i-photos">' + files.map(function (p, n) { return fileBtn(p, files.length > 1 ? n + 1 : 0); }).join(' ') + '</div>'
          : '<p class="muted" style="margin:0">No receipt on file.</p>') + '</div>' +
        '<div class="actions"><a class="btn sec" href="#/shop-inventory">All shop inventory</a></div>');
    }

    function usePage(id) {
      if (!office()) return C.denied();
      var row = S().get('shop_inventory', id); if (!row) return C.go('#/shop-inventory');
      if (row.status !== 'in_stock') { C.flash('warn', 'That item is not in stock.'); return C.go('#/shop-inventory/' + id); }
      var c = costOf(id) || {};
      var wos = S().list('work_orders').filter(function (w) { return w.status !== 'cancelled'; }).sort(function (a, b) { return (b.wo_number || 0) - (a.wo_number || 0); });
      var opts = '<option value="">— choose a work order —</option>' + wos.map(function (w) {
        return '<option value="' + w.id + '">' + esc(woNo(w) + ' · ' + (unitNo(w.unit_id) || 'unit') + ' · ' + (w.status === 'open' ? 'Open' : 'Completed')) + '</option>';
      }).join('');
      C.layout('Use on work order',
        '<div class="page-head"><div><div class="eyebrow">Shop inventory</div><h1>Use on work order</h1></div></div>' +
        '<div class="card"><p style="margin-top:0"><b>' + esc(row.item) + '</b>' + (row.serial ? ' · s/n ' + esc(row.serial) : '') +
        '<br><span class="muted">Qty ' + esc(row.qty) + ' · ' + money(c.unit_cost) + ' each · line ' + money(lineAmt(row.qty, c.unit_cost)) + '</span></p>' +
        '<p class="muted">This adds the part, qty and price to that work order’s office-only cost lines and marks the item used.</p>' +
        '<form data-form="inv-use" id="inv-use-form" data-id="' + row.id + '">' +
        '<label>Work order *<select name="work_order_id" id="inv-wo" required>' + opts + '</select></label>' +
        '<div class="actions"><button id="inv-use-save">Use on this work order</button><a class="btn sec" href="#/shop-inventory/' + row.id + '">Cancel</a></div></form></div>');
    }

    function saveCost(id, unit, gst, extra, total) {
      var cur = S().get('shop_inventory_costs', id);
      if (unit == null && gst == null && extra == null && total == null) {
        return cur && !cur.deleted ? S().remove('shop_inventory_costs', id) : Promise.resolve();
      }
      return S().save('shop_inventory_costs', Object.assign({}, cur || {}, {
        id: id, unit_cost: unit, gst: gst, extra_fees: extra, total: total, deleted: false
      }), 'upsert');
    }

    C.forms['inv-filter'] = function (f, d) {
      var qs = [];
      if (d.q) qs.push('q=' + encodeURIComponent(d.q));
      if (d.status) qs.push('status=' + encodeURIComponent(d.status));
      C.go('#/shop-inventory' + (qs.length ? '?' + qs.join('&') : ''));
    };
    C.forms['shop-inventory'] = function (f, d) {
      if (!office()) return;
      var item = C.str(d.item); if (!item) { C.flash('err', 'Item is required.'); return C.render(); }
      var qty = C.num(d.qty); if (qty == null || qty <= 0) qty = 1;
      var unit = C.num(d.unit_cost), gst = C.num(d.gst), extra = C.num(d.extra_fees), total = C.num(d.total);
      if (gst == null && unit != null) gst = r2(lineAmt(qty, unit) * GST);
      if (total == null && (unit != null || gst != null || extra != null)) total = costTotal(qty, unit, gst, extra);
      var id = f.dataset.id || window.FleetSync.uuid(), key = f.dataset.id || 'new';
      var old = f.dataset.id ? S().get('shop_inventory', f.dataset.id) : null;
      upload(key, id, old ? old.file_paths : []).then(function (paths) {
        var row = Object.assign({}, old || {}, {
          id: id, item: item, part_number: C.str(d.part_number), serial: C.str(d.serial), qty: qty,
          supplier: C.str(d.supplier), invoice_number: C.str(d.invoice_number), purchase_date: C.dt(d.purchase_date),
          location: C.str(d.location), notes: C.str(d.notes),
          status: ['in_stock', 'used', 'returned'].indexOf(d.status) >= 0 ? d.status : 'in_stock',
          used_on_work_order_id: old ? old.used_on_work_order_id : null,
          file_paths: paths, created_by: (old && old.created_by) || (C.user && C.user.id), deleted: false
        });
        return S().save('shop_inventory', row, old ? 'update' : 'insert').then(function () { return saveCost(id, unit, gst, extra, total); }).then(function () { return row; });
      }).then(function (row) {
        delete PH[key];
        C.flash('ok', 'Saved ' + row.item + '.' + (C.online() ? '' : ' Saved on this device — it will upload when you have service.'));
        C.go('#/shop-inventory/' + row.id);
      }).catch(function (e) { C.flash('err', 'Could not save: ' + C.errText(e)); C.render(); });
    };
    C.forms['inv-use'] = function (f, d) {
      if (!office()) return;
      var row = S().get('shop_inventory', f.dataset.id); if (!row) return C.go('#/shop-inventory');
      if (row.status !== 'in_stock') { C.flash('err', 'That item is not in stock.'); return C.go('#/shop-inventory/' + row.id); }
      var wo = d.work_order_id && S().get('work_orders', d.work_order_id);
      if (!wo || wo.status === 'cancelled') { C.flash('err', 'Choose a work order.'); return C.render(); }
      var c = costOf(row.id) || {};
      var cur = S().get('work_order_costs', wo.id);
      var lines = ((cur && cur.lines) || []).slice();
      var part = partText(row);
      lines.push({ key: nextPartKey(lines), label: part, part: part, qty: Number(row.qty) || 1, price: c.unit_cost != null ? Number(c.unit_cost) : null, hours: null });
      var rate = cur && cur.shop_rate != null ? Number(cur.shop_rate) : null;
      var t = sums(lines, rate);
      S().save('work_order_costs', Object.assign({}, cur || {}, {
        id: wo.id, parts_cost: t.parts, labour_cost: t.labour, shop_rate: rate, gst_rate: GST, lines: lines, deleted: false
      }), 'upsert').then(function () {
        return S().save('shop_inventory', Object.assign({}, row, { status: 'used', used_on_work_order_id: wo.id }), 'update');
      }).then(function () {
        C.flash('ok', row.item + ' used on ' + woNo(wo) + '. The cost line is on that work order.');
        C.go('#/shop-inventory/' + row.id);
      }).catch(function (e) { C.flash('err', 'Could not use that item: ' + C.errText(e)); C.render(); });
    };
    C.acts['inv-file-remove'] = function (el) {
      var f = document.getElementById('inv-form'), key = f && f.dataset.id || 'new';
      if (PH[key]) { PH[key].splice(+el.dataset.n, 1); thumbs(); }
    };
    document.addEventListener('change', function (e) {
      var t = e.target; if (!t || !t.hasAttribute || !t.hasAttribute('data-inv-file')) return;
      var file = t.files[0], key = t.getAttribute('data-inv-file'); t.value = ''; if (!file) return;
      var done = function (blob, type) {
        (PH[key] = PH[key] || []).push({ blob: blob, url: URL.createObjectURL(blob), type: type, name: file.name });
        C.setDirty(true); thumbs();
      };
      if (file.type === 'application/pdf') return done(file, 'application/pdf');
      C.compressImage(file).then(function (blob) { done(blob, 'image/jpeg'); }).catch(function (er) { C.toast(er.message); });
    });
    document.addEventListener('input', function (e) {
      var f = e.target && e.target.form; if (!f || f.id !== 'inv-form') return;
      var qty = C.num(f.elements.qty && f.elements.qty.value) || 1;
      var unit = C.num(f.elements.unit_cost && f.elements.unit_cost.value);
      var gstEl = f.elements.gst, extra = C.num(f.elements.extra_fees && f.elements.extra_fees.value);
      if (gstEl && !gstEl.dataset.touched && unit != null) gstEl.value = String(r2(lineAmt(qty, unit) * GST));
      var gst = C.num(gstEl && gstEl.value);
      if (f.elements.total && (unit != null || gst != null || extra != null)) f.elements.total.value = String(costTotal(qty, unit, gst, extra));
    });
    document.addEventListener('change', function (e) {
      if (e.target && e.target.name === 'gst') e.target.dataset.touched = '1';
    });

    function route(p) {
      var m, U = '([0-9a-fA-F-]{36})';
      if (p === '/shop-inventory') { listPage(C.parseHash().q); return true; }
      if (p === '/shop-inventory/new') { formPage(null); return true; }
      if ((m = p.match(new RegExp('^/shop-inventory/' + U + '/edit$')))) { formPage(m[1]); return true; }
      if ((m = p.match(new RegExp('^/shop-inventory/' + U + '/use$')))) { usePage(m[1]); return true; }
      if ((m = p.match(new RegExp('^/shop-inventory/' + U + '$')))) { detailPage(m[1]); return true; }
      return false;
    }
    return { route: route };
  };
})();
