/* Fleet Manager — document upload slots + reminders (sample).
   1) Admin-only "Documents" card on each unit page: registration, CVIP and insurance, each a photo or PDF with a badge
      (Missing / On file / Expiring soon / Expired). Saves the SAME binder_docs rows and storage paths the binder uses
      (binder/<unit id>/<item>-<stamp>-<n>.<ext>), so nothing new is stored and the binder shows the same files.
   2) Admin page #/doc-slots: units missing a document or expiring within 30 days, plus who still owes wallet-card signatures.
   3) Driver banner on Home listing the driver's OWN unsigned wallet cards, each linking to the existing sign page.
   Only adds things. Never writes or fills in a signature: drivers still sign on the existing wallet card page. */
(function () {
  'use strict';
  var SLOTS = [
    { key: 'registration', title: 'Registration', auto: 'registration_expiry' },
    { key: 'cvip', title: 'CVIP inspection', auto: 'cvip_expiry' },
    { key: 'insurance', title: 'Insurance', auto: 'insurance_expiry' }
  ];
  var SOON_DAYS = 30;
  var ST = { missing: 'Missing', ok: 'On file', soon: 'Expiring soon', expired: 'Expired', na: 'Not needed' };
  var PILL = { missing: 'p-red', ok: 'p-green', soon: 'p-amber', expired: 'p-red', na: 'p-grey' };

  window.FleetDocSlots = function (C, BD) {
    var esc = C.esc, icon = C.icon;
    function S() { return C.S; }
    function A() { return C.adminView ? C.adminView() : C.isAdmin(); }
    var DRAFTS = {};   // 'unitId:key' -> [{blob,type,name,url}] picked but not saved yet

    function rowOf(u, key) {
      return S().get('binder_docs', BD.rowId(u.id, key)) || S().list('binder_docs').filter(function (r) { return r.unit_id === u.id && r.item_key === key; })[0] || null;
    }
    function maxDate(a, b) { return !a ? b : !b ? a : a > b ? a : b; }
    // missing = no photo/PDF on file; expired / expiring use the later of the binder date and the unit's own date (what the dashboard reminders use)
    function slotStatus(u, slot) {
      var row = rowOf(u, slot.key), files = row && !row.deleted ? (row.file_paths || []) : [];
      var out = { slot: slot, row: row, files: files, exp: maxDate(row && row.expires_on, u[slot.auto]), days: null, st: 'ok' };
      if (row && row.na) { out.st = 'na'; return out; }
      if (out.exp) out.days = C.daysBetween(C.today(), out.exp);
      if (out.days != null && out.days < 0) out.st = 'expired';
      else if (!files.length) out.st = 'missing';
      else if (out.days != null && out.days <= SOON_DAYS) out.st = 'soon';
      return out;
    }
    // Light-duty units (units.type = 'light') do not need a CVIP, so that slot is not shown or chased for them. Registration and insurance still apply.
    function applies(u, slot) { return !(u.type === 'light' && slot.key === 'cvip'); }
    function unitSlots(u) { return SLOTS.filter(function (s) { return applies(u, s); }).map(function (s) { return slotStatus(u, s); }); }
    function liveUnits() {
      var rank = { truck: 0, light: 1, trailer: 2 };
      return C.DB.units.filter(function (u) { return u.status !== 'sold'; }).sort(function (a, b) {
        var ra = rank[a.type] == null ? 9 : rank[a.type], rb = rank[b.type] == null ? 9 : rank[b.type];
        return ra !== rb ? ra - rb : String(a.unit_number).localeCompare(String(b.unit_number), 'en', { numeric: true });
      });
    }
    function bad(s) { return s.st === 'missing' || s.st === 'expired' || s.st === 'soon'; }
    function pill(st) { return '<span class="pill ' + PILL[st] + '" data-st="' + st + '">' + ST[st] + '</span>'; }
    function when(s) {
      if (!s.exp) return s.st === 'na' ? '' : 'no expiry date';
      var d = s.days;
      return (d < 0 ? 'expired ' : 'expires ') + s.exp + ' · ' + (d < 0 ? Math.abs(d) + ' day' + (Math.abs(d) === 1 ? '' : 's') + ' ago' : d === 0 ? 'today' : 'in ' + d + ' day' + (d === 1 ? '' : 's'));
    }
    function fileBtns(paths) {
      return (paths || []).map(function (p, n) {
        return /\.pdf$/i.test(p) ? '<a class="btn sm sec file-btn" data-file-link="' + esc(p) + '">' + icon('fileText') + ' Open PDF' + (paths.length > 1 ? ' ' + (n + 1) : '') + '</a>'
          : '<span class="file-photo">' + C.photoTag(p, 'thumb') + '</span>';
      }).join(' ');
    }
    function thumbs(k) {
      return (DRAFTS[k] || []).map(function (f, n) {
        return '<span class="thumb-wrap">' + (f.type === 'application/pdf' ? '<span class="pdf-chip">📄 ' + esc(f.name || 'PDF') + '</span>' : '<img class="thumb" src="' + f.url + '" alt="">') +
          '<button type="button" class="thumb-x" data-act="ds-file-remove" data-k="' + esc(k) + '" data-n="' + n + '">✕</button></span>';
      }).join('');
    }

    // ---------- 1. admin card on a unit page ----------
    function unitCard(u) {
      if (!A()) return '';
      var rows = unitSlots(u);
      return '<h2>Documents</h2><div class="card ds-card" id="doc-slots"><p class="muted" style="margin-top:0">Photo or PDF for each paper. These are the same files as the unit’s binder.</p>' +
        rows.map(function (s) {
          var k = u.id + ':' + s.slot.key, row = s.row || {};
          return '<div class="ds-slot" data-slot="' + s.slot.key + '" data-st="' + s.st + '"><div class="ds-head"><b>' + esc(s.slot.title) + '</b> ' + pill(s.st) + '<span class="muted ds-when">' + esc(when(s)) + '</span></div>' +
            (s.files.length ? '<div class="ds-files">' + fileBtns(s.files) + '</div>' : '<div class="muted ds-none">No photo or PDF on file yet.</div>') +
            (s.st === 'na' ? '' : '<form data-form="ds-save" data-unit="' + u.id + '" data-key="' + s.slot.key + '" class="ds-form">' +
              '<label class="btn sm sec photo-btn">' + icon('camera') + ' ' + (s.files.length ? 'Add another' : 'Add photo / PDF') + '<input type="file" accept="application/pdf,image/*" data-ds-file="' + esc(k) + '" hidden></label>' +
              '<span class="thumbs" data-ds-thumbs="' + esc(k) + '">' + thumbs(k) + '</span>' +
              '<label class="ds-exp">Expires <input type="date" name="expires_on" value="' + esc(s.exp || '') + '"></label><button class="sm ds-save">Save</button></form>') +
            '</div>';
        }).join('') + '</div>';
    }
    document.addEventListener('change', function (e) {
      var t = e.target; if (!t.hasAttribute || !t.hasAttribute('data-ds-file')) return;
      var k = t.getAttribute('data-ds-file'), file = t.files[0]; t.value = ''; if (!file) return;
      var el = document.querySelector('[data-ds-thumbs="' + k + '"]');
      var push = function (blob, type) { (DRAFTS[k] = DRAFTS[k] || []).push({ blob: blob, type: type, name: file.name, url: URL.createObjectURL(blob) }); C.setDirty(true); if (el) el.innerHTML = thumbs(k); };
      if (file.type === 'application/pdf') { if (file.size > 10485760) return C.toast('That PDF is over 10 MB. Please use a smaller file.'); return push(file, 'application/pdf'); }
      if (!/^image\//.test(file.type)) return C.toast('Please choose a photo or a PDF.');
      C.compressImage(file).then(function (b) { push(b, 'image/jpeg'); }).catch(function (er) { C.toast(er.message); });
    });
    C.acts['ds-file-remove'] = function (el) {
      var k = el.dataset.k; (DRAFTS[k] || []).splice(+el.dataset.n, 1);
      var box = document.querySelector('[data-ds-thumbs="' + k + '"]'); if (box) box.innerHTML = thumbs(k);
    };
    C.forms['ds-save'] = function (f, d) {
      if (!A()) return;
      var u = S().get('units', f.getAttribute('data-unit')), key = f.getAttribute('data-key'), slot = SLOTS.filter(function (s) { return s.key === key; })[0];
      if (!u || !slot) return;
      var k = u.id + ':' + key, files = DRAFTS[k] || [], exp = C.dt(d.expires_on), old = rowOf(u, key) || {};
      if (!files.length && (exp || null) === (maxDate(old.expires_on, u[slot.auto]) || null)) return C.toast('Add a photo or PDF, or change the expiry date, then Save.');
      var paths = [];
      files.reduce(function (p, file, n) {
        return p.then(function () { var path = 'binder/' + u.id + '/' + key + '-' + Date.now().toString(36) + '-' + (n + 1) + '.' + (file.type === 'application/pdf' ? 'pdf' : 'jpg'); paths.push(path); return S().putFile(path, file.blob); });
      }, Promise.resolve()).then(function () {
        var row = Object.assign({}, old, { id: old.id || BD.rowId(u.id, key), unit_id: u.id, item_key: key, file_paths: (old.file_paths || []).concat(paths), expires_on: exp, deleted: false });
        if (!old.id) row.created_by = C.user.id;
        return S().save('binder_docs', row);
      }).then(function () {
        // same rule the binder uses: a newer expiry also updates the unit record, which feeds the existing dashboard reminders
        if (exp && (!u[slot.auto] || exp > u[slot.auto])) return S().save('units', Object.assign({}, u, { [slot.auto]: exp }));
      }).then(function () { delete DRAFTS[k]; C.setDirty(false); C.clearDraft(location.hash); C.flash('ok', slot.title + ' saved for ' + u.unit_number + '.'); C.render(); })
        .catch(function (er) { C.toast(C.errText ? C.errText(er) : (er && er.message) || 'Could not save.'); });
    };

    // ---------- 2. admin reminder list ----------
    function docGaps() {
      return liveUnits().map(function (u) { return { u: u, rows: unitSlots(u) }; }).filter(function (x) { return x.rows.some(bad); });
    }
    function owed() {   // wallet cards still waiting on the driver's own signature, grouped by worker
      var by = {};
      S().list('wallet_cards').filter(function (c) { return c.status !== 'fully_signed'; }).forEach(function (c) { (by[c.worker_id] = by[c.worker_id] || []).push(c); });
      return Object.keys(by).map(function (id) { return { id: id, name: C.driverName(id) || 'Unknown worker', cards: by[id] }; })
        .sort(function (a, b) { return b.cards.length - a.cards.length || a.name.localeCompare(b.name); });
    }
    function counts() {
      var g = docGaps(), o = owed(), n = { units: g.length, missing: 0, expired: 0, soon: 0, cards: 0, people: o.length };
      g.forEach(function (x) { x.rows.forEach(function (s) { if (bad(s)) n[s.st]++; }); });
      o.forEach(function (w) { n.cards += w.cards.length; });
      return n;
    }
    function tile() {
      if (!A()) return null;
      var n = counts(), total = n.missing + n.expired + n.soon + n.cards;
      return { id: 'tile-doc-slots', ic: 'fileText', cls: n.expired || n.missing || n.cards ? 's-window1' : n.soon ? 's-window2' : 's-ok', val: total, title: 'Documents & signatures to chase',
        sub: total ? [n.missing + ' missing', n.expired + ' expired', n.soon + ' expiring ≤ 30 days', n.cards + ' signature' + (n.cards === 1 ? '' : 's') + ' owed (' + n.people + ' ' + (n.people === 1 ? 'person' : 'people') + ')'].join(' · ') : 'Every unit paper is on file and every card is signed', href: '#/doc-slots' };
    }
    function page() {
      if (!A()) return C.denied();
      var g = docGaps(), o = owed(), n = counts();
      var cell = function (s) {
        return '<td data-slot="' + s.slot.key + '" data-st="' + s.st + '">' + pill(s.st) + '<div class="muted ds-when">' + esc(s.st === 'ok' && !s.exp ? '' : when(s)) + '</div></td>';
      };
      C.layout('Documents & signatures',
        '<div class="page-head"><div><div class="eyebrow">Admin · reminders</div><h1>Documents &amp; signatures to chase</h1></div></div>' +
        '<p class="muted">Units missing a registration, CVIP or insurance photo/PDF, or expiring within ' + SOON_DAYS + ' days, and drivers who still owe a wallet-card signature. Open a unit to upload.</p>' +
        '<div class="card table-wrap" id="ds-docs"><div class="card-h"><b>Unit documents</b><span class="muted">' + n.units + ' unit' + (n.units === 1 ? '' : 's') + ' · ' + n.missing + ' missing · ' + n.expired + ' expired · ' + n.soon + ' expiring soon</span></div>' +
        (g.length ? '<table class="tbl"><thead><tr><th>Unit</th>' + SLOTS.map(function (s) { return '<th>' + esc(s.title) + '</th>'; }).join('') + '</tr></thead><tbody>' +
          g.map(function (x) {
            return '<tr data-unit="' + x.u.id + '"><td><a href="#/unit/' + x.u.id + '"><b>' + esc(x.u.unit_number) + '</b></a><div class="muted">' + esc(({ truck: 'Truck', light: 'Light duty', trailer: 'Trailer' })[x.u.type] || x.u.type) + '</div></td>' + SLOTS.map(function (sl) { var r = x.rows.filter(function (s) { return s.slot.key === sl.key; })[0]; return r ? cell(r) : '<td data-slot="' + sl.key + '" data-st="na"><span class="muted">Not needed</span></td>'; }).join('') + '</tr>';
          }).join('') + '</tbody></table>' : '<p class="muted">Every unit’s registration, CVIP and insurance is on file and not expiring soon. 🎉</p>') + '</div>' +
        '<div class="card table-wrap" id="ds-sigs"><div class="card-h"><b>Signatures still owed</b><span class="muted">' + n.cards + ' card' + (n.cards === 1 ? '' : 's') + ' · ' + n.people + ' ' + (n.people === 1 ? 'person' : 'people') + '</span></div>' +
        (o.length ? '<table class="tbl"><thead><tr><th>Worker</th><th>Cards owed</th><th class="hide-sm">Which cards</th></tr></thead><tbody>' + o.map(function (w) {
          return '<tr data-worker="' + w.id + '"><td><b>' + esc(w.name) + '</b></td><td><span class="pill p-red">' + w.cards.length + '</span></td><td class="hide-sm muted">' +
            esc(w.cards.slice(0, 4).map(function (c) { return c.title; }).join(', ') + (w.cards.length > 4 ? ' + ' + (w.cards.length - 4) + ' more' : '')) + '</td></tr>';
        }).join('') + '</tbody></table><p class="muted" style="padding:0 1rem">Only the driver can sign their own card, on their own phone. <a href="#/wallet-cards/admin?status=awaiting_driver">See every unsigned card →</a></p>' : '<p class="muted">Every wallet card is fully signed. 🎉</p>') + '</div>');
    }
    function route(p) { if (p === '/doc-slots') { page(); return true; } return false; }

    // ---------- 3. driver banner (own cards only, links to the existing sign page) ----------
    function signBanner() {
      if (A() || !C.user) return '';
      var cards = S().list('wallet_cards').filter(function (c) { return c.worker_id === C.user.id && c.status !== 'fully_signed'; });
      if (!cards.length) return '';
      var first = cards[0], n = cards.length;
      return '<div class="flash warn ds-sign-banner" id="sign-banner" role="alert"><b>' + (n === 1 ? 'You have 1 wallet card to sign' : 'You have ' + n + ' wallet cards to sign') + '</b>' +
        '<div>The employer has already signed. Your own signature on the left-hand line is still missing.</div>' +
        '<ul class="ds-sign-list">' + cards.slice(0, 4).map(function (c) { return '<li><a href="#/wallet-cards/' + c.id + '">' + esc(c.title) + '</a></li>'; }).join('') + (n > 4 ? '<li class="muted">+ ' + (n - 4) + ' more</li>' : '') + '</ul>' +
        '<div class="actions"><a class="btn" id="sign-banner-go" href="#/wallet-cards/' + first.id + '">Sign ' + (n === 1 ? 'it' : 'the first one') + ' now</a>' + (n > 1 ? '<a class="btn sec" href="#/wallet-cards">See all ' + n + '</a>' : '') + '</div></div>';
    }

    return { unitCard: unitCard, route: route, tile: tile, signBanner: signBanner, slotStatus: slotStatus, counts: counts, owed: owed };
  };
})();
