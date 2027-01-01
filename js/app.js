/* Fleet Manager — shared / offline-sync edition.
   Data is kept on this device in IndexedDB (js/sync.js) and synced with Supabase.
   Every change is saved locally first, so the app works with no service. */
(function () {
  'use strict';
  var CFG = window.FLEET_CONFIG || {};
  var DEFAULT_SETTINGS = { id: 'company', company_name: 'Anarchy Logistics Ltd', primary_color: '#ac322e', header_color: '#2b2b2b', logo: '', logo_mode: 'header',
    window_1_days: 30, window_2_days: 60, km_window_1: 1000, km_window_2: 3000, hide_no_pretrip: false };
  var DEFAULT_BG_LOGO_DARK = 'img/logo-bg-dark.png'; // SAMPLE dark mode: the same cut-out with the black strokes turned light
  var DEFAULT_BG_LOGO = 'img/logo-bg.png'; // SAMPLE: built-in logo with the grey background made transparent, for the page background
  var DEFAULT_LOGO = 'img/logo.jpg'; // settings.logo '' = built-in logo, 'none' = no logo, data:/https: URL = uploaded
  var APP_VERSION = 'v126'; // keep in step with sw.js cache VERSION fleet-sync-v126
  var BUG = null; // photo picked on the Report a bug form: { file:{blob,url} }
  var PROVINCES = ['AB', 'BC', 'SK', 'MB', 'ON', 'QC', 'NB', 'NS', 'PE', 'NL', 'YT', 'NT', 'NU'];
  var STATUS = { active: 'Active', out_of_service: 'Out of service', sold: 'Sold' };
  var UNIT_TYPE = { truck: 'Truck', light: 'Light duty', trailer: 'Trailer' };
  var UNIT_TYPE_RANK = { truck: 0, light: 1, trailer: 2 };
  function typeLabel(typ) { return UNIT_TYPE[typ] || typ || ''; }
  function isPowerUnit(u) { return !!u && u.type !== 'trailer'; }
  function byUnitType(a, b) {
    var ra = UNIT_TYPE_RANK[a.type], rb = UNIT_TYPE_RANK[b.type];
    if (ra == null) ra = 9; if (rb == null) rb = 9;
    return ra !== rb ? ra - rb : a.unit_number.localeCompare(b.unit_number, 'en', { numeric: true });
  }
  var app = document.getElementById('app');
  var configured = /^https?:\/\/\S+$/.test(String(CFG.supabaseUrl || '').trim()) && String(CFG.supabaseAnonKey || '').trim().length > 20;
  var sb = null, S = null, user = null, recovery = false, dirty = false, SF = null, BD = null, LT = null, WC = null, DS = null, FL = null, WO = null, RH = null, SS = null, INV = null, lastInvite = null, authLinkType = '', pendingUserDelete = null;
  try {
    var _linkBlob = String(location.hash || '') + String(location.search || '');
    var _linkType = /(?:^|[?#&])type=([a-zA-Z0-9_]+)/.exec(_linkBlob);
    if (_linkType) authLinkType = _linkType[1].toLowerCase();
  } catch (e) { }
  var icon = window.FleetIcons ? window.FleetIcons.icon : function () { return ''; };

  if (configured && window.supabase) {
    sb = window.supabase.createClient(CFG.supabaseUrl.trim().replace(/\/+$/, ''), CFG.supabaseAnonKey.trim(), {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'fleet-sync-auth' }
    });
  }

  // Reset / sign-in links land with the result in the address (#access_token=…&type=recovery, or #error=…&error_code=otp_expired).
  // The sign-in listener is attached here, at once, and its events are held until the local store is ready — attaching it
  // later missed the event, so the link was used up and the person landed on the login screen with no word of why.
  var authEvents = [], authReady = false, authHandler = null, linkError = '';
  try {
    var _lh = String(location.hash || '') + '&' + String(location.search || '');
    var _lc = /[#?&]error_code=([a-zA-Z0-9_]+)/.exec(_lh), _ld = /[#?&]error_description=([^&]*)/.exec(_lh);
    if (_lc || /[#?&]error=/.test(_lh)) {
      var _code = _lc ? _lc[1] : '';
      linkError = _code === 'otp_expired' || /expired|invalid/i.test(_ld ? decodeURIComponent(_ld[1].replace(/\+/g, ' ')) : '')
        ? 'That link has expired or was already used. Tap “Forgot password?” to get a new one, or ask Chad for a new sign-in link.'
        : 'That link did not work' + (_ld ? ' (' + decodeURIComponent(_ld[1].replace(/\+/g, ' ')) + ')' : '') + '. Tap “Forgot password?” to get a new one, or ask Chad for a new sign-in link.';
    }
  } catch (e) { }
  if (sb) sb.auth.onAuthStateChange(function (ev) { if (authReady && authHandler) authHandler(ev); else authEvents.push(ev); });

  // data views over the local store
  var DB = {
    get units() { return S.list('units'); },
    get schedules() { return S.list('maintenance_schedules'); },
    get logs() { return S.list('maintenance_logs'); },
    get users() {
      var mine = user && user.id, admin = isAdmin(), by = {};
      (S.list('worker_names') || []).forEach(function (p) {
        by[p.id] = { id: p.id, name: p.full_name || '', email: '', role: 'employee', active: p.active, profile: { id: p.id, full_name: p.full_name, active: p.active, deleted: !!p.deleted } };
      });
      (S.list('profiles') || []).forEach(function (p) {
        var full = admin || (mine && p.id === mine);
        var prev = by[p.id] || {};
        by[p.id] = { id: p.id, name: p.full_name || p.email || prev.name || '', email: full ? p.email : '', role: full ? p.role : 'employee', active: p.active, profile: full ? p : { id: p.id, full_name: p.full_name, active: p.active, deleted: !!p.deleted } };
      });
      return Object.keys(by).map(function (k) { return by[k]; });
    },
    get settings() { return Object.assign({}, DEFAULT_SETTINGS, S ? S.get('settings', 'company') || {} : {}); }
  };
  function logoSrc() { var l = DB.settings.logo; return l === 'none' ? '' : (l || DEFAULT_LOGO); }

  // ---------- helpers ----------
  function esc(v) { return v == null ? '' : String(v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pad(n) { return String(n).padStart(2, '0'); }
  function today() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function isDate(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s)); }
  function addDays(s, n) { var p = s.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2] + Number(n))).toISOString().slice(0, 10); }
  function addYear(s) { var p = s.split('-').map(Number); var last = new Date(Date.UTC(p[0] + 1, p[1], 0)).getUTCDate(); return (p[0] + 1) + '-' + pad(p[1]) + '-' + pad(Math.min(p[2], last)); }
  function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 864e5); }
  function km(n) { return n == null || n === '' ? '' : Number(n).toLocaleString('en-CA') + ' km'; }
  function hrs(n) { return n == null || n === '' ? '' : Number(n).toLocaleString('en-CA') + ' h'; }
  function odoHrs(odo, hours) { return [km(odo), hrs(hours)].filter(Boolean).join(' · '); }
  function cad(n) { return n == null || n === '' ? '' : Number(n).toLocaleString('en-CA', { style: 'currency', currency: 'CAD' }); }
  function logCost(id) { var c = S.get('maintenance_log_costs', id); return c && !c.deleted ? c.cost : null; }
  // fleet_54: repair notes that had costs written into them keep only the work description in work_done (what drivers get).
  // The full text with the costs is in maintenance_log_full_text, which only the office (and a lease operator for his own units) can read.
  function logWork(l) {
    if (!l) return '';
    if (adminView() || leaseOwns(l.unit_id)) { var f = S.get('maintenance_log_full_text', l.id); if (f && !f.deleted && f.full_text) return f.full_text; }
    return l.work_done || '';
  }
  // fleet_55: unit Notes and binder document notes keep everything except dollar amounts (what drivers get). The full text with the
  // amounts is in office_notes_full_text, readable only by the office (and a lease operator for his own units).
  function notesFull(table, rowId, unitId) {
    if (!(adminView() || leaseOwns(unitId))) return null;
    var rows = S.list('office_notes_full_text');
    for (var i = 0; i < rows.length; i++) { var f = rows[i]; if (f.source_table === table && f.row_id === rowId && !f.deleted && f.full_text) return f.full_text; }
    return null;
  }
  function unitNotes(u) { return (u && (notesFull('units', u.id, u.id) || u.notes)) || ''; }
  function binderNotes(r) { return (r && (notesFull('binder_docs', r.id, r.unit_id) || r.notes)) || ''; }
  function saveLogCost(logId, cost) {
    if (cost == null || cost === '') {
      var cur = S.get('maintenance_log_costs', logId);
      return cur && !cur.deleted ? S.remove('maintenance_log_costs', logId) : Promise.resolve();
    }
    return S.save('maintenance_log_costs', { id: logId, cost: Number(cost) });
  }
  function defectRepairCost(id) { var c = S.get('defect_repair_costs', id); return c && !c.deleted ? c.cost : null; }
  function saveDefectRepairCost(id, cost) {
    if (cost == null || cost === '') {
      var cur = S.get('defect_repair_costs', id);
      return cur && !cur.deleted ? S.remove('defect_repair_costs', id) : Promise.resolve();
    }
    return S.save('defect_repair_costs', { id: id, cost: Number(cost) });
  }
  function int(v) { if (v == null || String(v).trim() === '') return null; var n = parseInt(String(v).replace(/[ ,]/g, ''), 10); return isNaN(n) ? null : n; }
  function num(v) { if (v == null || String(v).trim() === '') return null; var n = parseFloat(String(v).replace(/[ ,$]/g, '')); return isNaN(n) ? null : n; }
  function str(v) { if (v == null) return null; var s = String(v).trim(); return s === '' ? null : s; }
  function dt(v) { return isDate(v) ? v : null; }
  function byId(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
  function isAdmin() { return user && user.role === 'admin'; }
  // fleet_45: a lease operator the admin gave a limited admin side. The database limits what he can read and change to the units he owns.
  function isLeaseAdmin() { return !!(user && user.role !== 'admin' && user.lease_operator && user.lease_admin); }
  function leaseOwns(unitId) { var u = unitId && S.get('units', unitId); return !!(isLeaseAdmin() && u && u.owner_id === user.id); }
  // fleet_61: scope maintenance, repairs, schedules, work orders and costs by unit owner
  function isLeaseUnit(u) {
    if (!u) return false;
    if (u.report_separately) return true;
    if (!u.owner_id) return false;
    var p = S && S.get('profiles', u.owner_id);
    return !!(p && p.lease_operator && !p.deleted);
  }
  function maintLeaseOps() {
    var ops = {};
    (DB.units || []).forEach(function (u) {
      if (u.status !== 'sold' && u.owner_id && isLeaseUnit(u)) ops[u.owner_id] = 1;
    });
    return Object.keys(ops).map(function (id) {
      var lc = S && S.get('lease_company_settings', id);
      var nm = (lc && lc.company_name) || driverName(id) || 'Lease operator';
      return { id: id, name: nm };
    }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  }
  function maintUnitInScope(u, mv) {
    if (!u) return false;
    if (inLeaseMode()) return u.owner_id === user.id;
    if (adminView()) {
      if (mv === 'all') return true;
      if (mv) return u.owner_id === mv;
      return !isLeaseUnit(u);
    }
    return true;
  }
  function maintScopeBar(basePath, q) {
    if (!adminView()) return '';
    var ops = maintLeaseOps();
    if (!ops.length) return '';
    var mv = (q && q.mv) || '';
    var mk = function (val) {
      var copy = Object.assign({}, q || {});
      if (val) copy.mv = val; else delete copy.mv;
      delete copy.unit;
      var qs = Object.keys(copy).filter(function (k) { return copy[k] != null && copy[k] !== ''; }).map(function (k) { return k + '=' + encodeURIComponent(copy[k]); }).join('&');
      return basePath + (qs ? '?' + qs : '');
    };
    return '<div class="actions no-print" id="maint-scope-bar" style="margin:.4rem 0 .8rem">' +
      '<a class="btn sm ' + (!mv ? '' : 'sec') + '" href="' + mk('') + '">Company only</a>' +
      ops.map(function (o) { return '<a class="btn sm ' + (mv === o.id ? '' : 'sec') + '" href="' + mk(o.id) + '">' + esc(o.name) + '</a>'; }).join('') +
      '<a class="btn sm ' + (mv === 'all' ? '' : 'sec') + '" href="' + mk('all') + '">All</a></div>';
  }
  function canManage(unitId) { return isAdmin() || leaseOwns(unitId); }
  // fleet_60: lease admin company switcher ("Anarchy Logistics" driver mode vs his own company admin mode, e.g. "Fiesel Group")
  var COMPANY_KEY = 'fleet-company-mode';
  function leaseCompany(ownerId) {
    var oid = ownerId || (user && user.id) || '';
    var row = (S && oid) ? S.get('lease_company_settings', oid) : null;
    var p = (S && oid) ? S.get('profiles', oid) : null;
    var fallbackName = (p && p.full_name) ? (p.full_name.trim().split(/\s+/).slice(-1)[0] + ' Group') : (user && user.name ? user.name.trim().split(/\s+/).slice(-1)[0] + ' Group' : 'My company');
    return Object.assign({ id: oid, company_name: fallbackName, logo: '', primary_color: '#2563eb', header_color: '#1e293b', gst_number: '', company_address: '', company_phone: '' }, row && !row.deleted ? row : {}, row && !row.deleted && !row.company_name ? { company_name: fallbackName } : {});
  }
  // Lease / report-separately units use that owner's branding on WO and schedule headers.
  // Membership is owner_id or report_separately, not a hard-coded unit or profile id.
  function isLeaseBrandUnit(u) { return !!(u && (u.owner_id || u.report_separately)); }
  function lastNameGroup(full) {
    var s = String(full || '').trim(); if (!s) return '';
    return s.split(/\s+/).slice(-1)[0] + ' Group';
  }
  function unitBrand(u) {
    if (!isLeaseBrandUnit(u)) {
      var s = DB.settings || {};
      return { lease: false, company_name: s.company_name || 'Anarchy Logistics Ltd', logo: logoSrc(), company_address: s.company_address || '', company_phone: '', gst_number: s.gst_number || '' };
    }
    var oid = (u && u.owner_id) || '';
    var row = (S && oid) ? S.get('lease_company_settings', oid) : null;
    var p = (S && oid) ? S.get('profiles', oid) : null;
    var stored = row && !row.deleted ? row : null;
    var name = (stored && String(stored.company_name || '').trim()) || lastNameGroup(p && p.full_name) || 'Fiesel Group';
    return {
      lease: true,
      company_name: name,
      logo: (stored && stored.logo) || '',
      company_address: (stored && stored.company_address) || '',
      company_phone: (stored && stored.company_phone) || '',
      gst_number: (stored && stored.gst_number) || ''
    };
  }
  function brandContactLines(b, opts) {
    var lines = String((b && b.company_address) || '').split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
    if (b && b.company_phone && String(b.company_phone).trim()) lines.push(String(b.company_phone).trim());
    if ((!opts || opts.gst !== false) && b && b.gst_number && String(b.gst_number).trim()) lines.push('GST #: ' + String(b.gst_number).trim());
    return lines;
  }
  function brandHeadHtml(b) {
    b = b || unitBrand(null);
    // On-screen WO / schedule headers show name, logo, address and phone. GST stays on the printed invoice.
    var lines = brandContactLines(b, { gst: false });
    return '<div class="wo-brand print-head" id="wo-brand" data-brand="' + (b.lease ? 'lease' : 'anarchy') + '">' +
      (b.logo ? '<img src="' + esc(b.logo) + '" alt="logo">' : '') +
      '<div><div class="wo-brand-name">' + esc(b.company_name) + '</div>' +
      (lines.length ? '<div class="muted wo-brand-contact">' + lines.map(esc).join('<br>') + '</div>' : '') +
      '</div></div>';
  }
  function unitBrandHead(u) { return brandHeadHtml(unitBrand(u)); }
  function companyMode() {
    try { return (isLeaseAdmin() && localStorage.getItem(COMPANY_KEY) === 'lease') ? 'lease' : 'anarchy'; }
    catch (e) { return 'anarchy'; }
  }
  function inLeaseMode() { return isLeaseAdmin() && companyMode() === 'lease'; }
  function setCompanyMode(m) {
    try { localStorage.setItem(COMPANY_KEY, m === 'lease' ? 'lease' : 'anarchy'); } catch (e) { }
  }
  function activeBrand() {
    if (inLeaseMode()) {
      var lc = leaseCompany(user.id);
      return Object.assign({}, DB.settings, { company_name: lc.company_name, logo: lc.logo || '', primary_color: lc.primary_color || '#2563eb', header_color: lc.header_color || '#1e293b', gst_number: lc.gst_number || '', company_address: lc.company_address || '', company_phone: lc.company_phone || '', logo_mode: 'header' });
    }
    return DB.settings;
  }
  function activeLogoSrc() {
    if (inLeaseMode()) { var lc = leaseCompany(user.id); return lc.logo || ''; }
    return logoSrc();
  }
  function companyBarHtml() {
    if (!isLeaseAdmin()) return '';
    var lm = inLeaseMode(), lc = leaseCompany(user.id), anName = DB.settings.company_name || 'Anarchy Logistics';
    var shortAn = anName.replace(/\s+Ltd\.?$/i, '');
    return '<div class="company-bar no-print" id="company-switcher" role="region" aria-label="Switch company">' +
      '<span class="company-bar-lbl">' + (lm ? 'Company admin' : 'Driver mode') + '</span>' +
      '<div class="company-pills" role="group">' +
      '<button type="button" class="company-pill' + (lm ? '' : ' on') + '" data-act="company-mode" data-mode="anarchy" id="switch-anarchy">' + esc(shortAn) + '</button>' +
      '<button type="button" class="company-pill' + (lm ? ' on' : '') + '" data-act="company-mode" data-mode="lease" id="switch-lease">' + esc(lc.company_name) + '</button>' +
      '</div></div>';
  }
  var VIEW_KEY = 'fleet-view-as';
  function viewAs() {
    try { return (isAdmin() && localStorage.getItem(VIEW_KEY) === 'employee') ? 'employee' : 'admin'; }
    catch (e) { return 'admin'; }
  }
  function adminView() { return isAdmin() && viewAs() !== 'employee'; }
  function setViewAs(v) {
    try { localStorage.setItem(VIEW_KEY, v === 'employee' ? 'employee' : 'admin'); } catch (e) { }
  }
  function viewAsHtml(where) {
    if (!isAdmin()) return '';
    var emp = !adminView(), pfx = where === 'nav' ? 'nav-' : '';
    return '<div class="view-as" role="group" aria-label="View as"><span class="view-as-lbl">View as</span>' +
      '<button type="button" class="view-as-btn' + (emp ? '' : ' on') + '" data-act="view-as" data-view="admin" id="' + pfx + 'view-as-admin">Admin</button>' +
      '<button type="button" class="view-as-btn' + (emp ? ' on' : '') + '" data-act="view-as" data-view="employee" id="' + pfx + 'view-as-employee">Employee</button></div>';
  }
  function hhmm(iso) { var d = new Date(iso); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function online() { return navigator.onLine !== false; }
  function toast(msg) { var t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 4000); }
  var flashMsg = null, lastFlash = null;
  function flash(type, msg) { flashMsg = { type: type, msg: msg }; if (type === 'ok') clearDraft(location.hash); }

  // ---- back button + scroll memory (so opening a record does not lose your place in the list) ----
  var scrollMem = {}, scrollTimer = 0, ignoreHash = false, navReady = false, lastNav = null;
  try { scrollMem = JSON.parse(sessionStorage.getItem('fleet-scroll-mem') || '{}') || {}; } catch (e) { scrollMem = {}; }
  function normHash(h) {
    h = String(h == null ? (location.hash || '#/') : h);
    if (!h || h === '#') h = '#/';
    if (h.charAt(0) !== '#') h = '#' + h;
    return h;
  }
  function hashPath(h) { return (normHash(h).slice(1).split('?')[0] || '/'); }
  function hashQuery(h) {
    var q = {}, str = (normHash(h).split('?')[1] || '');
    str.split('&').forEach(function (kv) {
      if (!kv) return;
      var p = kv.split('=');
      q[decodeURIComponent(p[0])] = decodeURIComponent((p[1] || '').replace(/\+/g, ' '));
    });
    return q;
  }
  function isTopScreen(h) {
    var p = hashPath(h), q = hashQuery(h), A = adminView();
    if ((p === '/' || p === '/dashboard') && (q.level || q.cat || q.upcoming)) return false;
    if (p === '/' || p === '/dashboard' || p === '/portal') return true;
    if (p === '/loads' || p === '/pretrip' || p === '/inspector' || p === '/my-pay' || p === '/my-income') return true;
    if (p === '/units') return !!(A && q.dnd !== '1' && q.mine !== '1');
    if (p === '/binders' || p === '/compliance') return !!A;
    if (p === '/flha') return !A;
    if (p === '/wallet-cards' || p === '/wallet-cards/admin') return true;
    if (/^\/cat\/[a-z0-9-]+$/.test(p)) return true;
    return false;
  }
  function parentHash(h) {
    var p = hashPath(h), m, U = '([0-9a-fA-F-]{36})';
    function last(prefix) {
      var keys = Object.keys(scrollMem).filter(function (k) { return hashPath(k) === prefix; })
        .sort(function (a, b) { return (scrollMem[b].t || 0) - (scrollMem[a].t || 0); });
      return keys[0] || ('#' + prefix);
    }
    if (p === '/load/new' || new RegExp('^/load/' + U + '$').test(p)) return last('/loads');
    if (/^\/load-(rate|lane|axle)\//.test(p)) return '#/load-rates';
    if (p === '/load-rates') return '#/';
    if ((m = p.match(new RegExp('^/unit/' + U + '/edit$')))) return '#/unit/' + m[1];
    if ((m = p.match(new RegExp('^/unit/' + U + '$')))) return last('/units');
    if (p === '/units/new' || p === '/units') return p === '/units' ? '#/' : '#/units';
    if ((m = p.match(new RegExp('^/inspection/' + U + '/print$')))) return '#/inspection/' + m[1];
    if ((m = p.match(new RegExp('^/inspection/' + U + '$'))) || p === '/inspections') return p === '/inspections' ? '#/' : last('/inspections');
    if ((m = p.match(new RegExp('^/defect/' + U + '$')))) return /[?&]from=repairs/.test(h) ? '#/repairs' : '#/inspections?defects=1';
    if (p === '/repairs') return /[?&]unit=/.test(h) ? '#/repairs' : (adminView() ? '#/?cat=maintenance' : '#/');
    if (p === '/workorders') return '#/repairs';
    if (p === '/rm-history') return '#/repairs';
    if (p === '/shop-inventory') return '#/cat/equipment';
    if (p === '/shop-inventory/new' || /^\/shop-inventory\/[0-9a-fA-F-]{36}(\/(edit|use))?$/.test(p)) {
      var invId = (p.match(/^\/shop-inventory\/([0-9a-fA-F-]{36})/) || [])[1];
      return invId && /\/(edit|use)$/.test(p) ? '#/shop-inventory/' + invId : '#/shop-inventory';
    }
    if (p === '/workorder/new' || new RegExp('^/workorder/' + U + '$').test(p)) {
      var from = hashQuery(h).from;
      if (from) {
        var fp = hashPath(from);
        if (fp === '/rm-history' || new RegExp('^/unit/' + U + '$').test(fp)) return normHash(from);
      }
      return '#/workorders';
    }
    if ((m = p.match(new RegExp('^/binder/' + U + '/item/')))) return '#/binder/' + m[1];
    if ((m = p.match(new RegExp('^/binder/' + U + '$'))) || p === '/binders') return p === '/binders' ? '#/' : '#/binders';
    if ((m = p.match(new RegExp('^/doc/' + U + '/edit$')))) return '#/doc/' + m[1];
    if ((m = p.match(new RegExp('^/doc/' + U + '$'))) || p === '/doc/new') return '#/library';
    if (p === '/legislation/new' || new RegExp('^/legislation/' + U + '/edit$').test(p)) return '#/legislation';
    if (p === '/legislation') return '#/';
    if (/^\/bulletin(\/|$)/.test(p)) return p === '/bulletins' ? '#/' : '#/bulletins';
    if (/^\/meeting(\/|$)/.test(p)) return p === '/meetings' ? '#/' : '#/meetings';
    if (/^\/flha(\/|$)/.test(p)) return p === '/flha' ? '#/' : '#/flha';
    if (/^\/incident(\/|$)/.test(p)) return p === '/incidents' ? '#/' : '#/incidents';
    if (/^\/action(\/|$)/.test(p)) return p === '/actions' ? '#/' : '#/actions';
    if (p === '/training/record/new' || /^\/course(\/|$)/.test(p)) return '#/training';
    if (/^\/ticket(\/|$)/.test(p) && p !== '/tickets') return '#/tickets';
    if (/^\/wallet-cards\//.test(p)) return adminView() ? '#/wallet-cards/admin' : '#/wallet-cards';
    if (p === '/wallet-cards') return '#/';
    if (p === '/doc-slots') return '#/';
    if ((m = p.match(new RegExp('^/worker/' + U + '/edit$')))) return '#/worker/' + m[1];
    if ((m = p.match(new RegExp('^/worker/' + U + '$'))) || p === '/workers' || p === '/me') return p.indexOf('/worker/') === 0 ? '#/workers' : '#/';
    if (p === '/bug/new' || p === '/bugs' || new RegExp('^/bug/' + U + '$').test(p)) return p === '/bugs' ? '#/' : (adminView() ? '#/bugs' : '#/');
    if (p === '/driver-pay') return '#/';
    if ((m = p.match(new RegExp('^/driver-pay/' + U + '$')))) return adminView() ? '#/driver-pay' : '#/my-pay';
    if (p === '/my-pay') return '#/';
    return '#/';
  }
  function urlFor(h) { return location.href.replace(/#.*$/, '') + normHash(h); }
  // SAMPLE logo background: the page itself does not scroll; #page-scroll (main + footer) is the only scrolling area.
  function pageScroller() { return document.getElementById('page-scroll'); }
  function pageScrollY() { var el = pageScroller(); return el ? el.scrollTop : window.scrollY; }
  function pageScrollTo(x, y) { var el = pageScroller(); if (el) { el.scrollLeft = x || 0; el.scrollTop = y || 0; } else window.scrollTo(x || 0, y || 0); }
  function saveScroll(h) {
    h = normHash(h);
    try {
      scrollMem[h] = { x: window.scrollX, y: pageScrollY(), t: Date.now() };
      var keys = Object.keys(scrollMem);
      if (keys.length > 40) keys.sort(function (a, b) { return (scrollMem[a].t || 0) - (scrollMem[b].t || 0); }).slice(0, keys.length - 40).forEach(function (k) { delete scrollMem[k]; });
      sessionStorage.setItem('fleet-scroll-mem', JSON.stringify(scrollMem));
    } catch (e) { }
  }
  function restoreSavedScroll(h) {
    var m = scrollMem[normHash(h)];
    if (!m) return false;
    pageScrollTo(m.x, m.y);
    return true;
  }
  function headerOffset() { var t = document.querySelector('.topbar'), s = document.getElementById('syncbar'); return (t ? t.getBoundingClientRect().bottom : 0) + (s ? 4 : 0) + 8; }
  function scrollToForm() {
    var el = document.querySelector('main form.card, main form, main h1');
    if (!el) { pageScrollTo(0, 0); return; }
    var ps = pageScroller();
    var y = ps ? el.getBoundingClientRect().top - ps.getBoundingClientRect().top + ps.scrollTop - 8 : el.getBoundingClientRect().top + pageScrollY() - headerOffset();
    pageScrollTo(0, Math.max(0, y));
  }
  function afterPaint(fn) { requestAnimationFrame(function () { requestAnimationFrame(fn); }); }
  function isBareHome(h) {
    var p = hashPath(h);
    if (p !== '/' && p !== '/dashboard' && p !== '/portal') return false;
    var q = hashQuery(h);
    return !q.level && !q.cat && !q.upcoming;
  }
  function isMainPage(h) {
    h = normHash(h);
    if (isBareHome(h)) return true;
    if (hashPath(h) === '/' || hashPath(h) === '/dashboard' || hashPath(h) === '/portal') return false;
    if (isTopScreen(h)) return true;
    var p = parentHash(h);
    return !p || p === h || isBareHome(p);
  }
  function sectionRoot(h) {
    h = normHash(h);
    var guard = 0;
    while (h && guard++ < 8) {
      if (isMainPage(h)) return h;
      var p = parentHash(h);
      if (!p || p === h) return h;
      h = p;
    }
    return h;
  }
  function sectionKey(h) { return hashPath(sectionRoot(h)); }
  function isHomeSection(k) { return k === '/' || k === '/dashboard' || k === '/portal'; }
  function rememberNav() {
    lastNav = { depth: (history.state && history.state.depth) || 0, hash: normHash(location.hash), href: location.href };
  }
  function setMenuVisual(on) {
    var n = document.getElementById('nav'), s = document.getElementById('nav-scrim');
    if (n) n.classList.toggle('open', !!on);
    if (s) { if (on) s.removeAttribute('hidden'); else s.setAttribute('hidden', ''); }
    document.body.classList.toggle('nav-open', !!on);
  }
  function closeMenu() { setMenuVisual(false); }
  function openMenu() { setMenuVisual(true); }
  function toggleMenu() { if (menuOpen()) closeMenu(); else openMenu(); }

  function bootHistory() {
    if (navReady) return;
    navReady = true;
    var hash = normHash(location.hash);
    if (isBareHome(hash)) {
      history.replaceState({ fleet: 1, depth: 0, hash: hash }, '', urlFor(hash));
      rememberNav();
      return;
    }
    var root = sectionRoot(hash);
    if (isMainPage(hash) || isBareHome(root)) {
      var base = isBareHome(root) ? root : '#/';
      history.replaceState({ fleet: 1, depth: 0, hash: base }, '', urlFor(base));
      history.pushState({ fleet: 1, depth: 1, hash: hash }, '', urlFor(hash));
      rememberNav();
      return;
    }
    history.replaceState({ fleet: 1, depth: 0, hash: '#/' }, '', urlFor('#/'));
    history.pushState({ fleet: 1, depth: 1, hash: root }, '', urlFor(root));
    history.pushState({ fleet: 1, depth: 2, hash: hash }, '', urlFor(hash));
    rememberNav();
  }
  function goBack() {
    if (menuOpen()) { closeMenu(); return; }
    saveScroll(location.hash);
    var st = history.state, can = st && st.fleet && (st.depth > 0 || (typeof history.length === 'number' && history.length > 1));
    var here = normHash(location.hash), fromHist = hashQuery(here).from;
    if (/^\/workorder\/[0-9a-fA-F-]{36}$/.test(hashPath(here)) && fromHist) {
      var fp = hashPath(fromHist);
      if (fp === '/rm-history' || /^\/unit\/[0-9a-fA-F-]{36}$/.test(fp)) { go(normHash(fromHist)); return; }
    }
    if (can && !isTopScreen()) { history.back(); return; }
    go(parentHash(location.hash) || '#/');
  }
  // How deep a screen is: 0 Home, 1 a main page (Units, Loads, a Home tile list...), 2 an item, 3 something opened from an item.
  // The history is kept at most MAX_DEPTH entries above Home, so Back is never more than 3 presses from the main menu
  // however many tabs, filters or sibling items were clicked on the way.
  var MAX_DEPTH = 3, pendingGo = null, skipHashchange = false;
  function navLevel(h) {
    h = normHash(h);
    if (isBareHome(h)) return 0;
    var n = 0, guard = 0;
    while (!isMainPage(h) && guard++ < 8) {
      var p = parentHash(h);
      if (!p || p === h) break;
      h = p; n++;
    }
    return Math.min(MAX_DEPTH, isBareHome(h) ? Math.max(n, 1) : n + 1);
  }
  function finishGo() {
    var g = pendingGo; if (!g) return;
    pendingGo = null; clearTimeout(g.timer);
    try { history.replaceState({ fleet: 1, depth: g.depth, hash: g.hash }, '', urlFor(g.hash)); } catch (e) { location.hash = g.hash; }
    skipHashchange = true; setTimeout(function () { skipHashchange = false; }, 150);   // the pop also raises a hashchange for the page we just replaced
    rememberNav();
    render();
  }
  function go(h, replace, deeper) {
    h = normHash(h);
    saveScroll(location.hash);
    if (menuOpen()) closeMenu();
    if (pendingGo) finishGo();
    if (normHash(location.hash) === h) { render(); return; }
    var cur = normHash(location.hash);
    var depth = (history.state && history.state.fleet && history.state.depth) || 0;
    var lc = navLevel(cur), L = navLevel(h), target;
    if (deeper && L <= lc) L = Math.min(lc + 1, MAX_DEPTH);   // a summary tile opening its list on the same page counts as one level deeper
    if (replace) target = depth;
    else if (L > lc) target = Math.min(depth + 1, MAX_DEPTH); // going one level deeper: the only thing that adds an entry
    else target = Math.min(L, depth);                         // a tab, filter or sibling item replaces this entry; going up to a main page or Home drops the entries above it
    // History list -> work order: always keep the list on the stack so Back returns to the same spot (rm-history and WO share a nav level).
    if (!replace && (hashPath(cur) === '/rm-history' || /^\/unit\/[0-9a-fA-F-]{36}$/.test(hashPath(cur))) && /^\/workorder\/[0-9a-fA-F-]{36}$/.test(hashPath(h))) target = depth + 1;
    if (target < depth) {
      // step back to the entry at that level, then show the new page in it (Back from there is the level above)
      pendingGo = { hash: h, depth: target, timer: setTimeout(finishGo, 700) };
      try { history.go(target - depth); return; } catch (e) { clearTimeout(pendingGo.timer); pendingGo = null; target = depth; }
    }
    ignoreHash = true;
    try {
      if (target === depth) history.replaceState({ fleet: 1, depth: depth, hash: h }, '', urlFor(h));
      else history.pushState({ fleet: 1, depth: target, hash: h }, '', urlFor(h));
    } catch (e) { location.hash = h; ignoreHash = false; return; }
    rememberNav();
    render();
    setTimeout(function () { ignoreHash = false; }, 0);
  }

  function download(name, content, type) {
    var blob = new Blob([content], { type: type }); var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function csv(rows, cols) {
    var q = function (v) { if (v == null) return ''; var s = String(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    return '\uFEFF' + [cols.map(function (c) { return q(c[0]); }).join(',')].concat(rows.map(function (r) { return cols.map(function (c) { return q(c[1](r)); }).join(','); })).join('\r\n') + '\r\n';
  }
  function pending(table, id) { return S.outbox[table + ':' + id] ? '<span class="pending-tag" title="Saved on this device, waiting to upload">not synced yet</span>' : ''; }
  function needOnline() { if (!online()) { flash('err', 'This needs an internet connection. Try again when you have service.'); render(); return true; } return false; }
  function errText(e) { return (e && (e.message || e.error_description || e.msg)) || String(e); }

  // ---------- reminders (same rules as the offline edition) ----------
  var RANK = { expired: 0, window1: 1, window2: 2, unknown: 3, ok: 4 };
  function windows() {
    var s = DB.settings, w1 = int(s.window_1_days) || 30, k1 = int(s.km_window_1) || 0;
    return { w1: w1, w2: Math.max(int(s.window_2_days) || 60, w1), k1: k1, k2: Math.max(int(s.km_window_2) || 0, k1), h1: 50, h2: 100 };
  }
  function levelLabel(l, w) { return { expired: 'Expired / overdue', window1: 'Due ≤ ' + w.w1 + ' days', window2: 'Due ≤ ' + w.w2 + ' days', ok: 'OK', unknown: 'Missing info' }[l]; }
  function badge(l, w) { return '<span class="badge b-' + l + '">' + esc(l === 'ok' ? 'OK' : levelLabel(l, w)) + '</span>'; }
  function nextDue(sc, odo, hoursNow) {
    var o = { due_date: null, days_left: null, due_km: null, km_left: null, due_hours: null, hours_left: null }, t = today();
    if (sc.interval_days && sc.last_done_date) { o.due_date = addDays(sc.last_done_date, sc.interval_days); o.days_left = daysBetween(t, o.due_date); }
    if (sc.interval_km && sc.last_done_km != null) { o.due_km = sc.last_done_km + sc.interval_km; if (odo != null) o.km_left = o.due_km - odo; }
    if (sc.interval_hours && sc.last_done_hours != null) { o.due_hours = sc.last_done_hours + sc.interval_hours; if (hoursNow != null) o.hours_left = o.due_hours - hoursNow; }
    return o;
  }
  function reminders(unitId) {
    var w = windows(), t = today(), items = [], scheds = DB.schedules;
    var cls = function (d) { return d < 0 ? 'expired' : d <= w.w1 ? 'window1' : d <= w.w2 ? 'window2' : 'ok'; };
    DB.units.filter(function (u) { return u.status !== 'sold' && (!unitId || u.id === unitId); }).forEach(function (u) {
      [['Insurance', u.insurance_expiry, [u.insurer, u.insurance_policy && 'Policy ' + u.insurance_policy].filter(Boolean).join(' · ')],
       ['Registration', u.registration_expiry, u.plate ? u.plate + ' (' + u.province + ')' : '']].concat(
        u.type === 'light' ? [] : [['CVIP', u.cvip_expiry, u.cvip_inspection_date ? 'Inspected ' + u.cvip_inspection_date : 'Annual commercial vehicle inspection']]
      ).forEach(function (d) {
        if (!d[1]) items.push({ unit: u, kind: d[0], cat: 'document', due_date: null, days_left: null, detail: 'No date on file', level: 'unknown' });
        else { var dl = daysBetween(t, d[1]); items.push({ unit: u, kind: d[0], cat: 'document', due_date: d[1], days_left: dl, detail: d[2], level: cls(dl) }); }
      });
      scheds.filter(function (s) { return s.unit_id === u.id && !s.schedule_kind; }).forEach(function (s) {
        var n = nextDue(s, u.odometer, u.engine_hours), lv = [];
        if (n.due_date) lv.push(cls(n.days_left));
        if (n.km_left != null) lv.push(n.km_left <= 0 ? 'expired' : n.km_left <= w.k1 ? 'window1' : n.km_left <= w.k2 ? 'window2' : 'ok');
        if (n.hours_left != null) lv.push(n.hours_left <= 0 ? 'expired' : n.hours_left <= w.h1 ? 'window1' : n.hours_left <= w.h2 ? 'window2' : 'ok');
        var level = lv.length ? lv.sort(function (a, b) { return RANK[a] - RANK[b]; })[0] : 'unknown', parts = [];
        if (n.due_km != null) parts.push('due at ' + km(n.due_km) + (n.km_left != null ? ' (' + (n.km_left <= 0 ? km(-n.km_left) + ' over' : km(n.km_left) + ' left') + ')' : ''));
        if (n.due_hours != null) parts.push('due at ' + hrs(n.due_hours) + (n.hours_left != null ? ' (' + (n.hours_left <= 0 ? hrs(-n.hours_left) + ' over' : hrs(n.hours_left) + ' left') + ')' : ''));
        if (!s.last_done_date && s.last_done_km == null && s.last_done_hours == null) parts.push('never logged — set last service');
        items.push({ unit: u, kind: s.name, cat: 'maintenance', schedule: s, due_date: n.due_date, days_left: n.days_left, due_km: n.due_km, km_left: n.km_left, due_hours: n.due_hours, hours_left: n.hours_left, detail: parts.join(' · '), level: level });
      });
    });
    items.sort(function (a, b) { return (RANK[a.level] - RANK[b.level]) || ((a.days_left == null ? 1e9 : a.days_left) - (b.days_left == null ? 1e9 : b.days_left)) || ((a.km_left == null ? 1e12 : a.km_left) - (b.km_left == null ? 1e12 : b.km_left)); });
    return items;
  }
  function driverName(id, snapshot) { if (snapshot && String(snapshot).trim()) return String(snapshot).trim(); if (!id) return ''; var p = S.get('profiles', id) || S.get('worker_names', id); return p ? (p.full_name || p.email || '') : ''; }

  // ---------- view helpers ----------
  function field(label, name, value, o) {
    o = o || {}; var type = o.type || 'text';
    var attrs = (o.required ? ' required' : '') + (o.placeholder ? ' placeholder="' + esc(o.placeholder) + '"' : '') + (o.step ? ' step="' + o.step + '"' : '') + (o.extra ? ' ' + o.extra : '');
    var hint = o.hint ? ' <span class="hint">' + esc(o.hint) + '</span>' : '';
    if (type === 'textarea') return '<label>' + esc(label) + hint + '<textarea name="' + name + '" rows="3"' + attrs + '>' + esc(value) + '</textarea></label>';
    return '<label>' + esc(label) + hint + '<input type="' + type + '" name="' + name + '" value="' + esc(value) + '"' + attrs + '></label>';
  }
  function select(label, name, opts, value) {
    return '<label>' + esc(label) + '<select name="' + name + '">' + opts.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(value == null ? '' : value) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></label>';
  }
  function ago(d) { return d == null ? '' : d < 0 ? (-d) + (d === -1 ? ' day ago' : ' days ago') : d === 0 ? 'today' : 'in ' + d + (d === 1 ? ' day' : ' days'); }
  function reminderTable(items, w, showUnit, hot) {
    if (!items.length) return '<p class="muted">Nothing here. 🎉</p>';
    return '<div class="table-wrap"><table class="rem-table"><thead><tr>' + (showUnit ? '<th>Unit</th>' : '') + '<th>Item</th><th class="hide-sm">Due</th><th>Status</th><th class="hide-sm">Details</th></tr></thead><tbody>' +
      items.map(function (i) {
        var isHot = hot && hot.indexOf(remKey(i)) >= 0;
        return '<tr class="r-' + i.level + (isHot ? ' tile-hot' : '') + '"' + (isHot ? ' data-hot="1"' : '') + '>' + (showUnit ? '<td><a href="#/unit/' + i.unit.id + '"><b class="nw">' + esc(i.unit.unit_number) + '</b></a><div class="muted">' + esc(i.unit.type) + (i.unit.driver_id ? ' · ' + esc(driverName(i.unit.driver_id)) : '') + '</div></td>' : '') +
          '<td>' + esc(i.kind) + (i.due_date ? '<div class="muted hide-lg-due">' + esc(i.due_date) + '</div>' : '') + '</td>' +
          '<td class="nw hide-sm">' + esc(i.due_date || '') + (i.days_left != null ? '<div class="muted">' + ago(i.days_left) + '</div>' : '') + (i.due_km != null ? '<div class="muted">' + km(i.due_km) + '</div>' : '') + (i.due_hours != null ? '<div class="muted">' + hrs(i.due_hours) + '</div>' : '') + '</td>' +
          '<td>' + badge(i.level, w) + '</td><td class="hide-sm">' + esc(i.detail) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  // ---------- SAMPLE: light / dark mode (saved on this device only) ----------
  var THEME_KEY = 'fleet-colour-mode', COLOUR_MODES = ['light', 'dark', 'system'];
  function colourMode() { var m; try { m = localStorage.getItem(THEME_KEY); } catch (e) { } return COLOUR_MODES.indexOf(m) >= 0 ? m : 'light'; }
  function systemDark() { return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches); }
  function isDarkTheme() { var m = colourMode(); return m === 'dark' || (m === 'system' && systemDark()); }
  function applyColourMode() {
    var dark = isDarkTheme(), r = document.documentElement;
    if (dark) r.setAttribute('data-theme', 'dark'); else r.removeAttribute('data-theme');
    r.style.colorScheme = dark ? 'dark' : 'light';
    if (DB && DB.settings) applyTheme();
  }
  function setColourMode(m) { try { localStorage.setItem(THEME_KEY, m); } catch (e) { } applyColourMode(); }
  if (window.matchMedia) { try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () { if (colourMode() === 'system') applyColourMode(); }); } catch (e) { } }
  applyColourMode();
  function colourModeCard() {
    var m = colourMode();
    var opt = function (v, label) { return '<label class="seg-opt' + (m === v ? ' on' : '') + '"><input type="radio" name="colour_mode" value="' + v + '"' + (m === v ? ' checked' : '') + ' data-colour-mode="' + v + '"> ' + label + '</label>'; };
    return '<div class="card" id="colour-mode-card"><h2 style="margin-top:0">Light / dark mode</h2><p class="muted">Changes how the app looks on this phone or computer only. Everyone else keeps their own choice.</p>' +
      '<div class="seg colour-mode-seg" id="colour-mode-seg">' + opt('light', 'Light') + opt('dark', 'Dark') + opt('system', 'Match phone') + '</div></div>';
  }

  function applyTheme() {
    var s = activeBrand(), hex = /^#[0-9a-fA-F]{6}$/, c = hex.test(s.primary_color) ? s.primary_color : DEFAULT_SETTINGS.primary_color;
    var hc = hex.test(s.header_color) ? s.header_color : c;
    document.getElementById('theme').textContent = ':root{--primary:' + c + ';--header:' + hc + '}';
    var wm = document.getElementById('watermark');
    var lsrc = activeLogoSrc();
    var bg = lsrc === DEFAULT_LOGO ? (isDarkTheme() ? DEFAULT_BG_LOGO_DARK : DEFAULT_BG_LOGO) : lsrc;
    wm.style.backgroundImage = bg && (s.logo_mode === 'watermark' || s.logo_mode === 'both') ? 'url("' + bg + '")' : 'none';
    document.title = s.company_name + ' · Fleet Manager';
    var meta = document.querySelector('meta[name=theme-color]'); if (meta) meta.setAttribute('content', hc);
  }
  // ---------- sync status bar ----------
  function syncInfo() {
    var n = S ? S.pendingCount() : 0, st = S ? S.state : { phase: 'unconfigured' }, phase = st.phase;
    if (!configured) phase = 'unconfigured';
    else if (!online()) phase = 'offline';
    var waiting = n ? n + (n === 1 ? ' change' : ' changes') + ' waiting to upload' : '';
    var text = {
      unconfigured: 'Not connected to Supabase yet',
      offline: 'Offline' + (waiting ? ' · ' + waiting : ' · everything saved on this device'),
      syncing: 'Syncing…',
      synced: 'Synced at ' + (st.lastSync ? hhmm(st.lastSync) : '—') + (waiting ? ' · ' + waiting : ''),
      auth: 'Sign in again to sync' + (waiting ? ' · ' + waiting : ''),
      error: 'Sync problem' + (st.error ? ': ' + st.error : '') + (waiting ? ' · ' + waiting : ''),
      idle: st.lastSync ? 'Last synced ' + hhmm(st.lastSync) + (waiting ? ' · ' + waiting : '') : (waiting || 'Not synced yet')
    }[phase] || phase;
    return { phase: phase, text: text, n: n };
  }
  function syncBarHtml() {
    var i = syncInfo(), rej = S ? S.rejected().length : 0;
    return '<span class="dot"></span><span class="sync-text" id="sync-text">' + esc(i.text) + '</span>' +
      (rej ? '<a class="warn-link" href="#/sync">⚠ ' + rej + ' not accepted</a>' : '') +
      (i.phase === 'auth' ? '<button class="btn sm" data-act="relogin">Sign in</button>' : '') +
      '<button class="btn sm sec" data-act="sync-now" ' + (i.phase === 'syncing' ? 'disabled' : '') + '>⟳ Sync now</button>';
  }
  function updateSyncBar() { var b = document.getElementById('syncbar'); if (!b) return; var i = syncInfo(); b.className = 'syncbar st-' + i.phase; b.setAttribute('data-phase', i.phase); b.setAttribute('data-pending', i.n); b.innerHTML = syncBarHtml(); }

  function layout(title, body, bare) {
    applyTheme();
    var s = activeBrand(), lsrc = activeLogoSrc(), showHeaderLogo = lsrc && s.logo_mode !== 'watermark';
    // keep a just-shown message if the same page re-renders (e.g. fresh data arrived a moment later)
    var f = flashMsg || (lastFlash && lastFlash.hash === location.hash && Date.now() - lastFlash.t < 4000 ? lastFlash : null);
    if (flashMsg) lastFlash = { type: flashMsg.type, msg: flashMsg.msg, hash: location.hash, t: Date.now() };
    if (flashMsg) flashedNow = true;
    flashMsg = null; dirty = false;
    var nav = user && !bare ? navHtml() : '';
    document.body.classList.toggle('has-nav', !!nav);
    document.body.classList.remove('nav-open');
    var i = syncInfo();
    app.innerHTML = (bare ? '' : '<header class="topbar">' + (user && !isTopScreen() ? '<button type="button" class="back" data-act="back" id="app-back" aria-label="Back" title="Back">' + icon('chevronLeft') + '</button>' : '') +(user ? '<button class="menu" data-act="menu" aria-label="Menu">' + icon('menu') + '</button>' : '') +
      '<a class="brand" href="#/">' + (showHeaderLogo ? '<img class="logo' + (s.logo ? '' : ' default-logo') + '" src="' + esc(lsrc) + '" alt="logo">' : '') + '<span>' + esc(s.company_name) + '</span></a>' +
      (user ? '<div class="top-right">' + viewAsHtml() + '<span class="top-user" title="' + esc(user.email || '') + '"><span class="avatar">' + esc(initials(user.name)) + '</span><span class="top-name">' + esc(user.name) + '<small>' + (isAdmin() ? 'Admin' : (inLeaseMode() ? 'Company admin' : 'Driver / employee')) + '</small></span></span></div>' : '') + nav + '</header>' +
      (nav ? '<button type="button" id="nav-scrim" hidden aria-label="Close menu" data-act="menu-close"></button>' : '') +
      (user ? '<div id="syncbar" class="syncbar st-' + i.phase + '" data-phase="' + i.phase + '" data-pending="' + i.n + '">' + syncBarHtml() + '</div>' + companyBarHtml() : '')) +
      '<div class="page-scroll" id="page-scroll"><main class="' + (bare ? 'bare' : '') + '">' + (f ? '<div class="flash ' + esc(f.type) + '">' + esc(f.msg) + '</div>' : '') + body + '</main>' +
      (bare ? '' : '<footer>Fleet Manager (shared edition) · works offline, syncs when online · ' + (user ? esc(user.name) + ' (' + esc(user.role) + ') · <a href="#/bug/new" id="footer-bug">Report a bug</a>' : '') + '</footer>') + '</div>' +
      (nav ? tabBar() : '');
    if (S) hydrateFiles();
    if (window.FleetTimer) { FleetTimer.attach(user && !bare ? user.id : null, toast); timerLabels(); }
  }


  function openBugCount() {
    if (!S || !adminView()) return 0;
    return S.list('bug_reports').filter(function (r) { return r.status === 'open'; }).length;
  }
  function bugTitle(text) {
    var s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s) return 'Bug report';
    return s.length > 70 ? s.slice(0, 67) + '…' : s;
  }
  function deviceInfo() {
    return (navigator.userAgent || 'unknown') + ' · ' + (window.innerWidth || 0) + '×' + (window.innerHeight || 0);
  }
  function rememberBugFrom() {
    var p = parseHash().path;
    if (p === '/bug/new' || p === '/bugs' || /^\/bug\//.test(p)) return;
    try { sessionStorage.setItem('fleet-bug-from', location.hash || '#/'); } catch (e) { }
  }
  function bugFromPage(q) {
    if (q && q.from) return q.from;
    try { return sessionStorage.getItem('fleet-bug-from') || '#/'; } catch (e) { return '#/'; }
  }
  // ---------- the app files its own bug report (nothing shown to the person using it) ----------
  // Real breakages only: an uncaught error, an unhandled promise rejection, a sync that fails for a reason other than "no service"
  // or "signed out", and a record or photo the server refuses. The report is saved like any other (so it queues while offline) and is
  // marked "Auto:" with steps saying nobody typed it. Throttled on this device: the same problem once a day, at most 5 reports a day.
  var AUTO_BUG_KEY = 'fleet-autobug', AUTO_BUG_MAX = 5, autoBugBusy = false;
  var AUTO_BUG_LABEL = { error: 'App error', promise: 'App error (promise)', sync: 'Sync failed', rejected: 'Sync refused a record' };
  var AUTO_BUG_SKIP = /ResizeObserver loop|^script error\.?$|failed to fetch|networkerror|network request failed|network error|load failed|err_internet|timed? ?out|aborterror|offline|no connection/i;
  function isAutoBug(r) { return !!r && /^Auto: /.test(r.title || ''); }
  function autoBug(kind, message, detail) {
    if (autoBugBusy || !S || !user || !user.id) return;
    try {
      autoBugBusy = true;
      var msg = String(message == null ? '' : message).replace(/\s+/g, ' ').trim().slice(0, 300) || 'Unknown error';
      if (AUTO_BUG_SKIP.test(msg)) return;
      var key = kind + '|' + msg.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '#').replace(/\d+/g, '#'), day = today(), st = {};
      try { st = JSON.parse(localStorage.getItem(AUTO_BUG_KEY) || '{}') || {}; } catch (e) { st = {}; }
      if (st.day !== day) st = { day: day, n: 0, keys: {} };
      if (st.keys[key] || st.n >= AUTO_BUG_MAX) return;
      st.keys[key] = 1; st.n++; // remember before saving, so a repeat while saving can never double up
      try { localStorage.setItem(AUTO_BUG_KEY, JSON.stringify(st)); } catch (e) { }
      var stack = String(detail || '').split('\n').map(function (l) { return l.trim().slice(0, 200); }).filter(Boolean).slice(0, 6).join('\n');
      var label = AUTO_BUG_LABEL[kind] || 'App problem', title = 'Auto: ' + label + ' - ' + msg;
      S.save('bug_reports', {
        id: window.FleetSync.uuid(),
        reported_by: user.id,
        reporter_name: user.name,
        reporter_email: user.email || null,
        title: title.length > 90 ? title.slice(0, 87) + '…' : title,
        what_went_wrong: label + ': ' + msg + (stack ? '\n\nDetails (top lines):\n' + stack : ''),
        steps: 'Filed automatically by the app on this device. Nobody typed this report.\nKind: ' + kind + '\nDevice time: ' + new Date().toISOString() + '\nOnline: ' + (online() ? 'yes' : 'no') + '\nSigned-in role: ' + (user.role || '—'),
        page: location.hash || '#/',
        app_version: APP_VERSION,
        device: deviceInfo(),
        screenshot_path: null,
        status: 'open'
      }, 'insert').catch(function () { });
    } catch (e) { /* reporting a problem must never cause one */ } finally { autoBugBusy = false; }
  }
  window.addEventListener('error', function (e) {
    if (!e || e.target !== window) return; // a picture or script that did not load is not an app error
    if (e.filename && e.filename.indexOf(location.origin) !== 0) return; // browser extensions and other sites
    autoBug('error', (e.error && e.error.message) || String(e.message || '').replace(/^Uncaught (\w*Error: )?/, ''), (e.error && e.error.stack) || ((e.filename || '').replace(location.origin, '') + ':' + (e.lineno || 0) + ':' + (e.colno || 0)));
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    autoBug('promise', r && typeof r === 'object' ? (r.message || r.error_description || r.msg || JSON.stringify(r)) : r, r && r.stack);
  });
  function bugAddPhoto(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) { toast('Please choose a photo.'); return; }
    compressImage(file).then(function (blob) {
      if (BUG && BUG.file && BUG.file.url) try { URL.revokeObjectURL(BUG.file.url); } catch (e) { }
      BUG = { file: { blob: blob, url: URL.createObjectURL(blob) } };
      dirty = true;
      bugThumbs();
    }).catch(function (e) { toast(e.message); });
  }
  function bugThumbs() {
    var el = document.getElementById('bug-thumbs'); if (!el) return;
    el.innerHTML = (BUG && BUG.file) ? '<span class="thumb-wrap"><img class="thumb" src="' + BUG.file.url + '" alt="screenshot"><button type="button" class="thumb-x" data-act="bug-photo-remove" aria-label="Remove photo">✕</button></span>' : '';
  }
  // Email is off for now (send-bug-report is written but not deployed); a report is "sent" once it is saved for the admin.
  function bugMailStatus(r) {
    if (S.outbox['bug_reports:' + r.id] || (r.screenshot_path && S.pendingFiles().indexOf(r.screenshot_path) >= 0)) {
      return 'Saved on this device. It will be sent when you are back online.';
    }
    if (isAutoBug(r)) return 'Filed automatically by the app. It is in the Bug reports list.';
    return 'Sent. Thank you, it is in the Bug reports list.';
  }

  // ---------- navigation (sections) ----------
  function initials(n) { return String(n || '?').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join(''); }
  function navItemOn(href, h) {
    var path = h.split('?')[0];
    var on = h === href || (href.indexOf('?') < 0 && href !== '#/' && path === href);
    if (href === '#/loads' && /^#\/load(\/|$)/.test(path)) on = true;
    if (href === '#/load-rates' && /^#\/load-(rates|rate|lane|axle)(\/|$)/.test(path)) on = true;
    if (href === '#/my-pay' && /^#\/my-pay/.test(path)) on = true;
    if (href === '#/my-income' && /^#\/my-income/.test(path)) on = true;
    if (href === '#/driver-pay' && /^#\/driver-pay/.test(path)) on = true;
    if (href === '#/bugs' && /^#\/bug\//.test(path) && path !== '#/bug/new') on = true;
    if (href === '#/bug/new' && path === '#/bug/new') on = true;
    return on;
  }
  function navLinkHtml(it, h) {
    if (it.html) return it.html;
    var on = navItemOn(it.href, h);
    return '<a href="' + it.href + '"' + (on ? ' class="on"' : '') + (it.id ? ' id="' + it.id + '"' : '') + '>' + icon(it.ic || 'chevron') + '<span class="nav-t">' + esc(it.text) + '</span>' + (it.count ? ' <span class="nav-n">' + it.count + '</span>' : '') + '</a>';
  }
  function navItem(href, text, count, id, ic) { return { href: href, text: text, count: count || 0, id: id || '', ic: ic || 'file' }; }
  // Same items the side menu shows for this role. Landing pages reuse this list (no counts).
  function navSections() {
    var A = adminView(), n = SF ? SF.navCounts() : {}, bg = BD ? BD.myGaps() : 0;
    var secs = [];
    secs.push({ id: 'home', title: 'Home', drop: false, items: [navItem('#/', A ? 'Dashboard' : 'Home', n.todo, 'nav-home', A ? 'dashboard' : 'home')] });
    if (A) secs.push({ id: 'loads', title: 'Loads & Billing', drop: true, items: [navItem('#/loads', 'Load tickets', 0, 'nav-loads', 'fileText'), navItem('#/load-rates', 'Rates', 0, 'nav-load-rates', 'settings'), navItem('#/driver-pay', 'Driver pay', 0, 'nav-driver-pay', 'fileText')] });
    if (!A) secs.push({ id: 'my-work', title: 'My work', drop: true, items: [navItem('#/loads', 'My load tickets', 0, 'nav-loads', 'fileText'), navItem('#/my-pay', 'My pay', 0, 'nav-my-pay', 'fileText'), navItem('#/my-income', 'My income', 0, 'nav-my-income', 'chart')] });
    if (!A && isLeaseAdmin()) secs.push({ id: 'lease', title: inLeaseMode() ? leaseCompany(user.id).company_name : 'My fleet (lease admin)', drop: true, items: [navItem('#/lease', 'Fleet dashboard', 0, 'nav-lease', 'dashboard'), navItem('#/units?own=1', 'My fleet units', 0, 'nav-lease-units', 'truck'), navItem('#/lease/loads', 'Loads & revenue', 0, 'nav-lease-loads', 'chart'), navItem('#/workorders', 'Work orders', 0, 'nav-lease-wo', 'wrench'), navItem('#/rm-history', 'Maint. history', 0, 'nav-lease-rmh', 'clock'), navItem('#/lease/drivers', 'Drivers & pay', 0, 'nav-lease-drivers', 'users'), navItem('#/lease/settings', 'Company branding', 0, 'nav-lease-settings', 'settings'), navItem('#/lease-log', 'Change log', 0, 'nav-lease-log', 'list')] });
    secs.push({ id: 'equipment', title: 'Equipment', drop: true, items: A ? [navItem('#/units', 'Units', 0, '', 'truck'), navItem('#/binders', 'Binders', 0, 'nav-binders', 'binder'), navItem('#/inspections', 'Inspections', 0, '', 'clipboard'), navItem('#/?cat=maintenance', 'Maintenance', 0, '', 'wrench'), navItem('#/repairs', 'Repairs needed', 0, 'nav-repairs', 'wrench'), navItem('#/workorders', 'Work orders', 0, 'nav-workorders', 'wrench'), navItem('#/shop-inventory', 'Shop inventory', 0, 'nav-shop-inv', 'file'), navItem('#/service-schedules', 'Service schedules', 0, 'nav-ss', 'calendar'), navItem('#/rm-history', 'Repairs & maintenance history', 0, 'nav-rmh', 'clock'), navItem('#/inspections?defects=1', 'Defects', 0, '', 'alert'),
      navItem('#/equipment', 'Current equipment', 0, '', 'trailer'), navItem('#/pretrip?kind=pre_trip', 'Pre-trip', 0, '', 'checkCircle'), navItem('#/portal', 'My units', 0, '', 'home')]
      : [navItem('#/pretrip?kind=pre_trip', 'Pre-trip', 0, '', 'checkCircle'), navItem('#/binders', 'My binders', bg, 'nav-binders', 'binder'), navItem('#/inspections', 'Inspections', 0, '', 'clipboard'), navItem('#/units', 'Units', 0, '', 'truck'), navItem('#/repairs', 'Repairs needed', 0, 'nav-repairs', 'wrench'), navItem('#/workorders', 'Work orders', 0, 'nav-workorders', 'wrench'), navItem('#/service-schedules', 'Service schedules', 0, 'nav-ss', 'calendar'), navItem('#/rm-history', 'Repairs & maintenance history', 0, 'nav-rmh', 'clock'), navItem('#/dashboard', 'Expiries', 0, '', 'calendar')] });
    secs.push({ id: 'safety', title: 'Safety', drop: true, items: [navItem('#/library?cat=policy', 'Policies', n.policy, '', 'book'), navItem('#/library?cat=procedure', 'Safe job procedures', n.procedure, '', 'list'), navItem('#/meetings', 'Safety meetings', 0, '', 'users'),
      navItem('#/flha', 'Hazard assessments', 0, '', 'hardhat'), navItem('#/incidents', 'Incidents', n.incidents, '', 'siren'), navItem('#/actions', 'Corrective actions', n.actions, '', 'target'), navItem('#/bulletins', 'Bulletins', n.bulletins, '', 'megaphone'), navItem('#/sds', 'SDS (WHMIS)', 0, '', 'flask'), navItem('#/legislation', 'Legislation', 0, '', 'globe')] });
    secs.push({ id: 'people', title: 'People', drop: true, items: A ? [navItem('#/workers', 'Workers', 0, '', 'users'), navItem('#/tickets', 'Tickets & certificates', n.tickets, '', 'award'), navItem('#/training', 'Training', n.training, '', 'shield'), navItem('#/wallet-cards/admin', 'Wallet cards', n.wallet, 'nav-wallet', 'wallet'), navItem('#/compliance', 'Compliance', 0, '', 'chart')]
      : [navItem('#/me', 'My safety file', 0, '', 'user'), navItem('#/tickets', 'My tickets', n.tickets, '', 'award'), navItem('#/training', 'Training', n.training, '', 'shield'), navItem('#/wallet-cards', 'Wallet', n.wallet, 'nav-wallet', 'wallet')] });
    var adminItems = (A ? [navItem('#/users', 'Users', 0, '', 'users'), navItem('#/lease-log', 'Lease admin changes', 0, 'nav-lease-log', 'list'), navItem('#/settings', 'Settings', 0, '', 'settings'), navItem('#/bugs', 'Bug reports', openBugCount(), 'nav-bugs', 'alert')] : []).concat([navItem('#/bug/new', 'Report a bug', 0, 'nav-bug-new', 'flag'), navItem('#/sync', 'Sync', 0, '', 'sync'), navItem('#/account', 'My account', 0, '', 'user'),
      { html: '<button class="linkbtn" data-act="timer-toggle" id="nav-timer">' + icon('clock') + '<span class="nav-t">' + timerLabel() + '</span></button>' },
      { html: '<button class="linkbtn" data-act="logout">' + icon('logout') + '<span class="nav-t">Log out</span></button>' }]);
    secs.push({ id: 'admin', title: A ? 'Admin' : 'App', drop: true, items: adminItems });
    return secs;
  }
  function navHtml() {
    var h = location.hash || '#/';
    var path = h.split('?')[0];
    var html = navSections().map(function (sec) {
      var links = sec.items.map(function (it) { return navLinkHtml(it, h); });
      if (!sec.drop) return '<div class="nav-sec"><div class="nav-h">' + esc(sec.title) + '</div>' + links.join('') + '</div>';
      var open = path === '#/cat/' + sec.id || sec.items.some(function (it) { return it.href && navItemOn(it.href, h); });
      return '<details class="nav-sec nav-drop" data-cat="' + esc(sec.id) + '"' + (open ? ' open' : '') + '>' +
        '<summary class="nav-h"><a class="nav-h-go" href="#/cat/' + esc(sec.id) + '">' + esc(sec.title) + '</a>' +
        '<button type="button" class="nav-h-chev" data-act="nav-drop" aria-expanded="' + (open ? 'true' : 'false') + '" aria-label="Show or hide ' + esc(sec.title) + ' items"></button></summary>' +
        links.join('') + '</details>';
    }).join('');
    return '<nav id="nav" aria-label="Main menu">' + viewAsHtml('nav') + html + '</nav>';
  }
  // phones: bottom tab bar with the most used pages (full menu under "Menu")
  function tabBar() {
    var A = adminView(), h = (location.hash || '#/').split('?')[0], n = SF ? SF.navCounts() : {};
    var T = function (href, text, ic, id, count) { var base = href.split('?')[0]; var on = base === h || (href === '#/' && (h === '#/' || h === '')) || (base === '#/wallet-cards' && h.indexOf('#/wallet-cards') === 0) || (base === '#/workorders' && (h.indexOf('#/workorder') === 0)) || (base === '#/cat/safety' && h === '#/cat/safety'); return '<a href="' + href + '" class="tab' + (on ? ' on' : '') + '"' + (id ? ' id="' + id + '"' : '') + '>' + icon(ic) + '<span>' + esc(text).replace('\n', '<br>') + '</span>' + (count ? '<i class="tab-n">' + count + '</i>' : '') + '</a>'; };
    var LM = !A && inLeaseMode();
    return '<div class="tabbar tabbar-7 no-print" role="navigation" aria-label="Quick menu">' + (A ? T('#/', 'Dashboard', 'dashboard') + T('#/units', 'Units', 'truck') + T('#/binders', 'Binders', 'binder', 'tab-binders') + T('#/loads', 'Loads', 'fileText', 'tab-loads') + T('#/cat/safety', 'Safety', 'shield', 'tab-safety') + T('#/workorders', 'Work\norders', 'wrench', 'tab-workorders')
      : LM ? T('#/lease', 'Dashboard', 'dashboard') + T('#/units?own=1', 'Units', 'truck') + T('#/binders', 'Binders', 'binder', 'tab-binders') + T('#/lease/loads', 'Loads', 'fileText', 'tab-loads') + T('#/lease/drivers', 'Drivers', 'users', 'tab-lease-drivers') + T('#/lease/settings', 'Brand', 'settings', 'tab-lease-settings')
      : T('#/', 'Home', 'home', '', n.todo) + T('#/wallet-cards', 'Wallet', 'wallet', 'tab-wallet', n.wallet) + T('#/pretrip?kind=pre_trip', 'Pre-trip', 'checkCircle') + T('#/loads', 'Loads', 'fileText', 'tab-loads') + T('#/cat/safety', 'Safety', 'hardhat', 'tab-safety') + T('#/workorders', 'Work\norders', 'wrench', 'tab-workorders')) +
      '<button class="tab" data-act="menu">' + icon('menu') + '<span>Menu</span></button></div>';
  }

  // ---------- pages ----------
  var pages = {};
  pages.cat = function (q, id) {
    var sec = navSections().filter(function (s) { return s.id === id && s.drop; })[0];
    if (!sec) { flash('err', 'That menu was not found.'); return go('#/'); }
    var tiles = sec.items.filter(function (it) { return it.href; }).map(function (it) {
      return '<a class="cat-tile" href="' + it.href + '">' + icon(it.ic || 'file', 'cat-ic') + '<span>' + esc(it.text) + '</span></a>';
    }).join('');
    layout(sec.title, '<h1>' + esc(sec.title) + '</h1><div class="cat-grid" id="cat-landing">' + tiles + '</div>');
  };
  function brandBlock() { var s = DB.settings; return '<div class="login-logo">' + (logoSrc() ? '<img src="' + esc(logoSrc()) + '" alt="logo"><br>' : '') + '<h1>' + esc(s.company_name) + '</h1><div class="muted">Fleet Manager</div></div>'; }
  pages.setup = function () {
    layout('Setup needed', '<div class="card">' + brandBlock() + '<h2>One-time setup needed</h2><p>This copy of the app is not connected to a database yet.</p><ol class="steps">' +
      '<li>Create a free project at <a href="https://supabase.com" target="_blank" rel="noopener">supabase.com</a>.</li><li>Run <code>supabase/schema.sql</code> in its SQL Editor.</li>' +
      '<li>Open <code>js/config.js</code> and paste the Project URL and the <b>anon / publishable</b> key.</li><li>Upload the folder again (or reload) and open the app.</li></ol><p class="muted">Full steps are in README.md.</p></div>', true);
  };
  pages.login = function (q) {
    var cached = S && S.meta.identity;
    layout('Log in', '<div class="card">' + brandBlock() +
      (!online() ? '<div class="flash warn">You are offline. The first sign-in on a phone or computer needs service; after that the app works offline.</div>' : '') +
      '<form data-form="login" class="grid" style="grid-template-columns:1fr">' + field('Email', 'email', (cached && cached.email) || q.email || '', { type: 'email', required: true, extra: 'autocomplete="username" autocapitalize="none"' }) +
      field('Password', 'password', '', { type: 'password', required: true, extra: 'autocomplete="current-password"' }) + '<button>Log in</button></form>' +
      '<div class="actions" style="justify-content:space-between"><a href="#/signup">Create an account</a><a href="#/forgot" id="forgot-password-link">Forgot password?</a></div></div>' +
      '<p class="muted" style="text-align:center">Data is shared with your team and kept on this device so it works without service.</p>', true);
  };
  pages.signup = function () {
    layout('Create account', '<div class="card">' + brandBlock() + '<h2 style="margin-top:0">Create an account</h2>' +
      '<form data-form="signup" class="grid" style="grid-template-columns:1fr">' + field('Full name', 'name', '', { required: true }) + field('Email', 'email', '', { type: 'email', required: true, extra: 'autocapitalize="none"' }) +
      field('Password (min 8)', 'password', '', { type: 'password', required: true, extra: 'minlength="8" autocomplete="new-password"' }) + '<button>Create account</button></form>' +
      '<p class="muted">The very first account becomes the admin. Everyone else can use the app once an admin approves them (or right away if an admin added their email first).</p><a href="#/">Back to log in</a></div>', true);
  };
  pages.forgot = function () {
    layout('Reset password', '<div class="card">' + brandBlock() + '<h2 style="margin-top:0">Forgot password</h2>' +
      '<form data-form="forgot" class="grid" style="grid-template-columns:1fr">' + field('Email', 'email', '', { type: 'email', required: true, extra: 'autocomplete="username" autocapitalize="none"' }) +
      '<button>Email me a reset link</button></form>' +
      '<p class="muted">You will get an email with a link. Open it on this phone and choose a new password — a chat preview will not use it up. The link works once and expires, so use the newest email. No email after a few minutes? Check Junk or Spam, or ask Chad (admin) for a sign-in link.</p>' +
      '<p><a href="#/">Back to log in</a></p></div>', true);
  };
  pages.pending = function (q) {
    layout('Waiting for approval', '<div class="card">' + brandBlock() + '<h2>Waiting for approval</h2><p>Your account <b>' + esc(q.email || '') + '</b> was created. An admin needs to approve it in <b>Users</b> before you can see the fleet.</p>' +
      '<div class="actions"><button data-act="recheck">Check again</button><button class="sec" data-act="logout">Log out</button></div></div>', true);
  };
  pages.signinLink = function (q) {
    var th = String((q && (q.th || q.t)) || '').trim();
    var typ = String((q && q.type) || 'magiclink').toLowerCase();
    var email = String((q && q.email) || '').trim();
    var isReset = typ === 'recovery';
    var body = '<div class="card" id="signin-link-page">' + brandBlock() +
      '<h2 style="margin-top:0">' + (isReset ? 'Reset your password' : 'Sign in') + '</h2>';
    if (!th) {
      body += '<div class="flash err">This sign-in link is missing its code. Ask for a new one.</div><p><a href="#/">Back to log in</a></p></div>';
    } else {
      body += '<p>Chat previews cannot sign you in. Tap the button to open the fleet app' +
        (isReset ? ' — then you will choose a new password' : '') + '.</p>' +
        (email ? '<p class="muted">Signing in as ' + esc(email) + '</p>' : '') +
        '<div class="actions"><button type="button" class="btn" id="signin-link-tap" data-act="signin-link-tap" data-th="' + esc(th) + '" data-type="' + esc(typ) + '">Tap to sign in</button></div></div>';
    }
    layout(isReset ? 'Reset password' : 'Sign in', body, true);
  };

  function prettyDay(iso) {
    var x = (iso || today()).slice(0, 10), p = x.split('-');
    if (p.length !== 3) return x;
    return new Date(+p[0], +p[1] - 1, +p[2]).toLocaleDateString('en-CA', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function dashTile(t) {
    var kind = t.cls && t.cls.indexOf('t-') === 0 ? 'todo-tile ' + t.cls : 'stat ' + (t.cls || '');
    var icCls = (t.cls && t.cls.indexOf('t-') === 0) ? 'tile-ic' : 'stat-ic';
    return '<a class="' + kind + ' dash-row" href="' + t.href + '"' + (t.id ? ' id="' + t.id + '"' : '') + '>' +
      icon(t.ic, icCls) + '<span class="dash-copy"><span class="dash-name">' + esc(t.title) + '</span>' +
      (t.sub ? '<span class="tile-sub">' + esc(t.sub) + '</span>' : '') + '</span>' +
      '<b' + (t.valCls ? ' class="' + t.valCls + '"' : '') + '>' + esc(String(t.val)) + '</b></a>';
  }
  function dashGroup(title, tiles, extra) {
    return '<h2 class="dash-h">' + title + (extra || '') + '</h2><div class="dash-grid">' + tiles.map(dashTile).join('') + '</div>';
  }
  function tileUrgent(t) {
    var c = ' ' + String((t && t.cls) || '') + ' ';
    if (/ (s-expired|s-dnd|s-inc|t-due) /.test(c)) return 'bad';
    if (/ (s-window1|s-window2|s-defects|s-ca|s-people|s-missing|s-binder|t-info) /.test(c)) return 'soon';
    return '';
  }
  function sectionFlag(tiles) {
    var bad = 0, soon = 0;
    (tiles || []).forEach(function (t) { var u = tileUrgent(t); if (u === 'bad') bad++; else if (u === 'soon') soon++; });
    if (bad) return '<span class="sec-flag bad">' + bad + ' need attention</span>';
    if (soon) return '<span class="sec-flag soon">' + soon + ' due soon</span>';
    return '';
  }
  function dashSection(title, main, more, opts) {
    opts = opts || {};
    var flag = sectionFlag(more);
    var html = '<section class="dash-sec"' + (opts.id ? ' id="' + opts.id + '"' : '') + '><h2 class="dash-h">' + title + flag + (opts.extra || '') + '</h2>' +
      '<div class="dash-grid dash-main' + (opts.gridClass ? ' ' + opts.gridClass : '') + '"' + (opts.gridId ? ' id="' + opts.gridId + '"' : '') + '>' + (main || []).map(dashTile).join('') + '</div>';
    if (more && more.length) {
      html += '<details class="dash-more"' + (opts.moreId ? ' id="' + opts.moreId + '"' : '') + '><summary class="dash-more-sum"><span>More</span><span class="muted">' + more.length + '</span>' + flag + '</summary>' +
        '<div class="dash-grid dash-more-grid">' + more.map(dashTile).join('') + '</div></details>';
    }
    return html + '</section>';
  }
  function adminBlock() {
    if (!adminView()) return '';
    var n = openBugCount();
    return '<section class="admin-block" id="admin-block"><div class="admin-h">Administration</div><div class="admin-grid">' +
      '<a class="admin-pill" href="#/users">' + icon('users') + '<span>Users</span></a>' +
      '<a class="admin-pill" href="#/settings">' + icon('settings') + '<span>Settings</span></a>' +
      '<a class="admin-pill" href="#/bugs">' + icon('alert') + '<span>Bug reports</span>' + (n ? ' <span class="nav-n">' + n + '</span>' : '') + '</a>' +
      '<a class="admin-pill" href="#/lease-log">' + icon('list') + '<span>Lease changes</span></a>' +
      '</div></section>';
  }
  function dashLinks() {
    return '<p class="dash-links"><a href="#/sync">Sync</a><a href="#/account">My account</a><a href="#/bug/new">Report a bug</a></p>';
  }
  function dashTone(n, bad, warn, ok) {
    if (n > 0 && bad) return bad;
    if (n > 0 && warn) return warn;
    return ok || 's-ok';
  }
  function itemBits(items, n) {
    return items.slice(0, n || 3).map(function (i) { return unitNo(i.unit.id) + ' ' + i.kind; }).join(', ');
  }
  // Tile click-through: a short "why you are here" line, and a link to the exact deficient record(s).
  function tileWhy(html, allHref, allLabel) {
    return '<div class="flash warn tile-why" id="tile-why">' + html + (allHref ? ' <a href="' + allHref + '">' + esc(allLabel || 'Show all') + '</a>' : '') + '</div>';
  }
  function remKey(i) { return i.cat === 'document' ? 'd:' + i.kind : 'm:' + (i.schedule && i.schedule.id); }
  function remHref(list, fallback) {
    var ids = []; list.forEach(function (i) { if (ids.indexOf(i.unit.id) < 0) ids.push(i.unit.id); });
    return ids.length === 1 ? '#/unit/' + ids[0] + '?focus=' + list.map(remKey).join(',') : fallback;
  }
  function myUnitList() {
    var picked = equipUnits(myEquip()).map(function (id) { return S.get('units', id); }).filter(Boolean);
    return picked.concat(DB.units.filter(function (u) { return u.driver_id === user.id && u.status !== 'sold' && picked.indexOf(u) < 0; })
      .sort(byUnitType));
  }
  function moneyShort(v) {
    return '$' + (Math.round((+v || 0) * 100) / 100).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function n2short(v) {
    v = +v || 0;
    return (Math.round(v * 100) / 100).toLocaleString('en-CA', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  function dashReminders(q) {
    var w = windows(), items = reminders().filter(function (i) { return maintUnitInScope(i.unit, q && q.mv); }), t = today();
    var count = function (l) { return items.filter(function (i) { return i.level === l; }).length; };
    var cat = q.cat === 'document' || q.cat === 'maintenance' ? q.cat : null;
    var lvls = String(q.level || '').split(',').filter(function (l) { return ['expired', 'window1', 'window2', 'unknown'].indexOf(l) >= 0; });
    // a category tile counts every unit item that is not OK (including missing dates), so its list shows the same items
    var show = lvls.length ? lvls : (cat ? ['expired', 'window1', 'window2', 'unknown'] : ['expired', 'window1', 'window2']);
    var mineIds = q.mine === '1' ? myUnitList().map(function (u) { return u.id; }) : null;
    var list = items.filter(function (i) { return show.indexOf(i.level) >= 0 && (!cat || i.cat === cat) && (!mineIds || mineIds.indexOf(i.unit.id) >= 0); });
    var why = (q.level || q.cat || q.mine) ? tileWhy(esc('Showing ' + list.length + (list.length === 1 ? ' item' : ' items') + (mineIds ? ' on your units' : '') + ' that ' + (list.length === 1 ? 'is ' : 'are ') +
      (lvls.length ? lvls.map(function (l) { return levelLabel(l, w).toLowerCase().replace('due ≤ ', 'due within ').replace(' days', ' days'); }).join(' or ') : cat === 'maintenance' ? 'overdue, due soon or missing a service date' : 'expired, due soon or missing a date') + '.'), '#/dashboard?upcoming=1', 'Show all upcoming') : '';
    var b = function (h, l, on) { return '<a class="btn sm ' + (on ? '' : 'sec') + '" href="' + h + '">' + l + '</a>'; };
    var title = cat === 'maintenance' ? 'Maintenance' : (cat === 'document' ? 'Insurance, registration &amp; CVIP' : 'Expiries &amp; maintenance');
    layout(q.level || q.cat ? title : 'Reminders', '<div class="page-head"><div><div class="eyebrow">' + (adminView() ? 'Dashboard' : 'Expiries') + ' · ' + esc(activeBrand().company_name) + '</div><h1>Reminders <span class="muted">as of ' + t + '</span></h1></div></div>' + maintScopeBar('#/dashboard', q) + why +
      '<div class="actions">' + b('#/dashboard?upcoming=1', 'All upcoming', !cat && show.length > 1) + b('#/?cat=document', 'Insurance / Reg / CVIP', cat === 'document') + b('#/?cat=maintenance', 'Maintenance', cat === 'maintenance') +
      b('#/?level=unknown', 'Missing dates (' + count('unknown') + ')', q.level === 'unknown') + '<details class="more-menu"><summary class="btn sm sec">More</summary><div class="more-panel"><button class="btn sm sec" data-act="csv-expiries">⬇ Export CSV</button>' +
      (cat === 'maintenance' && RH && user ? RH.button('sm sec', 'History').replace('id="rmh-btn"', 'id="rmh-dash-btn"') : '') + '</div></details></div>' +
      (cat === 'maintenance' ? '<div class="dash-grid" id="maint-tiles">' + dashTile(repairsTile()) +
        (RH && user ? dashTile({ id: 'tile-rm-history', ic: 'clock', cls: '', val: DB.logs.length, title: 'Repairs & maintenance history', sub: 'Everything done on every unit' + (adminView() ? ', with the invoices' : ''), href: '#/rm-history' }) : '') + '</div>' : '') +
      '<div class="card">' + reminderTable(list, w, true) + '</div><p class="muted">Maintenance is flagged by date (' + w.w1 + '/' + w.w2 + ' days) or distance (' + km(w.k1) + ' / ' + km(w.k2) + ' remaining), whichever comes first. Sold units are excluded.</p>');
  }

  function dashTiles(q) {
    q = q || {};
    var w = windows(), items = reminders().filter(function (i) { return !isLeaseUnit(i.unit); }), t = today(), units = DB.units.filter(function (u) { return !isLeaseUnit(u); });
    var dashYear = /^\d{4}$/.test(q.year || '') ? q.year : t.slice(0, 4);
    var of = function (l) { return items.filter(function (i) { return i.level === l; }); };
    var ofCat = function (c) { return items.filter(function (i) { return i.cat === c && i.level !== 'ok'; }); };
    var expired = of('expired'), w1 = of('window1'), w2 = of('window2'), missing = of('unknown');
    var docs = ofCat('document'), maint = ofCat('maintenance');
    var inService = units.filter(function (u) { return u.status !== 'sold'; });
    var trucks = inService.filter(function (u) { return u.type === 'truck'; }).length;
    var light = inService.filter(function (u) { return u.type === 'light'; }).length;
    var trailers = inService.filter(function (u) { return u.type === 'trailer'; }).length;
    var defs = openDefects(), major = defs.filter(function (d) { return d.severity === 'major'; });
    var dnd = units.filter(function (u) { return u.status !== 'sold' && doNotDrive(u.id); });
    var nopt = DB.settings.hide_no_pretrip ? null : noPretripToday();
    var dndMajor = dnd.length === 1 ? openDefects(dnd[0].id).filter(function (d) { return d.severity === 'major'; }) : [];
    var dndHref = dnd.length === 1 ? (dndMajor.length === 1 ? '#/defect/' + dndMajor[0].id + '?from=repairs' : '#/repairs?unit=' + dnd[0].id) : '#/units?dnd=1';
    var defUnits = defs.map(function (d) { return d.unit_id; }).filter(function (x, n, a) { return a.indexOf(x) === n; });
    var defHref = defs.length === 1 ? '#/defect/' + defs[0].id + '?from=repairs' : defUnits.length === 1 ? '#/repairs?unit=' + defUnits[0] : '#/inspections?defects=1';
    var gapUnits = BD ? inService.filter(function (u) { return BD.gaps(u).length; }) : [];
    var todayEq = equipRows().filter(function (e) { return isToday(e.selected_at) && equipUnits(e).length; });
    var loads = LT ? LT.monthSum() : { n: 0, m3: 0, amt: 0 };
    var yearLoads = LT && LT.yearSum ? LT.yearSum(null, dashYear) : { n: 0, m3: 0, amt: 0 };
    var yearChoices = LT && LT.yearsWithTickets ? LT.yearsWithTickets() : [+t.slice(0, 4), +t.slice(0, 4) - 1];
    var st = SF && SF.dashStats ? SF.dashStats() : null;
    var dueSoon = w1.concat(w2);
    var fleetMain = [
      { id: 'tile-expired', ic: 'alert', cls: dashTone(expired.length, 's-expired'), val: expired.length, title: 'Expired / overdue', sub: expired.length ? itemBits(expired) : 'Nothing expired', href: remHref(expired, '#/?level=expired') },
      { id: 'tile-w1', ic: 'clock', cls: dashTone(dueSoon.length, 's-window1'), val: dueSoon.length, title: 'Due soon', sub: w1.length + ' within ' + w.w1 + ' days, ' + w2.length + ' within ' + w.w2 + ' days', href: remHref(dueSoon, '#/?level=window1,window2') },
      { id: 'tile-missing', ic: 'search', cls: dashTone(missing.length, 's-missing'), val: missing.length, title: 'Missing dates', sub: missing.length ? itemBits(missing) : 'Every unit has dates on file', href: remHref(missing, '#/?level=unknown') },
      { id: 'tile-units', ic: 'truck', cls: 's-units', val: inService.length, title: 'Units in service', sub: trucks + ' trucks · ' + light + ' light duty · ' + trailers + ' trailers', href: '#/units' },
      { id: 'tile-maint', ic: 'wrench', cls: dashTone(maint.filter(function (i) { return i.level === 'expired'; }).length, 's-expired', 's-window1'), val: maint.length, title: 'Maintenance due', sub: maint.length ? itemBits(maint) : 'No maintenance due', href: remHref(maint, '#/?cat=maintenance') }
    ];
    var fleetMore = [
      { id: 'tile-dnd', ic: 'stop', cls: dashTone(dnd.length, 's-dnd'), val: dnd.length, title: 'Do not drive', sub: dnd.length ? dnd.map(function (u) { return u.unit_number + ' — ' + openDefects(u.id).filter(function (d) { return d.severity === 'major'; }).map(function (d) { return d.item_label; }).join(', '); }).join('; ') : 'No units flagged', href: dndHref },
      { id: 'tile-defects', ic: 'alert', cls: dashTone(defs.length, 's-defects'), val: defs.length, title: 'Open defects', sub: defs.length ? (major.length + ' major, ' + (defs.length - major.length) + ' minor') : 'No open defects', href: defHref },
      { id: 'tile-binder', ic: 'binder', cls: dashTone(gapUnits.length, 's-binder'), val: gapUnits.length, title: 'Units with binder gaps', sub: gapUnits.length ? gapUnits.map(function (u) { return u.unit_number; }).join(', ') + ' missing papers' : 'Required paperwork is on file', href: (BD && BD.tileHref ? BD.tileHref('admin') : '#/binders') },
      { id: 'tile-current', ic: 'trailer', cls: 's-equip', val: todayEq.length, title: 'Current equipment', sub: todayEq.length ? todayEq.length + ' driver' + (todayEq.length === 1 ? '' : 's') + ' running today' : 'No one has picked equipment today', href: '#/equipment' },
      { id: 'tile-shop-inv', ic: 'file', cls: '', val: 'Open', valCls: 'lbl', title: 'Shop inventory', sub: 'Parts bought, not on a unit yet', href: '#/shop-inventory' }
    ];
    if (nopt) {
      fleetMore.push({ id: 'no-pretrip', ic: 'clipboard', cls: dashTone(nopt.length, 's-window1'), val: nopt.length, title: 'No pre-trip today', sub: nopt.length ? (nopt.map(function (u) { return u.unit_number; }).join(', ') + (nopt.basis === 'picked' ? ' · Units drivers picked today' : ' · no driver has picked equipment today')) : (nopt.basis === 'picked' ? 'Every unit picked today has a pre-trip' : 'Every active unit has a pre-trip today'), href: nopt.length === 1 ? '#/unit/' + nopt[0].id : '#/inspections?pretrip=missing' });
    }
    if (DS) { var dsTile = DS.tile(); if (dsTile) fleetMore.push(dsTile); }
    var peopleMain = [], peopleMore = [];
    if (st) {
      peopleMain = [
        { id: 'tile-workers', ic: 'users', cls: st.wkNeed ? 's-window1' : 's-ok', val: st.workers, title: 'Workers', sub: st.wkNeed ? st.wkNeed + ' with missing or expired items' : 'Tickets, pictures and signatures all on file', href: st.wkHref },
        { id: 'tile-incidents', ic: 'siren', cls: dashTone(st.inc, 's-inc'), val: st.inc, title: 'Open incidents', sub: st.incSub || (st.inc ? 'Open incidents' : 'None open'), href: st.incHref },
        { id: 'tile-people', ic: 'award', cls: dashTone(st.ticketsExp, 's-expired', 's-people'), val: st.tickets, title: 'Tickets / licences', sub: st.ticketSub || (st.tickets ? 'Expired or due soon' : 'All current'), href: st.peopleHref }
      ];
      peopleMore = [
        { id: 'tile-actions', ic: 'target', cls: st.cas ? 's-ca' : 's-ok', val: st.cas, title: 'Open corrective actions', sub: st.overdue ? st.overdue + ' overdue' : (st.cas ? 'None overdue' : 'None open'), href: st.actHref },
        { id: 'tile-mine', ic: 'checkCircle', cls: dashTone(st.mine, 's-window1'), val: st.mine, title: 'Things for you to do', sub: st.mineSub || (st.mine ? 'Items waiting for you' : 'You’re caught up'), href: st.mineHref }
      ];
    }
    var billMain = [
      { id: 'tile-loads', ic: 'fileText', cls: 's-loads', val: loads.n, title: 'Load tickets this month', sub: n2short(loads.m3) + ' m³' + (loads.amt ? ' · ' + moneyShort(loads.amt) + ' billed' : '') + (LT && LT.sepTileText && LT.sepTileText() ? ' · ' + LT.sepTileText() : ''), href: '#/loads?month=' + t.slice(0, 7) },
      { id: 'tile-driver-pay', ic: 'fileText', cls: 's-loads', val: 'Open', valCls: 'lbl', title: 'Driver pay', sub: 'Statements for each driver', href: '#/driver-pay' }
    ];
    var billMore = [
      { id: 'tile-loads-year', ic: 'fileText', cls: 's-loads', val: yearLoads.n, title: 'Load tickets in ' + dashYear, sub: n2short(yearLoads.m3) + ' m³' + (yearLoads.amt ? ' · ' + moneyShort(yearLoads.amt) + ' billed' : ''), href: '#/loads?year=' + dashYear + '&month=all' },
      { id: 'tile-rates', ic: 'settings', cls: '', val: 'Open', valCls: 'lbl', title: 'Rates', sub: 'Customer cards, lanes and FSC', href: '#/load-rates' }
    ];
    var yearPick = '<form data-form="dash-year" class="filters" id="dash-year-filter"><label>Year<select name="year">' + yearChoices.map(function (y) { return '<option value="' + y + '"' + (String(y) === String(dashYear) ? ' selected' : '') + '>' + y + '</option>'; }).join('') + '</select></label> <button class="btn sm">Show</button></form>';
    layout('Dashboard', '<h1>' + icon('dashboard') + ' Dashboard</h1><p class="page-lead">Reminders as of ' + prettyDay(t) + '</p>' +
      (units.length === 0 ? '<div class="flash warn">No units yet. <a href="#/units/new">Add your first unit</a> or load EXAMPLE data in <a href="#/settings">Settings</a>.</div>' : '') +
      adminBlock() +
      dashSection('Fleet', fleetMain, fleetMore, { moreId: 'more-fleet', extra: '<button type="button" class="h-action btn sm sec" data-act="csv-expiries">Export CSV</button>' }) +
      (peopleMain.length ? dashSection('Drivers &amp; Safety', peopleMain, peopleMore, { moreId: 'more-people' }) : '') +
      dashSection('Billing &amp; Pay', billMain, billMore, { moreId: 'more-billing', extra: yearPick }) +
      dashLinks());
  }

  pages.dashboard = function (q) {
    var filtered = q && (q.level || q.cat || q.upcoming === '1');
    if (adminView() && !filtered) return dashTiles(q);
    return dashReminders(q || {});
  };

  function unitListRows(list, w, worst) {
    if (!list.length) return '<tr><td colspan="10" class="muted">No units found.</td></tr>';
    var html = '', last = null, titles = { truck: 'Trucks', light: 'Light duty', trailer: 'Trailers' };
    list.forEach(function (u) {
      if (u.type !== last) {
        html += '<tr class="unit-sec"><th colspan="10">' + esc(titles[u.type] || typeLabel(u.type)) + '</th></tr>';
        last = u.type;
      }
      html += '<tr data-type="' + esc(u.type) + '"><td><a href="#/unit/' + u.id + '"><b class="nw">' + esc(u.unit_number) + '</b></a>' + pending('units', u.id) + (adminView() && u.report_separately ? ' <span class="badge b-sep" title="Left out of the company revenue and totals">Separate</span>' : '') + '</td><td class="hide-sm">' + esc(typeLabel(u.type)) + '</td><td class="hide-sm">' + esc([u.year, u.make, u.model].filter(Boolean).join(' ')) + '</td><td class="hide-sm">' + esc(u.plate || '') + ' ' + (u.plate ? esc(u.province) : '') + '</td><td>' + esc(driverName(u.driver_id) || '—') + '</td><td class="cur-eq hide-sm">' + currentEquipCell(u) + '</td><td class="hide-sm">' + km(u.odometer) + '</td><td class="hide-sm' + (u.status === 'out_of_service' ? ' st-oos' : '') + '">' + esc(STATUS[u.status]) + '</td><td>' + (u.status === 'sold' ? '' : (dndBadge(u.id) || badge(worst[u.id] || 'ok', w))) + '</td><td>' + (BD && BD.canSee(u) ? BD.button(u, true) : '') + '</td></tr>';
    });
    return html;
  }
  pages.units = function (q) {
    var w = windows(), items = reminders(), worst = {};
    items.forEach(function (i) { var c = worst[i.unit.id]; if (!c || RANK[i.level] < RANK[c]) worst[i.unit.id] = i.level; });
    var s = (q.q || '').toLowerCase();
    var list = DB.units.filter(function (u) {
      return (!q.type || u.type === q.type) && (!q.status || u.status === q.status) && (q.own !== '1' || u.owner_id === user.id) && (q.mine !== '1' || u.driver_id === user.id || equipUnits(myEquip()).indexOf(u.id) >= 0) &&
        (q.dnd !== '1' || (u.status !== 'sold' && doNotDrive(u.id))) && (q.attn !== '1' || openDefects(u.id).length > 0 || items.some(function (i) { return i.unit.id === u.id && i.cat === 'document' && (i.level === 'expired' || i.level === 'window1'); })) &&
        (!s || [u.unit_number, u.vin, u.plate, u.make, u.model].some(function (x) { return x && x.toLowerCase().indexOf(s) >= 0; }));
    }).sort(byUnitType);
    layout(q.dnd === '1' ? 'Do not drive' : 'Units', '<h1>' + (q.dnd === '1' ? 'Do not drive' : q.own === '1' ? 'My fleet units' : 'Trucks, light duty &amp; trailers') + '</h1>' +
      (q.dnd === '1' ? '<p class="page-lead">Units with an open major defect. They must not be driven until repaired.</p>' : '') +
      (q.attn === '1' ? tileWhy(esc('Showing the ' + list.length + (list.length === 1 ? ' unit' : ' units') + ' with an expired or soon-to-expire document, or an open defect.'), '#/units?mine=1', 'Show all my units') : '') +
      '<form data-form="unit-filter" class="filters card">' + (q.own === '1' ? '<input type="hidden" name="own" value="1">' : '') + field('Search', 'q', q.q, { placeholder: 'Unit #, VIN, plate…' }) +
      select('Type', 'type', [['', 'All'], ['truck', 'Trucks'], ['light', 'Light duty'], ['trailer', 'Trailers']], q.type) + select('Status', 'status', [['', 'All'], ['active', 'Active'], ['out_of_service', 'Out of service'], ['sold', 'Sold']], q.status) +
      select('Show', 'mine', [['', 'All units'], ['1', 'Mine (assigned or picked)']], q.mine) +
      '<label class="confirm" style="align-self:center"><input type="checkbox" name="dnd" value="1"' + (q.dnd === '1' ? ' checked' : '') + '> Do not drive only</label>' +
      '<button>Filter</button></form>' +
      '<div class="actions">' + (adminView() || isLeaseAdmin() ? '<a class="btn" href="#/units/new" id="units-add">+ Add unit</a>' : '') + '<details class="more-menu"><summary class="btn sec">More</summary><div class="more-panel"><button class="btn sec" data-act="csv-units">⬇ Export units CSV</button></div></details></div>' +
      '<div class="card table-wrap"><table id="units-table"><thead><tr><th>Unit</th><th class="hide-sm">Type</th><th class="hide-sm">Year / Make / Model</th><th class="hide-sm">Plate</th><th>Driver</th><th class="hide-sm">Current equipment</th><th class="hide-sm">Odometer</th><th class="hide-sm">Status</th><th>Alerts</th><th></th></tr></thead><tbody>' +
      unitListRows(list, w, worst) + '</tbody></table></div>');
  };
  function unitForm(u) {
    var isNew = !u; u = u || { province: 'AB', status: 'active', type: 'truck' };
    var drivers = DB.users.filter(function (x) { return x.active; }).map(function (x) { return [x.id, x.name]; }), LA = !isAdmin();
    var ops = (S.list('profiles') || []).filter(function (p) { return p.lease_operator && !p.deleted; }).map(function (p) { return [p.id, (p.full_name || p.email) + ' (lease operator)']; });
    layout(isNew ? 'Add unit' : 'Edit unit', '<h1>' + (isNew ? 'Add unit' : 'Edit unit ' + esc(u.unit_number)) + '</h1><form data-form="unit" data-id="' + (u.id || '') + '" class="card"><h2 style="margin-top:0">Unit</h2><div class="grid">' +
      field('Unit number *', 'unit_number', u.unit_number, { required: true }) + select('Type', 'type', [['truck', 'Truck / tractor'], ['light', 'Light duty'], ['trailer', 'Trailer']], u.type) +
      field('Year', 'year', u.year, { type: 'number', extra: 'min="1950" max="2100"' }) + field('Make', 'make', u.make) + field('Model', 'model', u.model) +
      field('VIN', 'vin', u.vin, { extra: 'maxlength="17" style="text-transform:uppercase"' }) + field('Plate', 'plate', u.plate, { extra: 'style="text-transform:uppercase"' }) +
      select('Province', 'province', PROVINCES.map(function (p) { return [p, p]; }), u.province) + select('Status', 'status', Object.keys(STATUS).map(function (k) { return [k, STATUS[k]]; }), u.status) +
      (LA ? '<label>Assigned driver<input value="' + esc(driverName(u.driver_id) || '— none —') + '" disabled><span class="hint">Set by the office</span></label>' : select('Assigned driver', 'driver_id', [['', '— none —']].concat(drivers), u.driver_id)) + field('Odometer (km)', 'odometer', u.odometer, { type: 'number', extra: 'min="0"' }) + field('Engine hours', 'engine_hours', u.engine_hours, { type: 'number', extra: 'min="0"', hint: 'optional' }) + field('Axles', 'axles', u.axles, { type: 'number', hint: 'optional — tractor or trailer axle count (combined on the ticket)', extra: 'min="1" max="20" inputmode="numeric"' }) + '</div>' +
      '<h2>Insurance</h2><div class="grid">' + field('Insurance expiry', 'insurance_expiry', u.insurance_expiry, { type: 'date' }) + field('Policy #', 'insurance_policy', u.insurance_policy) + field('Insurer', 'insurer', u.insurer) + '</div>' +
      '<h2>Registration &amp; CVIP</h2><div class="grid">' + field('Registration expiry', 'registration_expiry', u.registration_expiry, { type: 'date' }) +
      field('CVIP inspection date', 'cvip_inspection_date', u.cvip_inspection_date, { type: 'date', extra: 'data-cvip-date' }) +
      field('CVIP expiry', 'cvip_expiry', u.cvip_expiry, { type: 'date', hint: '(suggested: inspection date + 1 year)' }) + '</div>' +
      (LA ? '<h2>Owner</h2><p class="muted" id="unit-owner-ro">Owned by you (lease operator). Reported separately from Anarchy\'s units. Only the office can change the owner, driver or report setting.</p>' :
      '<h2>Owner</h2><div class="grid" id="unit-owner-row">' + select('Owned by', 'owner_id', [['', 'Anarchy Logistics (company unit)']].concat(ops), u.owner_id || '') + '</div><p class="muted">A unit a lease operator owns is reported separately, gets no Anarchy % pay and is never on the Nordic invoice.' + (ops.length ? '' : ' Mark a person as a lease operator on their Users page first.') + '</p>' +
      '<h2>Reports</h2><label class="confirm" id="unit-sep-row"><input type="checkbox" name="report_separately" value="1" id="unit-report-separately"' + (u.report_separately ? ' checked' : '') + '> Report this unit separately <span class="muted">— keep its loads out of the company revenue and totals and show them in their own section. The driver still sees their own loads, rates, pay and statements as usual.</span></label>') +
      '<h2>Notes</h2>' + field('', 'notes', isNew ? '' : unitNotes(u), { type: 'textarea' }) +
      '<div class="actions"><button>Save unit</button><a class="btn sec" href="' + (isNew ? '#/units' : '#/unit/' + u.id) + '">Cancel</a></div></form>' +
      (isNew || LA ? '' : '<div class="card"><b>Danger zone</b><p class="muted">Deleting removes the unit, its logs and schedules for everyone. For sold units, set status to “Sold” instead.</p><button class="danger" data-act="delete-unit" data-id="' + u.id + '">Delete unit</button></div>'));
  }
  pages.unitNew = function () { if (!isAdmin() && !isLeaseAdmin()) return denied(); unitForm(null); };
  pages.unitEdit = function (q, id) { var u = S.get('units', id); if (!u && isLeaseAdmin()) return leaseBlocked(); if (!canManage(id)) return denied(); if (!u) return go('#/units'); unitForm(u); };
  // a lease admin opening a unit that is not his: the database never sent it to this phone
  function leaseBlocked() {
    var mine = DB.units.filter(function (u) { return u.owner_id === user.id; }).map(function (u) { return u.unit_number; });
    layout('Not your unit', '<div class="card" id="lease-blocked"><h1>Not part of your fleet</h1><p>Your lease admin side covers only the equipment you own' + (mine.length ? ': <b>' + esc(mine.join(', ')) + '</b>' : '') + '. Anarchy\'s other units, their maintenance, documents and loads are not available to you.</p><a class="btn" href="#/lease">My fleet</a></div>');
  }
  // a lease admin may open a unit page for his own units and the truck / trailers he is assigned or picked; the database sends him nothing else about a unit
  function leaseSees(id) { var u = S.get('units', id); return !!u && (u.owner_id === user.id || u.driver_id === user.id || equipUnits(myEquip()).indexOf(id) >= 0); }
  pages.unit = function (q, id) {
    var u = S.get('units', id); if ((!u || !leaseSees(id)) && isLeaseAdmin()) return leaseBlocked(); if (!u) return go('#/units');
    var w = windows(), items = reminders(u.id), admin = canManage(u.id), showPay = adminView() || leaseOwns(u.id);
    var scheds = DB.schedules.filter(function (s) { return s.unit_id === u.id && !s.schedule_kind; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    var logs = DB.logs.filter(function (l) { return l.unit_id === u.id; }).sort(function (a, b) { return b.date.localeCompare(a.date) || String(b.created_at).localeCompare(String(a.created_at)); });
    var total = logs.reduce(function (s, l) { return s + (Number(logCost(l.id)) || 0); }, 0);
    var schedForm = function (s, act) {
      s = s || {};
      return '<form data-form="schedule" data-unit="' + u.id + '" data-id="' + (s.id || '') + '" class="grid" style="margin-top:.5rem">' + field('Service name *', 'name', s.name, { required: true, placeholder: 'e.g. Oil change, PM-A, PM-B' }) +
        field('Every (km)', 'interval_km', s.interval_km, { type: 'number', placeholder: 'e.g. 25000' }) + field('Every (days)', 'interval_days', s.interval_days, { type: 'number', placeholder: 'e.g. 90' }) + field('Every (hours)', 'interval_hours', s.interval_hours, { type: 'number', placeholder: 'e.g. 500' }) +
        field('Last done date', 'last_done_date', s.last_done_date, { type: 'date' }) + field('Last done odometer (km)', 'last_done_km', s.last_done_km, { type: 'number' }) + field('Last done hours', 'last_done_hours', s.last_done_hours, { type: 'number' }) + field('Notes', 'notes', s.notes) +
        '<button class="sm">' + act + '</button>' + (s.id ? '<button type="button" class="sm danger" data-act="delete-schedule" data-id="' + s.id + '">Delete</button>' : '') + '</form>';
    };
    var udefs = openDefects(u.id);
    var hot = q && q.focus ? String(q.focus).split(',') : [], hotItems = items.filter(function (i) { return hot.indexOf(remKey(i)) >= 0; });
    var hotWhy = hotItems.length ? tileWhy('<b>Needs attention:</b> ' + hotItems.map(function (i) { return esc(i.kind) + ' — ' + esc(levelLabel(i.level, w).toLowerCase()) + (i.due_date ? ' (' + esc(i.due_date) + ')' : ''); }).join('; ') + '.') : '';
    if (hotItems.length) requestAnimationFrame(function () { requestAnimationFrame(function () { var el = document.querySelector('tr.tile-hot'); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' }); }); });
    if (q && q.log === '1') setTimeout(function () { var el = document.querySelector('form[data-form=log]'); if (el) { el.scrollIntoView(); var t = el.querySelector('[name=work_done]'); if (t) t.focus(); } }, 50);
    layout('Unit ' + u.unit_number, (isLeaseBrandUnit(u) ? unitBrandHead(u) : '') + '<h1>' + esc(u.unit_number) + ' <span class="muted">' + esc(typeLabel(u.type)) + ' · ' + esc(STATUS[u.status]) + '</span>' + pending('units', u.id) + ' ' + dndBadge(u.id) + (showPay && u.report_separately ? ' <span class="badge b-sep" id="unit-sep-badge" title="Left out of the company revenue and totals">Reported separately</span>' : '') + '</h1>' +
      hotWhy + (doNotDrive(u.id) ? '<div class="dnd-msg big">⛔ Do not drive — open major defect. ' + (admin ? 'Mark it repaired below once fixed.' : 'Wait until it is repaired.') + '</div>' : '') +
      (udefs.length ? '<h2>Open defects</h2><div class="card">' + defectList(udefs) + '</div>' : '') +
      '<div class="actions">' + '<a class="btn" href="#/pretrip?kind=pre_trip&unit=' + u.id + '">Pre-trip</a>' + (WO ? '<a class="btn" id="unit-start-wo" href="' + WO.startHref(u.id) + '">+ Start work order</a>' : '') + (BD && BD.canSee(u) ? BD.button(u, false) : '') + leaveBtn(u) + '<details class="more-menu"><summary class="btn sec">More</summary><div class="more-panel">' + (admin ? '<a class="btn sec" href="#/unit/' + u.id + '/edit">Edit unit</a>' : '') + '<button class="btn sec" data-act="scroll-log">+ Log maintenance / note</button><a class="btn sec" href="#/inspections?unit=' + u.id + '">Inspections</a><a class="btn sec" href="#/units">All units</a></div></details></div>' + leaveConfirm(u) +
      '<div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(300px,1fr))"><div class="card"><h2 style="margin-top:0">Details</h2><dl class="kv">' +
      '<dt>Year/Make/Model</dt><dd>' + esc([u.year, u.make, u.model].filter(Boolean).join(' ') || '—') + '</dd><dt>VIN</dt><dd>' + esc(u.vin || '—') + '</dd><dt>Plate</dt><dd>' + esc(u.plate || '—') + ' (' + esc(u.province) + ')</dd>' +
      '<dt>Driver</dt><dd>' + esc(driverName(u.driver_id) || '—') + '</dd><dt>Odometer</dt><dd>' + (km(u.odometer) || '—') + '</dd><dt>Engine hours</dt><dd>' + (hrs(u.engine_hours) || '—') + '</dd><dt>Insurer</dt><dd>' + esc(u.insurer || '—') + (u.insurance_policy ? ' · Policy ' + esc(u.insurance_policy) : '') + '</dd>' +
      '<dt>Last CVIP</dt><dd>' + esc(u.cvip_inspection_date || '—') + '</dd><dt>Notes</dt><dd>' + esc(unitNotes(u) || '—') + '</dd></dl></div>' +
      '<div class="card"><h2 style="margin-top:0">Due dates</h2>' + reminderTable(items, w, false, hot) + '</div></div>' +
      (DS ? DS.unitCard(u) : '') + (WO ? WO.unitCard(u) : '') + (SS ? SS.unitCard(u) : '') +
      '<h2>Maintenance schedules</h2>' + (isLeaseBrandUnit(u) ? '<div class="actions no-print" style="margin:.2rem 0 .5rem"><button type="button" class="btn sm sec" data-act="print-page" id="unit-sched-print">Print schedules</button></div>' : '') + '<div class="card table-wrap" id="unit-schedules"><table><thead><tr><th>Service</th><th>Interval</th><th>Last done</th><th>Next due</th>' + (admin ? '<th></th>' : '') + '</tr></thead><tbody>' +
      (scheds.map(function (s) {
        var n = nextDue(s, u.odometer, u.engine_hours), it = items.filter(function (i) { return i.schedule && i.schedule.id === s.id; })[0];
        return '<tr class="r-' + (it ? it.level : '') + (it && hot.indexOf(remKey(it)) >= 0 ? ' tile-hot' : '') + '"><td><b>' + esc(s.name) + '</b>' + pending('maintenance_schedules', s.id) + (s.notes ? '<div class="muted">' + esc(s.notes) + '</div>' : '') + '</td><td>' + [s.interval_km ? km(s.interval_km) : '', s.interval_days ? s.interval_days + ' days' : '', s.interval_hours ? s.interval_hours + ' h' : ''].filter(Boolean).join(' or ') + '</td>' +
          '<td>' + esc(s.last_done_date || '—') + (s.last_done_km != null ? '<div class="muted">' + km(s.last_done_km) + '</div>' : '') + (s.last_done_hours != null ? '<div class="muted">' + hrs(s.last_done_hours) + '</div>' : '') + '</td><td>' + esc(n.due_date || '') + (n.due_km != null ? '<div class="muted">' + km(n.due_km) + '</div>' : '') + (n.due_hours != null ? '<div class="muted">' + hrs(n.due_hours) + '</div>' : '') + ' ' + (it ? badge(it.level, w) : '') + '</td>' +
          (admin ? '<td><details><summary class="btn sm sec">Edit</summary>' + schedForm(s, 'Save') + '</details></td>' : '') + '</tr>';
      }).join('') || '<tr><td colspan="5" class="muted">No schedules yet.</td></tr>') + '</tbody></table>' +
      (admin ? '<details style="margin-top:.75rem"><summary class="btn sm">+ Add schedule</summary>' + schedForm(null, 'Add schedule') + '</details>' : '') + '</div>' +
      '<h2 id="log">Log maintenance / inspection</h2><form data-form="log" data-unit="' + u.id + '" class="card"><div class="grid">' +
      select('Entry type', 'entry_type', [['maintenance', 'Maintenance / repair'], ['inspection', 'Inspection'], ['note', 'Note']], 'maintenance') +
      select('Completes schedule (optional)', 'schedule_id', [['', '— none —']].concat(scheds.map(function (s) { return [s.id, s.name]; })), '') +
      field('Date *', 'date', today(), { type: 'date', required: true }) + field('Odometer (km)', 'odometer', u.odometer, { type: 'number' }) + field('Engine hours', 'hours', u.engine_hours, { type: 'number', hint: 'optional' }) +
      (showPay ? field('Cost (CAD)', 'cost', '', { type: 'number', step: '0.01' }) : '') + field('Shop / done by', 'shop', '') + '</div>' +
      field('Work done / notes *', 'work_done', '', { type: 'textarea', required: true }) +
      (admin ? '<label style="flex-direction:row;align-items:center;gap:.5rem;font-weight:400"><input type="checkbox" name="is_cvip" style="width:auto"> This was a CVIP inspection — set CVIP expiry to date + 1 year</label>' : '') +
      '<div class="actions"><button>Save entry</button><span class="muted">Works offline. Picking a schedule resets its “last done”. A higher odometer or engine hours updates the unit.</span></div></form>' +
      '<h2 id="log-history">Repairs &amp; maintenance history <span class="muted">(' + logs.length + ' entries' + (showPay ? ' · total ' + cad(total) : '') + ')</span> ' + (RH ? '<a class="btn sm sec" id="rmh-unit-btn" href="#/rm-history?unit=' + u.id + '">All units history</a>' : '') + '</h2><div class="card table-wrap"><table><thead><tr><th>Date</th><th>Type</th><th>Work</th><th class="hide-sm">Odometer / hours</th>' + (showPay ? '<th>Cost</th>' : '') + '<th class="hide-sm">Shop / by</th>' + (admin ? '<th></th>' : '') + '</tr></thead><tbody>' +
      (logs.map(function (l) {
        var sc = S.get('maintenance_schedules', l.schedule_id);
        var files = showPay && l.file_paths && l.file_paths.length ? '<div>' + l.file_paths.map(function (p, n) {
          var pdfs = l.file_paths.filter(function (x) { return /\.pdf$/i.test(x); }).length;
          var outsideWo = WO && WO.forLog && WO.forLog(l) && !/^in-house \(our crew\)/i.test(String(l.shop || '').trim());
          return '<a class="btn sm sec" data-file-link="' + esc(p) + '">' + (/\.pdf$/i.test(p) ? '📄 ' : '📷 ') + (/\.pdf$/i.test(p) ? (/\/invoice-(?:WO|FG)-/i.test(p) ? 'Work order PDF' : outsideWo ? 'Shop invoice PDF' : pdfs > 1 ? 'PDF ' + (n + 1) : 'Invoice PDF') : outsideWo ? 'Shop invoice' : 'Photo ' + (n + 1)) + '</a>';
        }).join(' ') + '</div>' : '';
        var wo = WO && WO.forLog ? WO.forLog(l) : null, woOpen = wo && WO.openHref ? WO.openHref(wo.id) : '';
        var pdf = historyWoPdf(l), tap = !!(pdf || wo);
        var hit = q && q.log === l.id;
        return '<tr data-log="' + l.id + '"' + (hit || tap ? ' class="' + (hit ? 'log-hit' : '') + (hit && tap ? ' ' : '') + (tap ? 'log-wo' : '') + '"' : '') + (hit ? ' id="log-hit"' : '') +
          (wo ? ' data-wo="' + wo.id + '"' : '') + (pdf ? ' data-wo-pdf="' + esc(pdf) + '"' : (wo ? ' data-wo-open="' + esc(woOpen) + '"' : '')) +
          (tap ? ' tabindex="0" role="link"' : '') + '><td>' + esc(l.date) + pending('maintenance_logs', l.id) + '</td><td>' + esc(l.entry_type) + (sc ? '<div class="muted">' + esc(sc.name) + '</div>' : '') + '</td><td>' + esc(logWork(l)) + (l.hours != null ? '<div class="muted">' + odoHrs(l.odometer, l.hours) + '</div>' : '') + files + '</td><td class="hide-sm">' + esc(odoHrs(l.odometer, l.hours)) + '</td>' + (showPay ? '<td>' + cad(logCost(l.id)) + '</td>' : '') + '<td class="hide-sm">' + esc(l.shop || '') + '<div class="muted">' + esc(driverName(l.created_by, l.created_by_name)) + '</div></td>' +
          (admin ? '<td><button class="sm sec" data-act="delete-log" data-id="' + l.id + '">✕</button></td>' : '') + '</tr>';
      }).join('') || '<tr><td colspan="' + (5 + (showPay ? 1 : 0) + (admin ? 1 : 0)) + '" class="muted">No entries yet.</td></tr>') + '</tbody></table></div>');
    if (q && q.log) { var hit = document.getElementById('log-hit'); if (hit && hit.scrollIntoView) hit.scrollIntoView({ block: 'center' }); }
  };
  pages.account = function () {
    layout('My account', '<h1>My account</h1><div class="card"><b>' + esc(user.name) + '</b> <span class="muted">' + esc(user.email) + ' · ' + esc(user.role) + '</span></div>' +
      '<form data-form="password" class="card grid" style="max-width:420px;grid-template-columns:1fr"><h2 style="margin:0">' + (recovery ? 'Set a new password' : 'Change password') + '</h2>' +
      (recovery ? '<div class="flash warn">You opened a sign-in or password reset link. Choose a new password.</div>' : '') +
      field('New password (min 8 chars)', 'password', '', { type: 'password', required: true, extra: 'minlength="8" autocomplete="new-password"' }) +
      field('Confirm new password', 'confirm', '', { type: 'password', required: true }) + '<button>Change password</button><span class="muted">Needs an internet connection.</span></form>' +
      colourModeCard());
  };
  pages.sync = function () {
    var items = Object.keys(S.outbox).map(function (k) { return S.outbox[k]; }).sort(function (a, b) { return a.seq - b.seq; }), rej = S.rejected();
    var label = function (t, id) { var r = (S.data[t] || {})[id]; if (r && t === 'driver_equipment') return equipUnits(r).map(unitNo).join(' + ') + ' (' + (driverName(r.driver_id) || '') + ')'; return r ? (r.unit_number || r.item_label || r.name || r.title || r.topic || r.job || r.ticket_type || (t === 'incidents' ? 'Incident report' : '') || (t === 'bug_reports' ? (r.title || r.what_went_wrong || 'Bug report') : '') || r.work_done || (r.driver_name ? KIND_LABEL[r.kind] + ' by ' + r.driver_name : '') || r.company_name || id) : id; };
    var tname = Object.assign({ binder_docs: 'Binder item', units: 'Unit', maintenance_schedules: 'Schedule', maintenance_logs: 'Log entry', settings: 'Settings', inspections: 'Inspection', defects: 'Defect', driver_equipment: 'My equipment', bug_reports: 'Bug report' }, SF ? SF.tableNames : {});
    layout('Sync', '<h1>Sync</h1><div class="card"><p><b>' + esc(syncInfo().text) + '</b></p><p class="muted">Changes are saved on this device first and uploaded automatically when there is service (on start, when the connection comes back, and every ' + (CFG.syncIntervalSeconds || 60) + ' seconds).' +
      (S.state.lastSync ? ' Last successful sync: ' + esc(new Date(S.state.lastSync).toLocaleString('en-CA')) + '.' : '') + '</p>' +
      '<div class="actions"><button data-act="sync-now">⟳ Sync now</button><button class="sec" data-act="full-sync">Re-download everything</button></div></div>' +
      (S.pendingFiles().length ? '<p class="muted" id="pending-files">Photos / signatures waiting to upload: ' + S.pendingFiles().length + '</p>' : '') + '<h2>Waiting to upload (' + items.length + ')</h2><div class="card">' + (items.length ? '<ul>' + items.map(function (i) { return '<li>' + esc(tname[i.table] || i.table) + ': ' + esc(label(i.table, i.id)) + ' <span class="muted">' + esc(new Date(i.at).toLocaleString('en-CA')) + '</span></li>'; }).join('') + '</ul>' : '<p class="muted">Nothing waiting. 🎉</p>') + '</div>' +
      (rej.length ? '<h2>Not accepted by the server (' + rej.length + ')</h2><div class="card"><p class="muted">These changes were refused (for example no permission) and were not saved for others.</p><ul>' + rej.map(function (r) { return '<li>' + esc(tname[r.table] || r.table) + ': ' + esc(r.label) + ' — ' + esc(r.message) + '</li>'; }).join('') + '</ul><button class="sec" data-act="clear-rejected">Clear this list</button></div>' : ''));
  };
  pages.users = function () {
    if (!isAdmin()) return denied();
    var users = DB.users, units = DB.units;
    var pend = users.filter(function (u) { return !u.active; });
    layout('Users', '<h1>Users</h1>' + (!online() ? '<div class="flash warn">You are offline. Adding or changing users needs service.</div>' : '') +
      (pend.length ? '<h2>Waiting for approval</h2><div class="card table-wrap"><table><tbody>' + pend.map(function (u) { return '<tr><td>' + esc(u.name) + '</td><td>' + esc(u.email) + '</td><td><button class="sm" data-act="approve" data-id="' + u.id + '">Approve</button> <a class="btn sm sec" href="#/user/' + u.id + '">Edit</a></td></tr>'; }).join('') + '</tbody></table></div>' : '') +
      '<div class="card table-wrap"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Units</th><th>Pay</th><th>Rates</th><th>Status</th><th></th></tr></thead><tbody>' +
      users.slice().sort(function (a, b) { return (b.active - a.active) || String(a.name).localeCompare(String(b.name)); }).map(function (u) {
        var pctLbl = LT && LT.payLabel ? LT.payLabel(u.id) : '—';
        var ratesLbl = LT && LT.ratesOnFor && !LT.ratesOnFor(u.id) ? '<b>Off</b>' : 'On';
        return '<tr><td>' + esc(u.name) + '</td><td>' + (u.email ? esc(u.email) : '<span class="muted">No email yet</span>') + '</td><td>' + esc(u.role) + (u.profile && u.profile.lease_operator ? ' <span class="badge b-sep lease-pill">' + esc((S.get('lease_company_settings', u.id) && S.get('lease_company_settings', u.id).company_name) || 'Lease op') + (u.profile.lease_admin ? ' · admin' : '') + '</span>' : '') + (u.profile && u.profile.lease_operator_id ? ' <span class="badge b-sep lease-pill">Lease op driver · ' + esc(driverName(u.profile.lease_operator_id) || 'lease op') + '</span>' : '') + '</td><td>' + units.filter(function (x) { return x.driver_id === u.id; }).length + '</td><td>' + esc(pctLbl) + '</td><td>' + ratesLbl + '</td><td>' + (u.active ? 'Active' : 'Waiting / disabled') + '</td><td><a class="btn sm sec" href="#/user/' + u.id + '">Edit</a> <a class="btn sm sec" href="#/driver-pay/' + u.id + '">Pay statement</a> <a class="btn sm sec" href="#/worker/' + u.id + '">Safety file</a></td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<h2>Add an employee</h2><form data-form="user-new" class="card"><div class="grid">' + field('Full name *', 'name', '', { required: true }) +
      field('Email (optional)', 'email', '', { type: 'email', extra: 'autocapitalize="none"', hint: 'You can leave this blank and add their email later under Edit, then Send sign-in email.' }) + select('Role', 'role', [['employee', 'Employee / driver'], ['admin', 'Admin']], 'employee') +
      field('Temporary password (min 8, optional)', 'password', '', { type: 'password', extra: 'minlength="8" autocomplete="new-password"', hint: 'Leave blank to email them a sign-in invite (needs an email). Or set a temporary password and give it to them yourself.' }) + '</div>' +
      '<div class="actions"><button>Add employee</button></div><p class="muted">No email yet? Add them now and put the email in later under Edit, then tap Send sign-in email. ' +
      'With an email and a blank password: they are emailed a sign-in invite (a copyable link is shown if the email cannot be sent). ' +
      'With a temporary password: the account is created now — give them the email and password; they can change it under My account.</p></form>' +
      inviteLinkBox() +
      (S.meta.invites && S.meta.invites.length ? '<h2>Pre-approved emails (not signed up yet)</h2><div class="card"><ul>' + S.meta.invites.map(function (i) {
        return '<li>' + esc(i.email) + ' — ' + esc(i.full_name || '') + ' (' + esc(i.role) + ') ' +
          '<button type="button" class="sm" data-act="resend-invite" data-email="' + esc(i.email) + '" data-name="' + esc(i.full_name || '') + '" data-role="' + esc(i.role || 'employee') + '">Resend invite</button> ' +
          '<button type="button" class="sm sec" data-act="copy-invite-link" data-email="' + esc(i.email) + '" data-name="' + esc(i.full_name || '') + '" data-role="' + esc(i.role || 'employee') + '">Copy sign-in link</button> ' +
          '<button type="button" class="sm sec" data-act="del-invite" data-email="' + esc(i.email) + '">Remove</button></li>';
      }).join('') + '</ul></div>' : ''));
    if (online()) loadInvites();
  };
  function loadInvites() {
    sb.from('invites').select('*').order('created_at').then(function (r) {
      if (r.error) return; var before = JSON.stringify(S.meta.invites || []), now = JSON.stringify(r.data || []);
      if (before !== now) S.setMeta('invites', r.data || []).then(function () { if (parseHash().path === '/users') bgRender(); });
    });
  }
  function appRedirect() { return location.origin + location.pathname.replace(/index\.html$/, ''); }
  function inviteLinkBox() {
    if (!lastInvite || !lastInvite.link) return '';
    return '<div class="card" id="invite-link-box"><p><b>Sign-in link for ' + esc(lastInvite.email) + '</b></p>' +
      '<p class="muted">Send this privately. They must open it and tap “Tap to sign in” — a chat preview will not use up the link.</p>' +
      '<label>Sign-in link<input type="text" readonly id="invite-link-input" data-invite-link="1" value="' + esc(lastInvite.link) + '"></label>' +
      '<div class="actions"><button type="button" class="btn" data-act="copy-invite-link" data-link="' + esc(lastInvite.link) + '">Copy sign-in link</button></div></div>';
  }
  function callInvite(action, email, extra) {
    extra = extra || {};
    return sb.functions.invoke('invite-employee', { body: { action: action, email: email, full_name: extra.full_name || extra.name || null, role: extra.role === 'admin' ? 'admin' : 'employee', redirectTo: appRedirect(), profile_id: extra.profile_id || extra.id || null } }).then(function (r) {
      var data = r.data;
      if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { data = { ok: false, error: data }; } }
      data = data || {};
      if (r.error && data.ok == null && !data.link) {
        var ctx = r.error.context;
        if (ctx && typeof ctx.json === 'function') {
          return ctx.json().then(function (j) { return j || { ok: false, error: errText(r.error) }; }, function () { return { ok: false, error: errText(r.error) }; });
        }
        return { ok: false, error: data.error || errText(r.error), link: data.link, emailed: data.emailed, email: data.email, code: data.code };
      }
      return data;
    });
  }
  function showInviteResult(data, email) {
    if (data && data.link) lastInvite = { email: data.email || email, link: data.link };
    if (data && data.emailed) flash('ok', 'Invite emailed to ' + (data.email || email) + '. They can also open the app and tap “Create an account” if the email does not arrive.');
    else if (data && data.link) flash(data.error ? 'warn' : 'ok', (data.error ? data.error + ' ' : '') + (data.message || ('Copy the sign-in link below and send it to ' + (data.email || email) + ' yourself.')));
    else flash('err', 'Could not send the invite' + (data && data.error ? ': ' + data.error : '.') + ' They are pre-approved and can still open the app and tap “Create an account”.');
  }
  function copyInviteLink(link) {
    if (!link) { flash('err', 'No sign-in link to copy.'); return render(); }
    var done = function () { toast('Sign-in link copied.'); };
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = link; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { flash('warn', 'Copy this link: ' + link); render(); }
      ta.remove();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(link).then(done, fallback);
    fallback();
  }
  // fleet_45 + fleet_60: mark a person as a lease operator (who can still drive Anarchy's units), give them a limited admin side,
  // or mark a hired driver as a lease op driver under an owning lease operator
  function leaseBox(u) {
    var p = u.profile || {};
    var ops = (S.list('profiles') || []).filter(function (x) { return x.lease_operator && !x.deleted && x.id !== u.id; })
      .sort(function (a, b) { return String(a.full_name || a.email).localeCompare(String(b.full_name || b.email)); })
      .map(function (x) { return [x.id, x.full_name || x.email]; });
    var isLod = !!p.lease_operator_id;
    return '<h2 style="margin:1rem 0 .3rem">Lease operator</h2><div class="grid" id="user-lease-box">' +
      '<label class="switch"><input type="checkbox" name="lease_operator" value="1" id="user-lease-operator"' + (p.lease_operator ? ' checked' : '') + '><span>Lease operator<small>Owns their own equipment. Pick them as the owner on Edit unit. Loads on their own units are reported separately, get no Anarchy % pay and are never on the Nordic invoice. Loads they haul in Anarchy\'s units still get normal driver pay, a pay statement and Nordic billing.</small></span></label>' +
      '<label class="switch"><input type="checkbox" name="lease_admin" value="1" id="user-lease-admin"' + (p.lease_admin ? ' checked' : '') + '><span>Lease admin access<small>Their own branded company side (with switcher between Anarchy and their own company, e.g. Fiesel Group) for the units they own only: units, maintenance, repairs, documents, drivers, branding, loads and revenue. They can still drive and work on Anarchy\'s units as a normal driver. Every change they make is logged under <a href="#/lease-log">Lease admin changes</a>, where you can undo it. Switch off any time.</small></span></label>' +
      '<div data-lease-op-for="1"' + (p.lease_operator ? '' : ' style="display:none"') + '>' +
      field('Lease company name (optional)', 'lease_company_name', (S.get('lease_company_settings', u.id) && S.get('lease_company_settings', u.id).company_name) || '', { placeholder: 'e.g. Fiesel Group', extra: 'id="user-lease-company-name"', hint: 'Shown on their company switcher, branding, work orders, schedules, statements and invoices. They can also edit this and upload their logo.' }) +
      field('Lease company address (optional)', 'lease_company_address', (S.get('lease_company_settings', u.id) && S.get('lease_company_settings', u.id).company_address) || '', { type: 'textarea', extra: 'id="user-lease-company-address"', hint: 'Printed on their work orders and schedules. Leave blank until you have it.' }) +
      field('Lease company phone (optional)', 'lease_company_phone', (S.get('lease_company_settings', u.id) && S.get('lease_company_settings', u.id).company_phone) || '', { extra: 'id="user-lease-company-phone"', hint: 'Leave blank until you have it.' }) +
      field('Lease GST / business number (optional)', 'lease_gst_number', (S.get('lease_company_settings', u.id) && S.get('lease_company_settings', u.id).gst_number) || '', { extra: 'id="user-lease-gst"', hint: 'Leave blank until you have it.' }) +
      '</div>' +
      '<div data-lease-op-for="1"' + (p.lease_operator ? '' : ' style="display:none"') + ' class="card" id="user-lease-logo-card"><h2 style="margin-top:0">Lease company logo</h2>' +
      ((S.get('lease_company_settings', u.id) && S.get('lease_company_settings', u.id).logo) ? '<p><img src="' + esc(S.get('lease_company_settings', u.id).logo) + '" style="max-height:80px;max-width:240px;border-radius:8px;background:#fff;padding:4px" alt="lease logo" id="user-lease-logo-preview"> <span class="muted">Uploaded logo</span></p>' : '<p class="muted">No logo uploaded yet. Work orders and schedules show the company name until a logo is added.</p>') +
      '<div class="actions"><input type="file" id="user-lease-logo-file" data-owner="' + esc(u.id) + '" accept="image/*" style="max-width:320px">' +
      ((S.get('lease_company_settings', u.id) && S.get('lease_company_settings', u.id).logo) ? '<button type="button" class="btn sm sec" data-act="user-lease-logo-clear" data-id="' + esc(u.id) + '" id="user-lease-logo-clear">Remove logo</button>' : '') +
      '</div></div>' +
      '<label class="switch"><input type="checkbox" name="lease_op_driver" value="1" id="user-lease-op-driver"' + (isLod ? ' checked' : '') + '><span>Lease op driver<small>Hired by a lease operator to drive their units. Gets no Anarchy % pay, their loads count under that lease operator and are never on the Nordic invoice, and the lease operator\'s admin side can see their loads on those units.</small></span></label>' +
      '<div data-lease-driver-for="1"' + (isLod ? '' : ' style="display:none"') + '>' +
      select('Owning lease operator', 'lease_operator_id', [['', '— choose lease operator —']].concat(ops), p.lease_operator_id || '').replace('<select', '<select id="user-lease-operator-id"') +
      (!ops.length ? '<p class="muted" style="margin:.25rem 0 0">Turn on Lease operator on the owner first, then pick them here.</p>' : '') +
      '</div></div>';
  }
  pages.user = function (q, id) {
    if (!isAdmin()) return denied(); var u = byId(DB.users, id); if (!u) return go('#/users');
    layout('Edit user', '<h1>Edit user — ' + esc(u.name || u.email || 'employee') + '</h1><form data-form="user-edit" data-id="' + u.id + '" class="card"><div class="grid">' + field('Full name', 'name', u.name, { required: true }) +
      field('Email', 'email', u.email || '', { type: 'email', extra: 'autocapitalize="none"', hint: u.email ? '' : 'Add their email, Save, then use Send sign-in email below to create their login.' }) +
      select('Role', 'role', [['employee', 'Employee / driver'], ['admin', 'Admin']], u.role) + select('Status', 'active', [['1', 'Active'], ['0', 'Disabled (cannot see data)']], u.active ? '1' : '0') +
      '</div><h2 style="margin:1rem 0 .3rem">Pay and rates</h2><div class="grid" id="user-pay-box">' +
      select('Pay type', 'pay_type', [['percent', '% contract (share of the load)'], ['hourly', 'Hourly (hours × wage)']], LT && LT.payType ? LT.payType(u.id) : 'percent') +
      '<div data-pay-for="percent"' + (LT && LT.payType && LT.payType(u.id) === 'hourly' ? ' style="display:none"' : '') + '>' +
      field('Driver pay %', 'pay_percent', (LT && LT.payPercent && LT.payPercent(u.id) != null ? LT.payPercent(u.id) : ''), { type: 'number', extra: 'min="0" max="100" step="0.01" inputmode="decimal" id="user-pay-percent"', hint: 'Share of cube + hourly + wait + chain-ups (when those are on the ticket). The driver can also change this whenever.' }) + '</div>' +
      '<div data-pay-for="hourly"' + (LT && LT.payType && LT.payType(u.id) === 'hourly' ? '' : ' style="display:none"') + '>' +
      field('Hourly wage ($ per hour)', 'hourly_wage', (LT && LT.hourlyWage && LT.hourlyWage(u.id) != null ? LT.hourlyWage(u.id) : ''), { type: 'number', extra: 'min="0" max="1000" step="0.01" inputmode="decimal" id="user-hourly-wage"', hint: 'Pay = this wage × the hours and wait hours on their tickets.' }) + '</div>' +
      '<label class="switch" id="user-rates-switch"><input type="checkbox" name="can_see_rates" value="1" id="user-can-see-rates"' + (LT && LT.ratesOnFor && !LT.ratesOnFor(u.id) ? '' : ' checked') + '><span>Can see rates<small>On: lane rates and the pay breakdown show on their phone. Off: the server sends them no rates and their phone shows no rates or load totals. Their own pay still shows.</small></span></label>' +
      '</div>' + leaseBox(u) + '<div class="actions"><button id="user-save">Save</button><a class="btn sec" href="#/users">Back</a> <a class="btn sec" href="#/driver-pay/' + u.id + '">Pay statement</a></div></form>' +
      inviteLinkBox() +
      '<div class="card" id="user-login-box"><h2 style="margin-top:0">Create login / Send sign-in email</h2>' +
      (u.email
        ? ('<p class="muted">This creates their login if they do not have one yet and makes a one-time sign-in link. Tap “Copy sign-in link” and text it to them: it works even when email cannot be delivered (the built-in mailer only sends to project team members unless custom SMTP is set up). When they open it they are signed in, and they can set a new password under My account.</p>' +
           '<div class="actions"><button type="button" class="btn" data-act="resend-invite" data-email="' + esc(u.email) + '" data-name="' + esc(u.name) + '" data-role="' + esc(u.role) + '" data-profile-id="' + u.id + '">Send sign-in email</button>' +
           '<button type="button" class="btn sec" data-act="copy-invite-link" data-email="' + esc(u.email) + '" data-name="' + esc(u.name) + '" data-role="' + esc(u.role) + '" data-profile-id="' + u.id + '">Copy sign-in link</button></div>')
        : '<p class="muted">No email on file yet. Enter their email above, tap Save, then come back here to send a sign-in email or copy a sign-in link.</p>') +
      '</div>' +
      '<p class="muted">To put them on hold, set Status to Disabled — they cannot sign in or see data, and history keeps their name. To reset a password, use “Forgot password?” on the login screen, or the sign-in link above.</p>' +
      userDeleteBox(u));
  };
  function otherActiveAdmin(u) {
    return DB.users.some(function (x) { return x.id !== u.id && x.role === 'admin' && x.active; });
  }
  function userDeleteBox(u) {
    if (user && u.id === user.id) return '<div class="card"><h2 style="margin-top:0">Delete employee</h2><p class="muted">You cannot delete your own account.</p></div>';
    if (u.role === 'admin' && !otherActiveAdmin(u)) return '<div class="card"><h2 style="margin-top:0">Delete employee</h2><p class="muted">The last admin cannot be deleted.</p></div>';
    var open = pendingUserDelete && pendingUserDelete.id === u.id;
    if (!open) {
      return '<div class="card" id="user-delete-box"><h2 style="margin-top:0">Delete employee</h2><p class="muted">This removes their login so they can no longer sign in. Tickets, inspections, FLHAs, incidents and sign-offs stay on file under their name. To only put them on hold, use Disabled above instead.</p>' +
        '<div class="actions"><button type="button" class="btn danger" data-act="delete-employee-start" data-id="' + u.id + '" id="delete-employee-btn">Delete employee</button></div></div>';
    }
    return '<div class="card" id="user-delete-box"><h2 style="margin-top:0">Delete employee</h2>' +
      '<div class="flash warn">This cannot be undone. Their login will be removed. Tickets, inspections and safety records stay on file under the name <b>' + esc(u.name) + '</b>.</div>' +
      '<form data-form="user-delete" data-id="' + u.id + '" data-name="' + esc(u.name) + '" data-email="' + esc(u.email) + '">' +
      field('Type their name to confirm', 'confirm_name', '', { required: true, placeholder: u.name, extra: 'autocomplete="off" id="delete-employee-confirm"' }) +
      '<div class="actions"><button type="submit" class="danger" id="delete-employee-confirm-btn">Permanently delete ' + esc(u.name) + '</button>' +
      '<button type="button" class="btn sec" data-act="delete-employee-cancel">Cancel</button></div></form></div>';
  }
  pages.settings = function () {
    if (!isAdmin()) return denied(); var s = DB.settings;
    layout('Settings', '<h1>Settings</h1><form data-form="settings" class="card"><h2 style="margin-top:0">Company &amp; branding</h2><div class="grid">' + field('Company name', 'company_name', s.company_name, { required: true }) +
      '<label>Primary colour (buttons, links)<input type="color" name="primary_color" value="' + esc(s.primary_color) + '" style="height:2.6rem;padding:.2rem"></label>' +
      '<label>Header colour<input type="color" name="header_color" value="' + esc(s.header_color || s.primary_color) + '" style="height:2.6rem;padding:.2rem"></label>' +
      select('Logo display', 'logo_mode', [['header', 'In header'], ['watermark', 'Background watermark'], ['both', 'Header + watermark']], s.logo_mode) +
      field('GST / business number', 'gst_number', s.gst_number || '', { hint: 'Printed on shop invoices from work orders. Leave blank to leave it off.', placeholder: '' }) +
      '<label>Company address <span class="hint">printed on shop invoices; one line per line</span><textarea name="company_address" rows="3" placeholder="">' + esc(s.company_address || '') + '</textarea></label></div>' +
      '<h2>Reminder windows</h2><div class="grid">' + field('First window (days)', 'window_1_days', s.window_1_days, { type: 'number', extra: 'min="1"' }) + field('Second window (days)', 'window_2_days', s.window_2_days, { type: 'number', extra: 'min="1"' }) +
      field('Maintenance: first km window', 'km_window_1', s.km_window_1, { type: 'number', extra: 'min="0"' }) + field('Maintenance: second km window', 'km_window_2', s.km_window_2, { type: 'number', extra: 'min="0"' }) + '</div>' +
      '<h2>Dashboard</h2><label class="confirm"><input type="checkbox" name="show_no_pretrip" value="1"' + (s.hide_no_pretrip ? '' : ' checked') + '> Show the “No pre-trip today” list on the dashboard</label>' +
      '<h2>Load tickets</h2><div class="grid">' + field('Axle choices', 'axle_options', (s.axle_options && s.axle_options.length ? s.axle_options : [6, 7, 8]).join(', '), { hint: 'Shown on load tickets (e.g. 5, 6, 7, 8, 9). Drivers pick one per ticket.', placeholder: '6, 7, 8' }) + '</div>' +
      '<div class="actions"><button>Save settings</button><span class="muted">Shared with everyone.</span></div></form>' +
      '<div class="card"><h2 style="margin-top:0">Logo</h2>' + (logoSrc() ? '<p><img src="' + esc(logoSrc()) + '" style="max-height:80px;max-width:240px" alt="current logo"> <span class="muted">' + (s.logo ? 'Uploaded logo' : 'Built-in company logo') + '</span></p>' : '<p class="muted">Logo hidden.</p>') +
      '<div class="actions"><input type="file" id="logo-file" accept="image/*" style="max-width:320px">' + (s.logo ? '<button class="sm sec" data-act="default-logo">Use built-in logo</button>' : '') + (s.logo !== 'none' ? '<button class="sm sec" data-act="remove-logo">Hide logo</button>' : '') + '</div><p class="muted">Resized to about 300 px and shared with everyone.</p></div>' +
      bgLogoCard(s) +
      '<div class="card"><h2 style="margin-top:0">Download a copy</h2><p class="muted">Your data is stored in Supabase and on each device. You can also download a JSON copy (units, schedules, logs, settings) for your records, or CSV lists from the Dashboard and Units pages.</p>' +
      '<div class="actions"><button data-act="export-json">⬇ Download JSON copy</button></div></div>' +
      '<div class="card"><h2 style="margin-top:0">EXAMPLE data</h2><p class="muted">Adds 3 trucks and 2 trailers labelled EXAMPLE (unit numbers EX-…) with dates relative to today so every reminder colour shows. Everyone will see them until you remove them.</p>' +
      '<div class="actions"><button class="sec" data-act="load-examples">Load EXAMPLE data</button><button class="sec" data-act="clear-examples">Remove EXAMPLE data</button></div></div>' +
      colourModeCard() +
      '<div class="card"><b>This device</b><p class="muted">Clear the copy stored on this phone/computer and download it again. Shared data is not affected.</p><button class="sec" data-act="clear-device">Clear this device’s copy</button></div>');
  };
  // =====================================================================
  // Trip inspections (pre-trip / post-trip), defects, driver portal
  // Checklist sections and defect definitions summarise NSC Standard 13, Schedule 1
  // (truck, tractor and trailer), which Alberta uses for daily trip inspections.
  // =====================================================================
  var SCHEDULE1 = [
    { key: 'air_brakes', label: 'Air brake system', na: true, minor: ['Audible air leak', 'Slow air pressure build-up rate'], major: ['Pushrod stroke of any brake exceeds the adjustment limit', 'Air loss rate exceeds the prescribed limit', 'Inoperative towing vehicle (tractor) protection system', 'Low air warning system fails or system is activated', 'Inoperative service, parking or emergency brake'] },
    { key: 'cab', label: 'Cab', minor: ['Occupant compartment door fails to open'], major: ['Any door fails to close securely'] },
    { key: 'cargo', label: 'Cargo securement', na: true, minor: ['Insecure or improper load covering'], major: ['Insecure cargo', 'Absence, failure, malfunction or deterioration of required cargo securement device or load covering'] },
    { key: 'coupling', label: 'Coupling devices', na: true, minor: ['Coupler or mounting has loose or missing fastener'], major: ['Coupler is insecure or movement exceeds the prescribed limit', 'Coupling or locking mechanism is damaged or fails to lock', 'Defective, incorrect or missing safety chain or cable'] },
    { key: 'dangerous_goods', label: 'Dangerous goods', na: true, minor: [], major: ['Dangerous goods requirements not met'] },
    { key: 'driver_controls', label: 'Driver controls', minor: [], major: ['Accelerator pedal, clutch, gauges, audible and visual indicators or instruments fail to function properly'] },
    { key: 'driver_seat', label: 'Driver seat', minor: ['Seat is damaged or fails to remain in set position'], major: ['Seatbelt or tether belt is insecure, missing or malfunctions'] },
    { key: 'electric_brakes', label: 'Electric brake system', na: true, minor: ['Loose or insecure wiring or electrical connection'], major: ['Inoperative breakaway device', 'Inoperative brake'] },
    { key: 'emergency', label: 'Emergency equipment and safety devices', minor: ['Emergency equipment is missing, damaged or defective'], major: [] },
    { key: 'exhaust', label: 'Exhaust system', minor: ['Exhaust leak'], major: ['Leak that causes exhaust gas to enter the occupant compartment'] },
    { key: 'frame', label: 'Frame and cargo body', minor: ['Damaged frame or cargo body'], major: ['Visibly shifted, cracked, collapsing or sagging frame member'] },
    { key: 'fuel', label: 'Fuel system', minor: ['Missing fuel tank cap'], major: ['Insecure fuel tank', 'Dripping fuel leak'] },
    { key: 'general', label: 'General', minor: [], major: ['Serious damage or deterioration that is noticeable and may affect the vehicle\u2019s safe operation'] },
    { key: 'glass_mirrors', label: 'Glass and mirrors', minor: ['Required mirror or window glass fails to give the required view because it is cracked, broken, damaged, missing or maladjusted'], major: [] },
    { key: 'heater', label: 'Heater / defroster', minor: ['Control or system failure'], major: ['Defroster fails to provide an unobstructed view through the windshield'] },
    { key: 'horn', label: 'Horn', minor: ['Vehicle has no operative horn'], major: [] },
    { key: 'hydraulic_brakes', label: 'Hydraulic brake system', na: true, minor: ['Brake fluid level is below the indicated minimum level'], major: ['Parking brake is inoperative', 'Brake boost or power assist is not operative', 'Brake fluid leak', 'Brake pedal fade or insufficient brake pedal reserve', 'Activated (other than ABS) warning device', 'Brake fluid reservoir is less than \u00bc full'] },
    { key: 'lamps', label: 'Lamps and reflectors', minor: ['Required lamp does not function as intended', 'Required reflector is missing or partially missing'], major: ['When lamps are required: failure of both low-beam headlamps or both rearmost tail lamps', 'At all times: failure of a rearmost turn-indicator lamp or both rearmost brake lamps'] },
    { key: 'steering', label: 'Steering', minor: ['Steering wheel lash (free-play) is greater than normal'], major: ['Steering wheel is insecure or does not respond normally', 'Steering wheel lash exceeds the prescribed limit'] },
    { key: 'suspension', label: 'Suspension system', minor: ['Air leak in air suspension system', 'A broken spring leaf', 'Suspension fastener is loose, missing or broken'], major: ['Damaged (patched, cut, bruised, cracked to braid or deflated) air bag or insecure air bag mounting', 'Cracked or broken main spring leaf or more than one broken spring leaf', 'Part of a spring leaf or suspension is missing, shifted out of place or in contact with another component', 'Loose U-bolt'] },
    { key: 'tires', label: 'Tires', minor: ['Damaged tread or sidewall', 'Tire leaking, if the leak cannot be heard'], major: ['Flat tire', 'Tire leaking, if the leak can be felt or heard', 'Tread depth less than the wear limit', 'Tire in contact with another tire or a vehicle component other than a mud-flap', 'Tire marked \u201cNot for highway use\u201d', 'Exposed cords in the tread or outer sidewall'] },
    { key: 'wheels', label: 'Wheels, hubs and fasteners', minor: ['Hub oil below minimum level (when fitted with a sight glass)', 'Leaking wheel seal'], major: ['Wheel has loose, missing or ineffective fastener', 'Damaged, cracked or broken wheel, rim or attaching part', 'Evidence of imminent wheel, hub or bearing failure'] },
    { key: 'wipers', label: 'Windshield wiper / washer', minor: ['Control or system malfunction', 'Wiper blade damaged, missing or fails to adequately clear the driver\u2019s field of vision'], major: ['When wipers or washer are required: fails to adequately clear the driver\u2019s field of vision in the area swept by the driver\u2019s side wiper'] }
  ];
  var ST_LABEL = { ok: 'OK', minor: 'Minor defect', major: 'Major defect', na: 'N/A' };
  var KIND_LABEL = { pre_trip: 'Pre-trip', post_trip: 'Post-trip' };
  var CERT_TEXT = 'I certify that I inspected the vehicle(s) listed above today in accordance with Schedule 1 of NSC Standard 13, and that the defects recorded here are complete and accurate.';

  function openDefects(unitId) { return S.list('defects').filter(function (d) { return d.status === 'open' && (!unitId || d.unit_id === unitId); }); }
  function doNotDrive(unitId) { return openDefects(unitId).some(function (d) { return d.severity === 'major'; }); }
  function dndBadge(id) { return doNotDrive(id) ? '<span class="badge b-dnd">DO NOT DRIVE</span>' : ''; }
  function localDay(iso) { var d = new Date(iso); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function fmtDT(iso) { return iso ? localDay(iso) + ' ' + hhmm(iso) : ''; }
  function unitNo(id) { var u = (S.data.units || {})[id]; return u ? u.unit_number : '(deleted unit)'; }
  function resultBadge(r) { return '<span class="badge ' + (r === 'major' ? 'b-dnd' : r === 'minor' ? 'b-window1' : 'b-ok') + '">' + (r === 'major' ? 'Major defect' : r === 'minor' ? 'Minor defect' : 'No defects') + '</span>'; }
  function inspPending(i) {
    return !!S.outbox['inspections:' + i.id] || S.pendingFiles().some(function (p) { return p.indexOf(i.id + '/') === 0; }) ||
      Object.keys(S.outbox).some(function (k) { var d = k.indexOf('defects:') === 0 && (S.data.defects || {})[k.slice(8)]; return d && d.inspection_id === i.id; });
  }
  function syncTag(i) { return inspPending(i) ? '<span class="pending-tag">waiting to upload</span>' : '<span class="badge b-ok">synced</span>'; }
  function inspections() { return S.list('inspections').sort(function (a, b) { return String(b.inspected_at).localeCompare(String(a.inspected_at)); }); }
  function noPretripToday() {
    var t = today(), done = {};
    S.list('inspections').forEach(function (i) { if (i.kind === 'pre_trip' && localDay(i.inspected_at) === t) { done[i.unit_id] = 1; (i.trailer_ids || []).forEach(function (x) { done[x] = 1; }); } });
    var picked = {}, any = false;
    equipRows().forEach(function (e) { if (isToday(e.selected_at)) equipUnits(e).forEach(function (id) { picked[id] = any = true; }); });
    var list = DB.units.filter(function (u) { return (any ? picked[u.id] && u.status !== 'sold' : u.status === 'active') && !done[u.id]; }).sort(function (a, b) { return a.unit_number.localeCompare(b.unit_number, 'en', { numeric: true }); });
    list.basis = any ? 'picked' : 'active';
    return list;
  }
  function photoTag(path, cls) { return '<img class="' + (cls || 'thumb') + '" data-file="' + esc(path) + '" alt="photo">'; }
  // Work order / shop invoice PDFs live under logs/ and can show prices. Same rule as the history file buttons.
  function historyWoPdf(l) {
    if (!l || !(adminView() || leaseOwns(l.unit_id))) return '';
    var files = (l.file_paths || []).filter(function (p) { return /\/invoice-(?:WO|FG)-[^/]*\.pdf$/i.test(p); });
    return files.length ? files[files.length - 1] : '';
  }
  function openHistoryPdf(path) {
    if (!path) return;
    var links = document.querySelectorAll('a[data-file-link]'), a = null, i;
    for (i = 0; i < links.length; i++) if (links[i].getAttribute('data-file-link') === path) { a = links[i]; break; }
    if (a && a.getAttribute('href') && a.classList.contains('file-ready')) { a.click(); return; }
    S.fileUrl(path).then(function (url) {
      if (!url) { toast('That PDF is not on this device yet — needs service.'); return; }
      var t = document.createElement('a'); t.href = url; t.target = '_blank'; t.rel = 'noopener';
      document.body.appendChild(t); t.click(); t.remove();
    });
  }
  // fill <img data-file> from this device or Supabase Storage
  function hydrateFiles() {
    document.querySelectorAll('a[data-file-link]:not([data-done])').forEach(function (a) {
      a.setAttribute('data-done', '1');
      S.fileUrl(a.getAttribute('data-file-link')).then(function (url) {
        if (url) { a.href = url; a.target = '_blank'; a.classList.add('file-ready'); }
        else { a.removeAttribute('href'); a.classList.add('file-missing'); a.insertAdjacentHTML('beforeend', ' <span class="muted">(not on this device yet — needs service)</span>'); }
      });
    });
    document.querySelectorAll('img[data-file]:not([data-done])').forEach(function (img) {
      img.setAttribute('data-done', '1');
      S.fileUrl(img.getAttribute('data-file')).then(function (url) {
        if (url) { img.src = url; if (!img.closest('a')) { img.style.cursor = 'zoom-in'; img.onclick = function () { window.open(url, '_blank'); }; } }
        else { var s = document.createElement('span'); s.className = 'muted photo-missing'; s.textContent = '📷 photo not on this device yet (needs service)'; img.replaceWith(s); }
      });
    });
  }
  function defectList(list, opts) {
    opts = opts || {};
    if (!list.length) return '<p class="muted">No open defects. 🎉</p>';
    return '<div class="table-wrap"><table><thead><tr>' + (opts.unit ? '<th>Unit</th>' : '') + '<th>Defect</th><th>Reported</th><th>Status</th>' + (isAdmin() && !opts.noAction ? '<th></th>' : '') + '</tr></thead><tbody>' +
      list.map(function (d) {
        return '<tr class="' + (d.severity === 'major' ? 'r-expired' : 'r-window1') + '" data-defect="' + d.id + '">' + (opts.unit ? '<td><a href="#/unit/' + d.unit_id + '"><b>' + esc(unitNo(d.unit_id)) + '</b></a></td>' : '') +
          '<td><b>' + esc(d.item_label) + '</b> <span class="badge ' + (d.severity === 'major' ? 'b-dnd' : 'b-window1') + '">' + (d.severity === 'major' ? 'Major' : 'Minor') + '</span>' + (d.note ? '<div>' + esc(d.note) + '</div>' : '') +
          ((d.photo_paths || []).length ? '<div>' + d.photo_paths.map(function (p) { return photoTag(p); }).join('') + '</div>' : '') + pending('defects', d.id) + '</td>' +
          '<td>' + esc(fmtDT(d.reported_at)) + '<div class="muted">' + esc(driverName(d.reported_by, d.reported_by_name)) + '</div>' + (d.inspection_id ? '<a class="muted" href="#/inspection/' + d.inspection_id + '">inspection</a>' : '') + '</td>' +
          '<td>' + (d.status === 'open' ? '<b>Open</b>' : 'Repaired ' + esc(d.repaired_at || '') + (driverName(d.repaired_by, d.repaired_by_name) ? ' <span class="muted">by ' + esc(driverName(d.repaired_by, d.repaired_by_name)) + '</span>' : '') + '<div class="muted">' + esc(d.repair_note || '') + (adminView() && defectRepairCost(d.id) != null ? ' · ' + cad(defectRepairCost(d.id)) : '') + '</div>') + '</td>' +
          (isAdmin() && !opts.noAction ? '<td>' + (d.status === 'open' ? '<a class="btn sm" href="#/defect/' + d.id + '">Mark repaired</a>' : '') + '</td>' : '') + '</tr>';
      }).join('') + '</tbody></table></div>';
  }

  // ---------- driver portal ----------
  pages.portal = function () {
    var mine = myUnitList(), w = windows(), first = String(user.name || '').split(' ')[0];
    var todayPre = inspections().filter(function (i) { return i.driver_id === user.id && i.kind === 'pre_trip' && localDay(i.inspected_at) === today(); })[0];
    var todayPost = inspections().filter(function (i) { return i.driver_id === user.id && i.kind === 'post_trip' && localDay(i.inspected_at) === today(); })[0];
    var lastPost = inspections().filter(function (i) { return i.driver_id === user.id && i.kind === 'post_trip'; })[0];
    var eq = myEquipToday(), eqAny = myEquip();
    var eqNames = function (e) { return equipUnits(e).map(unitNo).join(' + '); };
    var tdo = SF ? SF.todo(user.id) : { docs: [], bulletins: [], training: [], tickets: 0, actions: [], flha: [] };
    var gaps = BD ? BD.myGaps() : 0, soon = BD && BD.mySoon ? BD.mySoon() : 0;
    var bindIds = BD && BD.mineIds ? BD.mineIds() : [];
    var bindHref = BD && BD.tileHref ? BD.tileHref() : (bindIds.length === 1 ? '#/binder/' + bindIds[0] : '#/binders');
    var loads = LT ? LT.monthSum(user.id) : { n: 0, m3: 0, hours: 0, wait: 0, chain: 0 };
    var month = today().slice(0, 7);
    var monthLbl = (function () { var d = new Date(+month.slice(0, 4), +month.slice(5, 7) - 1, 1); return d.toLocaleDateString('en-CA', { month: 'short', year: 'numeric' }); })();
    var warn = [];
    mine.forEach(function (u) { reminders(u.id).forEach(function (i) { if (i.cat === 'document' && (i.level === 'expired' || i.level === 'window1')) warn.push(i); }); });
    var myDefs = [];
    mine.forEach(function (u) { openDefects(u.id).forEach(function (d) { myDefs.push(d); }); });
    var myDnd = mine.filter(function (u) { return doNotDrive(u.id); });
    var recent = inspections().filter(function (i) { return i.driver_id === user.id; });
    var recentMonth = recent.filter(function (i) { return String(i.inspected_at).slice(0, 7) === month; });
    var insp = todayPre || recent[0];
    function lastWhen(iso) {
      if (!iso) return '';
      if (isToday(iso)) return 'today ' + hhmm(iso);
      if (localDay(iso) === addDays(today(), -1)) return 'yesterday ' + hhmm(iso);
      return fmtDT(iso);
    }
    var tripUnit = eq && eq.truck_id && S.get('units', eq.truck_id) ? '&unit=' + eq.truck_id : '';
    var warnUnits = mine.filter(function (u) { return warn.some(function (i) { return i.unit.id === u.id; }) || myDefs.some(function (d) { return d.unit_id === u.id; }); });
    var myDefUnits = myDefs.map(function (d) { return d.unit_id; }).filter(function (x, n, a) { return a.indexOf(x) === n; });
    var postSub = todayPost ? ('Completed today ' + hhmm(todayPost.inspected_at)) : (lastPost ? ('End of shift · last one ' + lastWhen(lastPost.inspected_at)) : 'End of shift');
    var todayTiles = [
      { id: 'tile-pretrip', ic: 'checkCircle', cls: todayPre ? 's-ok' : 's-window1', val: todayPre ? 'Done' : 'Start', valCls: 'lbl', title: 'Pre-trip', sub: todayPre ? ('Completed today ' + hhmm(todayPre.inspected_at) + (todayPre.unit_id ? ' · Unit ' + unitNo(todayPre.unit_id) : '')) : 'Not done today', href: '#/pretrip?kind=pre_trip' + (todayPre ? '' : tripUnit) },
      { id: 'tile-posttrip', ic: 'clipboard', cls: todayPost ? 's-ok' : 's-window1', val: todayPost ? 'Done' : 'Due', valCls: 'lbl', title: 'Post-trip', sub: postSub, href: '#/pretrip?kind=post_trip' + (todayPost ? '' : tripUnit) },
      { id: 'go-flha', ic: 'hardhat', cls: 's-flha', val: 'Start', valCls: 'lbl', title: 'Start FLHA', sub: 'New field-level hazard assessment', href: '#/flha/new' },
      { id: 'go-incident', ic: 'siren', cls: 's-inc', val: 'Report', valCls: 'lbl', title: 'Report incident', sub: 'Near miss, injury or damage', href: '#/incident/new' },
      { id: 'go-inspector', ic: 'eye', cls: eq || bindIds.length ? 's-ok' : 's-missing', val: eq || bindIds.length ? 'Ready' : 'Open', valCls: 'lbl', title: 'Show inspector', sub: eq ? ('Binder for ' + eqNames(eq)) : 'Open the binder for the inspector', href: '#/inspector' }
    ];
    // Sixth Today tile, in the open spot beside Show inspector. Same icon, counts and
    // destination as the existing Repairs needed menu item / Maintenance tile; anyone
    // who can already open that page sees this, with the units they can already see there.
    var rpHome = repairsTile();
    if (!rpHome.val) { rpHome.val = 'None'; rpHome.valCls = 'lbl'; }
    todayTiles.push(rpHome);
    var todo = [
      { id: 'todo-docs', ic: 'book', cls: tdo.docs.length ? 't-due' : 't-done', val: tdo.docs.length ? tdo.docs.length : '✓', title: tdo.docs.length ? 'Policies to read & sign' : 'Policies signed', sub: tdo.docs.length ? tdo.docs.map(function (d) { return d.title; }).slice(0, 2).join(', ') : 'No policies waiting', href: SF ? SF.todoHref('docs', tdo) : '#/library?cat=policy' },
      { id: 'todo-bulletins', ic: 'megaphone', cls: tdo.bulletins.length ? 't-info' : 't-done', val: tdo.bulletins.length ? tdo.bulletins.length : '✓', title: 'Bulletins', sub: tdo.bulletins.length ? (tdo.bulletins[0].title || 'Bulletin to acknowledge') : 'Bulletins read', href: SF ? SF.todoHref('bulletins', tdo) : '#/bulletins' },
      { id: 'todo-training', ic: 'shield', cls: tdo.training.length ? 't-due' : 't-done', val: tdo.training.length ? tdo.training.length : '✓', title: 'Training', sub: tdo.training.length ? tdo.training.length + ' assigned' : 'All assigned training is up to date', href: SF ? SF.todoHref('training', tdo) : '#/training' },
      { id: 'todo-tickets', ic: 'award', cls: tdo.tickets ? 't-info' : 't-done', val: tdo.tickets ? tdo.tickets : '✓', title: 'Tickets / licence', sub: tdo.tickets ? (tdo.ticketItems || []).map(function (x) { return x.label; }).slice(0, 3).join(', ') || 'Expiring or due soon' : 'Tickets current', href: SF ? SF.todoHref('tickets', tdo) : '#/tickets' },
      { id: 'todo-wallet', ic: 'wallet', cls: tdo.wallet ? 't-due' : 't-done', val: tdo.wallet ? tdo.wallet : '✓', title: 'Wallet cards', sub: tdo.wallet ? (tdo.wallet + ' card' + (tdo.wallet === 1 ? '' : 's') + ' awaiting your signature') : 'All wallet cards signed', href: SF ? SF.todoHref('wallet', tdo) : '#/wallet-cards' },
      { id: 'todo-actions', ic: 'target', cls: tdo.actions.length ? 't-info' : 't-done', val: tdo.actions.length, title: 'Corrective actions', sub: tdo.actions.length ? tdo.actions.length + ' action' + (tdo.actions.length === 1 ? '' : 's') + ' assigned to you' : 'Nothing assigned to you', href: SF ? SF.todoHref('actions', tdo) : '#/actions' },
      { id: 'todo-flha', ic: 'hardhat', cls: tdo.flha.length ? 't-info' : 't-done', val: tdo.flha.length, title: 'Open FLHA', sub: tdo.flha.length ? 'Field-level assessment to close out' : 'Nothing to close out', href: tdo.flha.length ? '#/flha/' + tdo.flha[0].id : '#/flha' },
      { id: 'todo-binder', ic: 'binder', cls: gaps ? 't-due' : (soon ? 't-info' : 't-done'), val: gaps || soon || '✓', title: 'Binder papers', sub: gaps ? (gaps + ' item' + (gaps === 1 ? '' : 's') + ' missing / overdue' + (soon ? ' · ' + soon + ' due soon' : '')) : (soon ? soon + ' item' + (soon === 1 ? '' : 's') + ' due ≤ 30 days' : 'Binder papers on file'), href: bindHref }
    ];
    var work = [
      { id: 'lt-mine', ic: 'fileText', cls: 's-loads', val: loads.n, title: 'My loads — ' + monthLbl, sub: loads.n + ' tickets · ' + n2short(loads.m3) + ' m³ · ' + n2short(loads.hours) + ' hrs · ' + n2short(loads.wait) + ' hr wait', href: '#/loads' },
      { id: 'lt-add-home', ic: 'plus', cls: 's-action', val: 'Add', valCls: 'lbl', title: 'Add load ticket', sub: "New ticket for today's run", href: '#/load/new' },
      { id: 'tile-equip', ic: 'truck', cls: eq ? 's-ok' : 's-window1', val: eq && eq.truck_id ? unitNo(eq.truck_id) : (eqAny && eqAny.truck_id ? unitNo(eqAny.truck_id) : 'Pick'), valCls: (eq && eq.truck_id) || (eqAny && eqAny.truck_id) ? '' : 'lbl', title: 'My equipment today', sub: eq ? (eqNames(eq) + ' · picked ' + hhmm(eq.selected_at)) : (eqAny && equipUnits(eqAny).length ? ('Last picked: ' + eqNames(eqAny) + ' — confirm for today') : 'Pick the truck and trailer(s) for today'), href: '#/equipment' },
      { id: 'tile-my-units', ic: 'trailer', cls: dashTone(warn.length + myDefs.length, 's-expired', 's-window1'), val: mine.length, title: 'My units', sub: mine.length ? (mine.map(function (u) { return u.unit_number; }).join(', ') + (warn.length || myDefs.length ? ' · ' + warn.length + ' warning' + (warn.length === 1 ? '' : 's') + (myDefs.length ? ', ' + myDefs.length + ' defect' + (myDefs.length === 1 ? '' : 's') : '') : ' · all clear')) : 'No units assigned or picked', href: warnUnits.length === 1 ? remHref(warn.filter(function (i) { return i.unit.id === warnUnits[0].id; }), '#/unit/' + warnUnits[0].id) : warnUnits.length ? '#/units?mine=1&attn=1' : '#/units?mine=1' },
      { id: 'tile-expiries', ic: 'calendar', cls: dashTone(warn.filter(function (i) { return i.level === 'expired'; }).length, 's-expired', 's-window1'), val: warn.length, title: 'Expiries on my units', sub: warn.length ? itemBits(warn) : 'Insurance, registration and CVIP are current', href: remHref(warn, '#/dashboard?cat=document&level=expired,window1&mine=1') },
      { id: 'tile-defects', ic: 'alert', cls: dashTone(myDefs.length, 's-defects'), val: myDefs.length, title: 'Open defects', sub: myDefs.length ? myDefs.map(function (d) { return unitNo(d.unit_id) + ' ' + d.item_label + ' (' + d.severity + ')'; }).join(', ') : 'No open defects on your units', href: myDefUnits.length === 1 ? '#/repairs?unit=' + myDefUnits[0] : '#/inspections?defects=1&mine=1' },
      { id: 'tile-dnd', ic: 'stop', cls: dashTone(myDnd.length, 's-dnd'), val: myDnd.length, title: 'Do not drive', sub: myDnd.length ? myDnd.map(function (u) { return u.unit_number; }).join(', ') + ' — major defect' : 'None of your units are flagged', href: myDnd.length === 1 ? '#/repairs?unit=' + myDnd[0].id : '#/units?dnd=1&mine=1' },
      { id: 'tile-recent', ic: 'clipboard', cls: 's-inspect', val: recentMonth.length, title: 'Recent inspections', sub: insp ? ('Last ' + (KIND_LABEL[insp.kind] || insp.kind) + ' ' + (isToday(insp.inspected_at) ? 'today ' + hhmm(insp.inspected_at) : fmtDT(insp.inspected_at))) : 'None yet', href: '#/inspections' }
    ];
    // last post-trip sub-line can get messy; simplify if needed after tests
    var pay = LT && LT.payOverviewTiles ? LT.payOverviewTiles(user.id) : null;
    var payMain = pay ? pay.tiles.filter(function (t) { return t.id === 'tile-pay-mine'; }) : [];
    var payMore = pay ? pay.tiles.filter(function (t) { return t.id !== 'tile-pay-mine'; }) : [];
    var payBlock = pay ? (dashSection('This month', payMain, payMore, { id: 'lt-pay-month', moreId: 'more-pay' }) +
      '<div class="card lt-pay-overview" id="lt-pay-overview">' + LT.payHomeCardHtml(pay.sum, user.id) + '</div>') : '';
    var todayMain = [todayTiles[0], work.filter(function (t) { return t.id === 'tile-equip'; })[0], work.filter(function (t) { return t.id === 'lt-add-home'; })[0]].filter(Boolean);
    var todayMore = todayTiles.slice(1);
    var todoDue = todo.filter(function (t) { return /t-due|t-info/.test(t.cls || ''); });
    var todoRest = todo.filter(function (t) { return !/t-due|t-info/.test(t.cls || ''); });
    var todoOrder = todoDue.concat(todoRest);
    var workMain = work.filter(function (t) { return t.id === 'lt-mine' || t.id === 'tile-my-units' || t.id === 'tile-expiries'; });
    var workMore = work.filter(function (t) { return t.id === 'tile-defects' || t.id === 'tile-dnd' || t.id === 'tile-recent'; });
    if (myDnd.length) {
      workMain = workMain.concat(workMore.filter(function (t) { return t.id === 'tile-dnd'; }));
      workMore = workMore.filter(function (t) { return t.id !== 'tile-dnd'; });
    }
    layout('Home', '<h1>' + icon('home') + ' Hi ' + esc(first) + '</h1><p class="page-lead">' + prettyDay(today()) + '</p>' + (DS ? DS.signBanner() : '') +
      dashSection('Today', todayMain, todayMore, { moreId: 'more-today', gridClass: 'big-actions' }) +
      payBlock +
      dashSection('Things to do', todoOrder.slice(0, 3), todoOrder.slice(3), { id: 'todo', moreId: 'more-todo' }) +
      dashSection('My work', workMain, workMore, { moreId: 'more-work' }) + myUnitsLeaveCard() + dashLinks());
  };

  // ---------- pre-trip / post-trip form ----------
  var PT = null; // draft photos + signature state for the form on screen
  pages.pretrip = function (q) {
    var kind = q.kind === 'post_trip' ? 'post_trip' : 'pre_trip';
    PT = rerender && PT ? { photos: PT.photos, sig: false } : { photos: {}, sig: false };
    var units = DB.units.filter(function (u) { return u.status !== 'sold'; }).sort(function (a, b) { return a.unit_number.localeCompare(b.unit_number, 'en', { numeric: true }); });
    var trucks = units.filter(isPowerUnit), trailers = units.filter(function (u) { return u.type === 'trailer'; });
    var eq = myEquipToday(), eqTruck = eq && eq.truck_id && S.get('units', eq.truck_id), eqTr = eq ? (eq.trailer_ids || []).filter(function (id) { return S.get('units', id); }) : [];
    var pick = q.unit && S.get('units', q.unit), myTruck = (pick && isPowerUnit(pick) ? pick : null) || eqTruck || trucks.filter(function (u) { return u.driver_id === user.id; })[0];
    var myTrailer = (pick && pick.type === 'trailer' ? pick : null) || (eq ? S.get('units', eqTr[0]) : trailers.filter(function (u) { return u.driver_id === user.id; })[0]);
    var myTrailer2 = eq && !(pick && pick.type === 'trailer') ? eqTr[1] : '';
    var opt = function (u) { return [u.id, u.unit_number + (u.make ? ' — ' + [u.year, u.make, u.model].filter(Boolean).join(' ') : '') + (doNotDrive(u.id) ? ' (DO NOT DRIVE)' : '')]; };
    var now = new Date(), nowLocal = localDay(now.toISOString()) + 'T' + pad(now.getHours()) + ':' + pad(now.getMinutes());
    var item = function (s) {
      var defs = '<details class="defs"><summary>What counts as minor / major?</summary>' + (s.minor.length ? '<b>Minor:</b><ul>' + s.minor.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') +
        (s.major.length ? '<b>Major:</b><ul>' + s.major.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '') + '</details>';
      return '<div class="card pt-item" id="it-' + s.key + '" data-key="' + s.key + '"><div class="pt-head"><b>' + esc(s.label) + '</b></div>' + defs +
        '<div class="seg" role="radiogroup">' + ['ok', 'minor', 'major'].concat(s.na ? ['na'] : []).map(function (v) {
          return '<label class="seg-' + v + '"><input type="radio" name="st_' + s.key + '" value="' + v + '">' + (v === 'ok' ? '✓ OK' : v === 'minor' ? 'Minor' : v === 'major' ? 'MAJOR' : 'N/A') + '</label>';
        }).join('') + '</div>' +
        '<div class="defect-box" hidden><label>On unit<select name="unit_' + s.key + '" class="defect-unit"></select></label>' +
        field('Describe the defect', 'note_' + s.key, '', { type: 'textarea', placeholder: 'What and where (e.g. right rear outer tire flat)' }) +
        '<div class="photo-row"><label class="btn sm sec photo-btn">📷 Add photo<input type="file" accept="image/*" capture="environment" data-photo="' + s.key + '" hidden></label><span class="thumbs" id="ph-' + s.key + '"></span></div></div>' +
        '<label class="confirm"><input type="checkbox" name="cf_' + s.key + '" data-confirm> I checked this</label></div>';
    };
    layout(KIND_LABEL[kind] + ' inspection', '<h1>' + KIND_LABEL[kind] + ' inspection</h1>' +
      '<div class="flash warn">Minor and major defects follow <b>Schedule 1 of NSC Standard 13</b> (Alberta trip inspection). <b>A unit with a major defect must not be driven.</b> Record and report minor defects too. Works offline — it uploads when you have service.</div>' +
      '<form data-form="pretrip" data-kind="' + kind + '" id="pt-form"><div class="card">' + (eq ? '<p class="muted" id="pt-eq-note">Filled in from your equipment for today. If you change the truck or trailers here, your equipment for today is updated too.</p>' : '<p class="muted" id="pt-eq-note">The units you inspect here become your equipment for today.</p>') + '<div class="grid">' +
      select('Truck or light duty *', 'unit_id', [['', '— choose —']].concat(trucks.map(opt)), myTruck ? myTruck.id : '') +
      select('Trailer 1 (optional)', 'trailer1', [['', '— none —']].concat(trailers.map(opt)), myTrailer ? myTrailer.id : '') +
      select('Trailer 2 (optional)', 'trailer2', [['', '— none —']].concat(trailers.map(opt)), myTrailer2 || '') +
      field('Odometer (km) *', 'odometer', myTruck ? myTruck.odometer : '', { type: 'number', required: true, extra: 'min="0" inputmode="numeric"' }) +
      field('Date and time', 'inspected_at', nowLocal, { type: 'datetime-local', required: true }) +
      '<label>Location<span class="loc-row"><input type="text" name="location" placeholder="e.g. Nisku yard, Hwy 43 at Valleyview"><button type="button" class="btn sm sec" data-act="gps">📍 GPS</button></span><input type="hidden" name="latitude"><input type="hidden" name="longitude"></label>' +
      '</div></div>' +
      '<div class="actions sticky-actions"><button type="button" class="btn sec" data-act="all-ok">Mark all not-yet-answered OK</button><span class="muted" id="pt-progress"></span></div>' +
      SCHEDULE1.map(item).join('') +
      '<div class="card"><h2 style="margin-top:0">Sign</h2>' + field('Your name *', 'driver_name', user.name, { required: true }) +
      '<div class="sig-wrap"><canvas id="sig" height="160"></canvas><button type="button" class="btn sm sec" data-act="sig-clear">Clear</button></div><div class="muted">Sign with your finger above.</div>' +
      '<label class="confirm"><input type="checkbox" name="certify"> ' + esc(CERT_TEXT) + '</label>' +
      '<div class="actions"><button class="big">Submit inspection</button><a class="btn sec" href="#/">Cancel</a></div><p class="muted">After you submit, the inspection can’t be changed.</p></div></form>');
    initPretripForm();
    Object.keys(PT.photos).forEach(ptThumbs);
  };
  function ptForm() { return document.getElementById('pt-form'); }
  function ptUnits(f) { return ['unit_id', 'trailer1', 'trailer2'].map(function (n) { return f.elements[n].value; }).filter(Boolean); }
  function ptRefreshUnits() {
    var f = ptForm(); if (!f) return; var ids = ptUnits(f);
    f.querySelectorAll('select.defect-unit').forEach(function (s) { var cur = s.value; s.innerHTML = ids.map(function (id) { return '<option value="' + id + '"' + (id === cur ? ' selected' : '') + '>' + esc(unitNo(id)) + '</option>'; }).join(''); });
  }
  function ptProgress() {
    var f = ptForm(); if (!f) return;
    var answered = 0, confirmed = 0;
    SCHEDULE1.forEach(function (s) {
      var v = (f.querySelector('input[name="st_' + s.key + '"]:checked') || {}).value, card = document.getElementById('it-' + s.key);
      if (v) answered++; if (f.elements['cf_' + s.key].checked) confirmed++;
      card.querySelectorAll('.seg label').forEach(function (l) { l.classList.toggle('on', l.querySelector('input').checked); });
      card.querySelector('.defect-box').hidden = !(v === 'minor' || v === 'major');
      card.classList.toggle('is-major', v === 'major'); card.classList.toggle('is-minor', v === 'minor'); card.classList.toggle('unconfirmed', !!v && !f.elements['cf_' + s.key].checked);
    });
    document.getElementById('pt-progress').textContent = answered + '/' + SCHEDULE1.length + ' answered · ' + confirmed + '/' + SCHEDULE1.length + ' checked';
  }
  function initPretripForm() {
    ptRefreshUnits(); ptProgress();
    var c = document.getElementById('sig'), ctx = c.getContext('2d'), drawing = false, last = null;
    var size = function () { var r = window.devicePixelRatio || 1, w = c.parentNode.clientWidth - 4; c.style.width = w + 'px'; c.style.height = '160px'; c.width = w * r; c.height = 160 * r; ctx.setTransform(r, 0, 0, r, 0, 0); ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111'; PT.sig = false; };
    size();
    var pos = function (e) { var b = c.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    c.addEventListener('pointerdown', function (e) { drawing = true; last = pos(e); c.setPointerCapture(e.pointerId); e.preventDefault(); });
    c.addEventListener('pointermove', function (e) { if (!drawing) return; var p = pos(e); ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; PT.sig = true; dirty = true; e.preventDefault(); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) { c.addEventListener(ev, function () { drawing = false; }); });
    c.style.touchAction = 'none';
    c.addEventListener('sig-restored', function () { if (PT) PT.sig = true; });
  }
  // shrink a phone photo to ~1280 px JPEG at 70 % quality before keeping it
  function compressImage(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var max = 1280, sc = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * sc)); c.height = Math.max(1, Math.round(img.naturalHeight * sc));
        var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(function (b) { b ? res(b) : rej(new Error('Could not compress photo')); }, 'image/jpeg', 0.7);
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('Could not read that photo')); };
      img.src = url;
    });
  }
  function ptAddPhoto(key, file) {
    if (!file) return;
    compressImage(file).then(function (blob) {
      var list = PT.photos[key] = PT.photos[key] || []; list.push({ blob: blob, url: URL.createObjectURL(blob) }); dirty = true; ptThumbs(key);
    }).catch(function (e) { toast(e.message); });
  }
  function ptThumbs(key) {
    var el = document.getElementById('ph-' + key); if (!el) return;
    el.innerHTML = (PT.photos[key] || []).map(function (p, n) { return '<span class="thumb-wrap"><img class="thumb" src="' + p.url + '" alt="photo ' + (n + 1) + '" data-kb="' + Math.round(p.blob.size / 1024) + '"><button type="button" class="thumb-x" data-act="photo-remove" data-key="' + key + '" data-n="' + n + '">✕</button></span>'; }).join('');
  }

  // ---------- inspections list / detail / print ----------
  function filteredInspections(q) {
    var mineIds = q.mine === '1' ? myUnitList().map(function (u) { return u.id; }) : null;
    return inspections().filter(function (i) {
      var day = localDay(i.inspected_at);
      return (!mineIds || mineIds.indexOf(i.unit_id) >= 0) && (!q.unit || i.unit_id === q.unit || (i.trailer_ids || []).indexOf(q.unit) >= 0) && (!q.driver || i.driver_id === q.driver) &&
        (!q.from || day >= q.from) && (!q.to || day <= q.to) && (q.defects !== '1' || i.result !== 'ok') && (!q.kind || i.kind === q.kind);
    });
  }
  pages.inspections = function (q) {
    var list = filteredInspections(q), units = DB.units.slice().sort(function (a, b) { return a.unit_number.localeCompare(b.unit_number, 'en', { numeric: true }); });
    var nopt = q.pretrip === 'missing' ? noPretripToday() : [];
    var mineIds = q.mine === '1' ? myUnitList().map(function (u) { return u.id; }) : null;
    var defsOpen = q.defects === '1' ? openDefects().filter(function (d) { return !mineIds || mineIds.indexOf(d.unit_id) >= 0; }) : [];
    var defMajor = defsOpen.filter(function (d) { return d.severity === 'major'; }).length;
    var defsPre = defsOpen.filter(function (d) { return d.inspection_id; });
    var defCard = q.defects === '1' ? tileWhy(esc(defsOpen.length + (defsOpen.length === 1 ? ' open defect' : ' open defects') + (mineIds ? ' on your units' : '') + (defMajor ? ' — ' + defMajor + ' major (do not drive)' : '') + '.'), '#/inspections', 'Show all inspections') +
      (defsPre.length ? '<div class="card" id="open-defects-list"><h2 style="margin-top:0">Pre-trip defects (' + defsPre.length + ')</h2>' + defectList(defsPre, { unit: true }) + '</div>' : '') : '';
    var missing = q.pretrip === 'missing' ? '<div class="card" id="no-pretrip-list"><h2 style="margin-top:0">No pre-trip today (' + nopt.length + ')</h2>' +
      (nopt.length ? '<div class="chips">' + nopt.map(function (u) { return '<a class="chip" href="#/unit/' + u.id + '">' + esc(u.unit_number) + ' <span class="muted">' + esc(typeLabel(u.type)) + '</span></a>'; }).join('') + '</div><p class="muted">' +
        (nopt.basis === 'picked' ? 'Units drivers picked today' : 'Active units (no driver has picked equipment today yet)') + ' with no pre-trip recorded today (' + today() + ').</p>' :
        '<p class="muted">' + (nopt.basis === 'picked' ? 'Every unit drivers picked today has a pre-trip. 🎉' : 'Every active unit has a pre-trip today. 🎉') + '</p>') + '</div>' : '';
    var sheetOpen = q.defects === '1' ? defsOpen.filter(function (d) { return !d.inspection_id; }) : [];
    if (sheetOpen.length) missing += '<div class="card" id="sheet-defects"><h2 style="margin-top:0">Repair sheet items (' + sheetOpen.length + ')</h2>' + defectList(sheetOpen, { unit: true }) + '<p class="muted"><a href="#/repairs">Open Repairs needed</a> to see every unit and add more.</p></div>';
    layout(q.pretrip === 'missing' ? 'No pre-trip today' : (q.defects === '1' ? 'Open defects' : 'Inspections'),
      '<h1>' + (q.pretrip === 'missing' ? 'No pre-trip today' : (q.defects === '1' ? 'Open defects' : 'Trip inspections')) + '</h1>' + defCard + missing +
      '<form data-form="insp-filter" class="filters card">' +
      select('Unit', 'unit', [['', 'All units']].concat(units.map(function (u) { return [u.id, u.unit_number]; })), q.unit) +
      select('Driver', 'driver', [['', 'All drivers']].concat(DB.users.map(function (u) { return [u.id, u.name]; })), q.driver) +
      field('From', 'from', q.from, { type: 'date' }) + field('To', 'to', q.to, { type: 'date' }) +
      '<label class="confirm" style="align-self:center"><input type="checkbox" name="defects" value="1"' + (q.defects === '1' ? ' checked' : '') + '> Defects only</label>' +
      '<label class="confirm" style="align-self:center"><input type="checkbox" name="pretrip" value="missing"' + (q.pretrip === 'missing' ? ' checked' : '') + '> No pre-trip today</label>' +
      '<button>Filter</button></form>' +
      '<div class="actions"><a class="btn" href="#/pretrip?kind=pre_trip">+ New pre-trip</a><button class="btn sec" data-act="csv-inspections">⬇ Export CSV</button><span class="muted">' + list.length + ' inspection(s)</span></div>' +
      '<div class="card table-wrap"><table><thead><tr><th>Date</th><th>Type</th><th>Unit(s)</th><th>Driver</th><th class="hide-sm">Odometer</th><th>Result</th><th class="hide-sm">Sync</th></tr></thead><tbody>' +
      (list.map(function (i) {
        return '<tr class="' + (i.result === 'major' ? 'r-expired' : i.result === 'minor' ? 'r-window1' : '') + '"><td><a href="#/inspection/' + i.id + '">' + esc(fmtDT(i.inspected_at)) + '</a></td><td>' + esc(KIND_LABEL[i.kind]) + '</td><td><b>' + esc(unitNo(i.unit_id)) + '</b>' +
          ((i.trailer_ids || []).length ? '<div class="muted">+ ' + i.trailer_ids.map(unitNo).map(esc).join(', ') + '</div>' : '') + '</td><td>' + esc(i.driver_name) + '</td><td class="hide-sm">' + km(i.odometer) + '</td><td>' + resultBadge(i.result) + '</td><td class="hide-sm">' + syncTag(i) + '</td></tr>';
      }).join('') || '<tr><td colspan="7" class="muted">No inspections found.</td></tr>') + '</tbody></table></div>');
  };
  pages.inspection = function (q, id) {
    var i = S.get('inspections', id); if (!i) { flash('err', 'Inspection not found on this device.'); return go('#/inspections'); }
    var defs = S.list('defects').filter(function (d) { return d.inspection_id === i.id; });
    var stCls = { ok: 'b-ok', minor: 'b-window1', major: 'b-dnd', na: 'b-unknown' };
    var canDelInsp = isAdmin() || (user && i.driver_id === user.id);
    layout('Inspection', '<h1>' + esc(KIND_LABEL[i.kind]) + ' inspection <span class="muted">' + esc(unitNo(i.unit_id)) + '</span></h1>' +
      (defs.some(function (d) { return d.severity === 'major' && d.status === 'open'; }) ? '<div class="dnd-msg big">⛔ Major defect — ' + esc(unitNo(defs.filter(function (d) { return d.severity === 'major' && d.status === 'open'; })[0].unit_id)) + ' must not be driven until repaired.</div>' : '') +
      '<div class="actions"><a class="btn" href="#/inspection/' + i.id + '/print">🖨 Printable / PDF</a><a class="btn sec" href="#/inspections">All inspections</a>' + syncTag(i) + (canDelInsp ? '<button type="button" class="btn sec danger" data-act="delete-inspection" data-id="' + i.id + '" id="insp-delete">Delete</button>' : '') + '</div>' +
      '<div class="card"><dl class="kv"><dt>Date / time</dt><dd>' + esc(fmtDT(i.inspected_at)) + '</dd><dt>Driver</dt><dd>' + esc(i.driver_name) + '</dd><dt>Truck / tractor</dt><dd><a href="#/unit/' + i.unit_id + '">' + esc(unitNo(i.unit_id)) + '</a></dd>' +
      '<dt>Trailer(s)</dt><dd>' + (((i.trailer_ids || []).map(unitNo).map(esc).join(', ')) || '—') + '</dd><dt>Odometer</dt><dd>' + (km(i.odometer) || '—') + '</dd>' +
      '<dt>Location</dt><dd>' + esc(i.location || '—') + (i.latitude != null ? ' <span class="muted">(' + Number(i.latitude).toFixed(5) + ', ' + Number(i.longitude).toFixed(5) + ')</span>' : '') + '</dd><dt>Result</dt><dd>' + resultBadge(i.result) + '</dd></dl></div>' +
      '<h2>Defects found (' + defs.length + ')</h2><div class="card">' + (defs.length ? defectList(defs, { unit: true }) : '<p class="muted">No defects reported.</p>') + '</div>' +
      '<h2>Checklist</h2><div class="card table-wrap"><table><tbody>' + (i.items || []).map(function (it) {
        return '<tr><td>' + esc(it.label) + (it.note ? '<div class="muted">' + esc(it.note) + '</div>' : '') + '</td><td><span class="badge ' + (stCls[it.status] || '') + '">' + esc(ST_LABEL[it.status] || it.status) + '</span></td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<h2>Signature</h2><div class="card"><p class="muted">' + esc(CERT_TEXT) + '</p>' + (i.signature_path ? photoTag(i.signature_path, 'sig-img') : '') + '<div><b>' + esc(i.driver_name) + '</b> · ' + esc(fmtDT(i.inspected_at)) + '</div></div>' +
      (isAdmin() ? '<h2>Admin repair note</h2><form data-form="insp-note" data-id="' + i.id + '" class="card">' + field('', 'repair_note', i.repair_note, { type: 'textarea', placeholder: 'e.g. Tire replaced by Kal Tire 2026-12-01, unit returned to service' }) + '<button>Save note</button><span class="muted"> The inspection itself can’t be changed.</span></form>' :
        (i.repair_note ? '<h2>Admin repair note</h2><div class="card">' + esc(i.repair_note) + '</div>' : '')));
  };
  pages.inspectionPrint = function (q, id) {
    var i = S.get('inspections', id); if (!i) return go('#/inspections');
    var s = DB.settings, defs = S.list('defects').filter(function (d) { return d.inspection_id === i.id; });
    applyTheme(); dirty = false;
    // v87 fix: the printable inspection replaces the whole #app, which is overflow:hidden, and drops #page-scroll
    // (the app's only scrolling area), so on a phone nothing could scroll (same bug as the v86 pay statement).
    var printHtml = '<div class="print-page"><div class="no-print actions"><button onclick="window.print()">🖨 Print / Save as PDF</button><a class="btn sec" href="#/inspection/' + i.id + '">Back</a></div>' +
      '<div class="print-head">' + (logoSrc() ? '<img src="' + esc(logoSrc()) + '" alt="logo">' : '') + '<div><h1>' + esc(s.company_name) + '</h1><div>Daily Trip Inspection Report — ' + esc(KIND_LABEL[i.kind]) + '</div><div class="muted">NSC Standard 13, Schedule 1 (truck, tractor and trailer)</div></div></div>' +
      '<table class="print-kv"><tr><th>Date / time</th><td>' + esc(fmtDT(i.inspected_at)) + '</td><th>Driver</th><td>' + esc(i.driver_name) + '</td></tr>' +
      '<tr><th>Truck / tractor</th><td>' + esc(unitLine(i.unit_id)) + '</td><th>Odometer</th><td>' + (km(i.odometer) || '—') + '</td></tr>' +
      '<tr><th>Trailer(s)</th><td>' + ((i.trailer_ids || []).map(unitLine).map(esc).join('<br>') || '—') + '</td><th>Location</th><td>' + esc(i.location || '—') + '</td></tr>' +
      '<tr><th>Result</th><td colspan="3"><b>' + (i.result === 'major' ? 'MAJOR DEFECT — DO NOT DRIVE' : i.result === 'minor' ? 'Minor defect(s) reported' : 'No defects found') + '</b></td></tr></table>' +
      '<h2>Inspection items</h2><table class="print-items"><thead><tr><th>Item</th><th>Result</th><th>Notes</th></tr></thead><tbody>' + (i.items || []).map(function (it) {
        return '<tr class="' + (it.status === 'major' ? 'p-major' : it.status === 'minor' ? 'p-minor' : '') + '"><td>' + esc(it.label) + '</td><td>' + esc(ST_LABEL[it.status] || it.status) + '</td><td>' + esc([it.unit_id && it.unit_id !== i.unit_id ? 'Unit ' + unitNo(it.unit_id) : '', it.note].filter(Boolean).join(' — ')) + '</td></tr>';
      }).join('') + '</tbody></table>' +
      (defs.length ? '<h2>Defects and repairs</h2><table class="print-items"><thead><tr><th>Unit</th><th>Defect</th><th>Status</th></tr></thead><tbody>' + defs.map(function (d) {
        return '<tr><td>' + esc(unitNo(d.unit_id)) + '</td><td><b>' + esc(d.item_label) + '</b> (' + d.severity + ')' + (d.note ? ': ' + esc(d.note) : '') + ((d.photo_paths || []).length ? '<div>' + d.photo_paths.map(function (p) { return photoTag(p, 'print-photo'); }).join('') + '</div>' : '') + '</td><td>' +
          (d.status === 'open' ? 'OPEN' : 'Repaired ' + esc(d.repaired_at || '') + (d.repair_note ? ': ' + esc(d.repair_note) : '')) + '</td></tr>';
      }).join('') + '</tbody></table>' : '') +
      (i.repair_note ? '<h2>Carrier repair note</h2><p>' + esc(i.repair_note) + '</p>' : '') +
      '<h2>Driver certification</h2><p>' + esc(CERT_TEXT) + '</p><div class="print-sig">' + (i.signature_path ? photoTag(i.signature_path, 'sig-img') : '') + '<div>' + esc(i.driver_name) + ' — ' + esc(fmtDT(i.inspected_at)) + '</div></div>' +
      '<p class="muted print-foot">Report ID ' + esc(i.id) + ' · printed ' + esc(fmtDT(new Date().toISOString())) + '</p></div>';
    app.innerHTML = '<div class="page-scroll print-scroll" id="page-scroll">' + printHtml + '</div>';
    pageScrollTo(0, 0); hydrateFiles();
  };
  function unitLine(id) { var u = (S.data.units || {})[id]; return u ? u.unit_number + ' — ' + [u.year, u.make, u.model].filter(Boolean).join(' ') + (u.plate ? ' · plate ' + u.plate + ' (' + u.province + ')' : '') + (u.vin ? ' · VIN ' + u.vin : '') : '(deleted unit)'; }
  pages.defect = function (q, id) {
    var d = S.get('defects', id); if (!d) return go('#/');
    layout('Repair defect', '<h1>Mark defect repaired</h1><div class="card">' + defectList([d], { unit: true, noAction: true }) + '</div>' +
      (d.status === 'repaired' ? '<div class="flash ok">Already repaired.</div>' :
        '<form data-form="defect-repair" data-id="' + d.id + '"' + (q.from === 'repairs' ? ' data-from="repairs"' : '') + ' class="card"><div class="grid">' + field('Repair date *', 'repaired_at', today(), { type: 'date', required: true }) + (isAdmin() ? field('Cost (CAD)', 'repair_cost', '', { type: 'number', step: '0.01' }) : '') + field('Shop / done by', 'shop', '') + '</div>' +
        field('What was done *', 'repair_note', '', { type: 'textarea', required: true }) +
        '<label class="confirm"><input type="checkbox" name="add_log" checked> Also add this repair to the unit’s maintenance history</label>' +
        '<div class="actions"><button>Mark repaired</button><a class="btn sec" href="' + (q.from === 'repairs' ? '#/repairs?unit=' + d.unit_id : '#/') + '">Cancel</a></div></form>'));
  };
  // =====================================================================
  // Repairs needed: a repair sheet on top, then one tile for every unit. It uses the same open
  // "defects" as the pre-trip (sheet items just have no inspection), and a repair is closed with the
  // existing "Mark defect repaired" form, which also adds the maintenance-history entry.
  // =====================================================================
  var RS = null; // photos picked for the repair sheet on screen
  function repairUnits(mv) { return DB.units.filter(function (u) { return u.status !== 'sold' && maintUnitInScope(u, mv); }).sort(byUnitType); }
  function repairsTile() {
    var us = repairUnits().filter(function (u) { return openDefects(u.id).length; }), n = openDefects().filter(function (d) { var u = S.get('units', d.unit_id); return u && u.status !== 'sold' && maintUnitInScope(u); }).length;
    var dnd = us.filter(function (u) { return doNotDrive(u.id); }).length;
    return { id: 'tile-repairs', ic: 'wrench', cls: dashTone(us.length, dnd ? 's-expired' : 's-window1'), val: us.length, title: 'Repairs needed',
      sub: us.length ? (us.length === 1 ? '1 unit' : us.length + ' units') + ' with open repairs · ' + n + (n === 1 ? ' item' : ' items') + (dnd ? ' · ' + dnd + ' do not drive' : '') : 'Every unit is all good', href: us.length === 1 ? '#/repairs?unit=' + us[0].id : '#/repairs' };
  }
  function repairLine(i) {
    return '<div class="rp-line" data-line="' + i + '"><input type="text" name="desc_' + i + '" maxlength="300" placeholder="What is wrong? e.g. tire worn" aria-label="Problem ' + (i + 1) + '">' +
      '<select name="sev_' + i + '" aria-label="Priority ' + (i + 1) + '"><option value="minor">Needs repair</option><option value="major">⛔ Do not drive</option></select>' +
      '<label class="btn sm sec photo-btn">📷<input type="file" accept="image/*" capture="environment" data-rs-photo="' + i + '" hidden></label><span class="thumbs" id="rsph-' + i + '"></span></div>';
  }
  function rsThumbs(i) {
    var el = document.getElementById('rsph-' + i); if (!el) return;
    el.innerHTML = (RS.photos[i] || []).map(function (p, n) { return '<span class="thumb-wrap"><img class="thumb" src="' + p.url + '" alt="photo ' + (n + 1) + '"><button type="button" class="thumb-x" data-act="rs-photo-remove" data-line="' + i + '" data-n="' + n + '">✕</button></span>'; }).join('');
  }
  function repairTile(u, sel) {
    var open = openDefects(u.id), major = open.some(function (d) { return d.severity === 'major'; });
    var st = !open.length ? '<span class="rp-st">✓ All good</span>' : '<span class="rp-st">' + open.length + (open.length === 1 ? ' open repair' : ' open repairs') + (major ? ' · DO NOT DRIVE' : '') + '</span>';
    return '<a class="rp-tile ' + (!open.length ? 'rp-ok' : major ? 'rp-bad' : 'rp-warn') + (sel ? ' rp-sel' : '') + '" id="rp-' + u.id + '" data-unit="' + u.id + '" href="#/repairs?unit=' + u.id + '">' +
      '<b>' + esc(u.unit_number) + '</b><span class="rp-sub">' + esc([u.year, u.make, u.model].filter(Boolean).join(' ') || typeLabel(u.type)) + '</span>' + st + '</a>';
  }
  function repairUnitPanel(u) {
    var all = S.list('defects').filter(function (d) { return d.unit_id === u.id; });
    var open = all.filter(function (d) { return d.status === 'open'; }).sort(function (a, b) { return (a.severity === 'major' ? 0 : 1) - (b.severity === 'major' ? 0 : 1) || String(a.reported_at).localeCompare(String(b.reported_at)); });
    var done = all.filter(function (d) { return d.status === 'repaired'; }).sort(function (a, b) { return String(b.repaired_at || '').localeCompare(String(a.repaired_at || '')); }).slice(0, 5);
    var row = function (d) {
      var inner = '<span class="rp-i-main"><b>' + esc(d.item_label) + '</b> <span class="badge ' + (d.severity === 'major' ? 'b-dnd' : 'b-window1') + '">' + (d.severity === 'major' ? 'Do not drive' : 'Needs repair') + '</span>' + pending('defects', d.id) +
        (d.note ? '<span class="muted rp-i-note">' + esc(d.note) + '</span>' : '') +
        '<span class="muted rp-i-note">' + (d.inspection_id ? 'From pre-trip' : 'Repair sheet') + ' · ' + esc(fmtDT(d.reported_at)) + (driverName(d.reported_by, d.reported_by_name) ? ' · ' + esc(driverName(d.reported_by, d.reported_by_name)) : '') + '</span>' +
        ((d.photo_paths || []).length ? '<span class="rp-i-photos">' + d.photo_paths.map(function (p) { return photoTag(p); }).join('') + '</span>' : '') + '</span>';
      // in-house work orders: tick repairs on this unit and make one work order, or "Make work order" on one repair
      var pick = WO && user ? '<label class="rp-pick" title="Tick to put this repair on one work order"><input type="checkbox" data-rp-pick="' + u.id + '" value="' + d.id + '" aria-label="Select ' + esc(d.item_label) + ' for a work order"></label>' : '';
      var mk = WO && user ? '<a class="btn sm sec rp-mkwo" data-rp-mkwo="' + d.id + '" href="#/workorder/new?unit=' + u.id + '&defects=' + d.id + '">Make work order</a>' : '';
      return '<div class="rp-row' + (pick ? ' rp-row-pick' : '') + '">' + pick + '<a class="rp-item" data-defect="' + d.id + '" href="#/defect/' + d.id + '?from=repairs">' + inner + '<span class="btn sm rp-go">Mark repaired</span></a>' + mk + '</div>';
    };
    return '<div class="card rp-panel" id="rp-unit"><div class="rp-panel-head"><h2 style="margin:0">' + esc(u.unit_number) + ' <span class="muted">' + esc(typeLabel(u.type)) + '</span> ' + dndBadge(u.id) + '</h2><span class="rp-panel-btns">' + (WO && open.length ? WO.startButton(u.id, 'sm') : '') + '<a class="btn sm sec" href="#/repairs">Close</a></span></div>' +
      (open.length ? '<p class="muted" style="margin:.2rem 0 .6rem">' + 'Tap a repair to open the maintenance repair form. Saving it files the repair as done.' + (WO && user ? ' Or use “Make work order” to plan the work (tick several repairs on this unit for one work order).' : '') + '</p>' +
        (WO && user && open.length ? '<div class="rp-wo-bar" id="rp-wo-bar"><button type="button" class="btn sm" id="rp-wo-selected" data-act="rp-wo-selected" data-unit="' + u.id + '">Make work order from ticked repairs</button><span class="muted" id="rp-wo-count">Tick one or more repairs on ' + esc(u.unit_number) + '.</span></div>' : '') +
        '<div class="rp-items">' + open.map(row).join('') + '</div>' :
        '<p class="rp-allgood">✓ All good — nothing open on this unit.</p>') +
      (done.length ? '<details class="rp-done"><summary>Recently repaired (' + done.length + ')</summary>' + done.map(function (d) {
        return '<div class="rp-item rp-closed"><span class="rp-i-main"><b>' + esc(d.item_label) + '</b><span class="muted rp-i-note">Repaired ' + esc(d.repaired_at || '') + (driverName(d.repaired_by, d.repaired_by_name) ? ' by ' + esc(driverName(d.repaired_by, d.repaired_by_name)) : '') + (d.repair_note ? ' — ' + esc(d.repair_note) : '') + '</span></span>' + (d.log_id ? '<a class="btn sm sec" href="#/unit/' + u.id + '">Maintenance history</a>' : '') + '</div>'; }).join('') + '</details>' : '') + '</div>';
  }
  pages.repairs = function (q) {
    RS = rerender && RS ? { photos: RS.photos } : { photos: {} };
    var units = repairUnits(q && q.mv), sel = q.unit && units.filter(function (u) { return u.id === q.unit; })[0];
    var withRep = units.filter(function (u) { return openDefects(u.id).length; });
    var opt = function (u) { return [u.id, u.unit_number + (u.make ? ' — ' + [u.year, u.make, u.model].filter(Boolean).join(' ') : '') + (u.type !== 'truck' ? ' (' + typeLabel(u.type) + ')' : '')]; };
    var groups = [['truck', 'Trucks'], ['light', 'Light duty'], ['trailer', 'Trailers']];
    layout('Repairs needed', '<div class="page-head"><div><div class="eyebrow">' + (adminView() ? 'Maintenance' : 'Equipment') + ' · ' + esc(activeBrand().company_name) + '</div><h1>Repairs needed</h1></div><div class="rp-panel-btns">' + (WO ? WO.startButton(sel ? sel.id : '', '') : '') + (RH ? RH.button('sec', 'History') : '') + '</div></div>' + maintScopeBar('#/repairs', q) +
      '<form data-form="repair-sheet" id="repair-sheet" class="card rp-sheet"><h2 style="margin-top:0">Repair sheet</h2><p class="muted" style="margin-top:0">Pick the unit, then list what is wrong. Each line becomes an open repair on that unit.</p>' +
      select('Unit *', 'unit_id', [['', '— choose a unit —']].concat(units.map(opt)), sel ? sel.id : '') +
      '<div class="rp-lines" id="rp-lines">' + repairLine(0) + repairLine(1) + repairLine(2) + '</div>' +
      '<div class="actions"><button type="button" class="btn sm sec" data-act="rs-add-line">+ Add another line</button><button id="rs-submit">Add to unit</button></div></form>' +
      (sel ? repairUnitPanel(sel) : '') +
      '<h2 class="dash-h">All units <span class="muted">' + (withRep.length ? withRep.length + ' with open repairs' : 'all good') + '</span></h2>' +
      groups.map(function (g) {
        var l = units.filter(function (u) { return u.type === g[0]; });
        return l.length ? '<h3 class="rp-grp">' + g[1] + '</h3><div class="rp-grid">' + l.map(function (u) { return repairTile(u, sel && sel.id === u.id); }).join('') + '</div>' : '';
      }).join('') + (units.length ? '' : '<div class="card"><p class="muted">No units yet.</p></div>') +
      '<p class="muted">Open repairs include defects drivers flagged on a pre-trip. Closing a repair adds it to the unit’s maintenance history.</p>');
    Object.keys(RS.photos).forEach(rsThumbs);
    if (sel && !rerender) setTimeout(function () { var el = document.getElementById('rp-unit'); if (el) el.scrollIntoView({ block: 'start' }); }, 80);
  };
  // =====================================================================
  // Driver equipment: the truck + trailers a driver picked for today (one row per driver, id = driver id)
  // =====================================================================
  function isToday(iso) { return !!iso && localDay(iso) === today(); }
  function equipRows() { return S.list('driver_equipment').filter(function (e) { return equipUnits(e).length; }).sort(function (a, b) { return String(b.selected_at).localeCompare(String(a.selected_at)); }); }
  function myEquip() { return user ? S.get('driver_equipment', user.id) : null; }
  function myEquipToday() { var e = myEquip(); return e && isToday(e.selected_at) ? e : null; }
  function equipUnits(e) { return e ? [e.truck_id].concat(e.trailer_ids || []).filter(function (id) { return id && S.get('units', id); }) : []; }
  function runners(unitId, exceptDriver) { return equipRows().filter(function (e) { return e.driver_id !== exceptDriver && equipUnits(e).indexOf(unitId) >= 0; }); }
  function whenPicked(iso) { return isToday(iso) ? 'today ' + hhmm(iso) : fmtDT(iso) + ' (not today)'; }
  function unitPickLabel(u) { return u.unit_number + (u.make || u.model ? ' — ' + [u.year, u.make, u.model].filter(Boolean).join(' ') : '') + (u.plate ? ' · ' + u.plate : '') + (doNotDrive(u.id) ? ' ⛔ DO NOT DRIVE' : ''); }
  function pickable(type) { return DB.units.filter(function (u) { return (type === 'truck' ? isPowerUnit(u) : u.type === type) && u.status === 'active'; }).sort(byUnitType); }
  function eqOptions(type, current, empty, qtext) {
    var s = String(qtext || '').toLowerCase().trim(), list = pickable(type);
    var cur = current && S.get('units', current);
    if (cur && list.indexOf(cur) < 0) list.unshift(cur); // keep an old pick visible even if it is no longer active
    var shown = list.filter(function (u) { return !s || u.id === current || [u.unit_number, u.make, u.model, u.plate, u.vin, String(u.year || '')].some(function (x) { return x && String(x).toLowerCase().indexOf(s) >= 0; }); });
    var opt = function (u) { return '<option value="' + u.id + '"' + (u.id === current ? ' selected' : '') + '>' + esc(unitPickLabel(u)) + '</option>'; };
    if (type === 'truck' && shown.some(function (u) { return u.type === 'light'; }) && shown.some(function (u) { return u.type === 'truck'; })) {
      return '<option value="">' + esc(empty) + '</option>' +
        '<optgroup label="Trucks">' + shown.filter(function (u) { return u.type === 'truck'; }).map(opt).join('') + '</optgroup>' +
        '<optgroup label="Light duty">' + shown.filter(function (u) { return u.type === 'light'; }).map(opt).join('') + '</optgroup>';
    }
    return '<option value="">' + esc(empty) + '</option>' + shown.map(opt).join('');
  }
  function eqPicker(label, name, type, current, empty) {
    return '<div class="eq-pick"><label for="' + name + '">' + esc(label) + '</label><input type="search" class="eq-search" data-for="' + name + '" data-type="' + type + '" data-empty="' + esc(empty) + '" placeholder="🔎 Search unit #, make, model, plate" autocomplete="off">' +
      '<select name="' + name + '" id="' + name + '" data-eq>' + eqOptions(type, current, empty) + '</select></div>';
  }
  // warnings for a set of picked unit ids (DND, expiries, other drivers on the same unit)
  function equipWarnings(ids, driverId) {
    var w = windows(), out = '';
    ids.forEach(function (id) {
      var u = S.get('units', id); if (!u) return;
      if (doNotDrive(id)) out += '<div class="dnd-msg eq-dnd">⛔ ' + esc(u.unit_number) + ': DO NOT DRIVE — open major defect: ' + openDefects(id).filter(function (d) { return d.severity === 'major'; }).map(function (d) { return esc(d.item_label) + (d.note ? ' (' + esc(d.note) + ')' : ''); }).join(', ') + '</div>';
      reminders(id).filter(function (i) { return i.cat === 'document' && (i.level === 'expired' || i.level === 'window1' || i.level === 'window2'); }).forEach(function (i) {
        out += '<div class="eq-exp">' + badge(i.level, w) + ' <b>' + esc(u.unit_number) + '</b> ' + esc(i.kind) + ' ' + esc(i.due_date) + ' <span class="muted">(' + ago(i.days_left) + ')</span></div>';
      });
      runners(id, driverId).filter(function (e) { return isToday(e.selected_at); }).forEach(function (e) {
        out += '<div class="eq-conflict">⚠️ <b>' + esc(u.unit_number) + '</b> also selected by ' + esc(driverName(e.driver_id) || 'another driver') + ' (' + esc(whenPicked(e.selected_at)) + ')</div>';
      });
    });
    return out;
  }
  function saveEquip(truck, trailers) {
    var e = myEquip();
    return S.save('driver_equipment', Object.assign({}, e || {}, { id: user.id, driver_id: user.id, truck_id: truck || null, trailer_ids: trailers, selected_at: new Date().toISOString(), deleted: false }), 'upsert');
  }
  function equipCard() {
    var e = myEquip(), t = myEquipToday();
    var assignedTruck = pickable('truck').filter(function (u) { return u.driver_id === user.id; })[0], assignedTrailer = pickable('trailer').filter(function (u) { return u.driver_id === user.id; })[0];
    var truck = e ? e.truck_id : assignedTruck && assignedTruck.id, trs = e ? (e.trailer_ids || []) : (assignedTrailer ? [assignedTrailer.id] : []);
    var names = function (x) { return equipUnits(x).map(unitNo).join(' + '); };
    var summary = t ? '<div class="eq-now" id="eq-now">✅ Running <b>' + esc(names(t)) + '</b> <span class="muted">· picked ' + esc(whenPicked(t.selected_at)) + '</span>' + pending('driver_equipment', t.id) + '</div>' :
      e && equipUnits(e).length ? '<div class="eq-now old" id="eq-now">Last picked: <b>' + esc(names(e)) + '</b> <span class="muted">(' + esc(fmtDT(e.selected_at)) + ')</span> — confirm or change it for today.</div>' :
      '<div class="eq-now old" id="eq-now">Pick the truck and trailer(s) you are running today.</div>';
    return '<div class="card eq-card" id="eq-card"><h2 style="margin-top:0">' + icon('truck') + ' My equipment today</h2>' + summary +
      '<form data-form="equip" id="eq-form">' + eqPicker('Truck or light duty *', 'eq_truck', 'truck', truck, '— choose your truck —') +
      '<div class="grid">' + eqPicker('Trailer 1', 'eq_trailer1', 'trailer', trs[0], '— no trailer —') + eqPicker('Trailer 2', 'eq_trailer2', 'trailer', trs[1], '— no 2nd trailer —') + '</div>' +
      (function () { var ids = e ? equipUnits(e) : []; var mine = ids.map(function (id) { return S.get('units', id); }).concat(myUnitList().filter(leaveAssigned)); mine = mine.filter(function (u, n, a) { return u && a.indexOf(u) === n; });
        return mine.length ? '<div class="leave-list" id="eq-leave-list">' + mine.map(function (u) { return '<div class="leave-row" data-leave-unit="' + u.id + '"><div><b>' + esc(u.unit_number) + '</b> <span class="muted">' + esc(typeLabel(u.type)) + '</span></div><div class="leave-act">' + leaveBtn(u, true) + '</div></div>' + leaveConfirm(u); }).join('') + '</div>' : ''; })() +
      '<div id="eq-warn"></div><div id="eq-err" class="flash err" hidden></div>' +
      '<div class="actions"><button class="eq-save">' + (t ? 'Update my equipment' : 'Save — I’m running this today') + '</button></div></form></div>';
  }
  function eqForm() { return document.getElementById('eq-form'); }
  function eqPicked(f) { var tr = [f.elements.eq_trailer1.value, f.elements.eq_trailer2.value].filter(Boolean).filter(function (x, n, a) { return a.indexOf(x) === n; }); return { truck: f.elements.eq_truck.value, trailers: tr, all: [f.elements.eq_truck.value].concat(tr).filter(Boolean) }; }
  function eqRefresh() {
    var f = eqForm(); if (!f) return;
    var p = eqPicked(f), box = document.getElementById('eq-warn'), ack = f.elements.eq_ack && f.elements.eq_ack.checked;
    var html = equipWarnings(p.all, user.id), dnd = p.all.some(doNotDrive);
    box.innerHTML = html + (dnd ? '<label class="confirm eq-ack"><input type="checkbox" name="eq_ack"' + (ack ? ' checked' : '') + '> I understand a unit with a major defect must not be driven. I will not drive it until it is repaired.</label>' : '');
    f.classList.toggle('has-dnd', dnd);
  }
  document.addEventListener('input', function (e) {
    var t = e.target; if (!t.classList || !t.classList.contains('eq-search')) return;
    var sel = document.getElementById(t.dataset.for), cur = sel.value;
    sel.innerHTML = eqOptions(t.dataset.type, cur, t.dataset.empty, t.value);
    var s = t.value.trim();
    if (s && !(cur && sel.querySelector('option[value="' + cur + '"]') && unitPickLabel(S.get('units', cur)).toLowerCase().indexOf(s.toLowerCase()) >= 0)) {
      var first = sel.querySelector('option[value]:not([value=""])'); if (first) sel.value = first.value;
    }
    eqRefresh();
  });
  document.addEventListener('change', function (e) { if (e.target.hasAttribute && e.target.hasAttribute('data-eq')) eqRefresh(); });
  function equipTable(rows) {
    if (!rows.length) return '<p class="muted">No driver has picked equipment yet. Drivers pick their truck and trailers on their home screen.</p>';
    return '<table><thead><tr><th>Driver</th><th>Truck</th><th>Trailer(s)</th><th>Selected</th></tr></thead><tbody>' + rows.map(function (e) {
      var tru = e.truck_id && S.get('units', e.truck_id), trs = (e.trailer_ids || []).filter(function (id) { return S.get('units', id); });
      var cell = function (id) { var c = runners(id, e.driver_id).filter(function (x) { return isToday(x.selected_at); }); return '<a href="#/unit/' + id + '"><b>' + esc(unitNo(id)) + '</b></a> ' + dndBadge(id) + (c.length && isToday(e.selected_at) ? '<div class="eq-conflict">⚠️ also selected by ' + c.map(function (x) { return esc(driverName(x.driver_id)); }).join(', ') + '</div>' : ''); };
      return '<tr class="' + (isToday(e.selected_at) ? '' : 'eq-old') + '" data-equip="' + e.id + '"><td>' + esc(driverName(e.driver_id) || '(unknown)') + pending('driver_equipment', e.id) + '</td><td>' + (tru ? cell(tru.id) : '—') + '</td><td>' + (trs.map(cell).join('<br>') || '—') + '</td><td>' + esc(whenPicked(e.selected_at)) + '</td></tr>';
    }).join('') + '</tbody></table>';
  }
  function currentEquipCell(u) {
    return runners(u.id).map(function (e) { return '<div class="' + (isToday(e.selected_at) ? '' : 'muted') + '">' + esc(driverName(e.driver_id)) + ' <span class="muted">· ' + esc(whenPicked(e.selected_at)) + '</span></div>'; }).join('') || '<span class="muted">—</span>';
  }
  pages.equipment = function (q) {
    if (!adminView() || (q && q.me === '1')) {
      layout('My equipment today', equipCard());
      eqRefresh();
      return;
    }
    layout('Current equipment', '<h1>Current equipment</h1><p class="muted">The truck and trailers each driver picked. Today’s picks are in bold.</p><div class="card table-wrap" id="current-equipment">' + equipTable(equipRows()) + '</div>');
  };
  function denied() { layout('Forbidden', '<div class="card"><h1>Admins only</h1><p>You do not have permission for this page.</p><a href="#/">Back</a></div>'); }

  // =====================================================================
  // Leave unit: a driver takes himself off a unit he is running / assigned to.
  //  - picked in "My equipment today" (driver_equipment): the unit is removed from his own pick (normal sync, works offline)
  //  - assigned by the office (units.driver_id = him): cleared through leave_unit(), queued in sync meta so an offline leave uploads later
  // Only the signed-in driver's own units; other drivers' units never show the button.
  // =====================================================================
  var LEAVE_ASK = null; // unit id waiting for the "Leave unit?" confirmation
  function leaveAssigned(u) { return !!u && !!user && u.driver_id === user.id; }
  function leavePicked(u) { return !!u && !!user && equipUnits(myEquip()).indexOf(u.id) >= 0; }
  function canLeave(u) { return leaveAssigned(u) || leavePicked(u); }
  function leavePending(id) { return !!(S.pendingLeaves && S.pendingLeaves().some(function (x) { return x.id === id; })); }
  function leaveBtn(u, small) {
    if (!canLeave(u)) return '';
    return '<button type="button" class="btn sec leave-btn' + (small ? ' sm' : '') + '" data-act="leave-ask" data-id="' + u.id + '">Leave unit</button>' +
      (leavePending(u.id) ? '<span class="pending-tag" title="Saved on this device, waiting to upload">not synced yet</span>' : '');
  }
  function leaveConfirm(u) {
    if (!u || LEAVE_ASK !== u.id || !canLeave(u)) return '';
    var picked = leavePicked(u), assigned = leaveAssigned(u), e = myEquip();
    var others = picked && e && e.truck_id === u.id ? (e.trailer_ids || []).filter(function (id) { return S.get('units', id); }).map(unitNo) : [];
    return '<div class="card leave-confirm" id="leave-confirm" role="alertdialog" aria-labelledby="leave-q"><b id="leave-q">Leave unit ' + esc(u.unit_number) + '?</b>' +
      '<p class="muted" style="margin:.35rem 0 .6rem">It will no longer show as yours' + (assigned ? ' (the office assignment is cleared)' : '') + '. ' +
      (others.length ? 'Your trailer' + (others.length > 1 ? 's ' : ' ') + esc(others.join(' + ')) + ' stay' + (others.length > 1 ? '' : 's') + ' picked. ' : '') +
      'You can pick it again under My equipment today.</p>' +
      '<div class="actions"><button type="button" class="danger" data-act="leave-yes" data-id="' + u.id + '" id="leave-yes">Yes, leave unit</button>' +
      '<button type="button" class="sec" data-act="leave-no" id="leave-no">Cancel</button></div></div>';
  }
  // card on the driver Home and on My equipment today: the units that are mine, each with Leave unit
  function myUnitsLeaveCard() {
    if (!user) return '';
    var mine = myUnitList().filter(canLeave), e = myEquip();
    var rows = mine.map(function (u) {
      var how = [leavePicked(u) ? (e && isToday(e.selected_at) ? 'picked today' : 'last picked') : '', leaveAssigned(u) ? 'assigned by the office' : ''].filter(Boolean).join(' · ');
      return '<div class="leave-row" data-leave-unit="' + u.id + '"><div><a href="#/unit/' + u.id + '"><b>' + esc(u.unit_number) + '</b></a> <span class="muted">' + esc(typeLabel(u.type)) + (how ? ' · ' + how : '') + '</span></div>' +
        '<div class="leave-act">' + leaveBtn(u, true) + '</div></div>' + leaveConfirm(u);
    }).join('');
    return '<div class="card my-units-card" id="my-units-card"><h2 style="margin-top:0">' + icon('trailer') + ' My units</h2>' +
      (rows || '<p class="muted" id="my-units-none">You are not on a unit right now. <a href="#/equipment">Pick your equipment for today</a>.</p>') + '</div>';
  }
  function leaveUnit(id) {
    var u = S.get('units', id); LEAVE_ASK = null;
    if (!canLeave(u)) { flash('err', 'You can only leave a unit that is yours.'); render(); return; }
    var at = new Date().toISOString(), jobs = Promise.resolve(), e = myEquip();
    if (leavePicked(u)) {
      var truck = e.truck_id === id ? null : e.truck_id, trs = (e.trailer_ids || []).filter(function (x) { return x !== id; });
      jobs = jobs.then(function () { return S.save('driver_equipment', Object.assign({}, e, { truck_id: truck, trailer_ids: trs, selected_at: at, deleted: false }), 'upsert'); });
    }
    if (leaveAssigned(u)) {
      jobs = jobs.then(function () { return S.saveLocal('units', Object.assign({}, u, { driver_id: null })); }).then(function () { return S.queueLeave(id, at); });
    }
    jobs.then(function () { return S.sync(); }).then(function () {
      var waiting = !online() || leavePending(id) || !!S.outbox['driver_equipment:' + user.id];
      flash('ok', 'You left unit ' + u.unit_number + '.' + (waiting ? ' Saved on this phone; it will upload when you have service.' : ''));
      render();
    }).catch(function (err) { flash('err', 'Could not leave the unit: ' + errText(err)); render(); });
  }

  // ---------- router ----------
  function parseHash() {
    var h = location.hash.replace(/^#/, '') || '/', parts = h.split('?'), q = {};
    (parts[1] || '').split('&').forEach(function (kv) { if (!kv) return; var p = kv.split('='); q[decodeURIComponent(p[0])] = decodeURIComponent((p[1] || '').replace(/\+/g, ' ')); });
    return { path: parts[0], q: q };
  }
  var UUID = '([0-9a-fA-F-]{36})';

  pages.bugs = function (q) {
    if (!adminView()) return denied();
    var all = S.list('bug_reports').slice().sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    var st = q.status || 'open';
    var list = all.filter(function (r) { return st === 'all' || r.status === st; });
    var filt = '<form data-form="bug-filter" class="filters card" id="bug-filter">' +
      select('Status', 'status', [['open', 'Open'], ['fixed', 'Fixed'], ['all', 'All']], st) +
      '<button>Filter</button></form>';
    var rows = list.map(function (r) {
      return '<tr data-act="bug-open" data-id="' + r.id + '"><td><a href="#/bug/' + r.id + '"><b>' + esc(fmtDT(r.created_at)) + '</b></a>' + pending('bug_reports', r.id) + '</td>' +
        '<td>' + esc(r.reporter_name || driverName(r.reported_by) || '—') + '</td>' +
        '<td>' + esc(r.title || bugTitle(r.what_went_wrong)) + '<div class="muted">' + esc(r.page || '') + '</div></td>' +
        '<td><span class="bug-st bug-st-' + esc(r.status) + '">' + (r.status === 'fixed' ? 'Fixed' : 'Open') + '</span></td></tr>';
    }).join('');
    layout('Bug reports', '<h1>Bug reports</h1><p class="muted">Reports drivers and admins send from the app.</p>' +
      filt + '<p><a class="btn" href="#/bug/new" id="bug-new-btn">Report a bug</a></p>' +
      (list.length ? '<div class="table-wrap"><table id="bug-list"><thead><tr><th>When</th><th>From</th><th>What</th><th>Status</th></tr></thead><tbody>' + rows + '</tbody></table></div>' :
        '<div class="card" id="bug-empty"><p class="muted">' + (all.length ? 'No reports with that status.' : 'No bug reports yet.') + '</p></div>'));
  };
  pages.bugNew = function (q) {
    var from = bugFromPage(q);
    layout('Report a bug', '<h1>Report a bug</h1><p class="muted">This goes to the Bug reports list that Chad checks. If you are offline, it is saved on this device and sent when you are back online.</p>' +
      '<form data-form="bug-report" class="card grid" id="bug-form" style="max-width:640px;grid-template-columns:1fr">' +
      field('What went wrong *', 'what_went_wrong', '', { type: 'textarea', required: true, placeholder: 'What did you tap, and what happened instead?' }) +
      field('Steps to repeat it (optional)', 'steps', '', { type: 'textarea', placeholder: '1. Open …  2. Tap …' }) +
      '<label>Screenshot or photo (optional)</label><div class="photo-row"><label class="btn sm sec photo-btn">' + icon('camera') + ' Add photo<input type="file" accept="image/*" data-bug-photo hidden></label><span class="thumbs" id="bug-thumbs"></span></div>' +
      '<div class="bug-meta" id="bug-meta"><div><span>Your name</span> ' + esc(user.name) + (user.email ? ' <span class="muted">(' + esc(user.email) + ')</span>' : '') + '</div>' +
      '<div><span>Page</span> ' + esc(from) + '</div>' +
      '<div><span>App version</span> ' + esc(APP_VERSION) + '</div>' +
      '<div><span>Device</span> ' + esc(deviceInfo()) + '</div></div>' +
      '<input type="hidden" name="page" value="' + esc(from) + '">' +
      '<div class="actions"><button type="submit" id="bug-submit">Send report</button><a class="btn sec" href="#/">Cancel</a></div></form>');
    bugThumbs();
  };
  pages.bug = function (q, id) {
    var r = S.get('bug_reports', id);
    if (!r || r.deleted) { flash('err', 'That report was not found.'); return go(adminView() ? '#/bugs' : '#/'); }
    if (!adminView() && r.reported_by !== user.id) return denied();
    var shot = r.screenshot_path ? '<div class="lt-photos" id="bug-shot">' + photoTag(r.screenshot_path, 'insp-photo') + '</div>' : '<p class="muted">No screenshot was attached.</p>';
    var actions = adminView()
      ? (r.status === 'open'
        ? '<div class="actions"><button type="button" class="btn" data-act="bug-fix" data-id="' + r.id + '" id="bug-fix">Mark as fixed</button><a class="btn sec" href="#/bugs">Back to list</a></div>'
        : '<div class="actions"><button type="button" class="btn sec" data-act="bug-reopen" data-id="' + r.id + '" id="bug-reopen">Reopen</button><a class="btn sec" href="#/bugs">Back to list</a></div>')
      : '<div class="actions"><a class="btn sec" href="#/">Home</a> <a class="btn sec" href="#/bug/new">Report another</a></div>';
    layout(r.status === 'fixed' ? 'Bug report (fixed)' : 'Bug report',
      '<h1 id="bug-thanks">' + (r.status === 'fixed' ? 'Fixed' : isAutoBug(r) ? 'Automatic report' : 'Report sent') + '</h1>' +
      '<div class="flash ok" id="bug-confirm">' + esc(bugMailStatus(r)) + '</div>' +
      '<div class="card" id="bug-detail"><p><b>' + esc(r.title || bugTitle(r.what_went_wrong)) + '</b></p>' +
      '<div class="bug-meta"><div><span>From</span> ' + esc(r.reporter_name || driverName(r.reported_by) || '—') + (r.reporter_email ? ' <span class="muted">(' + esc(r.reporter_email) + ')</span>' : '') + '</div>' +
      '<div><span>When</span> ' + esc(fmtDT(r.created_at)) + ' ' + pending('bug_reports', r.id) + '</div>' +
      '<div><span>Page</span> ' + esc(r.page || '—') + '</div>' +
      '<div><span>App version</span> ' + esc(r.app_version || '—') + '</div>' +
      '<div><span>Device</span> ' + esc(r.device || '—') + '</div>' +
      '<div><span>Status</span> <span class="bug-st bug-st-' + esc(r.status) + '">' + (r.status === 'fixed' ? 'Fixed' : 'Open') + '</span></div></div>' +
      '<h2>What went wrong</h2><p style="white-space:pre-wrap">' + esc(r.what_went_wrong) + '</p>' +
      (r.steps ? '<h2>Steps</h2><p style="white-space:pre-wrap">' + esc(r.steps) + '</p>' : '') +
      '<h2>Screenshot</h2>' + shot + actions + '</div>');
  };

  function route() {
    applyTheme();
    var r = parseHash(), p = r.path, m;
    if (!configured) return pages.setup();
    if (!user) {
      if (p === '/signin-link') return pages.signinLink(r.q);
      if (p === '/signup') return pages.signup();
      if (p === '/forgot') return pages.forgot();
      if (p === '/pending') return pages.pending(r.q);
      return pages.login(r.q);
    }
    if (recovery && p !== '/account') return go('#/account');
    rememberBugFrom();
    if (p === '/') return (inLeaseMode() && FL) ? FL.route('/lease', r.q) : (adminView() || r.q.level || r.q.cat || r.q.upcoming ? pages.dashboard(r.q) : pages.portal());
    if (p === '/dashboard') return pages.dashboard(r.q);
    if (p === '/portal') return pages.portal();
    if ((m = p.match(/^\/cat\/([a-z0-9-]+)$/))) return pages.cat(r.q, m[1]);
    if (p === '/pretrip') return pages.pretrip(r.q);
    if (p === '/inspections') return pages.inspections(r.q);
    if ((m = p.match(new RegExp('^/inspection/' + UUID + '/print$')))) return pages.inspectionPrint(r.q, m[1]);
    if ((m = p.match(new RegExp('^/inspection/' + UUID + '$')))) return pages.inspection(r.q, m[1]);
    if ((m = p.match(new RegExp('^/defect/' + UUID + '$')))) return pages.defect(r.q, m[1]);
    if (p === '/repairs') return pages.repairs(r.q);
    if (p === '/units') return pages.units(r.q);
    if (p === '/units/new') return pages.unitNew();
    if ((m = p.match(new RegExp('^/unit/' + UUID + '/edit$')))) return pages.unitEdit(r.q, m[1]);
    if ((m = p.match(new RegExp('^/unit/' + UUID + '$')))) return pages.unit(r.q, m[1]);
    if (p === '/users') return pages.users();
    if ((m = p.match(new RegExp('^/user/' + UUID + '$')))) return pages.user(r.q, m[1]);
    if (p === '/settings') return pages.settings();
    if (p === '/account') return pages.account();
    if (p === '/sync') return pages.sync();
    if (p === '/equipment') return pages.equipment(r.q);
    if (p === '/bugs') return pages.bugs(r.q);
    if (p === '/bug/new') return pages.bugNew(r.q);
    if ((m = p.match(new RegExp('^/bug/' + UUID + '$')))) return pages.bug(r.q, m[1]);
    if (WO && WO.route(p, r.q)) return;
    if (INV && INV.route(p, r.q)) return;
    if (RH && RH.route(p, r.q)) return;
    if (SS && SS.route(p, r.q)) return;
    if (BD && BD.route(p, r.q)) return;
    if (DS && DS.route(p, r.q)) return;
    if (LT && LT.route(p, r.q)) return;
    if (FL && FL.route(p, r.q)) return;
    if (WC && WC.route(p, r.q)) return;
    if (SF && SF.route(p, r.q)) return;
    go('#/');
  }

  // ---------- sign in / identity ----------
  function setIdentity(p) {
    user = { id: p.id, email: p.email, name: p.full_name || p.email, role: p.role, lease_operator: !!p.lease_operator, lease_admin: !!p.lease_admin, lease_operator_id: p.lease_operator_id || null };
    return Promise.all([S.setMeta('identity', { id: p.id, email: p.email, full_name: p.full_name, role: p.role, lease_operator: !!p.lease_operator, lease_admin: !!p.lease_admin, lease_operator_id: p.lease_operator_id || null }), S.setMeta('owner', p.id)]);
  }
  // after Supabase sign-in: check the profile, switch the local copy if a different person used this device
  function afterSignIn(authUser) {
    return sb.from('profiles').select('*').eq('id', authUser.id).maybeSingle().then(function (r) {
      if (r.error) throw r.error;
      var p = r.data;
      if (!p || !p.active || p.deleted) { user = null; go('#/pending?email=' + encodeURIComponent(authUser.email || '')); return false; }
      var prep = Promise.resolve();
      if (S.meta.owner && S.meta.owner !== p.id) prep = S.clearAll();
      return prep.then(function () { return S.saveLocal('profiles', p); }).then(function () { return setIdentity(p); }).then(function () {
        startAutoSync();
        if (recovery) { flash('ok', 'Signed in. Set a password to finish.'); go('#/account'); }
        else { flash('ok', 'Signed in. Downloading the latest data…'); go('#/'); }
        return S.sync().then(function () {
          var items = reminders(), ex = items.filter(function (i) { return i.level === 'expired'; }).length, w1 = items.filter(function (i) { return i.level === 'window1'; }).length;
          if (ex || w1) toast('Reminders: ' + ex + ' expired / overdue, ' + w1 + ' due within ' + windows().w1 + ' days.');
          safeRender(); return true;
        });
      });
    });
  }
  // keep role/name in step with the shared profile (an admin may change it)
  function refreshIdentity() {
    if (!user) return;
    var p = (S.data.profiles || {})[user.id];
    if (!p) return;
    if (!p.active || p.deleted) { toast('Your account was disabled by an admin.'); return signOut(true); }
    if (p.role !== user.role || (p.full_name || p.email) !== user.name || !!p.lease_operator !== !!user.lease_operator || !!p.lease_admin !== !!user.lease_admin || (p.lease_operator_id || null) !== (user.lease_operator_id || null)) setIdentity(p);
  }
  function signOut(force) {
    var n = S.pendingCount();
    if (!force && n && !confirm(n + ' change(s) on this device have not been uploaded yet and will be lost if you log out now. Log out anyway?')) return Promise.resolve();
    stopAutoSync();
    var done = function () { try { localStorage.removeItem('fleet-sync-auth'); } catch (e) { } return S.clearAll().then(function () { user = null; recovery = false; go('#/'); }); };
    return (sb ? sb.auth.signOut({ scope: 'local' }).catch(function () { }) : Promise.resolve()).then(done, done);
  }

  // ---------- automatic sync ----------
  var timer = null, debounce = null;
  function startAutoSync() {
    stopAutoSync();
    timer = setInterval(function () { if (user) S.sync(); }, Math.max(15, Number(CFG.syncIntervalSeconds) || 60) * 1000);
  }
  function stopAutoSync() { if (timer) clearInterval(timer); timer = null; }
  function soonSync() { clearTimeout(debounce); debounce = setTimeout(function () { if (user && online()) S.sync(); }, 800); }
  function safeRender() { bgRender(); }


  // ---------- keep the screen steady when data changes in the background ----------
  // Background sync (timer, online, visibility, sign-in download) used to re-render the whole page and jump to the top.
  // Now: (a) a re-render of the same page keeps the scroll position (window + inner scroll boxes), open <details> and focus;
  // (b) while a form is being filled in, the menu is open or an edit panel is open, background data does NOT re-render the page;
  //     a small "New data — tap to refresh" chip appears instead; (c) unsaved form input (and signatures) is autosaved per page
  //     in sessionStorage and put back after any re-render or reload; (d) an app update shows a banner and never reloads by itself.
  var lastSubmit = null, lastHash = null, rerender = false, flashedNow = false, pendingData = false, sigDrawn = {}, draftTimer = null;
  var swReg = null, updateReady = false, wantReload = false, reloading = false;
  function toArr(x) { return Array.prototype.slice.call(x || []); }
  function elKey(el) {
    if (el.id) return '#' + el.id;
    var cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(function (c) { return c && !/^(on|open|is-|st-)/.test(c); }) : [];
    var sel = el.tagName.toLowerCase() + cls.map(function (c) { return '.' + c.replace(/[^\w-]/g, '\\$&'); }).join('');
    try { return sel + '@' + toArr(app.querySelectorAll(sel)).indexOf(el); } catch (e) { return null; }
  }
  function byKey(k) { if (!k) return null; if (k[0] === '#') return document.getElementById(k.slice(1)); var i = k.lastIndexOf('@'); try { return app.querySelectorAll(k.slice(0, i))[+k.slice(i + 1)] || null; } catch (e) { return null; } }
  function formName(f) { return f.getAttribute('data-form') || f.id || 'form'; }
  function formKey(f) { var n = formName(f); return n + ':' + toArr(app.querySelectorAll('main form')).filter(function (x) { return formName(x) === n; }).indexOf(f); }
  function formByKey(k) { var i = k.lastIndexOf(':'), n = k.slice(0, i); return toArr(app.querySelectorAll('main form')).filter(function (x) { return formName(x) === n; })[+k.slice(i + 1)] || null; }
  function fieldsOf(f) { return toArr(f.elements).filter(function (el) { return el.name && !el.disabled && !/^(hidden|submit|button|reset|file|password|image)$/.test(el.type) && el.tagName !== 'BUTTON' && el.tagName !== 'FIELDSET' && el.tagName !== 'OBJECT'; }); }
  function sameName(f, el) { return toArr(f.elements).filter(function (x) { return x.name === el.name; }); }
  function fieldDirty(el) {
    if (el.type === 'checkbox' || el.type === 'radio') return el.checked !== el.defaultChecked;
    if (el.tagName === 'SELECT') {
      var opts = toArr(el.options); if (el.multiple) return opts.some(function (o) { return o.selected !== o.defaultSelected; });
      var def = opts.findIndex(function (o) { return o.defaultSelected; }); if (def < 0) def = opts.length ? 0 : -1;
      return el.selectedIndex !== def;
    }
    return el.value !== el.defaultValue;
  }
  function formDirty(f) { return fieldsOf(f).some(fieldDirty) || toArr(f.querySelectorAll('input[type=file]')).some(function (x) { return x.files && x.files.length; }); }
  function drawnSigs() { return Object.keys(sigDrawn).filter(function (id) { var c = document.getElementById(id); return c && c.tagName === 'CANVAS' && app.contains(c); }); }
  function menuOpen() { var n = document.getElementById('nav'); return !!(n && n.classList.contains('open') && window.matchMedia && !window.matchMedia('(min-width: 1000px)').matches); }
  function isBusy() {
    if (!user) return false;
    if (dirty || menuOpen() || drawnSigs().length) return true;
    var a = document.activeElement;
    if (a && a.closest && a.closest('main form') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && !/^(submit|button|checkbox|radio)$/.test(a.type)) return true;
    if (app.querySelector('main details[open] form')) return true;
    return toArr(app.querySelectorAll('main form')).some(formDirty);
  }
  // --- drafts (sessionStorage, per signed-in user and page) ---
  function draftKey(h) { return 'fleet-draft:' + (user ? user.id : '-') + ':' + (h || location.hash || '#/'); }
  function clearDraft(h) { clearTimeout(draftTimer); try { sessionStorage.removeItem(draftKey(h)); } catch (e) { } sigDrawn = {}; }
  function loadDraft() { try { return JSON.parse(sessionStorage.getItem(draftKey()) || 'null'); } catch (e) { return null; } }
  function draftSoon() { clearTimeout(draftTimer); draftTimer = setTimeout(saveDrafts, 250); }
  function saveDrafts() {
    clearTimeout(draftTimer);
    if (!user || !app.querySelector('main')) return;
    var d = { t: Date.now(), forms: {}, sigs: {} }, any = false;
    toArr(app.querySelectorAll('main form')).forEach(function (f) {
      if (!formDirty(f)) return;
      d.forms[formKey(f)] = fieldsOf(f).map(function (el) {
        return [el.name, sameName(f, el).indexOf(el), el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.tagName === 'SELECT' && el.multiple ? toArr(el.selectedOptions).map(function (o) { return o.value; }) : el.value];
      });
      any = true;
    });
    drawnSigs().forEach(function (id) { try { d.sigs[id] = document.getElementById(id).toDataURL('image/png'); any = true; } catch (e) { } });
    try { if (any) sessionStorage.setItem(draftKey(), JSON.stringify(d)); else sessionStorage.removeItem(draftKey()); } catch (e) { }
  }
  function applyFields(f, list, fire) {
    var els = toArr(f.elements), touched = [];
    list.forEach(function (x) {
      var el = els.filter(function (e) { return e.name === x[0]; })[x[1]]; if (!el || el.type === 'file' || el.type === 'password') return;
      if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked !== !!x[2]) { el.checked = !!x[2]; touched.push(el); } }
      else if (el.tagName === 'SELECT' && el.multiple) { toArr(el.options).forEach(function (o) { o.selected = x[2].indexOf(o.value) >= 0; }); touched.push(el); }
      else if (el.value !== x[2]) {
        if (el.tagName === 'SELECT' && !toArr(el.options).some(function (o) { return o.value === x[2]; })) return;
        el.value = x[2]; touched.push(el);
      }
    });
    if (fire) touched.forEach(function (el) { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); });
    return touched.length;
  }
  function restoreDrafts(silent) {
    var d = loadDraft(); if (!d) return false;
    var n = 0, firstForm = null;
    Object.keys(d.forms || {}).forEach(function (k) {
      var f = formByKey(k); if (!f) return;
      var c = applyFields(f, d.forms[k], true); applyFields(f, d.forms[k], false);   // 2nd pass: undo side effects of change handlers
      if (c) { n += c; firstForm = firstForm || f; }
    });
    Object.keys(d.sigs || {}).forEach(function (id) {
      var c = document.getElementById(id); if (!c || c.tagName !== 'CANVAS') return;
      var img = new Image();
      img.onload = function () { var g = c.getContext('2d'); g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(img, 0, 0, c.width, c.height); g.restore(); sigDrawn[id] = true; c.dispatchEvent(new Event('sig-restored')); };
      img.src = d.sigs[id]; n++; firstForm = firstForm || c.closest('form');
    });
    if (!n) return false;
    if (ptForm()) { ptRefreshUnits(); ptProgress(); }
    if (typeof eqForm === 'function' && eqForm()) eqRefresh();
    if (!silent && firstForm && !app.querySelector('.draft-note')) {
      var note = document.createElement('div'); note.className = 'flash warn draft-note';
      note.innerHTML = 'Your unsaved entries on this page were put back. <button type="button" class="btn sm sec" data-act="draft-discard">Discard them</button>';
      firstForm.parentNode.insertBefore(note, firstForm);
    }
    return true;
  }
  // --- scroll / focus / open panels ---
  function snapshot() {
    var a = document.activeElement, focus = null;
    if (a && a !== document.body && app.contains(a)) {
      focus = a.form && a.name && a.closest('main') ? { form: formKey(a.form), name: a.name, i: sameName(a.form, a).indexOf(a) } : { el: elKey(a) };
      try { if (typeof a.selectionStart === 'number') { focus.s = a.selectionStart; focus.e = a.selectionEnd; } } catch (e) { }
    }
    var inner = toArr(app.querySelectorAll('*')).filter(function (el) { return el.scrollTop > 0 || el.scrollLeft > 0; }).map(function (el) { return [elKey(el), el.scrollTop, el.scrollLeft]; });
    return { hash: location.hash, x: window.scrollX, y: pageScrollY(), inner: inner, focus: focus, open: toArr(app.querySelectorAll('main details[open]')).map(elKey), menu: menuOpen() };
  }
  function restoreView(v) {
    v.open.forEach(function (k) { var d = byKey(k); if (d && d.tagName === 'DETAILS') d.open = true; });
    if (v.menu) setMenuVisual(true);
    v.inner.forEach(function (x) { var el = byKey(x[0]); if (el) { el.scrollTop = x[1]; el.scrollLeft = x[2]; } });
    pageScrollTo(v.x, v.y);
    if (v.focus) {
      var el = null;
      if (v.focus.form) { var f = formByKey(v.focus.form); if (f) el = toArr(f.elements).filter(function (x) { return x.name === v.focus.name; })[v.focus.i]; }
      else el = byKey(v.focus.el);
      if (el && el.focus) {
        try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
        try { if (v.focus.s != null && el.setSelectionRange) el.setSelectionRange(v.focus.s, v.focus.e); } catch (e) { }
      }
      if (pageScrollY() !== v.y) pageScrollTo(v.x, v.y);
    }
  }
  function render() {
    if (pendingGo) return;   // moving back through history: the new page is drawn once, when that finishes
    var v = snapshot(), same = !!user && v.hash === lastHash;
    if (!same && lastSubmit && lastSubmit.hash === lastHash && Date.now() - lastSubmit.t < 60000) { clearDraft(lastHash); lastSubmit = null; }   // a form was sent and the app moved on: its draft is done
    if (same && !(flashMsg && flashMsg.type === 'ok')) saveDrafts();   // what is on screen now wins over an older draft (not after a successful save)
    rerender = same; flashedNow = false;
    try { route(); } finally { rerender = false; }
    lastHash = location.hash;
    pendingData = false; showChip(false);
    if (user) restoreDrafts(same);
    if (same) {
      restoreView(v);
    } else {
      // do not keep the previous page's scroll for even one frame (that is the jump-to-top / stuck-mid-list bug)
      if (!restoreSavedScroll(location.hash)) pageScrollTo(0, 0);
      var placedX = window.scrollX, placedY = pageScrollY();
      afterPaint(function () {
        if (normHash(location.hash) !== lastHash) return;
        // A later scroll (the user, or a same-hash restore) already moved us — don't yank back to 0 / stale memory.
        if (Math.abs(pageScrollY() - placedY) > 2 || Math.abs(window.scrollX - placedX) > 2) return;
        if (scrollMem[normHash(location.hash)]) { restoreSavedScroll(location.hash); return; }
        if (!isTopScreen(location.hash)) scrollToForm();
      });
    }
    maybeShowUpdate();
  }
  // background data arrived: refresh the page only if it is safe to do so
  function bgRender() {
    if (!user) return render();
    if (isBusy()) { pendingData = true; showChip(true); return; }
    render();
  }
  function showChip(on) {
    var c = document.getElementById('refresh-chip');
    if (!on) { if (c) c.remove(); return; }
    if (c) return;
    c = document.createElement('button'); c.type = 'button'; c.id = 'refresh-chip'; c.className = 'refresh-chip'; c.setAttribute('data-act', 'refresh-now');
    c.innerHTML = '⟳ New data — tap to refresh'; document.body.appendChild(c);
  }
  function maybeShowUpdate() {
    var b = document.getElementById('update-banner'), on = updateReady && !reloading && !isBusy();
    if (!on) { if (b) b.remove(); return; }
    if (b) return;
    b = document.createElement('div'); b.id = 'update-banner'; b.className = 'update-banner';
    b.innerHTML = '<span>A new version of the app is ready.</span><button type="button" class="btn sm" data-act="sw-reload">Tap to reload</button>';
    document.body.appendChild(b);
  }

  // ---------- form handlers ----------
  var forms = {};
  forms.login = function (f, d) {
    if (needOnline()) return;
    var btn = f.querySelector('button'); btn.disabled = true; btn.textContent = 'Signing in…';
    sb.auth.signInWithPassword({ email: String(d.email).trim(), password: d.password }).then(function (r) {
      if (r.error) { flash('err', /invalid/i.test(r.error.message) ? 'Wrong email or password.' : /confirm/i.test(r.error.message) ? 'Please confirm your email first (check your inbox), then log in.' : r.error.message); return render(); }
      return afterSignIn(r.data.user);
    }).catch(function (e) { flash('err', 'Could not sign in: ' + errText(e)); render(); });
  };
  forms.signup = function (f, d) {
    if (needOnline()) return;
    if (!d.password || d.password.length < 8) { flash('err', 'Password must be 8+ characters.'); return render(); }
    sb.auth.signUp({ email: String(d.email).trim(), password: d.password, options: { data: { full_name: String(d.name).trim() }, emailRedirectTo: location.origin + location.pathname } }).then(function (r) {
      if (r.error) { flash('err', r.error.message); return render(); }
      if (!r.data.session) { flash('ok', 'Account created. Check your email for a confirmation link, then log in.'); return go('#/'); }
      return afterSignIn(r.data.user);
    }).catch(function (e) { flash('err', errText(e)); render(); });
  };
  function resetFailText(e) {
    var code = String((e && (e.code || e.error_code)) || ''), msg = String((e && e.message) || e || ''), st = e && e.status;
    var ask = ' Ask Chad for a sign-in link instead: he opens Users, taps your name, then “Copy sign-in link”.';
    if (code === 'email_address_not_authorized' || /not authorized/i.test(msg)) return 'The app\'s email service is not set up to send to this address yet, so no email went out.' + ask;
    if (code === 'over_email_send_rate_limit' || st === 429 || /rate limit|only request this after/i.test(msg)) return 'Too many reset emails were requested just now. Wait a few minutes and try once more.' + ask.replace('Ask Chad for a sign-in link instead:', 'Or ask Chad for a sign-in link:');
    if (/fetch|network|failed to load/i.test(msg)) return 'Could not reach the server. Check your connection and try again.';
    return 'The reset email could not be sent' + (msg ? ' (' + msg + ')' : '') + '.' + ask;
  }
  forms.forgot = function (f, d) {
    if (needOnline()) return;
    var email = String(d.email || '').trim();
    if (!email) { flash('err', 'Enter your email.'); return render(); }
    var btn = f.querySelector('button'); if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
    // Sends a recovery email. The link in that email either opens the in-app click-through page
    // (supabase/email-templates/recovery.html) or comes back with the session in the address; both end on the new-password screen.
    sb.auth.resetPasswordForEmail(email, { redirectTo: appRedirect() }).then(function (r) {
      if (r.error) { flash('err', resetFailText(r.error)); return render(); }   // stay here so the message is not missed
      flash('ok', 'If that email has an account, a reset link is on its way. It can take a few minutes, so check Junk or Spam too. Open it on this phone and choose a new password. No email? Ask Chad for a sign-in link.');
      go('#/');
    }).catch(function (e) { flash('err', resetFailText(e)); render(); });
  };
  forms.password = function (f, d) {
    if (needOnline()) return;
    if (!d.password || d.password.length < 8 || d.password !== d.confirm) { flash('err', 'New password must be 8+ characters and match the confirmation.'); return render(); }
    sb.auth.updateUser({ password: d.password }).then(function (r) {
      if (r.error) { flash('err', r.error.message); return render(); }
      recovery = false; authLinkType = ''; flash('ok', 'Password changed.'); go('#/');
    });
  };
  forms['unit-filter'] = function (f, d) {
    var qs = Object.keys(d).filter(function (k) { return d[k]; }).map(function (k) { return k + '=' + encodeURIComponent(d[k]); }).join('&');
    go('#/units' + (qs ? '?' + qs : ''));
  };
  forms.unit = function (f, d) {
    var id = f.dataset.id || null, num_ = str(d.unit_number);
    if (!isAdmin() && !(id ? leaseOwns(id) : isLeaseAdmin())) return;
    if (!num_) { flash('err', 'Unit number is required.'); return render(); }
    if (DB.units.some(function (u) { return u.unit_number.toLowerCase() === num_.toLowerCase() && u.id !== id; })) { flash('err', 'That unit number already exists.'); return render(); }
    var o = { unit_number: num_, type: d.type === 'trailer' ? 'trailer' : d.type === 'light' ? 'light' : 'truck', year: int(d.year), make: str(d.make), model: str(d.model),
      vin: str(d.vin) && d.vin.trim().toUpperCase(), plate: str(d.plate) && d.plate.trim().toUpperCase(), province: PROVINCES.indexOf(d.province) >= 0 ? d.province : 'AB',
      status: STATUS[d.status] ? d.status : 'active', driver_id: str(d.driver_id), odometer: int(d.odometer), engine_hours: int(d.engine_hours), axles: (function () { var n = int(d.axles); return (n != null && n >= 1 && n <= 20) ? n : null; })(), notes: str(d.notes),
      insurance_expiry: dt(d.insurance_expiry), insurance_policy: str(d.insurance_policy), insurer: str(d.insurer), registration_expiry: dt(d.registration_expiry),
      cvip_inspection_date: dt(d.cvip_inspection_date), cvip_expiry: dt(d.cvip_expiry), report_separately: !!d.report_separately };
    if (!o.cvip_expiry && o.cvip_inspection_date) o.cvip_expiry = addYear(o.cvip_inspection_date);
    var u = id ? S.get('units', id) : null;
    if (isAdmin()) { o.owner_id = str(d.owner_id); if (o.owner_id) o.report_separately = true; } // a lease operator's unit is always reported separately
    else { delete o.report_separately; delete o.driver_id; if (!id) { o.owner_id = user.id; o.report_separately = true; } } // lease admin: the owner, driver and report switch stay as the admin set them
    S.save('units', Object.assign({ created_by: user.id }, u || {}, o)).then(function (row) {
      flash('ok', (id ? 'Unit saved.' : 'Unit ' + row.unit_number + ' added.') + (online() ? '' : ' Saved on this device — it will upload when you have service.')); go('#/unit/' + row.id);
    });
  };
  forms.schedule = function (f, d) {
    if (!canManage(f.dataset.unit)) return;
    var o = { name: str(d.name), interval_km: int(d.interval_km), interval_days: int(d.interval_days), interval_hours: int(d.interval_hours), last_done_date: dt(d.last_done_date), last_done_km: int(d.last_done_km), last_done_hours: int(d.last_done_hours), notes: str(d.notes) };
    if (!o.name || (!o.interval_km && !o.interval_days && !o.interval_hours)) { flash('err', 'A schedule needs a name and a km, day, and/or hours interval.'); return render(); }
    var id = f.dataset.id || null, cur = id ? S.get('maintenance_schedules', id) : null;
    S.save('maintenance_schedules', Object.assign({ unit_id: f.dataset.unit, created_by: user.id }, cur || {}, o)).then(function () { flash('ok', id ? 'Schedule saved.' : 'Schedule added.'); render(); });
  };
  forms.log = function (f, d) {
    var u = S.get('units', f.dataset.unit); if (!u) return;
    var date = dt(d.date), work = str(d.work_done);
    if (!date || !work) { flash('err', 'Date and work done are required.'); return render(); }
    var odo = int(d.odometer), hrsNow = int(d.hours), sc = d.schedule_id ? S.get('maintenance_schedules', d.schedule_id) : null;
    if (sc && sc.unit_id !== u.id) sc = null;
    var row = { unit_id: u.id, schedule_id: sc ? sc.id : null, entry_type: ['maintenance', 'inspection', 'note'].indexOf(d.entry_type) >= 0 ? d.entry_type : 'maintenance', date: date, odometer: odo, hours: hrsNow, work_done: work, shop: str(d.shop), created_by: user.id, created_by_name: user.name };
    // employees may only ADD entries (insert); the server then moves the schedule's "last done" and the odometer.
    S.save('maintenance_logs', row, canManage(u.id) ? 'upsert' : 'insert').then(function (saved) {
      var jobs = [];
      if (adminView() || leaseOwns(u.id)) jobs.push(saveLogCost(saved.id, num(d.cost)));
      // show the same effect right away on this device
      if (sc && (!sc.last_done_date || date >= sc.last_done_date)) {
        var ns = Object.assign({}, sc, { last_done_date: date }); if (odo != null && (sc.last_done_km == null || odo >= sc.last_done_km)) ns.last_done_km = odo; if (hrsNow != null && (sc.last_done_hours == null || hrsNow >= sc.last_done_hours)) ns.last_done_hours = hrsNow; jobs.push(S.saveLocal('maintenance_schedules', ns));
      }
      var nu = Object.assign({}, u), touched = false;
      if (odo != null && (u.odometer == null || odo > u.odometer)) { nu.odometer = odo; touched = true; }
      if (hrsNow != null && (u.engine_hours == null || hrsNow > u.engine_hours)) { nu.engine_hours = hrsNow; touched = true; }
      if (d.is_cvip && canManage(u.id)) { nu.cvip_inspection_date = date; nu.cvip_expiry = addYear(date); jobs.push(S.save('units', nu)); }
      else if (touched) jobs.push(S.saveLocal('units', nu));
      return Promise.all(jobs);
    }).then(function () { flash('ok', 'Entry saved.' + (online() ? '' : ' Saved on this device — it will upload when you have service.')); render(); });
  };
  forms['user-new'] = function (f, d) {
    if (!isAdmin() || needOnline()) return;
    var email = String(d.email || '').trim().toLowerCase(), name = str(d.name), role = d.role === 'admin' ? 'admin' : 'employee';
    if (!name) { flash('err', 'A name is required.'); return render(); }
    if (d.password && !email) { flash('err', 'Add an email to set a temporary password, or leave the password blank and add the email later.'); return render(); }
    if (d.password && d.password.length < 8) { flash('err', 'The temporary password must be 8+ characters.'); return render(); }
    if (email && DB.users.some(function (u) { return u.email && String(u.email).toLowerCase() === email; })) { flash('err', 'That email already has an account.'); return render(); }
    if (!email) {
      return sb.rpc('admin_create_worker', { p_full_name: name, p_role: role }).then(function (r) {
        if (r.error) throw r.error;
        var row = r.data;
        flash('ok', 'Added ' + name + ' without a login. Open Edit to add their email, then tap Send sign-in email.');
        return (row ? S.saveLocal('profiles', row) : Promise.resolve()).then(function () {
          if (row && row.id) go('#/user/' + row.id);
          else return S.sync().then(render);
        });
      }).catch(function (e) { flash('err', 'Could not add the employee: ' + errText(e)); render(); });
    }
    sb.from('invites').upsert({ email: email, full_name: name, role: role, invited_by: user.id }).then(function (r) {
      if (r.error) throw r.error;
      if (!d.password) {
        return callInvite('invite', email, { full_name: name, role: role }).then(function (data) {
          showInviteResult(data, email); loadInvites(); render();
        });
      }
      // create the login with a separate client so the admin stays signed in
      var tmp = window.supabase.createClient(CFG.supabaseUrl.trim().replace(/\/+$/, ''), CFG.supabaseAnonKey.trim(), { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'fleet-sync-tmp' } });
      return tmp.auth.signUp({ email: email, password: d.password, options: { data: { full_name: name } } }).then(function (r2) {
        if (r2.error) throw r2.error;
        flash('ok', r2.data.session ? 'Account created for ' + name + '. They can log in now with ' + email + ' and the temporary password.' :
          'Account created for ' + name + '. They must click the confirmation link sent to ' + email + ' before logging in.');
        return S.sync().then(render);
      });
    }).catch(function (e) { flash('err', 'Could not add the employee: ' + errText(e)); render(); });
  };
  forms['user-edit'] = function (f, d) {
    if (!isAdmin() || needOnline()) return; var id = f.dataset.id;
    var role = d.role === 'admin' ? 'admin' : 'employee', active = d.active !== '0';
    var email = String(d.email || '').trim().toLowerCase();
    if (email && DB.users.some(function (u) { return u.id !== id && u.email && String(u.email).toLowerCase() === email; })) { flash('err', 'That email already has an account.'); return render(); }
    var lod = !!d.lease_op_driver, lodOwner = lod ? String(d.lease_operator_id || '').trim() : '';
    if (lod && (!lodOwner || lodOwner === id)) { flash('err', 'Pick the owning lease operator.'); return render(); }
    sb.from('profiles').update({ full_name: str(d.name), email: email || null, role: role, active: active, lease_operator: !!d.lease_operator, lease_admin: !!d.lease_operator && !!d.lease_admin, lease_operator_id: lodOwner || null, updated_at: new Date().toISOString() }).eq('id', id).select().then(function (r) {
      if (r.error) { flash('err', /last active admin/i.test(r.error.message) ? 'You cannot remove the last active admin.' : r.error.message); return render(); }
      if (!r.data || !r.data.length) { flash('err', 'Not saved (no permission?).'); return render(); }
      return S.saveLocal('profiles', r.data[0]).then(function () {
        var pct = String(d.pay_percent == null ? '' : d.pay_percent).trim();
        var next = pct === '' || d.pay_type === 'hourly' ? Promise.resolve() : (LT && LT.savePayPercent ? LT.savePayPercent(id, pct) : Promise.resolve());
        next = next.then(function () { return LT && LT.savePayAccess ? LT.savePayAccess(id, { pay_type: d.pay_type, hourly_wage: String(d.hourly_wage == null ? '' : d.hourly_wage).trim(), can_see_rates: !!d.can_see_rates }) : null; });
        var lcName = String(d.lease_company_name || '').trim();
        if (!!d.lease_operator) {
          next = next.then(function () {
            var cur = S.get('lease_company_settings', id) || { id: id, logo: '', primary_color: '#2563eb', header_color: '#1e293b', gst_number: '', company_address: '', company_phone: '' };
            var row = Object.assign({}, cur, {
              id: id,
              company_name: lcName || cur.company_name || '',
              company_address: String(d.lease_company_address || '').replace(/\r/g, '').trim(),
              company_phone: String(d.lease_company_phone || '').trim(),
              gst_number: String(d.lease_gst_number || '').trim(),
              deleted: false
            });
            return S.save('lease_company_settings', row);
          });
        }
        return next.then(function () { refreshIdentity(); flash('ok', 'User saved.'); go('#/users'); }, function (e) { flash('err', errText(e)); render(); });
      });
    });
  };
  forms['user-delete'] = function (f, d) {
    if (!isAdmin() || needOnline()) return;
    var id = f.dataset.id, name = f.dataset.name, email = f.dataset.email;
    var typed = String(d.confirm_name || '').trim();
    if (!typed) { flash('err', 'Type their name to confirm the delete.'); return render(); }
    if (typed.toLowerCase() !== String(name || '').trim().toLowerCase() && typed.toLowerCase() !== String(email || '').trim().toLowerCase()) {
      flash('err', 'Type their name exactly as shown (' + name + ') to confirm the delete.'); return render();
    }
    if (user && id === user.id) { flash('err', 'You cannot delete your own account.'); return render(); }
    sb.functions.invoke('delete-employee', { body: { id: id, email: email, confirm_name: typed } }).then(function (r) {
      var data = r.data;
      if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { data = { ok: false, error: data }; } }
      data = data || {};
      var finish = function (data, fallback) {
        var msg = (data && data.error) || fallback || 'Could not delete the employee.';
        if (data && data.ok) {
          pendingUserDelete = null;
          try { if (S.data.profiles) delete S.data.profiles[id]; } catch (e) { }
          flash('ok', (name || email) + ' was deleted. Their login is gone. Tickets, inspections and safety records stay on file under their name.');
          return S.sync().then(function () { go('#/users'); });
        }
        // Stale local row: already gone on the server. Drop it here (never the signed-in profile).
        if (/That employee was not found/i.test(msg) && !(user && id === user.id)) {
          pendingUserDelete = null;
          return S.dropLocal('profiles', id).then(function () {
            flash('ok', 'Removed, it was already deleted');
            go('#/users');
          });
        }
        throw new Error(msg);
      };
      if (r.error && !data.ok) {
        var ctx = r.error.context, msg = data.error || errText(r.error);
        if (ctx && typeof ctx.json === 'function' && !data.error) {
          return ctx.json().then(function (j) { return finish(j || {}, msg); }, function () { return finish({}, msg); });
        }
        return finish(data, msg);
      }
      return finish(data);
    }).catch(function (e) { flash('err', 'Could not delete the employee: ' + errText(e)); render(); });
  };
  forms.settings = function (f, d) {
    if (!isAdmin()) return; var s = DB.settings;
    if (str(d.company_name)) s.company_name = d.company_name.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(d.primary_color)) s.primary_color = d.primary_color;
    if (/^#[0-9a-fA-F]{6}$/.test(d.header_color)) s.header_color = d.header_color;
    s.logo_mode = ['header', 'watermark', 'both'].indexOf(d.logo_mode) >= 0 ? d.logo_mode : 'header';
    if ('gst_number' in d) s.gst_number = String(d.gst_number || '').trim() || null;
    if ('company_address' in d) s.company_address = String(d.company_address || '').replace(/\r/g, '').trim() || null;
    ['window_1_days', 'window_2_days', 'km_window_1', 'km_window_2'].forEach(function (k) { var n = int(d[k]); if (n != null && n >= 0) s[k] = n; });
    s.hide_no_pretrip = !d.show_no_pretrip;
    var ax = String(d.axle_options || '').split(/[,\s]+/).map(function (x) { return parseInt(x, 10); }).filter(function (n, i, a) { return n >= 1 && n <= 20 && a.indexOf(n) === i; }).sort(function (a, b) { return a - b; });
    s.axle_options = ax.length ? ax : [6, 7, 8];
    saveSettings(s, 'Settings saved.');
  };
  function saveSettings(s, msg) { s.id = 'company'; return S.save('settings', s).then(function () { flash('ok', msg); render(); }); }

  // ---------- actions ----------
  var acts = {};
  acts['print-page'] = function () { window.print(); };
  acts['user-lease-logo-clear'] = function (el) {
    if (!isAdmin()) return;
    var id = el.dataset.id, cur = S.get('lease_company_settings', id) || { id: id, company_name: '', logo: '', primary_color: '#2563eb', header_color: '#1e293b', gst_number: '', company_address: '', company_phone: '' };
    S.save('lease_company_settings', Object.assign({}, cur, { id: id, logo: '', deleted: false })).then(function () { flash('ok', 'Logo removed.'); render(); });
  };
  function handleLeaseLogo(file, ownerId) {
    if (!isAdmin() || !ownerId) return;
    if (!file || !/^image\//.test(file.type)) { flash('err', 'Please choose an image file.'); return render(); }
    var r = new FileReader();
    r.onload = function () {
      var img = new Image();
      img.onload = function () {
        var max = 300, sc = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * sc)); c.height = Math.max(1, Math.round(img.height * sc));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        var cur = S.get('lease_company_settings', ownerId) || { id: ownerId, company_name: '', logo: '', primary_color: '#2563eb', header_color: '#1e293b', gst_number: '', company_address: '', company_phone: '' };
        S.save('lease_company_settings', Object.assign({}, cur, { id: ownerId, logo: c.toDataURL('image/png'), deleted: false })).then(function () { flash('ok', 'Lease company logo updated.'); render(); });
      };
      img.onerror = function () { flash('err', 'Could not read that image.'); render(); };
      img.src = r.result;
    };
    r.readAsDataURL(file);
  }
  acts['leave-ask'] = function (el) { LEAVE_ASK = el.dataset.id; render(); var c = document.getElementById('leave-confirm'); if (c && c.scrollIntoView) c.scrollIntoView({ block: 'nearest' }); };
  acts['leave-no'] = function () { LEAVE_ASK = null; render(); };
  acts['rp-wo-selected'] = function (el) {
    var uid = el.dataset.unit, ids = Array.prototype.map.call(document.querySelectorAll('input[data-rp-pick="' + uid + '"]:checked'), function (c) { return c.value; });
    if (!ids.length) { toast('Tick the repairs to put on the work order first.'); return; }
    go('#/workorder/new?unit=' + uid + '&defects=' + ids.join(','));
  };
  acts['leave-yes'] = function (el) { leaveUnit(el.dataset.id); };
  forms['repair-sheet'] = function (f, d) {
    var u = S.get('units', d.unit_id), lines = [];
    if (!u) { flash('err', 'Pick the unit first.'); return render(); }
    Object.keys(d).forEach(function (k) { var m = k.match(/^desc_(\d+)$/); if (m && str(d[k])) lines.push({ i: +m[1], text: str(d[k]), sev: d['sev_' + m[1]] === 'major' ? 'major' : 'minor' }); });
    if (!lines.length) { flash('err', 'Write at least one problem on the sheet.'); return render(); }
    lines.sort(function (a, b) { return a.i - b.i; });
    var btn = document.getElementById('rs-submit'); if (btn) btn.disabled = true;
    lines.reduce(function (p, ln) {
      return p.then(function () {
        var id = window.FleetSync.uuid(), paths = [], files = [];
        ((RS && RS.photos[ln.i]) || []).forEach(function (ph, n) { var path = 'repairs/' + id + '/' + (n + 1) + '.jpg'; paths.push(path); files.push([path, ph.blob]); });
        return files.reduce(function (q, fl) { return q.then(function () { return S.putFile(fl[0], fl[1]); }); }, Promise.resolve())
          .then(function () { return S.save('defects', { id: id, inspection_id: null, unit_id: u.id, item_key: 'repair_sheet', item_label: ln.text, severity: ln.sev, note: null, photo_paths: paths, status: 'open', reported_by: user.id, reported_at: new Date().toISOString() }, 'insert'); });
      });
    }, Promise.resolve()).then(function () {
      RS = null; flash('ok', lines.length + (lines.length === 1 ? ' repair' : ' repairs') + ' added to ' + u.unit_number + '.' + (lines.some(function (l) { return l.sev === 'major'; }) ? ' It is now flagged DO NOT DRIVE.' : '') + (online() ? '' : ' It is on this phone and will upload when you have service.'));
      go('#/repairs?unit=' + u.id);
    }).catch(function (e) { if (btn) btn.disabled = false; flash('err', 'Could not save: ' + errText(e)); render(); });
  };

  acts['rs-add-line'] = function () {
    var box = document.getElementById('rp-lines'); if (!box) return;
    var n = box.querySelectorAll('.rp-line').length; box.insertAdjacentHTML('beforeend', repairLine(n));
    var inp = box.querySelector('[name="desc_' + n + '"]'); if (inp) inp.focus();
  };
  acts['rs-photo-remove'] = function (el) { var i = el.dataset.line, n = +el.dataset.n; if (RS && RS.photos[i]) { RS.photos[i].splice(n, 1); rsThumbs(i); } };
  document.addEventListener('change', function (e) {
    var t = e.target; if (!t.hasAttribute || !t.hasAttribute('data-rs-photo') || !RS) return;
    var i = t.getAttribute('data-rs-photo'), file = t.files[0]; t.value = ''; if (!file) return;
    compressImage(file).then(function (blob) { var l = RS.photos[i] = RS.photos[i] || []; l.push({ blob: blob, url: URL.createObjectURL(blob) }); dirty = true; rsThumbs(i); }).catch(function (er) { toast(er.message); });
  });
  acts['signin-link-tap'] = function (el) {
    if (needOnline()) return;
    var th = (el && el.getAttribute('data-th')) || '', typ = ((el && el.getAttribute('data-type')) || 'magiclink').toLowerCase();
    if (!th) { flash('err', 'This sign-in link is missing its code. Ask for a new one.'); return render(); }
    var btn = document.getElementById('signin-link-tap');
    if (btn) btn.disabled = true;
    // Token is verified only on this tap — opening or previewing the page must not consume it.
    sb.auth.verifyOtp({ token_hash: th, type: typ }).then(function (r) {
      if (r.error) { flash('err', r.error.message || 'This sign-in link is invalid or has expired. Ask for a new one.'); return render(); }
      var u = r.data && r.data.user;
      if (!u) { flash('err', 'Could not sign in with that link.'); return render(); }
      if (typ === 'recovery' || typ === 'invite') recovery = true;
      return afterSignIn(u);
    }).catch(function (e) { flash('err', errText(e)); render(); });
  };
  acts['draft-discard'] = function () { clearDraft(location.hash); lastHash = null; render(); };
  acts['refresh-now'] = function () { saveDrafts(); render(); };
  acts['sw-reload'] = function () {
    saveDrafts(); wantReload = true;
    var w = swReg && swReg.waiting;
    if (w) w.postMessage({ type: 'SKIP_WAITING' }); else { reloading = true; location.reload(); return; }
    setTimeout(function () { if (!reloading) { reloading = true; location.reload(); } }, 4000);
  };
  acts.logout = function () { signOut(false); };
  acts.relogin = function () { var email = user && user.email; stopAutoSync(); user = null; go('#/?email=' + encodeURIComponent(email || '')); };
  acts.recheck = function () { sb.auth.getUser().then(function (r) { if (r.data && r.data.user) afterSignIn(r.data.user); else go('#/'); }); };
  acts['sync-now'] = function () {
    if (!online()) { updateSyncBar(); toast('No connection — your changes are saved on this device and will upload when you have service.'); return; }
    S.sync().then(function (ok) { toast(ok ? 'Sync complete.' : 'Sync did not finish: ' + syncInfo().text); safeRender(); });
  };
  acts['full-sync'] = function () { if (needOnline()) return; S.sync({ full: true }).then(function () { flash('ok', 'Everything downloaded again.'); render(); }); };
  acts['clear-rejected'] = function () { S.clearRejected().then(render); };
  acts.menu = function () { toggleMenu(); };
  acts['menu-close'] = function () { closeMenu(); };
  acts['nav-drop'] = function (el) {
    var sec = el.closest('details.nav-drop'); if (!sec) return;
    sec.open = !sec.open;
    el.setAttribute('aria-expanded', sec.open ? 'true' : 'false');
  };
  acts.back = function () { goBack(); };
  // floating timer (js/timer.js): on/off from the menu and from the ticket form; remembered on this device
  function timerLabel() { return 'Timer: ' + (window.FleetTimer && FleetTimer.isOn() ? 'on' : 'off'); }
  function timerLabels() {
    var on = window.FleetTimer && FleetTimer.isOn();
    toArr(document.querySelectorAll('[data-timer-label]')).forEach(function (b) { b.textContent = on ? 'Hide timer' : 'Show timer'; });
    var n = document.querySelector('#nav-timer .nav-t'); if (n) n.textContent = timerLabel();
  }
  if (window.FleetTimer) FleetTimer.onChange(timerLabels);
  acts['company-mode'] = function (el) {
    if (!isLeaseAdmin()) return;
    var m = el.dataset.mode === 'lease' ? 'lease' : 'anarchy';
    setCompanyMode(m); applyTheme();
    go(m === 'lease' ? '#/lease' : '#/');
  };
  acts['view-as'] = function (el) {
    if (!isAdmin()) return;
    setViewAs(el.dataset.view);
    closeMenu();
    render();
  };
  acts['timer-toggle'] = function () { if (!window.FleetTimer) return; FleetTimer.toggle(); timerLabels(); closeMenu(); };
  acts['scroll-log'] = function () { document.getElementById('log').scrollIntoView({ behavior: 'smooth' }); };
  acts.approve = function (el) {
    if (needOnline()) return;
    sb.from('profiles').update({ active: true, updated_at: new Date().toISOString() }).eq('id', el.dataset.id).select().then(function (r) {
      if (r.error || !r.data.length) { flash('err', 'Could not approve: ' + (r.error ? r.error.message : 'no permission')); return render(); }
      S.saveLocal('profiles', r.data[0]).then(function () { flash('ok', 'Approved ' + (r.data[0].full_name || r.data[0].email) + '.'); render(); });
    });
  };
  acts['del-invite'] = function (el) {
    if (needOnline()) return;
    var em = el.dataset.email;
    if (!confirm('Remove the pending invite for ' + em + '? They will no longer be pre-approved.')) return;
    sb.from('invites').delete().eq('email', em).then(function () { flash('ok', 'Removed the invite for ' + em + '.'); loadInvites(); render(); });
  };
  acts['delete-employee-start'] = function (el) {
    if (!isAdmin() || needOnline()) return;
    var u = byId(DB.users, el.dataset.id); if (!u) return;
    if (user && u.id === user.id) { flash('err', 'You cannot delete your own account.'); return render(); }
    if (u.role === 'admin' && !otherActiveAdmin(u)) { flash('err', 'The last admin cannot be deleted.'); return render(); }
    pendingUserDelete = { id: u.id, name: u.name, email: u.email }; render();
    setTimeout(function () { var i = document.getElementById('delete-employee-confirm'); if (i) i.focus(); }, 0);
  };
  acts['delete-employee-cancel'] = function () { pendingUserDelete = null; render(); };

  acts['resend-invite'] = function (el) {
    if (!isAdmin() || needOnline()) return;
    callInvite('resend', el.dataset.email, { full_name: el.dataset.name, role: el.dataset.role, profile_id: el.dataset.profileId }).then(function (data) {
      showInviteResult(data, el.dataset.email); loadInvites(); render();
    }).catch(function (e) { flash('err', 'Could not send the invite: ' + errText(e)); render(); });
  };
  acts['copy-invite-link'] = function (el) {
    if (el.dataset.link) return copyInviteLink(el.dataset.link);
    if (lastInvite && lastInvite.link && (!el.dataset.email || String(el.dataset.email).toLowerCase() === String(lastInvite.email).toLowerCase())) return copyInviteLink(lastInvite.link);
    if (!isAdmin() || needOnline()) return;
    if (!el.dataset.email) { flash('err', 'No sign-in link to copy.'); return render(); }
    callInvite('link', el.dataset.email, { full_name: el.dataset.name, role: el.dataset.role, profile_id: el.dataset.profileId }).then(function (data) {
      if (data && data.link) { lastInvite = { email: data.email || el.dataset.email, link: data.link }; copyInviteLink(data.link); }
      else flash('err', (data && data.error) || 'Could not create a sign-in link.');
      loadInvites(); render();
    }).catch(function (e) { flash('err', 'Could not create a sign-in link: ' + errText(e)); render(); });
  };
  function deleteUnitLocal(u) {
    return S.remove('units', u.id).then(function () {
      // the server soft-deletes the unit's schedules and logs too; mirror that here
      return Promise.all(DB.schedules.filter(function (x) { return x.unit_id === u.id; }).map(function (x) { return S.saveLocal('maintenance_schedules', Object.assign({}, x, { deleted: true })); })
        .concat(DB.logs.filter(function (x) { return x.unit_id === u.id; }).map(function (x) { return S.saveLocal('maintenance_logs', Object.assign({}, x, { deleted: true })); })));
    });
  }
  acts['delete-unit'] = function (el) {
    var u = S.get('units', el.dataset.id); if (!u || !isAdmin() || !confirm('Delete unit ' + u.unit_number + ' and ALL its logs and schedules, for everyone?')) return;
    deleteUnitLocal(u).then(function () { flash('ok', 'Unit deleted.'); go('#/units'); });
  };
  acts['delete-schedule'] = function (el) { var sc = S.get('maintenance_schedules', el.dataset.id); if (!(isAdmin() || (sc && leaseOwns(sc.unit_id))) || !confirm('Delete this schedule?')) return; S.remove('maintenance_schedules', el.dataset.id).then(function () { flash('ok', 'Schedule deleted.'); render(); }); };
  acts['delete-log'] = function (el) { var lg = S.get('maintenance_logs', el.dataset.id); if (!(isAdmin() || (lg && leaseOwns(lg.unit_id))) || !confirm('Delete this entry?')) return; var id = el.dataset.id; S.remove('maintenance_logs', id).then(function () { return S.get('maintenance_log_costs', id) ? S.remove('maintenance_log_costs', id) : Promise.resolve(); }).then(function () { flash('ok', 'Entry deleted.'); render(); }); };
  acts['delete-inspection'] = function (el) {
    var i = S.get('inspections', el.dataset.id); if (!i) return;
    if (!(isAdmin() || (user && i.driver_id === user.id))) return toast('You can only delete your own inspections.');
    var label = (KIND_LABEL[i.kind] || 'inspection') + (i.unit_id ? ' of ' + unitNo(i.unit_id) : '') + (i.inspected_at ? ' on ' + fmtDT(i.inspected_at) : '');
    if (!confirm('Delete this ' + label + '?')) return;
    var files = (i.photo_paths || []).concat(i.signature_path ? [i.signature_path] : []);
    var defs = S.list('defects').filter(function (d) { return d.inspection_id === i.id; });
    defs.forEach(function (d) { (d.photo_paths || []).forEach(function (p) { files.push(p); }); });
    defs.reduce(function (p, d) { return p.then(function () { return S.remove('defects', d.id).then(function () { return S.get('defect_repair_costs', d.id) ? S.remove('defect_repair_costs', d.id) : Promise.resolve(); }); }); }, Promise.resolve())
      .then(function () { return S.remove('inspections', i.id); })
      .then(function () { return S.removeFiles ? S.removeFiles(files) : Promise.resolve(); })
      .then(function () { flash('ok', 'Inspection deleted.'); go('#/inspections'); });
  };
  acts['remove-logo'] = function () { var s = DB.settings; s.logo = 'none'; saveSettings(s, 'Logo hidden.'); };
  acts['default-logo'] = function () { var s = DB.settings; s.logo = ''; saveSettings(s, 'Built-in logo restored.'); };
  acts['csv-units'] = function () {
    download('units-' + today() + '.csv', csv(DB.units, [['Unit', function (u) { return u.unit_number; }], ['Type', function (u) { return typeLabel(u.type); }], ['Year', function (u) { return u.year; }], ['Make', function (u) { return u.make; }], ['Model', function (u) { return u.model; }],
      ['VIN', function (u) { return u.vin; }], ['Plate', function (u) { return u.plate; }], ['Province', function (u) { return u.province; }], ['Status', function (u) { return u.status; }], ['Driver', function (u) { return driverName(u.driver_id); }],
      ['Odometer (km)', function (u) { return u.odometer; }], ['Engine hours', function (u) { return u.engine_hours; }], ['Insurer', function (u) { return u.insurer; }], ['Policy #', function (u) { return u.insurance_policy; }], ['Insurance expiry', function (u) { return u.insurance_expiry; }],
      ['Registration expiry', function (u) { return u.registration_expiry; }], ['CVIP inspection date', function (u) { return u.cvip_inspection_date; }], ['CVIP expiry', function (u) { return u.cvip_expiry; }], ['Notes', function (u) { return unitNotes(u); }]]), 'text/csv;charset=utf-8');
  };
  acts['csv-expiries'] = function () {
    var w = windows(), rows = reminders().filter(function (i) { return ['expired', 'window1', 'window2'].indexOf(i.level) >= 0; });
    download('upcoming-expiries-' + today() + '.csv', csv(rows, [['Unit', function (i) { return i.unit.unit_number; }], ['Type', function (i) { return i.unit.type; }], ['Driver', function (i) { return driverName(i.unit.driver_id); }],
      ['Category', function (i) { return i.cat; }], ['Item', function (i) { return i.kind; }], ['Due date', function (i) { return i.due_date; }], ['Days left', function (i) { return i.days_left; }], ['Due at (km)', function (i) { return i.due_km; }],
      ['Km left', function (i) { return i.km_left; }], ['Due at (hours)', function (i) { return i.due_hours; }], ['Hours left', function (i) { return i.hours_left; }], ['Status', function (i) { return levelLabel(i.level, w); }], ['Details', function (i) { return i.detail; }]]), 'text/csv;charset=utf-8');
  };
  acts['export-json'] = function () {
    download('fleet-copy-' + today() + '.json', JSON.stringify({ app: 'fleet-manager-sync', exported_at: new Date().toISOString(), settings: DB.settings, units: DB.units, schedules: DB.schedules, logs: DB.logs,
      users: DB.users.map(function (u) { return { id: u.id, name: u.name, email: u.email, role: u.role, active: u.active }; }) }, null, 1), 'application/json');
  };
  acts['clear-device'] = function () {
    var n = S.pendingCount();
    if (!confirm((n ? n + ' change(s) have not been uploaded and will be lost. ' : '') + 'Clear this device’s copy and download everything again?')) return;
    var keep = { identity: S.meta.identity, owner: S.meta.owner };
    S.clearAll().then(function () { return Promise.all([S.setMeta('identity', keep.identity), S.setMeta('owner', keep.owner)]); })
      .then(function () { return S.sync({ full: true }); }).then(function () { flash('ok', 'This device’s copy was cleared and downloaded again.'); render(); });
  };
  acts['clear-examples'] = function () {
    if (!confirm('Remove all EXAMPLE units (EX-…) for everyone?')) return;
    DB.units.filter(function (u) { return /^EX-/.test(u.unit_number); })
      .reduce(function (p, u) { return p.then(function () { return deleteUnitLocal(u); }); }, Promise.resolve())
      .then(function () { flash('ok', 'EXAMPLE data removed.'); render(); });
  };
  acts['load-examples'] = function () {
    if (DB.units.some(function (u) { return /^EX-/.test(u.unit_number); })) { flash('warn', 'EXAMPLE data is already loaded.'); return render(); }
    var d = function (n) { return addDays(today(), n); }, me = user.id;
    var base = { province: 'AB', status: 'active', insurer: 'Example Insurance Co.', created_by: me };
    var units = [
      { unit_number: 'EX-101', type: 'truck', year: 2020, make: 'Kenworth', model: 'T680', vin: '1XKYD49X0LJ000001', plate: 'EXA1001', odometer: 612400, engine_hours: 18420, insurance_expiry: d(-5), insurance_policy: 'EX-POL-0001', registration_expiry: d(20), cvip_inspection_date: addDays(d(45), -365), cvip_expiry: d(45), notes: 'EXAMPLE unit — insurance intentionally expired.' },
      { unit_number: 'EX-102', type: 'truck', year: 2018, make: 'Freightliner', model: 'Cascadia', vin: '3AKJGLDR0JS000002', plate: 'EXA1002', odometer: 845210, engine_hours: 22110, insurance_expiry: d(150), insurance_policy: 'EX-POL-0002', registration_expiry: d(55), cvip_inspection_date: addDays(d(-12), -365), cvip_expiry: d(-12), notes: 'EXAMPLE unit — CVIP intentionally overdue.' },
      { unit_number: 'EX-103', type: 'truck', year: 2022, make: 'Peterbilt', model: '579', vin: '1XPBD49X0ND000003', plate: 'EXA1003', odometer: 210050, engine_hours: 6120, status: 'out_of_service', insurance_expiry: d(200), insurance_policy: 'EX-POL-0003', registration_expiry: d(240), cvip_expiry: d(300), notes: 'EXAMPLE unit — in shop.' },
      { unit_number: 'EX-T201', type: 'trailer', year: 2019, make: 'Great Dane', model: '53 ft Reefer', vin: '1GRAA0621KB000004', plate: 'EXT2001', odometer: null, insurance_expiry: d(25), insurance_policy: 'EX-POL-0004', registration_expiry: d(90), cvip_expiry: d(10), notes: 'EXAMPLE trailer.' },
      { unit_number: 'EX-T202', type: 'trailer', year: 2015, make: 'Manac', model: '53 ft Flatdeck', vin: '2M5921612F1000005', plate: 'EXT2002', odometer: null, insurance_expiry: d(180), insurance_policy: 'EX-POL-0005', registration_expiry: d(180), cvip_expiry: d(200), notes: 'EXAMPLE trailer — all current.' }];
    units.reduce(function (p, x) {
      return p.then(function () {
        return S.save('units', Object.assign({}, base, x)).then(function (u) {
          if (u.type === 'truck') {
            var oilKm = u.unit_number === 'EX-101' ? u.odometer - 24300 : u.odometer - 8000;
            var oilHrs = u.engine_hours != null ? (u.unit_number === 'EX-101' ? u.engine_hours - 480 : u.engine_hours - 120) : null;
            return S.save('maintenance_schedules', { unit_id: u.id, name: 'Oil change', interval_km: 25000, interval_days: 120, last_done_date: d(-60), last_done_km: oilKm, notes: 'EXAMPLE schedule', created_by: me }).then(function (oil) {
              return Promise.all([
                S.save('maintenance_schedules', { unit_id: u.id, name: 'PM-A service', interval_km: 40000, interval_days: 180, last_done_date: d(u.unit_number === 'EX-102' ? -200 : -150), last_done_km: u.odometer - 30000, notes: 'EXAMPLE — grease, filters, brake check', created_by: me }),
                S.save('maintenance_schedules', { unit_id: u.id, name: 'PM-B service', interval_km: 120000, interval_days: 365, last_done_date: d(-300), last_done_km: u.odometer - 90000, notes: 'EXAMPLE — full inspection, fluids', created_by: me }),
                u.unit_number === 'EX-101' ? S.save('maintenance_schedules', { unit_id: u.id, name: 'Engine oil (hours)', interval_hours: 500, last_done_date: d(-40), last_done_hours: u.engine_hours - 470, notes: 'EXAMPLE — due by engine hours', created_by: me }) : Promise.resolve(),
                S.save('maintenance_logs', { unit_id: u.id, schedule_id: oil.id, entry_type: 'maintenance', date: d(-60), odometer: oilKm, hours: oilHrs, work_done: 'EXAMPLE: Oil & filter change, 15W-40', shop: 'Example Truck Service, Edmonton AB', created_by: me }).then(function (l) { return saveLogCost(l.id, 485.5); })]);
            });
          }
          return Promise.all([S.save('maintenance_schedules', { unit_id: u.id, name: 'Trailer PM / brake inspection', interval_km: null, interval_days: 90, last_done_date: d(u.unit_number === 'EX-T201' ? -80 : -20), last_done_km: null, notes: 'EXAMPLE schedule', created_by: me }),
            S.save('maintenance_logs', { unit_id: u.id, schedule_id: null, entry_type: 'inspection', date: d(-20), odometer: null, work_done: 'EXAMPLE: Lights, tires and brakes checked — OK', shop: 'In-house', created_by: me })]);
        });
      });
    }, Promise.resolve()).then(function () {
      // EXAMPLE Schedule 1 / 2: powered units use Chad's hour intervals (S1 300 h, S2 100 h). Trailers have no engine hours.
      var jobs = [];
      DB.units.filter(function (u) { return /^EX-/.test(u.unit_number); }).forEach(function (u) {
        var lastKm = u.odometer, lastHrs = u.engine_hours;
        if (u.type !== 'trailer') {
          jobs.push(S.save('maintenance_schedules', { unit_id: u.id, name: 'Schedule 1 — Oil change & grease', schedule_kind: 's1', interval_km: 25000, interval_months: 6, interval_hours: 300, last_done_date: d(-40), last_done_km: lastKm != null ? lastKm - 8000 : null, last_done_hours: lastHrs != null ? lastHrs - 80 : null, notes: 'EXAMPLE — 300 hour interval', created_by: me }));
          jobs.push(S.save('maintenance_schedules', { unit_id: u.id, name: 'Schedule 2 — Grease service', schedule_kind: 's2', interval_km: 10000, interval_months: 3, interval_hours: 100, last_done_date: d(-20), last_done_km: lastKm != null ? lastKm - 3000 : null, last_done_hours: lastHrs != null ? lastHrs - 40 : null, notes: 'EXAMPLE — 100 hour interval', created_by: me }));
        } else {
          jobs.push(S.save('maintenance_schedules', { unit_id: u.id, name: 'Schedule 2 — Grease service', schedule_kind: 's2', interval_km: 10000, interval_months: 3, interval_hours: null, last_done_date: d(-20), last_done_km: null, last_done_hours: null, notes: 'EXAMPLE trailer — no engine hours', created_by: me }));
        }
      });
      return Promise.all(jobs);
    }).then(function () { flash('ok', 'EXAMPLE data loaded: 3 trucks and 2 trailers.'); go('#/'); });
  };

  // ---------- inspection forms + actions ----------
  function ptErrors(list) {
    var f = ptForm(), box = document.getElementById('pt-errors');
    if (!box) { box = document.createElement('div'); box.id = 'pt-errors'; box.className = 'flash err'; f.insertBefore(box, f.firstChild); }
    box.innerHTML = '<b>Not submitted yet:</b><ul>' + list.map(function (e) { return '<li>' + esc(e) + '</li>'; }).join('') + '</ul>';
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  forms.pretrip = function (f, d) {
    var kind = f.dataset.kind === 'post_trip' ? 'post_trip' : 'pre_trip', errs = [], unitId = d.unit_id, odo = int(d.odometer);
    if (!unitId) errs.push('Choose the truck / tractor.');
    if (odo == null) errs.push('Enter the odometer reading.');
    var trailerIds = [d.trailer1, d.trailer2].filter(Boolean).filter(function (x, n, a) { return a.indexOf(x) === n; });
    var unanswered = [], unconfirmed = [], noNote = [];
    SCHEDULE1.forEach(function (s) {
      var st = d['st_' + s.key];
      if (!st) unanswered.push(s.label); else if (!d['cf_' + s.key]) unconfirmed.push(s.label);
      if ((st === 'minor' || st === 'major') && !str(d['note_' + s.key])) noNote.push(s.label);
    });
    if (unanswered.length) errs.push('Answer every item (' + unanswered.length + ' left): ' + unanswered.join(', '));
    if (unconfirmed.length) errs.push('Tick “I checked this” for: ' + unconfirmed.join(', '));
    if (noNote.length) errs.push('Describe the defect for: ' + noNote.join(', '));
    if (!str(d.driver_name)) errs.push('Type your name.');
    if (!PT || !PT.sig) errs.push('Sign with your finger in the signature box.');
    if (!d.certify) errs.push('Tick the certification statement.');
    var when = new Date(d.inspected_at); if (isNaN(when)) errs.push('Enter the date and time.');
    if (errs.length) return ptErrors(errs);
    var btn = f.querySelector('button.big'); btn.disabled = true; btn.textContent = 'Saving…';
    var id = window.FleetSync.uuid(), files = [], items = [], allPhotos = [];
    SCHEDULE1.forEach(function (s) {
      var st = d['st_' + s.key], defect = st === 'minor' || st === 'major', photos = [];
      if (defect) (PT.photos[s.key] || []).forEach(function (p, n) { var path = id + '/' + s.key + '-' + (n + 1) + '.jpg'; photos.push(path); files.push([path, p.blob]); });
      allPhotos = allPhotos.concat(photos);
      items.push({ key: s.key, label: s.label, status: st, note: defect ? str(d['note_' + s.key]) : null, unit_id: defect ? (d['unit_' + s.key] || unitId) : null, photos: photos });
    });
    var defects = items.filter(function (it) { return it.status === 'minor' || it.status === 'major'; });
    var result = defects.some(function (it) { return it.status === 'major'; }) ? 'major' : defects.length ? 'minor' : 'ok';
    var sigPath = id + '/signature.png';
    var lat = num(d.latitude), lon = num(d.longitude);
    var row = { id: id, kind: kind, unit_id: unitId, trailer_ids: trailerIds, driver_id: user.id, driver_name: str(d.driver_name), inspected_at: when.toISOString(), odometer: odo,
      location: str(d.location), latitude: lat, longitude: lon, items: items, result: result, certified: true, signature_path: sigPath, photo_paths: allPhotos, repair_note: null };
    new Promise(function (res) { document.getElementById('sig').toBlob(res, 'image/png'); })
      .then(function (sig) { return files.concat([[sigPath, sig]]).reduce(function (p, fl) { return p.then(function () { return S.putFile(fl[0], fl[1]); }); }, Promise.resolve()); })
      .then(function () { return S.save('inspections', row, 'insert'); })
      .then(function () {
        return defects.reduce(function (p, it) {
          return p.then(function () {
            return S.save('defects', { inspection_id: id, unit_id: it.unit_id, item_key: it.key, item_label: it.label, severity: it.status, note: it.note, photo_paths: it.photos, status: 'open', reported_by: user.id, reported_at: row.inspected_at }, 'insert');
          });
        }, Promise.resolve());
      })
      .then(function () { var u = S.get('units', unitId); if (u && odo != null && (u.odometer == null || odo > u.odometer)) return S.saveLocal('units', Object.assign({}, u, { odometer: odo })); })
      .then(function () { var e = myEquipToday(); if (!e || e.truck_id !== unitId || (e.trailer_ids || []).join() !== trailerIds.join()) return saveEquip(unitId, trailerIds); })
      .then(function () {
        var majorUnits = defects.filter(function (it) { return it.status === 'major'; }).map(function (it) { return unitNo(it.unit_id); }).filter(function (x, n, a) { return a.indexOf(x) === n; });
        flash(result === 'major' ? 'err' : 'ok', (result === 'major' ? 'Inspection saved. MAJOR DEFECT: do not drive ' + majorUnits.join(', ') + '. Your carrier has been notified through the app.' : 'Inspection saved' + (defects.length ? ' with ' + defects.length + ' minor defect(s).' : ' — no defects.')) +
          (online() ? '' : ' It is on this phone and will upload when you have service.'));
        PT = null; go('#/inspection/' + id);
      })
      .catch(function (e) { btn.disabled = false; btn.textContent = 'Submit inspection'; ptErrors(['Could not save: ' + errText(e)]); });
  };
  forms['dash-year'] = function (f, d) { go('#/?year=' + encodeURIComponent(/^\d{4}$/.test(d.year || '') ? d.year : today().slice(0, 4))); };
  forms['bug-filter'] = function (f, d) { go('#/bugs' + (d.status && d.status !== 'open' ? '?status=' + encodeURIComponent(d.status) : '')); };
  forms['bug-report'] = function (f, d) {
    var what = str(d.what_went_wrong);
    if (!what) { flash('err', 'Please say what went wrong.'); return render(); }
    var id = window.FleetSync.uuid();
    var path = null;
    var row = {
      id: id,
      reported_by: user.id,
      reporter_name: user.name,
      reporter_email: user.email || null,
      title: bugTitle(what),
      what_went_wrong: what,
      steps: str(d.steps),
      page: str(d.page) || bugFromPage(),
      app_version: APP_VERSION,
      device: deviceInfo(),
      screenshot_path: null,
      status: 'open'
    };
    var done = function () {
      return S.save('bug_reports', row, 'insert').then(function () {
        if (BUG && BUG.file && BUG.file.url) try { URL.revokeObjectURL(BUG.file.url); } catch (e) { }
        BUG = null;
        flash('ok', online() ? 'Bug report sent. Thank you.' : 'Bug report saved on this device. It will be sent when you are back online.');
        go('#/bug/' + id);
      });
    };
    if (BUG && BUG.file && BUG.file.blob) {
      path = 'bugs/' + user.id + '/' + id + '.jpg';
      row.screenshot_path = path;
      return S.putFile(path, BUG.file.blob).then(done);
    }
    return done();
  };
  forms['insp-filter'] = function (f, d) {
    var qs = Object.keys(d).filter(function (k) { return d[k]; }).map(function (k) { return k + '=' + encodeURIComponent(d[k]); }).join('&');
    go('#/inspections' + (qs ? '?' + qs : ''));
  };
  forms['insp-note'] = function (f, d) {
    if (!isAdmin()) return; var i = S.get('inspections', f.dataset.id); if (!i) return;
    S.save('inspections', Object.assign({}, i, { repair_note: str(d.repair_note) })).then(function () { flash('ok', 'Repair note saved.'); render(); });
  };
  forms['defect-repair'] = function (f, d) {
    var df = S.get('defects', f.dataset.id); if (!df) return;
    var admin = isAdmin(), when = dt(d.repaired_at), note = str(d.repair_note), cost = admin ? num(d.repair_cost) : null;
    if (df.status !== 'open') { flash('err', 'That repair is already filed.'); return go(f.dataset.from === 'repairs' ? '#/repairs?unit=' + df.unit_id : '#/'); }
    if (!when || !note) { flash('err', 'Repair date and what was done are required.'); return render(); }
    var o = Object.assign({}, df, { status: 'repaired', repaired_at: when, repair_note: note, repaired_by: user.id });
    var p = Promise.resolve();
    if (d.add_log) p = S.save('maintenance_logs', { unit_id: df.unit_id, schedule_id: null, entry_type: 'maintenance', date: when, odometer: null, work_done: 'Defect repaired — ' + df.item_label + ': ' + note + (df.note ? ' (reported: ' + df.note + ')' : ''), shop: str(d.shop), created_by: user.id, created_by_name: user.name }, admin ? 'upsert' : 'insert')
      .then(function (l) { o.log_id = l.id; return admin ? saveLogCost(l.id, cost) : null; });
    // an employee may only close an open repair: sent as an update of that one row (the database checks it too)
    p.then(function () { return S.save('defects', o, admin ? 'upsert' : 'update'); }).then(function () { return admin ? saveDefectRepairCost(df.id, cost) : null; }).then(function () {
      flash('ok', 'Defect marked repaired' + (doNotDrive(df.unit_id) ? '.' : ' — ' + unitNo(df.unit_id) + ' has no open major defects.')); go(f.dataset.from === 'repairs' ? '#/repairs?unit=' + df.unit_id : '#/');
    });
  };
  acts['all-ok'] = function () {
    var f = ptForm(); if (!f) return; var n = 0;
    SCHEDULE1.forEach(function (s) { if (!f.querySelector('input[name="st_' + s.key + '"]:checked')) { f.querySelector('input[name="st_' + s.key + '"][value="ok"]').checked = true; n++; } });
    dirty = true; ptProgress(); toast(n + ' item(s) set to OK. Now go through each one and tick “I checked this”.');
  };
  acts.gps = function () {
    var f = ptForm(); if (!f) return;
    if (!navigator.geolocation) return toast('GPS is not available on this device — type the location instead.');
    toast('Getting location…');
    navigator.geolocation.getCurrentPosition(function (p) {
      f.elements.latitude.value = p.coords.latitude.toFixed(6); f.elements.longitude.value = p.coords.longitude.toFixed(6);
      if (!f.elements.location.value) f.elements.location.value = 'GPS ' + p.coords.latitude.toFixed(5) + ', ' + p.coords.longitude.toFixed(5);
      dirty = true;
    }, function () { toast('Could not get GPS — type the location instead (it is optional).'); }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  };
  acts['sig-clear'] = function () { var c = document.getElementById('sig'); c.getContext('2d').clearRect(0, 0, c.width, c.height); if (PT) PT.sig = false; };
  acts['photo-remove'] = function (el) { var k = el.dataset.key, n = +el.dataset.n; if (PT && PT.photos[k]) { PT.photos[k].splice(n, 1); ptThumbs(k); } };
  acts['bug-photo-remove'] = function () {
    if (BUG && BUG.file && BUG.file.url) try { URL.revokeObjectURL(BUG.file.url); } catch (e) { }
    BUG = null; dirty = true; bugThumbs();
  };
  acts['bug-open'] = function (el) { if (el.dataset.id) go('#/bug/' + el.dataset.id); };
  acts['bug-fix'] = function (el) {
    var r = S.get('bug_reports', el.dataset.id); if (!r) return;
    if (!adminView()) { flash('err', 'Only an admin can mark a report fixed.'); return render(); }
    S.save('bug_reports', Object.assign({}, r, { status: 'fixed', resolved_by: user.id, resolved_at: new Date().toISOString() }), 'update').then(function () {
      flash('ok', 'Marked as fixed.'); go('#/bug/' + r.id);
    });
  };
  acts['bug-reopen'] = function (el) {
    var r = S.get('bug_reports', el.dataset.id); if (!r) return;
    if (!adminView()) return;
    S.save('bug_reports', Object.assign({}, r, { status: 'open', resolved_by: null, resolved_at: null }), 'update').then(function () {
      flash('ok', 'Reopened.'); go('#/bug/' + r.id);
    });
  };
  acts['csv-inspections'] = function () {
    var rows = filteredInspections(parseHash().q), defs = S.list('defects');
    download('inspections-' + today() + '.csv', csv(rows, [['Date/time', function (i) { return fmtDT(i.inspected_at); }], ['Type', function (i) { return KIND_LABEL[i.kind]; }], ['Truck', function (i) { return unitNo(i.unit_id); }],
      ['Trailers', function (i) { return (i.trailer_ids || []).map(unitNo).join(' '); }], ['Driver', function (i) { return i.driver_name; }], ['Odometer (km)', function (i) { return i.odometer; }], ['Location', function (i) { return i.location; }],
      ['Result', function (i) { return i.result; }], ['Defects', function (i) { return (i.items || []).filter(function (it) { return it.status === 'minor' || it.status === 'major'; }).map(function (it) { return it.label + ' (' + it.status + (it.note ? ': ' + it.note : '') + ')'; }).join('; '); }],
      ['Open defects', function (i) { return defs.filter(function (d) { return d.inspection_id === i.id && d.status === 'open'; }).length; }], ['Repair note', function (i) { return i.repair_note; }], ['Inspection ID', function (i) { return i.id; }]]), 'text/csv;charset=utf-8');
  };
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.name === 'pay_type' && t.closest && t.closest('#user-pay-box')) {
      toArr(document.querySelectorAll('#user-pay-box [data-pay-for]')).forEach(function (el) { el.style.display = el.getAttribute('data-pay-for') === t.value ? '' : 'none'; });
      return;
    }
    if (t && t.name === 'lease_operator' && t.closest && t.closest('#user-lease-box')) {
      toArr(document.querySelectorAll('#user-lease-box [data-lease-op-for]')).forEach(function (el) { el.style.display = t.checked ? '' : 'none'; });
      return;
    }
    if (t && t.name === 'lease_op_driver' && t.closest && t.closest('#user-lease-box')) {
      toArr(document.querySelectorAll('#user-lease-box [data-lease-driver-for]')).forEach(function (el) { el.style.display = t.checked ? '' : 'none'; });
      return;
    }
  });
  document.addEventListener('change', function (e) {
    var t = e.target, f = ptForm(); if (!f || !f.contains(t)) return;
    if (t.name && t.name.indexOf('st_') === 0) { f.elements['cf_' + t.name.slice(3)].checked = true; ptProgress(); }
    else if (t.hasAttribute('data-confirm')) ptProgress();
    else if (t.name === 'unit_id' || t.name === 'trailer1' || t.name === 'trailer2') {
      ptRefreshUnits();
      if (t.name === 'unit_id') { var u = S.get('units', t.value); if (u && u.odometer != null && !f.elements.odometer.value) f.elements.odometer.value = u.odometer; }
    }
    else if (t.hasAttribute('data-photo')) { ptAddPhoto(t.getAttribute('data-photo'), t.files[0]); t.value = ''; }
  });

  forms.equip = function (f, d) {
    var p = eqPicked(f), err = document.getElementById('eq-err');
    var fail = function (m) { err.hidden = false; err.textContent = m; err.scrollIntoView({ block: 'center' }); };
    if (!p.truck) return fail('Pick your truck / tractor.');
    if (p.all.some(doNotDrive) && !d.eq_ack) return fail('A unit you picked has an open MAJOR defect (DO NOT DRIVE). Tick the box to confirm you understand, or pick another unit.');
    saveEquip(p.truck, p.trailers).then(function () {
      flash('ok', 'Equipment saved: ' + p.all.map(unitNo).join(' + ') + '.' + (online() ? '' : ' It is on this phone and will upload when you have service.'));
      render();
    }).catch(function (e) { fail('Could not save: ' + errText(e)); });
  };
  // ---------- SAMPLE: background logo (Settings) ----------
  function bgLogoOn(s) { return !!logoSrc() && (s.logo_mode === 'watermark' || s.logo_mode === 'both'); }
  function bgLogoCard(s) {
    var on = bgLogoOn(s), src = logoSrc() === DEFAULT_LOGO ? DEFAULT_BG_LOGO : logoSrc();
    return '<div class="card" id="bg-logo-card"><h2 style="margin-top:0">Background logo</h2>' +
      '<p class="muted">Shows the company logo faded behind every page. It stays in place while the tiles and page content scroll over it.</p>' +
      '<div class="bg-logo-preview"><div class="bg-logo-swatch" id="bg-logo-swatch"' + ' style="background-image:url(&quot;' + esc(src) + '&quot;)"' + (on ? '' : ' data-off="1"') + '></div>' +
      '<div><b id="bg-logo-state">Background logo: ' + (on ? 'on' : 'off') + '</b><div class="muted">' + (s.logo === 'none' && !on ? 'The logo is hidden. Upload a logo to use it in the background.' : (s.logo ? 'Uploaded logo' : 'Built-in company logo')) + '</div></div></div>' +
      '<div class="actions"><label class="btn sec" for="bg-logo-file" style="cursor:pointer">⬆ Upload background logo</label><input type="file" id="bg-logo-file" accept="image/*" hidden>' +
      (on ? '<button class="sm sec" data-act="bg-logo-off" id="bg-logo-remove">Remove background</button>' : '<button class="sm" data-act="bg-logo-on" id="bg-logo-show">Use logo as background</button>') +
      '</div><p class="muted">Uses the company logo and is shared with everyone, like the logo above.</p></div>';
  }
  acts['bg-logo-on'] = function () {
    var s = DB.settings;
    if (s.logo === 'none') s.logo = '';
    s.logo_mode = 'both';
    saveSettings(s, 'Background logo is on.');
  };
  acts['bg-logo-off'] = function () {
    var s = DB.settings;
    s.logo_mode = 'header';
    saveSettings(s, 'Background logo removed.');
  };
  function handleBgLogo(file) {
    if (!file || !/^image\//.test(file.type)) { flash('err', 'Please choose an image file.'); return render(); }
    var r = new FileReader();
    r.onload = function () {
      var img = new Image();
      img.onload = function () {
        var max = 600, sc = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * sc)); c.height = Math.max(1, Math.round(img.height * sc));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        var s = DB.settings; s.logo = c.toDataURL('image/png'); s.logo_mode = 'both';
        saveSettings(s, 'Background logo updated (' + c.width + '×' + c.height + ' px).');
      };
      img.onerror = function () { flash('err', 'Could not read that image.'); render(); };
      img.src = r.result;
    };
    r.readAsDataURL(file);
  }

  // ---------- logo (file input) ----------
  function handleLogo(file) {
    if (!file || !/^image\//.test(file.type)) { flash('err', 'Please choose an image file.'); return render(); }
    var r = new FileReader();
    r.onload = function () {
      var img = new Image();
      img.onload = function () {
        var max = 300, sc = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * sc)); c.height = Math.max(1, Math.round(img.height * sc));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        var s = DB.settings; s.logo = c.toDataURL('image/png');
        saveSettings(s, 'Logo updated (' + c.width + '×' + c.height + ' px).');
      };
      img.onerror = function () { flash('err', 'Could not read that image.'); render(); };
      img.src = r.result;
    };
    r.readAsDataURL(file);
  }

  // ---------- event wiring ----------
  document.addEventListener('submit', function (e) {
    var f = e.target, name = f.dataset.form; if (!name || !forms[name]) return;
    e.preventDefault();
    lastSubmit = { hash: location.hash, t: Date.now() };
    var d = {}; new FormData(f).forEach(function (v, k) { d[k] = v; });
    forms[name](f, d);
  });
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]'); if (!el || !acts[el.dataset.act]) return;
    e.preventDefault(); acts[el.dataset.act](el);
  });
  document.addEventListener('click', function (e) {
    var chev = e.target.closest && e.target.closest('#nav .nav-h-chev');
    if (!chev) return;
    e.preventDefault();
    e.stopPropagation();
    if (acts['nav-drop']) acts['nav-drop'](chev);
  }, true);
  document.addEventListener('input', function (e) { if (e.target.closest('main form')) { dirty = true; draftSoon(); maybeShowUpdate(); } });
  document.addEventListener('change', function (e) { if (e.target.closest && e.target.closest('main form')) draftSoon(); });
  document.addEventListener('pointerdown', function (e) { if (e.target.tagName === 'CANVAS' && e.target.id && e.target.closest('main')) { sigDrawn[e.target.id] = true; } });
  document.addEventListener('pointerup', function (e) { if (e.target.tagName === 'CANVAS' && e.target.closest('main')) draftSoon(); });
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-act]'); if (!a || !a.closest('main')) return;
    if (/sig-clear$/.test(a.dataset.act)) delete sigDrawn[a.dataset.sig || 'sig'];
    if (a.closest('form')) setTimeout(draftSoon, 0);   // e.g. 'Mark all OK', GPS
  }, true);
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.id === 'logo-file') handleLogo(t.files[0]);
    else if (t.id === 'bg-logo-file') handleBgLogo(t.files[0]);
    else if (t.id === 'user-lease-logo-file') handleLeaseLogo(t.files[0], t.dataset.owner);
    else if (t.hasAttribute('data-colour-mode')) { setColourMode(t.value); render(); }
    else if (t.hasAttribute('data-bug-photo')) { bugAddPhoto(t.files[0]); t.value = ''; }
    else if (t.hasAttribute('data-cvip-date') && isDate(t.value)) {
      var exp = t.form.elements.cvip_expiry; if (exp && (!exp.value || exp.dataset.suggested === exp.value)) { exp.value = addYear(t.value); exp.dataset.suggested = exp.value; }
    }
  });
  window.addEventListener('popstate', function () {
    if (pendingGo) { finishGo(); return; }
    if (menuOpen()) {
      closeMenu();
      if (lastNav) {
        try { history.pushState({ fleet: 1, depth: lastNav.depth, hash: lastNav.hash }, '', lastNav.href || urlFor(lastNav.hash)); } catch (e) { }
      }
      ignoreHash = true;
      setTimeout(function () { ignoreHash = false; }, 0);
      return;
    }
    rememberNav();
  });
  window.addEventListener('hashchange', function () {
    if (ignoreHash) { ignoreHash = false; return; }
    if (skipHashchange) { skipHashchange = false; return; }
    if (pendingGo) return;
    if (!history.state || !history.state.fleet) {
      try { history.replaceState({ fleet: 1, depth: ((history.state && history.state.depth) || 0) + 1, hash: location.hash }, '', location.href); } catch (e) { }
    }
    rememberNav();
    render();
  });
  document.addEventListener('click', function (e) {
    if (!menuOpen()) return;
    if (e.button !== 0) return;
    var t = e.target;
    if (t.closest && (t.closest('#nav') || t.closest('button.menu[data-act=menu]'))) return;
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
  }, true);
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href');
    if (!href || href.charAt(0) !== '#' || a.target === '_blank' || a.hasAttribute('download')) return;
    e.preventDefault();
    go(href, false, a.hasAttribute('data-drill'));
  }, true);
  // History entries: office tap opens the work order / shop invoice PDF when one is filed; otherwise the WO view.
  // Drivers never get that PDF (it can show prices) and open the WO view without costs. Invoice / photo / unit / delete stay on their own controls.
  function historyWoOpenTarget(e) {
    var item = e.target.closest && e.target.closest('[data-wo-open], [data-wo-pdf]');
    if (!item) return null;
    if (e.target.closest('a, button, input, select, textarea, summary, label')) return null;
    return item;
  }
  function openHistoryEntry(item) {
    var pdf = item.getAttribute('data-wo-pdf');
    if (pdf) { openHistoryPdf(pdf); return; }
    var href = item.getAttribute('data-wo-open');
    if (href) go(href);
  }
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var item = historyWoOpenTarget(e); if (!item) return;
    e.preventDefault();
    openHistoryEntry(item);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var item = e.target.closest && e.target.closest('[data-wo-open], [data-wo-pdf]');
    if (!item || e.target !== item) return;
    e.preventDefault();
    openHistoryEntry(item);
  });
  document.addEventListener('scroll', function (e) { if (e.target !== document && !(e.target && e.target.id === 'page-scroll')) return; clearTimeout(scrollTimer); scrollTimer = setTimeout(function () { saveScroll(location.hash); }, 120); }, { passive: true, capture: true });

  window.addEventListener('online', function () { updateSyncBar(); if (user) S.sync(); });
  window.addEventListener('offline', function () { if (S) S.setPhase('offline'); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') { saveDrafts(); return; }
    if (swReg) swReg.update().catch(function () { });
    if (user && online()) S.sync();
  });
  window.addEventListener('pagehide', function () { saveDrafts(); });

  // ---------- start ----------
  // a new version of the app never reloads by itself: it waits until you tap the banner (shown only when no form is being filled in)
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').then(function (reg) {
        swReg = reg;
        var watch = function (w) { if (!w) return; var chk = function () { if (w.state === 'installed' && navigator.serviceWorker.controller) { updateReady = true; maybeShowUpdate(); } }; chk(); w.addEventListener('statechange', chk); };
        watch(reg.waiting); watch(reg.installing);
        reg.addEventListener('updatefound', function () { watch(reg.installing); });
      }).catch(function (e) { console.warn('service worker not registered', e); });
    });
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (wantReload && !reloading) { reloading = true; location.reload(); }
    });
    setInterval(function () { if (swReg) swReg.update().catch(function () { }); }, 30 * 60 * 1000);
  }
  setInterval(maybeShowUpdate, 3000);
  S = new window.FleetSync.SyncStore({ client: sb, dbName: 'fleet-sync' });
  S.onProblem = autoBug;
  // safety & compliance module (js/safety.js) plugs into the same pages / forms / actions
  var CTX = {
    pages: pages, forms: forms, acts: acts, DB: DB,
    get S() { return S; }, get user() { return user; }, get sb() { return sb; },
    esc: esc, pad: pad, today: today, isDate: isDate, addDays: addDays, daysBetween: daysBetween, int: int, num: num, str: str, dt: dt, byId: byId, isAdmin: isAdmin, adminView: adminView,
    isLeaseAdmin: isLeaseAdmin, leaseOwns: leaseOwns, isLeaseUnit: isLeaseUnit, isLeaseBrandUnit: isLeaseBrandUnit, unitBrand: unitBrand, unitBrandHead: unitBrandHead, brandHeadHtml: brandHeadHtml, brandContactLines: brandContactLines, maintUnitInScope: maintUnitInScope, maintScopeBar: maintScopeBar, leaseCompany: leaseCompany, inLeaseMode: inLeaseMode, activeBrand: activeBrand, activeLogoSrc: activeLogoSrc, applyTheme: applyTheme, reminders: function (id) { return reminders(id); }, openDefects: function (id) { return openDefects(id); }, logCost: function (id) { return logCost(id); }, logWork: function (l) { return logWork(l); }, binderNotes: function (r) { return binderNotes(r); }, historyWoPdf: function (l) { return historyWoPdf(l); },
    hhmm: hhmm, online: online, toast: toast, flash: flash, go: go, render: render, download: download, csv: csv, pending: pending, needOnline: needOnline, errText: errText,
    windows: windows, badge: badge, levelLabel: levelLabel, RANK: RANK, ago: ago, field: field, select: select, layout: layout, denied: denied, driverName: driverName, hrs: hrs,
    localDay: localDay, fmtDT: fmtDT, unitNo: unitNo, photoTag: photoTag, compressImage: compressImage, myEquipToday: myEquipToday, doNotDrive: doNotDrive,
    parseHash: parseHash, setDirty: function (v) { dirty = v; }, isDirty: function () { return dirty; }, formDirty: formDirty, clearDraft: clearDraft, goBack: goBack, isTopScreen: isTopScreen, parentHash: parentHash, isRerender: function () { return rerender; }, refresh: function () { bgRender(); }, saveSettings: function (s, msg) { return saveSettings(s, msg); }, PROVINCES: PROVINCES,
    tileWhy: tileWhy, icon: icon, myEquip: myEquip, equipUnits: equipUnits, inspections: inspections,
    byUnitType: byUnitType, typeLabel: typeLabel, saveLogCost: saveLogCost, myUnitList: function () { return myUnitList(); }, logoSrc: logoSrc
  };
  if (window.FleetSafety) SF = window.FleetSafety(CTX);
  if (window.FleetBinder) BD = window.FleetBinder(CTX);
  if (window.FleetTickets) LT = window.FleetTickets(CTX);
  if (window.FleetWallet) WC = window.FleetWallet(CTX);
  if (window.FleetDocSlots && BD) DS = window.FleetDocSlots(CTX, BD);
  if (window.FleetLease) FL = window.FleetLease(CTX, LT);
  if (window.FleetWorkOrders) WO = window.FleetWorkOrders(CTX);
  if (WO) { CTX.woForLog = function (l) { return WO.forLog(l); }; CTX.woOpenHref = function (id, from) { return WO.openHref(id, from); }; }
  if (window.FleetShopInventory) INV = window.FleetShopInventory(CTX);
  if (window.FleetRMHistory) RH = window.FleetRMHistory(CTX);
  if (window.FleetServiceSchedules) SS = window.FleetServiceSchedules(CTX);
  S.on(function (what) {
    if (what === 'status') updateSyncBar();
    else if (what === 'local') { updateSyncBar(); soonSync(); }
    else if (what === 'change') { refreshIdentity(); updateSyncBar(); if (user) safeRender(); }
  });
  bootHistory();
  S.init().then(function () {
    var id = S.meta.identity;
    // signed in before on this device: open straight away, even with no service
    if (configured && id) { user = { id: id.id, email: id.email, name: id.full_name || id.email, role: id.role, lease_operator: !!id.lease_operator, lease_admin: !!id.lease_admin, lease_operator_id: id.lease_operator_id || null }; startAutoSync(); }
    if (sb) {
      authHandler = function (ev) {
        var typ = authLinkType;
        try {
          var h = location.hash || '';
          var q = h.indexOf('?') >= 0 ? h.slice(h.indexOf('?') + 1) : '';
          var live = new URLSearchParams(q).get('type');
          if (live) typ = live.toLowerCase();
        } catch (e) { }
        var fromLink = ev === 'SIGNED_IN' && (typ === 'invite' || typ === 'recovery' || typ === 'magiclink');
        if (ev !== 'PASSWORD_RECOVERY' && !fromLink) return;
        if (ev === 'PASSWORD_RECOVERY' || typ === 'invite' || typ === 'recovery') recovery = true;
        authLinkType = '';   // handle the link once; a later tab-focus SIGNED_IN must not send them back to the password screen
        setTimeout(function () {
          // The tap button on #/signin-link owns sign-in; do not auto-verify or double afterSignIn.
          if (/^#\/signin-link/.test(location.hash || '')) return;
          if (user) return go('#/account');
          sb.auth.getUser().then(function (r) { if (r.data.user) afterSignIn(r.data.user).then(function () { if (recovery) go('#/account'); }); });
        }, 0);
      };
      authReady = true;
      authEvents.splice(0).forEach(function (ev) { authHandler(ev); });
    }
    if (linkError && !user) { flash('err', linkError); try { history.replaceState(null, '', location.pathname + location.search + '#/'); } catch (e) { } }
    try {
      render();
    } catch (e) {
      autoBug('Startup render failed', e);
      app.innerHTML = '<main class="bare"><div class="card"><h1>App error</h1><p>Something went wrong starting the app. Tap Reload to try again.</p><p class="muted">' + esc(errText(e)) + '</p><p><button type="button" onclick="location.reload()">Reload</button></p></div></main>';
      return;
    }
    if (user) S.sync();
  }, function (e) {
    app.innerHTML = '<main class="bare"><div class="card"><h1>Storage problem</h1><p>This browser blocked offline storage (IndexedDB). Private/incognito mode can cause this.</p><p class="muted">' + esc(errText(e)) + '</p></div></main>';
  });
  window.__fleet = { get store() { return S; }, get user() { return user; }, get client() { return sb; }, get binder() { return BD; },
    get updateReady() { return updateReady; }, get pendingRefresh() { return pendingData; }, busy: function () { return isBusy(); }, go: function (h, r) { go(h, r); }, render: function () { render(); }, swCheck: function () { return swReg ? swReg.update() : Promise.resolve(); } }; // for debugging / tests
})();
